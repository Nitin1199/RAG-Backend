import { cosmosError, fakeUsersContainer, userProfile } from "./helpers/fakeUsersContainer";

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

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
        roles: ["user"],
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

describe("pending user pagination", () => {
  const list = (query = "") =>
    call("GET", `/api/admin/users${query}`, { sub: "auth0|admin" });

  const next = (token: string, limit: number) =>
    list(`?limit=${limit}&continuationToken=${token}`);

  const addPending = (count: number) => {
    for (let i = 1; i <= count; i++) {
      db.add(
        userProfile(`auth0|p${String(i).padStart(3, "0")}`, {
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
    const { id, createdAt, ...entry } = db.auditLogs[0];
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(createdAt, db.documents.get("auth0|pending").updatedAt);
    assert.deepEqual(entry, {
      targetUserId: "auth0|pending",
      performedBy: "auth0|admin",
      action: "USER_ACTIVATED",
      previousState: {
        isActive: false,
        businessUnit: "Unassigned",
        isEmployee: false,
        accessGroups: [],
      },
      newState: { isActive: true, ...activation },
    });
  });

  it("records nothing when nothing changed", async () => {
    await activate("auth0|admin", "auth0|user"); // 409
    await activate("auth0|admin", "auth0|nobody"); // 404
    await activate("auth0|user", "auth0|pending"); // 403

    assert.equal(db.auditLogs.length, 0);
  });

  it("still reports the activation if the audit write fails", async () => {
    db.createAudit.mock.mockImplementation(async () => {
      throw cosmosError(503);
    });

    assert.equal((await activate("auth0|admin", "auth0|pending")).status, 200);
    assert.equal(db.documents.get("auth0|pending").isActive, true);
  });
});
