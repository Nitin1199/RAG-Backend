import { z } from "zod";

import {
  DEFAULT_PENDING_USER_PAGE_SIZE,
  MAX_CONTINUATION_TOKEN_LENGTH,
  MAX_PENDING_USER_PAGE_SIZE,
} from "../config/pagination";

// Characters Cosmos DB does not allow in a document ID.
const userId = z
  .string()
  .min(1, "User ID is required.")
  .max(255, "User ID is too long.")
  .regex(/^[^/\\?#]+$/, "Invalid user ID.");

export const listUsersSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({}).strict(),
  query: z.object({
    status: z
      .enum(
        ["pending", "active", "deactivated"],
        "status must be 'pending', 'active' or 'deactivated'.",
      )
      .default("pending"),

    // Non-numeric or < 1 -> 400. Above the maximum -> clamped to the maximum.
    limit: z.coerce
      .number("limit must be a number.")
      .int("limit must be an integer.")
      .min(1, "limit must be at least 1.")
      .transform((n) => Math.min(n, MAX_PENDING_USER_PAGE_SIZE))
      .default(DEFAULT_PENDING_USER_PAGE_SIZE),

    // Token returned by the previous page.
    continuationToken: z
      .string()
      .min(1, "continuationToken cannot be empty.")
      .max(MAX_CONTINUATION_TOKEN_LENGTH, "continuationToken is too long.")
      .optional(),
  }).strict(),
});

export type ListUsersQuery = z.infer<typeof listUsersSchema>["query"];

export const listAccessOptionsSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({}).strict(),
  query: z.object({}).strict(),
});

// Strict: extra keys such as `roles` or `isActive` are rejected.
export const activateUserSchema = z.object({
  body: z.object({
    businessUnit: z
      .string()
      .trim()
      .min(1, "businessUnit is required.")
      .max(100, "businessUnit is too long.")
      .refine((value) => value !== "Unassigned", "Assign a business unit."),

    isEmployee: z.boolean("isEmployee must be true or false."),

    accessGroups: z
      .array(
        z
          .string()
          .trim()
          .min(1, "Access group cannot be empty.")
          .max(100, "Access group is too long."),
      )
      .max(50, "Too many access groups.")
      .transform((groups) => [...new Set(groups)]),
  }).strict(),
  params: z.object({ userId }).strict(),
  query: z.object({}).strict(),
});

export type ActivateUserBody = z.infer<typeof activateUserSchema>["body"];

// No body fields: `performedBy` comes from the authenticated administrator.
export const deactivateUserSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({ userId }).strict(),
  query: z.object({}).strict(),
});

const catalogType = z
  .enum(["business-units", "access-groups"], "Unknown catalog.")
  .transform((segment) =>
    segment === "business-units"
      ? ("businessUnit" as const)
      : ("accessGroup" as const),
  );

// Same characters as a user ID: Cosmos DB does not allow them.
const entryId = z
  .string()
  .min(1, "ID is required.")
  .max(255, "ID is too long.")
  .regex(/^[^/\\?#]+$/, "Invalid ID.");

const label = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(100, "Name is too long.")
  // Marks users who have not been given a business unit.
  .refine(
    (value) => value.toLowerCase() !== "unassigned",
    "This name is reserved.",
  );

const description = z.string().trim().max(500, "Description is too long.");

export const listCatalogSchema = z.object({
  body: z.object({}).strict(),
  params: z.object({ type: catalogType }).strict(),
  query: z.object({}).strict(),
});

export const createCatalogEntrySchema = z.object({
  body: z.object({ label, description: description.default("") }).strict(),
  params: z.object({ type: catalogType }).strict(),
  query: z.object({}).strict(),
});

export type CreateCatalogEntryBody = z.infer<
  typeof createCatalogEntrySchema
>["body"];

export const updateCatalogEntrySchema = z.object({
  body: z
    .object({
      label: label.exactOptional(),
      description: description.exactOptional(),
      isActive: z.boolean("isActive must be true or false.").exactOptional(),
    })
    .strict()
    .refine((body) => Object.keys(body).length > 0, "Nothing to change."),
  params: z.object({ type: catalogType, id: entryId }).strict(),
  query: z.object({}).strict(),
});

export type UpdateCatalogEntryBody = z.infer<
  typeof updateCatalogEntrySchema
>["body"];

export const deleteCatalogEntrySchema = z.object({
  body: z.object({}).strict(),
  params: z.object({ type: catalogType, id: entryId }).strict(),
  query: z.object({}).strict(),
});
