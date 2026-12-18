# Connect a clan to PB Tracker

Members keep syncing to PB Tracker. Your server gets signed updates for the
players who choose your clan. PB Tracker checks the installation on each sync
and keeps faster personal bests (PBs). The signature identifies PB Tracker as
the sender. It does not prove someone played on a particular game client.

## Set up sharing

Request and manage your clan at https://osrspb.com/clans.
Read the guide at https://osrspb.com/docs/clans. Give us a
public HTTPS endpoint on port 443 that accepts POST directly, without a
redirect. If you start without an endpoint, events appear as `stored` in
your event log.

| What you receive | Who uses it |
| --- | --- |
| Clan code such as `K7QM-2XRA` | Members enter it under **Clan code** in PB Tracker Sync. Anyone with the code can join, so share it within your clan. |
| API key starting with `pbtk_` | Your server sends it as a bearer token to PB Tracker. |
| Signing secret starting with `whsec_` | Your receiver verifies incoming webhook requests locally. |

Keep both credentials on your server. Never put them in browser code, Discord
messages or logs. Never ask players for an install secret or account hash.
Call `POST /api/clan/v1/webhook/test` and verify the test delivery before
handing out the code.

### From a player's sync to your bot

1. A member enters the code. Case, spaces and hyphens do not matter. A
   previously configured bot URL can also enroll a player if PB Tracker has
   verified that URL for your clan. A nonempty code takes priority.
2. PB Tracker authorizes the sync and saves the player's times. The first
   event, `member.joined`, includes the complete current PB list.
3. Later syncs send only new or faster PBs and name changes. Key your records
   by the stable numeric `player.id`. One sync can produce both updates.
4. After the sync finishes, PB Tracker posts each event. Verify the exact
   bytes, record the event durably and reply with a 2xx status within five
   seconds. Do slower work such as posting to Discord after acknowledging.

A player can share with one clan at a time. Clearing the code or entering a
valid code for a different clan ends sharing on the next authorized sync.
Use the same setting on every installation. The latest explicit valid choice
wins. A typo, an unrecognized or retired code, or an older plugin that
omits clan fields leaves sharing in place. Your clan still receives new or
faster PBs and name changes on authorized syncs. A retired code keeps
current members but cannot admit new ones. If you remove a member through the
API, their code cannot re-enroll them and you receive no departure event.

Suspension pauses delivery and event creation. Membership remains in place.
After the suspension ends, reconcile with `GET /api/clan/v1/members`.
Changes during suspension never appear in the event log or as catch-up events.

## Request and event format

The headers below illustrate one POST. The signature is a placeholder.

```http
POST /pb HTTP/1.1
Content-Type: application/json
User-Agent: PBTracker-Webhooks/1.0 (+https://osrspb.com)
webhook-id: 3f0c9a52-7a4e-4f7e-9c1b-0d6a2c1b8e11
webhook-timestamp: 1765649045
webhook-signature: v1,<base64 signature>
```

The body is a JSON envelope. Its UTC timestamp records when the event
occurred. The header timestamp is the Unix time in seconds of this attempt.

```json
{
  "id": "3f0c9a52-7a4e-4f7e-9c1b-0d6a2c1b8e11",
  "type": "pb.updated",
  "schemaVersion": 1,
  "sequence": 1042,
  "timestamp": "2026-12-13T18:04:05.123Z",
  "clan": { "slug": "example-clan" },
  "data": {
    "player": { "id": 61, "displayName": "Maple" },
    "pbs": [
      { "boss": "vorkath", "timeSeconds": 58.2, "recordedAt": "2026-12-13T18:04:05.101Z" }
    ]
  }
}
```

### Examples of the data field

Boss names are lowercase leaderboard keys. Times are in seconds. A join
replaces your snapshot. On a PB update, keep the faster time for each boss.

