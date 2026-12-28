import { createHmac, timingSafeEqual } from "crypto";

import type { FeedResponse, QueryIterator } from "@azure/cosmos";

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

// A continuation token only resumes the query it came from. Tokens are sealed
// as `${scope}:${cosmosToken}`.
export function openScopedPageToken(token: string, scope: string): string {
  const opened = openPageToken(token);
  const prefix = `${scope}:`;

  if (!opened.startsWith(prefix)) {
    throw new AppError("Invalid continuation token.", 400);
  }

  return opened.slice(prefix.length);
}

// Cosmos may answer a cross-partition request with no items but more to scan.
// Bounds how many such answers one API call reads through.
const MAX_EMPTY_FETCHES = 10;

export async function fetchNonEmptyPage<T>(
  iterator: QueryIterator<T>,
): Promise<FeedResponse<T>> {
  let response = await iterator.fetchNext();

  for (
    let fetches = 1;
    fetches < MAX_EMPTY_FETCHES &&
    !response.resources?.length &&
    iterator.hasMoreResults();
    fetches++
  ) {
    response = await iterator.fetchNext();
  }

  return response;
}
