import "./helpers/testEnv";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import OpenAI from "openai";
import { TextAnalysisClient } from "@azure/ai-language-text";
import { SearchClient } from "@azure/search-documents";

const { config } = await import("../config/env");
const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { piiService, createPiiService } = await import("../services/piiService");
const { askQuestion } = await import("../services/ragService");
const { CONVERSATION_SYSTEM_PROMPT, NO_KNOWLEDGE_ANSWER, RAG_SYSTEM_PROMPT } =
  await import("../prompts/ragPrompt");

const EMAIL = "SECRET.jo@example.com";

const USER = {
  userId: "user-1",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["g1"],
};

type Indexed = {
  businessUnit: string;
  accessLevel: string;
  accessGroups: string[];
};

let user: typeof USER;
let messages: any[];
let index: Map<string, Indexed>;
let retrieved: string[];
let completions: any[];
let answer: string;
let accessFails: boolean;
let clock: number;

const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();

const source = (documentId: string) => ({
  documentId,
  title: documentId,
  content: `content of ${documentId}`,
});

// One stored turn: a question and its answer, citing the given documents. The
// answer depends on those and on everything earlier answers depend on.
function turn(question: string, reply: string, ...documentIds: string[]) {
  const dependencies = [
    ...new Set([
      ...messages.flatMap((m) => m.provenance?.documentIds ?? []),
      ...documentIds,
    ]),
  ];
  for (const [role, content] of [
    ["user", question],
    ["assistant", reply],
  ]) {
    messages.push({
      id: randomUUID(),
      conversationId: "c1",
      userId: "user-1",
      role,
      content,
      ...(role === "assistant" &&
        documentIds.length > 0 && { sources: documentIds.map(source) }),
      ...(role === "assistant" && {
        provenance: {
          type: documentIds.length > 0 ? "document_backed" : "conversation_only",
          documentIds: dependencies,
        },
      }),
      createdAt: at(),
    });
  }
}

// Applies the authorization filter the service built to the indexed document.
function allows(filter: string) {
  const id = /^documentId eq '([^']+)'/.exec(filter)?.[1];
  const document = id === undefined ? undefined : index.get(id);
  if (!document) return false;
  const { businessUnit, accessLevel, accessGroups } = document;
  return (
    filter.includes(`businessUnit eq '${businessUnit}'`) &&
    filter.includes(`accessLevel eq '${accessLevel}'`) &&
    (accessLevel === "public" ||
      accessLevel === "internal" ||
      accessGroups.some((group) => filter.includes(`g eq '${group}'`)))
  );
}

function piiMode(mode: "detect" | "redact") {
  const settings = { mode, endpoint: "https://test.invalid", key: "key" };
  config.pii = settings;
  mock.method(piiService, "processText", createPiiService(settings).processText);
}

const originalPii = config.pii;
const originalProvider = config.llmProvider;

let analyzeFails: boolean;

beforeEach(() => {
  user = structuredClone(USER);
  messages = [];
  index = new Map(
    ["secret", "handbook"].map((id) => [
      id,
      {
        businessUnit: "Engineering",
        accessLevel: id === "secret" ? "confidential" : "public",
        accessGroups: id === "secret" ? ["g1"] : [],
      },
    ]),
  );
  retrieved = [];
  completions = [];
  answer = "model answer";
  accessFails = false;
  analyzeFails = false;
  clock = 0;

  mock.method(TextAnalysisClient.prototype, "analyze", (async (
    _kind: string,
    documents: any[],
  ) => {
    if (analyzeFails) throw new Error("PII unavailable");
    const text: string = documents[0].text;
    return [
      {
        id: "1",
        warnings: [],
        entities: [...text.matchAll(/SECRET\.\w+@example\.com/g)].map((m) => ({
          text: m[0],
          category: "Email",
          offset: m.index,
          length: m[0].length,
          confidenceScore: 0.9,
        })),
      },
    ];
  }) as any);
  mock.method(conversationsContainer, "item", (_id: string, userId: string) => ({
    read: async () => ({
      resource: userId === "user-1" ? { id: "c1", userId } : undefined,
    }),
    patch: async () => ({}),
  }));
  mock.method(messagesContainer.items, "create", async (item: any) => {
    if (messages.some(({ id }) => id === item.id)) {
      throw Object.assign(new Error("Conflict"), { code: 409 });
    }
    messages.push(structuredClone({ ...item, createdAt: at() }));
    return { resource: item };
  });
  mock.method(messagesContainer, "item", (id: string) => ({
    read: async () => ({
      resource: structuredClone(messages.find((item) => item.id === id)),
    }),
  }));
  // Honours TOP, newest first; the sources query has no limit.
  mock.method(messagesContainer.items, "query", (query: any) => ({
    fetchAll: async () => {
      const limit = query.parameters.find((p: any) => p.name === "@limit");
      const newest = structuredClone(messages).reverse();
      return { resources: limit ? newest.slice(0, limit.value) : newest };
    },
  }));
  mock.method((OpenAI as any).Chat.Completions.prototype, "create", async (body: any) => {
    completions.push(body);
    const rewriting = body.messages[0].content.startsWith("You are a query rewriting");
    return {
      model: "test-model",
      choices: [
        {
          finish_reason: "stop",
          message: { content: rewriting ? "rewritten" : answer },
        },
      ],
    };
  });
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
  mock.method(SearchClient.prototype, "search", (async (
    text: string,
    options: any,
  ) => {
    // "*" is the access check; anything else is retrieval.
    if (text === "*") {
      if (accessFails) throw new Error("search failed");
      const documentId = /'([^']+)'/.exec(options.filter)![1];
      return {
        results: allows(options.filter) ? [{ document: { documentId } }] : [],
      };
    }
    return {
      results: retrieved.map((id) => ({
        document: { id, ...source(id) },
        rerankerScore: 3,
      })),
    };
  }) as any);
});

