import { ErrorResponse } from "@azure/cosmos";
import { randomUUID } from "crypto";

import type { CatalogEntry, CatalogType } from "../interfaces/accessCatalog";
import type { KnowledgeDocumentAccessLevel } from "../interfaces/knowledgeDocument";
import {
  createCatalogEntry,
  deleteCatalogEntry,
  findCatalogEntries,
  findCatalogEntry,
  replaceCatalogEntry,
} from "../repositories/accessCatalogRepository";
import { countKnowledgeDocumentsWith } from "../repositories/knowledgeDocumentRepository";
import { AppError } from "../utils/AppError";
import { countActiveUsersWith } from "./userRepository";
import { countIndexedChunksWith } from "./vectorSearchService";

const NAMES: Record<CatalogType, string> = {
  businessUnit: "Business unit",
  accessGroup: "Access group",
};

interface Access {
  businessUnit: string;
  accessGroups: string[];
}

export type Catalog = Record<CatalogType, Map<string, CatalogEntry>>;

export async function loadCatalog(): Promise<Catalog> {
  const catalog: Catalog = { businessUnit: new Map(), accessGroup: new Map() };

  for (const entry of await findCatalogEntries()) {
    catalog[entry.type].set(entry.id, entry);
  }

  return catalog;
}

// Falls back to the ID, so a value missing from the catalog is still shown.
export function accessLabels(catalog: Catalog, access: Access) {
  return {
    businessUnitLabel:
      catalog.businessUnit.get(access.businessUnit)?.label ??
      access.businessUnit,
    accessGroupLabels: access.accessGroups.map(
      (id) => catalog.accessGroup.get(id)?.label ?? id,
    ),
  };
}

// Why these values cannot be assigned, if they cannot. A value the user already
// holds (`current`) may be kept even if it has since been deactivated.
export function accessRefusal(
  catalog: Catalog,
  access: Access,
  current?: Access,
): AppError | null {
  const refuse = (type: CatalogType, id: string, held: boolean) => {
    const entry = catalog[type].get(id);

    if (held || entry?.isActive) return null;

    return new AppError(
      entry
        ? `${NAMES[type]} "${entry.label}" is inactive.`
        : `${NAMES[type]} "${id}" does not exist.`,
      400,
    );
  };

  let refused = refuse(
    "businessUnit",
    access.businessUnit,
    current?.businessUnit === access.businessUnit,
  );

  for (const group of access.accessGroups) {
    refused ??= refuse(
      "accessGroup",
      group,
      current?.accessGroups.includes(group) ?? false,
    );
  }

  return refused;
}

// Whether each level is readable only through an access group. The search
// filter ignores the groups of the other levels, so they may have any or none.
const NEEDS_GROUP: Record<KnowledgeDocumentAccessLevel, boolean> = {
  public: false,
  internal: false,
  confidential: true,
  restricted: true,
};

// Why this level and these groups do not fit together, if they do not.
export function accessLevelRefusal(
  accessLevel: string,
  accessGroups: string[],
): AppError | null {
  if (!Object.hasOwn(NEEDS_GROUP, accessLevel)) {
    return new AppError(
      `Invalid access level "${accessLevel}". Use ` +
        `${Object.keys(NEEDS_GROUP).join(", ")}.`,
      400,
    );
  }

  return NEEDS_GROUP[accessLevel as KnowledgeDocumentAccessLevel] &&
    accessGroups.length === 0
    ? new AppError(
        `A ${accessLevel} document needs at least one access group.`,
        400,
      )
    : null;
}

// For ingestion: a wrong value would index a document with the wrong readers,
// or none. The business unit and every group must exist and be active.
export async function assertDocumentAccess(
  access: Access & { accessLevel: string },
): Promise<void> {
  const refused =
    accessLevelRefusal(access.accessLevel, access.accessGroups) ??
    accessRefusal(await loadCatalog(), access);

  if (refused) {
    throw refused;
  }
}

// Explicit field list: Cosmos metadata and `labelKey` are never returned.
function toView(entry: CatalogEntry) {
  return {
    id: entry.id,
    label: entry.label,
    description: entry.description,
    isActive: entry.isActive,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

const byLabel = (a: { label: string }, b: { label: string }) =>
  a.label.localeCompare(b.label);

export async function listCatalog(type: CatalogType) {
  const entries = await findCatalogEntries(type);

  return entries.map(toView).sort(byLabel);
}

// The values an administrator can assign.
export async function listAccessOptions() {
  const catalog = await loadCatalog();
  const options = (type: CatalogType) =>
    [...catalog[type].values()]
      .filter((entry) => entry.isActive)
      .map(({ id, label }) => ({ id, label }))
      .sort(byLabel);

  return {
    businessUnits: options("businessUnit"),
    accessGroups: options("accessGroup"),
  };
}

function writeError(error: unknown, type: CatalogType): unknown {
  if (!(error instanceof ErrorResponse)) return error;

  if (error.code === 409) {
    return new AppError(`${NAMES[type]} with this name already exists.`, 409);
  }

  return error.code === 412
    ? new AppError("It was changed by another request. Try again.", 409)
    : error;
}

export async function createEntry(
  type: CatalogType,
  input: { label: string; description: string },
  performedBy: string,
) {
  const now = new Date().toISOString();
  const entry: CatalogEntry = {
    id: randomUUID(),
    type,
    label: input.label,
    labelKey: input.label.toLowerCase(),
    description: input.description,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    createdBy: performedBy,
    updatedBy: performedBy,
  };

  try {
    await createCatalogEntry(entry);
  } catch (error) {
    throw writeError(error, type);
  }

  return toView(entry);
}

async function requireEntry(type: CatalogType, id: string) {
  const entry = await findCatalogEntry(type, id);

  if (!entry) {
    throw new AppError(`${NAMES[type]} not found.`, 404);
  }

  return entry;
}

// The ID and type never change, so nothing that stores the ID needs updating.
export async function updateEntry(
  type: CatalogType,
  id: string,
  changes: { label?: string; description?: string; isActive?: boolean },
  performedBy: string,
) {
  const previous = await requireEntry(type, id);
  const label = changes.label ?? previous.label;
  const entry: CatalogEntry = {
    ...previous,
    label,
    labelKey: label.toLowerCase(),
    description: changes.description ?? previous.description,
    isActive: changes.isActive ?? previous.isActive,
    updatedAt: new Date().toISOString(),
    updatedBy: performedBy,
  };

  try {
    await replaceCatalogEntry(entry);
  } catch (error) {
    throw writeError(error, type);
  }

  return toView(entry);
}

// Deactivated users do not count: reactivating assigns access again. This is
// not transactional, so an assignment made at the same moment can keep the ID.
export async function deleteEntry(type: CatalogType, id: string) {
  const entry = await requireEntry(type, id);

  const [users, documents, chunks] = await Promise.all([
    countActiveUsersWith(type, id),
    countKnowledgeDocumentsWith(type, id),
    countIndexedChunksWith(type, id),
  ]);

  if (users > 0 || documents > 0 || chunks > 0) {
    throw new AppError(
      `"${entry.label}" is in use by ${users} active user(s), ` +
        `${documents} knowledge document(s) and ${chunks} indexed chunk(s). ` +
        `Deactivate it instead.`,
      409,
    );
  }

  await deleteCatalogEntry(type, id);
}
