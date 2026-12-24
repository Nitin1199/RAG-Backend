import { ErrorResponse } from "@azure/cosmos";

import { usersContainer } from "../config/cosmos";
import type { UserProfile } from "../interfaces/userProfile";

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
