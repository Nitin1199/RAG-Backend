import {
  catalogEntry,
  cosmosError,
  fakeUsersContainer,
  userProfile,
} from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { SearchClient } from "@azure/search-documents";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

import app from "../app";
import { config } from "../config/env";

const issuer = `https://${config.authDomain}/`;
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "test", alg: "RS256" };

// Serve the signing key in place of Auth0. Other requests pass through.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) =>
  String(input).startsWith(issuer)
    ? Response.json({ keys: [jwk] })
    : realFetch(input, init);

function token(
  sub: string,
  claims: Record<string, unknown> = {},
  audience = config.authAudience,
) {
  return new SignJWT({ permissions: ["access:rag"], ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keys.privateKey);
}

let server: Server;
let baseUrl: string;
let db: ReturnType<typeof fakeUsersContainer>;

before(() => {
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  db = fakeUsersContainer();
  db.catalog.add(catalogEntry("businessUnit", "Engineering"));
  db.catalog.add(catalogEntry("accessGroup", "engineering-team"));
  db.catalog.add(catalogEntry("accessGroup", "other"));
  db.add(userProfile("auth0|admin", { roles: ["user", "admin"] }));
  db.add(userProfile("auth0|user"));
  db.add(
    userProfile("auth0|pending", {
      businessUnit: "Unassigned",
      isEmployee: false,
      accessGroups: [],
      isActive: false,
    }),
  );
});

afterEach(() => mock.restoreAll());

async function call(
  method: string,
  path: string,
  options: { sub?: string; bearer?: string; body?: unknown } = {},
) {
  const bearer =
    options.bearer ?? (options.sub ? await token(options.sub) : undefined);

  const response = await realFetch(baseUrl + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });

  return { status: response.status, body: (await response.json()) as any };
}

const activation = {
  businessUnit: "Engineering",
  isEmployee: true,
  accessGroups: ["engineering-team"],
};

const activate = (sub: string, target: string, body: unknown = activation) =>
  call("PATCH", `/api/admin/users/${encodeURIComponent(target)}/activate`, {
    sub,
    body,
  });

const deactivate = (sub: string, target: string, body?: unknown) =>
  call("PATCH", `/api/admin/users/${encodeURIComponent(target)}/deactivate`, {
    sub,
    body,
  });

// An empty chat body returns 400 only after authentication has succeeded, so
// no search or LLM call is made.
const chat = (sub: string) => call("POST", "/api/chat", { sub, body: {} });

describe("authentication", () => {
  it("lets an active user through", async () => {
    assert.equal((await chat("auth0|user")).status, 400);
  });

  it("provisions a new user and returns 403", async () => {
    assert.equal((await chat("auth0|brand-new")).status, 403);
    assert.equal(db.documents.get("auth0|brand-new").isActive, false);
  });

  it("returns 403 to an inactive user", async () => {
    assert.equal((await chat("auth0|pending")).status, 403);
  });

  it("returns 401 without a token or with a bad one", async () => {
    assert.equal((await call("GET", "/api/admin/users")).status, 401);

    for (const bearer of [
      "not-a-jwt",
      await token("auth0|admin", {}, "https://other.test"),
    ]) {
      const { status } = await call("GET", "/api/admin/users", { bearer });
      assert.equal(status, 401);
    }
    assert.equal(db.create.mock.callCount(), 0);
  });

  it("returns 403 without access:rag and creates no profile", async () => {
    const bearer = await token("auth0|no-permission", { permissions: [] });

    const { status } = await call("POST", "/api/chat", { bearer, body: {} });

    assert.equal(status, 403);
    assert.equal(db.create.mock.callCount(), 0);
  });

  it("stores only verified identity claims", async () => {
    const ns = config.authAudience;
    const verified = await token("auth0|verified", {
      [`${ns}/email`]: "v@example.com",
      [`${ns}/email_verified`]: true,
      [`${ns}/name`]: "Verified",
    });
    const unverified = await token("auth0|unverified", {
      email: "u@example.com",
      email_verified: false,
    });

    await call("GET", "/api/conversations", { bearer: verified });
    await call("GET", "/api/conversations", { bearer: unverified });

    assert.equal(db.documents.get("auth0|verified").email, "v@example.com");
    assert.equal(db.documents.get("auth0|verified").name, "Verified");
    assert.equal(db.documents.get("auth0|unverified").email, "");
  });
});

