import "./helpers/testEnv";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import express from "express";
import { SearchClient } from "@azure/search-documents";

const { conversationsContainer, messagesContainer } = await import(
  "../config/cosmos"
);
const { default: conversationRoutes } = await import(
  "../routes/conversationRoutes"
);
const { errorMiddleware } = await import("../middleware/errorMiddleware");
const { WITHHELD_ANSWER } = await import("../services/answerAccessService");

const CONVERSATION = "3f1c2a9e-9f57-4a0e-9a1e-6c0a5b7d1e11";

const USER = {
  userId: "user-1",
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["g1"],
  roles: ["user" as const],
  name: "Sam",
  email: "sam@example.com",
};

type Indexed = {
  businessUnit: string;
  accessLevel: string;
  accessGroups: string[];
};

let user: typeof USER;
let messages: any[];
let index: Map<string, Indexed>;
let searches: number;
let searchFails: boolean;
let clock: number;

const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();

const source = (documentId: string) => ({
  documentId,
  title: `title of ${documentId}`,
  content: `content of ${documentId}`,
});

function message(role: string, content: string, extra: object = {}) {
  messages.push({
    id: `m${messages.length + 1}`,
    conversationId: CONVERSATION,
    userId: "user-1",
    role,
    content,
    createdAt: at(),
    ...extra,
  });
}

const provenance = (type: string, ...documentIds: string[]) => ({
  provenance: { type, documentIds },
});

// One turn stored before provenance existed, citing the given documents.
function turn(question: string, reply: string, ...documentIds: string[]) {
  message("user", question);
  message(
    "assistant",
    reply,
    documentIds.length > 0 ? { sources: documentIds.map(source) } : {},
  );
}

// A turn answered without retrieval, depending on the given documents.
function followUp(question: string, reply: string, ...documentIds: string[]) {
  message("user", question);
  message("assistant", reply, provenance("conversation_only", ...documentIds));
}

// What the client receives: the stored messages without their provenance.
const visible = () =>
  messages.map(({ provenance: _provenance, ...kept }) => kept);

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

let url: string;
let close: () => void;

before(async () => {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use("/api/conversations", conversationRoutes);
  app.use(errorMiddleware);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  url = `http://127.0.0.1:${port}/api/conversations/${CONVERSATION}`;
  close = () => server.close();
});

after(() => close());

