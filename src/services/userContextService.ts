import { ErrorResponse } from "@azure/cosmos";
import { z } from "zod";

import type { AuthenticatedUser } from "../interfaces/userContext";
import type { UserProfile } from "../interfaces/userProfile";
import { logger } from "../utils/logger";
import { userStatus } from "../utils/userStatus";
import { createUser, findUserById, patchProfile } from "./userRepository";

// Identity claims taken from a verified access token. Never from the request.
export interface VerifiedIdentity {
  email: string;
  name: string;
}

// Auth0 uses the email address as the name of accounts that were given none.
const usableName = (name: string) =>
  z.email().safeParse(name).success ? "" : name;

// The verified email replaces the stored one. The name is only filled in, so
// that one the user has set is never overwritten.
async function syncIdentity(
  profile: UserProfile,
  identity: VerifiedIdentity,
): Promise<UserProfile> {
  const name = usableName(identity.name);
  const changes = {
    ...(identity.email &&
      identity.email !== profile.email && { email: identity.email }),
    ...(name && !profile.name && { name }),
  };

  if (Object.keys(changes).length === 0) return profile;

  try {
    await patchProfile(profile.userId, changes);
  } catch (error) {
    // Display fields must not block sign-in. The next request tries again.
    // Only the code is logged: a Cosmos error can carry user data.
    logger.warn(
      { code: (error as { code?: unknown }).code },
      "Profile sync failed",
    );

    return profile;
  }

  return { ...profile, ...changes };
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
      name: usableName(identity.name),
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
  const existing = await findUserById(auth0UserId);

  // Synced before the status check, so that administrators can see who a
  // pending user is.
  const userProfile = existing
    ? await syncIdentity(existing, identity)
    : await provisionUser(auth0UserId, identity);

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
    name: userProfile.name ?? "",
    email: userProfile.email ?? "",
  };
}
