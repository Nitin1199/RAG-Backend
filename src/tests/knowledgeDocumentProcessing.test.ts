import { fakeBlobStorage } from "./helpers/fakeBlobStorage";
import {
  cosmosError,
  fakeKnowledgeDocumentsContainer,
} from "./helpers/fakeUsersContainer";
import {
  DOCX_TYPE,
  fakeDocumentIntelligence,
  layout,
  makeDocx,
  makePdf,
} from "./helpers/documentFixtures";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { SearchClient } from "@azure/search-documents";
import OpenAI from "openai";

import {
  accessCatalogContainer,
  knowledgeDocumentsContainer,
} from "../config/cosmos";
import { documentProcessingConfig } from "../config/documentProcessing";
import {
  findDocumentsToProcess,
  processKnowledgeDocument,
} from "../services/knowledgeDocumentProcessingService";
import {
  startKnowledgeDocumentWorker,
  stopKnowledgeDocumentWorker,
} from "../workers/knowledgeDocumentWorker";

let db: ReturnType<typeof fakeKnowledgeDocumentsContainer>;
let storage: ReturnType<typeof fakeBlobStorage>;
let index: Map<string, any>;
let uploads: number;
let embeddings: number;
// Hooks for failures and for things that happen while a document is processed.
let onEmbedding: () => unknown;
let onUpload: () => unknown;
let onDelete: () => unknown;

const results = (keys: string[], succeeded = true) => ({
  results: keys.map((key) => ({ key, succeeded, statusCode: 200 })),
});

beforeEach(() => {
  db = fakeKnowledgeDocumentsContainer();
  storage = fakeBlobStorage();
  index = new Map();
  uploads = 0;
  embeddings = 0;
  onEmbedding = onUpload = onDelete = () => {};

  mock.method(accessCatalogContainer.items, "query", () => ({
    fetchAll: async () => ({
      resources: [{ id: "hr", type: "businessUnit", isActive: true }],
    }),
  }));
  mock.method(SearchClient.prototype, "search", async (_: string, options: any) => {
    const found = [...index.values()]
      .filter((c) => options.filter === `documentId eq '${c.documentId}'`)
      .slice(options.skip, options.skip + options.top);

    return {
      results: (async function* () {
        for (const document of found) yield { document };
      })(),
    };
  });
  mock.method(SearchClient.prototype, "uploadDocuments", async (chunks: any[]) => {
    uploads++;
    for (const chunk of chunks) index.set(chunk.id, chunk);
    await onUpload();
    return results(chunks.map((c) => c.id));
  });
  mock.method(SearchClient.prototype, "deleteDocuments", async (_: string, keys: string[]) => {
    await onDelete();
    for (const key of keys) index.delete(key);
    return results(keys);
  });
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => {
    embeddings++;
    await onEmbedding();
    return { data: [{ embedding: new Array(1536).fill(0) }] };
  });
});

afterEach(async () => {
  await stopKnowledgeDocumentWorker();
  mock.restoreAll();
});

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const STALE = documentProcessingConfig.staleTimeoutMs + 60_000;

function upload({
  text = "word ".repeat(500),
  extension = "txt",
  bytes,
  contentType,
  ...overrides
}: Record<string, any> = {}): string {
  const documentId = randomUUID();
  const blobName = `${documentId}/v1/original.${extension}`;
  const content: Buffer = bytes ?? Buffer.from(text);

  storage.blobs.set(blobName, {
    content,
    contentType:
      contentType ??
      `text/${extension === "md" ? "markdown" : "plain"}; charset=utf-8`,
  });
  db.add({
    documentId,
    title: "Leave policy",
    originalFileName: `leave.${extension}`,
    blobName,
    contentHash: createHash("sha256").update(content).digest("hex"),
    businessUnit: "hr",
    accessLevel: "internal",
    accessGroups: [],
    status: "PENDING",
    version: 1,
    chunkCount: 0,
    attemptCount: 0,
    createdAt: ago(0),
    updatedAt: ago(0),
    ...overrides,
  });

  return documentId;
}

const record = (id: string) => db.documents.get(id);

