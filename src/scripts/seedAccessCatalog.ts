// Creates the access catalog container and fills it from the values already on
// indexed documents and user profiles. Each value keeps its text as its ID.
//
//   npm run catalog:seed             report only, writes nothing
//   npm run catalog:seed -- --apply  create the container and the entries
//
// Safe to run again: existing entries are left as they are.
import { AzureKeyCredential } from "@azure/core-auth";
import { SearchClient } from "@azure/search-documents";

import {
  accessCatalogContainer,
  cosmosDatabase,
  usersContainer,
} from "../config/cosmos";
import { config } from "../config/env";
import type { CatalogEntry, CatalogType } from "../interfaces/accessCatalog";
import {
  createCatalogEntry,
  findCatalogEntries,
} from "../repositories/accessCatalogRepository";

const apply = process.argv.includes("--apply");

// A facet returns 10 values unless a count is given.
const MAX_VALUES = 1000;

async function collectValues(): Promise<Record<CatalogType, Set<string>>> {
  const values = {
    businessUnit: new Set<string>(),
    accessGroup: new Set<string>(),
  };
  const add = (type: CatalogType, value: unknown) => {
    if (
      typeof value === "string" &&
      value.trim() !== "" &&
      value !== "Unassigned"
    ) {
      values[type].add(value);
    }
  };

  const searchClient = new SearchClient<{
    businessUnit: string;
    accessGroups: string[];
  }>(
    config.azureSearchEndpoint,
    config.azureSearchIndex,
    new AzureKeyCredential(config.azureSearchAdminKey),
  );
  const { facets } = await searchClient.search("*", {
    top: 0,
    facets: [
      `businessUnit,count:${MAX_VALUES}`,
      `accessGroups,count:${MAX_VALUES}`,
    ],
  });

  for (const facet of facets?.businessUnit ?? []) {
    add("businessUnit", facet.value);
  }
  for (const facet of facets?.accessGroups ?? []) {
    add("accessGroup", facet.value);
  }

  const { resources: users } = await usersContainer.items
    .query<{ businessUnit?: string; accessGroups?: string[] }>(
      "SELECT c.businessUnit, c.accessGroups FROM c",
    )
    .fetchAll();

  for (const user of users) {
    add("businessUnit", user.businessUnit);
    user.accessGroups?.forEach((group) => add("accessGroup", group));
  }

  return values;
}

// The keys cannot be changed later, so a container made without them is refused.
async function ensureContainer() {
  await cosmosDatabase.containers.createIfNotExists({
    id: config.cosmosAccessCatalogContainer,
    partitionKey: { paths: ["/type"] },
    uniqueKeyPolicy: { uniqueKeys: [{ paths: ["/labelKey"] }] },
  });

  const { resource } = await accessCatalogContainer.read();
  const uniquePaths = resource?.uniqueKeyPolicy?.uniqueKeys.flatMap(
    (key) => key.paths,
  );

  if (
    resource?.partitionKey?.paths?.[0] !== "/type" ||
    !uniquePaths?.includes("/labelKey")
  ) {
    throw new Error(
      "The catalog container exists without partition key /type and unique " +
        "key /labelKey. Delete it and run this again.",
    );
  }
}

async function existingEntries(): Promise<CatalogEntry[]> {
  try {
    return await findCatalogEntries();
  } catch (error) {
    // Before the first --apply there is no container.
    if ((error as { code?: unknown }).code === 404) return [];
    throw error;
  }
}

async function seed() {
  console.log(apply ? "Applying changes." : "Dry run: nothing is written.");

  if (apply) await ensureContainer();

  const entries = await existingEntries();
  const values = await collectValues();
  const now = new Date().toISOString();

  for (const type of ["businessUnit", "accessGroup"] as const) {
    const ofType = entries.filter((entry) => entry.type === type);
    const ids = new Set(ofType.map((entry) => entry.id));
    const labelKeys = new Set(ofType.map((entry) => entry.labelKey));

    for (const value of [...values[type]].sort()) {
      if (ids.has(value)) continue;

      if (/[/\\?#]/.test(value)) {
        console.log(`SKIPPED ${type} "${value}": Cosmos cannot use it as an ID.`);
        continue;
      }

      // Values that differ only in case are different IDs but need two labels.
      let label = value;
      for (let n = 2; labelKeys.has(label.toLowerCase()); n++) {
        label = `${value} (${n})`;
      }
      labelKeys.add(label.toLowerCase());

      if (apply) {
        await createCatalogEntry({
          id: value,
          type,
          label,
          labelKey: label.toLowerCase(),
          description: "",
          isActive: true,
          createdAt: now,
          updatedAt: now,
          createdBy: "seed",
          updatedBy: "seed",
        });
      }

      console.log(`${apply ? "Added" : "Would add"} ${type} "${label}"`);
    }
  }
}

await seed();
