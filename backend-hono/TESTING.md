# Backend database environments

The backend uses two branches in the isolated `dry-tooth` Neon project. Neither
branch is production and no production rows are copied into either one.

## Destructive test branch

`.env.test` targets the `test` branch. Vitest deletes all application rows
between tests, so this branch must never contain persistent fixture data.

```bash
cp .env.test.example .env.test
npm run db:migrate:test
npm test
```

Both commands verify Neon's server-reported project and branch IDs before doing
work. CI supplies the same fixed IDs alongside the `DATABASE_URL_TEST` secret.
If that secret is ever changed to a different branch, CI fails closed.

## Install recovery workflow

Install-secret mismatches no longer have to be diagnosed from a bare 409. The
sync is quarantined as a recovery candidate, its PB continuity is measured
against the canonical player, and the response includes a non-secret recovery
ID. The canonical install credential and PB rows remain unchanged until an
operator explicitly promotes the candidate.

`recovery:<id>` support messages are unauthenticated: anyone can post one, and
the admin card shows only messages sent at or after the candidate was first seen.
Matching PBs never produce a green recommendation because stored PBs are public.

Run the focused end-to-end integration coverage against the destructive test
branch:

```bash
npm run db:migrate:test
npm test -- test/install-recovery.test.ts
```

For manual local API testing, start the backend with the guarded test target:

```bash
npm run dev:test
```

Send one synthetic sync to create the player, then send the same account hash
with a different install secret to create a candidate:

```bash
curl -X POST http://localhost:3000/api/sync \
  -H 'Content-Type: application/json' \
  -d '{"accountHash":"local-recovery-demo","displayName":"0xSteph Recovery","installSecret":"local-incumbent-secret-0001","pbs":{"Zulrah":80,"Vorkath":70}}'

curl -X POST http://localhost:3000/api/sync \
  -H 'Content-Type: application/json' \
  -d '{"accountHash":"local-recovery-demo","displayName":"0xSteph Recovery","installSecret":"local-candidate-secret-0002","pbs":{"Zulrah":75,"Vorkath":70,"Araxxor":100}}'
```

Never use a real player or production credential in the destructive test
database. Inspect only safe candidate metadata (the command never prints
credential hashes or PB payloads). Promotion output likewise reports only the
number of changed PBs, not their names or times:

```bash
npm run recovery:test -- list
```

Promote a pending candidate or reject a pending/contested candidate with an
explicit actor and optional reason:

```bash
npm run recovery:test -- promote 123 0xSteph local-recovery-test
npm run recovery:test -- reject 124 0xSteph competing-install
```

Promotion is atomic and compare-and-swap protected: it succeeds only while the
player still has the incumbent credential captured with the candidate. It then
replays the quarantined PBs using the normal faster-only rule. A contested
candidate cannot be promoted by this first implementation; it can only be
rejected pending a future explicit contested-recovery policy.

Candidates remain non-promotable while replay invalidation is being confirmed.
Each credential epoch stores at most five active candidates, and candidate
records expire after 90 days through opportunistic cleanup.

### Protected admin interface

Set `RECOVERY_ADMIN_PASSWORD` in the ignored environment file for the target.
The username is always `admin`. Use a strong password of at least 12
characters; the checked-in `replace-with-...` placeholder deliberately fails
closed. For example, generate a value locally with `openssl rand -base64 24`
and place it in `.env.test`.

Start the guarded backend and open the interface:

```bash
npm run dev:test
open http://localhost:3000/api/admin/recovery
```

The HTML shell contains no recovery data. A successful login creates an
eight-hour, signed, HttpOnly, SameSite=Strict session cookie; the password is
not stored in the browser or database. Admin responses disable caching and
CORS. Only safe continuity counts, timestamps, statuses, and decision events
are returned; credential hashes and quarantined PB payloads are never exposed.
Web decisions are recorded as the authenticated `admin` principal; the caller
cannot supply a different audit identity.

Production requires a separate strong `RECOVERY_ADMIN_PASSWORD` in the backend
deployment environment. Never reuse a test/staging password, place it in a URL,
commit it, or send it in plugin traffic. Changing the password invalidates all
existing admin sessions.

### Full seeded-staging recovery verification