| Type | Example `data` |
| --- | --- |
| `member.joined` | `{"player":{"id":61,"displayName":"Maple"},"joinedVia":"clan_code","pbs":[{"boss":"vorkath","timeSeconds":61.2,"recordedAt":"2026-12-10T09:15:12.000Z"}]}` |
| `pb.updated` | `{"player":{"id":61,"displayName":"Maple"},"pbs":[{"boss":"vorkath","timeSeconds":58.2,"recordedAt":"2026-12-13T18:04:05.101Z"}]}` |
| `member.renamed` | `{"player":{"id":61,"displayName":"Oak"},"previousDisplayName":"Maple"}` |
| `member.left` | `{"player":{"id":61,"displayName":"Oak"},"reason":"opted_out"}` |
| `pb.reported` | `{"player":{"id":61,"displayName":"Maple"},"validated":false,"pbs":[{"key":"brutus","timeSeconds":5},{"key":"tempoross","timeSeconds":334.2}],"preciseTiming":true}` |
| `webhook.test` | `{"message":"PB Tracker webhook test"}` |

A migrated member has `joinedVia: "legacy_url"`. A switch to another clan
has `reason: "switched_clan"`. Please delete the player's data on
`member.left` or when you remove them. Ignore older updates that arrive
after a departure. Please credit PB Tracker when displaying times and do
not resell member data.

## Verify before parsing

Use a Standard Webhooks library or the Node function below. Pass the values
of `webhook-id`, `webhook-timestamp` and `webhook-signature` as `id`,
`timestamp` and `signature`. Reject missing headers. Preserve whitespace and
the original UTF-8 body. The signature covers `id.timestamp.rawBody` with
HMAC-SHA256 using the base64-decoded secret after the prefix.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

