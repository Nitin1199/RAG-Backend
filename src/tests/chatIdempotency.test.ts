import "./helpers/testEnv";

import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import OpenAI from "openai";

// The logger is on at its most verbose; its output is captured.
process.env.LOG_LEVEL = "trace";

const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");
const { loadIdempotencySecret } = await import("../config/idempotency");
const { TextAnalysisClient } = await import("@azure/ai-language-text");
const { SearchClient } = await import("@azure/search-documents");
const { config } = await import("../config/env");
const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { piiService, createPiiService } = await import(
  "../services/piiService"
);
const { askQuestion } = await import("../services/ragService");
const { chatController } = await import("../controllers/chatController");
const { getConversation } = await import("../services/conversationService");
const { chatSchema } = await import("../validators/chatValidator");
const { errorMiddleware } = await import("../middleware/errorMiddleware");
const { submissionFor } = await import("../utils/submission");

const CONVERSATION = "3f1c2a9e-9f57-4a0e-9a1e-6c0a5b7d1e11";
const KEY = "7b0d5c1e-2a44-4d7b-8c39-0f6e2b9a1c55";
const EMAIL = "SECRET.jo@example.com";
const QUESTION = `Mail ${EMAIL}`;

let messages: any[];
let title: string | undefined;
let completions: number;
let analyzed: number;
let generate: () => Promise<void>;
let analyze: (text: string) => unknown;

const detect = (text: string) => [
  {
    id: "1",
    warnings: [],
    entities: [...text.matchAll(/SECRET\.\w+@example\.com/g)].map((match) => ({
      text: match[0],
      category: "Email",
      offset: match.index,
      length: match[0].length,
      confidenceScore: 0.9,
    })),
  },
];

const originalPii = config.pii;
const originalSecret = config.idempotencyHmacSecret;

const USER = {
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["g1"],
};
let user: typeof USER;
let owner: string | undefined;
// What the index holds for the only document now; undefined once removed.
let indexed:
  | { businessUnit: string; accessLevel: string; accessGroups: string[] }
  | undefined;
let searchFails: boolean;
let logs: string;

// Applies the authorization filter the service built to the indexed document.
function matches(filter: string) {
  if (!indexed || !filter.startsWith("documentId eq 'd1' and ")) return false;
  const { businessUnit, accessLevel, accessGroups } = indexed;
  if (!filter.includes(`businessUnit eq '${businessUnit}'`)) return false;
  if (accessLevel === "public" || accessLevel === "internal") {
    return filter.includes(`accessLevel eq '${accessLevel}'`);
  }
  return (
    filter.includes(`accessLevel eq '${accessLevel}'`) &&
    accessGroups.some((group) => filter.includes(`g eq '${group}'`))
  );
}

// Redact mode, against the dummy endpoint.
function redactMode() {
  const settings = {
    mode: "redact" as const,
    endpoint: "https://test.invalid",
    key: "SECRET-key",
  };
  config.pii = settings;
  mock.method(piiService, "processText", createPiiService(settings).processText);
}

