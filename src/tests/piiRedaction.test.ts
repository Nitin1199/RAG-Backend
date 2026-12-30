import "./helpers/testEnv";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PiiCategory, PiiEntity } from "../services/piiService";

const { redactPii } = await import("../services/piiRedaction");

const at = (
  category: PiiCategory,
  offset: number,
  length: number,
): PiiEntity => ({ category, offset, length, confidenceScore: 1 });

// An entity for the first occurrence of a value.
const of = (text: string, value: string, category: PiiCategory) =>
  at(category, text.indexOf(value), value.length);

const email = "a@b.example";
const phone = "+1 425 555 0100";

describe("PII redaction", () => {
  it("returns the text unchanged without entities", () => {
    const text = "  Nothing\n here,  at all. ";

    assert.equal(redactPii(text, []), text);
    assert.equal(redactPii("", []), "");
  });

  it("uses a typed placeholder for each category", () => {
    for (const [category, placeholder] of [
      ["email", "[EMAIL]"],
      ["phone", "[PHONE]"],
      ["card", "[CREDIT_CARD]"],
      ["bank", "[BANK_IDENTIFIER]"],
      ["government", "[GOVERNMENT_ID]"],
    ] as const) {
      assert.equal(
        redactPii("is XXXX ok", [at(category, 3, 4)]),
        `is ${placeholder} ok`,
      );
    }
  });

  it("replaces several categories, given in any order", () => {
    const text = `Mail ${email},\tor call (${phone}).\n  Ref AB-12!`;

    assert.equal(
      redactPii(text, [of(text, phone, "phone"), of(text, email, "email")]),
      "Mail [EMAIL],\tor call ([PHONE]).\n  Ref AB-12!",
    );
  });

  it("replaces every occurrence of a category", () => {
    assert.equal(
      redactPii("aa bb aa", [at("email", 0, 2), at("email", 6, 2)]),
      "[EMAIL] bb [EMAIL]",
    );
  });

  it("keeps adjacent entities separate, from the start to the end", () => {
    assert.equal(
      redactPii("aaabbbccc", [
        at("email", 0, 3),
        at("email", 3, 3),
        at("phone", 6, 3),
      ]),
      "[EMAIL][EMAIL][PHONE]",
    );
  });

  it("counts UTF-16 units past emoji and supplementary characters", () => {
    for (const prefix of ["😀 ", "👩‍👩‍👧 ", "𠜎𝔘: ", "é e\u0301 "]) {
      const text = `${prefix}${email} 😀`;

      assert.equal(
        redactPii(text, [of(text, email, "email")]),
        `${prefix}[EMAIL] 😀`,
      );
    }
  });

  it("merges duplicate and overlapping ranges of one category", () => {
    for (const second of [at("phone", 2, 4), at("phone", 3, 2), at("phone", 4, 4)]) {
      const end = Math.max(6, second.offset + second.length);
      const text = "0123456789";

      assert.equal(
        redactPii(text, [at("phone", 2, 4), second]),
        `01[PHONE]${text.slice(end)}`,
      );
    }
  });

  it("fails closed on anything it cannot place", () => {
    const text = "SECRET 😀 value";
    const cases: PiiEntity[][] = [
      [at("phone", 0, 6), at("bank", 0, 6)],
      [at("phone", 0, 6), at("email", 3, 6)],
      [at("email", -1, 3)],
      [at("email", text.length, 1)],
      [at("email", 10, 100)],
      [at("email", 0, 0)],
      [at("email", 0, -2)],
      [at("email", 0.5, 2)],
      [at("email", Number.NaN, 2)],
      // Halfway through the emoji, at either end.
      [at("email", 8, 3)],
      [at("email", 0, 8)],
      [at("person" as PiiCategory, 0, 6)],
      [at("toString" as PiiCategory, 0, 6)],
      // One bad entity among good ones.
      [at("email", 0, 6), at("email", 99, 1)],
    ];

    for (const entities of cases) {
      assert.throws(
        () => redactPii(text, entities),
        { name: "PiiServiceError", message: "PII redaction failed." },
        JSON.stringify(entities),
      );
    }
  });
});
