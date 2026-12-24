import { randomUUID } from "crypto";

import type { UserAuditState } from "../interfaces/userAuditLog";
import type { UserProfile } from "../interfaces/userProfile";
import { createAuditLog } from "../repositories/userAuditLogRepository";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import {
  activateUser,
  findPendingUsers,
  findUserById,
  type PendingUser,
  type UserActivation,
} from "./userRepository";

// Explicit field list: Cosmos metadata (_etag, _rid, ...) is never returned.
function toUserSummary(user: PendingUser) {
  return {
    userId: user.userId,
    email: user.email,
    name: user.name,
    businessUnit: user.businessUnit,
    createdAt: user.createdAt,
    isActive: user.isActive,
    roles: user.roles ?? ["user"],
  };
}

function toUserDetails(user: UserProfile) {
  return {
    ...toUserSummary(user),
    isEmployee: user.isEmployee,
    accessGroups: user.accessGroups,
    updatedAt: user.updatedAt,
  };
}

export async function listPendingUsers(
  limit: number,
  continuationToken?: string,
) {
  const page = await findPendingUsers(limit, continuationToken);

  return {
    items: page.users.map(toUserSummary),
    continuationToken: page.continuationToken,
  };
}

function toAuditState(user: UserProfile): UserAuditState {
  return {
    isActive: user.isActive,
    businessUnit: user.businessUnit,
    isEmployee: user.isEmployee,
    accessGroups: user.accessGroups,
  };
}

// Only inactive users can be activated. Changing the access of an active user
// is deliberately not supported here.
export async function activatePendingUser(
  userId: string,
  changes: UserActivation,
  performedBy: string,
  requestId: string,
) {
  const previous = await findUserById(userId);

  if (!previous) {
    throw new AppError("User not found.", 404);
  }

  const user = await activateUser(userId, changes);

  if (!user) {
    throw new AppError("User is already active.", 409);
  }

  // Users and audit logs are separate containers, so the two writes cannot be
  // one transaction. The activation has already happened here, so a failed
  // audit write is logged for follow-up and does not fail the request.
  const auditId = randomUUID();

  try {
    await createAuditLog({
      id: auditId,
      targetUserId: userId,
      performedBy,
      action: "USER_ACTIVATED",
      previousState: toAuditState(previous),
      newState: toAuditState(user),
      createdAt: user.updatedAt,
    });
  } catch (error) {
    // The Cosmos error is reduced to its code: it can carry user data.
    logger
      .child({ requestId })
      .error(
        { auditId, code: (error as { code?: unknown }).code },
        "Audit log write failed after user activation",
      );
  }

  return toUserDetails(user);
}
