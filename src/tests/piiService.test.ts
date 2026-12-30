import "./helpers/testEnv";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import {
  createHttpHeaders,
  RestError,
  type HttpClient,
  type PipelineRequest,
} from "@azure/core-rest-pipeline";

process.env.LOG_LEVEL = "trace";

const { loadPiiConfig } = await import("../config/pii");
const { createPiiService, PiiServiceError } = await import("../services/piiService");
const { logger } = await import("../utils/logger");
const { symbols } = await import("pino");

const credentials = {
  LANGUAGE_ENDPOINT: "https://test.invalid",
  LANGUAGE_KEY: "SECRET-key",
};
const settings = (mode: "detect" | "redact") =>
  loadPiiConfig({ ...credentials, PII_MODE: mode });

const input = "SECRET-name";

let requests: PipelineRequest[];
let output: string;

beforeEach(() => {
  requests = [];
  output = "";
  mock.method((logger as any)[symbols.streamSym], "write", (line: string) => {
    output += line;
  });
});

afterEach(() => mock.restoreAll());

// Stands in for the network, so the SDK builds and parses real messages.
function service(mode: "detect" | "redact", body: unknown, status = 200) {
  const httpClient: HttpClient = {
    sendRequest: async (request) => {
      requests.push(request);
      return {
        request,
        status,
        headers: createHttpHeaders({ "content-type": "application/json" }),
        bodyAsText: JSON.stringify(body),
      };
    },
  };

  return createPiiService(settings(mode), {
    httpClient,
    retryOptions: { maxRetries: 0 },
  });
}

const found = {
  kind: "PiiEntityRecognitionResults",
  results: {
    documents: [
      {
        id: "1",
        redactedText: "***********",
        entities: [
          {
            text: input,
            category: "Email",
            offset: 0,
            length: 11,
            confidenceScore: 0.9,
          },
        ],
        warnings: [],
      },
    ],
    errors: [],
    modelVersion: "test",
  },
};
const entity = {
  category: "email",
  offset: 0,
  length: 11,
  confidenceScore: 0.9,
};

function withEntities(entities: object[]) {
  const [document] = found.results.documents;
  return {
    ...found,
    results: { ...found.results, documents: [{ ...document, entities }] },
  };
}

async function assertSanitized(promise: Promise<unknown>, kind: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof PiiServiceError);
    assert.equal(error.kind, kind);
    assert.equal(error.message, "PII detection failed.");
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(`${error.message}${JSON.stringify(error)}`, /SECRET/);
    return true;
  });
  assert.match(output, /Detection failed/);
  assert.doesNotMatch(output, /SECRET/);
}

describe("PII configuration", () => {
  it("is off by default and then needs no Azure settings", () => {
    assert.deepEqual(loadPiiConfig({}), { mode: "off" });
    assert.deepEqual(loadPiiConfig({ PII_MODE: "" }), { mode: "off" });
    assert.deepEqual(loadPiiConfig({ PII_MODE: "off" }), { mode: "off" });
  });

  it("rejects an unknown mode without repeating it", () => {
    assert.throws(() => loadPiiConfig({ PII_MODE: "SECRET" }), {
      message: "Invalid PII_MODE: expected off, detect or redact.",
    });
  });

  it("requires an https endpoint and a key when on", () => {
    for (const mode of ["detect", "redact"]) {
      assert.throws(
        () => loadPiiConfig({ PII_MODE: mode }),
        /LANGUAGE_ENDPOINT, LANGUAGE_KEY/,
      );
      assert.throws(
        () =>
          loadPiiConfig({
            ...credentials,
            PII_MODE: mode,
            LANGUAGE_ENDPOINT: "http://SECRET.invalid",
          }),
        (error: Error) =>
          /LANGUAGE_ENDPOINT/.test(error.message) &&
          !/SECRET/.test(error.message),
      );
    }
  });

  it("is checked when the server configuration loads", () => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/config/env.ts"],
      { env: { ...process.env, PII_MODE: "on" }, encoding: "utf8" },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid PII_MODE/);
  });
});

