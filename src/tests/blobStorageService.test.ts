import "./helpers/testEnv";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, beforeEach, describe, it, mock } from "node:test";

import { fakeBlobStorage } from "./helpers/fakeBlobStorage";

// The log assertions need the logger switched on.
process.env.LOG_LEVEL = "info";
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { AppError } = await import("../utils/AppError");
const {
  deleteDocumentBlob,
  documentBlobExists,
  downloadDocumentBlob,
  getDocumentBlobProperties,
  uploadDocumentBlob,
} = await import("../services/blobStorageService");

let output = "";

describe("blob storage service", () => {
  let storage: ReturnType<typeof fakeBlobStorage>;

  const documentId = randomUUID();
  const blobName = `${documentId}/v1/original.txt`;

  const upload = (overrides: object = {}) =>
    uploadDocumentBlob({
      documentId,
      version: 1,
      originalFileName: "Quarterly SECRET-name.txt",
      contentType: "text/plain",
      content: Buffer.from("hello"),
      ...overrides,
    });

  const rejectsWith = (
    promise: Promise<unknown>,
    statusCode: number,
    message?: RegExp,
  ) =>
    assert.rejects(promise, (error: any) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.statusCode, statusCode);
      if (message) assert.match(error.message, message);
      assert.equal(error.cause, undefined);
      return true;
    });

  beforeEach(() => {
    mock.restoreAll();
    output = "";
    mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
      output += line;
    });
    storage = fakeBlobStorage();
  });

  after(() => mock.restoreAll());

  it("uploads under a server-generated name with the content type", async () => {
    const result = await upload();

    assert.deepEqual(result, {
      blobName,
      contentType: "text/plain; charset=utf-8",
      fileSizeBytes: 5,
      contentHash: createHash("sha256").update("hello").digest("hex"),
    });
    assert.deepEqual([...storage.blobs.keys()], [blobName]);
    assert.equal(storage.blobs.get(blobName)!.contentType, result.contentType);

    const [request] = storage.requests;
    assert.equal(request!.headers.get("if-none-match"), "*");
    assert.equal(request!.headers.get("x-ms-blob-public-access"), undefined);
    assert.doesNotMatch(request!.url, /SECRET|Quarterly/);
  });

  it("names versions and Markdown files by document, version and type", async () => {
    for (const contentType of ["text/markdown", "text/plain; charset=UTF-8"]) {
      storage.blobs.clear();

      const result = await upload({
        version: 12,
        originalFileName: "Notes.final.MD",
        contentType,
      });

      assert.equal(result.blobName, `${documentId}/v12/original.md`);
      assert.equal(result.contentType, "text/markdown; charset=utf-8");
    }
  });

  it("accepts a file of exactly 1 MB", async () => {
    const result = await upload({ content: Buffer.alloc(1024 * 1024, "a") });

    assert.equal(result.fileSizeBytes, 1024 * 1024);
  });

  it("rejects invalid files before calling Azure", async () => {
    const cases: [object, RegExp][] = [
      [{ originalFileName: "a.pdf" }, /not a \.pdf file/],
      [{ originalFileName: "a.txt.exe" }, /Only \.txt, \.md, \.pdf and \.docx/],
      [{ originalFileName: "txt" }, /Only \.txt, \.md, \.pdf and \.docx/],
      [{ originalFileName: "../../a.txt" }, /invalid characters/],
      [{ originalFileName: "a\r\n.txt" }, /invalid characters/],
      [{ originalFileName: `${"a".repeat(252)}.txt` }, /too long/],
      [{ contentType: "application/pdf" }, /does not match/],
      [{ contentType: "application/octet-stream" }, /does not match/],
      [{ contentType: "text/markdown" }, /does not match/],
      [{ content: Buffer.alloc(0) }, /empty/],
      [{ content: Buffer.alloc(1024 * 1024 + 1, "a") }, /larger than 1 MB/],
      [{ content: Buffer.from([0xff, 0xd8, 0xff]) }, /not UTF-8 text/],
      [{ content: Buffer.from("a\0b") }, /not UTF-8 text/],
    ];

    for (const [overrides, message] of cases) {
      await rejectsWith(upload(overrides), 400, message);
    }

    assert.equal(storage.requests.length, 0);
  });

  it("rejects IDs, versions and blob names it did not generate", async () => {
    await rejectsWith(upload({ documentId: "../other" }), 400);
    await rejectsWith(upload({ documentId: "report.txt" }), 400);
    await rejectsWith(upload({ version: 0 }), 400);
    await rejectsWith(upload({ version: 1.5 }), 400);

    for (const name of ["report.txt", `${documentId}/v1/../x.txt`]) {
      for (const operation of [
        downloadDocumentBlob,
        deleteDocumentBlob,
        getDocumentBlobProperties,
        documentBlobExists,
      ]) {
        await rejectsWith(operation(name), 400);
      }
    }

    assert.equal(storage.requests.length, 0);
  });

  it("does not overwrite an existing blob", async () => {
    await upload();

    await rejectsWith(
      upload({ content: Buffer.from("replaced") }),
      409,
      /already stored/,
    );
    assert.equal(storage.blobs.get(blobName)!.content.toString(), "hello");
  });

  it("downloads the stored bytes", async () => {
    await upload();

    assert.deepEqual(await downloadDocumentBlob(blobName), {
      content: Buffer.from("hello"),
      contentType: "text/plain; charset=utf-8",
      fileSizeBytes: 5,
    });
  });

  it("refuses to download a blob over the limit", async () => {
    storage.blobs.set(blobName, {
      content: Buffer.alloc(1024 * 1024 + 1),
      contentType: "text/plain",
    });

    await rejectsWith(downloadDocumentBlob(blobName), 503);
  });

  it("reads properties and existence", async () => {
    await upload();

    assert.equal(await documentBlobExists(blobName), true);
    assert.deepEqual(await getDocumentBlobProperties(blobName), {
      blobName,
      contentType: "text/plain; charset=utf-8",
      fileSizeBytes: 5,
      lastModified: new Date("2026-01-01T00:00:00.000Z"),
      etag: '"etag-1"',
    });
  });

  it("deletes a blob and its snapshots", async () => {
    await upload();

    assert.equal(await deleteDocumentBlob(blobName), true);
    assert.equal(storage.blobs.size, 0);
    assert.equal(
      storage.requests.at(-1)!.headers.get("x-ms-delete-snapshots"),
      "include",
    );
  });

  it("reports a missing blob", async () => {
    assert.equal(await documentBlobExists(blobName), false);
    assert.equal(await deleteDocumentBlob(blobName), false);
    await rejectsWith(downloadDocumentBlob(blobName), 404);
    await rejectsWith(getDocumentBlobProperties(blobName), 404);
  });

  it("hides Azure errors and keeps credentials out of the logs", async () => {
    const operations = [
      () => upload(),
      () => downloadDocumentBlob(blobName),
      () => deleteDocumentBlob(blobName),
      () => getDocumentBlobProperties(blobName),
      () => documentBlobExists(blobName),
    ];
    const failures = [
      { status: 403, code: "AuthenticationFailed" },
      { status: 404, code: "ContainerNotFound" },
      { status: 500, code: "InternalError" },
      new Error("connect failed: AccountKey=SECRET-key"),
    ];

    for (const failure of failures) {
      storage.fail(failure);

      for (const operation of operations) {
        output = "";
        await rejectsWith(operation(), 503, /^Document storage is unavailable\.$/);

        assert.match(output, /Storage operation failed/);
        if (!(failure instanceof Error)) {
          assert.match(output, new RegExp(failure.code));
        }
        assert.doesNotMatch(
          output,
          /SECRET|AccountKey|SharedKey|authorization|testaccount|test\.invalid/i,
        );
      }
    }

    // The requests really were signed, so there was something to leak.
    assert.match(storage.requests[0]!.headers.get("authorization")!, /^SharedKey/);
  });
});
