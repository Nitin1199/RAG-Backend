// Dummy configuration. Must be imported before anything that loads config/env.
// dotenv does not override variables that are already set, so the tests never
// use the real credentials in .env.
const dummy = "https://test.invalid";

Object.assign(process.env, {
  NODE_ENV: "production",
  LOG_LEVEL: "silent",
  FOUNDRY_ENDPOINT: dummy,
  FOUNDRY_API_KEY: "test",
  FOUNDRY_DEPLOYMENT: "test",
  FOUNDRY_EMBEDDING_DEPLOYMENT: "test",
  AZURE_SEARCH_ENDPOINT: dummy,
  AZURE_SEARCH_ADMIN_KEY: "test",
  AZURE_SEARCH_INDEX: "test",
  AZURE_SEARCH_SEMANTIC: "test",
  OPENROUTER_BASE_URL: dummy,
  OPENROUTER_API_KEY: "test",
  OPENROUTER_MODEL: "test",
  LLM_PROVIDER: "openrouter",
  COSMOS_ENDPOINT: dummy,
  COSMOS_KEY: Buffer.from("test").toString("base64"),
  COSMOS_DATABASE_ID: "test",
  COSMOS_CONVERSATIONS_CONTAINER: "conversations",
  COSMOS_MESSAGES_CONTAINER: "messages",
  COSMOS_USERS_CONTAINER: "users",
  COSMOS_USER_AUDIT_LOGS_CONTAINER: "user-audit-logs",
  COSMOS_ACCESS_CATALOG_CONTAINER: "access-catalog",
  COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER: "knowledge-documents",
  AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=testaccount;AccountKey=${Buffer.from("test-storage-key").toString("base64")};EndpointSuffix=test.invalid`,
  AZURE_STORAGE_CONTAINER_NAME: "knowledge-documents",
  LLM_MAX_OUTPUT_TOKENS: "100",
  AUTH0_DOMAIN: "test.auth0.invalid",
  AUTH0_AUDIENCE: "https://rag-api.test",
  DOCUMENT_INTELLIGENCE_ENDPOINT: dummy,
  DOCUMENT_INTELLIGENCE_KEY: "test",
  // Set even though off, so dotenv does not take them from .env.
  PII_MODE: "off",
  LANGUAGE_ENDPOINT: dummy,
  LANGUAGE_KEY: "test",
  IDEMPOTENCY_HMAC_SECRET: "test-idempotency-secret-0123456789abcdef",
});
