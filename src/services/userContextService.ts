import { ErrorResponse } from "@azure/cosmos";

import type { AuthenticatedUser } from "../interfaces/userContext";
import type { UserProfile } from "../interfaces/userProfile";
import { userStatus } from "../utils/userStatus";
import { createUser, findUserById } from "./userRepository";

// Identity claims taken from a verified access token. Never from the request.
export interface VerifiedIdentity {
  email: string;
  name: string;
}

// New users are inactive and hold no access until an administrator approves them.
async function provisionUser(
  auth0UserId: string,
  identity: VerifiedIdentity,
): Promise<UserProfile> {
  const now = new Date().toISOString();

  try {
    return await createUser({
      id: auth0UserId,
      userId: auth0UserId,
      email: identity.email,
      name: identity.name,
      businessUnit: "Unassigned",
      isEmployee: false,
      accessGroups: [],
      roles: ["user"],
      isActive: false,
      status: "PENDING",
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    // 409: a concurrent first request created the profile. Use that one.
    if (error instanceof ErrorResponse && error.code === 409) {
      const existing = await findUserById(auth0UserId);

      if (existing) {
        return existing;
      }
    }

    throw error;
  }
}

export async function resolveUserContext(
  auth0UserId: string,
  identity: VerifiedIdentity,
): Promise<AuthenticatedUser | null> {
  const userProfile =
    (await findUserById(auth0UserId)) ??
    (await provisionUser(auth0UserId, identity));

  // Inactive users must not receive an authorization context.
  if (userStatus(userProfile) !== "ACTIVE") {
    return null;
  }

  return {
    userId: userProfile.userId,
    businessUnit: userProfile.businessUnit,
    isEmployee: userProfile.isEmployee,
    accessGroups: userProfile.accessGroups,
    // Profiles created before roles existed have no `roles` field.
    roles: userProfile.roles ?? ["user"],
  };
}
