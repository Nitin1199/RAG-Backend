import { ErrorResponse } from "@azure/cosmos";

import { accessCatalogContainer } from "../config/cosmos";
import type { CatalogEntry, CatalogType } from "../interfaces/accessCatalog";

// Without a type, reads both (cross-partition). The catalog is small.
export async function findCatalogEntries(
  type?: CatalogType,
): Promise<CatalogEntry[]> {
  const { resources } = await accessCatalogContainer.items
    .query<CatalogEntry>(
      "SELECT * FROM c",
      type ? { partitionKey: type } : {},
    )
    .fetchAll();

  return resources;
}

export async function findCatalogEntry(
  type: CatalogType,
  id: string,
): Promise<CatalogEntry | null> {
  try {
    const { resource } = await accessCatalogContainer
      .item(id, type)
      .read<CatalogEntry>();

    return resource ?? null;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 404) {
      return null;
    }

    throw error;
  }
}

export async function createCatalogEntry(entry: CatalogEntry): Promise<void> {
  await accessCatalogContainer.items.create(entry);
}

// Fails with 412 if the entry changed since it was read.
export async function replaceCatalogEntry(
  entry: CatalogEntry,
): Promise<void> {
  await accessCatalogContainer.item(entry.id, entry.type).replace(entry, {
    ...(entry._etag && {
      accessCondition: { type: "IfMatch", condition: entry._etag },
    }),
  });
}

export async function deleteCatalogEntry(
  type: CatalogType,
  id: string,
): Promise<void> {
  await accessCatalogContainer.item(id, type).delete();
}
