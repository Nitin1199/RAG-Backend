export type CatalogType = "businessUnit" | "accessGroup";

export interface CatalogEntry {
  // Permanent. This is what user profiles and indexed documents store.
  id: string;
  type: CatalogType; // partition key

  label: string;
  // Lower-cased label: the container's unique key.
  labelKey: string;
  description: string;
  // Inactive entries cannot be newly assigned. Existing access keeps working.
  isActive: boolean;

  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;

  // Set by Cosmos DB.
  _etag?: string;
}
