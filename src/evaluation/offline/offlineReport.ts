import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { OfflineReport } from "./offlineRunner";

const list = (items: string[]) => (items.length > 0 ? items.join(", ") : "–");

export function toMarkdown(report: OfflineReport): string {
  const { summary } = report;

  const rows = report.cases.map((result) =>
    [
      "",
      result.caseId + (result.isControl ? " (control)" : ""),
      result.category,
      result.passed ? "PASS" : "FAIL",
      result.classification,
      list(result.citations.citedIds),
      list(result.citations.invalidIds),
      list(result.citations.unusedSourceIds),
      list(result.failures),
      "",
    ]
      .join(" | ")
      .trim(),
  );

  return [
    "# Offline RAG evaluation report (mocked)",
    "",
    `> ${report.disclaimer}`,
    ">",
    `> ${report.dataset.notice}`,
    "",
    `- Run ID: ${report.runId}`,
    `- Started: ${report.startedAt}`,
    `- Dataset: ${report.dataset.name}`,
    `- Cases: ${summary.total}, passed: ${summary.passed}, failed: ${summary.failed}`,
    `- Control cases: ${summary.controls} (deliberately wrong fixtures; they pass when the expected failures are detected)`,
    "",
    "| Case | Category | Result | Classification | Cited | Invalid | Unused | Detected failures |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

// Each run has its own directory, so no earlier report is overwritten.
export function writeReport(report: OfflineReport, outputDirectory: string) {
  const directory = join(outputDirectory, report.runId);
  mkdirSync(directory, { recursive: true });

  const json = join(directory, "report.json");
  const markdown = join(directory, "report.md");

  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdown, toMarkdown(report));

  return { json, markdown };
}