afterEach(() => {
  config.pii = originalPii;
  config.llmProvider = originalProvider;
  mock.restoreAll();
});

const ask = (question: string, key?: string) =>
  askQuestion(question, user, "c1", "request-1", key);

// The request that produced the answer, after any query rewrite.
const system = () => completions.at(-1).messages[0].content;
const prompt = () => completions.at(-1).messages[1].content;
const everythingSent = () => JSON.stringify(completions);

describe("conversation-only answers", () => {
  it("answers from the history, in order, without citations", async () => {
    turn("My name is Nitin", "Hello Nitin");
    turn("I write software", "Noted");

    const response = await ask("Tell me about myself");

    assert.equal(response.answer, "model answer");
    assert.deepEqual(response.sources, []);
    assert.equal(response.model, "test-model");
    assert.equal(system(), CONVERSATION_SYSTEM_PROMPT);
    assert.match(
      prompt(),
      /USER: My name is Nitin\nASSISTANT: Hello Nitin\nUSER: I write software\nASSISTANT: Noted/,
    );
    assert.match(prompt(), /<current_message>\nTell me about myself/);
    assert.doesNotMatch(prompt(), /<document>|retrieved/i);
    assert.equal("sources" in messages.at(-1), false);
  });

  it("asks the model about a first message", async () => {
    await ask("My name is Nitin");

    assert.equal(completions.length, 1);
    assert.equal(system(), CONVERSATION_SYSTEM_PROMPT);
    assert.match(prompt(), /No previous conversation\./);
    assert.match(prompt(), /My name is Nitin/);
  });

  for (const reply of [NO_KNOWLEDGE_ANSWER, `"${NO_KNOWLEDGE_ANSWER}"\n`]) {
    it(`returns the exact fallback for ${JSON.stringify(reply)}`, async () => {
      answer = reply;

      assert.equal((await ask("What is our leave policy?")).answer, NO_KNOWLEDGE_ANSWER);
    });
  }

  it("removes citations the model copies from earlier answers", async () => {
    turn("Policy?", "Ten days [Source: handbook]", "handbook");
    answer = "You were told ten days [Source: handbook].";

    const response = await ask("Summarise this conversation");

    assert.equal(response.answer, "You were told ten days.");
    assert.deepEqual(response.sources, []);
  });

  it("fails like other requests when the model fails", async () => {
    mock.method((OpenAI as any).Chat.Completions.prototype, "create", async () => {
      throw new Error("model failed");
    });

    await assert.rejects(ask("Hello"), /model failed/);
    assert.deepEqual(messages.map(({ role }) => role), ["user"]);
  });

  for (const provider of ["openrouter", "azure"]) {
    it(`uses the conversation-only prompt with ${provider}`, async () => {
      config.llmProvider = provider;

      await ask("Hello");

      assert.equal(completions.length, 1);
      assert.equal(system(), CONVERSATION_SYSTEM_PROMPT);
    });

    it(`keeps the document prompt with ${provider}`, async () => {
      config.llmProvider = provider;
      retrieved = ["handbook"];

      await ask("Policy?");

      assert.equal(system(), RAG_SYSTEM_PROMPT);
      assert.match(prompt(), /content of handbook/);
    });
  }
});