describe("successful processing", () => {
  for (const extension of ["txt", "md"]) {
    it(`indexes a .${extension} file`, async () => {
      const id = upload({ extension, text: "# Leave\n\n" + "word ".repeat(500) });
      let during: any;
      onEmbedding = () => (during ??= record(id));

      assert.equal(await processKnowledgeDocument(id), "indexed");

      assert.equal(during.status, "PROCESSING");
      assert.equal(during.attemptCount, 1);
      assert.ok(during.processingStartedAt);

      const done = record(id);
      assert.equal(done.status, "INDEXED");
      assert.ok(index.size > 1);
      assert.equal(done.chunkCount, index.size);
      assert.ok(done.indexedAt);
      assert.equal(done.processingStartedAt, undefined);
      assert.equal(done.errorMessage, undefined);
      assert.equal([...index.values()][0].businessUnit, "hr");
    });
  }

  it("skips documents that are not eligible", async () => {
    for (const status of ["INDEXED", "FAILED", "DELETING", "DELETED"]) {
      const id = upload({ status });
      assert.equal(await processKnowledgeDocument(id), "skipped", status);
      assert.equal(record(id).status, status);
    }

    assert.equal(await processKnowledgeDocument(randomUUID()), "skipped");
    assert.equal(embeddings, 0);
  });
});

describe("PDF and DOCX processing", () => {
  const analysis = fakeDocumentIntelligence();
  const sections = layout([
    { content: "Leave policy", role: "title", page: 1 },
    { content: "Staff get twenty days.", page: 1 },
    { content: "Carry over", role: "sectionHeading", page: 2 },
    { content: "Five days carry over.", page: 2 },
  ]);

  beforeEach(() => analysis.reset(sections));

  const pdf = (overrides: Record<string, any> = {}) =>
    upload({
      extension: "pdf",
      bytes: makePdf(2),
      contentType: "application/pdf",
      ...overrides,
    });

  it("indexes a PDF with its access metadata and no extra fields", async () => {
    const id = pdf({ accessLevel: "public" });

    assert.equal(await processKnowledgeDocument(id), "indexed");

    const chunks = [...index.values()];
    assert.equal(record(id).status, "INDEXED");
    assert.equal(record(id).chunkCount, chunks.length);
    assert.equal(embeddings, chunks.length);
    assert.deepEqual(
      chunks.map((chunk) => chunk.id),
      chunks.map((_, i) => `${id}-${i}`),
    );
    assert.match(chunks[1].content, /^Leave policy > Carry over\n/);
    for (const chunk of chunks) {
      assert.deepEqual(Object.keys(chunk).sort(), [
        "accessGroups",
        "accessLevel",
        "businessUnit",
        "content",
        "contentVector",
        "documentId",
        "id",
        "title",
      ]);
      assert.equal(chunk.businessUnit, "hr");
      assert.equal(chunk.accessLevel, "public");
    }
  });

  it("indexes a DOCX", async () => {
    const id = upload({
      extension: "docx",
      bytes: makeDocx(["Leave policy", "Staff get twenty days."]),
      contentType: DOCX_TYPE,
    });

    assert.equal(await processKnowledgeDocument(id), "indexed");
    assert.ok(index.size > 0);
  });

  it("fails a DOCX the analysis did not return whole", async () => {
    const id = upload({
      extension: "docx",
      bytes: makeDocx(["Leave policy", "A paragraph the service lost."]),
      contentType: DOCX_TYPE,
    });

    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.match(record(id).errorMessage, /1 of 2 text blocks missing/);
    assert.doesNotMatch(record(id).errorMessage, /service lost/);
    assert.equal(embeddings, 0);
    assert.equal(uploads, 0);
  });

  async function assertRejected(id: string, message: RegExp) {
    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.equal(record(id).status, "FAILED");
    assert.match(record(id).errorMessage, message);
    assert.equal(record(id).attemptCount, 1);
    assert.equal(embeddings, 0);
    assert.equal(uploads, 0);
  }

  it("refuses a PDF over two pages without sending it", async () => {
    await assertRejected(
      pdf({ bytes: makePdf(3) }),
      /^Extraction: The PDF has 3 pages; the limit is 2\.$/,
    );
    assert.equal(analysis.submitted, 0);
  });

  it("fails a PDF that was only partly analysed", async () => {
    analysis.reset(layout([{ content: "Only the first page.", page: 1 }]));

    await assertRejected(pdf(), /Only part of the document.*1 of 2 pages/);
  });

  it("records an analysis error without the service message", async () => {
    analysis.reset(sections, {
      status: 400,
      body: {
        error: {
          code: "InvalidRequest",
          message: "secret text from the file",
          innererror: { code: "InvalidContent" },
        },
      },
    });
    const id = pdf();

    await assertRejected(
      id,
      /^Extraction: Document analysis failed \(status 400, InvalidRequest, InvalidContent\)\.$/,
    );
  });

  it("keeps the earlier version searchable if analysis fails", async () => {
    analysis.reset(sections, { status: 400, body: {} });
    index.set("old", { id: "old" });
    const id = pdf({ version: 1, indexedVersion: 1, chunkCount: 1 });

    await assertRejected(id, /earlier index is still searchable/);
    assert.ok(index.has("old"));
  });

  it("releases the document if stopped during analysis", async () => {
    const stop = new AbortController();
    analysis.onSubmit = () => stop.abort();
    const id = pdf();

    assert.equal(
      await processKnowledgeDocument(id, { signal: stop.signal }),
      "released",
    );
    assert.equal(record(id).status, "PENDING");
    assert.equal(record(id).attemptCount, 0);
    assert.equal(uploads, 0);
  });
});

