// Standalone integration test for conversation management (list, pagination,
// titles, updatedAt, ownership, delete). Talks to the real Cosmos DB, but only
// with throwaway users ("test-<uuid>") and deletes everything it creates.
// No LLM / search calls are made.
//
// Run: npx tsx src/tests/testConversationManagement.ts

import { randomUUID } from "crypto";

import { messagesContainer } from "../config/cosmos";
import {
  createConversation,
  listConversations,
  getConversation,
  addMessage,
  deleteConversation,
} from "../services/conversationService";
import { generateConversationTitle } from "../utils/conversationTitle";

const userA = `test-${randomUUID()}`;
const userB = `test-${randomUUID()}`;

// Reading a conversation checks the reader's document access.
const asReader = (userId: string) => ({
  userId,
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: [],
});
const created: Array<{ id: string; userId: string }> = [];

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}`, detail ?? "");
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function newConversation(userId: string) {
  const c = await createConversation(userId);
  created.push({ id: c.id, userId });
  return c;
}

async function expectAppError(fn: () => Promise<unknown>, status: number) {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return e?.statusCode === status;
  }
}

async function countMessages(conversationId: string) {
  const { resources } = await messagesContainer.items
    .query<number>(
      {
        query: "SELECT VALUE COUNT(1) FROM c WHERE c.conversationId = @id",
        parameters: [{ name: "@id", value: conversationId }],
      },
      { partitionKey: conversationId },
    )
    .fetchAll();
  return resources[0] ?? 0;
}

async function run() {
  console.log("Title generation (pure)");
  check("normalizes whitespace", generateConversationTitle("  What \n is\t\tAzure   AI Search? ") === "What is Azure AI Search?");
  const long = generateConversationTitle("word ".repeat(60)) ?? "";
  check("truncates long input with ellipsis", long.endsWith("…") && Array.from(long).length <= 60, long);
  check("no mid-word cut", !/wor…$/.test(long) && !/wo…$/.test(long), long);
  check("whitespace-only -> null", generateConversationTitle("  \n ") === null);
  const emoji = generateConversationTitle("😀".repeat(100)) ?? "";
  check("does not split surrogate pairs", !/[\uD800-\uDBFF]…$/.test(emoji) && Array.from(emoji).length <= 60);

  console.log("\nEmpty list");
  const empty = await listConversations(userA, 5);
  check("fresh user gets empty items", empty.items.length === 0 && empty.continuationToken === null && empty.hasMore === false, empty);

  console.log("\nCreate + titles + updatedAt");
  const first = await newConversation(userA);
  check("new conversation has no title", (await getConversation(first.id, asReader(userA)))?.title === undefined);

  await sleep(15);
  await addMessage(first.id, userA, "user", "  What is\nAzure AI   Search?  ");
  const afterFirst = await getConversation(first.id, asReader(userA));
  check("title set from first user question", afterFirst?.title === "What is Azure AI Search?", afterFirst?.title);
  check("updatedAt changed after first message", (afterFirst?.updatedAt ?? "") > first.updatedAt, [first.updatedAt, afterFirst?.updatedAt]);

  await sleep(15);
  await addMessage(first.id, userA, "assistant", "It is a search service.");
  const afterAssistant = await getConversation(first.id, asReader(userA));
  check("assistant message does not set/change title", afterAssistant?.title === "What is Azure AI Search?");
  check("updatedAt changed after assistant message", (afterAssistant?.updatedAt ?? "") > (afterFirst?.updatedAt ?? ""));

  await sleep(15);
  await addMessage(first.id, userA, "user", "A totally different follow-up question");
  const afterFollowUp = await getConversation(first.id, asReader(userA));
  check("follow-up keeps the existing title", afterFollowUp?.title === "What is Azure AI Search?", afterFollowUp?.title);
  check("updatedAt is valid ISO 8601", new Date(afterFollowUp!.updatedAt).toISOString() === afterFollowUp!.updatedAt);
  check("messages in chronological order", (afterFollowUp?.messages ?? []).every((m, i, a) => i === 0 || a[i - 1]!.createdAt <= m.createdAt));
  check("3 messages returned", afterFollowUp?.messages.length === 3);

  console.log("\nConcurrent first messages (title race)");
  const race = await newConversation(userA);
  await Promise.all([
    addMessage(race.id, userA, "user", "Concurrent question ONE"),
    addMessage(race.id, userA, "user", "Concurrent question TWO"),
    addMessage(race.id, userA, "user", "Concurrent question THREE"),
  ]);
  const raced = await getConversation(race.id, asReader(userA));
  check("exactly one title won", ["Concurrent question ONE", "Concurrent question TWO", "Concurrent question THREE"].includes(raced?.title ?? ""), raced?.title);
  check("all 3 messages stored", raced?.messages.length === 3);
  await addMessage(race.id, userA, "user", "Later question");
  check("race winner not overwritten later", (await getConversation(race.id, asReader(userA)))?.title === raced?.title);

  console.log("\nListing, ordering, pagination (7 conversations for userA, limit 3)");
  const more: string[] = [];
  for (let i = 0; i < 5; i++) {
    const c = await newConversation(userA);
    more.push(c.id);
    await sleep(15);
  }
  // Bump `first` so it becomes the most recently updated one.
  await addMessage(first.id, userA, "user", "Bump to top");
  // userB has a conversation that must never show up for userA.
  const bConv = await newConversation(userB);
  await addMessage(bConv.id, userB, "user", "B secret question");

  const seen: string[] = [];
  const pageSizes: number[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const page = await listConversations(userA, 3, token);
    pages++;
    pageSizes.push(page.items.length);
    seen.push(...page.items.map((i) => i.id));
    check(`page ${pages}: hasMore matches token`, page.hasMore === (page.continuationToken !== null));
    check(`page ${pages}: at most 3 items`, page.items.length <= 3);
    token = page.continuationToken ?? undefined;
  } while (token && pages < 10);

  check("all 7 conversations returned across pages", seen.length === 7, seen.length);
  check("no duplicates across pages", new Set(seen).size === seen.length);
  check("multiple pages were needed", pages >= 3, pageSizes);
  check("userB's conversation never listed for userA", !seen.includes(bConv.id));
  check("most recently updated conversation first", seen[0] === first.id, seen[0]);

  const all = await listConversations(userA, 50);
  const stamps = all.items.map((i) => i.updatedAt);
  check("ordered by updatedAt DESC", stamps.every((s, i) => i === 0 || stamps[i - 1]! >= s));
  check("single page when limit >= total, no token", all.items.length === 7 && all.continuationToken === null && all.hasMore === false);
  check("summary has no messages/userId", all.items.every((i) => !("messages" in i) && !("userId" in i)));
  check("untitled conversation has title null", all.items.some((i) => i.title === null));

  check("invalid continuation token -> 400", await expectAppError(() => listConversations(userA, 3, "not-a-real-token"), 400));

  console.log("\nOwnership");
  check("other user cannot get conversation", (await getConversation(first.id, asReader(userB))) === null);
  check("other user cannot add message (404)", await expectAppError(() => addMessage(first.id, userB, "user", "hijack"), 404));
  check("other user cannot delete (false)", (await deleteConversation(first.id, userB)) === false);
  check("conversation intact after foreign delete attempt", (await getConversation(first.id, asReader(userA))) !== null);
  check("foreign message attempt left no trace", (await getConversation(first.id, asReader(userA)))?.messages.every((m) => m.content !== "hijack") === true);

  console.log("\nDelete");
  check("messages exist before delete", (await countMessages(first.id)) === 4);
  check("delete returns true", (await deleteConversation(first.id, userA)) === true);
  check("conversation gone", (await getConversation(first.id, asReader(userA))) === null);
  check("messages gone", (await countMessages(first.id)) === 0);
  check("second delete returns false (404 path)", (await deleteConversation(first.id, userA)) === false);
}

async function cleanup() {
  for (const c of created) {
    await deleteConversation(c.id, c.userId).catch(() => undefined);
  }
}

run()
  .catch((error) => {
    failures++;
    console.error("Test run crashed:", error);
  })
  .finally(async () => {
    await cleanup();
    console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  });