The guarded E2E harness runs the entire operator recovery sequence through the
real Hono sync route using the exact synthetic account `0xSteph Recovery E2E`:

1. the incumbent credential creates the player and is accepted;
2. a different credential is rejected and quarantined;
3. the operator-safe metadata projection is verified;
4. that exact recovery candidate is promoted;
5. the promoted credential is accepted on its next sync; and
6. the former incumbent is rejected without changing canonical PBs.

It resets only the exact `staging-recovery-e2e-0xsteph` fixture before each
run, leaves the final synthetic state available for manual inspection, and
prints no install secrets, credential hashes, payloads, or payload digests.
The database target guard checks Neon's server-reported project and branch IDs
before any fixture write occurs.

```bash
npm run db:migrate:staging
npm run recovery:e2e:staging -- --confirm
npm run recovery:staging -- list
```

The final `list` is optional. It uses the same allowlisted metadata projection
as the E2E harness, so it shows continuity counts and state without exposing
credential or PB contents. Re-running the E2E command is safe and idempotent
for this one synthetic fixture. Remove it when manual inspection is complete:

```bash
npm run recovery:e2e:staging -- --confirm --cleanup
```

Never copy a real account hash, install secret, or PB payload into this
harness. Do not bypass the `seeded-staging` target guard or repoint
`.env.staging` at production.

## Seeded staging branch

`.env.staging` targets the isolated project's `main` branch. It holds a stable,
synthetic dataset for manual API checks, frontend integration, leaderboards,
name-history lookup, tied ranks, raid variants, and sync-attempt diagnostics.

```bash
cp .env.staging.example .env.staging
npm run db:migrate:staging
npm run db:seed:staging -- --confirm
npm run db:smoke:staging
npm run api:smoke:staging
```

The seed is additive and idempotent: it upserts only account hashes prefixed
with `staging-` and does not delete pre-existing rows. The fixture install
secrets are intentionally non-secret staging values whose hashes are stored in
the database.

`db:smoke:staging` validates the database fixtures directly. The read-only
`api:smoke:staging` command runs the real Hono profile, leaderboard, search,
recent-sync, and stats handlers against that dataset without starting a server.

Do not point the deployed production backend at either branch. Production
continues to use the generic `npm run db:migrate` command during deployment;
the guarded commands above are only for test and staging.

## Vercel deployment shape

Vercel counts each file under `api/` as a Serverless Function unless its name or a
parent folder starts with `_`. The Hobby plan allows 12 per deployment, and
`exceeded_serverless_functions_per_deployment` blocked PR #73. Keep `api/index.ts`
as the only function. `vercel.json` rewrites every `/api/*` path to it to prevent
platform 404s on nested paths like `/api/search/all`. Add routes in `src/app.ts`
and prefix shared helpers in `api/` with `_`. See `test/vercel-functions.test.ts`.

## Clan webhooks

### Drive it yourself

Start a **Bash** shell first (macOS normally opens zsh). Type `bash` and
wait for the new prompt. Keep that shell open for every block. The job
checkout is `/Users/stephanejeudy/.codex/worktrees/factory-009-clan-webhooks/osrs-pb-tracker`.
To locate it from another checkout, run `git worktree list` and find
`[factory/009-clan-webhooks]`. Use that checkout's backend below.

Run these blocks in order. Only one session may use the shared destructive-test branch
(`local-dev-tests`) at a time. Another job's tests truncate it. If the clan
vanishes, stop the receiver, repeat the create step and restart the receiver
with its new secret. Use only synthetic players and credentials. Keep the log
directory private and redact credentials from any transcript.

Start with free ports 3000 and 4100. The last three commands should print
nothing. Stop if any is busy, another session is running, or a guard fails.

```bash
cd "/Users/stephanejeudy/.codex/worktrees/factory-009-clan-webhooks/osrs-pb-tracker/backend-hono" || exit 1
unset -f node npm npx 2>/dev/null
export PATH="$HOME/.nvm/versions/node/v22.23.3/bin:$PATH"
node -v
pgrep -fl vitest
lsof -nP -iTCP:3000 -sTCP:LISTEN
lsof -nP -iTCP:4100 -sTCP:LISTEN
```

