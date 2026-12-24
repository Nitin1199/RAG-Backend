// One-off migration for data written before the status model.
//
//   npm run users:backfill                        report only, writes nothing
//   npm run users:backfill -- --apply             set `status` on users
//   npm run users:backfill -- --audit-timestamps  also copy audit `createdAt`
//                                                 to `timestamp` (with --apply)
//
// Safe to run again. Prints counts only, no user IDs.
import type { Container } from "@azure/cosmos";

import { userAuditLogsContainer, usersContainer } from "../config/cosmos";
import type { UserProfile } from "../interfaces/userProfile";
import { userStatus } from "../utils/userStatus";

const apply = process.argv.includes("--apply");
const auditTimestamps = process.argv.includes("--audit-timestamps");

async function readAll<T>(container: Container, query: string): Promise<T[]> {
  const { resources } = await container.items.query<T>(query).fetchAll();

  return resources as T[];
}

async function backfillStatus() {
  const users = await readAll<UserProfile>(
    usersContainer,
    "SELECT * FROM c WHERE NOT IS_DEFINED(c.status)",
  );
  const counts = { PENDING: 0, ACTIVE: 0, DEACTIVATED: 0, skipped: 0 };

  for (const user of users) {
    const status = userStatus(user);

    if (apply) {
      try {
        // The ETag skips a user changed since the query.
        await usersContainer
          .item(user.userId, user.userId)
          .patch(
            { operations: [{ op: "add", path: "/status", value: status }] },
            { accessCondition: { type: "IfMatch", condition: user._etag! } },
          );
      } catch (error) {
        if ((error as { code?: unknown }).code !== 412) throw error;
        counts.skipped++;
        continue;
      }
    }

    counts[status]++;
  }

  console.log("Users without status:", users.length, counts);
}

async function backfillAuditTimestamps() {
  const entries = await readAll<{
    id: string;
    targetUserId: string;
    createdAt: string;
  }>(
    userAuditLogsContainer,
    "SELECT c.id, c.targetUserId, c.createdAt FROM c WHERE NOT IS_DEFINED(c.timestamp) AND IS_DEFINED(c.createdAt)",
  );

  if (apply) {
    for (const entry of entries) {
      // Adds a field only; `createdAt` is kept.
      await userAuditLogsContainer.item(entry.id, entry.targetUserId).patch({
        operations: [
          { op: "add", path: "/timestamp", value: entry.createdAt },
        ],
      });
    }
  }

  console.log("Audit entries without timestamp:", entries.length);
}

console.log(apply ? "Applying changes." : "Dry run: nothing is written.");
await backfillStatus();

if (auditTimestamps) {
  await backfillAuditTimestamps();
}