describe("administrator authorization", () => {
  it("returns 403 to a normal user, even one claiming admin in the token", async () => {
    const bearer = await token("auth0|user", {
      roles: ["admin"],
      permissions: ["access:rag", "admin"],
    });

    assert.equal((await call("GET", "/api/admin/users", { bearer })).status, 403);
    assert.equal((await activate("auth0|user", "auth0|pending")).status, 403);
    assert.equal(db.documents.get("auth0|pending").isActive, false);
  });

  it("returns 403 to an inactive administrator", async () => {
    db.add(
      userProfile("auth0|old-admin", { roles: ["admin"], isActive: false }),
    );

    const { status } = await call("GET", "/api/admin/users", {
      sub: "auth0|old-admin",
    });

    assert.equal(status, 403);
  });

  it("does not let a pending user activate themselves", async () => {
    const { status } = await activate("auth0|pending", "auth0|pending");

    assert.equal(status, 403);
    assert.equal(db.documents.get("auth0|pending").isActive, false);
  });

  it("does not let a user assign themselves the admin role", async () => {
    const body = { ...activation, roles: ["admin"] };

    assert.equal((await activate("auth0|user", "auth0|user", body)).status, 403);
    assert.deepEqual(db.documents.get("auth0|user").roles, ["user"]);
  });
});

describe("admin activation", () => {
  it("lists pending users without Cosmos metadata", async () => {
    const { status, body } = await call(
      "GET",
      "/api/admin/users?status=pending",
      { sub: "auth0|admin" },
    );

    assert.equal(status, 200);
    assert.deepEqual(body.data.items, [
      {
        userId: "auth0|pending",
        email: "auth0|pending@example.com",
        name: "auth0|pending",
        businessUnit: "Unassigned",
        createdAt: "2026-01-01T00:00:00.000Z",
        isActive: false,
        status: "PENDING",
        roles: ["user"],
        isEmployee: false,
        accessGroups: [],
        businessUnitLabel: "Unassigned",
        accessGroupLabels: [],
      },
    ]);
  });

  it("activates a pending user, who can then use the API", async () => {
    const { status, body } = await activate("auth0|admin", "auth0|pending");

    assert.equal(status, 200);
    assert.equal(body.data.isActive, true);
    assert.equal(body.data.businessUnit, "Engineering");
    assert.equal(body.data.isEmployee, true);
    assert.deepEqual(body.data.accessGroups, ["engineering-team"]);
    assert.deepEqual(body.data.roles, ["user"]);
    assert.equal("_etag" in body.data, false);
    assert.notEqual(body.data.updatedAt, body.data.createdAt);
    assert.deepEqual(db.documents.get("auth0|pending").roles, ["user"]);
    assert.equal((await chat("auth0|pending")).status, 400);
  });

  it("returns 409 for an already active user and changes nothing", async () => {
    const { status } = await activate("auth0|admin", "auth0|user", {
      ...activation,
      accessGroups: ["other"],
    });

    assert.equal(status, 409);
    assert.deepEqual(db.documents.get("auth0|user").accessGroups, [
      "engineering-team",
    ]);
  });

  it("returns 404 for a nonexistent user", async () => {
    assert.equal((await activate("auth0|admin", "auth0|nobody")).status, 404);
  });

  it("returns 400 for invalid payloads", async () => {
    for (const body of [
      {},
      { ...activation, roles: ["admin"] },
      { ...activation, isActive: true },
      { ...activation, isEmployee: "yes" },
      { ...activation, businessUnit: "Unassigned" },
      { ...activation, accessGroups: [""] },
    ]) {
      const { status } = await activate("auth0|admin", "auth0|pending", body);
      assert.equal(status, 400, JSON.stringify(body));
    }

    const list = await call("GET", "/api/admin/users?status=all", {
      sub: "auth0|admin",
    });
    assert.equal(list.status, 400);
    assert.equal(db.documents.get("auth0|pending").isActive, false);
  });
});

