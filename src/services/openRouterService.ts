import OpenAI from "openai";
import { config } from "../config/env";
import type { ConversationMessage } from "./conversationService";
import { RAG_SYSTEM_PROMPT } from "../prompts/ragPrompt";

const client = new OpenAI({
  baseURL: config.openRouterBaseUrl,
  apiKey: config.openRouterApiKey,
  timeout: 60_000,
  maxRetries: 0,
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

function mapUsage(usage: OpenAI.CompletionUsage | undefined): OpenRouterUsage | undefined {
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
): Promise<string> {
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
  });

  const rewrittenQuery = response.choices[0]?.message?.content?.trim();

  if (!rewrittenQuery) {
    console.warn(
      "[OpenRouter] Query contextualization returned empty content.",
    );
    return question;
  }

  return rewrittenQuery;
}

export async function generateOpenRouterResponse(
  question: string,
  context: string,
): Promise<OpenRouterResponse> {
  console.log("[OpenRouter] Sending RAG request...");

  const systemPrompt = RAG_SYSTEM_PROMPT;

  const userPrompt = `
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
      max_tokens: 1500,
    });

    // Log response details for debugging
    console.log(
      "[OpenRouter] Finish reason:",
      response.choices[0]?.finish_reason,
    );
    console.log("[OpenRouter] Response model:", response.model);
    // console.log(
    //   "[OpenRouter] Message:",
    //   JSON.stringify(response.choices[0]?.message, null, 2),
    // );

    const choice = response.choices[0];

    if (!choice) {
      throw new Error("OpenRouter returned no completion choices");
    }

    const content = choice.message?.content;
    const finishReason = choice.finish_reason;

    if (finishReason === "length") {
      if (typeof content === "string" && content.trim().length > 0) {
        console.warn(
          "[OpenRouter] Response was truncated because max_tokens was reached.",
        );

        // Return the partial response rather than discarding it.
        return {
          answer: content.trim(),
          model: response.model,
          usage: mapUsage(response.usage),
          truncated: true,
        };
      }

      throw new Error(
        "OpenRouter response was truncated because the 800-token output limit was reached, and no usable content was returned. Try increasing max_tokens or reducing the prompt/context.",
      );
    }

    if (typeof content !== "string" || content.trim().length === 0) {
      throw new Error(
        `OpenRouter returned empty content. Finish reason: ${finishReason}`,
      );
    }

    const answer = content.trim();

    console.log("OpenRouter generated response successfully!");

    return {
      answer,
      model: response.model,
      usage: mapUsage(response.usage),
    };
  } catch (error: unknown) {
    console.error("[OpenRouter] Request failed:", error);
    throw error;
  }
}
