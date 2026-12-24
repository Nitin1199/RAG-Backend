import type { UserProfile } from "./userProfile";

export type UserAuditAction = "USER_ACTIVATED" | "USER_DEACTIVATED";

export type UserAuditState = Pick<
  UserProfile,
  "isActive" | "businessUnit" | "isEmployee" | "accessGroups"
>;

export interface UserAuditLog {
  id: string;
  targetUserId: string; // partition key
  performedBy: string;
  action: UserAuditAction;
  previousState: UserAuditState;
  newState: UserAuditState;
  createdAt: string;
}
