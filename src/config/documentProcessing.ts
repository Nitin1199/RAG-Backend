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

const staleTimeoutMs = positiveInteger(
  "DOCUMENT_STALE_TIMEOUT_MS",
  15 * 60_000,
);

export const documentProcessingConfig = {
  pollIntervalMs: positiveInteger("DOCUMENT_POLL_INTERVAL_MS", 10_000),
  maxAttempts: positiveInteger("DOCUMENT_MAX_ATTEMPTS", 3),
  // A claim not renewed for this long is taken to belong to a dead worker.
  staleTimeoutMs,
  // Pages analysed per request. The F0 tier stops at 2; raise it on S0.
  maxAnalysisPages: positiveInteger("DOCUMENT_INTELLIGENCE_MAX_PAGES", 2),
  // A cost limit for DOCX, whose size the page limit does not measure.
  maxDocxCharacters: positiveInteger(
    "DOCUMENT_INTELLIGENCE_MAX_DOCX_CHARACTERS",
    60_000,
  ),
  // Well inside the stale timeout, as the claim is not renewed while waiting.
  analysisTimeoutMs: Math.min(5 * 60_000, Math.ceil(staleTimeoutMs / 2)),
};
