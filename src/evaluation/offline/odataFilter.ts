// Evaluates the small OData subset that the authorization filter uses, so that
// an offline fake can tell which documents a filter admits. Anything outside
// that subset throws, so a new filter construct cannot be silently ignored.
// It models "and" binding tighter than "or", as OData does.

export interface FilterableDocument {
  documentId: string;
  businessUnit: string;
  accessLevel: string;
  accessGroups: string[];
}

type Predicate = (document: FilterableDocument, group?: string) => boolean;

const TOKEN = /\s*(?:(accessGroups\/any)|('(?:[^']|'')*')|([():])|([A-Za-z]+))/y;

function tokenize(filter: string): string[] {
  const tokens: string[] = [];
  const text = filter.trimEnd();
  TOKEN.lastIndex = 0;

  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text);

    if (!match) throw new Error("Unsupported filter syntax.");

    tokens.push(match[0].trim());
  }

  return tokens;
}

export function compileFilter(filter: string): Predicate {
  const tokens = tokenize(filter);
  let position = 0;

  const next = () => {
    const token = tokens[position++];
    if (token === undefined) throw new Error("Unexpected end of filter.");
    return token;
  };

  const expect = (expected: string) => {
    if (next() !== expected) {
      throw new Error(`Unsupported filter: expected "${expected}".`);
    }
  };

  const or = (): Predicate => {
    let left = and();

    while (tokens[position] === "or") {
      position++;
      const first = left;
      const second = and();
      left = (document, group) =>
        first(document, group) || second(document, group);
    }

    return left;
  };

  const and = (): Predicate => {
    let left = term();

    while (tokens[position] === "and") {
      position++;
      const first = left;
      const second = term();
      left = (document, group) =>
        first(document, group) && second(document, group);
    }

    return left;
  };

  const term = (): Predicate => {
    const token = next();

    if (token === "(") {
      const inner = or();
      expect(")");
      return inner;
    }

    if (token === "accessGroups/any") {
      expect("(");
      expect("g");
      expect(":");
      const inner = or();
      expect(")");
      return (document) =>
        document.accessGroups.some((group) => inner(document, group));
    }

    expect("eq");
    const literal = next();

    if (!literal.startsWith("'")) throw new Error("Expected a string literal.");

    const value = literal.slice(1, -1).replace(/''/g, "'");

    if (token === "g") return (_document, group) => group === value;

    if (
      token === "businessUnit" ||
      token === "accessLevel" ||
      token === "documentId"
    ) {
      return (document) => document[token] === value;
    }

    throw new Error(`Unsupported filter field: ${token}`);
  };

  const predicate = or();

  if (position !== tokens.length) {
    throw new Error("Unsupported filter: unexpected trailing text.");
  }

  return predicate;
}
