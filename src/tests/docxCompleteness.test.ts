import {
  fakeDocumentIntelligence,
  layout,
  makeDocx,
  makeDocxXml,
  para,
  run,
  tableXml,
} from "./helpers/documentFixtures";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { documentProcessingConfig } from "../config/documentProcessing";
import { extractDocument } from "../services/documentExtractionService";
import { readDocxSource } from "../services/docxSourceService";

const analysis = fakeDocumentIntelligence();
const LIMIT = documentProcessingConfig.maxDocxCharacters;

afterEach(() => {
  documentProcessingConfig.maxDocxCharacters = LIMIT;
});

// What the service returns: paragraphs, and tables given as rows of cell text.
type Item = string | { rows: string[][] };

function result(items: Item[]) {
  const parts = items.flatMap((item) =>
    typeof item === "string" ? [item] : item.rows.flat(),
  );
  const analyzed = layout(parts.map((content) => ({ content })));
  let next = 0;

  for (const item of items) {
    if (typeof item === "string") {
      next++;
      continue;
    }

    const cells = item.rows.flatMap((row, rowIndex) =>
      row.map((content, columnIndex) => ({ rowIndex, columnIndex, content })),
    );
    const first = analyzed.paragraphs[next].spans[0];
    next += cells.length;
    const last = analyzed.paragraphs[next - 1].spans[0];

    analyzed.tables.push({
      rowCount: item.rows.length,
      columnCount: item.rows[0]!.length,
      cells,
      spans: [
        { offset: first.offset, length: last.offset + last.length - first.offset },
      ],
    });
  }

  return analyzed;
}

function extract(file: Buffer, returned: Item[]) {
  analysis.reset(result(returned));
  return extractDocument("a.docx", file);
}

const accepts = async (file: Buffer, returned: Item[]) =>
  assert.ok((await extract(file, returned)).blocks.length > 0);
const rejects = (file: Buffer, returned: Item[], message: RegExp) =>
  assert.rejects(extract(file, returned), message);

// Refused from the file alone, so nothing is sent.
async function refuses(file: Buffer, message: RegExp) {
  await rejects(file, ["unused"], message);
  assert.equal(analysis.requests.length, 0);
}

const numbered = Array.from(
  { length: 100 },
  (_, i) => `Entry ${i} records a separate delivery to the north depot.`,
);
const without = (from: number, to: number) =>
  numbered.filter((_, i) => i < from || i >= to);

describe("DOCX character limit", () => {
  const text = (length: number) => "word ".repeat(length / 5 + 1).slice(0, length);

  it("defaults to 60,000 characters", () => {
    assert.equal(LIMIT, 60_000);
  });

  for (const length of [5_000, 7_000, 60_000]) {
    it(`accepts ${length} characters`, async () => {
      await accepts(makeDocx([text(length)]), [text(length)]);
    });
  }

  it("refuses 60,001 characters without sending them", async () => {
    await refuses(makeDocx([text(60_001)]), /60001 characters.*limit is 60000/);
  });

  it("follows the setting, apart from the page limit", async () => {
    documentProcessingConfig.maxDocxCharacters = 100;

    await refuses(makeDocx([text(101)]), /limit is 100/);
    assert.equal(documentProcessingConfig.maxAnalysisPages, 2);
  });
});