beforeEach(() => {
  user = structuredClone(USER);
  messages = [];
  index = new Map([
    ["handbook", { businessUnit: "Engineering", accessLevel: "public", accessGroups: [] }],
    ["secret", { businessUnit: "Engineering", accessLevel: "confidential", accessGroups: ["g1"] }],
  ]);
  searches = 0;
  searchFails = false;
  clock = 0;

  mock.method(conversationsContainer, "item", (id: string, userId: string) => ({
    read: async () => ({
      resource:
        userId === "user-1" ? { id, userId, title: "Leave?" } : undefined,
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
  mock.method(SearchClient.prototype, "search", (async (
    _text: string,
    options: any,
  ) => {
    searches++;
    if (searchFails) throw new Error("search failed");
    const documentId = /'([^']+)'/.exec(options.filter)![1];
    return {
      results: allows(options.filter) ? [{ document: { documentId } }] : [],
    };
  }) as any);
});

afterEach(() => mock.restoreAll());

async function open() {
  const response = await fetch(url);
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

const contents = async () =>
  (await open()).body.data.messages.map(({ content }: any) => content);

const answers = async () =>
  (await open()).body.data.messages
    .filter(({ role }: any) => role === "assistant")
    .map(({ content }: any) => content);

describe("legacy answers without provenance", () => {
  it("withholds one that stored no sources, even with full access", async () => {
    turn("Policy?", "LEGACY-ANSWER");

    const { text, body } = await open();

    assert.equal(body.data.messages[1].content, WITHHELD_ANSWER);
    assert.doesNotMatch(text, /LEGACY-ANSWER/);
    assert.equal(messages[1].content, "LEGACY-ANSWER");
    assert.equal("provenance" in messages[1], false);
  });

  it("withholds cited legacy answers that follow an unknown one", async () => {
    turn("Leave?", "PUBLIC-ANSWER", "handbook");
    turn("Repeat", "UNKNOWN-ANSWER");
    turn("Leave again?", "LATER-ANSWER", "handbook");

    assert.deepEqual(await answers(), [
      "PUBLIC-ANSWER", WITHHELD_ANSWER, WITHHELD_ANSWER,
    ]);
  });

  it("makes a cited legacy answer depend on earlier provenance", async () => {
    followUp("Repeat", "DERIVED-ANSWER", "secret");
    turn("Leave?", "LEGACY-PUBLIC-ANSWER", "handbook");
    user.accessGroups = [];

    assert.deepEqual(await answers(), [WITHHELD_ANSWER, WITHHELD_ANSWER]);
  });
});

describe("answers with provenance", () => {
  // The fake container ignores SELECT, so the query text is checked directly.
  it("asks Cosmos for the provenance", async () => {
    followUp("Hello", "GREETING");

    await open();

    const queries = (messagesContainer.items.query as any).mock.calls
      .map((call: any) => call.arguments[0].query)
      .filter((text: string) => text.includes("role = 'assistant'"));
    assert.equal(queries.length, 1);
    assert.match(queries[0], /SELECT[^]*c\.provenance[^]*FROM c/);
  });

  it("are judged on their own dependencies, not on their position", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    message("user", "Leave?");
    message("assistant", "OWN-ANSWER", {
      sources: [source("handbook")],
      ...provenance("document_backed", "handbook"),
    });
    followUp("Hello", "GREETING");
    turn("Old?", "OLD-UNKNOWN-ANSWER");
    followUp("And?", "LATER-ANSWER", "handbook");
    user.accessGroups = [];

    assert.deepEqual(await answers(), [
      WITHHELD_ANSWER, "OWN-ANSWER", "GREETING", WITHHELD_ANSWER, "LATER-ANSWER",
    ]);
  });

  it("restores dependent answers when access returns", async () => {
    followUp("Repeat", "DERIVED-ANSWER", "secret");
    user.accessGroups = [];
    assert.deepEqual(await answers(), [WITHHELD_ANSWER]);
    user.accessGroups = ["g1"];

    assert.deepEqual(await answers(), ["DERIVED-ANSWER"]);
  });

  it("checks cited documents even if provenance omits them", async () => {
    message("user", "Question");
    message("assistant", "MIXED-ANSWER", {
      sources: [source("secret")],
      ...provenance("document_backed", "handbook"),
    });
    user.accessGroups = [];

    assert.deepEqual(await answers(), [WITHHELD_ANSWER]);
  });

  const invalid: [string, unknown][] = [
    ["the unknown type", { type: "unknown", documentIds: [] }],
    ["an unrecognised type", { type: "guessed", documentIds: [] }],
    ["no document list", { type: "conversation_only" }],
    ["an empty document ID", { type: "conversation_only", documentIds: [""] }],
    ["a numeric document ID", { type: "conversation_only", documentIds: [7] }],
    ["no documents though document backed", { type: "document_backed", documentIds: [] }],
    ["a null value", null],
  ];

  for (const [name, value] of invalid) {
    it(`withholds an answer whose provenance has ${name}`, async () => {
      message("user", "Question");
      message("assistant", "UNVERIFIED-ANSWER", { provenance: value });

      assert.deepEqual(await answers(), [WITHHELD_ANSWER]);
    });
  }
});

describe("conversation retrieval access", () => {
  it("returns answers and citations unchanged while access is valid", async () => {
    turn("Leave?", "PUBLIC-ANSWER", "handbook");
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    followUp("Repeat that", "DERIVED-ANSWER", "secret", "handbook");

    const { status, body, text } = await open();

    assert.equal(status, 200);
    assert.equal(body.data.title, "Leave?");
    assert.deepEqual(body.data.messages, visible());
    assert.doesNotMatch(text, /provenance|conversation_only|documentIds/);
  });

  const revocations: [string, () => void][] = [
    ["the user leaves the group", () => (user.accessGroups = [])],
    ["the user moves business unit", () => (user.businessUnit = "Finance")],
    ["the document is removed", () => index.delete("secret")],
    ["the document moves business unit", () => (index.get("secret")!.businessUnit = "Finance")],
  ];

  for (const [name, revoke] of revocations) {
    it(`withholds the answer and its sources when ${name}`, async () => {
      turn("Launch code?", "RESTRICTED-ANSWER", "secret");
      revoke();

      const { status, text, body } = await open();

      assert.equal(status, 200);
      assert.doesNotMatch(text, /RESTRICTED-ANSWER|content of secret|title of secret/);
      const { sources: _sources, ...stored } = messages[1];
      assert.deepEqual(body.data.messages[1], { ...stored, content: WITHHELD_ANSWER });
    });
  }

  it("withholds a conversation-only answer derived from a restricted one", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    followUp("Repeat that", "DERIVED-ANSWER", "secret");
    user.accessGroups = [];

    assert.deepEqual(await answers(), [WITHHELD_ANSWER, WITHHELD_ANSWER]);
  });

  it("keeps order, user messages and earlier answers with mixed access", async () => {
    followUp("Hello", "GREETING");
    turn("Leave?", "PUBLIC-ANSWER", "handbook");
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    message("user", "Unanswered");
    turn("Leave again?", "LATER-ANSWER", "handbook");
    user.accessGroups = [];

    const { body } = await open();

    assert.deepEqual(
      body.data.messages.map(({ id }: any) => id),
      messages.map(({ id }) => id),
    );
    assert.deepEqual(await contents(), [
      "Hello", "GREETING",
      "Leave?", "PUBLIC-ANSWER",
      "Launch code?", WITHHELD_ANSWER,
      "Unanswered",
      "Leave again?", WITHHELD_ANSWER,
    ]);
    assert.equal(body.data.messages[3].sources[0].documentId, "handbook");
  });

  it("withholds an answer when any one of its sources is refused", async () => {
    turn("Both?", "MIXED-ANSWER", "handbook", "secret");
    user.accessGroups = [];

    assert.deepEqual(await answers(), [WITHHELD_ANSWER]);
  });

  it("checks answers older than the returned messages", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    for (let i = 0; i < 60; i++) turn(`q${i}`, `LATER-ANSWER-${i}`);
    user.accessGroups = [];

    const { text, body } = await open();

    assert.equal(body.data.messages.length, 100);
    assert.doesNotMatch(text, /LATER-ANSWER/);
  });

  const invalid: [string, unknown][] = [
    ["an empty document ID", [source("")]],
    ["no document ID", [{ title: "t", content: "c" }]],
    ["a numeric document ID", [{ documentId: 7 }]],
    ["an unknown document", [source("never-indexed")]],
    ["a null source", [null]],
    ["null sources", null],
    ["sources that are not a list", source("handbook")],
  ];

  for (const [name, sources] of invalid) {
    it(`withholds an answer with ${name}`, async () => {
      turn("Before?", "EARLIER-ANSWER", "handbook");
      message("user", "Question");
      message("assistant", "UNVERIFIED-ANSWER", { sources });

      assert.deepEqual(await answers(), ["EARLIER-ANSWER", WITHHELD_ANSWER]);
    });
  }

  it("shows answers that depend on no document without any lookup", async () => {
    followUp("My name is Sam", "Hello Sam");
    followUp("Again?", "Sam");
    user.accessGroups = [];

    assert.deepEqual((await open()).body.data.messages, visible());
    assert.equal(searches, 0);
  });

  it("returns 404 for another user's conversation without reading it", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    user.userId = "user-2";

    const { status, text } = await open();

    assert.equal(status, 404);
    assert.doesNotMatch(text, /RESTRICTED-ANSWER|Launch code/);
    assert.equal(searches, 0);
  });

  it("returns no messages when access cannot be checked", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    searchFails = true;

    const { status, text } = await open();

    assert.equal(status, 500);
    assert.doesNotMatch(text, /RESTRICTED-ANSWER|content of secret|Launch code/);
  });

  it("leaves stored messages unchanged, so restored access shows them again", async () => {
    turn("Launch code?", "RESTRICTED-ANSWER", "secret");
    user.accessGroups = [];
    await open();
    user.accessGroups = ["g1"];

    assert.deepEqual((await open()).body.data.messages, messages);
  });
});
