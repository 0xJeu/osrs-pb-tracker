const titles = { start: 'Getting started', api: 'Clan API', webhooks: 'Webhooks' };

export function ClanDocsPage({ page }: { page: keyof typeof titles }) {
  return (
    <section className="faq-page setup-guide clan-docs">
      <h2 className="result-title">{titles[page]}</h2>
      <nav className="clan-tabs" aria-label="Clan guide">
        <a href="/docs/clans" aria-current={page === 'start' ? 'page' : undefined}>Getting started</a>
        <a href="/docs/clans/api" aria-current={page === 'api' ? 'page' : undefined}>Clan API</a>
        <a href="/docs/clans/webhooks" aria-current={page === 'webhooks' ? 'page' : undefined}>Webhooks</a>
        <a href="/clans">Clan portal</a>
      </nav>
      {page === 'start' && <GettingStarted />}
      {page === 'api' && <Api />}
      {page === 'webhooks' && <Webhooks />}
    </section>
  );
}

function GettingStarted() {
  return <>
    <p className="setup-guide-intro">
      Members keep syncing to PB Tracker. Your server gets signed updates for players who choose
      your clan. PB Tracker checks the installation on each sync and keeps faster personal bests (PBs).
      A signature identifies PB Tracker as the sender. It cannot prove which game client someone used.
    </p>
    <article className="faq-entry">
      <h3>1. Request a clan</h3>
      <p>Open the <a href="/clans">clan portal</a> and enter your clan name and required Wise Old Man
        group link, such as <code>https://wiseoldman.net/groups/1234</code>. Links with or without
        www. and any group sub-page work. Every request is reviewed by hand. Allow one request per
        group and up to 3 requests per IP every 10 minutes.</p>
      <p>Save the owner key. It appears once and signs you in for a 7-day session. If you lose it,
        use Feedback to ask PB Tracker to reset it.</p>
    </article>
    <article className="faq-entry">
      <h3>2. Connect your server after approval</h3>
      <p>Open Credentials and generate an API key. No usable key exists until you generate one.
        Copy it immediately. Read the clan code and select Show for the signing secret.
        Keep the key and secret on your server, out of logs and browser code.</p>
      <p>In Webhook, save a public HTTPS URL of up to 512 characters. Use the default port without
        specifying it. Use a hostname, with no credentials or IP literal. Exclude localhost,
        *.local, *.internal, *.vercel.app and osrspb.com and its subdomains. Redirects are not followed.
        Without a URL, events are stored in the log.</p>
      <p>Send a test from Overview and check Events. Verify the signature before sharing the code.
        Anyone with the code can join. The <strong>Clan code</strong> setting is coming in a PB Tracker Sync update.</p>
      <p>To migrate an existing bot, claim its legacy URL (same rules, 256 characters maximum).
        Serve the exact challenge at <code>/.well-known/pb-tracker-clan-challenge.txt</code> on that
        origin and press Verify.</p>
    </article>
    <article className="faq-entry">
      <h3>Pause or delete sharing</h3>
      <p>Pause stops event creation and delivery while retaining members. Unpause in Overview and
        reconcile the roster because missed changes are never replayed. PB Tracker can also pause
        your clan. Contact us through Feedback to lift that pause.</p>
      <p>Deleting disables the clan immediately. PB Tracker can restore it within 30 days of deletion
        and purges it manually after that window.</p>
    </article>
  </>;
}

