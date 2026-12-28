import "./helpers/testEnv";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, it, mock } from "node:test";

import {
  accessCatalogContainer,
  conversationsContainer,
  cosmosDatabase,
  knowledgeDocumentsContainer,
  messagesContainer,
  userAuditLogsContainer,
  usersContainer,
} from "../config/cosmos";
import { initializeCosmos } from "../config/initializeCosmos";
import { cosmosError } from "./helpers/fakeUsersContainer";

// Every resource except the one under test reads successfully.
function mockOtherReads() {
  for (const resource of [
    cosmosDatabase,
    conversationsContainer,
    messagesContainer,
    usersContainer,
    userAuditLogsContainer,
    accessCatalogContainer,
  ]) {
    mock.method(resource, "read", async () => ({}));
  }
}

describe("knowledge documents container", () => {
  afterEach(() => mock.restoreAll());

  it("uses the configured container name", () => {
    assert.equal(knowledgeDocumentsContainer.id, "knowledge-documents");
  });

  it("requires COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER", () => {
    // Empty rather than deleted, so dotenv does not refill it from .env.
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/config/env.ts"],
      {
        env: { ...process.env, COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER: "" },
        encoding: "utf8",
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /Missing environment variable: COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER/,
    );
  });

  it("is checked at startup", async () => {
    mockOtherReads();
    const read = mock.method(knowledgeDocumentsContainer, "read", async () => ({}));

    await initializeCosmos();

    assert.equal(read.mock.callCount(), 1);
  });

  it("fails startup when missing, without creating it", async () => {
    mockOtherReads();
    mock.method(knowledgeDocumentsContainer, "read", async () => {
      throw cosmosError(404);
    });
    const create = mock.method(cosmosDatabase.containers, "create", async () => ({}));
    const createIfNotExists = mock.method(
      cosmosDatabase.containers,
      "createIfNotExists",
      async () => ({}),
    );

    await assert.rejects(initializeCosmos(), { code: 404 });

    assert.equal(create.mock.callCount(), 0);
    assert.equal(createIfNotExists.mock.callCount(), 0);
  });
});