describe("admin deactivation", () => {
  it("deactivates a user, who then loses access", async () => {
    assert.equal((await chat("auth0|user")).status, 400);

    const { status, body } = await deactivate("auth0|admin", "auth0|user");

    assert.equal(status, 200);
    assert.equal(body.data.isActive, false);
    assert.equal("_etag" in body.data, false);
    assert.deepEqual(db.documents.get("auth0|user").roles, ["user"]);
    assert.equal((await chat("auth0|user")).status, 403);
  });

  it("returns 409 for an inactive user and 404 for a missing one", async () => {
    assert.equal((await deactivate("auth0|admin", "auth0|pending")).status, 409);
    assert.equal((await deactivate("auth0|admin", "auth0|nobody")).status, 404);
    assert.equal(db.auditLogs.length, 0);
  });

  it("does not let an administrator deactivate themselves", async () => {
    assert.equal((await deactivate("auth0|admin", "auth0|admin")).status, 403);
    assert.equal(db.documents.get("auth0|admin").isActive, true);
    assert.equal(db.auditLogs.length, 0);
  });

  it("returns 403 to a normal user and 401 without a token", async () => {
    assert.equal((await deactivate("auth0|user", "auth0|admin")).status, 403);
    const anonymous = await call(
      "PATCH",
      "/api/admin/users/auth0%7Cuser/deactivate",
    );
    assert.equal(anonymous.status, 401);
    assert.equal(db.auditLogs.length, 0);
  });
});

describe("administrator protection", () => {
  const addAdmin = (id: string) =>
    db.add(userProfile(id, { roles: ["user", "admin"] }));

  it("does not let one administrator deactivate another", async () => {
    addAdmin("auth0|admin2");

    const { status, body } = await deactivate("auth0|admin", "auth0|admin2");

    assert.equal(status, 403);
    assert.equal(body.message, "Administrators cannot be deactivated here.");
    assert.equal(db.documents.get("auth0|admin2").isActive, true);
    assert.equal(db.auditLogs.length, 0);
  });

  it("keeps both when two deactivate each other at once", async () => {
    addAdmin("auth0|admin2");

    const results = await Promise.all([
      deactivate("auth0|admin", "auth0|admin2"),
      deactivate("auth0|admin2", "auth0|admin"),
    ]);

    assert.deepEqual(results.map((r) => r.status), [403, 403]);
    assert.equal(db.documents.get("auth0|admin").isActive, true);
    assert.equal(db.documents.get("auth0|admin2").isActive, true);
  });

  it("can deactivate a profile without roles", async () => {
    const { roles, ...legacy } = userProfile("auth0|legacy");
    db.add(legacy);

    assert.equal((await deactivate("auth0|admin", "auth0|legacy")).status, 200);
  });
});

describe("deactivated users", () => {
  it("are not listed as pending and cannot be activated", async () => {
    await deactivate("auth0|admin", "auth0|user");

    const list = await call("GET", "/api/admin/users", { sub: "auth0|admin" });
    assert.deepEqual(
      list.body.data.items.map((u: any) => u.userId),
      ["auth0|pending"],
    );

    const { status, body } = await activate("auth0|admin", "auth0|user");
    assert.equal(status, 409);
    assert.match(body.message, /not pending/);
    assert.equal(db.documents.get("auth0|user").isActive, false);
    assert.equal(db.auditLogs.length, 1); // the deactivation only
  });
});

describe("reactivation", () => {
  const reactivate = (sub: string, target: string) =>
    call("PATCH", `/api/admin/users/${encodeURIComponent(target)}/reactivate`, {
      sub,
      body: activation,
    });

  it("restores access without restoring the admin role", async () => {
    db.add(
      userProfile("auth0|former", {
        isActive: false,
        status: "DEACTIVATED",
        roles: ["user", "admin"],
      }),
    );

    const { status, body } = await reactivate("auth0|admin", "auth0|former");

    assert.equal(status, 200);
    assert.equal(body.data.status, "ACTIVE");
    assert.deepEqual(body.data.roles, ["user"]);
    assert.equal(db.auditLogs[0].action, "USER_REACTIVATED");
    assert.deepEqual(db.auditLogs[0].previousState.roles, ["user", "admin"]);
    assert.equal((await chat("auth0|former")).status, 400);
  });

  it("accepts only deactivated users, from administrators", async () => {
    assert.equal((await reactivate("auth0|admin", "auth0|pending")).status, 409);
    assert.equal((await reactivate("auth0|admin", "auth0|user")).status, 409);
    assert.equal((await reactivate("auth0|admin", "auth0|nobody")).status, 404);
    assert.equal((await reactivate("auth0|user", "auth0|pending")).status, 403);
    assert.equal(db.auditLogs.length, 0);
  });
});

