// Polls for documents to process, one at a time. Several application instances
// may run it: each document is claimed with its ETag before any work.
import { setTimeout as sleep } from "node:timers/promises";

import { documentProcessingConfig } from "../config/documentProcessing";
import {
  findDocumentsToProcess,
  processKnowledgeDocument,
} from "../services/knowledgeDocumentProcessingService";
import { logger } from "../utils/logger";

const BATCH_SIZE = 10;

let worker: { stop: AbortController; done: Promise<void> } | undefined;

const logError = (error: unknown, message: string, documentId?: string) =>
  logger.error(
    { documentId, errorName: error instanceof Error ? error.name : undefined },
    message,
  );

async function poll(signal: AbortSignal) {
  const documentIds = await findDocumentsToProcess(BATCH_SIZE);

  for (const documentId of documentIds) {
    if (signal.aborted) return;

    try {
      await processKnowledgeDocument(documentId, { signal });
    } catch (error) {
      logError(error, "[Worker] Could not process a document", documentId);
    }
  }
}

async function run(signal: AbortSignal, intervalMs: number) {
  while (!signal.aborted) {
    try {
      await poll(signal);
    } catch (error) {
      logError(error, "[Worker] Polling failed");
    }

    // Rejects only when stopping.
    await sleep(intervalMs, undefined, { signal }).catch(() => {});
  }
}

// Returns false if a loop is already running. Does not wait for any work.
export function startKnowledgeDocumentWorker(
  intervalMs = documentProcessingConfig.pollIntervalMs,
): boolean {
  if (worker) return false;

  const stop = new AbortController();

  worker = { stop, done: run(stop.signal, intervalMs) };
  logger.info({ intervalMs }, "[Worker] Document worker started");

  return true;
}

// Resolves once the current document is finished or released.
export async function stopKnowledgeDocumentWorker(): Promise<void> {
  const stopping = worker;

  if (!stopping) return;

  stopping.stop.abort();
  await stopping.done;

  if (worker === stopping) {
    worker = undefined;
    logger.info("[Worker] Document worker stopped");
  }
}
