// Reads the text of a DOCX file itself, to check the analysis against, and
// refuses content that could not be checked or must not be indexed.
import { unzipSync } from "fflate";

import { AppError } from "../utils/AppError";

const MAX_PART_BYTES = 50 * 1024 * 1024;
const PARTS = [
  "word/document.xml",
  "word/styles.xml",
  "word/footnotes.xml",
  "word/endnotes.xml",
];

export interface SourceUnit {
  text: string;
  // Where it is, for error messages. Never holds document text.
  location: string;
  // False where the file does not fix the reading order.
  ordered: boolean;
}

const refused = (reason: string) =>
  new AppError(`The Word document ${reason}`, 422);

const unreadable = () =>
  new AppError("The file is not a readable Word document.", 422);

interface Node {
  name: string;
  attributes: string;
  children: (Node | string)[];
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const decodeXml = (text: string) =>
  text.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (match, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? match;

    const code =
      name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));

    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

function parseXml(xml: string): Node {
  const root: Node = { name: "", attributes: "", children: [] };
  const open = [root];
  const token = /<!--[\s\S]*?-->|<(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/g;

  for (const [part] of xml.matchAll(token)) {
    const parent = open.at(-1)!;

    if (part[0] !== "<") {
      parent.children.push(decodeXml(part));
    } else if (part[1] === "/") {
      if (open.length === 1) throw unreadable();
      open.pop();
    } else if (part[1] !== "?" && part[1] !== "!") {
      const [, name = "", attributes = ""] =
        /^<([^\s/>]+)([\s\S]*?)\/?>$/.exec(part) ?? [];
      const node: Node = { name, attributes, children: [] };

      parent.children.push(node);
      if (!part.endsWith("/>")) open.push(node);
    }
  }

  if (open.length !== 1) throw unreadable();

  return root;
}

const elements = (node: Node) =>
  node.children.filter((child): child is Node => typeof child !== "string");

const child = (node: Node | undefined, name: string) =>
  node && elements(node).find((element) => element.name === name);

const attribute = (node: Node | undefined, name: string) => {
  const match = node && new RegExp(`\\b${name}="([^"]*)"`).exec(node.attributes);

  return match ? match[1] : undefined;
};

// Whether run properties switch hiding on or off. Undefined if they do neither.
function vanish(properties: Node | undefined): boolean | undefined {
  const element = child(properties, "w:vanish");

  if (!element) return undefined;

  return !["0", "false", "off"].includes(attribute(element, "w:val") ?? "");
}

// The styles that hide text, directly or through the style they are based on.
function hiddenStyles(styles: Node | undefined) {
  const byId = new Map<string, Node>();
  const root = styles && child(styles, "w:styles");

  for (const style of root ? elements(root) : []) {
    const id = attribute(style, "w:styleId");

    if (id) byId.set(id, style);
  }

  const isHidden = (id: string, seen = new Set<string>()): boolean => {
    const style = byId.get(id);

    if (!style || seen.has(id)) return false;
    seen.add(id);

    const parent = attribute(child(style, "w:basedOn"), "w:val");

    return (
      vanish(child(style, "w:rPr")) ??
      (parent !== undefined && isHidden(parent, seen))
    );
  };

  const defaults = child(child(root, "w:docDefaults"), "w:rPrDefault");

  return { isHidden, byDefault: vanish(child(defaults, "w:rPr")) ?? false };
}

const REVISIONS = new Set(["w:ins", "w:del", "w:moveFrom", "w:moveTo"]);
// Text held where it cannot be read and compared reliably.
const UNSUPPORTED: Record<string, string> = {
  "w:sym": "symbol-font characters",
  "c:chart": "a chart",
  "dgm:relIds": "a SmartArt diagram",
  "w:altChunk": "embedded content from another file",
  "v:textpath": "WordArt",
  "a:t": "text inside a drawing shape",
};
// Equation layout that is lost when its text is read in a line.
const EQUATION_STRUCTURE = new Set(
  ["f", "sSup", "sSub", "sSubSup", "sPre", "rad", "nary", "m", "eqArr", "limLow",
   "limUpp", "func", "d", "bar", "acc", "groupChr", "box", "borderBox", "phant"]
    .map((name) => `m:${name}`),
);

const hasText = (node: Node): boolean =>
  elements(node).some(
    (element) =>
      element.name === "w:t" ||
      element.name === "w:delText" ||
      element.name === "m:t" ||
      hasText(element),
  );

interface Context {
  hidden: ReturnType<typeof hiddenStyles>;
  units: SourceUnit[];
  // Text of the paragraph being read.
  text: string;
  paragraphHidden: boolean | undefined;
}

interface Place {
  location: string;
  ordered: boolean;
  tableDepth: number;
}

function readRun(run: Node, context: Context, place: Place) {
  const properties = child(run, "w:rPr");
  const style = attribute(child(properties, "w:rStyle"), "w:val");
  const hidden =
    vanish(properties) ??
    (style !== undefined && context.hidden.isHidden(style)
      ? true
      : (context.paragraphHidden ?? context.hidden.byDefault));
  const superscript =
    attribute(child(properties, "w:vertAlign"), "w:val") === "superscript";

  if (hidden && hasText(run)) {
    throw refused("contains hidden text. Remove it and upload again.");
  }

  for (const element of elements(run)) {
    if (element.name === "w:t") {
      const text = element.children.join("");

      // Read in a line, 10 to the power 6 becomes 106.
      if (superscript && /^\s*[-+−]?\d/.test(text) && /\d$/.test(context.text)) {
        throw refused(
          "has a number raised to a power, which would be read as one number.",
        );
      }
      context.text += text;
    } else if (element.name === "w:noBreakHyphen") {
      context.text += "\u2011";
    } else if (["w:tab", "w:ptab", "w:br", "w:cr"].includes(element.name)) {
      context.text += " ";
    } else if (element.name !== "w:rPr") {
      walk(element, context, place);
    }
  }
}

function readParagraph(paragraph: Node, context: Context, place: Place) {
  const { text, paragraphHidden } = context;
  const style = attribute(
    child(child(paragraph, "w:pPr"), "w:pStyle"),
    "w:val",
  );

  // A text box holds paragraphs inside a paragraph.
  context.text = "";
  context.paragraphHidden =
    style !== undefined && context.hidden.isHidden(style) ? true : undefined;

  const position = context.units.length;
  for (const element of elements(paragraph)) walk(element, context, place);

  if (context.text.trim()) {
    // Before any text boxes it holds.
    context.units.splice(position, 0, {
      text: context.text,
      location: `${place.location} (text block ${position + 1})`,
      ordered: place.ordered,
    });
  }

  context.text = text;
  context.paragraphHidden = paragraphHidden;
}

function walk(node: Node, context: Context, place: Place) {
  const { name } = node;
  const unsupported = UNSUPPORTED[name];

  if (unsupported) {
    throw refused(`contains ${unsupported}, which cannot be checked.`);
  }

  if (REVISIONS.has(name) && hasText(node)) {
    throw refused(
      "has unresolved tracked changes. Accept or reject them and upload again.",
    );
  }

  if (EQUATION_STRUCTURE.has(name)) {
    throw refused("contains a structured equation, which cannot be checked.");
  }

  if (name === "w:p") return readParagraph(node, context, place);
  if (name === "w:r") return readRun(node, context, place);

  if (name === "m:t") {
    context.text += node.children.join("");
    return;
  }

  let next = place;

  if (name === "w:tbl") {
    const tableDepth = place.tableDepth + 1;

    next = {
      tableDepth,
      // The order of a table inside a table is not fixed in the result.
      ordered: place.ordered && tableDepth === 1,
      location: tableDepth === 1 ? "table cell" : "nested table cell",
    };
  } else if (name === "w:txbxContent") {
    next = { ...place, ordered: false, location: "text box" };
  }

  // The fallback repeats the content of the choice.
  for (const element of elements(node)) {
    if (element.name !== "mc:Fallback") walk(element, context, next);
  }
}

/**
 * The paragraphs of the body, tables, text boxes, footnotes and endnotes.
 * Headers and footers are left out on purpose, as they are not indexed.
 */
export function readDocxSource(content: Buffer): SourceUnit[] {
  let files: Record<string, Uint8Array>;

  try {
    files = unzipSync(content, {
      filter: (file) => {
        if (!PARTS.includes(file.name)) return false;
        // Skipping a part would skip its text.
        if (file.originalSize > MAX_PART_BYTES) throw unreadable();
        return true;
      },
    });
  } catch {
    throw unreadable();
  }

  const part = (name: string) => {
    const file = files[`word/${name}.xml`];

    return file && parseXml(new TextDecoder().decode(file));
  };
  const body = child(child(part("document"), "w:document"), "w:body");

  // Also refuses other namespace prefixes, which would read as empty.
  if (!body) throw unreadable();

  const context: Context = {
    hidden: hiddenStyles(part("styles")),
    units: [],
    text: "",
    paragraphHidden: undefined,
  };

  walk(body, context, { location: "body", ordered: true, tableDepth: 0 });

  for (const kind of ["footnote", "endnote"]) {
    const notes = child(part(`${kind}s`), `w:${kind}s`);

    for (const note of notes ? elements(notes) : []) {
      // Separator entries are drawing instructions, not notes.
      const type = attribute(note, "w:type");

      if (!type || type === "normal") {
        walk(note, context, { location: kind, ordered: false, tableDepth: 0 });
      }
    }
  }

  return context.units;
}
