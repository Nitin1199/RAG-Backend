import { cosmosError, fakeUsersContainer, userProfile } from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { createAuditLog } from "../repositories/userAuditLogRepository";
import {
  buildAuditEntry,
  flushPendingAudit,
  retryPendingAudits,
} from "../services/auditService";

let db: ReturnType<typeof fakeUsersContainer>;

beforeEach(() => {
  db = fakeUsersContainer();
});

afterEach(() => mock.restoreAll());

const entry = () =>
  buildAuditEntry({
    action: "USER_DEACTIVATED",
    performedBy: "auth0|admin",
    previous: userProfile("auth0|user"),
    changes: { isActive: false, status: "DEACTIVATED" },
    timestamp: "2026-02-01T00:00:00.000Z",
  });

const failWrites = () =>
  db.createAudit.mock.mockImplementation(async () => {
    throw cosmosError(503);
  });

describe("audit repository", () => {
  it("creates the entry as given and passes on errors", async () => {
    const state = {
      isActive: true,
      businessUnit: "Engineering",
      isEmployee: true,
      accessGroups: [],
    };
    const entry = {
      id: "audit-1",
      targetUserId: "auth0|user",
      performedBy: "auth0|admin",
      action: "USER_ACTIVATED" as const,
      previousState: state,
      newState: state,
      timestamp: "2026-02-01T00:00:00.000Z",
    };

    await createAuditLog(entry);
    assert.deepEqual(db.auditLogs, [entry]);

    db.createAudit.mock.mockImplementation(async () => {
      throw cosmosError(409);
    });
    await assert.rejects(createAuditLog(entry), { code: 409 });
  });
});

describe("audit service", () => {
  it("stores only access state, with a unique ID per entry", () => {
    const [first, second] = [entry(), entry()];

    assert.notEqual(first.id, second.id);
    assert.deepEqual(Object.keys(first.newState).sort(), [
      "accessGroups",
      "businessUnit",
      "isActive",
      "isEmployee",
      "roles",
      "status",
    ]);
    assert.doesNotMatch(JSON.stringify(first), /@example\.com/);
  });

  it("keeps a failed entry on the user and writes it on retry", async () => {
    const pendingAudit = entry();
    db.add(userProfile("auth0|user", { pendingAudit }));
    failWrites();

    assert.equal(await flushPendingAudit(pendingAudit), false);
    assert.ok(db.documents.get("auth0|user").pendingAudit);

    db.createAudit.mock.mockImplementation(async (doc: any) => {
      db.auditLogs.push(doc);
      return { resource: doc } as any;
    });

    await retryPendingAudits();

    assert.deepEqual(db.auditLogs, [pendingAudit]);
    assert.equal(db.documents.get("auth0|user").pendingAudit, undefined);
  });

  it("clears an entry that an earlier attempt already wrote", async () => {
    const pendingAudit = entry();
    db.add(userProfile("auth0|user", { pendingAudit }));
    db.createAudit.mock.mockImplementation(async () => {
      throw cosmosError(409);
    });

    assert.equal(await flushPendingAudit(pendingAudit), true);
    assert.equal(db.documents.get("auth0|user").pendingAudit, undefined);
  });
});
