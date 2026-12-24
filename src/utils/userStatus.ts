import type { UserProfile, UserStatus } from "../interfaces/userProfile";

// Access needs `isActive: true` and a status that is ACTIVE or missing, so a
// hand edit of one field alone never grants it. Profiles without `status` are
// deactivated if they were ever given a business unit.
export function userStatus(
  user: Pick<UserProfile, "isActive" | "status" | "businessUnit">,
): UserStatus {
  const { isActive, status, businessUnit } = user;

  if (status === undefined) {
    if (isActive === true) return "ACTIVE";

    return businessUnit === "Unassigned" ? "PENDING" : "DEACTIVATED";
  }

  if (status === "ACTIVE") {
    return isActive === true ? "ACTIVE" : "DEACTIVATED";
  }

  return status;
}
