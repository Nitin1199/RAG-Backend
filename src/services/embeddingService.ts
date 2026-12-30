
import OpenAI from "openai";
import { config } from "../config/env";
import { logger } from "../utils/logger";

const client = new OpenAI({
  baseURL: `${config.foundryEndpoint.replace(/\/$/, "")}/openai/v1/`,
  apiKey: config.foundryApiKey,
  // Ignores OPENAI_LOG: at "debug" the SDK prints request bodies.
  logLevel: "warn",
});

export async function generateEmbedding(
  text: string,
  requestId?: string
): Promise<number[]> {
  if (!text.trim()) {
    throw new Error("Text cannot be empty");
  }

  const requestLogger = logger.child({ requestId });
  const startTime = Date.now();

  requestLogger.info(
    { model: config.foundryEmbeddingDeployment, textLength: text.length },
    "[Embedding] Generation started"
  );

  const response = await client.embeddings.create({
    model: config.foundryEmbeddingDeployment,
    input: text,
  });

  const embedding = response.data[0]?.embedding ?? [];

  requestLogger.info(
    {
      model: config.foundryEmbeddingDeployment,
      dimensions: embedding.length,
      durationMs: Date.now() - startTime,
    },
    "[Embedding] Generation completed"
  );

  return embedding;
}