describe("deactivated user list", () => {
  const list = (query: string) =>
    call("GET", `/api/admin/users${query}`, { sub: "auth0|admin" });
  const ids = (body: any) => body.data.items.map((u: any) => u.userId);

  const off = (id: string, day: number, overrides = {}) =>
    db.add(
      userProfile(id, {
        isActive: false,
        createdAt: `2026-03-0${day}T00:00:00.000Z`,
        ...overrides,
      }),
    );

  it("lists deactivated users only, including older profiles", async () => {
    off("auth0|legacy", 1); // no status, has a business unit
    off("auth0|off", 2, { status: "DEACTIVATED" });
    off("auth0|hand-edited", 3, { status: "ACTIVE" });

    const { status, body } = await list("?status=deactivated");

    assert.equal(status, 200);
    assert.deepEqual(ids(body), [
      "auth0|legacy",
      "auth0|off",
      "auth0|hand-edited",
    ]);
    assert.ok(body.data.items.every((u: any) => u.status === "DEACTIVATED"));
    assert.deepEqual(ids((await list("?status=pending")).body), ["auth0|pending"]);
  });

  it("pages, and rejects a token from the other list", async () => {
    off("auth0|one", 1);
    off("auth0|two", 2);

    const first = await list("?status=deactivated&limit=1");
    const token = first.body.data.continuationToken;
    const second = await list(
      `?status=deactivated&limit=1&continuationToken=${token}`,
    );

    assert.deepEqual(ids(second.body), ["auth0|two"]);
    assert.equal((await list(`?continuationToken=${token}`)).status, 400);
  });
});

describe("status model", () => {
  it("denies access when status and isActive disagree", async () => {
    db.add(userProfile("auth0|a", { status: "DEACTIVATED" }));
    db.add(userProfile("auth0|b", { status: "PENDING" }));
    db.add(userProfile("auth0|c", { isActive: "false" as never }));

    for (const sub of ["auth0|a", "auth0|b", "auth0|c"]) {
      assert.equal((await chat(sub)).status, 403, sub);
    }
  });

  it("blocks another change while an audit entry is unwritten", async () => {
    db.createAudit.mock.mockImplementation(async () => {
      throw cosmosError(503);
    });
    await activate("auth0|admin", "auth0|pending");
    const saved = db.documents.get("auth0|pending").pendingAudit;

    const { status } = await deactivate("auth0|admin", "auth0|pending");

    assert.equal(status, 503);
    assert.equal(db.documents.get("auth0|pending").isActive, true);
    assert.deepEqual(db.documents.get("auth0|pending").pendingAudit, saved);
  });

  it("records one entry when two requests deactivate the same user", async () => {
    const results = await Promise.all([
      deactivate("auth0|admin", "auth0|user"),
      deactivate("auth0|admin", "auth0|user"),
    ]);

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(db.auditLogs.length, 1);
  });
});

