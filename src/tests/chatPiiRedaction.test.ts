import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import OpenAI from "openai";

// Redaction on, against the dummy endpoint, with the logger at its most verbose.
process.env.PII_MODE = "redact";
process.env.LANGUAGE_KEY = "SECRET-key";
process.env.LOG_LEVEL = "trace";
// Read when the SDKs load, as it would be in production.
process.env.AZURE_LOG_LEVEL = "verbose";

const { TextAnalysisClient } = await import("@azure/ai-language-text");
const { SearchClient } = await import("@azure/search-documents");
const { config } = await import("../config/env");
const { loadPiiConfig } = await import("../config/pii");
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { createPiiService } = await import("../services/piiService");
const { askQuestion } = await import("../services/ragService");
const { errorMiddleware } = await import("../middleware/errorMiddleware");

const userContext = {
  userId: "user-1",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [],
};

// Every sensitive value contains SECRET, so one pattern finds any leak.
const EMAIL = "SECRET.new@example.com";
const question = `😀  Mail ${EMAIL},\n or SECRET.two@example.com?`;
const redacted = "😀  Mail [EMAIL],\n or [EMAIL]?";

const message = (role: string, content: string, index: number) => ({
  id: `m${index}`,
  conversationId: "c1",
  userId: "user-1",
  role,
  content,
  ...(role === "assistant" && {
    provenance: { type: "conversation_only", documentIds: [] },
  }),
  createdAt: `2026-01-01T00:00:0${index}Z`,
});

// Newest first, as the query returns them.
const storedHistory = () =>
  [
    message("user", "I am SECRET.old@example.com", 1),
    message("assistant", "Noted, SECRET.old@example.com.", 2),
    message("user", "And the policy?", 3),
    message("assistant", "Write to SECRET.doc@example.com", 4),
  ].reverse();

// Finds the fake email addresses, as Azure would report them.
const detect = (text: string) => [
  {
    id: "1",
    warnings: [] as object[],
    entities: [...text.matchAll(/SECRET\.\w+@example\.com/g)].map((match) => ({
      text: match[0],
      category: "Email",
      offset: match.index,
      length: match[0].length,
      confidenceScore: 0.9,
    })),
  },
];

let analyzed: string[];
let completions: any[];
let embedded: string[];
let searched: string[];
let saved: any[];
let titles: string[];
let conversations: number;
let history: any[];
let output: string;
let analyze: (text: string) => unknown;