describe("answers with documents", () => {
  it("gives the model both sources and cites only the documents", async () => {
    turn("My name is Nitin", "Hello Nitin");
    retrieved = ["handbook"];

    const response = await ask("How much leave do I get, and what is my name?");

    assert.equal(system(), RAG_SYSTEM_PROMPT);
    assert.match(prompt(), /USER: My name is Nitin/);
    assert.match(prompt(), /content of handbook/);
    assert.deepEqual(
      response.sources.map(({ documentId }) => documentId),
      ["handbook"],
    );
  });

  it("keeps the grounding rules in the document prompt", () => {
    assert.match(RAG_SYSTEM_PROMPT, /strictly on the retrieved documents/);
    assert.match(RAG_SYSTEM_PROMPT, /never evidence for a knowledge base fact/);
  });
});

describe("history access", () => {
  // A public answer, a confidential one, then one derived from it.
  beforeEach(() => {
    turn("Leave?", "PUBLIC-ANSWER", "handbook");
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    turn("Repeat that", "DERIVED-ANSWER");
  });

  it("keeps every answer while access is valid", async () => {
    await ask("Summarise");

    for (const text of ["PUBLIC", "RESTRICTED", "DERIVED"]) {
      assert.match(prompt(), new RegExp(`${text}-ANSWER`));
    }
  });

  const revocations: [string, () => void][] = [
    ["the user leaves the group", () => (user.accessGroups = [])],
    ["the document is removed", () => index.delete("secret")],
    ["the document moves unit", () => (index.get("secret")!.businessUnit = "Finance")],
  ];

  for (const [name, revoke] of revocations) {
    for (const documents of [[], ["handbook"]]) {
      it(`withholds dependent answers when ${name} (${documents.length} results)`, async () => {
        revoke();
        retrieved = documents;

        await ask("Summarise");

        // Rewriting and answering both get the filtered history.
        assert.equal(completions.length, 2);
        assert.doesNotMatch(everythingSent(), /RESTRICTED-ANSWER|DERIVED-ANSWER/);
        assert.match(prompt(), /PUBLIC-ANSWER/);
        // The user's own messages stay, in order.
        assert.match(prompt(), /Leave\?[\s\S]*Launch code\?[\s\S]*Repeat that/);
      });
    }
  }

  it("withholds a derived answer whose origin is outside the history window", async () => {
    for (let i = 0; i < 12; i++) turn(`q${i}`, `LATER-ANSWER-${i}`);
    user.accessGroups = [];

    await ask("Summarise");

    assert.doesNotMatch(everythingSent(), /LATER-ANSWER/);
  });

  it("withholds answers with a source that cannot be identified", async () => {
    turn("Other?", "UNKNOWN-ANSWER", "");

    await ask("Summarise");

    assert.doesNotMatch(everythingSent(), /UNKNOWN-ANSWER/);
    assert.match(prompt(), /DERIVED-ANSWER/);
  });

  it("calls no model when access cannot be checked", async () => {
    accessFails = true;

    await assert.rejects(ask("Summarise"), /search failed/);
    assert.equal(completions.length, 0);
    assert.equal(messages.length, 6);
  });

  it("inherits provenance through an answer it generates itself", async () => {
    await ask("Repeat the launch code");
    answer = "after revocation";
    user.accessGroups = [];
    completions = [];

    await ask("And again?");

    assert.doesNotMatch(everythingSent(), /model answer|RESTRICTED-ANSWER/);
  });

  it("refuses to replay a derived answer after revocation", async () => {
    const key = randomUUID();
    await ask("Repeat the launch code", key);
    user.accessGroups = [];
    completions = [];

    await assert.rejects(ask("Repeat the launch code", key), {
      statusCode: 403,
      code: "ANSWER_ACCESS_REVOKED",
    });
    assert.equal(completions.length, 0);
  });
});