describe("pending user pagination", () => {
  const list = (query = "") =>
    call("GET", `/api/admin/users${query}`, { sub: "auth0|admin" });

  const next = (token: string, limit: number) =>
    list(`?limit=${limit}&continuationToken=${token}`);

  const addPending = (count: number) => {
    for (let i = 1; i <= count; i++) {
      db.add(
        userProfile(`auth0|p${String(i).padStart(3, "0")}`, {
          businessUnit: "Unassigned",
          isActive: false,
          createdAt: `2026-02-01T00:00:00.${String(i).padStart(3, "0")}Z`,
        }),
      );
    }
  };

  const ids = (body: any) => body.data.items.map((u: any) => u.userId);

  it("defaults to 20 and clamps to 100", async () => {
    addPending(120);

    assert.equal((await list()).body.data.items.length, 20);
    assert.equal((await list("?limit=500")).body.data.items.length, 100);
  });

  it("walks all pending users and ends with a null token", async () => {
    addPending(4); // plus auth0|pending

    const seen: string[] = [];
    let token: string | null = null;
    do {
      const response: Awaited<ReturnType<typeof list>> = token
        ? await next(token, 2)
        : await list("?limit=2");
      const { body } = response;
      seen.push(...ids(body));
      token = body.data.continuationToken;
    } while (token);

    assert.deepEqual(seen, [
      "auth0|pending",
      "auth0|p001",
      "auth0|p002",
      "auth0|p003",
      "auth0|p004",
    ]);
    assert.equal(db.query.mock.calls[0]?.arguments[1]?.enableQueryControl, true);
  });

  it("does not skip users when earlier ones are activated between pages", async () => {
    addPending(3);

    const first = await list("?limit=2");
    for (const id of ids(first.body)) {
      await activate("auth0|admin", id);
    }
    const second = await next(first.body.data.continuationToken, 2);

    assert.deepEqual(ids(second.body), ["auth0|p002", "auth0|p003"]);
    assert.equal(second.body.data.continuationToken, null);
  });

  it("returns 400 for a bad limit or token", async () => {
    addPending(2);
    const token: string = (await list("?limit=1")).body.data.continuationToken;
    const forged = Buffer.from("forged").toString("base64url");

    for (const query of [
      "?limit=0",
      "?limit=abc",
      "?limit=1.5",
      "?continuationToken=",
      "?continuationToken=garbage",
      `?continuationToken=${forged}.${token.split(".")[1]}`,
    ]) {
      assert.equal((await list(query)).status, 400, query);
    }
  });
});

describe("audit log", () => {
  it("records who activated a user, with the state before and after", async () => {
    await activate("auth0|admin", "auth0|pending");

    assert.equal(db.auditLogs.length, 1);
    const { id, timestamp, ...entry } = db.auditLogs[0];
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(timestamp, db.documents.get("auth0|pending").updatedAt);
    assert.deepEqual(entry, {
      targetUserId: "auth0|pending",
      performedBy: "auth0|admin",
      action: "USER_ACTIVATED",
      previousState: {
        isActive: false,
        status: "PENDING",
        roles: ["user"],
        businessUnit: "Unassigned",
        isEmployee: false,
        accessGroups: [],
      },
      newState: {
        isActive: true,
        status: "ACTIVE",
        roles: ["user"],
        ...activation,
      },
    });
  });

  it("records nothing when nothing changed", async () => {
    await activate("auth0|admin", "auth0|user"); // 409
    await activate("auth0|admin", "auth0|nobody"); // 404
    await activate("auth0|user", "auth0|pending"); // 403

    assert.equal(db.auditLogs.length, 0);
  });

  it("records who deactivated a user, with the state before and after", async () => {
    const { status, body } = await deactivate("auth0|admin", "auth0|user");

    assert.equal(status, 200);
    assert.equal(body.data.auditRecorded, true);
    assert.equal(db.auditLogs.length, 1);
    const { id, timestamp, ...entry } = db.auditLogs[0];
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(timestamp, db.documents.get("auth0|user").updatedAt);
    const access = {
      businessUnit: "Engineering",
      isEmployee: true,
      accessGroups: ["engineering-team"],
    };
    assert.deepEqual(entry, {
      targetUserId: "auth0|user",
      performedBy: "auth0|admin",
      action: "USER_DEACTIVATED",
      previousState: { isActive: true, status: "ACTIVE", roles: ["user"], ...access },
      newState: {
        isActive: false,
        status: "DEACTIVATED",
        roles: ["user"],
        ...access,
      },
    });
  });

  it("rejects performedBy in the request body", async () => {
    const forged = { performedBy: "auth0|someone-else" };

    const on = await activate("auth0|admin", "auth0|pending", {
      ...activation,
      ...forged,
    });
    const off = await deactivate("auth0|admin", "auth0|user", forged);

    assert.equal(on.status, 400);
    assert.equal(off.status, 400);
    assert.equal(db.auditLogs.length, 0);
  });

  it("reports a failed audit write without undoing the change", async () => {
    db.createAudit.mock.mockImplementation(async () => {
      throw cosmosError(503);
    });

    const on = await activate("auth0|admin", "auth0|pending");
    const off = await deactivate("auth0|admin", "auth0|user");

    for (const { status, body } of [on, off]) {
      assert.equal(status, 200);
      assert.equal(body.data.auditRecorded, false);
    }
    assert.equal(db.documents.get("auth0|pending").isActive, true);
    assert.equal(db.documents.get("auth0|user").isActive, false);
  });
});