describe("failures", () => {
  async function assertFailed(id: string, message: RegExp) {
    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.equal(record(id).status, "FAILED");
    assert.match(record(id).errorMessage, message);
    assert.equal(record(id).processingStartedAt, undefined);
    assert.equal(index.size, 0);
  }

  it("records a blob download failure", async () => {
    const id = upload();
    storage.blobs.clear();

    await assertFailed(id, /^Download: Document file not found/);
  });

  it("rejects a file that differs from the upload", async () => {
    const id = upload({ contentHash: "other" });

    await assertFailed(id, /does not match the upload/);
  });

  it("records an embedding failure without the SDK message", async () => {
    const id = upload();
    onEmbedding = () => {
      throw Object.assign(new Error("https://secret.example key=abc"), {
        status: 429,
      });
    };

    await assertFailed(id, /^Embedding failed \(Error, status 429\)\.$/);
  });

  it("removes partial chunks after an indexing failure", async () => {
    const id = upload();
    onUpload = () => {
      throw new Error("boom");
    };

    await assertFailed(id, /^Indexing failed \(SearchIndexingError\)/);
  });

  it("reports chunks it could not remove", async () => {
    const id = upload();
    onUpload = onDelete = () => {
      throw new Error("Search is down");
    };

    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.equal(record(id).status, "FAILED");
    assert.match(record(id).errorMessage, /chunks may still be searchable/);
    assert.ok(index.size > 0);
  });

  it("fails if the details change during processing", async () => {
    const id = upload();
    onUpload = () => db.change(id, { accessLevel: "public" });

    await assertFailed(id, /details changed/);
  });

  it("keeps its claim through an unrelated edit", async () => {
    const id = upload();
    onUpload = () => db.change(id, { description: "edited" });

    assert.equal(await processKnowledgeDocument(id), "indexed");
    assert.equal(record(id).description, "edited");
  });
});

describe("concurrency", () => {
  it("skips a document whose ETag changed before the claim", async () => {
    const id = upload();
    const item = knowledgeDocumentsContainer.item.bind(knowledgeDocumentsContainer);
    mock.method(knowledgeDocumentsContainer, "item", (key: string) => ({
      ...item(key, key),
      patch: async () => {
        throw cosmosError(412);
      },
    }));

    assert.equal(await processKnowledgeDocument(id), "skipped");
    assert.equal(embeddings, 0);
  });

  it("lets only one of two workers claim a document", async () => {
    const id = upload();

    const outcomes = await Promise.all([
      processKnowledgeDocument(id),
      processKnowledgeDocument(id),
    ]);

    assert.deepEqual(outcomes.sort(), ["indexed", "skipped"]);
    assert.equal(uploads, 1);
    assert.equal(record(id).attemptCount, 1);
  });

  // Another worker reclaims the document and finishes it.
  const takenOver = (id: string) =>
    db.change(id, { attemptCount: 2, status: "INDEXED", chunkCount: 99 });

  it("stops a stale worker before it touches the index", async () => {
    const id = upload();
    index.set("new", { id: "new", documentId: id });
    onEmbedding = () => takenOver(id);

    assert.equal(await processKnowledgeDocument(id), "abandoned");
    assert.equal(uploads, 0);
    assert.ok(index.has("new"));
    assert.equal(record(id).chunkCount, 99);
  });

  it("does not clean up chunks after losing the claim", async () => {
    const id = upload();
    onUpload = () => {
      takenOver(id);
      throw new Error("boom");
    };

    assert.equal(await processKnowledgeDocument(id), "abandoned");
    assert.ok(index.size > 0);
    assert.equal(record(id).status, "INDEXED");
  });

  for (const [when, hook] of [
    ["before indexing", (run: () => void) => (onEmbedding = run)],
    ["while indexing", (run: () => void) => (onUpload = run)],
  ] as const) {
    it(`leaves no chunks of a document deleted ${when}`, async () => {
      const id = upload();
      hook(() => db.change(id, { status: "DELETED" }));

      assert.equal(await processKnowledgeDocument(id), "abandoned");
      assert.equal(record(id).status, "DELETED");
      assert.equal(index.size, 0);
    });
  }
});