beforeEach(() => {
  analyzed = [];
  completions = [];
  embedded = [];
  searched = [];
  saved = [];
  titles = [];
  conversations = 0;
  history = [];
  output = "";
  analyze = detect;

  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    output += line;
  });
  mock.method(
    TextAnalysisClient.prototype,
    "analyze",
    async (_kind: string, documents: any[]) => {
      analyzed.push(documents[0].text);
      return analyze(documents[0].text);
    },
  );
  mock.method(conversationsContainer.items, "create", async (item: any) => {
    conversations++;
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
  mock.method(messagesContainer.items, "create", async (item: any) => {
    saved.push(item);
    return { resource: item };
  });
  mock.method(
    (OpenAI as any).Chat.Completions.prototype,
    "create",
    async (body: any) => {
      completions.push(body);
      const rewriting = history.length > 0 && completions.length === 1;
      return {
        model: "test-model",
        choices: [
          {
            finish_reason: "stop",
            message: { content: rewriting ? "rewritten" : "the answer" },
          },
        ],
      };
    },
  );
  mock.method(
    (OpenAI as any).Embeddings.prototype,
    "create",
    async (body: any) => {
      embedded.push(body.input);
      return { data: [{ embedding: new Array(1536).fill(0) }] };
    },
  );
  mock.method(SearchClient.prototype, "search", async (text: string) => {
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

const ask = (conversationId?: string, text = question) =>
  askQuestion(text, userContext, conversationId, "request-1");

// Everything that leaves the chat flow other than the call to Azure PII.
const downstream = () =>
  JSON.stringify({ completions, embedded, searched, saved, titles });

describe("chat PII mode redact", () => {
  it("is accepted by the configuration, which still defaults to off", () => {
    assert.equal(config.pii.mode, "redact");
    assert.deepEqual(loadPiiConfig({}), { mode: "off" });
  });

  it("uses only the redacted question for a new conversation", async () => {
    const response = await ask();

    assert.deepEqual(analyzed, [question]);
    assert.equal(conversations, 1);
    assert.deepEqual(
      saved.map(({ role, content }) => [role, content]),
      [
        ["user", redacted],
        ["assistant", "the answer"],
      ],
    );
    assert.deepEqual(titles, ["😀 Mail [EMAIL], or [EMAIL]?"]);
    assert.deepEqual(embedded, [redacted]);
    assert.deepEqual(searched, [redacted]);
    assert.ok(completions[0].messages.at(-1).content.includes(redacted));
    assert.equal(response.answer, "the answer");
    assert.equal(response.question, redacted);
    assert.deepEqual(
      [response.userMessageId, response.assistantMessageId],
      saved.map(({ id }) => id),
    );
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
    assert.doesNotMatch(downstream() + JSON.stringify(response), /SECRET/);
    assert.doesNotMatch(output, /SECRET|"offset"/);
  });

  it("redacts both roles of the history, in order, without changing it", async () => {
    history = storedHistory();
    const before = structuredClone(history);

    await ask("c1");

    const [rewrite, answer] = completions;
    const expected = [
      "I am [EMAIL]",
      "Noted, [EMAIL].",
      "And the policy?",
      "Write to [EMAIL]",
    ];
    const roles = ["user", "assistant", "user", "assistant"];

    assert.ok(
      rewrite.messages
        .at(-1)
        .content.includes(
          expected.map((text, i) => `${roles[i]}: ${text}`).join("\n"),
        ),
    );
    assert.ok(
      answer.messages
        .at(-1)
        .content.includes(
          expected
            .map((text, i) => `${roles[i]!.toUpperCase()}: ${text}`)
            .join("\n"),
        ),
    );
    assert.ok(rewrite.messages.at(-1).content.includes(redacted));
    assert.deepEqual(embedded, ["rewritten"]);
    assert.equal(conversations, 0);
    assert.equal(saved.length, 2);
    assert.deepEqual(history, before);
    assert.doesNotMatch(downstream(), /SECRET/);
    assert.doesNotMatch(output, /SECRET|"offset"/);
  });

  it("checks each message on its own, and identical ones once", async () => {
    history = [
      message("user", question, 3),
      message("assistant", "Same.", 2),
      message("user", "Same.", 1),
    ];

    await ask("c1");

    assert.deepEqual(analyzed, [question, "Same."]);
  });
});

describe("chat response message fields", () => {
  // No documents found (answered from the conversation), and documents too
  // large for the context budget (a fixed answer).
  const answers: [string, object[], number][] = [
    ["no documents are found", [], 1],
    [
      "no documents fit",
      [
        {
          document: {
            id: "1",
            documentId: "d1",
            title: "T",
            content: "C".repeat(1_000_000),
          },
          rerankerScore: 3,
        },
      ],
      0,
    ],
  ];

  for (const [name, results, modelCalls] of answers) {
    it(`identify the saved messages when ${name}`, async () => {
      mock.method(SearchClient.prototype, "search", async () => ({ results }));

      const response = await ask();

      assert.equal(completions.length, modelCalls);
      assert.equal(response.question, redacted);
      assert.deepEqual(
        [response.userMessageId, response.assistantMessageId],
        saved.map(({ id }) => id),
      );
    });
  }
});

describe("chat PII redaction failure", () => {
  const providerError = (statusCode?: number) =>
    Object.assign(new Error(`SECRET-detail ${question}`), {
      name: "RestError",
      statusCode,
      response: { bodyAsText: "SECRET-body" },
      request: { body: question },
    });

  const failing = (statusCode?: number) => () => {
    throw providerError(statusCode);
  };

  const altered = (change: object) => (text: string) => {
    const [result] = detect(text);
    return [
      {
        ...result,
        entities: result!.entities.map((entity) => ({ ...entity, ...change })),
      },
    ];
  };

  const failures: [string, (text: string) => unknown][] = [
    ["a timeout", failing(408)],
    ["a rate limit", failing(429)],
    ["an authentication error", failing(401)],
    ["a server error", failing(503)],
    ["an empty response", () => []],
    ["a response without entities", () => [{ id: "1" }]],
    ["a document error", () => [{ id: "1", error: { code: "Invalid" } }]],
    [
      "a warning",
      (text) => [
        { ...detect(text)[0], warnings: [{ code: "DocumentTruncated" }] },
      ],
    ],
    ["an unexpected category", altered({ category: "Person" })],
    ["an offset that misses the entity", altered({ offset: 1 })],
    ["an out-of-range offset", altered({ offset: 9999 })],
    [
      "overlapping categories",
      (text) => {
        const [result] = detect(text);
        const [first] = result!.entities;
        return [
          {
            ...result,
            entities: first ? [first, { ...first, category: "SWIFTCode" }] : [],
          },
        ];
      },
    ],
  ];

  // The error as the client and the log would see it.
  function respond(error: any) {
    let body: any;
    const res = {
      headersSent: false,
      status: () => res,
      json: (value: unknown) => (body = value),
    };
    errorMiddleware(
      error,
      { id: "request-1", method: "POST", originalUrl: "/api/chat" } as any,
      res as any,
      () => {},
    );
    return JSON.stringify(body);
  }

  async function assertStops(conversationId?: string, text = question) {
    let thrown: any;

    await assert.rejects(ask(conversationId, text), (error) => {
      thrown = error;
      return true;
    });

    assert.equal(thrown.name, "PiiServiceError");
    assert.equal(conversations, 0);
    assert.deepEqual([saved, titles, completions, embedded, searched], [
      [],
      [],
      [],
      [],
      [],
    ]);
    assert.doesNotMatch(respond(thrown), /SECRET/);
    assert.doesNotMatch(output, /SECRET/);
  }

  for (const [name, fail] of failures) {
    it(`stops a new question on ${name}`, async () => {
      analyze = fail;

      await assertStops();
    });

    it(`stops on ${name} partway through the history`, async () => {
      history = storedHistory();
      // The question and the first history message succeed.
      analyze = (text) =>
        analyzed.length > 2 ? fail(text) : detect(text);

      await assertStops("c1");
      assert.equal(analyzed.length, 3);
    });
  }

  it("logs a service failure once with its details", async () => {
    analyze = failing(429);

    await assert.rejects(ask());

    const lines = output.split("\n").filter((line) => line.includes("[PII]"));
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]!).kind, "rate_limit");
  });
});

describe("chat PII redaction of long messages", () => {
  const OLD = "SECRET.long@example.com";
  // Longer than one call allows, with the address across the first cut.
  const long = `${"a".repeat(4990)}${OLD}${"b".repeat(3000)}`;
  const safe = `${"a".repeat(4990)}[EMAIL]${"b".repeat(3000)}`;

  for (const role of ["user", "assistant"]) {
    it(`redacts a long ${role} message before it is used`, async () => {
      history =
        role === "user"
          ? [message("user", long, 1)]
          : [message("assistant", long, 2), message("user", "Hi", 1)];
      const before = structuredClone(history);

      const response = await ask("c1", "And what about that?");

      assert.equal(response.answer, "the answer");
      assert.ok(analyzed.every((text) => text.length <= 5120));
      const [rewrite, answer] = completions;
      assert.ok(rewrite.messages.at(-1).content.includes(`${role}: ${safe}`));
      assert.ok(
        answer.messages
          .at(-1)
          .content.includes(`${role.toUpperCase()}: ${safe}`),
      );
      assert.deepEqual(history, before);
      assert.doesNotMatch(downstream(), /SECRET/);
      assert.doesNotMatch(output, /SECRET|aaaa|"offset"/);
    });
  }

  async function assertNothingUsed() {
    await assert.rejects(ask("c1"), { name: "PiiServiceError" });
    assert.deepEqual([saved, titles, completions, embedded, searched], [
      [],
      [],
      [],
      [],
      [],
    ]);
    assert.doesNotMatch(output, /SECRET|aaaa/);
  }

  it("stops when a later window of a message fails", async () => {
    history = [message("user", long, 1)];
    analyze = (text) => {
      if (analyzed.length === 3) throw new Error("SECRET-detail");
      return detect(text);
    };

    await assertNothingUsed();
    assert.equal(analyzed.length, 3);
  });

  it("stops at the deadline shared by the request", async () => {
    history = [message("user", long, 1)];
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    mock.method(AbortSignal, "timeout", (ms: number) =>
      ms === 30_000 ? deadline.signal : timeout(ms),
    );
    analyze = (text) => {
      if (analyzed.length === 2) deadline.abort();
      return detect(text);
    };

    await assert.rejects(ask("c1"), { kind: "timeout", statusCode: 504 });
    assert.equal(analyzed.length, 2);
    assert.equal(completions.length + saved.length, 0);
  });
});

describe("Azure SDK logging", () => {
  it("leaves out text and key at its most verbose", async () => {
    mock.restoreAll();
    let sdkOutput = "";
    const service = createPiiService(config.pii, {
      retryOptions: { maxRetries: 0 },
      httpClient: {
        sendRequest: async (request) => ({
          request,
          status: 400,
          headers: request.headers,
          bodyAsText: JSON.stringify({ error: { message: "SECRET-body" } }),
        }),
      },
    });
    mock.method((logger as any)[symbols.streamSym], "write", () => {});
    const stderr = mock.method(process.stderr, "write", (chunk: unknown) => {
      sdkOutput += String(chunk);
      return true;
    });

    try {
      await assert.rejects(service.processText(question));
    } finally {
      stderr.mock.restore();
    }

    assert.match(sdkOutput, /Request:/);
    assert.doesNotMatch(sdkOutput, /SECRET/);
  });
});
