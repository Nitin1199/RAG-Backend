// Kept free of configuration and SDK imports, so that offline evaluation can
// use the real filter without loading .env.
import { escapeODataValue } from "./odata";
import type { UserContext } from "../interfaces/userContext";

// --------------------------------------------------
// Build authorization filter
// --------------------------------------------------

export function buildAuthorizationFilter(userContext: UserContext): string {
  if (!userContext.userId?.trim()) {
    throw new Error("User ID is required.");
  }

  if (!userContext.businessUnit?.trim()) {
    throw new Error("User business unit is required.");
  }

  if (!Array.isArray(userContext.accessGroups)) {
    throw new Error("User access groups must be an array.");
  }

  const businessUnit = escapeODataValue(userContext.businessUnit);

  const accessConditions: string[] = ["accessLevel eq 'public'"];

  // Internal documents are available to employees.
  if (userContext.isEmployee) {
    accessConditions.push("accessLevel eq 'internal'");
  }

  // Confidential and restricted documents require
  // membership in at least one assigned access group.
  const groups = [
    ...new Set(
      userContext.accessGroups
        .filter((group) => typeof group === "string")
        .map((group) => group.trim())
        .filter(Boolean),
    ),
  ];

  if (groups.length > 0) {
    const groupConditions = groups
      .map((group) => `g eq '${escapeODataValue(group)}'`)
      .join(" or ");

    const groupFilter = `accessGroups/any(g: ${groupConditions})`;

    accessConditions.push(`(accessLevel eq 'confidential' and ${groupFilter})`);

    accessConditions.push(`(accessLevel eq 'restricted' and ${groupFilter})`);
  }

  const permissionFilter = `(${accessConditions.join(" or ")})`;

  // Business-unit scope is enforced independently
  // of the document's access level.
  return `businessUnit eq '${businessUnit}' and ${permissionFilter}`;
}
