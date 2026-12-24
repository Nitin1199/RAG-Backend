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

Set this up **before** new users first sign in. Profiles are never overwritten, so a profile created without these claims keeps empty values. An unverified email is stored as empty.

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

`GET /api/me` returns the signed-in user's own `userId`, `businessUnit`, `isEmployee`, `accessGroups` and `roles`. The frontend uses it to decide what to show. Pending and deactivated users get the same `403` as on every other route.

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

### Activate a user

URL-encode the user ID (`|` becomes `%7C`).

```bash
curl -X PATCH "http://localhost:3000/api/admin/users/auth0%7Cabc123/activate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"businessUnit":"Engineering","isEmployee":true,"accessGroups":["engineering-team"]}'
```

The response holds the updated profile. `businessUnit` must match the value on your indexed documents exactly, including case.

| Status | Meaning |
| --- | --- |
| 200 | Activated |
| 400 | Invalid body, user ID or query. Extra fields such as `roles` are rejected. |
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

## Audit log

Each activation, deactivation or reactivation writes one entry to the `user-audit-logs` container: `id`, `targetUserId`, `performedBy`, `action` (`USER_ACTIVATED`, `USER_DEACTIVATED` or `USER_REACTIVATED`), `previousState`, `newState` and `timestamp`. Failed requests are not recorded.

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