// Returns true when the request really came from PB Tracker and is fresh.
// rawBody must be the exact bytes received (do not re-serialize parsed JSON).
export function verifyPbTrackerWebhook(
  secret: string,                 // "whsec_..."
  headers: { id: string; timestamp: string; signature: string },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${headers.id}.${headers.timestamp}.${rawBody}`)
    .digest();
  return headers.signature.split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

Check the signed id against the envelope id after verification. Keep your
clock synchronized and reject requests more than 300 seconds early or late.
Record processed ids for at least seven days. Acknowledge duplicates with
2xx without repeating their side effects.

### Test vector

Use the following public test values with `nowSeconds = 1614265330`. The
single space in the body matters.

| Input | Value |
| --- | --- |
| Secret | `whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw` |
| Id | `msg_p5jXN8AQM9LWM0D4loKWxJek` |
| Timestamp | `1614265330` |
| Body | `{"test": 2432232314}` |
| Expected signature | `v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=` |

### Raw activity reports (`pb.reported`)

`pb.reported` is opt-in per clan (`raw_activities`, set by PB Tracker) and
needs a webhook URL. It carries the player's activity times that PB Tracker
does not track as PBs, such as `tempoross` or `brutus`, in `pbs`
(`key`, `timeSeconds`) sorted by key. It is sent only when that set changes
for a player, and in full when the player joins. The times are unverified
(`validated: false`) and are exactly what the player's plugin reported, so keep
the fastest time per key. `preciseTiming` is `true` or `false` when the
plugin says so, otherwise `null`. Tracked bosses stay in `member.joined` and
`pb.updated`.

Within one sync, `member.joined` has a lower `sequence` than the `pb.reported`
queued with it, but retries can still reorder delivery. Upsert the player from
`pb.reported`, which carries `player`, instead of assuming a join came first.

PB Tracker does not keep these times. Once a `pb.reported` is delivered or
dead-lettered, its `pbs` become `[]` in the event log and in redelivery. A
batch that expires before delivery is lost until the player's next sync with
untracked times, which sends the full set again.

## Recover from an outage

1. A timeout, connection failure, redirect or other non-2xx response fails an
   attempt. Retries become eligible after 1 minute, 5 minutes, 30 minutes,
   2 hours, 6 hours, 12 hours and 24 hours, each with up to 10% variation.
   Delivery pauses for the whole clan while the endpoint is failing. One
   probe tests recovery. Quiet periods can delay attempts until a later
   sync that queues a webhook, a test or redelivery request, or the daily check.
2. After eight failed attempts, or when any delivery check finds an outstanding
   event at least 72 hours old, its status becomes `dead_letter`. Fix your
   receiver and check `GET /api/clan/v1/me` for delivery health.
3. Recover from the 30-day log with `GET /api/clan/v1/events?after=1041`.
   Alternatively, request signed redelivery with
   `POST /api/clan/v1/events/redeliver` and `{"allDeadLetters":true}`.
   Redelivery clears the pause and restarts attempts. The event id stays
   the same and the signature uses the current secret and a fresh timestamp.
   Secret rotation takes effect immediately.

Delivery is at least once and can arrive out of order. Use `sequence` and
`timestamp` for ordering. Events from the same sync share a `timestamp` and
have no guaranteed relative order. Sequence numbers can have gaps. Keep a separate
cursor for completed log pages so a later webhook cannot hide missed events.

## Seed or reconcile the roster

1. From your server, send `GET /api/clan/v1/members?after=0&limit=100`
   with `Authorization: Bearer <your API key>`.
2. Store each active member by `playerId` and read their full `pbs` array.
   Supply the returned `nextAfter` as `after` until it is null.
3. Use webhooks for live changes. **Do not poll.** Reserve reads for setup
   and occasional reconciliation.

## Server API

Use `https://osrspb.com/api/clan/v1` with the bearer header on every
request. Send JSON bodies with `Content-Type: application/json`. All limits
are per ten minutes. The total is 300 requests per key. Browser access is
unsupported. Responses are JSON and successful requests return 200 unless
listed otherwise.

| Method and path | Limit | Response |
| --- | ---: | --- |
| `GET /me` | Total | `slug`, `name`, `status`, current `code`, `webhookUrl`, `consecutiveFailures`, `retryAfter`, `lastSuccessAt`, `lastFailureAt`, `memberCount`, `pendingEvents`, `deadLetterEvents` |
| `GET /members` | 20 | `members` with `playerId`, `displayName`, `joinedAt`, `joinedVia`, `pbs` and a page-level `nextAfter` |
| `DELETE /members/:playerId` | Total | `{"ok":true}` after removing that active member |
| `GET /events` | 60 | `events` containing the webhook envelopes plus `delivery`, and a page-level `nextAfter` |
| `POST /events/redeliver` | 6 | `{"requeued":1}` with the actual number queued |
| `POST /webhook/test` | 6 | 202 with `{"eventId":"<uuid>"}` |

Both lists start at `after=0` and return rows strictly after the cursor in
ascending order. Members use player ids and default to `limit=50` (1–100).
Events use sequence numbers and default to `limit=100` (1–500). Filter with
`status=all` (default), `pending`, `delivered`, `dead_letter` or `stored`.
Each `delivery` includes `status` (also `in_flight` during an attempt),
`attempts`, `lastAttemptAt`, `lastHttpStatus`, `lastError` and `deliveredAt`.

For redelivery send either `{"allDeadLetters":true}` for the oldest 500 or
`{"eventIds":["3f0c9a52-7a4e-4f7e-9c1b-0d6a2c1b8e11"]}` for up to 500
UUIDs. Only your clan's dead letters are requeued. Other ids are skipped.

Errors include a human-readable `error` and a machine-readable `code`.

| HTTP | Codes |
| --- | --- |
| 400 | `INVALID_QUERY`, `INVALID_BODY` |
| 401 | `UNAUTHORIZED`, including a deleted clan’s key |
| 403 | `CLAN_SUSPENDED` |
| 404 | `MEMBER_NOT_FOUND` |
| 409 | `NO_WEBHOOK_URL` for a test or redelivery |
| 429 | `RATE_LIMITED`, including more than 30 authentication failures per IP in ten minutes |
| 503 | `DISABLED` |

### Compatibility

Ignore new optional fields and acknowledge unknown event types with 2xx.
These additions keep `schemaVersion: 1`. Breaking changes introduce
`schemaVersion: 2` with at least 90 days of continued v1 delivery for
existing v1 clans.

### Sync request fields

`POST /api/sync` accepts these optional fields next to the existing ones. The
contract is add-only: existing fields never change meaning, and requests
without the new fields behave as before.

| Field | Type | Meaning |
| --- | --- | --- |
| `rawPbs` | object of `{key: seconds}`, at most 500 keys | Other timed activities. Only the key names are kept, to learn which activities exist. Times are never stored or shared from this field. Ignored if not an object. |
| `preciseTiming` | boolean | Whether the player's times are precise. Any other value counts as absent. |
| `legacyClanUrl` | string | As before: the clan server URL used to join a clan that has verified it. |