Never create `.env.test` from `.env.test.example`. Copy only the configured
file from the main checkout. Stop if it is missing or the guard reports
placeholder values. Leave `CRON_SECRET` unset in the file so the generated
secret below is shared. A nonempty file password overrides the generated
password. Other settings already in `.env.test` win. Use a test file with forwarding and
loopback enabled or leave those switches unset in the file. The password
must be at least 12 characters. The server, test script and drain must share
the same environment. Never use production values.

```bash
main_repo=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
test -f .env.test || cp "$main_repo/backend-hono/.env.test" .env.test || exit 1
unset VERCEL DATABASE_URL DATABASE_URL_PRIMARY DATABASE_URL_STANDBY DATABASE_TARGET
export PORT=3000 CLAN_FORWARDING_ENABLED=true CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST=true
export CLAN_WEBHOOK_SIGNING_MASTER_KEY="$(openssl rand -base64 32)"
export CRON_SECRET="$(openssl rand -hex 32)"
export RECOVERY_ADMIN_PASSWORD="$(openssl rand -hex 24)"
file_password=$(node -e 'process.stdout.write(require("dotenv").parse(require("fs").readFileSync(".env.test")).RECOVERY_ADMIN_PASSWORD || "")')
export RECOVERY_ADMIN_PASSWORD="${file_password:-$RECOVERY_ADMIN_PASSWORD}"
unset file_password
npm run db:migrate:test
```

Start the guarded backend. Record the actual listening PID as well as the
npm wrapper, so stopping the server leaves no orphan. Expect a listening
message and one numeric PID. Check the server log before continuing.

```bash
umask 077
logs=$(mktemp -d)
echo "$logs"
npm run dev:test >"$logs/backend.log" 2>&1 &
npm_pid=$!
for i in {1..30}; do
  if grep -q 'listening on http://localhost:3000' "$logs/backend.log"; then break; fi
  sleep 1
done
tail "$logs/backend.log"
backend_pid=$(lsof -nP -tiTCP:3000 -sTCP:LISTEN)
echo "$backend_pid"
base=http://127.0.0.1:3000/api
```

Register the fake clan. Expect `credentials loaded`, then start the receiver.
It verifies each request and logs the type and event id. Keep the same log
through restarts.

```bash
eval "$(npm run -s clans:test -- create --slug drive-clan --name 'Drive Clan' --webhook-url http://127.0.0.1:4100/pb --shell)"
test -n "$CLAN_CODE" && test -n "$CLAN_API_KEY" && test -n "$CLAN_SIGNING_SECRET" && echo 'credentials loaded'
clan_id=${CLAN_API_KEY#pbtk_}
clan_id=${clan_id%%_*}
receiver() {
  node --import tsx scripts/fake-clan-receiver.ts --port 4100 --secret "$CLAN_SIGNING_SECRET" "$@" >>"$logs/receiver.log" 2>&1 &
  receiver_pid=$!
  sleep 1
  kill -0 "$receiver_pid"
}
stop_receiver() {
  kill "$receiver_pid"
  wait "$receiver_pid" 2>/dev/null || true
}
receiver
```

Use these helpers. The delay and log tail after each sync are outside curl's
measured time. Each request prints its HTTP status.

```bash
sync() {
  local choice=''
  if [ "$#" -eq 3 ]; then choice=",\"clanCode\":\"$3\""; fi
  curl -sS -w '\nHTTP %{http_code} in %{time_total}s\n' "$base/sync" -H 'Content-Type: application/json' \
    -d "{\"accountHash\":\"drive-009\",\"installSecret\":\"drive-009-synthetic-install\",\"displayName\":\"$1\",\"pbs\":{\"vorkath\":$2}$choice}"
  sleep 2
  tail "$logs/receiver.log"
}
clanapi() {
  local endpoint=$1
  shift
  curl -sS -w '\nHTTP %{http_code}\n' "$base/clan/v1/$endpoint" -H "Authorization: Bearer $CLAN_API_KEY" -H 'Content-Type: application/json' "$@"
}
admin() {
  local endpoint=$1
  shift
  curl -sS -w '\nHTTP %{http_code}\n' "$base/admin/recovery/$endpoint" -b "$logs/cookies" -c "$logs/cookies" -H 'Content-Type: application/json' "$@"
}
drain() {
  curl -sS -w '\nHTTP %{http_code}\n' "$base/internal/clan-deliveries/drain" -H "Authorization: Bearer $CRON_SECRET"
}
```

