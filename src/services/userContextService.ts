
import type { UserContext } from "../interfaces/userContext";
import { findUserById } from "./userRepository";

export async function resolveUserContext(
  auth0UserId: string,
): Promise<UserContext | null> {
  const userProfile = await findUserById(auth0UserId);

  // User must be provisioned in our backend.
  if (!userProfile) {
    return null;
  }

  // Inactive users must not receive an authorization context.
  if (!userProfile.isActive) {
    return null;
  }

  return {
    userId: userProfile.userId,
    businessUnit: userProfile.businessUnit,
    isEmployee: userProfile.isEmployee,
    accessGroups: userProfile.accessGroups,
  };
}
