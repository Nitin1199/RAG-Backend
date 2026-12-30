import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import type { PiiCategory, PiiEntity } from "../services/piiService";

const { TextAnalysisClient } = await import("@azure/ai-language-text");
const { createPiiService } = await import("../services/piiService");
const { redactPii } = await import("../services/piiRedaction");
const {
  splitIntoWindows,
  reconcileDetections,
  splitsCharacter,
  WINDOW_CHARACTERS,
  OVERLAP_CHARACTERS,
} = await import("../services/piiChunking");

// Fake identifiers, matched whole, as Azure would report them.
const VALUES: [string, PiiCategory, string][] = [
  ["jane.doe@example.com", "email", "Email"],
  ["+1-425-555-0100", "phone", "PhoneNumber"],
  ["GB82WEST12345698765432", "bank", "InternationalBankingAccountNumber"],
  ["856-45-6789", "government", "USSocialSecurityNumber"],
];

const found = (text: string, value: string, azureName: string) => {
  const entities = [];
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
    entities.push({
      text: value,
      category: azureName,
      offset: at,
      length: value.length,
      confidenceScore: 1,
    });
  }
  return entities;
};

const detectAll = (text: string) =>
  VALUES.flatMap(([value, , name]) => found(text, value, name));

let analyzed: string[];
let respond: (text: string, call: number) => object;

beforeEach(() => {
  analyzed = [];
  respond = (text) => ({ entities: detectAll(text), warnings: [] });
  mock.method(
    TextAnalysisClient.prototype,
    "analyze",
    async (_kind: string, documents: any[]) => {
      const { text } = documents[0];
      analyzed.push(text);
      return [{ id: "1", ...respond(text, analyzed.length) }];
    },
  );
});

afterEach(() => mock.restoreAll());

const service = createPiiService({
  mode: "redact",
  endpoint: "https://test.invalid",
  key: "test",
});

const redact = async (text: string) =>
  redactPii(text, (await service.processText(text)).entities);

// Distinct at every position, so a slice taken from the wrong place shows.
const numbered = (length: number) =>
  Array.from({ length: length / 4 + 1 }, (_, i) => i.toString(36).padStart(4, "."))
    .join("")
    .slice(0, length);

function assertCovers(text: string) {
  const windows = splitIntoWindows(text);
  let end = 0;

  for (const [index, window] of windows.entries()) {
    const windowEnd = window.start + window.text.length;

    assert.equal(window.text, text.slice(window.start, windowEnd));
    assert.ok(window.text.length <= 5120);
    assert.ok(!splitsCharacter(text, window.start));
    assert.ok(!splitsCharacter(text, windowEnd));
    if (index > 0) assert.ok(end - window.start >= OVERLAP_CHARACTERS);
    end = windowEnd;
  }

  assert.equal(windows[0]!.start, 0);
  assert.equal(end, text.length);
  return windows;
}

describe("PII windows", () => {
  it("keeps a text within the service limit whole", () => {
    for (const length of [1, 5000, 5119, 5120]) {
      assert.equal(assertCovers(numbered(length)).length, 1);
    }
  });

  it("splits longer texts without losing a character", () => {
    for (const [length, count] of [
      [5121, 2],
      [9000, 2],
      [9001, 3],
      [16000, 4],
      [100_000, 25],
    ] as const) {
      assert.equal(assertCovers(numbered(length)).length, count);
    }
  });

  it("never splits a surrogate pair", () => {
    for (const prefix of ["", "x"]) {
      assertCovers(prefix + "😀".repeat(9000));
      assertCovers(prefix + "𠜎 ".repeat(6000));
    }
  });

  it("ends at a space or line break when one is near", () => {
    for (const separator of [" ", "\n"]) {
      const text = `${"a".repeat(4700)}${separator}${"b".repeat(3000)}`;

      assert.equal(assertCovers(text)[0]!.text.length, 4701);
    }
    const early = `a ${"b".repeat(8000)}`;
    assert.equal(assertCovers(early)[0]!.text.length, WINDOW_CHARACTERS);
  });
});

