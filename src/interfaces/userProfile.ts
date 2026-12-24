
import type { UserAuditLog } from "./userAuditLog";

export type UserRole = "user" | "admin";

export type UserStatus = "PENDING" | "ACTIVE" | "DEACTIVATED";

export interface UserProfile {
  id: string;
  userId: string;

  email: string;
  name: string;

  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];
  roles: UserRole[];

  isActive: boolean;
  // Missing on profiles created before the status model. See `userStatus`.
  status?: UserStatus;

  // An audit entry saved with a change and not yet copied to the audit log.
  pendingAudit?: UserAuditLog;

  createdAt: string;
  updatedAt: string;

  // Set by Cosmos DB.
  _etag?: string;
}
