import "./testEnv";

import { mock } from "node:test";
import { ErrorResponse } from "@azure/cosmos";

import {
  accessCatalogContainer,
  knowledgeDocumentsContainer,
  userAuditLogsContainer,
  usersContainer,
} from "../../config/cosmos";
import type { CatalogEntry, CatalogType } from "../../interfaces/accessCatalog";
import type { UserProfile } from "../../interfaces/userProfile";

export function cosmosError(code: number): ErrorResponse {
  const error = new ErrorResponse(`Cosmos error ${code}`);
  error.code = code;
  return error;
}

export function userProfile(
  userId: string,
  overrides: Partial<UserProfile> = {},
): UserProfile {
  return {
    id: userId,
    userId,
    email: `${userId}@example.com`,
    name: userId,
    businessUnit: "Engineering",
    isEmployee: true,
    accessGroups: ["engineering-team"],
    roles: ["user"],
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function catalogEntry(
  type: CatalogType,
  id: string,
  overrides: Partial<CatalogEntry> = {},
): CatalogEntry {
  const label = overrides.label ?? id;

  return {
    id,
    type,
    label,
    labelKey: label.toLowerCase(),
    description: "",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdBy: "seed",
    updatedBy: "seed",
    ...overrides,
  };
}

// The access catalog container, including its unique key on (type, labelKey).
function fakeCatalogContainer() {
  const entries = new Map<string, any>();
  let version = 0;
  const key = (type: string, id: string) => `${type}/${id}`;
  const add = (entry: CatalogEntry) =>
    entries.set(key(entry.type, entry.id), {
      ...structuredClone(entry),
      _etag: `catalog-${++version}`,
    });
  const assertUnique = (entry: CatalogEntry) => {
    for (const other of entries.values()) {
      if (
        other.type === entry.type &&
        other.id !== entry.id &&
        other.labelKey === entry.labelKey
      ) {
        throw cosmosError(409);
      }
    }
  };

  mock.method(accessCatalogContainer.items, "query", (_: any, options: any) => ({
    fetchAll: async () => ({
      resources: structuredClone(
        [...entries.values()].filter(
          (e) => !options.partitionKey || e.type === options.partitionKey,
        ),
      ),
    }),
  }));

  mock.method(accessCatalogContainer.items, "create", async (entry: any) => {
    assertUnique(entry);
    add(entry);
    return { resource: entry };
  });

  mock.method(accessCatalogContainer, "item", (id: string, type: string) => ({
    read: async () => ({
      resource: structuredClone(entries.get(key(type, id))),
    }),
    replace: async (entry: any, options: any = {}) => {
      const etag = options.accessCondition?.condition;
      if (etag && etag !== entries.get(key(type, id))?._etag) {
        throw cosmosError(412);
      }
      assertUnique(entry);
      add(entry);
      return { resource: entry };
    },
    delete: async () => {
      entries.delete(key(type, id));
      return {};
    },
  }));

  return {
    add,
    get: (type: CatalogType, id: string) => entries.get(key(type, id)),
  };
}

// Evaluates the small subset of Cosmos SQL the app uses in WHERE clauses. Not a
// general parser: comparisons with a missing property follow JavaScript rules.
function matches(sql: string, doc: any): boolean {
  const js = sql
    .replace(/c\.(\w+)\.(\w+)/g, "c.$1?.$2")
    .replace(/NOT IS_DEFINED\(([^)]+)\)/g, "($1 === undefined)")
    .replace(/IS_DEFINED\(([^)]+)\)/g, "($1 !== undefined)")
    .replace(/NOT ARRAY_CONTAINS\(([^,]+), ([^)]+)\)/g, "!($1 ?? []).includes($2)")
    .replace(/ARRAY_CONTAINS\(([^,]+), ([^)]+)\)/g, "($1 ?? []).includes($2)")
    .replace(/!=/g, "!==")
    .replace(/ = /g, " === ")
    .replace(/\bAND\b/g, "&&")
    .replace(/\bOR\b/g, "||");

  return new Function("c", `return ${js};`)(doc);
}