beforeEach(() => {
  messages = [];
  title = undefined;
  completions = 0;
  analyzed = 0;
  generate = async () => {};
  analyze = detect;
  user = structuredClone(USER);
  owner = "user-1";
  indexed = {
    businessUnit: "Engineering",
    accessLevel: "confidential",
    accessGroups: ["g1"],
  };
  searchFails = false;
  logs = "";

  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    logs += line;
  });
  mock.method(
    TextAnalysisClient.prototype,
    "analyze",
    async (_kind: string, documents: any[]) => {
      analyzed++;
      return analyze(documents[0].text);
    },
  );
  // One user owns the conversation.
  mock.method(conversationsContainer, "item", (id: string, userId: string) => ({
    read: async () => ({
      resource:
        userId === owner ? { id, userId, ...(title && { title }) } : undefined,
    }),
    patch: async (patch: any) => {
      for (const operation of patch.operations ?? []) {
        if (operation.path === "/title") title = operation.value;
      }
      return {};
    },
  }));
  // IDs are unique within the partition, as in Cosmos.
  mock.method(messagesContainer.items, "create", async (item: any) => {
    if (messages.some(({ id }) => id === item.id)) {
      throw Object.assign(new Error("Conflict"), { code: 409 });
    }
    messages.push(structuredClone(item));
    return { resource: item };
  });
  mock.method(messagesContainer, "item", (id: string) => ({
    read: async () => ({
      resource: structuredClone(messages.find((item) => item.id === id)),
    }),
  }));
  mock.method(messagesContainer.items, "query", () => ({
    // Newest first.
    fetchAll: async () => ({ resources: structuredClone(messages).reverse() }),
  }));
  mock.method((OpenAI as any).Chat.Completions.prototype, "create", async () => {
    const number = ++completions;
    await generate();
    return {
      model: "test-model",
      choices: [
        { finish_reason: "length", message: { content: `answer ${number}` } },
      ],
    };
  });
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
  mock.method(
    SearchClient.prototype,
    "search",
    async (text: string, options: any) => {
      if (searchFails) throw new Error("search failed");
      const found = {
        document: { id: "1", documentId: "d1", title: "T", content: "C" },
        rerankerScore: 3,
      };
      // "*" is the access check; anything else is retrieval.
      return {
        results: text !== "*" || matches(options.filter) ? [found] : [],
      };
    },
  );
});

afterEach(() => {
  config.pii = originalPii;
  config.idempotencyHmacSecret = originalSecret;
  mock.restoreAll();
});

// One request through the controller and, if it fails, the error middleware.
function post(body: object, userId = "user-1") {
  return new Promise<{ status: number; body: any }>((resolve) => {
    let status = 200;
    const res: any = {
      headersSent: false,
      status: (value: number) => ((status = value), res),
      json: (value: unknown) => resolve({ status, body: value }),
    };
    const req: any = {
      id: "request-1",
      method: "POST",
      originalUrl: "/api/chat",
      body,
      user: { userId, ...user },
    };

    chatController(req, res, (error: any) =>
      errorMiddleware(error, req, res, () => {}),
    );
  });
}

const send = (question = QUESTION, key = KEY) =>
  post({ question, conversationId: CONVERSATION, idempotencyKey: key });

const roles = () => messages.map(({ role }) => role);
const ids = () => submissionFor(KEY, QUESTION);

