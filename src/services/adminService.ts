import type { UserAuditAction } from "../interfaces/userAuditLog";
import type { UserProfile } from "../interfaces/userProfile";
import { AppError } from "../utils/AppError";
import { userStatus } from "../utils/userStatus";
import {
  accessLabels,
  accessRefusal,
  loadCatalog,
  type Catalog,
} from "./accessCatalogService";
import { buildAuditEntry, flushPendingAudit } from "./auditService";
import {
  findUserById,
  findUsersByStatus,
  patchUser,
  STATUS_CONDITIONS,
  type ListedStatus,
  type ListedUser,
  type UserActivation,
} from "./userRepository";

// Explicit field list: Cosmos metadata (_etag, _rid, ...) is never returned.
function toUserSummary(user: ListedUser, catalog: Catalog) {
  const accessGroups = user.accessGroups ?? [];

  return {
    userId: user.userId,
    email: user.email,
    name: user.name,
    businessUnit: user.businessUnit,
    createdAt: user.createdAt,
    isActive: user.isActive,
    status: userStatus(user),
    roles: user.roles ?? ["user"],
    isEmployee: user.isEmployee,
    accessGroups,
    ...accessLabels(catalog, {
      businessUnit: user.businessUnit,
      accessGroups,
    }),
  };
}

function toUserDetails(user: UserProfile, catalog: Catalog) {
  return {
    ...toUserSummary(user, catalog),
    updatedAt: user.updatedAt,
  };
}

export async function listUsersByStatus(
  status: ListedStatus,
  limit: number,
  continuationToken?: string,
) {
  const page = await findUsersByStatus(status, limit, continuationToken);
  const catalog = await loadCatalog();

  return {
    items: page.users.map((user) => toUserSummary(user, catalog)),
    continuationToken: page.continuationToken,
  };
}

// Retries when the document changes between the read and the patch.
const MAX_ATTEMPTS = 3;

interface StatusChangeRequest {
  userId: string;
  performedBy: string;
  requestId: string;
  action: UserAuditAction;
  condition: string;
  changes: Partial<UserProfile>;
  // Why the change is not allowed for this user, if it is not.
  refusal: (user: UserProfile) => AppError | null;
  // Loaded before the change, so that nothing can fail after it.
  catalog: Catalog;
}

async function changeUserStatus({
  userId,
  performedBy,
  requestId,
  action,
  condition,
  changes,
  refusal,
  catalog,
}: StatusChangeRequest) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const previous = await findUserById(userId);

    if (!previous) {
      throw new AppError("User not found.", 404);
    }

    const refused = refusal(previous);

    if (refused) {
      throw refused;
    }

    // An unwritten audit entry would be overwritten by this change.
    if (previous.pendingAudit) {
      if (!(await flushPendingAudit(previous.pendingAudit, requestId))) {
        throw new AppError(
          "An earlier change to this user is not yet audited. Try again later.",
          503,
        );
      }

      continue;
    }

    const timestamp = new Date().toISOString();
    const entry = buildAuditEntry({
      action,
      performedBy,
      previous,
      changes,
      timestamp,
    });

    // The ETag guarantees that `previous` is the state being changed.
    const user = await patchUser(
      previous,
      condition,
      { ...changes, updatedAt: timestamp },
      entry,
    );

    if (!user) {
      continue;
    }

    const auditRecorded = await flushPendingAudit(entry, requestId);

    return { ...toUserDetails(user, catalog), auditRecorded };
  }

  throw new AppError("The user was changed by another request. Try again.", 409);
}

// Only pending users can be activated.
export async function activatePendingUser(
  userId: string,
  access: UserActivation,
  performedBy: string,
  requestId: string,
) {
  const catalog = await loadCatalog();

  return changeUserStatus({
    userId,
    performedBy,
    requestId,
    catalog,
    action: "USER_ACTIVATED",
    condition: STATUS_CONDITIONS.pending,
    changes: { ...access, isActive: true, status: "ACTIVE" },
    refusal: (user) => {
      const status = userStatus(user);

      if (status === "PENDING" && !user.isActive) {
        return accessRefusal(catalog, access);
      }

      return new AppError(
        status === "ACTIVE"
          ? "User is already active."
          : "User is not pending.",
        409,
      );
    },
  });
}

// Access is assigned again, and `roles` is reset so that reactivating never
// restores administrator access.
export async function reactivateDeactivatedUser(
  userId: string,
  access: UserActivation,
  performedBy: string,
  requestId: string,
) {
  const catalog = await loadCatalog();

  return changeUserStatus({
    userId,
    performedBy,
    requestId,
    catalog,
    action: "USER_REACTIVATED",
    condition: STATUS_CONDITIONS.deactivated,
    changes: { ...access, isActive: true, status: "ACTIVE", roles: ["user"] },
    refusal: (user) =>
      userStatus(user) === "DEACTIVATED" && !user.isActive
        ? accessRefusal(catalog, access)
        : new AppError("User is not deactivated.", 409),
  });
}

export async function deactivateActiveUser(
  userId: string,
  performedBy: string,
  requestId: string,
) {
  // Stops an administrator locking themselves (and maybe everyone) out.
  if (userId === performedBy) {
    throw new AppError("You cannot deactivate your own account.", 403);
  }

  return changeUserStatus({
    userId,
    performedBy,
    requestId,
    catalog: await loadCatalog(),
    action: "USER_DEACTIVATED",
    condition: STATUS_CONDITIONS.deactivatable,
    changes: { isActive: false, status: "DEACTIVATED" },
    refusal: (user) => {
      if (userStatus(user) !== "ACTIVE") {
        return new AppError("User is already inactive.", 409);
      }

      return user.roles?.includes("admin")
        ? new AppError("Administrators cannot be deactivated here.", 403)
        : null;
    },
  });
}

// Changes what an active user can read. `status` and `roles` are untouched, so
// administrators may change their own.
export async function updateActiveUserAccess(
  userId: string,
  access: UserActivation,
  performedBy: string,
  requestId: string,
) {
  const catalog = await loadCatalog();

  return changeUserStatus({
    userId,
    performedBy,
    requestId,
    catalog,
    action: "USER_ACCESS_UPDATED",
    condition: STATUS_CONDITIONS.active,
    changes: { ...access },
    refusal: (user) =>
      userStatus(user) === "ACTIVE"
        ? accessRefusal(catalog, access, user)
        : new AppError("User is not active.", 409),
  });
}