Expect 200 and `member`, then new log lines `VALID member.joined`,
`VALID pb.updated` and `VALID member.renamed`. The typo returns 200,
`unknown_code` and `currentClan.slug = drive-clan`, without a
`member.left`. The roster still lists DriveTwo and the public player
endpoint shows 78 seconds. Expect a fresh `VALID pb.updated` for the typo.
The two-argument call omits clan fields like an older client. It returns
200 without a clan object and adds another `VALID pb.updated` for 77 seconds.
Check for two distinct event IDs.

```bash
spaced=$(printf '%s' "$CLAN_CODE" | tr '[:upper:]' '[:lower:]' | tr '-' ' ')
sync DriveOne 80 " $spaced "
sync DriveOne 79 "$CLAN_CODE"
sync DriveTwo 79 "$CLAN_CODE"
sync DriveTwo 78 ZZZZ-ZZZZ
clanapi members
curl -sS "$base/players/DriveTwo"; echo
sync DriveTwo 77
```

**Slow clan.** The receiver logs `VALID pb.updated` but never responds.
Expect a 200 sync in under two seconds. Let its five-second timeout finish.
Check for `timeout`. Advance that failed attempt by an hour and deliver it
with the healthy receiver to close the breaker before the next experiment.

```bash
stop_receiver
receiver --hang
sync DriveTwo 76 "$CLAN_CODE"
sleep 6
clanapi 'events?status=pending'
stop_receiver
npm run -s clans:test -- age-events --slug drive-clan --hours 1
receiver
drain
tail "$logs/receiver.log"
```

**Retry.** Expect a pending event with `attempts: 1` and
`lastError: connection_failed`. After 70 seconds the drain should report
at least one delivery and the log should show `VALID pb.updated`.

```bash
stop_receiver
sync DriveTwo 75 "$CLAN_CODE"
clanapi 'events?status=pending'
sleep 70
receiver
drain
tail "$logs/receiver.log"
```

**Dead letter and redelivery.** Expect at least one expired event. Match its
dead-letter id against the new `VALID pb.updated` line after the response
reports at least one requeued event.

```bash
stop_receiver
sync DriveTwo 74 "$CLAN_CODE"
npm run -s clans:test -- age-events --slug drive-clan --hours 73
drain
clanapi 'events?status=dead_letter'
receiver
clanapi events/redeliver -d '{"allDeadLetters":true}'
sleep 3
tail "$logs/receiver.log"
```

**Reads.** Expect three 200s and a 401. The roster has been read twice
including the typo check. Complete this block within ten minutes of that
check. Calls 3 through 20 succeed and call 21 returns 429. Rotate the test
key for a fresh quota so the final roster check can run immediately.

```bash
clanapi me
clanapi members
clanapi events
curl -sS -w '\nHTTP %{http_code}\n' "$base/clan/v1/me" -H 'Authorization: Bearer wrong'
for i in {3..21}; do clanapi members | tail -1; done
eval "$(npm run -s clans:test -- rotate-api-key --slug drive-clan --shell)"
```

**Oversight.** Login returns 200 and the list shows counts without secrets or
hashes. Suspension leaves the membership in place. Expect
`clan_unavailable` on sync and 403 `CLAN_SUSPENDED` on the API. After
unsuspending, expect 200 again. The roster shows 73 seconds. No event
is created for that improvement, even after a drain. Compare the log
line counts and check that the last PB in the event log is still 74.

```bash
node -e 'process.stdout.write(JSON.stringify({username:"admin",password:process.env.RECOVERY_ADMIN_PASSWORD}))' | admin login --data-binary @-
admin clans
wc -l <"$logs/receiver.log"
admin "clans/$clan_id/suspend" -X POST
sync DriveTwo 73 "$CLAN_CODE"
clanapi me
admin "clans/$clan_id/unsuspend" -X POST
clanapi me
clanapi members
drain
clanapi events
wc -l <"$logs/receiver.log"
```

**Opt out and clean up.** Expect `none`, `VALID member.left` and an empty
roster. Stop both listeners by saved PID. Reset prints deletion counts for
all four clan tables and synthetic players whose account hashes start with
`drive-`. Only run it on this isolated branch. Save any redacted evidence
before cleanup removes the logs and admin cookie jar.