describe("chat idempotency", () => {
  it("saves one question and one answer under IDs from the key", async () => {
    const { body } = await send();

    assert.deepEqual(roles(), ["user", "assistant"]);
    assert.deepEqual(
      messages.map(({ id }) => id),
      [ids().userMessageId, ids().assistantMessageId],
    );
    assert.equal(body.data.userMessageId, ids().userMessageId);
    assert.doesNotMatch(ids().requestHash, /SECRET/);
    assert.ok(!JSON.stringify(messages).includes(KEY));
  });

  it("returns the stored outcome to a retry, without generating", async () => {
    const first = await send();
    const retry = await send();

    assert.equal(completions, 1);
    assert.equal(messages.length, 2);
    for (const field of [
      "question",
      "userMessageId",
      "assistantMessageId",
      "answer",
      "sources",
      "truncated",
    ]) {
      assert.deepEqual(retry.body.data[field], first.body.data[field], field);
    }
    assert.equal(retry.body.data.truncated, true);
  });

  it("finishes a saved question that got no answer", async () => {
    generate = async () => {
      throw new Error("model failed");
    };
    assert.equal((await send()).status, 500);
    assert.deepEqual(roles(), ["user"]);

    generate = async () => {};
    const retry = await send();

    assert.equal(retry.status, 200);
    assert.deepEqual(roles(), ["user", "assistant"]);
  });

  it("stores one of each for concurrent requests, with one outcome", async () => {
    // Both reach the model before either saves an answer.
    let release!: () => void;
    const together = new Promise<void>((resolve) => (release = resolve));
    generate = async () => {
      if (completions === 2) release();
      await together;
    };

    const [one, two] = await Promise.all([send(), send()]);

    assert.equal(completions, 2);
    assert.deepEqual(roles(), ["user", "assistant"]);
    assert.equal(one.body.data.answer, two.body.data.answer);
    assert.equal(one.body.data.answer, messages[1].content);
  });

  it("rejects the key with a different question", async () => {
    await send();
    const { status, body } = await send("Something else");

    assert.equal(status, 409);
    assert.equal(body.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(body.data, undefined);
    assert.equal(messages.length, 2);
  });

  it("checks ownership on a retry", async () => {
    await send();
    const { status, body } = await post(
      { question: QUESTION, conversationId: CONVERSATION, idempotencyKey: KEY },
      "user-2",
    );

    assert.equal(status, 404);
    assert.doesNotMatch(JSON.stringify(body), /answer/);
  });

  it("treats new keys, and requests without one, as new questions", async () => {
    await send();
    await send(QUESTION, randomUUID());
    const legacy = { question: QUESTION, conversationId: CONVERSATION };
    await post(legacy);
    await post(legacy);

    assert.equal(messages.length, 8);
    for (const message of messages.slice(4)) {
      assert.equal("requestHash" in message, false);
      assert.equal("truncated" in message, false);
    }
  });

  it("does not show the retried question to the model as history", async () => {
    generate = async () => {
      throw new Error("model failed");
    };
    await send();
    generate = async () => {};
    await send();

    // With no earlier history there is no rewrite call, only the answer.
    assert.equal(completions, 2);
  });

  it("keeps the new fields out of the conversation API", async () => {
    await send();
    const conversation = await getConversation(CONVERSATION, {
      ...user,
      userId: "user-1",
    });

    assert.doesNotMatch(
      JSON.stringify(conversation),
      /requestHash|truncated/,
    );
  });

  it("requires a conversation ID and a UUID with a key", () => {
    const parse = (body: object) =>
      chatSchema.safeParse({ body, params: {}, query: {} }).success;

    assert.equal(parse({ question: "q" }), true);
    assert.equal(parse({ question: "q", idempotencyKey: KEY }), false);
    assert.equal(
      parse({ question: "q", conversationId: CONVERSATION, idempotencyKey: "1" }),
      false,
    );
  });
});

describe("replay authorization", () => {
  const revoked = async () => {
    const { status, body } = await send();

    assert.equal(status, 403);
    assert.equal(body.code, "ANSWER_ACCESS_REVOKED");
    assert.equal(body.data, undefined);
    assert.doesNotMatch(JSON.stringify(body), /answer \d|d1|SECRET/);
    assert.equal(completions, 1);
    assert.equal(messages.length, 2);
  };

  beforeEach(async () => {
    assert.equal((await send()).status, 200);
  });

  it("replays while access remains valid", async () => {
    const { status, body } = await send();

    assert.equal(status, 200);
    assert.equal(body.data.answer, "answer 1");
    assert.equal(body.data.sources[0].documentId, "d1");
    assert.equal(completions, 1);
  });

  it("hides the conversation once access to it is gone", async () => {
    owner = undefined;
    const { status, body } = await send();

    assert.equal(status, 404);
    assert.doesNotMatch(JSON.stringify(body), /answer \d/);
  });

  it("checks ownership in the service, not only in the controller", async () => {
    await assert.rejects(
      askQuestion(
        QUESTION,
        { userId: "user-2", ...user },
        CONVERSATION,
        "request-1",
        KEY,
      ),
      { statusCode: 404 },
    );
  });

  it("refuses after the document is removed", async () => {
    indexed = undefined;
    await revoked();
  });

  it("refuses after the document moves to another business unit", async () => {
    indexed!.businessUnit = "Finance";
    await revoked();
  });

  it("refuses after the user moves to another business unit", async () => {
    user.businessUnit = "Finance";
    await revoked();
  });

  it("refuses after the user leaves the access group", async () => {
    user.accessGroups = [];
    await revoked();
  });

  it("refuses after the document is restricted to another group", async () => {
    indexed = { ...indexed!, accessLevel: "restricted", accessGroups: ["g2"] };
    await revoked();
  });

  it("refuses internal content to a user who is no longer an employee", async () => {
    indexed!.accessLevel = "internal";
    user.isEmployee = false;
    await revoked();
  });

  it("returns nothing when access cannot be checked", async () => {
    searchFails = true;
    const { status, body } = await send();

    assert.equal(status, 500);
    assert.doesNotMatch(JSON.stringify(body), /answer \d/);
  });
});

describe("replay authorization between concurrent requests", () => {
  it("does not hand over an answer whose sources are now refused", async () => {
    let release!: () => void;
    const together = new Promise<void>((resolve) => (release = resolve));
    generate = async () => {
      if (completions === 2) release();
      await together;
      // Revoked after both retrieved the document, before either saved.
      indexed = undefined;
    };

    const results = await Promise.all([send(), send()]);

    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 403]);
  });
});

