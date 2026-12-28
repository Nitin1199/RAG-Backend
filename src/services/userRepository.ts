import { ErrorResponse, type PatchOperation } from "@azure/cosmos";

import { usersContainer } from "../config/cosmos";
import type { CatalogType } from "../interfaces/accessCatalog";
import type { UserAuditLog } from "../interfaces/userAuditLog";
import type { UserProfile } from "../interfaces/userProfile";
import { AppError } from "../utils/AppError";
import { openPageToken, sealPageToken } from "../utils/pageToken";

export type ListedUser = Pick<
  UserProfile,
  | "userId"
  | "email"
  | "name"
  | "businessUnit"
  | "createdAt"
  | "isActive"
  | "status"
  | "roles"
  | "isEmployee"
  | "accessGroups"
>;

export type UserActivation = Pick<
  UserProfile,
  "businessUnit" | "isEmployee" | "accessGroups"
>;

export async function createUser(user: UserProfile): Promise<UserProfile> {
  const { resource } = await usersContainer.items.create(user);

  if (!resource) {
    throw new Error("Failed to create user.");
  }

  return resource as UserProfile;
}

export async function findUserById(
  userId: string,
): Promise<UserProfile | null> {
  try {
    const { resource } = await usersContainer
      .item(userId, userId)
      .read<UserProfile>();

    return resource ?? null;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 404) {
      return null;
    }

    throw error;
  }
}

export async function updateUser(user: UserProfile): Promise<UserProfile> {
  const { resource } = await usersContainer
    .item(user.id, user.userId)
    .replace(user);

  if (!resource) {
    throw new Error("Failed to update user.");
  }

  return resource as UserProfile;
}

const PENDING =
  "(c.status = 'PENDING' OR (NOT IS_DEFINED(c.status) AND c.businessUnit = 'Unassigned'))";

// What must be true of a user document for each status change.
export const STATUS_CONDITIONS = {
  pending: `c.isActive = false AND ${PENDING}`,
  // Also the starting point for changing an active user's access.
  active: "c.isActive = true AND (NOT IS_DEFINED(c.status) OR c.status = 'ACTIVE')",
  // Includes ACTIVE with `isActive: false`, which only a hand edit produces.
  deactivated:
    "c.isActive = false AND (c.status = 'DEACTIVATED' OR c.status = 'ACTIVE' OR " +
    "(NOT IS_DEFINED(c.status) AND (NOT IS_DEFINED(c.businessUnit) OR c.businessUnit != 'Unassigned')))",
  // Administrators are excluded, so concurrent requests can never remove the
  // last one. Older profiles have no `roles` field.
  deactivatable:
    "c.isActive = true AND (NOT IS_DEFINED(c.status) OR c.status = 'ACTIVE') AND " +
    "(NOT IS_DEFINED(c.roles) OR NOT ARRAY_CONTAINS(c.roles, 'admin'))",
};

// Cosmos may answer a cross-partition request with no items but more to scan.
// Bounds how many such answers one API call reads through.
const MAX_EMPTY_FETCHES = 10;

export type ListedStatus = "pending" | "active" | "deactivated";

// A continuation token only resumes the query it came from.
function openListToken(status: ListedStatus, token: string): string {
  const opened = openPageToken(token);
  const prefix = `${status}:`;

  if (!opened.startsWith(prefix)) {
    throw new AppError("Invalid continuation token.", 400);
  }

  return opened.slice(prefix.length);
}

/**
 * One page of users with the given status, oldest registration first.
 *
 * The query is cross-partition by necessity: the container is partitioned by
 * `/userId` and the matching users are spread over all partitions. The JavaScript
 * SDK returns continuation tokens for such a query only with
 * `enableQueryControl`. A page can then hold fewer than `limit` users, or none,
 * while more exist; only a null token means the list is finished.
 */
