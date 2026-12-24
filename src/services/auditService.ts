import { randomUUID } from "crypto";

import type {
  UserAuditAction,
  UserAuditLog,
  UserAuditState,
} from "../interfaces/userAuditLog";
import type { UserProfile } from "../interfaces/userProfile";
import { createAuditLog } from "../repositories/userAuditLogRepository";
import { logger } from "../utils/logger";
import { userStatus } from "../utils/userStatus";
import { clearPendingAudit, findUsersWithPendingAudit } from "./userRepository";

// Explicit field list: no email, name or Cosmos metadata is stored.
function toAuditState(user: UserProfile): UserAuditState {
  return {
    isActive: user.isActive,
    status: userStatus(user),
    roles: user.roles ?? ["user"],
    businessUnit: user.businessUnit,
    isEmployee: user.isEmployee,
    accessGroups: user.accessGroups,
  };
}

export interface UserStatusChange {
  action: UserAuditAction;
  performedBy: string;
  previous: UserProfile;
  changes: Partial<UserProfile>;
  timestamp: string;
}

export function buildAuditEntry({
  action,
  performedBy,
  previous,
  changes,
  timestamp,
}: UserStatusChange): UserAuditLog {
  return {
    id: randomUUID(),
    targetUserId: previous.userId,
    performedBy,
    action,
    previousState: toAuditState(previous),
    newState: toAuditState({ ...previous, ...changes }),
    timestamp,
  };
}

/**
 * Copy the entry saved on a user document to the audit log, then remove it.
 *
 * Users and audit logs are separate containers, so the two writes cannot be one
 * transaction. The entry is therefore saved on the user in the same patch as
 * the change, and stays there until it has been written. Safe to repeat.
 * Returns false, without throwing, if the entry is still waiting.
 */
export async function flushPendingAudit(
  entry: UserAuditLog,
  requestId?: string,
): Promise<boolean> {
  const log = logger.child({ requestId });
  const context = { auditId: entry.id, action: entry.action };
  // Only the code is logged: a Cosmos error can carry user data.
  const code = (error: unknown) => (error as { code?: unknown }).code;

  try {
    await createAuditLog(entry);
  } catch (error) {
    // 409: an earlier attempt already wrote it.
    if (code(error) !== 409) {
      log.error({ ...context, code: code(error) }, "Audit log write failed");
      return false;
    }
  }

  try {
    await clearPendingAudit(entry.targetUserId, entry.id);
  } catch (error) {
    log.error({ ...context, code: code(error) }, "Pending audit not cleared");
    return false;
  }

  return true;
}

export async function retryPendingAudits(): Promise<void> {
  try {
    for (const entry of await findUsersWithPendingAudit()) {
      await flushPendingAudit(entry);
    }
  } catch (error) {
    logger.error(
      { code: (error as { code?: unknown }).code },
      "Pending audit retry failed",
    );
  }
}
