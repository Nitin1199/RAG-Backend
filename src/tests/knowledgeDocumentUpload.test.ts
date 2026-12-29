import {
  catalogEntry,
  cosmosError,
  fakeUsersContainer,
  userProfile,
} from "./helpers/fakeUsersContainer";
import { fakeBlobStorage } from "./helpers/fakeBlobStorage";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { exportJWK, generateKeyPair, SignJWT } from "jose";

// The log assertions need the logger switched on.
process.env.LOG_LEVEL = "info";
const { default: app } = await import("../app");
const { config } = await import("../config/env");
const { knowledgeDocumentsContainer } = await import("../config/cosmos");
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");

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

let server: Server;
let url: string;
let db: ReturnType<typeof fakeUsersContainer>;
let storage: ReturnType<typeof fakeBlobStorage>;
let records: Map<string, any>;
let logs: string;
// Set to make the create fail; `stored` writes the record before failing.
let createFailure:
  | { code: number; stored?: boolean; before?: () => void }
  | undefined;

before(() => {
  server = app.listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/knowledge-documents`;
});

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  db = fakeUsersContainer();
  db.catalog.add(catalogEntry("businessUnit", "Engineering"));
  db.catalog.add(catalogEntry("businessUnit", "hr"));
  db.catalog.add(catalogEntry("businessUnit", "closed", { isActive: false }));
  db.catalog.add(catalogEntry("accessGroup", "engineering-team"));
  db.catalog.add(catalogEntry("accessGroup", "retired", { isActive: false }));
  db.add(userProfile("auth0|admin", { roles: ["user", "admin"] }));
  db.add(userProfile("auth0|user"));
  storage = fakeBlobStorage();
  records = new Map();
  createFailure = undefined;
  logs = "";

  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    logs += line;
  });
  mock.method(knowledgeDocumentsContainer.items, "create", async (doc: any) => {
    const saved = { ...structuredClone(doc), _etag: "etag-1" };

    if (createFailure) {
      createFailure.before?.();
      if (createFailure.stored) records.set(doc.id, saved);
      throw cosmosError(createFailure.code);
    }

    records.set(doc.id, saved);
    return { resource: saved };
  });
  mock.method(knowledgeDocumentsContainer, "item", (id: string) => ({
    read: async () => {
      if (!records.has(id)) throw cosmosError(404);
      return { resource: records.get(id) };
    },
  }));
});

afterEach(() => mock.restoreAll());

const metadata = {
  title: "Leave policy",
  description: "Annual leave",
  businessUnit: "Engineering",
  accessLevel: "internal",
  accessGroups: "[]",
};

interface FilePart {
  name: string;
  type: string;
  content: string | Uint8Array<ArrayBuffer>;
  field?: string;
}

const textFile: FilePart = {
  name: "policy.txt",
  type: "text/plain",
  content: "Twenty days.",
};

async function send(
  options: {
    sub?: string | null;
    fields?: Record<string, string | undefined>;
    files?: FilePart[];
    raw?: { contentType: string; body: string };
  } = {},
) {
  const { sub = "auth0|admin", fields = {}, files = [textFile], raw } = options;
  const form = new FormData();

  for (const [name, value] of Object.entries({ ...metadata, ...fields })) {
    if (value !== undefined) form.append(name, value);
  }

  for (const { name, type, content, field = "file" } of files) {
    form.append(field, new Blob([content], { type }), name);
  }

  const response = await realFetch(url, {
    method: "POST",
    headers: {
      ...(sub && { Authorization: `Bearer ${await token(sub)}` }),
      ...(raw && { "Content-Type": raw.contentType }),
    },
    body: raw ? raw.body : form,
  });

  return { status: response.status, body: (await response.json()) as any };
}

// A rejected upload leaves nothing behind.
async function assertRejected(
  options: Parameters<typeof send>[0],
  status: number,
  message?: RegExp,
) {
  const response = await send(options);

  assert.equal(response.status, status, JSON.stringify(response.body));
  assert.equal(response.body.success, false);

  if (message) {
    const messages = [
      response.body.message,
      ...response.body.errors.map((e: any) => e.message),
    ].join(" ");
    assert.match(messages, message);
  }

  assert.equal(storage.requests.length, 0);
  assert.equal(records.size, 0);
}

describe("knowledge document upload", () => {
  it("stores a .txt file and returns 202 with a PENDING document", async () => {
    const { status, body } = await send();

    assert.equal(status, 202);
    const { documentId } = body.data;
    assert.match(documentId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(body, {
      success: true,
      data: {
        documentId,
        title: "Leave policy",
        businessUnit: "Engineering",
        accessLevel: "internal",
        status: "PENDING",
        version: 1,
        chunkCount: 0,
      },
    });

    const blobName = `${documentId}/v1/original.txt`;
    const { _etag, createdAt, ...record } = records.get(documentId);
    assert.equal(new Date(createdAt).toISOString(), createdAt);
    assert.deepEqual(record, {
      id: documentId,
      documentId,
      title: "Leave policy",
      description: "Annual leave",
      originalFileName: "policy.txt",
      blobName,
      contentType: "text/plain; charset=utf-8",
      fileSizeBytes: 12,
      contentHash: createHash("sha256").update("Twenty days.").digest("hex"),
      businessUnit: "Engineering",
      accessLevel: "internal",
      accessGroups: [],
      status: "PENDING",
      version: 1,
      chunkCount: 0,
      attemptCount: 0,
      uploadedBy: "auth0|admin",
      updatedBy: "auth0|admin",
      updatedAt: createdAt,
      statusHistory: [
        {
          status: "PENDING",
          at: createdAt,
          version: 1,
          by: "auth0|admin",
          event: "uploaded",
        },
      ],
    });
    assert.equal(storage.blobs.get(blobName)!.content.toString(), "Twenty days.");
  });

  it("stores a .md file, keeping a non-ASCII name", async () => {
    const { status, body } = await send({
      files: [{ name: "Résumé.MD", type: "text/markdown", content: "# Hi" }],
    });

    assert.equal(status, 202);
    const record = records.get(body.data.documentId);
    assert.equal(record.originalFileName, "Résumé.MD");
    assert.equal(record.contentType, "text/markdown; charset=utf-8");
    assert.ok(storage.blobs.has(`${record.documentId}/v1/original.md`));
  });

  it("accepts a file of exactly 1 MB", async () => {
    const files = [{ ...textFile, content: "a".repeat(1024 * 1024) }];

    assert.equal((await send({ files })).status, 202);
  });

  const binary = [
    ["pdf", "application/pdf", "%PDF-"],
    [
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "PK\u0003\u0004",
    ],
  ] as const;

  for (const [extension, type, signature] of binary) {
    const file = (bytes: number) => ({
      name: `policy.${extension}`,
      type,
      content: signature + "a".repeat(bytes - signature.length),
    });

    it(`stores a .${extension} file of exactly 4 MB`, async () => {
      const { status, body } = await send({ files: [file(4 * 1024 * 1024)] });

      assert.equal(status, 202);
      const record = records.get(body.data.documentId);
      assert.equal(record.contentType, type);
      assert.ok(
        storage.blobs.has(`${record.documentId}/v1/original.${extension}`),
      );
    });

    it(`returns 413 for a .${extension} file over 4 MB`, async () => {
      await assertRejected(
        { files: [file(4 * 1024 * 1024 + 1)] },
        413,
        /4 MB/,
      );
    });
  }

  it("lets an administrator upload for another business unit", async () => {
    const { status, body } = await send({
      fields: {
        businessUnit: "hr",
        accessLevel: "restricted",
        accessGroups: '["engineering-team","engineering-team"]',
      },
    });

    assert.equal(status, 202);
    const record = records.get(body.data.documentId);
    assert.equal(record.businessUnit, "hr");
    assert.deepEqual(record.accessGroups, ["engineering-team"]);
  });

  it("defaults description and accessGroups", async () => {
    const { status, body } = await send({
      fields: { description: undefined, accessGroups: undefined },
    });

    assert.equal(status, 202);
    const record = records.get(body.data.documentId);
    assert.equal(record.description, "");
    assert.deepEqual(record.accessGroups, []);
  });

  it("requires an authenticated administrator", async () => {
    await assertRejected({ sub: null }, 401);
    await assertRejected({ sub: "auth0|user" }, 403);
  });

  it("rejects values only the server may set", async () => {
    for (const name of [
      "uploadedBy",
      "documentId",
      "blobName",
      "version",
      "status",
      "contentHash",
    ]) {
      await assertRejected({ fields: { [name]: "x" } }, 400);
    }
  });

  it("rejects business units that are unknown or inactive", async () => {
    await assertRejected(
      { fields: { businessUnit: "nope" } },
      400,
      /does not exist/,
    );
    await assertRejected(
      { fields: { businessUnit: "closed" } },
      400,
      /inactive/,
    );
  });

  it("rejects invalid metadata", async () => {
    await assertRejected({ fields: { accessLevel: "secret" } }, 400, /accessLevel/);
    await assertRejected({ fields: { title: "  " } }, 400, /title/);
    await assertRejected({ fields: { title: undefined } }, 400, /title/);

    for (const accessGroups of ["not json", '"engineering-team"', "[1]"]) {
      await assertRejected({ fields: { accessGroups } }, 400);
    }
  });

  it("requires a group for confidential and restricted", async () => {
    for (const accessLevel of ["confidential", "restricted"]) {
      await assertRejected(
        { fields: { accessLevel } },
        400,
        /needs at least one access group/,
      );
    }
  });

  it("rejects access groups that are unknown or inactive", async () => {
    for (const group of ["nope", "retired"]) {
      await assertRejected(
        {
          fields: {
            accessLevel: "confidential",
            accessGroups: JSON.stringify([group]),
          },
        },
        400,
        /Access group/,
      );
    }
  });

  it("rejects bad files", async () => {
    await assertRejected({ files: [] }, 400, /file is required/i);

    const cases: [Partial<FilePart>, RegExp][] = [
      [{ name: "policy.rtf" }, /Only .txt, .md, .pdf and .docx/],
      [{ name: "policy.pdf", type: "application/pdf" }, /not a .pdf file/],
      [{ type: "application/pdf" }, /content type/],
      [{ content: "" }, /empty/],
      [{ content: new Uint8Array([0xff, 0xfe, 0x41]) }, /UTF-8/],
      [{ content: "a\0b" }, /UTF-8/],
    ];

    for (const [change, message] of cases) {
      await assertRejected({ files: [{ ...textFile, ...change }] }, 400, message);
    }
  });

  it("returns 413 for an oversized file", async () => {
    const files = [{ ...textFile, content: "a".repeat(1024 * 1024 + 1) }];

    await assertRejected({ files }, 413, /1 MB/);
  });

  it("returns 400 or 413 for multipart misuse", async () => {
    await assertRejected({ files: [textFile, textFile] }, 400);
    await assertRejected({ files: [{ ...textFile, field: "other" }] }, 400);
    await assertRejected({ fields: { extra: "x" } }, 400);
    await assertRejected({ fields: { "title[a]": "x" } }, 400);
    await assertRejected({ fields: { title: "a".repeat(17 * 1024) } }, 413);

    for (const [contentType, body] of [
      ["application/json", "{}"],
      ["multipart/form-data", "no boundary"],
      ["multipart/form-data; boundary=x", "--x\r\nbroken header\r\n\r\n"],
      [
        "multipart/form-data; boundary=x",
        '--x\r\nContent-Disposition: form-data; name="title"\r\n\r\ncut off',
      ],
    ] as const) {
      await assertRejected({ raw: { contentType, body } }, 400);
    }
  });
});

describe("knowledge document upload failures", () => {
  it("creates no record when the blob upload fails", async () => {
    storage.fail({ status: 500, code: "InternalError" });

    const { status, body } = await send();

    assert.equal(status, 503);
    assert.equal(body.message, "Document storage is unavailable.");
    assert.equal(records.size, 0);
    assert.equal(logs.includes("test.invalid"), false);
  });

  it("deletes the blob when the record cannot be created", async () => {
    createFailure = { code: 500 };

    const { status, body } = await send();

    assert.equal(status, 503);
    assert.equal(body.success, false);
    assert.equal(storage.blobs.size, 0);
    assert.deepEqual(
      storage.requests.map((r) => r.method),
      ["PUT", "DELETE"],
    );
  });

  it("returns 409 for a duplicate document ID and removes only its blob", async () => {
    createFailure = { code: 409 };

    assert.equal((await send()).status, 409);
    assert.equal(storage.blobs.size, 0);
  });

  it("logs an orphaned blob when cleanup also fails", async () => {
    createFailure = {
      code: 500,
      before: () => storage.fail({ status: 500, code: "InternalError" }),
    };

    const { status, body } = await send();

    assert.equal(status, 503);
    assert.equal(body.message, "The document could not be saved. Try again.");
    assert.equal(storage.blobs.size, 1);

    const entry = logs
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((line) => line.event === "orphaned_document_blob");

    assert.ok(storage.blobs.has(`${entry.documentId}/v1/original.txt`));
    // No account URL, file content or user ID.
    for (const secret of ["test.invalid", "Twenty days", "auth0|admin"]) {
      assert.equal(logs.includes(secret), false, secret);
    }
  });

  it("keeps the blob when a failed create had written the record", async () => {
    createFailure = { code: 409, stored: true };

    const { status, body } = await send();

    assert.equal(status, 202);
    assert.equal(body.data.status, "PENDING");
    assert.equal(storage.blobs.size, 1);
  });
});
