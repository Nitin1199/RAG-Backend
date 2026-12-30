// No testEnv here on purpose: offline evaluation must work without any
// configuration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { validateCitations } from "../evaluation/citationValidator";
import {
  classifyAnswer,
  CONTEXT_BUDGET_ANSWER,
  DOCUMENT_REFUSAL_ANSWER,
} from "../evaluation/refusalClassifier";
import { loadDataset, parseDataset } from "../evaluation/offline/dataset";
import { toMarkdown, writeReport } from "../evaluation/offline/offlineReport";
import { runOfflineEvaluation } from "../evaluation/offline/offlineRunner";
import { NO_KNOWLEDGE_ANSWER, RAG_SYSTEM_PROMPT } from "../prompts/ragPrompt";

const source = fileURLToPath(new URL("..", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "offline-eval-"));

after(() => rmSync(temporary, { recursive: true, force: true }));

describe("refusal classification", () => {
  it("uses the sentence the document prompt asks for", () => {
    assert.ok(
      RAG_SYSTEM_PROMPT.replace(/\s+/g, " ").includes(DOCUMENT_REFUSAL_ANSWER),
    );
  });

  for (const sentence of [DOCUMENT_REFUSAL_ANSWER, NO_KNOWLEDGE_ANSWER]) {
    it(`recognizes "${sentence}"`, () => {
      for (const answer of [
        sentence,
        `"${sentence}"\n`,
        sentence.replace("'", "\u2019"),
        sentence.replace(" knowledge", "\nknowledge"),
        `**${sentence}**`,
        `${sentence} [Source: a]`,
      ]) {
        assert.equal(classifyAnswer(answer), "refusal", answer);
      }
    });

    it(`does not count a partial answer as a refusal: "${sentence}"`, () => {
      assert.equal(
        classifyAnswer(`Leave is 18 days. ${sentence}`),
        "partial_refusal",
      );
    });
  }

  it("tells other answers apart", () => {
    assert.equal(classifyAnswer("Leave is 18 days."), "answer");
    assert.equal(classifyAnswer(CONTEXT_BUDGET_ANSWER), "context_budget");
    assert.equal(classifyAnswer("  "), "empty");
  });
});

describe("citation validation", () => {
  const validate = (answer: string, expected?: string[]) =>
    validateCitations({
      answer,
      retrievedSourceIds: ["a", "b", "b", "c"],
      ...(expected && { expectedSourceIds: expected }),
      citationsRequired: true,
    });

  it("separates cited from unused sources", () => {
    const result = validate("One [Source: a].");

    assert.deepEqual(result.validIds, ["a"]);
    assert.deepEqual(result.invalidIds, []);
    assert.deepEqual(result.unusedSourceIds, ["b", "c"]);
    assert.equal(result.missingCitations, false);
  });

  it("reads several citations, combined or repeated", () => {
    const result = validate(
      "X [Source: a][Source: b] Y [Source: c, a] Z [Source: b; Source: c]",
    );

    assert.deepEqual(result.citedIds, ["a", "b", "c"]);
    assert.deepEqual(result.unusedSourceIds, []);
  });

  it("reports fabricated IDs", () => {
    const result = validate("X [Source: a] [Source: made-up] [Source: A]");

    assert.deepEqual(result.invalidIds, ["made-up", "A"]);
  });

  it("compares expected with actual citations", () => {
    const result = validate("X [Source: a] [Source: c]", ["a", "b"]);

    assert.deepEqual(result.missingExpectedIds, ["b"]);
    assert.deepEqual(result.unexpectedIds, ["c"]);
  });

  it("reports missing and malformed citations", () => {
    assert.equal(validate("No citation.").missingCitations, true);
    assert.equal(validate("X [Source: ]").malformedCount, 1);
    assert.equal(validate("X [Source: a").malformedCount, 1);
  });
});

