import { z } from "zod";

// Strict: only the name can be set. The email comes from the sign-in token.
// Empty restores the name from the sign-in account.
export const updateProfileSchema = z.object({
  body: z
    .object({ name: z.string().trim().max(100, "Name is too long.") })
    .strict(),
  params: z.object({}).strict(),
  query: z.object({}).strict(),
});

export type UpdateProfileBody = z.infer<typeof updateProfileSchema>["body"];
