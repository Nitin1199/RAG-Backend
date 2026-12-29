import DocumentIntelligence from "@azure-rest/ai-document-intelligence";

import { config } from "./env";

export const documentIntelligenceClient = DocumentIntelligence(
  config.documentIntelligenceEndpoint,
  { key: config.documentIntelligenceKey },
);
