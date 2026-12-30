import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { SearchClient } from "@azure/search-documents";
import OpenAI from "openai";

// The logger is on at its most verbose, and the SDK is asked to log everything.
process.env.LOG_LEVEL = "trace";
process.env.OPENAI_LOG = "debug";

const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { askQuestion } = await import("../services/ragService");
const { errorMiddleware } = await import("../middleware/errorMiddleware");
const { AppError } = await import("../utils/AppError");

const userContext = {
  userId: "user-1",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [],
};

const question = "SECRET-question";
const rewritten = "SECRET-rewritten";

let output = "";
let consoleOutput = "";
// What each provider call received.
let requests: any[] = [];
let failure: { call: number; error: () => Error } | undefined;
let searchError: Error | undefined;
let saved: any[] = [];

const completion = (content: string) => ({
  model: "test-model",
  choices: [{ finish_reason: "stop", message: { content } }],
});

beforeEach(() => {
  output = "";
  consoleOutput = "";
  requests = [];
  failure = undefined;
  searchError = undefined;
  saved = [];

  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    output += line;
  });
  for (const method of ["log", "info", "debug", "warn", "error"] as const) {
    mock.method(console, method, (...args: unknown[]) => {
      consoleOutput += JSON.stringify(args);
    });
  }

  mock.method(conversationsContainer, "item", () => ({
    read: async () => ({ resource: { id: "c1", userId: "user-1" } }),
    patch: async () => ({}),
  }));
  mock.method(messagesContainer.items, "query", () => ({
    fetchAll: async () => ({
      resources: [
        { role: "assistant", content: "SECRET-history-answer" },
        { role: "user", content: "SECRET-history-question" },
      ],
    }),
  }));
  mock.method(messagesContainer.items, "create", async (message: any) => {
    saved.push(message);
    return { resource: message };
  });

  mock.method((OpenAI as any).Chat.Completions.prototype, "create", async (body: any) => {
    requests.push(body);
    if (failure?.call === requests.length) throw failure.error();
    return completion(requests.length === 1 ? rewritten : "SECRET-answer");
  });
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
  mock.method(SearchClient.prototype, "search", async () => {
    if (searchError) throw searchError;
    return {
      results: [
        {
          document: { id: "1", documentId: "d1", title: "T", content: "C" },
          rerankerScore: 3,
        },
      ],
    };
  });
});

afterEach(() => mock.restoreAll());

const ask = () => askQuestion(question, userContext, "c1", "request-1");

// An SDK error that quotes the input in every place one can.
const providerError = (status: number) => () =>
  OpenAI.APIError.generate(
    status,
    {
      error: {
        message: `Bad input:\n    at ${question} ${rewritten}`,
        type: "invalid_request_error",
        code: "context_length_exceeded",
        param: question,
        metadata: { raw: "SECRET-history-question" },
      },
    },
    undefined,
    new Headers({ "x-request-id": "req_provider_1" }),
  );

function handle(error: Error) {
  let status = 0;
  const res: any = {
    headersSent: false,
    status(code: number) {
      status = code;
      return res;
    },
    json: () => res,
  };

  errorMiddleware(
    error,
    { id: "request-1", method: "POST", originalUrl: "/api/chat" } as any,
    res,
    () => {},
  );

  return status;
}

describe("chat logging", () => {
  it("keeps questions, history and prompts out on success", async () => {
    const result = await ask();

    // The behaviour is unchanged: the rewrite is searched, the original asked.
    assert.equal(result.answer, "SECRET-answer");
    assert.match(JSON.stringify(requests[1]), /SECRET-question/);
    assert.deepEqual(
      saved.map((m) => m.content),
      [question, "SECRET-answer"],
    );

    assert.match(output, /Question contextualized/);
    assert.match(output, /Answer generated successfully/);
    assert.doesNotMatch(output + consoleOutput, /SECRET/);
  });

  for (const [stage, call] of [
    ["query rewriting", 1],
    ["answer generation", 2],
  ] as const) {
    it(`keeps input out of provider errors during ${stage}`, async () => {
      const error = providerError(429)();
      failure = { call, error: () => error };

      await assert.rejects(ask(), (thrown) => thrown === error);
      handle(error);

      assert.doesNotMatch(output + consoleOutput, /SECRET/);
      assert.match(output, /"status":429/);
      assert.match(output, /"category":"rate_limit"/);
      assert.match(output, /"errorName":"RateLimitError"/);
      assert.match(output, /"code":"context_length_exceeded"/);
      assert.match(output, /"providerRequestId":"req_provider_1"/);
      assert.match(output, /"requestId":"request-1"/);
      assert.match(output, /"stack":"\s+at /);
      if (call === 2) assert.match(output, /"provider":"openrouter"/);
    });
  }

  it("keeps input out of search errors", async () => {
    searchError = Object.assign(new Error(`Cannot search '${rewritten}'`), {
      name: "RestError",
      statusCode: 503,
      details: { query: rewritten },
    });

    await assert.rejects(ask());
    handle(searchError);

    assert.doesNotMatch(output, /SECRET/);
    assert.match(output, /"errorName":"RestError"/);
    assert.match(output, /"status":503/);
  });

  it("answers errors as before and keeps application messages", () => {
    assert.equal(handle(new AppError("Conversation not found.", 404)), 404);
    assert.match(output, /Conversation not found\./);

    assert.equal(handle(new Error(question)), 500);
    assert.doesNotMatch(output, /SECRET/);
  });
});
