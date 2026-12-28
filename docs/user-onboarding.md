# User registration and activation

## Flow

1. A user signs in with Auth0 and calls any `/api` route.
2. The API verifies the token and checks the `access:rag` permission.
3. If there is no profile in the Cosmos `users` container, one is created: status `PENDING`, inactive, `businessUnit: "Unassigned"`, no access groups, `roles: ["user"]`.
4. The request returns `403` until an administrator activates the user.
5. An administrator lists pending users and activates one, assigning the business unit, employee flag and access groups.
6. The user's next request succeeds.

Roles are read from Cosmos DB on every request. Roles in the token or request are ignored.

## Auth0 setup

**Permission.** New users need `access:rag`, or they get `403` before a profile is created. Assign them a role that has it, by hand or with a Post-Login Action.

**Email and name.** Access tokens do not include these by default. Add them in a Post-Login Action, using your `AUTH0_AUDIENCE` value as the namespace:

```js
exports.onExecutePostLogin = async (event, api) => {
  const namespace = "<your AUTH0_AUDIENCE>";

  api.accessToken.setCustomClaim(`${namespace}/email`, event.user.email);
  api.accessToken.setCustomClaim(`${namespace}/email_verified`, event.user.email_verified);
  api.accessToken.setCustomClaim(`${namespace}/name`, event.user.name);
};
```

Without this, profiles have no email or name. Existing profiles are filled in on the user's next request with a new token, so have them sign out and in. An unverified email is not saved (see [Name and email](#name-and-email)).

## Create the first administrator

This is done by hand. There is no endpoint for it.

1. In the Azure portal, open your Cosmos account, then **Data Explorer**.
2. Open database `rag-learning-db`, container `users`, **Items**.
3. Select your own document (`id` is your Auth0 subject, such as `auth0|...`).
4. Set these three fields, keep the others, and select **Update**:

```json
"roles": ["user", "admin"],
"isActive": true,
"status": "ACTIVE"
```

Make sure `businessUnit` is your real business unit, not `Unassigned`.

## User status

| `status` | Meaning | Allowed change |
| --- | --- | --- |
| `PENDING` | Registered, never approved | Activate |
| `ACTIVE` | Has access | Deactivate (not administrators) |
| `DEACTIVATED` | Access removed | Reactivate |

Access needs `isActive: true` **and** `status` either `ACTIVE` or missing, so editing one field by hand does not grant it.

Profiles from before this field existed have no `status`. They count as `ACTIVE` if `isActive` is `true`, otherwise `PENDING` if `businessUnit` is `Unassigned`, otherwise `DEACTIVATED`. The API handles them as they are. To store the value:

```bash
npm run users:backfill              # report only
npm run users:backfill -- --apply   # write `status`
```

## Current user

`GET /api/me` returns the signed-in user's own `userId`, `businessUnit`, `isEmployee`, `accessGroups` and `roles`, plus `businessUnitLabel` and `accessGroupLabels`. The frontend uses it to decide what to show. Pending and deactivated users get the same `403` as on every other route.

### Name and email

| Field | Source | On each request |
| --- | --- | --- |
| Email | The token's verified `email` claim | Replaces the stored value when it differs. A missing or unverified claim changes nothing. |
| Name | The token's `name` claim, or the user | Fills an empty name only. A name that is an email address is ignored. |

Active users can change their own name with `PATCH /api/me` and `{ "name" }`. An empty name restores Auth0's on the next request. The email cannot be set through the API. Neither field is used to decide access, and changes are not audited.

## Admin API

All routes need the access token of an active administrator.

### List users by status

```bash
curl "http://localhost:3000/api/admin/users?status=pending&limit=20" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "userId": "auth0|abc123",
        "email": "new.user@example.com",
        "name": "New User",
        "businessUnit": "Unassigned",
        "createdAt": "2026-12-24T10:00:00.000Z",
        "isActive": false,
        "status": "PENDING",
        "roles": ["user"]
      }
    ],
    "continuationToken": "eyJyYW5nZU1hcHBpbmdzIjpb...Q.x8Fh2k..."
  }
}
```

| Parameter | Meaning |
| --- | --- |
| `status` | `pending`, `active` or `deactivated`. |
| `limit` | Page size. Default 20. Values above 100 are reduced to 100. |
| `continuationToken` | The token from the previous page, used with the same `status`. Omit it for the first page. |

For the next page, send the token back unchanged. Stop only when it is `null`: a page can hold fewer than `limit` users, or none, while more remain. A token that was altered, or comes from the other list, returns `400`.

`status` is `pending` (the default), `active` or `deactivated`. Results are ordered by registration date, not by deactivation date.

**Paging is not a snapshot.** Each request reads the data as it is at that moment. A user activated before their page is read does not appear. A user already returned stays in your copy after being activated. A user who registers while you page normally appears on a later page, but may be missed until you list again from the start.

The query reads across all partitions, because the container is partitioned by `/userId` and pending users are in many of them.

### List assignable values

```bash
curl "http://localhost:3000/api/admin/access-options" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Returns `businessUnits` and `accessGroups` as `{ "id", "label" }`: the active entries of the access catalog. Activate, reactivate and edit access take the **IDs**, and reject unknown or inactive ones with `400`.

### Activate a user

URL-encode the user ID (`|` becomes `%7C`).

```bash
curl -X PATCH "http://localhost:3000/api/admin/users/auth0%7Cabc123/activate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"businessUnit":"Engineering","isEmployee":true,"accessGroups":["engineering-team"]}'
```

The response holds the updated profile. `businessUnit` and `accessGroups` are catalog IDs.

| Status | Meaning |
| --- | --- |
| 200 | Activated |
| 400 | Invalid body, user ID or query, or an unknown or inactive catalog ID. Extra fields such as `roles` are rejected. |
| 401 | Missing or invalid token |
| 403 | Not an active administrator |
| 404 | No such user |
| 409 | Already active or deactivated, or changed by another request |
| 503 | An earlier change to this user is not yet audited |

### Deactivate a user

```bash
curl -X PATCH "http://localhost:3000/api/admin/users/auth0%7Cabc123/deactivate" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

