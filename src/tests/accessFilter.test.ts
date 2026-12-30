import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import OpenAI from "openai";
import { SearchClient } from "@azure/search-documents";

import {
  compileFilter,
  type FilterableDocument,
} from "../evaluation/offline/odataFilter";
import type { UserContext } from "../interfaces/userContext";

const { searchDocuments, canAccessDocuments } = await import(
  "../services/vectorSearchService"
);

let filters: string[];

beforeEach(() => {
  filters = [];
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
  mock.method(SearchClient.prototype, "search", (async (
    _text: string,
    options: any,
  ) => {
    filters.push(options.filter);
    return { results: [] };
  }) as any);
});

afterEach(() => mock.restoreAll());

const user = (overrides: Partial<UserContext> = {}): UserContext => ({
  userId: "user-1",
  businessUnit: "bu-a",
  isEmployee: true,
  accessGroups: ["g1"],
  ...overrides,
});

async function filterFor(context: UserContext): Promise<string> {
  filters = [];
  await searchDocuments("question", context);
  assert.equal(filters.length, 1);
  return filters[0]!;
}

const PUBLIC = "accessLevel eq 'public'";
const INTERNAL = "accessLevel eq 'internal'";
const restrictedTo = (groups: string) =>
  `(accessLevel eq 'confidential' and accessGroups/any(g: ${groups})) or ` +
  `(accessLevel eq 'restricted' and accessGroups/any(g: ${groups}))`;
const ONE = "g eq 'g1'";
const TWO = "g eq 'g1' or g eq 'g2'";

describe("exact authorization filter passed to the search client", () => {
  const cases: [string, Partial<UserContext>, string][] = [
    [
      "employee without groups",
      { accessGroups: [] },
      `businessUnit eq 'bu-a' and (${PUBLIC} or ${INTERNAL})`,
    ],
    [
      "non-employee without groups",
      { isEmployee: false, accessGroups: [] },
      `businessUnit eq 'bu-a' and (${PUBLIC})`,
    ],
    [
      "employee with one group",
      {},
      `businessUnit eq 'bu-a' and (${PUBLIC} or ${INTERNAL} or ${restrictedTo(ONE)})`,
    ],
    [
      "non-employee with one group",
      { isEmployee: false },
      `businessUnit eq 'bu-a' and (${PUBLIC} or ${restrictedTo(ONE)})`,
    ],
    [
      "several groups, with blanks, duplicates and padding",
      { accessGroups: ["g1", " g2 ", "g1", "", "  "] },
      `businessUnit eq 'bu-a' and (${PUBLIC} or ${INTERNAL} or ${restrictedTo(TWO)})`,
    ],
    [
      "only blank groups",
      { accessGroups: ["", " "] },
      `businessUnit eq 'bu-a' and (${PUBLIC} or ${INTERNAL})`,
    ],
    [
      "quotes in values",
      { businessUnit: "a' or 'b", accessGroups: ["x') or ('y"] },
      `businessUnit eq 'a'' or ''b' and (${PUBLIC} or ${INTERNAL} or ${restrictedTo("g eq 'x'') or (''y'")})`,
    ],
  ];

  for (const [name, overrides, expected] of cases) {
    it(name, async () => {
      assert.equal(await filterFor(user(overrides)), expected);
    });
  }

  it("uses the same filter, narrowed to the document, for access checks", async () => {
    const filter = await filterFor(user());
    filters = [];

    await canAccessDocuments(["doc'1"], user());

    assert.deepEqual(filters, [`documentId eq 'doc''1' and ${filter}`]);
  });

  for (const [name, overrides] of [
    ["user ID", { userId: " " }],
    ["business unit", { businessUnit: "" }],
    ["access group list", { accessGroups: undefined as unknown as string[] }],
  ] as [string, Partial<UserContext>][]) {
    it(`never searches without a ${name}`, async () => {
      await assert.rejects(searchDocuments("question", user(overrides)));
      await assert.rejects(canAccessDocuments(["d"], user(overrides)));
      assert.equal(filters.length, 0);
    });
  }
});

// Every business unit, access level and group membership combination.
const documents: FilterableDocument[] = ["bu-a", "bu-b"].flatMap(
  (businessUnit) =>
    ["public", "internal", "confidential", "restricted"].flatMap(
      (accessLevel) =>
        [[], ["g1"], ["g9"], ["g9", "g2"]].map((accessGroups) => ({
          documentId: `${businessUnit}/${accessLevel}/${accessGroups.join("+")}`,
          businessUnit,
          accessLevel,
          accessGroups,
        })),
    ),
);

// The access rules, stated independently of how the filter is built.
function mayRead(context: UserContext, document: FilterableDocument): boolean {
  if (document.businessUnit !== context.businessUnit) return false;
  if (document.accessLevel === "public") return true;
  if (document.accessLevel === "internal") return context.isEmployee;
  return document.accessGroups.some((g) => context.accessGroups.includes(g));
}

const admitted = (filter: string) => {
  const matches = compileFilter(filter);
  return documents.filter((d) => matches(d)).map((d) => d.documentId);
};

describe("documents the filter admits", () => {
  for (const businessUnit of ["bu-a", "bu-b"]) {
    for (const isEmployee of [true, false]) {
      for (const accessGroups of [[], ["g1"], ["g2"], ["g1", "g2"]]) {
        const context = user({ businessUnit, isEmployee, accessGroups });

        it(`${businessUnit}, employee=${isEmployee}, groups=[${accessGroups}]`, async () => {
          assert.deepEqual(
            admitted(await filterFor(context)),
            documents
              .filter((document) => mayRead(context, document))
              .map((document) => document.documentId),
          );
        });
      }
    }
  }
});

// Guards the check above: it must be able to tell wrong grouping apart.
describe("incorrect AND/OR grouping", () => {
  const context = user();
  const expected = documents
    .filter((document) => mayRead(context, document))
    .map((document) => document.documentId);

  const mistakes: [string, (filter: string) => string][] = [
    [
      "no parentheses around the permission alternatives",
      (filter) =>
        filter.replace("and (accessLevel", "and accessLevel").slice(0, -1),
    ],
    [
      'a level and its group condition joined by "or"',
      (filter) =>
        filter.replace(
          /\(accessLevel eq 'confidential' and (accessGroups\/any\(g: [^)]*\))\)/,
          "accessLevel eq 'confidential' or $1",
        ),
    ],
    [
      "business unit as an alternative",
      (filter) => filter.replace("'bu-a' and", "'bu-a' or"),
    ],
  ];

  for (const [name, mutate] of mistakes) {
    it(`is detected: ${name}`, async () => {
      const filter = await filterFor(context);
      const wrong = mutate(filter);

      assert.notEqual(wrong, filter);
      assert.notDeepEqual(admitted(wrong), expected);
    });
  }

  it("rejects filter syntax it does not model", () => {
    assert.throws(() => compileFilter("not (accessLevel eq 'public')"));
    assert.throws(() => compileFilter("accessLevel ne 'public'"));
    assert.throws(() => compileFilter("(accessLevel eq 'public'"));
  });
});
