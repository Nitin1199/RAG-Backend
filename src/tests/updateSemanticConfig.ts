
import {
  SearchIndexClient,
} from "@azure/search-documents";

import { AzureKeyCredential } from "@azure/core-auth";
import { config } from "../config/env";

const indexClient = new SearchIndexClient(
  config.azureSearchEndpoint,
  new AzureKeyCredential(config.azureSearchAdminKey)
);

async function updateSemanticConfig() {
  try {
    console.log("Fetching existing search index...");

    const index = await indexClient.getIndex(
      config.azureSearchIndex
    );

    // Ensure the content field exists and is searchable/retrievable.
    const contentField = index.fields.find(
      (field) => field.name === "content"
    );

    if (!contentField) {
      throw new Error(
        "The content field does not exist in the search index."
      );
    }

    // ComplexField has no `searchable`/`hidden`; narrow to SimpleField.
    // Note: the SDK exposes "retrievable" as its inverse, `hidden`.
    if (
      !("searchable" in contentField) ||
      contentField.searchable !== true ||
      contentField.hidden === true
    ) {
      throw new Error(
        "The content field must be searchable and retrievable."
      );
    }

    console.log("Adding semantic configuration...");

    index.semanticSearch = {
      defaultConfigurationName: "rag-semantic-config",
      configurations: [
        {
          name: "rag-semantic-config",
          prioritizedFields: {
            contentFields: [
              {
                name: "content",
              },
            ],
          },
        },
      ],
    };

    await indexClient.createOrUpdateIndex(index);

    console.log(
      "Semantic configuration created successfully!"
    );

    console.log("Configuration: rag-semantic-config");
    console.log("Content field: content");

  } catch (error) {
    console.error("Failed to update semantic configuration:");

    if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error(error);
    }
  }
}

updateSemanticConfig();