export async function findUsersByStatus(
  status: ListedStatus,
  limit: number,
  continuationToken?: string,
): Promise<{ users: ListedUser[]; continuationToken: string | null }> {
  const iterator = usersContainer.items.query<ListedUser>(
    {
      query: `
        SELECT c.userId, c.email, c.name, c.businessUnit,
               c.createdAt, c.isActive, c.status, c.roles,
               c.isEmployee, c.accessGroups
        FROM c
        WHERE ${STATUS_CONDITIONS[status]}
        ORDER BY c.createdAt ASC
      `,
    },
    {
      enableQueryControl: true,
      maxItemCount: limit,
      ...(continuationToken && {
        continuationToken: openListToken(status, continuationToken),
      }),
    },
  );

  let response = await iterator.fetchNext();

  for (
    let fetches = 1;
    fetches < MAX_EMPTY_FETCHES &&
    !response.resources?.length &&
    iterator.hasMoreResults();
    fetches++
  ) {
    response = await iterator.fetchNext();
  }

  return {
    users: response.resources ?? [],
    continuationToken:
      iterator.hasMoreResults() && response.continuationToken
        ? sealPageToken(`${status}:${response.continuationToken}`)
        : null,
  };
}

// Partial update, so only the given fields are written. The audit entry is saved
// in the same patch, which makes the change and its record atomic. Returns null
// if the document changed since it was read or does not meet the condition.
export async function patchUser(
  previous: UserProfile,
  condition: string,
  changes: Partial<UserProfile>,
  pendingAudit: UserAuditLog,
): Promise<UserProfile | null> {
  const operations: PatchOperation[] = Object.entries({
    ...changes,
    pendingAudit,
  }).map(([field, value]) => ({ op: "set", path: `/${field}`, value }));

  try {
    const { resource } = await usersContainer
      .item(previous.userId, previous.userId)
      .patch<UserProfile>(
        { condition: `FROM c WHERE ${condition}`, operations },
        {
          ...(previous._etag && {
            accessCondition: { type: "IfMatch", condition: previous._etag },
          }),
        },
      );

    if (!resource) {
      throw new Error("Failed to update user.");
    }

    return resource;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 412) {
      return null;
    }

    throw error;
  }
}

// Does nothing if the entry was already cleared.
export async function clearPendingAudit(
  userId: string,
  auditId: string,
): Promise<void> {
  try {
    await usersContainer.item(userId, userId).patch({
      condition: `FROM c WHERE c.pendingAudit.id = '${auditId}'`,
      operations: [{ op: "remove", path: "/pendingAudit" }],
    });
  } catch (error) {
    if (!(error instanceof ErrorResponse && error.code === 412)) {
      throw error;
    }
  }
}

export async function findUsersWithPendingAudit(): Promise<UserAuditLog[]> {
  const { resources } = await usersContainer.items
    .query<UserAuditLog>(
      "SELECT VALUE c.pendingAudit FROM c WHERE IS_DEFINED(c.pendingAudit)",
    )
    .fetchAll();

  return resources;
}

export async function countActiveUsersWith(
  type: CatalogType,
  id: string,
): Promise<number> {
  const holds =
    type === "businessUnit"
      ? "c.businessUnit = @id"
      : "ARRAY_CONTAINS(c.accessGroups, @id)";

  const { resources } = await usersContainer.items
    .query<number>({
      query: `SELECT VALUE COUNT(1) FROM c WHERE c.isActive = true AND ${holds}`,
      parameters: [{ name: "@id", value: id }],
    })
    .fetchAll();

  return resources[0] ?? 0;
}

// Partial update of the display fields only.
export async function patchProfile(
  userId: string,
  fields: Partial<Pick<UserProfile, "name" | "email">>,
): Promise<void> {
  const operations: PatchOperation[] = Object.entries({
    ...fields,
    updatedAt: new Date().toISOString(),
  }).map(([field, value]) => ({ op: "set", path: `/${field}`, value }));

  await usersContainer.item(userId, userId).patch({ operations });
}
