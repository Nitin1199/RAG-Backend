import {
  cosmosDatabase,
  conversationsContainer,
  messagesContainer,
  usersContainer,
  userAuditLogsContainer,
  accessCatalogContainer,
  knowledgeDocumentsContainer,
} from "./cosmos";

import { logger } from "../utils/logger";

export async function initializeCosmos(): Promise<void> {
  try {
    await cosmosDatabase.read();
    await conversationsContainer.read();
    await messagesContainer.read();
    await usersContainer.read();
    await userAuditLogsContainer.read();
    await accessCatalogContainer.read();
    await knowledgeDocumentsContainer.read();

    logger.info("Cosmos DB connection successful");
  } catch (error) {
    logger.error({ err: error }, "Cosmos DB initialization failed");

    throw error;
  }
}
