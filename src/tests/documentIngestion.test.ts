import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { SearchClient } from "@azure/search-documents";
import OpenAI from "openai";

import { accessCatalogContainer } from "../config/cosmos";
import {
  accessLevelRefusal,
  assertDocumentAccess,
} from "../services/accessCatalogService";
import {
  IngestionCleanupError,
  ingestDocument,
} from "../services/documentIngestionService";
import {
  createUploadBatches,
  deleteDocumentChunks,
  MAX_BATCH_BYTES,
  SearchDeletionError,
  SearchIndexingError,
  uploadChunks,
} from "../services/searchDocumentService";
import type { SearchDocument } from "../services/vectorSearchService";

// In-memory stand-in for the search index.
let index: Map<string, SearchDocument>;
let uploads: number[];
let deletes: number[];
// Keys the fake reports as failed, per operation.
let rejectUpload: (document: SearchDocument, call: number) => boolean;
let rejectDelete: (key: string, call: number) => boolean;
// Indexed, but not yet returned by a search.
let hidden: (key: string) => boolean;
let embeddings: number;

const results = (keys: string[], failed: (key: string) => boolean) => ({
  results: keys.map((key) => ({
    key,
    succeeded: !failed(key),
    statusCode: failed(key) ? 503 : 200,
    ...(failed(key) && { errorMessage: "Service busy" }),
  })),
});

const entry = (type: string, id: string, isActive = true) => ({
  id,
  type,
  label: id,
  isActive,
});

function seed(documentId: string, count: number) {
  for (let i = 0; i < count; i++) {
    const id = `${documentId}-${i}`;
    index.set(id, { id, documentId, title: "t", content: "old" });
  }
}

const chunksOf = (documentId: string) =>
  [...index.values()].filter((chunk) => chunk.documentId === documentId);

// About `count` chunks: each one advances 850 characters.
const textOf = (count: number) => "word ".repeat(count * 170);

const ingest = (text: string, documentId = "doc") =>
  ingestDocument(documentId, "Title", text, "hr", "confidential", ["payroll"]);

beforeEach(() => {
  index = new Map();
  uploads = [];
  deletes = [];
  embeddings = 0;
  rejectUpload = () => false;
  rejectDelete = () => false;
  hidden = () => false;

  mock.method(SearchClient.prototype, "search", async (_: string, options: any) => {
    const documentId = /^documentId eq '(.*)'$/
      .exec(options.filter)![1]!
      .replace(/''/g, "'");
    const page = chunksOf(documentId)
      .filter((chunk) => !hidden(chunk.id))
      .slice(options.skip, options.skip + options.top);

    return {
      results: (async function* () {
        for (const document of page) yield { document };
      })(),
    };
  });

  mock.method(
    SearchClient.prototype,
    "uploadDocuments",
    async (documents: SearchDocument[]) => {
      uploads.push(documents.length);
      const failed = new Set(
        documents
          .filter((document) => rejectUpload(document, uploads.length))
          .map((document) => document.id),
      );
      for (const document of documents) {
        if (!failed.has(document.id)) index.set(document.id, document);
      }
      return results(documents.map((d) => d.id), (key) => failed.has(key));
    },
  );

  mock.method(
    SearchClient.prototype,
    "deleteDocuments",
    async (_: string, keys: string[]) => {
      deletes.push(keys.length);
      const call = deletes.length;
      for (const key of keys) {
        if (!rejectDelete(key, call)) index.delete(key);
      }
      return results(keys, (key) => rejectDelete(key, call));
    },
  );

  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => {
    embeddings++;
    return { data: [{ embedding: new Array(1536).fill(0) }] };
  });

  const catalog = [
    entry("businessUnit", "hr"),
    entry("businessUnit", "closed-unit", false),
    entry("accessGroup", "payroll"),
    entry("accessGroup", "old-group", false),
  ];
  mock.method(accessCatalogContainer.items, "query", () => ({
    fetchAll: async () => ({ resources: catalog }),
  }));
});

afterEach(() => mock.restoreAll());

