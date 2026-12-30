import { SearchIndexClient } from "@azure/search-documents";

import { AzureKeyCredential } from "@azure/core-auth";
import { config } from "../config/env";
import { logger } from "../utils/logger";
import { searchIndexDefinition } from "./searchIndexDefinition";

const indexClient = new SearchIndexClient(
  config.azureSearchEndpoint,
  new AzureKeyCredential(config.azureSearchAdminKey),
);

export async function createSearchIndex() {
  const index = searchIndexDefinition(config.azureSearchIndex);

  const result = await indexClient.createOrUpdateIndex(index);

  logger.info({ indexName: result.name }, "Search index created or updated");

  return result;
}
