// An in-memory Blob service behind the real SDK client, so requests, headers and
// errors have their real shapes. Nothing leaves the process.
import "./testEnv";

import { Readable } from "node:stream";
import { mock } from "node:test";

import { BlobServiceClient } from "@azure/storage-blob";

import { documentContainerClient } from "../../config/blobStorage";

interface Request {
  url: string;
  method: string;
  headers: { get: (name: string) => string | undefined };
  body?: unknown;
}

export function fakeBlobStorage() {
  const blobs = new Map<string, { content: Buffer; contentType: string }>();
  const requests: Request[] = [];
  let failure: { status: number; code: string } | Error | undefined;

  const respond = (
    request: any,
    status: number,
    headers: Record<string, string> = {},
    content?: Buffer,
  ) => ({
    request,
    status,
    headers: { toJson: () => headers },
    ...(content && { readableStreamBody: Readable.from([content]) }),
  });

  const error = (request: any, status: number, code: string) => ({
    ...respond(request, status, {
      "x-ms-error-code": code,
      "content-type": "application/xml",
    }),
    bodyAsText:
      request.method === "HEAD"
        ? ""
        : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code} at ${request.url}</Message></Error>`,
  });

  const httpClient = {
    async sendRequest(request: any) {
      requests.push(request);

      if (failure instanceof Error) throw failure;
      if (failure) return error(request, failure.status, failure.code);

      const name = decodeURIComponent(new URL(request.url).pathname)
        .split("/")
        .slice(2)
        .join("/");
      const blob = blobs.get(name);

      if (request.method === "PUT") {
        if (blob && request.headers.get("if-none-match") === "*") {
          return error(request, 409, "BlobAlreadyExists");
        }
        blobs.set(name, {
          content: Buffer.from(request.body),
          contentType: request.headers.get("x-ms-blob-content-type"),
        });
        return respond(request, 201);
      }

      if (!blob) return error(request, 404, "BlobNotFound");

      if (request.method === "DELETE") {
        blobs.delete(name);
        return respond(request, 202);
      }

      return respond(
        request,
        200,
        {
          "content-type": blob.contentType,
          "content-length": String(blob.content.length),
          "last-modified": "Thu, 01 Jan 2026 00:00:00 GMT",
          etag: '"etag-1"',
        },
        request.method === "GET" ? blob.content : undefined,
      );
    },
  };

  const fake = BlobServiceClient.fromConnectionString(
    process.env.AZURE_STORAGE_CONNECTION_STRING!,
    {
      httpClient: httpClient as any,
      retryOptions: { maxTries: 1 },
    },
  ).getContainerClient("knowledge-documents");

  mock.method(documentContainerClient, "getBlockBlobClient", (name: string) =>
    fake.getBlockBlobClient(name),
  );

  return {
    blobs,
    requests,
    fail: (next: typeof failure) => {
      failure = next;
    },
  };
}