describe("deleteDocumentChunks", () => {
  it("deletes more than 1,000 chunks in batches, leaving other documents", async () => {
    seed("doc", 2500);
    seed("doc-1", 3);

    assert.equal(await deleteDocumentChunks("doc"), 2500);
    assert.deepEqual(deletes, [1000, 1000, 500]);
    assert.equal(chunksOf("doc").length, 0);
    assert.equal(chunksOf("doc-1").length, 3);
  });

  it("escapes quotes in the document ID", async () => {
    seed("o'brien", 2);
    seed("other", 2);

    assert.equal(await deleteDocumentChunks("o'brien"), 2);
    assert.equal(index.size, 2);
  });

  it("does nothing for a document with no chunks", async () => {
    assert.equal(await deleteDocumentChunks("doc"), 0);
    assert.deepEqual(deletes, []);
    await assert.rejects(deleteDocumentChunks("  "), /required/);
  });

  it("retries keys that failed", async () => {
    seed("doc", 1500);
    rejectDelete = (key, call) => call === 1 && key === "doc-5";

    assert.equal(await deleteDocumentChunks("doc", { retryDelayMs: 0 }), 1500);
    assert.equal(index.size, 0);
  });

  it("throws if a chunk can never be deleted, after trying every batch", async () => {
    seed("doc", 2500);
    rejectDelete = (key) => key === "doc-5";

    await assert.rejects(
      deleteDocumentChunks("doc", { retryDelayMs: 0 }),
      SearchDeletionError,
    );
    assert.deepEqual([...index.keys()], ["doc-5"]);
  });

  it("throws if a failed key is not even returned by search", async () => {
    seed("doc", 2);
    hidden = () => true;
    rejectDelete = () => true;

    await assert.rejects(
      deleteDocumentChunks("doc", { knownIds: ["doc-0"], retryDelayMs: 0 }),
      SearchDeletionError,
    );
  });
});

describe("upload batching", () => {
  const chunk = (i: number, size = 1): SearchDocument => ({
    id: `doc-${i}`,
    documentId: "doc",
    title: "t",
    content: "x".repeat(size),
  });

  it("limits a batch to 1,000 documents", () => {
    const batches = createUploadBatches(
      Array.from({ length: 2001 }, (_, i) => chunk(i)),
    );

    assert.deepEqual(batches.map((batch) => batch.length), [1000, 1000, 1]);
  });

  it("limits the size of a request", () => {
    const documents = Array.from({ length: 10 }, (_, i) => chunk(i, 3_000_000));
    const batches = createUploadBatches(documents);

    assert.deepEqual(batches.map((batch) => batch.length), [5, 5]);
    for (const batch of batches) {
      const body = JSON.stringify({
        value: batch.map((d) => ({ "@search.action": "upload", ...d })),
      });
      assert.ok(Buffer.byteLength(body) <= MAX_BATCH_BYTES);
    }
    assert.throws(
      () => createUploadBatches([chunk(0, MAX_BATCH_BYTES)]),
      SearchIndexingError,
    );
  });

  it("fails on a rejected action and sends no later batch", async () => {
    rejectUpload = (document) => document.id === "doc-1500";

    await assert.rejects(
      uploadChunks(Array.from({ length: 2500 }, (_, i) => chunk(i))),
      /1 of 1000 chunks were not indexed in batch 2 of 3: Service busy/,
    );
    assert.deepEqual(uploads, [1000, 1000]);
  });

  it("fails if a key has no result", async () => {
    mock.method(SearchClient.prototype, "uploadDocuments", async () => ({
      results: [],
    }));

    await assert.rejects(uploadChunks([chunk(0)]), SearchIndexingError);
  });
});

