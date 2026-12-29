import { readFile } from "node:fs/promises";
import { config } from "../config/env";

import DocumentIntelligence, {
  getLongRunningPoller,
  isUnexpected,
  type AnalyzeOperationOutput,
} from "@azure-rest/ai-document-intelligence";

async function main() {
  const {
    documentIntelligenceEndpoint: endpoint,
    documentIntelligenceKey: key,
    documentIntelligenceModelId: modelId,
  } = config;

  console.log("Connecting to Azure Document Intelligence...");

  const client = DocumentIntelligence(endpoint, { key });

  // Path to your PDF
  const filePath =
    "/home/nitin/backup/Learning/RAG pipeline/test-documents/rag-overview.pdf";

  // Microsoft's public sample PDF
  const sampleDocumentUrl =
    "https://raw.githubusercontent.com/Azure-Samples/cognitive-services-REST-api-samples/master/curl/form-recognizer/sample-layout.pdf";

  // Read the local PDF as Base64
  const base64Source = await readFile(filePath, {
    encoding: "base64",
  });

  console.log("Submitting document for analysis...");

  console.log("Submitting document for analysis...");

  //   const initialResponse = await client
  //     .path("/documentModels/{modelId}:analyze", modelId)
  //     .post({
  //       contentType: "application/json",
  //       body: {
  //         urlSource: sampleDocumentUrl,
  //       },
  //     });

  const initialResponse = await client
    .path("/documentModels/{modelId}:analyze", modelId)
    .post({
      contentType: "application/json",
      body: {
        base64Source,
      },
    });
  if (isUnexpected(initialResponse)) {
    throw new Error(JSON.stringify(initialResponse.body));
  }

  console.log("Document submitted successfully.");
  console.log("Waiting for analysis to complete...");

  const poller = getLongRunningPoller(client, initialResponse);
  const response = await poller.pollUntilDone();

  if (isUnexpected(response)) {
    throw new Error(JSON.stringify(response.body));
  }

  const result = (response.body as AnalyzeOperationOutput).analyzeResult;

  console.log("\n--- DOCUMENT ANALYSIS RESULT ---");

  console.log("Model:", modelId);
  console.log("Pages:", result?.pages?.length ?? 0);
  console.log("Tables:", result?.tables?.length ?? 0);
  console.log("Paragraphs:", result?.paragraphs?.length ?? 0);

  console.log("\n--- EXTRACTED CONTENT ---");
  console.log(result?.content ?? "No content extracted.");

  console.log("\n--- PAGE DETAILS ---");

  for (const page of result?.pages ?? []) {
    console.log({
      pageNumber: page.pageNumber,
      width: page.width,
      height: page.height,
      unit: page.unit,
      lines: page.lines?.length ?? 0,
    });
  }

  console.log("\n--- PARAGRAPH DETAILS ---");

  for (const paragraph of result?.paragraphs ?? []) {
    console.dir(
      {
        content: paragraph.content,
        role: paragraph.role,
        boundingRegions: paragraph.boundingRegions,
      },
      { depth: null },
    );
  }

  console.log("\n--- TABLE DETAILS ---");

  for (const table of result?.tables ?? []) {
    console.dir(
      {
        rowCount: table.rowCount,
        columnCount: table.columnCount,
        cells: table.cells?.map((cell) => ({
          rowIndex: cell.rowIndex,
          columnIndex: cell.columnIndex,
          content: cell.content,
          kind: cell.kind,
          rowSpan: cell.rowSpan,
          columnSpan: cell.columnSpan,
        })),
      },
      { depth: null },
    );
  }

  console.log("\nDocument analysis completed successfully.");
}

main().catch((error) => {
  console.error("Document Intelligence test failed:", error);
  process.exitCode = 1;
});