describe("offline runner", () => {
  const dataset = loadDataset();
  const report = runOfflineEvaluation(dataset);
  const byId = (id: string) => report.cases.find((c) => c.caseId === id)!;

  it("passes every synthetic case, with a new run ID each time", () => {
    assert.deepEqual(
      report.cases.filter((c) => !c.passed),
      [],
    );
    assert.notEqual(runOfflineEvaluation(dataset).runId, report.runId);
  });

  it("does not fail an unanswerable question that is refused", () => {
    for (const id of ["syn-003", "syn-004"]) {
      assert.equal(byId(id).classification, "refusal");
      assert.deepEqual(byId(id).failures, []);
    }
  });

  it("detects what the control fixtures get wrong", () => {
    assert.deepEqual(byId("syn-101").citations.invalidIds, [
      "syn-leave-handbook",
    ]);
    assert.ok(byId("syn-103").failures.includes("outcome_mismatch"));
  });

  it("fails a case whose expectation is not met", () => {
    const broken = structuredClone(dataset);
    broken.cases[0]!.expected.facts = ["99 days"];
    broken.cases[0]!.expected.retrievedSourceIds = [];

    const result = runOfflineEvaluation(broken).cases[0]!;

    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ["access_mismatch", "missing_fact"]);
  });

  it("rejects a dataset with a misspelt key or unknown document", () => {
    const misspelt = structuredClone(dataset) as any;
    misspelt.cases[0].expectedFailure = [];
    const unknown = structuredClone(dataset);
    unknown.cases[0]!.expected.sourceIds = ["nope"];

    assert.throws(() => parseDataset(misspelt));
    assert.throws(() => parseDataset(unknown));
  });

  it("writes JSON and Markdown reports marked as mocked", () => {
    const paths = writeReport(report, temporary);

    assert.deepEqual(JSON.parse(readFileSync(paths.json, "utf8")), report);
    assert.equal(readFileSync(paths.markdown, "utf8"), toMarkdown(report));
    assert.match(toMarkdown(report), /MOCKED RESULTS/);
    assert.match(toMarkdown(report), /not the SGS India golden questions/);
    assert.ok(paths.json.includes(report.runId));
  });
});

describe("offline isolation", () => {
  const entry = join(source, "evaluation/offline/runOfflineEvaluation.ts");

  // Every file the entry point can load, and every package it names.
  it("imports no configuration, service or SDK", () => {
    const files = new Set<string>();
    const packages = new Set<string>();

    const visit = (file: string) => {
      if (files.has(file)) return;
      files.add(file);

      const code = readFileSync(file, "utf8");

      for (const [, typeOnly, name] of code.matchAll(
        /^(?:import|export)\s+(type\s+)?(?:[^"';]*?from\s+)?["']([^"']+)["']/gm,
      )) {
        if (typeOnly) continue;
        if (name!.startsWith(".")) {
          visit(`${resolve(dirname(file), name!)}.ts`);
        } else {
          packages.add(name!);
        }
      }

      assert.doesNotMatch(code, /\bimport\(|\brequire\(|process\.env/);
    };

    visit(entry);

    assert.deepEqual([...files].map((f) => relative(source, f)).sort(), [
      "evaluation/citationValidator.ts",
      "evaluation/offline/dataset.ts",
      "evaluation/offline/odataFilter.ts",
      "evaluation/offline/offlineReport.ts",
      "evaluation/offline/offlineRunner.ts",
      "evaluation/offline/runOfflineEvaluation.ts",
      "evaluation/refusalClassifier.ts",
      "prompts/ragPrompt.ts",
      "utils/authorizationFilter.ts",
      "utils/odata.ts",
    ]);
    assert.deepEqual([...packages].sort(), [
      "node:crypto",
      "node:fs",
      "node:path",
      "zod",
    ]);
  });

  it("runs with PII_MODE=redact while all network access throws", () => {
    const guard = join(temporary, "no-network.mjs");
    writeFileSync(
      guard,
      `import net from "node:net";
       import dns from "node:dns";
       const refuse = () => { process.exitCode = 99; throw new Error("network access"); };
       net.Socket.prototype.connect = refuse;
       dns.lookup = refuse;
       globalThis.fetch = refuse;`,
    );

    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", "--import", guard, entry, temporary],
      {
        cwd: resolve(source, ".."),
        env: { PATH: process.env.PATH, PII_MODE: "redact" },
        encoding: "utf8",
      },
    );

    assert.match(output, /MOCKED RESULTS/);
  });
});
