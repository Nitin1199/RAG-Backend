import {
  catalogEntry,
  fakeUsersContainer,
  userProfile,
} from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { exportJWK, generateKeyPair, SignJWT } from "jose";

const { default: app } = await import("../app");
const { config } = await import("../config/env");
const { knowledgeDocumentsContainer } = await import("../config/cosmos");

const issuer = `https://${config.authDomain}/`;
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" };

// Serve the signing key in place of Auth0. Other requests pass through.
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

const record = (documentId: string) => ({
  id: documentId,
  documentId,
  title: "Leave policy",
  description: "",
  originalFileName: "policy.txt",
  blobName: "secret/v1/original.txt",
  contentType: "text/plain; charset=utf-8",
  contentHash: "secret-hash",
  fileSizeBytes: 12,
  businessUnit: "bu-1",
  accessLevel: "confidential",
  accessGroups: ["g-1"],
  status: "FAILED",
  errorMessage: "Indexing: failed.",
  version: 1,
  chunkCount: 0,
  attemptCount: 1,
  uploadedBy: "auth0|admin",
  updatedBy: "auth0|admin",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  _etag: "etag",
});

let server: Server;
let url: string;
// Cosmos pages, served in order; the token is the index of the next one.
let pages: ReturnType<typeof record>[][];
let queries: { spec: any; options: any }[];

before(() => {
  server = app.listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/knowledge-documents`;
});

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  const db = fakeUsersContainer();
  db.catalog.add(catalogEntry("businessUnit", "bu-1", { label: "Finance" }));
  db.catalog.add(catalogEntry("accessGroup", "g-1", { label: "Leads" }));
  db.add(userProfile("auth0|admin", { name: "Ada", roles: ["user", "admin"] }));
  db.add(userProfile("auth0|user"));
  pages = [[record("a")]];
  queries = [];

  mock.method(knowledgeDocumentsContainer.items, "query", (spec: any, options: any) => {
    queries.push({ spec, options });
    let next = Number(options.continuationToken ?? 0);

    return {
      hasMoreResults: () => next < pages.length,
      fetchNext: async () => {
        const resources = pages[next++];
        return {
          resources,
          continuationToken: next < pages.length ? String(next) : undefined,
        };
      },
    };
  });
});

afterEach(() => mock.restoreAll());

async function list(query = "", sub: string | null = "auth0|admin") {
  const response = await realFetch(`${url}${query}`, {
    headers: sub ? { Authorization: `Bearer ${await token(sub)}` } : {},
  });

  return { status: response.status, body: (await response.json()) as any };
}

describe("knowledge document list", () => {
  it("returns documents with labels and without storage details", async () => {
    const { status, body } = await list();

    assert.equal(status, 200);
    assert.deepEqual(body, {
      success: true,
      data: {
        items: [
          {
            documentId: "a",
            title: "Leave policy",
            description: "",
            originalFileName: "policy.txt",
            fileSizeBytes: 12,
            businessUnit: "bu-1",
            accessLevel: "confidential",
            accessGroups: ["g-1"],
            businessUnitLabel: "Finance",
            accessGroupLabels: ["Leads"],
            status: "FAILED",
            statusSince: "2026-01-02T00:00:00.000Z",
            version: 1,
            searchableVersion: null,
            chunkCount: 0,
            uploadedBy: "auth0|admin",
            uploadedByName: "Ada",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
            versionUploadedAt: "2026-01-01T00:00:00.000Z",
            queuedAt: null,
            indexingStartedAt: null,
            processingStartedAt: null,
            indexedAt: null,
            failedAt: null,
            deletedAt: null,
            errorMessage: "Indexing: failed.",
          },
        ],
        continuationToken: null,
      },
    });
    assert.equal(queries[0]!.options.maxItemCount, 20);
  });

  it("passes the filters as query parameters and clamps the limit", async () => {
    await list("?businessUnit=bu-1&accessLevel=public&status=INDEXED&search=%20leave%20&limit=500");

    const { spec, options } = queries[0]!;
    assert.deepEqual(
      spec.parameters.map((p: any) => p.value),
      ["bu-1", "INDEXED", "public", "leave"],
    );
    assert.equal(options.maxItemCount, 100);
  });

  it("pages with a token that only works with the same filters", async () => {
    pages = [[record("a")], [record("b")]];

    const first = await list("?status=FAILED&limit=1");
    const next = encodeURIComponent(first.body.data.continuationToken);
    const second = await list(`?status=FAILED&limit=1&continuationToken=${next}`);

    assert.equal(second.body.data.items[0].documentId, "b");
    assert.equal(second.body.data.continuationToken, null);

    const other = await list(`?status=INDEXED&continuationToken=${next}`);
    assert.equal(other.status, 400);
    assert.equal((await list("?continuationToken=forged.token")).status, 400);
  });

  it("rejects invalid queries", async () => {
    for (const query of [
      "?status=pending",
      "?accessLevel=secret",
      "?limit=0",
      "?limit=abc",
      "?businessUnit=",
      `?search=${"a".repeat(201)}`,
      "?status=FAILED&status=INDEXED",
      "?uploadedBy=x",
    ]) {
      assert.equal((await list(query)).status, 400, query);
    }

    assert.equal(queries.length, 0);
  });

  it("is for administrators only", async () => {
    assert.equal((await list("", null)).status, 401);
    assert.equal((await list("", "auth0|user")).status, 403);
    assert.equal(queries.length, 0);
  });
});
