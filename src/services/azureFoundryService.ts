import OpenAI from "openai";
import { config } from "../config/env";
import { logger } from "../utils/logger";
import type { ConversationMessage } from "./conversationService";
import { RAG_SYSTEM_PROMPT, type Prompt } from "../prompts/ragPrompt";

const client = new OpenAI({
  baseURL: `${config.foundryEndpoint.replace(/\/$/, "")}/openai/v1/`,
  apiKey: config.foundryApiKey,

  timeout: 90_000,
  maxRetries: 2,
  // Ignores OPENAI_LOG: at "debug" the SDK prints request bodies.
  logLevel: "warn",
});

export async function contextualizeAzureQuestion(
  question: string,
  history: ConversationMessage[],
  requestId?: string,
): Promise<string> {
  const conversationHistory = history
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n");

  const response = await client.chat.completions.create({
    model: config.foundryDeployment,
    messages: [
      {
        role: "system",
        content: `
You are a query rewriting assistant for a RAG application.

Rewrite the user's latest question into a standalone search query
using the conversation history.

Rules:
1. Resolve references such as "it", "they", "this", and "that".
2. Preserve the original meaning and intent.
3. Do not answer the question.
4. Do not introduce unsupported information.
5. If the question is already standalone, return it unchanged.
6. Return only the rewritten query, without explanations.
        `.trim(),
      },
      {
        role: "user",
        content: `
Conversation history:
${conversationHistory}

Latest question:
${question}
        `.trim(),
      },
    ],
    temperature: 0,
  });

  const rewrittenQuery = response.choices[0]?.message?.content?.trim();

  if (!rewrittenQuery) {
    logger
      .child({ requestId })
      .warn({ provider: "azure" }, "Query contextualization returned empty content");
    return question;
  }

  return rewrittenQuery;
}

export async function generateRagResponse(
  question: string,
  context: string,
  // Replaces the document-grounded prompt.
  prompt?: Prompt,
) {
  const response = await client.chat.completions.create({
    model: config.foundryDeployment,

    messages: [
      {
        role: "system",
        content: prompt?.system ?? RAG_SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: prompt?.user ?? `
          QUESTION:
            ${question}

          RETRIEVED CONTEXT:
            ${context}

          Answer the question using the provided context.
        `,
      },
    ],

    temperature: 0.2,
    max_tokens: 1500,
  });

  return {
    answer: response.choices[0]?.message?.content ?? "",
    usage: response.usage
      ? {
          promptTokens: response.usage.prompt_tokens,
          completionTokens: response.usage.completion_tokens,
          totalTokens: response.usage.total_tokens,
        }
      : undefined,
    model: response.model,
  };
}
