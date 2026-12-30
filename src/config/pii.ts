import { z } from "zod";

const modeSchema = z.enum(["off", "detect", "redact"]);

const credentialsSchema = z.object({
  LANGUAGE_ENDPOINT: z.url({ protocol: /^https$/ }),
  LANGUAGE_KEY: z.string().min(1),
});

export type PiiConfig =
  | { mode: "off" }
  | { mode: "detect" | "redact"; endpoint: string; key: string };

// Errors name the variable and never its value, which may be a secret.
export function loadPiiConfig(
  env: Record<string, string | undefined>,
): PiiConfig {
  const mode = modeSchema.safeParse(env.PII_MODE || "off");

  if (!mode.success) {
    throw new Error("Invalid PII_MODE: expected off, detect or redact.");
  }

  if (mode.data === "off") return { mode: "off" };

  const credentials = credentialsSchema.safeParse(env);

  if (!credentials.success) {
    const names = credentials.error.issues.map((issue) => issue.path[0]);

    throw new Error(
      `Missing or invalid environment variable for PII_MODE=${mode.data}: ${names.join(", ")}`,
    );
  }

  return {
    mode: mode.data,
    endpoint: credentials.data.LANGUAGE_ENDPOINT,
    key: credentials.data.LANGUAGE_KEY,
  };
}