describe("retries and stale claims", () => {
  const processing = (age: number, attemptCount = 1) =>
    upload({ status: "PROCESSING", processingStartedAt: ago(age), attemptCount });

  it("reclaims only a stale claim", async () => {
    const fresh = processing(1000);
    const stale = processing(STALE);

    assert.deepEqual(await findDocumentsToProcess(10), [stale]);
    assert.equal(await processKnowledgeDocument(fresh), "skipped");
    assert.equal(await processKnowledgeDocument(stale), "indexed");
    assert.equal(record(stale).attemptCount, 2);
  });

  it("fails a stale document with no attempts left and removes chunks", async () => {
    const id = processing(STALE, documentProcessingConfig.maxAttempts);
    index.set("left", { id: "left", documentId: id });

    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.match(record(id).errorMessage, /Maximum processing attempts/);
    assert.equal(index.size, 0);
    assert.equal(embeddings, 0);
  });

  it("fails a pending document with no attempts left", async () => {
    const id = upload({ attemptCount: documentProcessingConfig.maxAttempts });

    assert.equal(await processKnowledgeDocument(id), "failed");
    assert.equal(record(id).status, "FAILED");
    assert.equal(embeddings, 0);
  });

  it("renews the claim during a long run", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const id = upload({ text: "word ".repeat(1000) });
    const claims: string[] = [];
    onEmbedding = () => {
      claims.push(record(id).processingStartedAt);
      mock.timers.tick(documentProcessingConfig.staleTimeoutMs / 2);
    };

    assert.equal(await processKnowledgeDocument(id), "indexed");
    assert.ok(new Set(claims).size > 1);
    mock.timers.reset();
  });
});

async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await sleep(5);
  assert.ok(condition());
}

describe("worker", () => {
  it("runs one loop, which picks up later uploads", async () => {
    assert.equal(startKnowledgeDocumentWorker(5), true);
    assert.equal(startKnowledgeDocumentWorker(5), false);

    const id = upload();

    await until(() => record(id).status === "INDEXED");
    assert.equal(uploads, 1);
  });

  it("keeps polling after a failed poll", async () => {
    let polls = 0;
    mock.method(knowledgeDocumentsContainer.items, "query", () => ({
      fetchAll: async () => {
        polls++;
        throw cosmosError(503);
      },
    }));

    startKnowledgeDocumentWorker(1);

    await until(() => polls > 2);
  });

  it("releases the current document on shutdown and stops polling", async () => {
    const id = upload();
    const next = upload({ createdAt: ago(-1000) });
    let stopped: Promise<void> | undefined;
    // Not returned: the worker must not wait for its own shutdown.
    onEmbedding = () => {
      stopped ??= stopKnowledgeDocumentWorker();
    };

    startKnowledgeDocumentWorker(5);
    await until(() => stopped !== undefined);
    await stopped;

    assert.equal(record(id).status, "PENDING");
    assert.equal(record(id).attemptCount, 0);
    assert.equal(record(id).processingStartedAt, undefined);
    assert.equal(record(next).status, "PENDING");
    assert.equal(embeddings, 1);
    assert.equal(uploads, 0);
  });

  it("finishes indexing already under way before stopping", async () => {
    const id = upload();
    let stopped: Promise<void> | undefined;
    onUpload = () => {
      stopped = stopKnowledgeDocumentWorker();
    };

    startKnowledgeDocumentWorker(5);
    await until(() => stopped !== undefined);
    await stopped;

    assert.equal(record(id).status, "INDEXED");
  });
});
