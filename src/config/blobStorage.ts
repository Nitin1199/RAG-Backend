import { BlobServiceClient } from "@azure/storage-blob";

import { config } from "./env";

export const blobServiceClient = BlobServiceClient.fromConnectionString(
  config.azureStorageConnectionString,
);

// The container is private and provisioned by hand: the app never creates it or
// changes who can access it.
export const documentContainerClient = blobServiceClient.getContainerClient(
  config.azureStorageContainerName,
);
