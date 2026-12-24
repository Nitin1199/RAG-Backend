import {
  cosmosDatabase,
  conversationsContainer,
  messagesContainer,
  usersContainer,
} from "./cosmos";

import { logger } from "../utils/logger";

export async function initializeCosmos(): Promise<void> {
  try {
    await cosmosDatabase.read();
    await conversationsContainer.read();
    await messagesContainer.read();
    await usersContainer.read();

    logger.info("Cosmos DB connection successful");
  } catch (error) {
    logger.error({ err: error }, "Cosmos DB initialization failed");

    throw error;
  }
}
