
import "dotenv/config";

import { loadIdempotencySecret } from "./idempotency";
import { loadPiiConfig } from "./pii";

function getRequiredEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

export const config = {
  foundryEndpoint: getRequiredEnv("FOUNDRY_ENDPOINT"),
  foundryApiKey: getRequiredEnv("FOUNDRY_API_KEY"),
  foundryDeployment: getRequiredEnv("FOUNDRY_DEPLOYMENT"),
  foundryEmbeddingDeployment: getRequiredEnv("FOUNDRY_EMBEDDING_DEPLOYMENT"),
  azureSearchEndpoint: getRequiredEnv("AZURE_SEARCH_ENDPOINT"),
  azureSearchAdminKey: getRequiredEnv("AZURE_SEARCH_ADMIN_KEY"),
  azureSearchIndex: getRequiredEnv("AZURE_SEARCH_INDEX"),
  openRouterBaseUrl: getRequiredEnv("OPENROUTER_BASE_URL"),
  openRouterApiKey: getRequiredEnv("OPENROUTER_API_KEY"),
  openRouterModel: getRequiredEnv("OPENROUTER_MODEL"),
  llmProvider: getRequiredEnv("LLM_PROVIDER"),
  sematicConfig: getRequiredEnv("AZURE_SEARCH_SEMANTIC"),
  cosmosEndpoint: getRequiredEnv("COSMOS_ENDPOINT"),
  cosmosKey: getRequiredEnv("COSMOS_KEY"),
  cosmosDatabaseId: getRequiredEnv("COSMOS_DATABASE_ID"),
  cosmosConversationsContainer: getRequiredEnv("COSMOS_CONVERSATIONS_CONTAINER"),
  cosmosMessagesContainer: getRequiredEnv("COSMOS_MESSAGES_CONTAINER"),
  cosmosUsersContainer: getRequiredEnv("COSMOS_USERS_CONTAINER"),
  cosmosUserAuditLogsContainer: getRequiredEnv("COSMOS_USER_AUDIT_LOGS_CONTAINER"),
  cosmosAccessCatalogContainer: getRequiredEnv("COSMOS_ACCESS_CATALOG_CONTAINER"),
  cosmosKnowledgeDocumentsContainer: getRequiredEnv("COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER"),
  azureStorageConnectionString: getRequiredEnv("AZURE_STORAGE_CONNECTION_STRING"),
  azureStorageContainerName: getRequiredEnv("AZURE_STORAGE_CONTAINER_NAME"),
  llmMaxOutputTokens: parseInt(getRequiredEnv("LLM_MAX_OUTPUT_TOKENS"), 10) || 1500,
  authDomain: getRequiredEnv("AUTH0_DOMAIN"),
  authAudience: getRequiredEnv("AUTH0_AUDIENCE"),
  documentIntelligenceEndpoint: getRequiredEnv("DOCUMENT_INTELLIGENCE_ENDPOINT"),
  documentIntelligenceKey: getRequiredEnv("DOCUMENT_INTELLIGENCE_KEY"),
  documentIntelligenceModelId:
    process.env.DOCUMENT_INTELLIGENCE_MODEL_ID || "prebuilt-layout",
  pii: loadPiiConfig(process.env),
  idempotencyHmacSecret: loadIdempotencySecret(process.env),
};