describe("stored provenance", () => {
  const stored = () => messages.at(-1).provenance;

  it("records the documents of a document-backed answer", async () => {
    retrieved = ["handbook"];

    const response = await ask("Policy?");

    assert.deepEqual(stored(), {
      type: "document_backed",
      documentIds: ["handbook"],
    });
    assert.equal("provenance" in response, false);
    assert.equal("provenance" in messages.at(-2), false);
    assert.deepEqual(response.sources, [
      { ...source("handbook"), score: undefined, rerankScore: 3 },
    ]);
  });

  it("records a conversation-only answer that depends on nothing", async () => {
    await ask("Hello");

    assert.deepEqual(stored(), { type: "conversation_only", documentIds: [] });
  });

  it("keeps the lineage of a mixed answer over later turns", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    retrieved = ["handbook"];
    await ask("And the leave policy?");

    assert.equal(stored().type, "document_backed");
    assert.deepEqual(stored().documentIds.sort(), ["handbook", "secret"]);

    retrieved = [];
    // Enough turns to push the cited answer out of the history window.
    for (let i = 0; i < 8; i++) await ask(`Again ${i}?`);

    assert.equal(stored().type, "conversation_only");
    assert.deepEqual(stored().documentIds.sort(), ["handbook", "secret"]);
  });

  it("does not inherit from an answer that was withheld", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    user.accessGroups = [];
    retrieved = ["handbook"];
    await ask("Policy?");
    retrieved = [];
    await ask("Repeat that");

    assert.deepEqual(stored().documentIds, ["handbook"]);

    completions = [];
    await ask("Once more");

    assert.match(prompt(), /model answer/);
    assert.doesNotMatch(everythingSent(), /RESTRICTED-ANSWER/);
  });

  it("keeps legacy answers without sources away from the model", async () => {
    turn("Old?", "LEGACY-ANSWER");
    delete messages.at(-1).provenance;

    await ask("Summarise");

    assert.doesNotMatch(everythingSent(), /LEGACY-ANSWER/);
    assert.match(prompt(), /USER: Old\?/);
    assert.deepEqual(stored().documentIds, []);
  });

  it("inherits everything a cited legacy answer depends on", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    turn("Leave?", "PUBLIC-ANSWER", "handbook");
    for (const message of messages) delete message.provenance;

    await ask("Summarise");

    assert.deepEqual(stored().documentIds.sort(), ["handbook", "secret"]);
  });

  it("survives a replay, which still follows current access", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    const key = randomUUID();
    const first = await ask("Repeat it", key);
    const saved = structuredClone(messages.at(-1));

    const replay = await ask("Repeat it", key);

    assert.equal(replay.answer, first.answer);
    assert.equal("provenance" in replay, false);
    assert.equal(completions.length, 2);
    assert.deepEqual(messages.at(-1), saved);
    assert.deepEqual(saved.provenance.documentIds, ["secret"]);

    user.accessGroups = [];
    await assert.rejects(ask("Repeat it", key), {
      code: "ANSWER_ACCESS_REVOKED",
    });
    user.accessGroups = ["g1"];
    assert.equal((await ask("Repeat it", key)).answer, first.answer);
  });

  for (const mode of ["off", "detect", "redact"] as const) {
    it(`is recorded in ${mode} mode`, async () => {
      turn("Launch code?", "RESTRICTED-ANSWER", "secret");
      if (mode !== "off") piiMode(mode);

      await ask("Repeat it");

      assert.deepEqual(stored(), {
        type: "conversation_only",
        documentIds: ["secret"],
      });
    });
  }
});

describe("conversation-only idempotency", () => {
  it("replays without a second model call or duplicate messages", async () => {
    const key = randomUUID();
    const first = await ask("My name is Nitin", key);
    const second = await ask("My name is Nitin", key);

    assert.equal(completions.length, 1);
    assert.equal(messages.length, 2);
    assert.equal(second.answer, first.answer);
    assert.equal(second.assistantMessageId, first.assistantMessageId);
  });
});

describe("conversation-only PII modes", () => {
  beforeEach(() => turn(`Mail ${EMAIL}`, `Noted ${EMAIL}`));

  for (const mode of ["off", "detect"] as const) {
    it(`sends the original text in ${mode} mode`, async () => {
      if (mode === "detect") piiMode(mode);

      await ask(`Is ${EMAIL} mine?`);

      assert.match(prompt(), /Mail SECRET\.jo@example\.com/);
      assert.match(prompt(), /Is SECRET\.jo@example\.com mine\?/);
    });
  }

  for (const documents of [[], ["handbook"]]) {
    it(`sends only redacted text in redact mode (${documents.length} results)`, async () => {
      piiMode("redact");
      retrieved = documents;

      await ask(`Is ${EMAIL} mine?`);

      assert.equal(completions.length, 2);
      assert.doesNotMatch(everythingSent(), /SECRET/);
      assert.match(prompt(), /Is \[EMAIL\] mine\?/);
    });
  }

  it("calls no model when redaction fails", async () => {
    piiMode("redact");
    analyzeFails = true;

    await assert.rejects(ask("Hello"), { name: "PiiServiceError" });
    assert.equal(completions.length, 0);
    assert.equal(messages.length, 2);
  });
});
