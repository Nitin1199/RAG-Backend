import { ErrorResponse } from "@azure/cosmos";

import { usersContainer } from "../config/cosmos";
import type { UserProfile } from "../interfaces/userProfile";
import { openPageToken, sealPageToken } from "../utils/pageToken";

export type PendingUser = Pick<
  UserProfile,
  | "userId"
  | "email"
  | "name"
  | "businessUnit"
  | "createdAt"
  | "isActive"
  | "roles"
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

// Cosmos may answer a cross-partition request with no items but more to scan.
// Bounds how many such answers one API call reads through.
const MAX_EMPTY_FETCHES = 10;

/**
 * One page of pending users, oldest first.
 *
 * The query is cross-partition by necessity: the container is partitioned by
 * `/userId` and pending users are spread over all partitions. The JavaScript
 * SDK returns continuation tokens for such a query only with
 * `enableQueryControl`. A page can then hold fewer than `limit` users, or none,
 * while more exist; only a null token means the list is finished.
 */
export async function findPendingUsers(
  limit: number,
  continuationToken?: string,
): Promise<{ users: PendingUser[]; continuationToken: string | null }> {
  const iterator = usersContainer.items.query<PendingUser>(
    {
      query: `
        SELECT c.userId, c.email, c.name, c.businessUnit,
               c.createdAt, c.isActive, c.roles
        FROM c
        WHERE c.isActive = false
        ORDER BY c.createdAt ASC
      `,
    },
    {
      enableQueryControl: true,
      maxItemCount: limit,
      ...(continuationToken && {
        continuationToken: openPageToken(continuationToken),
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
        ? sealPageToken(response.continuationToken)
        : null,
  };
}

/**
 * Activate an inactive user with a partial update, so `roles` and identity
 * fields are never written. The condition is checked by Cosmos DB, so of two
 * concurrent activations only one succeeds.
 *
 * Returns null if the user is already active.
 */
export async function activateUser(
  userId: string,
  changes: UserActivation,
): Promise<UserProfile | null> {
  try {
    const { resource } = await usersContainer.item(userId, userId).patch<UserProfile>({
      condition: "FROM c WHERE c.isActive = false",
      operations: [
        { op: "set", path: "/businessUnit", value: changes.businessUnit },
        { op: "set", path: "/isEmployee", value: changes.isEmployee },
        { op: "set", path: "/accessGroups", value: changes.accessGroups },
        { op: "set", path: "/isActive", value: true },
        { op: "set", path: "/updatedAt", value: new Date().toISOString() },
      ],
    });

    if (!resource) {
      throw new Error("Failed to activate user.");
    }

    return resource;
  } catch (error) {
    if (error instanceof ErrorResponse && error.code === 412) {
      return null;
    }

    throw error;
  }
}
