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

  it("does not recreate a profile or overwrite its name and access", async () => {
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
      name: "auth0|old",
      email: "new@example.com",
    });
    assert.equal(db.create.mock.callCount(), 0);
    const after = db.documents.get("auth0|old");
    assert.deepEqual(after, {
      ...before,
      email: identity.email,
      updatedAt: after.updatedAt,
      _etag: after._etag,
    });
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

describe("identity sync", () => {
  const blank = { name: "", email: "" };

  it("fills an empty profile, including a pending user's", async () => {
    const db = fakeUsersContainer();
    db.add(
      userProfile("auth0|p", {
        ...blank,
        businessUnit: "Unassigned",
        isActive: false,
      }),
    );

    assert.equal(await resolveUserContext("auth0|p", identity), null);

    const doc = db.documents.get("auth0|p");
    assert.equal(doc.email, identity.email);
    assert.equal(doc.name, identity.name);
    assert.equal(doc.isActive, false);
  });

  it("writes nothing when unchanged or when claims are missing", async () => {
    const db = fakeUsersContainer();
    const saved = db.add(userProfile("auth0|u", { ...identity }));

    await resolveUserContext("auth0|u", identity);
    const context = await resolveUserContext("auth0|u", blank);

    assert.equal(context?.email, identity.email);
    assert.equal(db.documents.get("auth0|u")._etag, saved._etag);
  });

  it("ignores a name that is an email address", async () => {
    const db = fakeUsersContainer();
    db.add(userProfile("auth0|u", blank));
    const emailAsName = { email: "", name: "someone@example.com" };

    await resolveUserContext("auth0|u", emailAsName);
    await resolveUserContext("auth0|new", emailAsName);

    assert.equal(db.documents.get("auth0|u").name, "");
    assert.equal(db.documents.get("auth0|new").name, "");
  });

  it("lets the user in when the sync write fails", async () => {
    const db = fakeUsersContainer();
    db.add(userProfile("auth0|u", blank));
    mock.method(usersContainer, "item", () => ({
      read: async () => ({
        resource: structuredClone(db.documents.get("auth0|u")),
      }),
      patch: async () => {
        throw cosmosError(503);
      },
    }));

    const context = await resolveUserContext("auth0|u", identity);

    assert.equal(context?.userId, "auth0|u");
    assert.equal(context?.email, "");
  });
});
