import { userAuditLogsContainer } from "../config/cosmos";
import type { UserAuditLog } from "../interfaces/userAuditLog";

// Append only: audit entries are never updated or deleted by the application.
export async function createAuditLog(entry: UserAuditLog): Promise<void> {
  await userAuditLogsContainer.items.create(entry);
}
