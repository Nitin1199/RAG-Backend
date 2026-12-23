import {
  contextualizeAzureQuestion,
  generateRagResponse as generateAzureResponse,
} from "./azureFoundryService";
import {
  contextualizeOpenRouterQuestion,
  generateOpenRouterResponse,
} from "./openRouterService";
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
      const response = await generateAzureResponse(question, context);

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