```bash
sync DriveTwo 73 ""
clanapi members
stop_receiver
kill "$backend_pid"
wait "$npm_pid" 2>/dev/null || true
npm run -s clans:test -- reset --confirm
unset spaced CLAN_CODE CLAN_API_KEY CLAN_SIGNING_SECRET CLAN_WEBHOOK_SIGNING_MASTER_KEY CRON_SECRET RECOVERY_ADMIN_PASSWORD CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST CLAN_FORWARDING_ENABLED
rm -rf "$logs"
```

### Clan portal API

The admin WOM check is informational only. A code rollback leaves the nullable `wom_check` column in place and old code ignores it. Dropping the column is Steph-only and never needed for rollback.


`CLAN_PORTAL_SESSION_SECRET` signs seven-day owner cookies. Use a separate
base64 key of at least 32 random bytes. Without it or a valid webhook signing
master key every portal route returns 503. Forwarding may stay off during
setup. Only test and redelivery require it.

Run this in Bash with jq from this job’s `backend-hono/` on the isolated
destructive-test branch. Skip the old job 009 checkout path and follow
“Drive it yourself” above through the guarded migration, exporting the
following **before** starting `npm run dev:test`. The guarded launcher loads
`.env.test` with override enabled, so make sure it doesn't override these
local values with empty strings or placeholders. Use the same backend
startup block to set `base`, `logs` and the PIDs. Skip the script-created
clan and receiver startup. Keep keys and cookie jars out of captured output.

```bash
export CLAN_PORTAL_SESSION_SECRET="$(openssl rand -base64 32)"
# Start npm run dev:test as above, then run:
portal() {
  local endpoint=$1
  shift
  curl -sS "$base/portal/$endpoint" -H 'X-PBT-Portal: 1' -H 'Content-Type: application/json' \
    -b "$logs/owner" -c "$logs/owner" "$@"
}
oversight() {
  local endpoint=$1
  shift
  curl -sS "$base/admin/recovery/$endpoint" -H 'Content-Type: application/json' \
    -b "$logs/admin" -c "$logs/admin" "$@"
}
signin() {
  jq -nc --arg key "$owner" '{ownerKey:$key}' | portal login --data-binary @-
}
me() {
  curl -sS -w '\nHTTP %{http_code}\n' "$base/clan/v1/me" -H "Authorization: Bearer $api_key"
}
request=$(portal requests -d '{"name":"Clan Europe!","womUrl":"https://wiseoldman.net/groups/1555"}')
rid=$(jq -er .requestId <<<"$request")
owner=$(jq -er .ownerKey <<<"$request")
jq 'del(.ownerKey)' <<<"$request"
jq -nc '{username:"admin",password:env.RECOVERY_ADMIN_PASSWORD}' | oversight login --data-binary @-
oversight clans/requests
# This makes one WOM call only when nothing is stored or on explicit refresh, even after a failed check.
oversight "clans/requests/$rid/wom-check" -X POST
# Optional refresh
oversight "clans/requests/$rid/wom-check?refresh=1" -X POST
approved=$(oversight "clans/requests/$rid/approve" -d '{}')
cid=$(jq -er .clan.id <<<"$approved")
signin
detail=$(portal clan)
jq 'del(.clan.signingSecret)' <<<"$detail"
secret=$(jq -er .clan.signingSecret <<<"$detail")
node --import tsx scripts/fake-clan-receiver.ts --port 4100 --secret "$secret" >"$logs/receiver.log" 2>&1 &
receiver_pid=$!
portal clan -X PATCH -d '{"webhookUrl":"http://127.0.0.1:4100/pb"}' | jq 'del(.clan.signingSecret)'
api_key=$(portal clan/rotate-api-key -X POST | jq -er .apiKey)
portal clan/test -X POST
# After background delivery, expect VALID webhook.test
tail "$logs/receiver.log"
owner=$(oversight "clans/requests/$rid/reset-owner-key" -X POST | jq -er .ownerKey)
portal session -i                         # 401
signin
portal clan -X DELETE -d '{"confirmSlug":"clan-europe"}'
me                                        # 401
oversight "clans/$cid/restore" -X POST
me                                        # 200
portal clan -X DELETE -d '{"confirmSlug":"clan-europe"}'
oversight "clans/$cid/purge" -X POST -i    # 409 PURGE_TOO_EARLY
npm run -s clans:test -- age-deleted --slug clan-europe --days 31
oversight "clans/$cid/purge" -X POST      # purged true
oversight clans                           # clan absent
kill "$receiver_pid" "$backend_pid" "$npm_pid"
unset owner request api_key secret detail CLAN_PORTAL_SESSION_SECRET
```