function Api() {
  return <>
    <article className="faq-entry">
      <h3>Server requests</h3>
      <p>Use <code>https://osrspb.com/api/clan/v1</code> from your server. Browser access is unsupported.
        Send the bearer header on every request and use JSON for request bodies and responses.</p>
      <pre><code>{`Authorization: Bearer <your API key>
Content-Type: application/json`}</code></pre>
      <p>Each key allows 300 total requests per 10 minutes. Additional limits below apply within
        the same window. Success returns 200 unless listed otherwise.</p>
      <div className="clan-scroll"><table>
        <thead><tr><th>Method and path</th><th>Limit</th><th>Response</th></tr></thead>
        <tbody>
          <tr><td>GET /me</td><td>Total</td><td>slug, name, status, current code, webhookUrl, consecutiveFailures, retryAfter, lastSuccessAt, lastFailureAt, memberCount, pendingEvents, deadLetterEvents</td></tr>
          <tr><td>GET /members</td><td>20</td><td>members with playerId, displayName, joinedAt, joinedVia, pbs and a page-level nextAfter</td></tr>
          <tr><td>DELETE /members/:playerId</td><td>Total</td><td>{`{"ok":true} after removing that active member`}</td></tr>
          <tr><td>GET /events</td><td>60</td><td>events containing the webhook envelopes plus delivery, and a page-level nextAfter</td></tr>
          <tr><td>POST /events/redeliver</td><td>6</td><td>{`{"requeued":1} with the actual number queued`}</td></tr>
          <tr><td>POST /webhook/test</td><td>6</td><td>{`202 with {"eventId":"<uuid>"}`}</td></tr>
        </tbody>
      </table></div>
    </article>
    <article className="faq-entry">
      <h3>Pagination and redelivery</h3>
      <p>Both lists start at <code>after=0</code> and return rows strictly after the cursor in ascending
        order. Members use player IDs and default to <code>limit=50</code> (1–100). Events use sequence
        numbers and default to <code>limit=100</code> (1–500). Filter events by <code>status</code> with
        all (default), pending, delivered, dead_letter or stored. Delivery includes status (also in_flight
        during an attempt), attempts, lastAttemptAt, lastHttpStatus, lastError and deliveredAt.</p>
      <p>To redeliver the oldest 500 dead letters or select up to 500 UUIDs, send one of these bodies.
        Only your clan's dead letters are requeued. Other IDs are skipped.</p>
      <pre><code>{`{"allDeadLetters":true}
{"eventIds":["3f0c9a52-7a4e-4f7e-9c1b-0d6a2c1b8e11"]}`}</code></pre>
    </article>
    <article className="faq-entry">
      <h3>Seed or reconcile the roster</h3>
      <p>Send <code>GET /members?after=0&amp;limit=100</code>. Store each active member by playerId
        with the full pbs array. Supply nextAfter as after until nextAfter is null.
        Use webhooks for live changes. <strong>Do not poll.</strong> Reserve reads for setup
        and occasional reconciliation.</p>
    </article>
    <article className="faq-entry">
      <h3>Errors</h3>
      <p>Responses include a readable error and a machine-readable code.</p>
      <div className="clan-scroll"><table>
        <thead><tr><th>HTTP</th><th>Codes</th></tr></thead>
        <tbody>
          <tr><td>400</td><td>INVALID_QUERY, INVALID_BODY</td></tr>
          <tr><td>401</td><td>UNAUTHORIZED, including a deleted clan’s key</td></tr>
          <tr><td>403</td><td>CLAN_SUSPENDED when the owner or PB Tracker has paused the clan</td></tr>
          <tr><td>404</td><td>MEMBER_NOT_FOUND</td></tr>
          <tr><td>409</td><td>NO_WEBHOOK_URL for a test or redelivery</td></tr>
          <tr><td>429</td><td>RATE_LIMITED, including more than 30 authentication failures per IP in ten minutes</td></tr>
          <tr><td>503</td><td>DISABLED</td></tr>
        </tbody>
      </table></div>
    </article>
  </>;
}

