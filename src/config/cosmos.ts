
import {
  CosmosClient,
  type Container,
  type Database,
} from "@azure/cosmos";
import { config } from "./env";

export const cosmosClient = new CosmosClient({
  endpoint: config.cosmosEndpoint,
  key: config.cosmosKey,
});

export const cosmosDatabase: Database =
  cosmosClient.database(config.cosmosDatabaseId);

export const conversationsContainer: Container =
  cosmosDatabase.container(config.cosmosConversationsContainer);

export const messagesContainer: Container =
  cosmosDatabase.container(config.cosmosMessagesContainer);

export const usersContainer: Container =
  cosmosDatabase.container(config.cosmosUsersContainer);

export const userAuditLogsContainer: Container =
  cosmosDatabase.container(config.cosmosUserAuditLogsContainer);

export const accessCatalogContainer: Container =
  cosmosDatabase.container(config.cosmosAccessCatalogContainer);

export const knowledgeDocumentsContainer: Container =
  cosmosDatabase.container(config.cosmosKnowledgeDocumentsContainer);
