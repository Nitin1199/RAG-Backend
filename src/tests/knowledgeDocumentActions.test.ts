import { fakeBlobStorage } from "./helpers/fakeBlobStorage";
import {
  catalogEntry,
  fakeUsersContainer,
  userProfile,
} from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { SearchClient } from "@azure/search-documents";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import OpenAI from "openai";

const { default: app } = await import("../app");
const { config } = await import("../config/env");
const { processKnowledgeDocument } = await import(
  "../services/knowledgeDocumentProcessingService"
);

const issuer = `https://${config.authDomain}/`;
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" };

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) =>
  String(input).startsWith(issuer)
    ? Response.json({ keys: [jwk] })
    : realFetch(input, init);

function token(sub: string) {
  return new SignJWT({ permissions: ["access:rag"] })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(config.authAudience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keys.privateKey);
}

let server: Server;
let url: string;
let db: ReturnType<typeof fakeUsersContainer>;
let storage: ReturnType<typeof fakeBlobStorage>;
let index: Map<string, any>;
// Set to make that call fail.
let failing: "embedding" | "indexing" | "deletion" | null;

before(() => {
  server = app.listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/knowledge-documents`;
});

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

const results = (keys: string[], succeeded = true) => ({
  results: keys.map((key) => ({ key, succeeded, statusCode: succeeded ? 200 : 503 })),
});

beforeEach(() => {
  db = fakeUsersContainer();
  db.catalog.add(catalogEntry("businessUnit", "hr"));
  db.add(userProfile("auth0|admin", { name: "Ada", roles: ["user", "admin"] }));
  db.add(userProfile("auth0|user"));
  storage = fakeBlobStorage();
  index = new Map();
  failing = null;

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
    const ids = chunks.map((chunk) => chunk.id);
    if (failing === "indexing") return results(ids, false);
    for (const chunk of chunks) index.set(chunk.id, chunk);
    return results(ids);
  });
  mock.method(SearchClient.prototype, "deleteDocuments", async (_: string, keys: string[]) => {
    if (failing === "deletion") throw new Error("unavailable");
    for (const key of keys) index.delete(key);
    return results(keys);
  });
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => {
    if (failing === "embedding") throw new Error("unavailable");
    return { data: [{ embedding: new Array(1536).fill(0) }] };
  });
});

afterEach(() => mock.restoreAll());

function add(overrides: Record<string, any> = {}): string {
  const documentId = randomUUID();
  const blobName = `${documentId}/v1/original.txt`;
  const content = Buffer.from("old words ".repeat(300));

  storage.blobs.set(blobName, {
    content,
    contentType: "text/plain; charset=utf-8",
  });
  db.knowledgeDocuments.add({
    documentId,
    title: "Leave policy",
    description: "",
    originalFileName: "leave.txt",
    blobName,
    contentType: "text/plain; charset=utf-8",
    fileSizeBytes: content.length,
    contentHash: createHash("sha256").update(content).digest("hex"),
    businessUnit: "hr",
    accessLevel: "internal",
    accessGroups: [],
    status: "PENDING",
    version: 1,
    chunkCount: 0,
    attemptCount: 0,
    uploadedBy: "auth0|admin",
    updatedBy: "auth0|admin",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });

  return documentId;
}

async function indexed() {
  const id = add();
  assert.equal(await processKnowledgeDocument(id), "indexed");
  return id;
}

const record = (id: string) => db.knowledgeDocuments.documents.get(id);
const chunkTexts = () => [...index.values()].map((chunk) => chunk.content).join(" ");

async function call(method: string, path: string, body?: FormData, sub: string | null = "auth0|admin") {
  const response = await realFetch(`${url}/${path}`, {
    method,
    headers: sub ? { Authorization: `Bearer ${await token(sub)}` } : {},
    ...(body && { body }),
  });
  const text = await response.text();

  return { status: response.status, body: text ? (JSON.parse(text) as any) : null };
}

function fileForm(name = "leave-v2.txt", text = "new words ".repeat(50)) {
  const form = new FormData();
  form.append("file", new Blob([text], { type: "text/plain" }), name);
  return form;
}

describe("document details", () => {
  it("returns the times of each step", async () => {
    const id = await indexed();

    const { status, body } = await call("GET", id);

    assert.equal(status, 200);
    assert.equal(body.data.searchableVersion, 1);
    assert.equal(body.data.uploadedByName, "Ada");
    assert.ok(body.data.indexingStartedAt <= body.data.indexedAt);
    assert.deepEqual(body.data.previousVersions, []);
    assert.equal(body.data.blobName, undefined);
  });

  it("answers 404 and 400 for unknown and malformed IDs", async () => {
    assert.equal((await call("GET", randomUUID())).status, 404);
    assert.equal((await call("GET", "nope")).status, 400);
  });

  it("is for administrators only, as are the actions", async () => {
    const id = await indexed();

    for (const [method, path] of [
      ["GET", id],
      ["DELETE", id],
      ["POST", `${id}/reindex`],
      ["POST", `${id}/versions`],
    ] as const) {
      assert.equal((await call(method, path, undefined, "auth0|user")).status, 403);
      assert.equal((await call(method, path, undefined, null)).status, 401);
    }
    assert.equal(record(id).status, "INDEXED");
  });
});

describe("status history", () => {
  const steps = async (id: string) =>
    (await call("GET", id)).body.data.statusHistory.map(
      (entry: any) => [entry.status, entry.version, entry.event],
    );

  it("keeps every change across a reindex, a failure and a delete", async () => {
    const id = await indexed();
    await call("POST", `${id}/reindex`);
    await processKnowledgeDocument(id);
    await call("POST", `${id}/versions`, fileForm());
    failing = "embedding";
    await processKnowledgeDocument(id);
    failing = null;
    await call("DELETE", id);

    assert.deepEqual(await steps(id), [
      // The fixture has no history of its own, so its upload is rebuilt.
      ["PENDING", 1, "uploaded"],
      ["PROCESSING", 1, null],
      ["INDEXED", 1, null],
      ["PENDING", 1, "reindex"],
      ["PROCESSING", 1, null],
      ["INDEXED", 1, null],
      ["PENDING", 2, "new-version"],
      ["PROCESSING", 2, null],
      ["FAILED", 2, null],
      ["DELETING", 2, null],
      ["DELETED", 2, null],
    ]);
  });

  it("is rebuilt from the known times of an older record", async () => {
    const id = add({
      status: "INDEXED",
      indexedAt: "2026-01-01T00:01:00.000Z",
    });

    assert.deepEqual(await steps(id), [
      ["PENDING", 1, "uploaded"],
      ["INDEXED", 1, null],
    ]);
  });
});

describe("reindex", () => {
  it("queues the document again and indexes it", async () => {
    const id = await indexed();

    const { status, body } = await call("POST", `${id}/reindex`);

    assert.equal(status, 202);
    assert.equal(body.data.status, "PENDING");
    assert.equal(body.data.searchableVersion, 1);
    assert.equal(body.data.indexedAt, null);
    assert.ok(body.data.queuedAt);
    assert.ok(body.data.chunkCount > 0);
    assert.equal(record(id).attemptCount, 0);
    assert.equal(await processKnowledgeDocument(id), "indexed");
  });

  it("is refused while pending or processing", async () => {
    for (const status of ["PENDING", "PROCESSING", "DELETING", "DELETED"]) {
      assert.equal((await call("POST", `${add({ status })}/reindex`)).status, 409, status);
    }
  });

  it("is refused if the business unit is no longer active", async () => {
    const id = add({ status: "FAILED", businessUnit: "gone" });

    assert.equal((await call("POST", `${id}/reindex`)).status, 400);
    assert.equal(record(id).status, "FAILED");
  });
});

describe("new version", () => {
  it("keeps the old file and history, and replaces the chunks", async () => {
    const id = await indexed();

    const { status, body } = await call("POST", `${id}/versions`, fileForm());

    assert.equal(status, 202);
    assert.equal(body.data.version, 2);
    assert.equal(body.data.searchableVersion, 1);
    assert.equal(body.data.previousVersions[0].version, 1);
    assert.equal(body.data.previousVersions[0].status, "INDEXED");
    assert.ok(body.data.previousVersions[0].indexedAt);
    assert.equal(storage.blobs.size, 2);
    assert.match(chunkTexts(), /old words/);

    assert.equal(await processKnowledgeDocument(id), "indexed");
    assert.equal(record(id).indexedVersion, 2);
    assert.doesNotMatch(chunkTexts(), /old words/);
    assert.match(chunkTexts(), /new words/);
  });

  it("keeps the old version searchable if the new one fails before indexing", async () => {
    const id = await indexed();
    await call("POST", `${id}/versions`, fileForm());
    failing = "embedding";

    assert.equal(await processKnowledgeDocument(id), "failed");

    assert.match(chunkTexts(), /old words/);
    assert.equal(record(id).indexedVersion, 1);
    assert.match(record(id).errorMessage, /Version 1 is still searchable/);
    assert.ok(record(id).failedAt);
  });

  it("leaves nothing searchable if indexing itself fails", async () => {
    const id = await indexed();
    await call("POST", `${id}/versions`, fileForm());
    failing = "indexing";

    assert.equal(await processKnowledgeDocument(id), "failed");

    assert.equal(index.size, 0);
    assert.equal(record(id).indexedVersion, undefined);
    assert.equal(record(id).chunkCount, 0);
  });

  it("rejects a bad file or a busy document, storing nothing", async () => {
    const id = await indexed();

    assert.equal((await call("POST", `${id}/versions`, fileForm("a.pdf"))).status, 400);
    assert.equal((await call("POST", `${id}/versions`, new FormData())).status, 400);
    assert.equal((await call("POST", `${add()}/versions`, fileForm())).status, 409);
    assert.equal(storage.blobs.size, 2);
    assert.equal(record(id).version, 1);
  });
});

describe("delete", () => {
  it("removes chunks and every file, and keeps the record", async () => {
    const id = await indexed();
    await call("POST", `${id}/versions`, fileForm());
    await processKnowledgeDocument(id);

    assert.equal((await call("DELETE", id)).status, 204);

    assert.equal(index.size, 0);
    assert.equal(storage.blobs.size, 0);
    assert.equal(record(id).status, "DELETED");
    assert.equal(record(id).deletedBy, "auth0|admin");
    assert.equal((await call("GET", id)).body.data.searchableVersion, null);
    assert.equal((await call("DELETE", id)).status, 409);
  });

  it("can be repeated after search fails", async () => {
    const id = await indexed();
    failing = "deletion";

    assert.equal((await call("DELETE", id)).status, 503);
    assert.equal(record(id).status, "DELETING");
    assert.equal(storage.blobs.size, 1);

    failing = null;
    assert.equal((await call("DELETE", id)).status, 204);
    assert.equal(record(id).status, "DELETED");
  });

  it("is refused while the document is processed", async () => {
    const id = add({ status: "PROCESSING" });

    assert.equal((await call("DELETE", id)).status, 409);
    assert.equal(storage.blobs.size, 1);
  });
});