function Webhooks() {
  return <>
    <article className="faq-entry">
      <h3>Request headers and envelope</h3>
      <p>The signature below is a placeholder. The header timestamp is the Unix time in seconds
        of this attempt. The UTC timestamp in the envelope records when the event occurred.</p>
      <pre><code>{`POST /pb HTTP/1.1
Content-Type: application/json
User-Agent: PBTracker-Webhooks/1.0 (+https://osrspb.com)
webhook-id: 3f0c9a52-7a4e-4f7e-9c1b-0d6a2c1b8e11
webhook-timestamp: 1765649045
webhook-signature: v1,<base64 signature>`}</code></pre>
      <pre><code>{`{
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
}`}</code></pre>
    </article>
    <article className="faq-entry">
      <h3>Event data</h3>
      <p>Key records by stable player ID. Boss names are lowercase leaderboard keys. Times are
        in seconds. A join replaces the snapshot. For PB updates keep the faster time per boss.</p>
      <h4>member.joined</h4>
      <pre><code>{`{"player":{"id":61,"displayName":"Maple"},"joinedVia":"clan_code","pbs":[{"boss":"vorkath","timeSeconds":61.2,"recordedAt":"2026-12-10T09:15:12.000Z"}]}`}</code></pre>
      <h4>pb.updated</h4>
      <pre><code>{`{"player":{"id":61,"displayName":"Maple"},"pbs":[{"boss":"vorkath","timeSeconds":58.2,"recordedAt":"2026-12-13T18:04:05.101Z"}]}`}</code></pre>
      <h4>member.renamed</h4>
      <pre><code>{`{"player":{"id":61,"displayName":"Oak"},"previousDisplayName":"Maple"}`}</code></pre>
      <h4>member.left</h4>
      <pre><code>{`{"player":{"id":61,"displayName":"Oak"},"reason":"opted_out"}`}</code></pre>
      <h4>webhook.test</h4>
      <pre><code>{`{"message":"PB Tracker webhook test"}`}</code></pre>
      <p>Migrated members have joinedVia set to legacy_url. A switch sets reason to switched_clan.
        Delete player data on departure or removal and ignore older updates after departure.
        Credit PB Tracker when displaying times and do not resell member data.</p>
    </article>
    <article className="faq-entry">
      <h3>Verify before parsing</h3>
      <p>Use a Standard Webhooks library or this Node function. Pass webhook-id, webhook-timestamp
        and webhook-signature as id, timestamp and signature. Reject missing headers. Preserve whitespace
        and the original UTF-8 body. The signature covers <code>id.timestamp.rawBody</code> with
        HMAC-SHA256 using the base64-decoded secret after the prefix.</p>
      <pre><code>{verifyExample}</code></pre>
      <p>Check the signed ID against the envelope ID after verification. Synchronize your clock and
        reject requests more than 300 seconds early or late. Record the event durably and reply
        with 2xx within five seconds before doing slower work.</p>
    </article>
    <article className="faq-entry">
      <h3>Test vector</h3>
      <p>Use these public test values with <code>nowSeconds = 1614265330</code>. Preserve the single space in the body.</p>
      <div className="clan-scroll"><table>
        <thead><tr><th>Input</th><th>Value</th></tr></thead>
        <tbody>
          <tr><td>Secret</td><td>whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw</td></tr>
          <tr><td>Id</td><td>msg_p5jXN8AQM9LWM0D4loKWxJek</td></tr>
          <tr><td>Timestamp</td><td>1614265330</td></tr>
          <tr><td>Body</td><td>{`{"test": 2432232314}`}</td></tr>
          <tr><td>Expected signature</td><td>v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=</td></tr>
        </tbody>
      </table></div>
    </article>
    <article className="faq-entry">
      <h3>Retries and dead letters</h3>
      <p>Timeouts, connection failures, redirects and other non-2xx responses fail an attempt.
        Retries become eligible after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours, 12 hours
        and 24 hours, each with up to 10% variation. Delivery pauses for the whole clan while the
        endpoint fails. One probe checks recovery. Quiet periods can delay retries until a sync
        queues a webhook, a test or redelivery request arrives, or the daily check runs.</p>
      <p>After eight failures or when a delivery check finds an outstanding event at least 72 hours
        old, its status becomes dead_letter. Fix the receiver and check <code>GET /me</code>.
        Recover from the 30-day log with <code>GET /events?after=1041</code> or use
        <a href="/docs/clans/api"> signed redelivery</a> to clear the pause and restart attempts.
        The ID stays the same. A fresh timestamp and current secret sign the new attempt.
        Secret rotation takes effect immediately.</p>
    </article>
    <article className="faq-entry">
      <h3>Ordering and duplicates</h3>
      <p>Delivery is at least once and may arrive out of order. Keep processed IDs for at least
        seven days and return 2xx for duplicates without repeating side effects. Order by sequence
        and timestamp. Events from one sync share a timestamp and have no guaranteed relative
        order. Sequences can have gaps. Keep a separate cursor for completed log pages so a later
        webhook cannot hide missed events.</p>
    </article>
    <article className="faq-entry">
      <h3>Compatibility</h3>
      <p>Ignore new optional fields and acknowledge unknown event types with 2xx. These additions
        keep schemaVersion 1. Breaking changes introduce schemaVersion 2 with at least 90 days of
        continued v1 delivery for existing v1 clans.</p>
    </article>
  </>;
}

const verifyExample = [
  `import { createHmac, timingSafeEqual } from 'node:crypto';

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
  const expected = createHmac('sha256', key)`,
  '    .update(`${headers.id}.${headers.timestamp}.${rawBody}`)',
  `    .digest();
  return headers.signature.split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}`,
].join('\n');
