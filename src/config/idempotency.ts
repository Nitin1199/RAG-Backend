import { z } from "zod";

const secretSchema = z.string().trim().min(32);

// The server secret that keys chat request hashes. Errors name the variable and
// never its value.
export function loadIdempotencySecret(
  env: Record<string, string | undefined>,
): string {
  const secret = secretSchema.safeParse(env.IDEMPOTENCY_HMAC_SECRET);

  if (!secret.success) {
    throw new Error(
      "Missing or invalid environment variable: IDEMPOTENCY_HMAC_SECRET (at least 32 characters).",
    );
  }

  return secret.data;
}
