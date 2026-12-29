import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  NormalizedBlock,
  NormalizedDocument,
} from "../interfaces/normalizedDocument";
import {
  chunkDocument,
  splitIntoChunks,
} from "../services/chunkingService";
import { normalizeText } from "../services/textExtractionService";

const access = ["hr", "restricted", ["payroll"]] as const;
const chunk = (content: string | NormalizedDocument) =>
  chunkDocument(content, "doc", "Title", ...access.slice(0, 2) as [string, string], [
    ...access[2],
  ]);
const document = (blocks: NormalizedBlock[]): NormalizedDocument => ({
  fileName: "a.pdf",
  pageCount: 2,
  blocks,
});
const source = { extractor: "document-intelligence" } as const;
const paragraph = (content: string, page = 1): NormalizedBlock => ({
  type: "paragraph",
  content,
  source,
  pageStart: page,
  pageEnd: page,
});
const heading = (content: string, level: number): NormalizedBlock => ({
  type: "heading",
  content,
  level,
  source,
});
const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

describe("TXT and Markdown chunking", () => {
  it("is the same as chunking the file text", () => {
    const text = "# Title\n\n" + words("w", 900) + "\n\n## More\n- a\n- b";
    const expected = splitIntoChunks(text, "doc", "Title", "hr", "restricted", [
      "payroll",
    ]);

    for (const markdown of [true, false]) {
      assert.deepEqual(
        chunk(normalizeText("a.md", text, { markdown })),
        expected,
      );
    }
    assert.deepEqual(chunk(text), expected);
  });

  it("finishes when a long word follows a short one", () => {
    const chunks = chunk(`${"a".repeat(20)} ${"b".repeat(2000)}`);

    assert.ok(chunks.length < 10);
  });
});

describe("block chunking", () => {
  it("adds the heading path and keeps paragraphs whole", () => {
    const first = words("a", 100);
    const second = words("b", 150);
    const chunks = chunk(
      document([
        heading("Guide", 1),
        heading("Setup", 2),
        paragraph(first),
        paragraph(second, 2),
        heading("Use", 2),
        paragraph("Run it.", 2),
      ]),
    );

    assert.equal(chunks.length, 3);
    assert.ok(chunks[0]!.content.startsWith(`Guide > Setup\n${first}`));
    assert.ok(chunks[1]!.content.includes(second));
    assert.equal(chunks[2]!.content, "Guide > Use\nRun it.");
    assert.deepEqual([chunks[0]!.pageStart, chunks[0]!.pageEnd], [1, 1]);
    assert.deepEqual([chunks[1]!.pageStart, chunks[1]!.pageEnd], [1, 2]);
    for (const [i, c] of chunks.entries()) {
      assert.equal(c.id, `doc-${i}`);
      assert.ok(c.content.length <= 1000);
      assert.equal(c.accessLevel, "restricted");
      assert.deepEqual(c.accessGroups, ["payroll"]);
    }
  });

  it("splits a long paragraph with overlap and no lost words", () => {
    const text = words("w", 600);
    const chunks = chunk(document([heading("Long", 1), paragraph(text)]));
    const all = chunks.map((c) => c.content).join(" ");

    assert.ok(chunks.length > 2);
    assert.ok(chunks.every((c) => c.content.startsWith("Long\n")));
    assert.ok(chunks.every((c) => c.content.length <= 1000));
    for (const word of text.split(" ")) assert.ok(all.includes(word));
  });

  it("puts a heading with nothing under it on the next chunk", () => {
    const chunks = chunk(
      document([heading("Title", 2), heading("Next", 2), paragraph("Body")]),
    );

    assert.deepEqual(
      chunks.map((c) => c.content),
      ["Title\nNext\nBody"],
    );
  });

  it("loses no heading when none has anything under it", () => {
    const names = Array.from({ length: 80 }, (_, i) => `Heading number ${i}`);
    const chunks = chunk(document(names.map((name) => heading(name, 2))));
    const all = chunks.map((c) => c.content).join("\n").split("\n");

    assert.deepEqual(all, names);
    assert.ok(chunks.every((c) => c.content.length <= 1000));
  });

  it("repeats the header of a large table in every chunk", () => {
    const header = "| Name | Description |\n| --- | --- |";
    const rows = Array.from(
      { length: 60 },
      (_, i) => `| item${i} | ${words("d", 10)} |`,
    );
    const chunks = chunk(
      document([
        heading("Catalog", 1),
        {
          type: "table",
          content: [header, ...rows].join("\n"),
          cells: [],
          rowCount: 61,
          columnCount: 2,
          headerRowCount: 1,
          tableIndex: 0,
          source,
        },
      ]),
    );

    assert.ok(chunks.length > 2);
    for (const c of chunks) {
      assert.ok(c.content.startsWith(`Catalog\n${header}\n`));
      assert.ok(c.content.length <= 1000);
    }
    assert.deepEqual(
      chunks.flatMap((c) => c.content.split("\n").slice(3)),
      rows,
    );
  });

  it("gives the same result every time", () => {
    const input = document([paragraph(words("w", 700))]);

    assert.deepEqual(chunk(input), chunk(input));
  });

  it("keeps every word of long headings", () => {
    const title = words("t", 40);
    const section = words("s", 30);
    const huge = words("h", 200);
    const chunks = chunk(
      document([
        heading(title, 1),
        heading(section, 2),
        paragraph("Body one."),
        heading(huge, 2),
        paragraph("Body two."),
      ]),
    );
    const all = chunks.map((c) => c.content).join(" ");

    for (const word of `${title} ${section} ${huge}`.split(" ")) {
      assert.ok(all.split(/\s+/).includes(word), word);
    }
    assert.ok(chunks.every((c) => c.content.length <= 1000));
  });
});
