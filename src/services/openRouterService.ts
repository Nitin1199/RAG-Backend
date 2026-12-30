import OpenAI from "openai";
import { config } from "../config/env";
import { logger } from "../utils/logger";
import { describeError } from "../utils/safeError";
import type { ConversationMessage } from "../interfaces/message";
import { RAG_SYSTEM_PROMPT, type Prompt } from "../prompts/ragPrompt";

const client = new OpenAI({
  baseURL: config.openRouterBaseUrl,
  apiKey: config.openRouterApiKey,
  timeout: 90_000,
  maxRetries: 2,
  // Ignores OPENAI_LOG: at "debug" the SDK prints request bodies.
  logLevel: "warn",
});

export interface OpenRouterUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface OpenRouterResponse {
  answer: string;
  model: string;
  usage: OpenRouterUsage | undefined;
  truncated?: boolean;
}

function mapUsage(
  usage: OpenAI.CompletionUsage | undefined,
): OpenRouterUsage | undefined {
  if (!usage) return undefined;

  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
  };
}

export async function contextualizeOpenRouterQuestion(
  question: string,
  history: ConversationMessage[],
  requestId?: string,
): Promise<string> {
  const requestLogger = logger.child({
    requestId,
    provider: "openrouter",
  });

  const conversationHistory = history
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n");

  const response = await client.chat.completions.create({
    model: config.openRouterModel,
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
    max_tokens: 200,
  });

  requestLogger.debug(
    {
      model: response.model,
      usage: mapUsage(response.usage),
    },
    "[LLM] Query contextualization usage",
  );

  const rewrittenQuery = response.choices[0]?.message?.content?.trim();

  if (!rewrittenQuery) {
    requestLogger.warn("Query contextualization returned empty content");

    return question;
  }

  return rewrittenQuery;
}

export async function generateOpenRouterResponse(
  question: string,
  context: string,
  requestId?: string,
  // Replaces the document-grounded prompt.
  prompt?: Prompt,
): Promise<OpenRouterResponse> {
  const requestLogger = logger.child({
    requestId,
    provider: "openrouter",
  });

  requestLogger.debug("Sending RAG request");

  const systemPrompt = prompt?.system ?? RAG_SYSTEM_PROMPT;

  const userPrompt = prompt?.user ?? `
Retrieved Context:
------------------
${context}
------------------

User Question:
${question}

Please answer the question using the retrieved context.
`;

  try {
    const response = await client.chat.completions.create({
      model: config.openRouterModel,
      messages: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: userPrompt,
        },
      ],
      temperature: 0.2,
      max_tokens: config.llmMaxOutputTokens,
    });

    const choice = response.choices[0];

    requestLogger.warn(
      {
        model: response.model,
        finishReason: choice?.finish_reason,
        hasContent: typeof choice?.message?.content === "string",
        contentLength:
          typeof choice?.message?.content === "string"
            ? choice.message.content.length
            : 0,
        usage: mapUsage(response.usage),
      },
      "[LLM] Response diagnostics",
    );

    if (!choice) {
      throw new Error("OpenRouter returned no completion choices");
    }

    const content = choice.message?.content;
    const finishReason = choice.finish_reason;

    const usage = mapUsage(response.usage);

    requestLogger.info(
      {
        model: response.model,
        finishReason,
        promptTokens: usage?.promptTokens,
        completionTokens: usage?.completionTokens,
        totalTokens: usage?.totalTokens,
      },
      "[LLM] Answer generation usage",
    );

    if (finishReason === "length") {
      if (typeof content !== "string" || content.trim().length === 0) {
        throw new Error(
          `OpenRouter response reached the completion token limit. ` +
            `Model: ${response.model}, ` +
            `Completion tokens: ${usage?.completionTokens ?? "unknown"}`,
        );
      }

      requestLogger.warn(
        { model: response.model },
        "Response was truncated because max_tokens was reached",
      );

      // Return the partial response rather than discarding it.
      return {
        answer: content.trim(),
        model: response.model,
        usage,
        truncated: true,
      };
    }

    if (typeof content !== "string" || content.trim().length === 0) {
      throw new Error(
        `OpenRouter returned empty content. Finish reason: ${finishReason}`,
      );
    }

    return {
      answer: content.trim(),
      model: response.model,
      usage,
      truncated: false,
    };
  } catch (error: unknown) {
    requestLogger.error(
      { err: describeError(error) },
      "OpenRouter request failed",
    );

    throw error;
  }
}
