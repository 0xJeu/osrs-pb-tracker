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
