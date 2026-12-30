import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { TextAnalysisClient } from "@azure/ai-language-text";
import { SearchClient } from "@azure/search-documents";
import OpenAI from "openai";

// Detection on, against the dummy endpoint, with the logger at its most verbose.
process.env.PII_MODE = "detect";
process.env.LOG_LEVEL = "trace";

const { config } = await import("../config/env");
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { piiService } = await import("../services/piiService");
const { askQuestion } = await import("../services/ragService");

const userContext = {
  userId: "user-1",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [],
};

// Double spaces and a line break would show any normalising. No outer space:
// request validation has already trimmed it.
const question =
  "SECRET  mail SECRET@example.com,\n call +1 425 555 0100 SECRET";
const rewritten = "SECRET-rewritten";
const detectPii = config.pii;

// The provider calls, in order.
let calls: string[];
let analyzed: any[];
let completions: any[];
let embedded: string[];
let searched: string[];
let saved: any[];
let titles: string[];
let history: object[];
let output: string;
let analyze: () => Promise<unknown>;

const found = (...categories: string[]) => async () => [
  {
    id: "1",
    redactedText: "SECRET-redacted",
    entities: categories.map((category, index) => ({
      text: "SECRET-match",
      category,
      offset: 700 + index,
      length: 5,
      confidenceScore: 0.9,
    })),
  },
];