describe("request hash", () => {
  const hash = (question = QUESTION, key = KEY) =>
    submissionFor(key, question).requestHash;

  it("is an HMAC of the key and question with the server secret", () => {
    const expected = createHmac("sha256", config.idempotencyHmacSecret)
      .update(`${KEY}\0${QUESTION}`)
      .digest("hex");

    assert.equal(hash(), expected);
    assert.equal(hash(), hash());
    assert.notEqual(hash("Something else"), expected);
    assert.notEqual(hash(QUESTION, randomUUID()), expected);
    config.idempotencyHmacSecret = "x".repeat(32);
    assert.notEqual(hash(), expected);
  });

  it("requires a secret of 32 characters, and never quotes it", () => {
    for (const value of [undefined, "", " ".repeat(40), "SECRET-short"]) {
      assert.throws(
        () => loadIdempotencySecret({ IDEMPOTENCY_HMAC_SECRET: value }),
        (error: Error) =>
          /IDEMPOTENCY_HMAC_SECRET/.test(error.message) &&
          !error.message.includes("SECRET-short"),
      );
    }
    assert.equal(
      loadIdempotencySecret({ IDEMPOTENCY_HMAC_SECRET: "y".repeat(32) }),
      "y".repeat(32),
    );
  });

  it("keeps secret, question, key and hash out of logs, errors and storage", async () => {
    const responses = [await send(), await send()];
    responses.push(await send("Mail SECRET.bo@example.com"));
    indexed = undefined;
    responses.push(await send());

    assert.deepEqual(
      responses.map(({ status }) => status),
      [200, 200, 409, 403],
    );
    assert.match(logs, /Returning stored answer/);
    for (const value of [config.idempotencyHmacSecret, EMAIL, KEY, hash()]) {
      assert.ok(!logs.includes(value));
    }
    for (const value of [config.idempotencyHmacSecret, KEY, hash()]) {
      assert.ok(!JSON.stringify(responses).includes(value));
    }
    for (const value of [config.idempotencyHmacSecret, KEY]) {
      assert.ok(!JSON.stringify(messages).includes(value));
    }
  });
});

describe("chat idempotency in redact mode", () => {
  beforeEach(redactMode);

  it("replays a redacted outcome without calling Azure again", async () => {
    await send();
    const calls = analyzed;
    const retry = await send();

    assert.equal(analyzed, calls);
    assert.equal(retry.body.data.question, "Mail [EMAIL]");
    assert.doesNotMatch(JSON.stringify([messages, retry.body]), /SECRET/);
  });

  it("stores neither the original question nor the secret", async () => {
    await send();

    assert.equal(messages[0].content, "Mail [EMAIL]");
    assert.equal(messages[0].requestHash, ids().requestHash);
    assert.doesNotMatch(
      JSON.stringify(messages) + logs,
      /SECRET|test-idempotency-secret/,
    );
  });

  it("tells apart questions that redact to the same text", async () => {
    await send();
    const { status } = await send("Mail SECRET.bo@example.com");

    assert.equal(status, 409);
  });

  it("returns a stable code and nothing from the provider", async () => {
    analyze = () => {
      throw Object.assign(new Error(`SECRET-detail ${QUESTION}`), {
        statusCode: 503,
        response: { bodyAsText: "SECRET-body" },
      });
    };

    const { status, body } = await send();

    assert.equal(status, 503);
    assert.deepEqual(body, {
      success: false,
      code: "PII_REDACTION_FAILED",
      message: "PII detection failed.",
      errors: [],
    });
    assert.deepEqual(messages, []);
  });
});
