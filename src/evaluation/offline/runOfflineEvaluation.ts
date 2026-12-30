// Usage: npm run eval:offline [-- <output directory>]
import { loadDataset } from "./dataset";
import { writeReport } from "./offlineReport";
import { runOfflineEvaluation } from "./offlineRunner";

const outputDirectory = process.argv[2] ?? "evaluation-results/offline";
const report = runOfflineEvaluation(loadDataset());
const paths = writeReport(report, outputDirectory);

console.log(report.disclaimer);
console.log(`Run ID: ${report.runId}`);
console.log(
  `Passed ${report.summary.passed} of ${report.summary.total} cases (${report.summary.controls} controls).`,
);
console.log(`JSON report: ${paths.json}`);
console.log(`Markdown report: ${paths.markdown}`);

if (report.summary.failed > 0) process.exitCode = 1;