describe("PII service", () => {
  it("returns the input and calls nothing when off", async () => {
    const off = createPiiService({ mode: "off" });

    assert.deepEqual(await off.processText(input), { entities: [] });
  });

  it("sends the expected request", async () => {
    await service("detect", found).processText(input);

    const [request] = requests;
    assert.equal(requests.length, 1);
    assert.match(request!.url, /\/language\/:analyze-text\?api-version=2023-04-01$/);

    assert.equal(new URL(request!.url).host, "test.invalid");
    assert.equal(
      request!.headers.get("ocp-apim-subscription-key"),
      credentials.LANGUAGE_KEY,
    );

    const body = JSON.parse(request!.body as string);
    assert.equal(body.kind, "PiiEntityRecognition");
    const { piiCategories, ...parameters } = body.parameters;
    assert.deepEqual(parameters, {
      loggingOptOut: true,
      stringIndexType: "Utf16CodeUnit",
    });
    for (const name of ["Email", "PhoneNumber", "CreditCardNumber"]) {
      assert.ok(piiCategories.includes(name), name);
    }
    for (const name of ["Person", "Organization", "DateTime", "URL"]) {
      assert.ok(!piiCategories.includes(name), name);
    }
  });

  it("returns neither input nor redacted text in detect mode", async () => {
    const result = await service("detect", found).processText(input);

    assert.deepEqual(result, { entities: [entity] });
    assert.doesNotMatch(output, /SECRET/);
  });

  it("returns redacted text in redact mode", async () => {
    const result = await service("redact", found).processText(input);

    assert.deepEqual(result, {
      entities: [entity],
      redactedText: "***********",
    });
  });

  it("maps every category with its position", async () => {
    const names = [
      ["Email", "email"],
      ["PhoneNumber", "phone"],
      ["EUDebitCardNumber", "card"],
      ["InternationalBankingAccountNumber", "bank"],
      ["INPermanentAccount", "government"],
    ];
    const body = withEntities(
      names.map(([name], index) => ({
        text: input,
        category: name,
        offset: index * 10,
        length: index + 1,
        confidenceScore: 0.5,
      })),
    );

    const result = await service("detect", body).processText(input);

    assert.deepEqual(
      result.entities,
      names.map(([, category], index) => ({
        category,
        offset: index * 10,
        length: index + 1,
        confidenceScore: 0.5,
      })),
    );
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  });

  it("rejects a category it did not ask for", async () => {
    const body = withEntities([
      {
        text: input,
        category: "Person",
        offset: 0,
        length: 11,
        confidenceScore: 0.9,
      },
    ]);

    await assertSanitized(
      service("redact", body).processText(input),
      "unexpected",
    );
  });

  it("refuses text over the service limit in detect mode", async () => {
    await assert.rejects(
      service("detect", found).processText("a".repeat(5121)),
      { kind: "invalid_request", statusCode: 413 },
    );
    assert.equal(requests.length, 0);
  });

  for (const [status, kind, statusCode] of [
    [400, "invalid_request", 502],
    [401, "configuration", 503],
    [403, "configuration", 503],
    [404, "configuration", 503],
    [408, "timeout", 504],
    [429, "rate_limit", 503],
    [500, "unavailable", 503],
    [503, "unavailable", 503],
  ] as const) {
    it(`classifies and sanitizes HTTP ${status}`, async () => {
      const failing = service(
        "redact",
        { error: { code: "Failure", message: "SECRET-detail" } },
        status,
      );

      await assert.rejects(failing.processText(input), { statusCode });
      await assertSanitized(failing.processText(input), kind);
    });
  }

  function failingToSend(send: HttpClient["sendRequest"]) {
    return createPiiService(settings("redact"), {
      httpClient: { sendRequest: send },
      retryOptions: { maxRetries: 0 },
    });
  }

  it("classifies a network failure", async () => {
    const failing = failingToSend(async () => {
      throw new RestError("SECRET-detail", { code: "REQUEST_SEND_ERROR" });
    });

    await assertSanitized(failing.processText(input), "unavailable");
  });

  it("classifies its own timeout", async () => {
    mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
    const failing = failingToSend(async () => {
      throw new DOMException("SECRET-detail", "AbortError");
    });

    await assertSanitized(failing.processText(input), "timeout");
  });

  it("classifies anything else as unexpected", async () => {
    const failing = failingToSend(async () => {
      throw new Error("SECRET-detail");
    });

    await assertSanitized(failing.processText(input), "unexpected");
  });

  it("sanitizes a document error", async () => {
    const failing = service("redact", {
      kind: "PiiEntityRecognitionResults",
      results: {
        documents: [],
        errors: [
          {
            id: "1",
            error: { code: "InvalidArgument", message: "SECRET-detail" },
          },
        ],
        modelVersion: "test",
      },
    });

    await assertSanitized(failing.processText(input), "document");
  });
});