describe("DOCX completeness", () => {
  const file = makeDocx(numbered);

  it("accepts a complete result", async () => {
    await accepts(file, numbered);
  });

  it("rejects 4% of paragraphs missing", async () => {
    await rejects(file, without(40, 44), /4 of 100 text blocks missing/);
  });

  it("rejects missing trailing content", async () => {
    await rejects(file, without(99, 100), /1 of 100 text blocks missing/);
  });

  it("counts every repeated paragraph", async () => {
    const same = ["Standard warning.", "Standard warning.", "Standard warning."];

    await accepts(makeDocx(same), same);
    await rejects(makeDocx(same), same.slice(1), /1 of 3 text blocks missing/);
  });

  it("rejects reordered paragraphs", async () => {
    await rejects(file, [...numbered].reverse(), /out of order/);
  });

  it("rejects a missing short table cell, repeated or not", async () => {
    const rows = [["Code", "Qty"], ["A1", "7"], ["B2", "7"]];
    const table = makeDocxXml(tableXml(rows));

    await accepts(table, [{ rows }]);
    await rejects(
      table,
      [{ rows: [["Code", "Qty"], ["A1", "7"], ["B2", ""]] }],
      /1 of 6 text blocks missing.*table cell/,
    );
  });

  it("never takes one number or identifier for another", async () => {
    for (const [source, returned] of [
      ["Limit 1000", "Limit 11000"],
      ["Part AB 12", "Part AB12"],
      ["Part AB-12", "Part AB12"],
      ["Tolerance ±5", "Tolerance 5"],
      ["Area x ≤ 2", "Area x < 2"],
      ["Size 10²", "Size 102"],
    ] as const) {
      await rejects(makeDocx([source]), [returned], /missing or changed/);
    }
  });

  it("ignores differences of whitespace and soft hyphens only", async () => {
    await accepts(makeDocx(["Two\u00a0 spaced   co\u00adoperative words"]), [
      "Two spaced\ncooperative words",
    ]);
  });

  it("requires a non-breaking hyphen to survive", async () => {
    const part = makeDocxXml(
      `<w:p>${run("AB")}<w:r><w:noBreakHyphen/></w:r>${run("1234")}</w:p>`,
    );

    await accepts(part, ["AB\u20111234"]);
    await rejects(part, ["AB1234"], /missing or changed/);
  });

  it("checks plus and minus signs", async () => {
    await accepts(makeDocx(["Offset ±0.5 or −3"]), ["Offset ±0.5 or −3"]);
    await rejects(makeDocx(["Offset −3"]), ["Offset 3"], /missing or changed/);
  });

  it("checks nested tables", async () => {
    const nested = tableXml([["inner code", "9"]]) + "<w:p/>";
    const source = makeDocxXml(tableXml([["outer", nested]]));
    const outer = { rows: [["outer", ""]] };

    await accepts(source, [outer, { rows: [["inner code", "9"]] }]);
    await rejects(source, [outer], /2 of 3 text blocks missing.*nested table/);
  });

  it("checks text boxes, without requiring their position", async () => {
    const box = (tag: string) =>
      `<${tag}><w:txbxContent>${para("Boxed note")}</w:txbxContent></${tag}>`;
    const source = makeDocxXml(
      `<w:p><w:r><mc:AlternateContent><mc:Choice>${box("wps:txbx")}</mc:Choice>` +
        `<mc:Fallback>${box("v:textbox")}</mc:Fallback></mc:AlternateContent></w:r>` +
        `${run("Body text")}</w:p>`,
    );

    assert.equal(readDocxSource(source).length, 2);
    await accepts(source, ["Body text", "Boxed note"]);
    await rejects(source, ["Body text"], /missing.*text box/);
  });

  it("checks footnotes and endnotes", async () => {
    const note = (kind: string, text: string) =>
      `<w:${kind}s><w:${kind} w:type="separator" w:id="0"><w:p/></w:${kind}>` +
      `<w:${kind} w:id="1">${para(text)}</w:${kind}></w:${kind}s>`;
    const source = makeDocxXml(para("Body"), {
      footnotes: note("footnote", "Foot"),
      endnotes: note("endnote", "End"),
    });

    await accepts(source, ["Body", "Foot", "End"]);
    await rejects(source, ["Body", "Foot"], /missing.*endnote/);
  });

  it("leaves headers out of the check", async () => {
    const source = makeDocxXml(para("Body"), {
      header1: `<w:hdr>${para("Running header")}</w:hdr>`,
    });

    await accepts(source, ["Body"]);
  });

  it("checks a flat equation", async () => {
    const source = makeDocxXml(
      "<w:p><m:oMath><m:r><m:t>a+b=c</m:t></m:r></m:oMath></w:p>",
    );

    await accepts(source, ["a+b=c"]);
    await rejects(source, ["a+b"], /missing or changed/);
  });
});

describe("DOCX content that is refused", () => {
  const paragraph = (xml: string) => makeDocxXml(`<w:p>${xml}</w:p>`);
  const change = (tag: string, inner: string) =>
    paragraph(`<${tag} w:id="1">${inner}</${tag}>`);

  const cases: [string, Buffer, RegExp][] = [
    ["hidden text", paragraph(run("secret", "<w:vanish/>")), /hidden text/],
    [
      "text hidden by its style",
      makeDocxXml(
        `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("secret")}</w:p>`,
        {
          styles:
            '<w:styles><w:style w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style>' +
            '<w:style w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>',
        },
      ),
      /hidden text/,
    ],
    ["a tracked insertion", change("w:ins", run("new")), /tracked changes/],
    [
      "a tracked deletion",
      change("w:del", "<w:r><w:delText>old</w:delText></w:r>"),
      /tracked changes/,
    ],
    ["moved text", change("w:moveFrom", run("moved")), /tracked changes/],
    ["symbol-font characters", paragraph('<w:r><w:sym w:char="F0B1"/></w:r>'), /symbol-font/],
    [
      "a fraction",
      paragraph("<m:oMath><m:f><m:num/><m:den/></m:f></m:oMath>"),
      /structured equation/,
    ],
    [
      "a power",
      paragraph(run("10") + run("6", '<w:vertAlign w:val="superscript"/>')),
      /raised to a power/,
    ],
    ["a chart", paragraph("<w:r><c:chart/></w:r>"), /a chart/],
    ["a diagram", paragraph("<w:r><dgm:relIds/></w:r>"), /SmartArt/],
  ];

  for (const [name, file, message] of cases) {
    it(`refuses ${name}`, async () => {
      await refuses(file, message);
    });
  }

  it("accepts text that is not hidden, and a tracked paragraph mark", async () => {
    const source = paragraph(
      "<w:pPr><w:rPr><w:del w:id=\"1\"/></w:rPr></w:pPr>" +
        run("shown", '<w:vanish w:val="0"/>'),
    );

    await accepts(source, ["shown"]);
  });
});

describe("DOCX failures", () => {
  it("refuses an empty document without sending it", async () => {
    await refuses(makeDocxXml("<w:p/>"), /contains no text/);
  });

  it("refuses a file that is not a Word document", async () => {
    await refuses(Buffer.from("PK\u0003\u0004junk"), /not a readable/);
    await refuses(makeDocxXml("<w:p>"), /not a readable/);
  });

  it("refuses an empty result", async () => {
    await rejects(makeDocx(["Text"]), [], /1 of 1 text blocks missing/);
  });

  it("reports a failed analysis", async () => {
    analysis.reset(result([]), { status: 400, body: {} });

    await assert.rejects(
      extractDocument("a.docx", makeDocx(["Text"])),
      /Document analysis failed \(status 400\)/,
    );
  });
});
