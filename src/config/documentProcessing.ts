import "dotenv/config";

// Optional settings, unlike those in env.ts: each has a default.
function positiveInteger(name: string, fallback: number): number {
  const value = process.env[name];

  if (!value) return fallback;

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return parsed;
}

export const documentProcessingConfig = {
  pollIntervalMs: positiveInteger("DOCUMENT_POLL_INTERVAL_MS", 10_000),
  maxAttempts: positiveInteger("DOCUMENT_MAX_ATTEMPTS", 3),
  // A claim not renewed for this long is taken to belong to a dead worker.
  staleTimeoutMs: positiveInteger("DOCUMENT_STALE_TIMEOUT_MS", 15 * 60_000),
};