describe("ingestDocument", () => {
  it("indexes a large document in several batches with its permissions", async () => {
    const result = await ingest(textOf(1100));

    assert.ok(result.totalChunks > 1000);
    assert.ok(uploads.length > 1);
    assert.equal(index.size, result.totalChunks);
    assert.equal(result.uploadedChunks, result.totalChunks);
    for (const chunk of index.values()) {
      assert.equal(chunk.businessUnit, "hr");
      assert.equal(chunk.accessLevel, "confidential");
      assert.deepEqual(chunk.accessGroups, ["payroll"]);
    }
  });

  it("leaves no stale chunks when the replacement is shorter", async () => {
    seed("other", 3);
    await ingest(textOf(20));
    const { totalChunks } = await ingest(textOf(2));

    assert.equal(chunksOf("doc").length, totalChunks);
    assert.equal(chunksOf("other").length, 3);
    assert.ok([...chunksOf("doc")].every((chunk) => chunk.content !== "old"));
  });

  it("removes earlier batches when a later one fails", async () => {
    seed("other", 3);
    rejectUpload = (_, call) => call === 2;

    await assert.rejects(ingest(textOf(1100)), SearchIndexingError);
    assert.ok(uploads.length === 2);
    assert.equal(chunksOf("doc").length, 0);
    assert.equal(chunksOf("other").length, 3);
  });

  it("removes uploaded chunks that search does not show yet", async () => {
    hidden = () => true;
    rejectUpload = (document) => document.id === "doc-3";

    await assert.rejects(ingest(textOf(5)), SearchIndexingError);
    assert.equal(index.size, 0);
  });

  it("removes uploaded chunks when the request itself fails", async () => {
    mock.method(
      SearchClient.prototype,
      "uploadDocuments",
      async (documents: SearchDocument[]) => {
        index.set(documents[0]!.id, documents[0]!);
        throw new Error("Connection reset");
      },
    );

    await assert.rejects(ingest(textOf(2)), SearchIndexingError);
    assert.equal(index.size, 0);
  });

  it("reports a failed cleanup along with the indexing failure", async () => {
    rejectUpload = () => {
      // Search goes down as the upload fails.
      mock.method(SearchClient.prototype, "search", async () => {
        throw new Error("Search unavailable");
      });
      return true;
    };

    await assert.rejects(ingest(textOf(2)), (error: any) => {
      assert.ok(error instanceof IngestionCleanupError);
      const [indexing, cleanup] = (error.cause as AggregateError).errors;
      assert.ok(indexing instanceof SearchIndexingError);
      assert.match(cleanup.message, /Search unavailable/);
      return true;
    });
  });

  it("uploads nothing if old chunks cannot be removed", async () => {
    seed("doc", 2);
    mock.method(SearchClient.prototype, "search", async () => {
      throw new Error("Search unavailable");
    });

    await assert.rejects(ingest(textOf(2)), /Search unavailable/);
    assert.deepEqual(uploads, []);
    assert.equal(index.size, 2);
  });

  it("keeps the old chunks if embedding fails", async () => {
    seed("doc", 2);
    mock.method((OpenAI as any).Embeddings.prototype, "create", async () => {
      throw new Error("Embedding unavailable");
    });

    await assert.rejects(ingest(textOf(2)));
    assert.equal(index.size, 2);
    assert.deepEqual(deletes, []);
  });

  it("refuses invalid access before doing any work", async () => {
    seed("doc", 2);

    await assert.rejects(
      ingestDocument("doc", "t", "text", "hr", "Public", []),
      /Invalid access level/,
    );
    assert.equal(embeddings, 0);
    assert.equal(index.size, 2);
  });
});

describe("document access validation", () => {
  const check = (accessLevel: string, accessGroups: string[], businessUnit = "hr") =>
    assertDocumentAccess({ businessUnit, accessLevel, accessGroups });

  it("accepts only the four lowercase levels", async () => {
    for (const level of ["Public", "secret", "", "toString"]) {
      await assert.rejects(check(level, ["payroll"]), /Invalid access level/);
    }
  });

  it("refuses inactive and unknown values", async () => {
    await assert.rejects(check("public", [], "closed-unit"), /is inactive/);
    await assert.rejects(check("public", [], "Unassigned"), /does not exist/);
    await assert.rejects(check("restricted", ["old-group"]), /is inactive/);
    await assert.rejects(check("public", ["old-group"]), /is inactive/);
    await assert.rejects(check("internal", ["typo"]), /does not exist/);
  });

  it("needs a group for confidential and restricted", async () => {
    for (const level of ["confidential", "restricted"]) {
      await assert.rejects(check(level, []), /at least one access group/);
      await check(level, ["payroll"]);
    }
  });

  it("allows public and internal with or without groups", async () => {
    for (const level of ["public", "internal"]) {
      assert.equal(accessLevelRefusal(level, []), null);
      await check(level, []);
      await check(level, ["payroll"]);
    }
  });
});
