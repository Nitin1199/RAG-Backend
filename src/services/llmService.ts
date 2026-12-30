import {
  contextualizeAzureQuestion,
  generateRagResponse as generateAzureResponse,
} from "./azureFoundryService";
import {
  contextualizeOpenRouterQuestion,
  generateOpenRouterResponse,
} from "./openRouterService";
import {
  CONVERSATION_SYSTEM_PROMPT,
  NO_KNOWLEDGE_ANSWER,
  type Prompt,
} from "../prompts/ragPrompt";
import { config } from "../config/env";
import { logger } from "../utils/logger";
import type { ConversationMessage } from "./conversationService";

export interface LLMResponse {
  answer: string;
  model: string;
  truncated?: boolean;
  durationMs: number;
  usage:
    | {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
      }
    | undefined;
}

type LLMProvider = "azure" | "openrouter";

function getLLMModel(provider: LLMProvider): string {
  return provider === "azure"
    ? config.foundryDeployment
    : config.openRouterModel;
}

function getLLMProvider(): LLMProvider {
  const provider = config.llmProvider?.toLowerCase();

  if (provider === "azure" || provider === "openrouter") {
    return provider;
  }

  throw new Error(
    `Invalid LLM_PROVIDER: ${provider}. Supported providers: azure, openrouter`,
  );
}

export async function contextualizeQuestion(
  question: string,
  history: ConversationMessage[],
  requestId?: string,
): Promise<string> {
  if (history.length === 0) {
    return question;
  }

  const provider = getLLMProvider();

  logger
    .child({ requestId })
    .info(
      { provider, model: getLLMModel(provider) },
      "[LLM] Contextualizing question",
    );

  switch (provider) {
    case "azure":
      return contextualizeAzureQuestion(question, history, requestId);

    case "openrouter":
      return contextualizeOpenRouterQuestion(question, history, requestId);

    default:
      throw new Error(`Unsupported LLM provider: ${provider}`);
  }
}

export async function generateLLMResponse(
  question: string,
  context: string,
  requestId?: string,
  prompt?: Prompt,
): Promise<LLMResponse> {
  const provider = getLLMProvider();
  const requestLogger = logger.child({ requestId });
  const startTime = Date.now();

  requestLogger.info(
    { provider, model: getLLMModel(provider) },
    "[LLM] Provider and model selected",
  );

  let result: Omit<LLMResponse, "durationMs">;

  switch (provider) {
    case "azure": {
      const response = await generateAzureResponse(question, context, prompt);

      result = {
        answer: response.answer,
        model: response.model,
        usage: response.usage,
      };
      break;
    }

    case "openrouter": {
      const response = await generateOpenRouterResponse(
        question,
        context,
        requestId,
        prompt,
      );

      result = {
        answer: response.answer,
        model: response.model,
        usage: response.usage,
        ...(response.truncated !== undefined && {
          truncated: response.truncated,
        }),
      };
      break;
    }

    default:
      throw new Error(`Unsupported LLM provider: ${provider}`);
  }

  const durationMs = Date.now() - startTime;

  requestLogger.info(
    {
      provider,
      model: result.model,
      usage: result.usage,
      durationMs,
    },
    "[LLM] Generation completed",
  );

  return { ...result, durationMs };
}

// Answers from the current message and history alone, without any documents.
export async function generateConversationResponse(
  question: string,
  history: ConversationMessage[],
  requestId?: string,
): Promise<LLMResponse> {
  const conversationHistory = history
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n");

  const response = await generateLLMResponse(question, "", requestId, {
    system: CONVERSATION_SYSTEM_PROMPT,
    user: `
<conversation_history>
${conversationHistory || "No previous conversation."}
</conversation_history>

<current_message>
${question}
</current_message>
    `.trim(),
  });

  // There are no sources to cite, even if the model copies an earlier citation.
  const answer = response.answer.replace(/[ \t]*\[Source:[^\]]*\]/gi, "").trim();

  // The fallback is returned exactly, without any quotes the model put round it.
  const unquoted = answer.replace(/^["'\s]+|["'\s]+$/g, "");

  return {
    ...response,
    answer:
      !answer || unquoted === NO_KNOWLEDGE_ANSWER ? NO_KNOWLEDGE_ANSWER : answer,
  };
}