// The knowledge documents container: point operations with ETag checks, and the
// two queries that filter by status.
export function fakeKnowledgeDocumentsContainer() {
  const documents = new Map<string, any>();
  let version = 0;
  const add = (doc: any) => {
    const saved = {
      ...structuredClone(doc),
      id: doc.documentId,
      _etag: `document-${++version}`,
    };
    documents.set(saved.id, saved);
    return structuredClone(saved);
  };

  const query = mock.method(
    knowledgeDocumentsContainer.items,
    "query",
    (spec: any) => {
      let where = spec.query.split("WHERE ")[1].split(" ORDER BY")[0];
      let limit = Infinity;
      for (const { name, value } of spec.parameters) {
        if (name === "@limit") limit = value;
        where = where.replaceAll(name, JSON.stringify(value));
      }
      const found = [...documents.values()]
        .filter((d) => matches(where, d))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      return {
        fetchAll: async () => ({
          resources: spec.query.includes("COUNT(1)")
            ? [found.length]
            : found
                .slice(0, limit)
                .map(({ documentId }) => ({ documentId })),
        }),
      };
    },
  );

  mock.method(knowledgeDocumentsContainer, "item", (id: string) => {
    const find = () => {
      const doc = documents.get(id);
      if (!doc) throw cosmosError(404);
      return doc;
    };

    return {
      read: async () => ({ resource: structuredClone(find()) }),
      replace: async (next: any, options: any) => {
        if (options.accessCondition.condition !== find()._etag) {
          throw cosmosError(412);
        }
        return { resource: add(next) };
      },
      patch: async (body: any, options: any) => {
        const doc = find();
        if (options.accessCondition.condition !== doc._etag) {
          throw cosmosError(412);
        }
        const next = structuredClone(doc);
        for (const { op, path, value } of body.operations) {
          const field = path.slice(1);
          if (op !== "remove") next[field] = structuredClone(value);
          else if (field in next) delete next[field];
          // Cosmos DB rejects removing a property that is not there.
          else throw cosmosError(400);
        }
        return { resource: add(next) };
      },
    };
  });

  return {
    documents,
    query,
    add,
    // Changes a record as another process would, with a new ETag.
    change: (id: string, changes: object) =>
      add({ ...documents.get(id), ...changes }),
  };
}

// In-memory stand-in for the parts of the users container the app calls. Its
// continuation token is a simple position, not the SDK's real format.
export function fakeUsersContainer() {
  const documents = new Map<string, any>();
  let version = 0;
  const store = (doc: object & { id: string }) => {
    const saved = { ...structuredClone(doc), _etag: `etag-${++version}`, _rid: "rid" };
    documents.set(saved.id, saved);
    return structuredClone(saved);
  };

  const create = mock.method(usersContainer.items, "create", async (doc: any) => {
    if (documents.has(doc.id)) {
      throw cosmosError(409);
    }
    return { resource: store(doc) };
  });

  const position = (d: any) => `${d.createdAt}|${d.userId}`;

  const query = mock.method(
    usersContainer.items,
    "query",
    (spec: any, options: any) => {
      if (typeof spec === "string") {
        return {
          fetchAll: async () => ({
            resources: structuredClone(
              [...documents.values()].flatMap((d) => d.pendingAudit ?? []),
            ),
          }),
        };
      }

      let where = spec.query.split("WHERE")[1].split("ORDER BY")[0];
      for (const { name, value } of spec.parameters ?? []) {
        where = where.replaceAll(name, JSON.stringify(value));
      }

      if (spec.query.includes("COUNT(1)")) {
        const count = [...documents.values()].filter((d) =>
          matches(where, d),
        ).length;
        return { fetchAll: async () => ({ resources: [count] }) };
      }

      let more = true;

      return {
        hasMoreResults: () => more,
        fetchNext: async () => {
          const rest = [...documents.values()]
            .filter((d) => matches(where, d))
            .filter((d) => position(d) > (options.continuationToken ?? ""))
            .sort((a, b) => (position(a) < position(b) ? -1 : 1));
          const resources = rest.slice(0, options.maxItemCount);
          more = rest.length > resources.length;

          return {
            resources: structuredClone(resources),
            continuationToken: more ? position(resources.at(-1)) : undefined,
          };
        },
      };
    },
  );

  const auditLogs: any[] = [];
  const createAudit = mock.method(
    userAuditLogsContainer.items,
    "create",
    async (doc: any) => {
      auditLogs.push(structuredClone(doc));
      return { resource: doc };
    },
  );

  mock.method(usersContainer, "item", (id: string, partitionKey: string) => {
    const find = () =>
      documents.get(id)?.userId === partitionKey ? documents.get(id) : undefined;

    return {
      read: async () => ({ resource: structuredClone(find()) }),
      patch: async (body: any, options: any = {}) => {
        const doc = find();
        if (!doc) {
          throw cosmosError(404);
        }
        const etag = options.accessCondition?.condition;
        const condition = body.condition?.replace("FROM c WHERE ", "");
        if ((etag && etag !== doc._etag) || (condition && !matches(condition, doc))) {
          throw cosmosError(412);
        }
        for (const { op, path, value } of body.operations) {
          if (op === "remove") delete doc[path.slice(1)];
          else doc[path.slice(1)] = structuredClone(value);
        }
        doc._etag = `etag-${++version}`;
        return { resource: structuredClone(doc) };
      },
    };
  });

  const catalog = fakeCatalogContainer();
  const knowledgeDocuments = fakeKnowledgeDocumentsContainer();

  return {
    documents,
    create,
    query,
    auditLogs,
    createAudit,
    catalog,
    knowledgeDocuments,
    add: store,
  };
}