describe("GET /api/me", () => {
  it("returns only the caller's own authorization attributes", async () => {
    const { status, body } = await call("GET", "/api/me", { sub: "auth0|admin" });

    assert.equal(status, 200);
    assert.deepEqual(body.data, {
      userId: "auth0|admin",
      businessUnit: "Engineering",
      isEmployee: true,
      accessGroups: ["engineering-team"],
      roles: ["user", "admin"],
      profile: { name: "auth0|admin", email: "auth0|admin@example.com" },
      businessUnitLabel: "Engineering",
      accessGroupLabels: ["engineering-team"],
    });
  });

  it("rejects missing tokens and users who are not active", async () => {
    assert.equal((await call("GET", "/api/me")).status, 401);
    assert.equal(
      (await call("GET", "/api/me", { sub: "auth0|pending" })).status,
      403,
    );
  });
});

describe("GET /api/admin/users?status=active", () => {
  const list = (query: string, sub = "auth0|admin") =>
    call("GET", `/api/admin/users${query}`, { sub });

  it("lists only active users, including profiles without a status", async () => {
    db.add(userProfile("auth0|explicit", { status: "ACTIVE" }));
    db.add(userProfile("auth0|gone", { isActive: false, status: "DEACTIVATED" }));

    const { status, body } = await list("?status=active");

    assert.equal(status, 200);
    assert.deepEqual(
      body.data.items.map((user: { userId: string }) => user.userId).sort(),
      ["auth0|admin", "auth0|explicit", "auth0|user"],
    );
  });

  it("rejects a token from another list, and non-administrators", async () => {
    const first = await list("?status=active&limit=1");
    const token = encodeURIComponent(first.body.data.continuationToken);

    assert.equal(
      (await list(`?status=pending&continuationToken=${token}`)).status,
      400,
    );
    assert.equal((await list("?status=active", "auth0|user")).status, 403);
  });
});

const asAdmin = (method: string, path: string, body?: unknown) =>
  call(method, `/api/admin${path}`, { sub: "auth0|admin", body });

// Answers the chunk count that deletion asks Azure AI Search for.
const stubChunkCount = (count: number) =>
  mock.method(SearchClient.prototype, "search", async () => ({ count }));

// A 204 has no body, so this does not go through `call`.
const remove = async (path: string) =>
  (
    await realFetch(`${baseUrl}/api/admin${path}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${await token("auth0|admin")}` },
    })
  ).status;

describe("GET /api/admin/access-options", () => {
  it("returns active catalog entries, sorted by label", async () => {
    db.catalog.add(
      catalogEntry("businessUnit", "id-2", { label: "Accounts" }),
    );
    db.catalog.add(
      catalogEntry("businessUnit", "Legacy", { isActive: false }),
    );

    const { status, body } = await asAdmin("GET", "/access-options");

    assert.equal(status, 200);
    assert.deepEqual(body.data, {
      businessUnits: [
        { id: "id-2", label: "Accounts" },
        { id: "Engineering", label: "Engineering" },
      ],
      accessGroups: [
        { id: "engineering-team", label: "engineering-team" },
        { id: "other", label: "other" },
      ],
    });
  });

  it("rejects anyone but an administrator, and query parameters", async () => {
    const get = (sub?: string, query = "") =>
      call("GET", `/api/admin/access-options${query}`, sub ? { sub } : {});

    assert.equal((await get()).status, 401);
    assert.equal((await get("auth0|user")).status, 403);
    assert.equal((await get("auth0|admin", "?x=1")).status, 400);
  });
});

