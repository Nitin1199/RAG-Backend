import type { UserRole, UserStatus } from "./userProfile";

export type UserAuditAction =
  | "USER_ACTIVATED"
  | "USER_DEACTIVATED"
  | "USER_REACTIVATED"
  | "USER_ACCESS_UPDATED";

export interface UserAuditState {
  isActive: boolean;
  // Entries written before the status model have no `status` or `roles`.
  status?: UserStatus;
  roles?: UserRole[];
  businessUnit: string;
  isEmployee: boolean;
  accessGroups: string[];
}

export interface UserAuditLog {
  id: string;
  targetUserId: string; // partition key
  performedBy: string;
  action: UserAuditAction;
  previousState: UserAuditState;
  newState: UserAuditState;
  timestamp: string; // the oldest entries have `createdAt` instead
}
