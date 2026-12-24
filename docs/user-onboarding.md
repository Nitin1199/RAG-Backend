# User registration and activation

## Flow

1. A user signs in with Auth0 and calls any `/api` route.
2. The API verifies the token and checks the `access:rag` permission.
3. If there is no profile in the Cosmos `users` container, one is created: inactive, `businessUnit: "Unassigned"`, no access groups, `roles: ["user"]`.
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
4. Set these two fields, keep the others, and select **Update**:

```json
"roles": ["user", "admin"],
"isActive": true
```

Make sure `businessUnit` is your real business unit, not `Unassigned`.

## Admin API

Both routes need the access token of an active administrator.

### List pending users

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
        "roles": ["user"]
      }
    ],
    "continuationToken": "eyJyYW5nZU1hcHBpbmdzIjpb...Q.x8Fh2k..."
  }
}
```

| Parameter | Meaning |
| --- | --- |
| `limit` | Page size. Default 20. Values above 100 are reduced to 100. |
| `continuationToken` | The token from the previous page. Omit it for the first page. |

For the next page, send the token back unchanged. Stop only when it is `null`: a page can hold fewer than `limit` users, or none, while more remain. A token that was altered returns `400`.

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
| 409 | Already active. This endpoint does not change active users; edit them in Cosmos DB. |

## Audit log

Each activation writes one entry to the `user-audit-logs` container: who did it (`performedBy`), to whom (`targetUserId`), and `previousState` and `newState`.

Create the container before starting the API, or startup fails. Use partition key `/targetUserId`. In Data Explorer, open `rag-learning-db` and select **New Container**. To use another name, set `COSMOS_USER_AUDIT_LOGS_CONTAINER`.

The user update and the audit entry are two separate writes. If the audit write fails, the user is still activated, and the API logs `Audit log write failed after user activation` with the audit ID and request ID. There is no automatic retry beyond the Cosmos SDK's own.

## Tests

```bash
npm test
```

The tests use an in-memory Cosmos fake and locally signed tokens, so they make no live calls.