The request takes no body. The user gets `403` from their next request. Business unit, access groups and roles stay on the profile.

**Administrators cannot be deactivated through the API**, so it can never remove the last one.

To remove an administrator, edit the profile in Data Explorer and set `"isActive": false`, `"status": "DEACTIVATED"` and `"roles": ["user"]`. No audit entry is written.

| Status | Meaning |
| --- | --- |
| 200 | Deactivated |
| 400 | Invalid user ID, or a body or query was sent |
| 401 | Missing or invalid token |
| 403 | Not an active administrator, or the target is yourself or another administrator |
| 404 | No such user |
| 409 | Already inactive, or changed by another request |
| 503 | An earlier change to this user is not yet audited |

### Reactivate a user

```bash
curl -X PATCH "http://localhost:3000/api/admin/users/auth0%7Cabc123/reactivate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"businessUnit":"Engineering","isEmployee":true,"accessGroups":["engineering-team"]}'
```

The body is the same as for activation: access is assigned again. `roles` is reset to `["user"]`, so grant `admin` again by hand if needed. Find the ID with `?status=deactivated`.

| Status | Meaning |
| --- | --- |
| 200 | Reactivated |
| 400 | Invalid body, user ID or query |
| 401 | Missing or invalid token |
| 403 | Not an active administrator |
| 404 | No such user |
| 409 | Not deactivated, or changed by another request |
| 503 | An earlier change to this user is not yet audited |

### Change an active user's access

```bash
curl -X PATCH "http://localhost:3000/api/admin/users/auth0%7Cabc123/access" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"businessUnit":"Engineering","isEmployee":true,"accessGroups":["engineering-team"]}'
```

The body is the same as for activation and replaces the current access. An inactive value the user already holds may be kept. `status` and `roles` do not change, so administrators may edit their own access. A user who is not active returns `409`.

## Access catalog

Business units and access groups are stored in the Cosmos `access-catalog` container and managed under **Units & Groups** in the app.

Each entry has a permanent `id` and an editable `label`. User profiles and indexed documents store the ID, so renaming changes only what people see. Values that existed before the catalog use their original text as ID; new ones get a UUID. Pass IDs, not labels, to `ingestDocument`, which rejects IDs that are not in the catalog.

| Route (under `/api/admin/catalog/:type`, `:type` is `business-units` or `access-groups`) | Purpose |
| --- | --- |
| `GET /` | All entries, including inactive |
| `POST /` with `{ "label", "description?" }` | Create. A name already in use (ignoring case) returns `409` |
| `PATCH /:id` with `{ "label?", "description?", "isActive?" }` | Rename, describe, activate or deactivate |
| `DELETE /:id` | Delete. Returns `409` while active users or indexed chunks use it |

- **Deactivating** stops new assignments. Users who already hold the value keep their access.
- **Delete** is not transactional: a value assigned at the same moment can stay on a profile. With no documents using it, it grants nothing.
- Catalog changes record `createdBy` and `updatedBy` on the entry. They are not written to the audit log.

### First-time setup

Set `COSMOS_ACCESS_CATALOG_CONTAINER=access-catalog` in `.env`, then run:

```bash
npm run catalog:seed              # report only
npm run catalog:seed -- --apply   # create the container and entries
```

This creates the container (partition key `/type`, unique key `/labelKey`) and adds every value found on indexed documents and user profiles. Run it before starting the API, or startup fails.

## Knowledge documents container

The API checks for this container at startup but does not create it, so startup fails if it is missing. Create it in Data Explorer with partition key `/documentId`, then set `COSMOS_KNOWLEDGE_DOCUMENTS_CONTAINER=knowledge-documents` in `.env`; it is required. Nothing reads or writes its items yet.

## Audit log

Each activation, deactivation, reactivation or access change writes one entry to the `user-audit-logs` container: `id`, `targetUserId`, `performedBy`, `action` (`USER_ACTIVATED`, `USER_DEACTIVATED`, `USER_REACTIVATED` or `USER_ACCESS_UPDATED`), `previousState`, `newState` and `timestamp`. Failed requests are not recorded.

Create the container before starting the API, or startup fails. Use partition key `/targetUserId`. In Data Explorer, open `rag-learning-db` and select **New Container**. Set `COSMOS_USER_AUDIT_LOGS_CONTAINER=user-audit-logs` in `.env`; it is required.

The two containers cannot be written in one transaction, so the entry is first saved as `pendingAudit` on the user, in the same patch as the change. It is then copied to the audit log and removed.

If the copy fails, the change stays in place, the response is `200` with `auditRecorded: false`, and the API retries at startup and every 5 minutes. Until it succeeds, further status changes to that user return `503`. To block access urgently in that state, set `"isActive": false` in Data Explorer and leave `pendingAudit` in place.

The oldest entries have `createdAt` instead of `timestamp`. To add `timestamp` to them (`createdAt` is kept):

```bash
npm run users:backfill -- --audit-timestamps           # report only
npm run users:backfill -- --audit-timestamps --apply
```

## Tests

```bash
npm test
```

The tests use an in-memory Cosmos fake and locally signed tokens, so they make no live calls.