describe("PII detection across windows", () => {
  for (const [value, category] of VALUES) {
    it(`redacts a ${category} value at every position around the cuts`, async () => {
      // Across the end of the first window, inside the overlap, and across the
      // start of the second.
      for (const at of [4990, 4975, 4500, 3995, 3980]) {
        const text = numbered(9000);
        const input = text.slice(0, at) + value + text.slice(at);
        const output = await redact(input);

        assert.equal(output.split("[").length, 2, `${at}`);
        assert.ok(output.startsWith(text.slice(0, at) + "["), `${at}`);
        assert.ok(output.endsWith("]" + text.slice(at)), `${at}`);
      }
    });
  }

  it("redacts many identifiers with exact offsets", async () => {
    const [email, phone] = [VALUES[0]![0], VALUES[1]![0]];
    const parts = ["😀 ".repeat(2000), "\n\tnote, ".repeat(700), "é".repeat(4000)];
    const input = parts[0] + email + phone + parts[1] + email + parts[2] + phone;

    assert.equal(
      await redact(input),
      `${parts[0]}[EMAIL][PHONE]${parts[1]}[EMAIL]${parts[2]}[PHONE]`,
    );
    assert.ok(analyzed.length > 1);
  });

  it("returns one entity for a value seen by two windows", async () => {
    const input = `${"a".repeat(4400)} ${VALUES[0]![0]} ${"b".repeat(3000)}`;
    const result = await service.processText(input);

    assert.equal(analyzed.length, 2);
    assert.equal(result.entities.length, 1);
    assert.equal(result.redactedText, undefined);
  });

  const long = "a".repeat(9000);
  const failures: [string, (text: string, call: number) => object][] = [
    ["an error", () => ({ error: { code: "Invalid" } })],
    ["a warning", () => ({ entities: [], warnings: [{ code: "Truncated" }] })],
    [
      "an offset outside the window",
      () => ({
        entities: [
          { text: "a", category: "Email", offset: -1, length: 1, confidenceScore: 1 },
        ],
      }),
    ],
    [
      "a value at a cut that no other window reports",
      (text) => ({
        entities: [
          {
            text: text.slice(-10),
            category: "Email",
            offset: text.length - 10,
            length: 10,
            confidenceScore: 1,
          },
        ],
      }),
    ],
  ];

  for (const [name, fail] of failures) {
    it(`fails on ${name}`, async () => {
      respond = (text, call) =>
        call === 1 ? fail(text, call) : { entities: [] };

      await assert.rejects(service.processText(long), {
        name: "PiiServiceError",
      });
    });
  }
});

describe("PII reconciliation", () => {
  const first = { start: 0, text: "a".repeat(5000) };
  const second = { start: 4000, text: "a".repeat(5000) };
  const at = (
    category: PiiCategory,
    offset: number,
    length: number,
  ): PiiEntity => ({ category, offset, length, confidenceScore: 1 });
  const reconcile = (...items: [typeof first, PiiEntity][]) =>
    reconcileDetections(
      items.map(([window, entity]) => ({ window, entity })),
      9000,
    );

  it("drops a fragment that a complete detection contains", () => {
    const whole = at("bank", 4980, 30);

    assert.deepEqual(
      reconcile([first, at("phone", 4980, 20)], [second, whole]),
      [whole],
    );
  });

  it("refuses a fragment that is not wholly contained", () => {
    assert.equal(
      reconcile([first, at("bank", 4980, 20)], [second, at("bank", 4990, 30)]),
      undefined,
    );
    assert.equal(reconcile([second, at("email", 4001, 10)]), undefined);
  });

  it("leaves overlaps to redaction", () => {
    const text = "a".repeat(9000);
    const same = reconcile(
      [first, at("phone", 4500, 10)],
      [second, at("phone", 4505, 10)],
    )!;
    const different = reconcile(
      [first, at("phone", 4500, 10)],
      [second, at("bank", 4500, 10)],
    )!;

    assert.equal(redactPii(text, same).length, 9000 - 15 + "[PHONE]".length);
    assert.throws(() => redactPii(text, different), { name: "PiiServiceError" });
  });
});
