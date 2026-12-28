import { cosmosError } from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { knowledgeDocumentsContainer } from "../config/cosmos";
import {
  createKnowledgeDocument,
  deleteKnowledgeDocumentRecord,
  findKnowledgeDocumentById,
  listKnowledgeDocuments,
  updateKnowledgeDocument,
  updateKnowledgeDocumentStatus,
  type KnowledgeDocumentStatusChange,
  type NewKnowledgeDocument,
} from "../repositories/knowledgeDocumentRepository";

function newDocument(
  overrides: Partial<NewKnowledgeDocument> = {},
): NewKnowledgeDocument {
  return {
    documentId: "doc-1",
    title: "Leave policy",
    description: "",
    originalFileName: "leave.pdf",
    blobName: "doc-1/leave.pdf",
    contentType: "application/pdf",
    fileSizeBytes: 1024,
    businessUnit: "hr",
    accessLevel: "internal",
    accessGroups: [],
    status: "PENDING",
    version: 1,
    contentHash: "hash",
    chunkCount: 0,
    attemptCount: 0,
    uploadedBy: "admin",
    updatedBy: "admin",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

// In-memory stand-in for point operations, with ETag checks.
function fakeContainer() {
  const documents = new Map<string, any>();
  let version = 0;
  const store = (doc: any) => {
    const saved = { ...structuredClone(doc), _etag: `etag-${++version}` };
    documents.set(saved.id, saved);
    return structuredClone(saved);
  };

  mock.method(knowledgeDocumentsContainer.items, "create", async (doc: any) => {
    if (documents.has(doc.id)) {
      throw cosmosError(409);
    }
    return { resource: store(doc) };
  });

  const item = mock.method(
    knowledgeDocumentsContainer,
    "item",
    (id: string, partitionKey: string) => {
      const find = () => {
        const doc = documents.get(id);
        if (doc?.documentId !== partitionKey) {
          throw cosmosError(404);
        }
        return doc;
      };

      return {
        read: async () => ({ resource: structuredClone(find()) }),
        patch: async (body: any, options: any) => {
          const doc = find();
          if (options.accessCondition.condition !== doc._etag) {
            throw cosmosError(412);
          }
          assert.ok(body.operations.length <= 10);
          const next = structuredClone(doc);
          for (const { op, path, value } of body.operations) {
            if (op === "remove") delete next[path.slice(1)];
            else next[path.slice(1)] = structuredClone(value);
          }
          return { resource: store(next) };
        },
        delete: async () => {
          find();
          documents.delete(id);
          return {};
        },
      };
    },
  );

  return { documents, item };
}

let db: ReturnType<typeof fakeContainer>;

beforeEach(() => {
  db = fakeContainer();
});

afterEach(() => mock.restoreAll());

describe("create and read", () => {
  it("creates a record with the document ID as its ID", async () => {
    const created = await createKnowledgeDocument(newDocument());

    assert.equal(created.id, "doc-1");
    assert.ok(created._etag);
  });

  it("does not persist system properties copied from another record", async () => {
    const copied = { ...newDocument(), _etag: "old", _rid: "rid", _ts: 1 };
    const create = mock.method(
      knowledgeDocumentsContainer.items,
      "create",
      async (doc: any) => ({ resource: doc }),
    );

    await createKnowledgeDocument(copied);

    assert.deepEqual(create.mock.calls[0]!.arguments[0], {
      ...newDocument(),
      id: "doc-1",
      statusHistory: [
        {
          status: "PENDING",
          at: newDocument().createdAt,
          version: 1,
          by: newDocument().uploadedBy,
          event: "uploaded",
        },
      ],
    });
  });

  it("rejects a duplicate ID without overwriting", async () => {
    await createKnowledgeDocument(newDocument());

    await assert.rejects(
      createKnowledgeDocument(newDocument({ title: "Other" })),
      { code: 409 },
    );
    assert.equal(db.documents.get("doc-1").title, "Leave policy");
  });

  it("point-reads by document ID and partition key", async () => {
    const created = await createKnowledgeDocument(newDocument());

    assert.deepEqual(await findKnowledgeDocumentById("doc-1"), created);
    assert.deepEqual(db.item.mock.calls[0]!.arguments, ["doc-1", "doc-1"]);
  });

  it("returns null for a missing document and passes on other errors", async () => {
    assert.equal(await findKnowledgeDocumentById("missing"), null);

    mock.method(knowledgeDocumentsContainer, "item", () => ({
      read: async () => {
        throw cosmosError(503);
      },
    }));
    await assert.rejects(findKnowledgeDocumentById("doc-1"), { code: 503 });
  });
});

describe("metadata update", () => {
  it("writes only permitted fields", async () => {
    const previous = await createKnowledgeDocument(newDocument());
    const changes = { title: "New title", status: "INDEXED", _etag: "x" };

    const updated = await updateKnowledgeDocument(previous, changes, "editor");

    assert.equal(updated?.title, "New title");
    assert.equal(updated?.status, "PENDING");
    assert.equal(updated?.description, "");
    assert.equal(updated?.updatedBy, "editor");
    assert.notEqual(updated?.updatedAt, previous.updatedAt);
    assert.notEqual(updated?._etag, "x");
  });

  it("returns null instead of overwriting a newer version", async () => {
    const stale = await createKnowledgeDocument(newDocument());
    await updateKnowledgeDocument(stale, { title: "First" }, "a");

    assert.equal(
      await updateKnowledgeDocument(stale, { title: "Second" }, "b"),
      null,
    );
    assert.equal(db.documents.get("doc-1").title, "First");
  });

  it("returns null if the document was removed", async () => {
    const previous = await createKnowledgeDocument(newDocument());
    await deleteKnowledgeDocumentRecord("doc-1");

    assert.equal(await updateKnowledgeDocument(previous, {}, "a"), null);
  });

  it("refuses to write without an ETag or to a deleted document", async () => {
    await assert.rejects(
      updateKnowledgeDocument({ ...newDocument(), id: "doc-1" }, {}, "a"),
      /no ETag/,
    );

    const deleted = await createKnowledgeDocument(
      newDocument({ status: "DELETED" }),
    );
    await assert.rejects(updateKnowledgeDocument(deleted, {}, "a"), {
      statusCode: 409,
    });
  });
});

describe("status update", () => {
  it("records each step of the lifecycle", async () => {
    let doc = await createKnowledgeDocument(newDocument());
    const move = async (change: KnowledgeDocumentStatusChange) => {
      doc = (await updateKnowledgeDocumentStatus(doc, change, "worker"))!;
    };

    await move({ status: "PROCESSING" });
    assert.equal(doc.attemptCount, 1);
    assert.ok(doc.processingStartedAt);

    await move({ status: "FAILED", errorMessage: "Parse error" });
    assert.equal(doc.errorMessage, "Parse error");

    await move({ status: "PROCESSING" });
    assert.equal(doc.attemptCount, 2);
    assert.equal(doc.errorMessage, undefined);

    await move({ status: "INDEXED", chunkCount: 4 });
    assert.equal(doc.chunkCount, 4);
    assert.ok(doc.indexedAt);

    await move({ status: "DELETING" });
    assert.equal(doc.deletedBy, "worker");
    assert.equal(doc.deletedAt, undefined);

    await move({ status: "DELETED" });
    assert.ok(doc.deletedAt);
  });

  it("rejects a transition that is not allowed", async () => {
    for (const [from, to] of [
      ["PENDING", "DELETED"],
      ["PROCESSING", "DELETING"],
      ["DELETED", "PROCESSING"],
    ] as const) {
      const previous = { ...newDocument({ status: from }), id: "doc-1" };

      await assert.rejects(
        updateKnowledgeDocumentStatus(previous, { status: to }, "a"),
        { statusCode: 409 },
      );
    }

    assert.equal(db.item.mock.callCount(), 0);
  });

  it("returns null on an ETag conflict", async () => {
    const stale = await createKnowledgeDocument(newDocument());
    await updateKnowledgeDocument(stale, { title: "Changed" }, "a");

    assert.equal(
      await updateKnowledgeDocumentStatus(
        stale,
        { status: "PROCESSING" },
        "worker",
      ),
      null,
    );
    assert.equal(db.documents.get("doc-1").status, "PENDING");
  });
});

describe("listing", () => {
  // Each call to fetchNext consumes the next page.
  function mockPages(pages: { ids: string[]; token?: string }[]) {
    let next = 0;

    return mock.method(knowledgeDocumentsContainer.items, "query", () => ({
      hasMoreResults: () => next < pages.length,
      fetchNext: async () => {
        const page = pages[next++]!;
        return {
          resources: page.ids.map((id) => ({ id })),
          continuationToken: page.token,
        };
      },
    }));
  }

  const argumentsOf = (query: ReturnType<typeof mockPages>, call = 0) =>
    query.mock.calls[call]!.arguments as unknown as [any, any];

  it("queries all partitions, newest first, with no filters", async () => {
    const query = mockPages([{ ids: ["a"] }]);

    const page = await listKnowledgeDocuments({ search: "  " }, 20);

    assert.deepEqual(page, {
      documents: [{ id: "a" }],
      continuationToken: null,
    });
    const [spec, options] = argumentsOf(query);
    assert.equal(
      spec.query,
      'SELECT * FROM c WHERE c.status != "DELETED" ORDER BY c.createdAt DESC',
    );
    assert.deepEqual(spec.parameters, []);
    assert.deepEqual(options, { enableQueryControl: true, maxItemCount: 20 });
  });

  it("passes every filter as a parameter", async () => {
    const query = mockPages([{ ids: [] }]);

    await listKnowledgeDocuments(
      {
        businessUnit: "hr",
        status: "INDEXED",
        accessLevel: "public",
        search: " leave' OR 1=1 ",
      },
      5,
    );

    const [spec] = argumentsOf(query);
    assert.match(spec.query, /c\.businessUnit = @businessUnit AND /);
    assert.match(spec.query, /c\.status = @status AND /);
    assert.match(spec.query, /c\.accessLevel = @accessLevel AND /);
    assert.match(spec.query, /CONTAINS\(c\.originalFileName, @search, true\)/);
    assert.doesNotMatch(spec.query, /leave|hr|INDEXED/);
    assert.deepEqual(spec.parameters, [
      { name: "@businessUnit", value: "hr" },
      { name: "@status", value: "INDEXED" },
      { name: "@accessLevel", value: "public" },
      { name: "@search", value: "leave' OR 1=1" },
    ]);
  });

  it("resumes from the returned token, only with the same filters", async () => {
    const query = mockPages([
      { ids: ["a"], token: "cosmos-token" },
      { ids: ["b"] },
    ]);
    const filters = { businessUnit: "hr" };

    const first = await listKnowledgeDocuments(filters, 1);
    assert.ok(first.continuationToken);
    assert.doesNotMatch(first.continuationToken, /cosmos-token/);

    for (const [other, token] of [
      [{ businessUnit: "finance" }, first.continuationToken],
      [filters, `${first.continuationToken}x`],
    ] as const) {
      await assert.rejects(listKnowledgeDocuments(other, 1, token), {
        statusCode: 400,
      });
    }

    const second = await listKnowledgeDocuments(
      filters,
      1,
      first.continuationToken,
    );

    assert.equal(
      argumentsOf(query, 1)[1].continuationToken,
      "cosmos-token",
    );
    assert.deepEqual(second.documents, [{ id: "b" }]);
    assert.equal(second.continuationToken, null);
  });

  it("reads past empty cross-partition pages", async () => {
    mockPages([{ ids: [], token: "t1" }, { ids: ["a"] }]);

    const page = await listKnowledgeDocuments({}, 10);

    assert.deepEqual(page.documents, [{ id: "a" }]);
  });
});

describe("physical deletion", () => {
  it("removes the record, and reports a missing one", async () => {
    await createKnowledgeDocument(newDocument());

    assert.equal(await deleteKnowledgeDocumentRecord("doc-1"), true);
    assert.equal(db.documents.size, 0);
    assert.equal(await deleteKnowledgeDocumentRecord("doc-1"), false);
  });

  it("passes on other errors", async () => {
    mock.method(knowledgeDocumentsContainer, "item", () => ({
      delete: async () => {
        throw cosmosError(429);
      },
    }));

    await assert.rejects(deleteKnowledgeDocumentRecord("doc-1"), { code: 429 });
  });
});
