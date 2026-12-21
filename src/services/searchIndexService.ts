import { SearchIndexClient, type SearchIndex } from "@azure/search-documents";

import { AzureKeyCredential } from "@azure/core-auth";
import { config } from "../config/env";
import { logger } from "../utils/logger";

const indexClient = new SearchIndexClient(
  config.azureSearchEndpoint,
  new AzureKeyCredential(config.azureSearchAdminKey),
);

export async function createSearchIndex() {
  const index: SearchIndex = {
    name: config.azureSearchIndex,

    fields: [
      {
        name: "id",
        type: "Edm.String",
        key: true,
        searchable: false,
        filterable: true,
      },
      {
        name: "documentId",
        type: "Edm.String",
        searchable: false,
        filterable: true,
      },
      {
        name: "title",
        type: "Edm.String",
        searchable: true,
      },
      {
        name: "content",
        type: "Edm.String",
        searchable: true,
      },
      {
        name: "contentVector",
        type: "Collection(Edm.Single)",
        searchable: true,
        vectorSearchDimensions: 1536,
        vectorSearchProfileName: "vector-profile",
      },
      {
        name: "businessUnit",
        type: "Edm.String",
        filterable: true,
        searchable: false,
        facetable: true,
      },
      {
        name: "accessLevel",
        type: "Edm.String",
        filterable: true,
        searchable: false,
        facetable: true,
      },
      {
        name: "accessGroups",
        type: "Collection(Edm.String)",
        searchable: false,
        filterable: true,
        facetable: true,
      },
    ],

    vectorSearch: {
      algorithms: [
        {
          name: "hnsw-config",
          kind: "hnsw",
          parameters: {
            m: 4,
            efConstruction: 400,
            efSearch: 500,
            metric: "cosine",
          },
        },
      ],
      profiles: [
        {
          name: "vector-profile",
          algorithmConfigurationName: "hnsw-config",
        },
      ],
    },
  };

  const result = await indexClient.createOrUpdateIndex(index);

  logger.info({ indexName: result.name }, "Search index created or updated");

  return result;
}