beforeEach(() => {
  config.pii = detectPii;
  calls = [];
  analyzed = [];
  completions = [];
  embedded = [];
  searched = [];
  saved = [];
  titles = [];
  history = [];
  output = "";
  analyze = found("Email");

  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    output += line;
  });

  mock.method(
    TextAnalysisClient.prototype,
    "analyze",
    async (_kind: string, documents: any[]) => {
      calls.push("pii");
      analyzed.push(...documents);
      return analyze();
    },
  );
  mock.method(conversationsContainer.items, "create", async (item: any) => {
    calls.push("conversation");
    return { resource: item };
  });
  mock.method(conversationsContainer, "item", () => ({
    read: async () => ({ resource: { id: "c1", userId: "user-1" } }),
    patch: async (patch: any) => {
      for (const operation of patch.operations ?? []) {
        if (operation.path === "/title") titles.push(operation.value);
      }
      return {};
    },
  }));
  mock.method(messagesContainer.items, "query", () => ({
    fetchAll: async () => ({ resources: [...history] }),
  }));
  mock.method(messagesContainer.items, "create", async (message: any) => {
    calls.push(`save-${message.role}`);
    saved.push(message);
    return { resource: message };
  });
  mock.method(
    (OpenAI as any).Chat.Completions.prototype,
    "create",
    async (body: any) => {
      calls.push("llm");
      completions.push(body);
      const rewriting = history.length > 0 && completions.length === 1;
      return {
        model: "test-model",
        choices: [
          {
            finish_reason: "stop",
            message: { content: rewriting ? rewritten : "SECRET-answer" },
          },
        ],
      };
    },
  );
  mock.method(
    (OpenAI as any).Embeddings.prototype,
    "create",
    async (body: any) => {
      calls.push("embedding");
      embedded.push(body.input);
      return { data: [{ embedding: new Array(1536).fill(0) }] };
    },
  );
  mock.method(SearchClient.prototype, "search", async (text: string) => {
    calls.push("search");
    searched.push(text);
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

const ask = (conversationId?: string) =>
  askQuestion(question, userContext, conversationId, "request-1");

const logged = (message: string) =>
  output
    .split("\n")
    .filter((line) => line.includes(message))
    .map((line) => JSON.parse(line));

// Everything that leaves the chat flow, without the generated IDs and times.
async function run(conversationId?: string) {
  completions = [];
  embedded = [];
  searched = [];
  saved = [];
  titles = [];
  const response = await ask(conversationId);

  return {
    response: {
      ...response,
      conversationId: "-",
      userMessageId: "-",
      assistantMessageId: "-",
      durationMs: 0,
    },
    saved: saved.map(({ role, content, sources }) => ({
      role,
      content,
      sources,
    })),
    titles,
    completions,
    embedded,
    searched,
  };
}

const assertNothingSensitive = () =>
  assert.doesNotMatch(output, /SECRET|555 0100|"offset"/);

describe("chat PII mode off", () => {
  it("does not call the service and behaves as before", async () => {
    config.pii = { mode: "off" };
    const processText = mock.method(piiService, "processText");

    const result = await run();

    assert.equal(processText.mock.callCount(), 0);
    assert.ok(!calls.includes("pii"));
    assert.equal(result.saved[0]!.content, question);
    assert.equal(result.response.answer, "SECRET-answer");
    assert.doesNotMatch(output, /PII/);
  });
});

describe("chat PII mode detect", () => {
  it("checks the original question, with the request ID, before anything", async () => {
    const processText = mock.method(piiService, "processText");

    await ask();

    assert.deepEqual(processText.mock.calls[0]!.arguments, [
      question,
      "request-1",
    ]);
    assert.equal(processText.mock.callCount(), 1);
    assert.equal(analyzed.length, 1);
    assert.equal(analyzed[0].text, question);
    assert.deepEqual(calls.slice(0, 3), ["pii", "conversation", "save-user"]);
  });

  it("passes the original question to every later step", async () => {
    const result = await run();

    assert.equal(result.saved[0]!.content, question);
    assert.equal(
      result.titles[0],
      "SECRET mail SECRET@example.com, call +1 425 555 0100 SECRET",
    );
    // No history, so the question itself is embedded and searched.
    assert.deepEqual(result.embedded, [question]);
    assert.deepEqual(result.searched, [question]);
    assert.ok(result.completions[0].messages.at(-1).content.includes(question));
    assert.doesNotMatch(JSON.stringify(result), /SECRET-redacted/);
  });

  it("rewrites from the original question and searches the rewrite", async () => {
    history = [{ role: "user", content: "SECRET-earlier" }];

    const result = await run("c1");

    const [rewrite, answer] = result.completions;
    assert.ok(rewrite.messages.at(-1).content.includes(question));
    assert.deepEqual(result.embedded, [rewritten]);
    assert.deepEqual(result.searched, [rewritten]);
    assert.ok(answer.messages.at(-1).content.includes(question));
    // Only the current question is checked, not the history.
    assert.deepEqual(
      analyzed.map((document) => document.text),
      [question],
    );
  });

  it("changes nothing that the off mode produces", async () => {
    history = [{ role: "user", content: "SECRET-earlier" }];
    const on = await run("c1");

    config.pii = { mode: "off" };
    const off = await run("c1");

    assert.deepEqual(on, off);
  });

  it("logs counts by category and nothing else about the entities", async () => {
    analyze = found(
      "Email",
      "Email",
      "PhoneNumber",
      "CreditCardNumber",
      "SWIFTCode",
      "INPermanentAccount",
    );

    const response = await ask();

    const [entry] = logged("PII detected in question");
    assert.equal(entry.requestId, "request-1");
    assert.equal(entry.entityCount, 6);
    assert.deepEqual(entry.categoryCounts, {
      email: 2,
      phone: 1,
      card: 1,
      bank: 1,
      government: 1,
    });
    assert.deepEqual(Object.keys(response).sort(), [
      "answer",
      "assistantMessageId",
      "conversationId",
      "durationMs",
      "model",
      "question",
      "sources",
      "truncated",
      "usage",
      "userMessageId",
    ]);
    for (const message of saved) {
      assert.doesNotMatch(JSON.stringify(Object.keys(message)), /pii|entit/i);
    }
    assertNothingSensitive();
  });

  it("logs no detection line when nothing is found", async () => {
    analyze = found();

    await ask();

    assert.equal(logged("PII detected in question").length, 0);
  });
});

describe("chat PII detection failure", () => {
  const providerError = (statusCode?: number) =>
    Object.assign(new Error(`SECRET-detail ${question}`), {
      name: "RestError",
      statusCode,
      response: { bodyAsText: "SECRET-body" },
      request: { body: question },
    });

  async function assertFailsOpen(kind: string) {
    const result = await run();

    assert.equal(result.response.answer, "SECRET-answer");
    assert.equal(result.saved[0]!.content, question);
    assert.deepEqual(result.embedded, [question]);
    assert.deepEqual(result.searched, [question]);
    assert.ok(result.completions[0].messages.at(-1).content.includes(question));

    const [entry] = logged("continuing with the original question");
    assert.equal(entry.level, 40);
    assert.equal(entry.requestId, "request-1");
    assert.equal(entry.provider, "azure-ai-language");
    assert.equal(entry.kind, kind);
    assertNothingSensitive();
  }

  for (const [name, status, kind] of [
    ["a timeout", 408, "timeout"],
    ["a rate limit", 429, "rate_limit"],
    ["an authentication error", 401, "configuration"],
    ["an invalid request", 400, "invalid_request"],
    ["an unavailable service", 503, "unavailable"],
    ["an unexpected error", undefined, "unexpected"],
  ] as const) {
    it(`continues after ${name}`, async () => {
      analyze = async () => {
        throw providerError(status);
      };

      await assertFailsOpen(kind);
    });
  }

  it("continues after its own timeout expires", async () => {
    mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
    analyze = async () => {
      throw new DOMException("SECRET-detail", "AbortError");
    };

    await assertFailsOpen("timeout");
  });

  it("continues after a document error", async () => {
    analyze = async () => [
      { id: "1", error: { code: "InvalidArgument", message: question } },
    ];

    await assertFailsOpen("document");
  });

  it("continues after an error that is not from the service", async () => {
    mock.method(piiService, "processText", async () => {
      throw new TypeError(`SECRET-detail ${question}`);
    });

    await assertFailsOpen("unexpected");
  });

  it("continues with a whole question over the service limit", async () => {
    const long = `SECRET ${"a".repeat(5121)}`;

    await askQuestion(long, userContext, undefined, "request-1");

    assert.equal(analyzed.length, 0);
    assert.equal(saved[0].content, long);
    assert.deepEqual(embedded, [long]);
    assert.equal(
      logged("continuing with the original question")[0].kind,
      "invalid_request",
    );
    assertNothingSensitive();
  });
});
