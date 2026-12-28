import "./helpers/testEnv";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it, mock } from "node:test";

import { SearchClient } from "@azure/search-documents";
import OpenAI from "openai";

// Unlike the other tests, this one needs the logger switched on.
process.env.LOG_LEVEL = "info";
const { default: app } = await import("../app");
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { searchDocuments } = await import("../services/vectorSearchService");

let output = "";
mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
  output += line;
});

const server = app.listen(0);
let baseUrl: string;

before(() => {
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  mock.restoreAll();
});

// pino-http logs when the response has finished, just after the client has it.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("logging", () => {
  it("leaves user IDs and query strings out", async () => {
    output = "";
    await fetch(`${baseUrl}/api/admin/users/auth0%7CSECRET/deactivate?q=HIDDEN`, {
      method: "PATCH",
    });
    await settle();

    assert.match(output, /\/api\/admin\/users\/:userId\/deactivate/);
    assert.doesNotMatch(output, /SECRET|HIDDEN/);
  });

  it("leaves the search filter and access groups out", async () => {
    mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
      data: [{ embedding: new Array(1536).fill(0) }],
    }));
    mock.method(SearchClient.prototype, "search", async () => ({
      results: [],
    }));
    output = "";

    await searchDocuments("question", {
      userId: "SECRET-user",
      businessUnit: "SECRET-unit",
      isEmployee: true,
      accessGroups: ["SECRET-group"],
    });

    assert.match(output, /Search started/);
    assert.doesNotMatch(output, /SECRET|accessGroups|accessLevel/);
  });

  it("answers 400 to malformed JSON without logging the body", async () => {
    for (const body of ['{"q":"SECRET"', "SECRET"]) {
      output = "";
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      await settle();

      assert.equal(response.status, 400);
      assert.match(output, /entity\.parse\.failed/);
      assert.doesNotMatch(output, /SECRET/);
    }
  });
});
