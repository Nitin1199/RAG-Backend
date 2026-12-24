import "./testEnv";

import { mock } from "node:test";
import { ErrorResponse } from "@azure/cosmos";

import { userAuditLogsContainer, usersContainer } from "../../config/cosmos";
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

// In-memory stand-in for the parts of the users container the app calls.
// It does not parse Cosmos SQL: the query is assumed to be "isActive = false
// ORDER BY createdAt", and the patch condition "isActive = false". Its
// continuation token is a simple position, not the SDK's real format.
export function fakeUsersContainer() {
  const documents = new Map<string, any>();
  const store = (doc: object & { id: string }) => {
    const saved = { ...structuredClone(doc), _etag: "etag", _rid: "rid" };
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
    (_query: unknown, options: any) => {
      let more = true;

      return {
        hasMoreResults: () => more,
        fetchNext: async () => {
          const rest = [...documents.values()]
            .filter((d) => d.isActive === false)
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
      patch: async (body: any) => {
        const doc = find();
        if (!doc) {
          throw cosmosError(404);
        }
        if (body.condition && doc.isActive !== false) {
          throw cosmosError(412);
        }
        for (const { path, value } of body.operations) {
          doc[path.slice(1)] = value;
        }
        return { resource: structuredClone(doc) };
      },
    };
  });

  return { documents, create, query, auditLogs, createAudit, add: store };
}