For a dark check restart the guarded backend without the portal secret.
`curl -i "$base/portal/session"` should return 503 `NOT_CONFIGURED`. Stop
the restarted processes by their new PIDs.

To roll back portal access, unset `CLAN_PORTAL_SESSION_SECRET` and redeploy.
All portal routes return 503 with data intact. A code rollback to the previous
commit leaves `clan_requests` and the nullable `suspended_by`,
`legacy_url_challenge_hash` and `deleted_at` columns in place. Old code ignores
them. Deleted clans stay dark for sync and delivery because they are not
active, but their API keys authenticate again because old code refuses only
suspended clans. Keep forwarding off during that rollback. Manually dropping
`clan_requests` and those three columns is Steph-only and never required for
a code rollback.

#### Clan portal locally

With the portal environment above, run `npm run dev:test` in `backend-hono/`.
In a second terminal in `frontend/`, run
`PBT_DEV_API_PROXY=http://127.0.0.1:3000 VITE_API_BASE_URL= npm run dev`.
Open `/clans` on the Vite origin so the portal cookie travels through the proxy.

### Clan raw activity feed

`npm run e2e:clan-raw-feed:test -- --confirm` simulates the plugin's two sends
with fake players against the destructive test branch only (`.env.test`, guarded;
it needs `--confirm` and cleans up its own `e2e-raw-*` fixtures). It starts a
loopback webhook receiver and a fake clan route, and prints a PASS or FAIL line
per hop. Set up as in `factory/notes/verify.md` and run one database job at a
time. Create a clan for manual driving with `create --raw-activities`.

Rollback: a code rollback leaves `clans.raw_activities`, `clan_memberships.reported_hash`
and `untracked_pb_keys` in place, and old code ignores them. To stop raw events
without a deploy, set `raw_activities = false` for the clan. With forwarding off,
pending `pb.reported` rows still expire after 72 hours and are blanked by the daily
cron. Before a code rollback, set `raw_activities = false` and wait until no
`pb.reported` row is `pending` or `in_flight`, because old code would deliver them
with their times. Dropping the table or columns is Steph-only and never needed.

### Rollback and rotation

- To stop all sharing, unset `CLAN_FORWARDING_ENABLED` in Vercel and redeploy.
  Sync ignores clan fields, drains skip work and the clan API returns 503.
  Data stays in place. For a code rollback redeploy the previous commit and
  leave the four additive tables alone.
- For one misbehaving clan use the authenticated
  `POST /api/admin/recovery/clans/:id/suspend` route above.
- For a leaked test credential run `npm run -s clans:test -- rotate-api-key --slug drive-clan`,
  `rotate-signing-secret` or `rotate-code` with the same slug argument. Use
  `clans:staging` for seeded staging. Replace the affected credential in the
  receiver or client immediately. The script refuses production. Owners use
  `POST /api/portal/clan/rotate-api-key`, `POST /api/portal/clan/rotate-signing-secret`
  and `POST /api/portal/clan/rotate-code`. A newly approved owner must rotate
  the API key once to obtain a usable key.
- For a leaked master key, disable forwarding first. Replace
  `CLAN_WEBHOOK_SIGNING_MASTER_KEY` with a fresh base64 value from at least
  32 random bytes and restart or redeploy. Every signing secret changes.
  Issue each clan its new secret securely using signing-secret rotation on
  the guarded target (the portal in production). Have receivers
  switch before resuming sharing, then send a test and redeliver failures.
  There is no overlap with the old secret.

## Security headers

HTML headers live in the repository root `vercel.json`. Add any new external
origin the frontend loads to the appropriate CSP directive there.
The `/api` middleware in `src/app.ts` supplies defaults and preserves route headers.
