// The schema of the chunk index. Kept free of configuration, so that the
// evaluation index can be built from the same definition.
import type { SearchIndex } from "@azure/search-documents";

export function searchIndexDefinition(name: string): SearchIndex {
  return {
    name,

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
}
