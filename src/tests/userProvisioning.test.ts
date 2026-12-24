import { cosmosError, fakeUsersContainer, userProfile } from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import { usersContainer } from "../config/cosmos";
import { resolveUserContext } from "../services/userContextService";

const identity = { email: "new@example.com", name: "New User" };

afterEach(() => mock.restoreAll());

describe("JIT provisioning", () => {
  it("creates an inactive profile with no access on first login", async () => {
    const db = fakeUsersContainer();

    assert.equal(await resolveUserContext("auth0|new", identity), null);

    const doc = db.documents.get("auth0|new");
    assert.equal(doc.id, "auth0|new");
    assert.equal(doc.userId, "auth0|new");
    assert.equal(doc.email, identity.email);
    assert.equal(doc.name, identity.name);
    assert.equal(doc.businessUnit, "Unassigned");
    assert.equal(doc.isEmployee, false);
    assert.equal(doc.isActive, false);
    assert.deepEqual(doc.roles, ["user"]);
    assert.deepEqual(doc.accessGroups, []);
    assert.equal(doc.createdAt, doc.updatedAt);
  });

  it("does not recreate or overwrite an existing profile", async () => {
    const db = fakeUsersContainer();
    db.add(userProfile("auth0|old", { roles: ["user", "admin"] }));
    const before = structuredClone(db.documents.get("auth0|old"));

    const context = await resolveUserContext("auth0|old", identity);

    assert.deepEqual(context, {
      userId: "auth0|old",
      businessUnit: "Engineering",
      isEmployee: true,
      accessGroups: ["engineering-team"],
      roles: ["user", "admin"],
    });
    assert.equal(db.create.mock.callCount(), 0);
    assert.deepEqual(db.documents.get("auth0|old"), before);
  });

  it("handles concurrent first logins with one document", async () => {
    const db = fakeUsersContainer();

    const results = await Promise.all([
      resolveUserContext("auth0|race", identity),
      resolveUserContext("auth0|race", identity),
    ]);

    assert.deepEqual(results, [null, null]);
    assert.equal(db.create.mock.callCount(), 2); // one of them got 409
    assert.equal(db.documents.size, 1);
  });

  it("treats a profile without roles as a normal user", async () => {
    const db = fakeUsersContainer();
    const { roles, ...legacy } = userProfile("auth0|legacy");
    db.add(legacy);

    const context = await resolveUserContext("auth0|legacy", identity);

    assert.deepEqual(context?.roles, ["user"]);
  });

  it("propagates Cosmos errors from create", async () => {
    fakeUsersContainer();
    mock.method(usersContainer.items, "create", async () => {
      throw cosmosError(503);
    });

    await assert.rejects(resolveUserContext("auth0|x", identity), { code: 503 });
  });

  it("propagates Cosmos errors from read without creating", async () => {
    const db = fakeUsersContainer();
    mock.method(usersContainer, "item", () => ({
      read: async () => {
        throw cosmosError(429);
      },
    }));

    await assert.rejects(resolveUserContext("auth0|x", identity), { code: 429 });
    assert.equal(db.create.mock.callCount(), 0);
  });
});