describe("access catalog", () => {
  const groups = "/catalog/access-groups";

  it("creates, lists, renames and deactivates under a permanent ID", async () => {
    const created = await asAdmin("POST", groups, { label: " Finance " });
    assert.equal(created.status, 201);
    const { id, label } = created.body.data;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(label, "Finance");

    const updated = await asAdmin("PATCH", `${groups}/${id}`, {
      label: "Accounts",
      isActive: false,
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.id, id);

    const { body } = await asAdmin("GET", groups);
    const listed = body.data.items.find((e: any) => e.id === id);
    assert.equal(listed.label, "Accounts");
    assert.equal(listed.isActive, false);
    assert.equal("labelKey" in listed, false);
    assert.equal("_etag" in listed, false);
  });

  it("refuses duplicate names, ignoring case, and reserved ones", async () => {
    const duplicate = await asAdmin("POST", groups, { label: "OTHER" });
    const renamed = await asAdmin("PATCH", `${groups}/other`, {
      label: "Engineering-Team",
    });

    assert.equal(duplicate.status, 409);
    assert.equal(renamed.status, 409);
    assert.equal(db.catalog.get("accessGroup", "other").label, "other");
    assert.equal(
      (await asAdmin("POST", groups, { label: "unassigned" })).status,
      400,
    );
  });

  it("rejects bad requests and unknown entries", async () => {
    for (const [method, path, body] of [
      ["GET", "/catalog/roles"],
      ["POST", groups, { label: "" }],
      ["POST", groups, { label: "x", id: "chosen" }],
      ["PATCH", `${groups}/other`, {}],
      ["PATCH", `${groups}/other`, { type: "businessUnit" }],
    ] as const) {
      const { status } = await asAdmin(method, path, body);
      assert.equal(status, 400, `${method} ${path} ${JSON.stringify(body)}`);
    }

    const missing = await asAdmin("PATCH", `${groups}/nope`, { label: "x" });
    assert.equal(missing.status, 404);
  });

  it("is for administrators only", async () => {
    for (const [method, path, body] of [
      ["GET", groups],
      ["POST", groups, { label: "x" }],
      ["PATCH", `${groups}/other`, { label: "x" }],
      ["DELETE", `${groups}/other`],
    ] as const) {
      const { status } = await call(method, `/api/admin${path}`, {
        sub: "auth0|user",
        body,
      });
      assert.equal(status, 403, method);
    }
    assert.equal(db.catalog.get("accessGroup", "other").label, "other");
  });

  it("deletes an unused entry", async () => {
    const search = stubChunkCount(0);

    assert.equal(await remove(`${groups}/other`), 204);
    assert.equal(db.catalog.get("accessGroup", "other"), undefined);
    assert.deepEqual((search.mock.calls[0]!.arguments as unknown[])[1], {
      top: 0,
      includeTotalCount: true,
      filter: "accessGroups/any(g: g eq 'other')",
    });
  });

  it("refuses to delete an entry held by an active user", async () => {
    stubChunkCount(0);

    for (const path of [
      "/catalog/business-units/Engineering",
      `${groups}/engineering-team`,
    ]) {
      const { status, body } = await asAdmin("DELETE", path);
      assert.equal(status, 409, path);
      assert.match(body.message, /2 active user\(s\), 0 knowledge document\(s\) and 0 indexed/);
    }
  });

  it("refuses to delete an entry used by indexed documents", async () => {
    stubChunkCount(3);

    const { status, body } = await asAdmin("DELETE", `${groups}/other`);

    assert.equal(status, 409);
    assert.match(body.message, /3 indexed chunk/);
    assert.ok(db.catalog.get("accessGroup", "other"));
  });

  const referencing = (status: string) => ({
    documentId: "doc-1",
    status,
    businessUnit: "unit",
    accessGroups: ["other"],
    createdAt: "2026-01-01T00:00:00.000Z",
  });

  for (const status of [
    "PENDING",
    "PROCESSING",
    "INDEXED",
    "FAILED",
    "DELETING",
  ]) {
    it(`refuses to delete values used by a ${status} document`, async () => {
      stubChunkCount(0);
      db.catalog.add(catalogEntry("businessUnit", "unit"));
      db.knowledgeDocuments.add(referencing(status));

      for (const path of ["/catalog/business-units/unit", `${groups}/other`]) {
        const { status: code, body } = await asAdmin("DELETE", path);
        assert.equal(code, 409, path);
        assert.match(body.message, /1 knowledge document\(s\)/);
      }

      assert.ok(db.catalog.get("businessUnit", "unit"));
      assert.ok(db.catalog.get("accessGroup", "other"));
    });
  }

  it("ignores deleted documents and documents using other values", async () => {
    stubChunkCount(0);
    db.catalog.add(catalogEntry("businessUnit", "unit"));
    db.knowledgeDocuments.add(referencing("DELETED"));
    db.knowledgeDocuments.add({
      ...referencing("INDEXED"),
      documentId: "doc-2",
      businessUnit: "Engineering",
      accessGroups: ["engineering-team"],
    });

    assert.equal(await remove("/catalog/business-units/unit"), 204);
    assert.equal(await remove(`${groups}/other`), 204);
  });
});

describe("assigning catalog values", () => {
  it("refuses unknown and inactive values", async () => {
    db.catalog.add(catalogEntry("accessGroup", "old", { isActive: false }));

    for (const change of [
      { businessUnit: "Nowhere" },
      { accessGroups: ["nope"] },
      { accessGroups: ["old"] },
    ]) {
      const { status } = await activate("auth0|admin", "auth0|pending", {
        ...activation,
        ...change,
      });
      assert.equal(status, 400, JSON.stringify(change));
    }
    assert.equal(db.documents.get("auth0|pending").isActive, false);
    assert.equal(db.auditLogs.length, 0);
  });

  it("shows the current label, while the user keeps the ID", async () => {
    await asAdmin("PATCH", "/catalog/business-units/Engineering", {
      label: "Platform",
    });

    const { body } = await call("GET", "/api/me", { sub: "auth0|user" });

    assert.equal(body.data.businessUnit, "Engineering");
    assert.equal(body.data.businessUnitLabel, "Platform");
  });
});

describe("editing an active user's access", () => {
  const edit = (target: string, body: unknown, sub = "auth0|admin") =>
    call("PATCH", `/api/admin/users/${encodeURIComponent(target)}/access`, {
      sub,
      body,
    });
  const access = { ...activation, accessGroups: ["other"] };

  it("changes access only, and audits it", async () => {
    const { status, body } = await edit("auth0|user", access);

    assert.equal(status, 200);
    assert.deepEqual(body.data.accessGroups, ["other"]);
    assert.deepEqual(body.data.roles, ["user"]);
    assert.equal(body.data.status, "ACTIVE");
    assert.equal(db.auditLogs[0].action, "USER_ACCESS_UPDATED");
    assert.deepEqual(db.auditLogs[0].previousState.accessGroups, [
      "engineering-team",
    ]);
  });

  it("lets a user keep an inactive value they already hold", async () => {
    db.catalog.add(
      catalogEntry("accessGroup", "engineering-team", { isActive: false }),
    );

    const kept = await edit("auth0|user", {
      ...activation,
      accessGroups: ["engineering-team", "other"],
    });

    assert.equal(kept.status, 200);
  });

  it("refuses unknown values, inactive users and non-administrators", async () => {
    const unknown = await edit("auth0|user", {
      ...activation,
      accessGroups: ["nope"],
    });

    assert.equal(unknown.status, 400);
    assert.equal((await edit("auth0|pending", access)).status, 409);
    assert.equal((await edit("auth0|user", access, "auth0|user")).status, 403);
    assert.equal(db.auditLogs.length, 0);
  });
});

describe("PATCH /api/me", () => {
  const save = (body: unknown, sub = "auth0|user") =>
    call("PATCH", "/api/me", { sub, body });

  it("changes only the caller's own name", async () => {
    const { status, body } = await save({ name: " Asha " });

    assert.equal(status, 200);
    assert.deepEqual(body.data, { name: "Asha" });
    const saved = db.documents.get("auth0|user");
    assert.equal(saved.name, "Asha");
    assert.equal(saved.email, "auth0|user@example.com");
    assert.equal(db.documents.get("auth0|admin").name, "auth0|admin");
  });

  it("allows clearing, and rejects the email and other fields", async () => {
    assert.equal((await save({ name: "" })).status, 200);

    for (const body of [
      {},
      { name: "x", email: "someone@example.com" },
      { name: "x", roles: ["admin"] },
      { name: "x".repeat(101) },
    ]) {
      assert.equal((await save(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(
      db.documents.get("auth0|user").email,
      "auth0|user@example.com",
    );
  });

  it("is refused to a user who is not active", async () => {
    const { status } = await save({ name: "x" }, "auth0|pending");

    assert.equal(status, 403);
    assert.equal(db.documents.get("auth0|pending").name, "auth0|pending");
  });
});
