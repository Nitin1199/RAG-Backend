import { createHmac, timingSafeEqual } from "crypto";

import { config } from "../config/env";
import { AppError } from "./AppError";

// The Cosmos SDK writes values from a cross-partition continuation token into
// the resumed query. Signing the token means clients cannot alter them. The key
// is derived from the Cosmos key, so tokens work across restarts and instances.
const key = createHmac("sha256", config.cosmosKey)
  .update("page-token")
  .digest();

function sign(payload: string): Buffer {
  return createHmac("sha256", key).update(payload).digest();
}

export function sealPageToken(cosmosToken: string): string {
  const payload = Buffer.from(cosmosToken).toString("base64url");

  return `${payload}.${sign(payload).toString("base64url")}`;
}

export function openPageToken(token: string): string {
  const [payload = "", signature = ""] = token.split(".");
  const expected = sign(payload);
  const actual = Buffer.from(signature, "base64url");

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new AppError("Invalid continuation token.", 400);
  }

  return Buffer.from(payload, "base64url").toString();
}
