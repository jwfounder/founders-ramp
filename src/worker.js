import { isKitFilesPath, serveKitFiles } from "./kit-files.js";
import { pilotQAReason } from "./pilot-analytics.js";
import { firstSellerSignup, handleUnsubscribe, drainRetries, retryDelayMs, notifyCapture } from "./email/resend.js";
import { kitSignup } from "./email/kit.js";
const REB2B =
  '<script>!function(key) {if (window.reb2b) return;window.reb2b = {loaded: true};var s = document.createElement("script");s.async = true;s.src = "https://ddwl4m2hdecbv.cloudfront.net/b/" + key + "/" + key + ".js.gz";document.getElementsByTagName("script")[0].parentNode.insertBefore(s, document.getElementsByTagName("script")[0]);}("Z6PVLHZZK96R");</script>';

const CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com https://ddwl4m2hdecbv.cloudfront.net https://b2bjsstore.s3.us-west-2.amazonaws.com https://s3-us-west-2.amazonaws.com https://b-code.liadm.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://9xgnrndqve.execute-api.us-west-2.amazonaws.com https://cloudflareinsights.com https://static.cloudflareinsights.com https://*.rb2b.com https://a.usbrowserspeed.com https://pro.ip-api.com https://alocdn.com https://*.liadm.com https://ddwl4m2hdecbv.cloudfront.net https://b2bjsstore.s3.us-west-2.amazonaws.com https://s3-us-west-2.amazonaws.com; frame-src 'self' https://challenges.cloudflare.com https://*.liadm.com; frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; upgrade-insecure-requests";

const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Content-Security-Policy": CSP,
  "X-Frame-Options": "SAMEORIGIN",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

// Assets are served behind the Worker (run_worker_first), so _headers would not apply.
// Every response, including redirects and 404s, gets the security headers here.
function withSecurityHeaders(response, qa = false) {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (qa) {
    // Cloudflare can inject RUM after HTMLRewriter; CSP still prevents its script from executing.
    out.headers.set("Content-Security-Policy", CSP.replaceAll(" https://static.cloudflareinsights.com", "").replaceAll(" https://cloudflareinsights.com", ""));
    out.headers.set("Cache-Control", "private, no-store");
    out.headers.set("X-FR-Analytics", "excluded-qa");
  }
  return out;
}

// Tracked click links: /go/<slug> 302s to a fixed destination and counts the click (event "go_click").
// Only slugs listed here exist, and each destination must start with one of GO_ALLOWED_PREFIXES (checked at
// request time and in tests/worker.test.mjs), so /go/ is never an open redirect. Add one line per slug.
// Incoming utm_* (the five below) and a valid ?ref= are passed on, unless the destination already sets that key.
const GO_REDIRECTS = {
  "fr7-naval-li": "https://www.foundersramp.net/approach/first-call/?utm_source=linkedin&utm_medium=social&utm_campaign=borrowed&utm_content=naval",
  "fr7-horowitz-li": "https://www.foundersramp.net/approach/discovery/?utm_source=linkedin&utm_medium=social&utm_campaign=borrowed&utm_content=horowitz",
  "fr7-thiel-li": "https://www.foundersramp.net/writings/product-distribution.html?utm_source=linkedin&utm_medium=social&utm_campaign=borrowed&utm_content=thiel",
  "fr7-justin-payback-li": "https://www.foundersramp.net/answers/first-sales-hire-payback/?utm_source=linkedin&utm_medium=personal&utm_campaign=fr-views-7day&utm_content=first-sales-hire-payback",
  "fr7-justin-lesson-li": "https://www.foundersramp.net/answers/founding-ae-salary/?utm_source=linkedin&utm_medium=personal&utm_campaign=fr-views-7day&utm_content=founding-ae-salary",
  "book": "https://www.foundersramp.net/briefing/?ref=go_book&utm_source=go_book&utm_medium=site_cta&utm_campaign=fr_weekly#nl-inline",
  "book15": "https://www.foundersramp.net/briefing/?ref=go_book15&utm_source=go_book15&utm_medium=site_cta&utm_campaign=fr_weekly#nl-inline",
  "calculator": "https://www.foundersramp.net/tools/first-hire-payback/",
  "2026-10-20-li-comment": "https://www.foundersramp.net/writings/five-green-fields?utm_source=linkedin&utm_medium=social&utm_campaign=2026-10-20-five-green-fields&utm_content=comment",
  "2026-10-20-x-reply": "https://www.foundersramp.net/writings/five-green-fields?utm_source=x&utm_medium=social&utm_campaign=2026-10-20-five-green-fields&utm_content=reply",
  "2026-10-22-li-jobs": "https://www.foundersramp.net/tracker/?utm_source=linkedin&utm_medium=social&utm_campaign=2026-10-22-jobs&utm_content=comment",
  "2026-10-22-x-jobs": "https://www.foundersramp.net/tracker/?utm_source=x&utm_medium=social&utm_campaign=2026-10-22-jobs&utm_content=reply",
  "2026-10-29-li-jobs": "https://www.foundersramp.net/tracker/?utm_source=linkedin&utm_medium=social&utm_campaign=2026-10-29-jobs&utm_content=comment",
  "2026-10-29-x-jobs": "https://www.foundersramp.net/tracker/?utm_source=x&utm_medium=social&utm_campaign=2026-10-29-jobs&utm_content=reply",
};

const GO_ALLOWED_PREFIXES = ["https://www.foundersramp.net/"];
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
// Link unfurlers and scripts fetch /go/ links without a person clicking; those still redirect but are not counted.
const GO_SKIP_UA = /bot|crawl|spider|headless|preview|facebookexternalhit|embedly|whatsapp|slack|discord|telegram|skype|curl|wget|python|go-http|node-fetch|okhttp|axios/i;

// Old top-level article URLs (e.g. /spacex-erp) moved under /writings/.
const WRITINGS = new Set(["agentic-procurement", "equal-commitment", "first-hire-freezes", "five-green-fields", "glengarry-glen-ross", "language-in-business", "no-transition", "one-person-loved-the-demo", "product-distribution", "shiny-object", "spacex-erp", "we-already-use-something", "what-are-you-measuring"]);

// Long cache for fingerprinted or rarely changing static files; CSS and JS revalidate hourly.
function cacheControlFor(path) {
  if (path.startsWith("/fonts/")) return "public, max-age=31536000, immutable";
  if (path.startsWith("/assets/")) return "public, max-age=2592000";
  if (path.startsWith("/css/") || path.startsWith("/js/") || /\.(css|js)$/.test(path)) return "public, max-age=3600";
  return null;
}

// Byte ranges for media files only (People Are Saying video). Static assets ignore Range and always answer 200
// with the whole file, and Safari/iOS will not play video without 206. Every other path is untouched.
// One range only (bytes=a-b, bytes=a-, bytes=-n); a multi-range, malformed or stale If-Range request gets the full 200.
const RANGE_MEDIA = /^\/assets\/.+\.(?:mp4|m4a|mp3)$/;

function sliceBody(body, start, end) {
  const reader = body.getReader();
  let pos = 0;
  return new ReadableStream({
    async pull(ctrl) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { ctrl.close(); return; }
        const a = pos, b = pos + value.byteLength;
        pos = b;
        if (b <= start) continue;
        const s = Math.max(start - a, 0), e = Math.min(end + 1 - a, value.byteLength);
        if (s < e) ctrl.enqueue(value.subarray(s, e));
        if (b > end) { ctrl.close(); reader.cancel().catch(() => {}); }
        return;
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

async function mediaRange(request, full) {
  const headers = new Headers(full.headers);
  headers.set("Accept-Ranges", "bytes");
  const whole = () => new Response(full.body, { status: full.status, statusText: full.statusText, headers });
  const range = request.headers.get("range");
  if (!range) return whole();
  const ifRange = request.headers.get("if-range");
  if (ifRange && ifRange !== full.headers.get("etag")) return whole();
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (m[1] === "" && m[2] === "")) return whole();
  const head = request.method === "HEAD";
  let size = Number(full.headers.get("content-length"));
  let buf = null;
  if (!Number.isSafeInteger(size) || size < 0 || full.headers.get("content-length") === null) {
    if (head || !full.body) return whole();
    buf = new Uint8Array(await full.arrayBuffer());
    size = buf.byteLength;
  }
  let start, end;
  if (m[1] === "") {
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
    if (n === 0 || size === 0) start = size;   // bytes=-0 or an empty file: nothing satisfiable
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Number(m[2]);
    if (m[2] !== "" && end < start) return buf ? new Response(buf, { status: 200, headers }) : whole();   // invalid range: ignore it
    end = Math.min(end, size - 1);
  }
  if (start >= size) {
    if (full.body && !buf) full.body.cancel().catch(() => {});
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" } });
  }
  const len = end - start + 1;
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(len));
  headers.delete("Content-Encoding");
  let body = null;
  if (head) {
    if (full.body && !buf) full.body.cancel().catch(() => {});
  } else if (buf) {
    body = buf.slice(start, end + 1);
  } else {
    body = sliceBody(full.body, start, end);
    if (typeof FixedLengthStream === "function") {   // Workers runtime: keeps Content-Length on a streamed body
      const fixed = new FixedLengthStream(len);
      body.pipeTo(fixed.writable).catch(() => {});
      body = fixed.readable;
    }
  }
  return new Response(body, { status: 206, headers });
}

class DropScript {
  element(element) {
    element.remove();
  }
}

class HeadInjector {
  constructor(qa = false) { this.qa = qa; }
  element(element) {
    element.append('<link href="/css/signup.css?v=nl1" rel="stylesheet"/>', { html: true });
    if (this.qa) return;
    element.append('<link rel="preconnect" href="https://ddwl4m2hdecbv.cloudfront.net">' + REB2B + '<script src="/js/ev.js?v=fr7-20261107" defer></script>', { html: true });
  }
}

// Compact newsletter form in the shared footer. Posts to /api/lead with source=newsletter.
// js/signup.js fills utm_*, ref, page and rh from the current URL.
const FOOTER_SIGNUP =
  '<div class="nl-foot" id="nl-foot" data-nl-status>' +
  '<p class="nl-foot-label">Newsletter</p>' +
  '<form action="/api/lead" class="nl-form nl-form-compact" method="post">' +
  '<label>Work email<input autocomplete="email" name="email" placeholder="you@company.com" required type="email"/></label>' +
  '<input aria-hidden="true" autocomplete="off" name="website" tabindex="-1" type="text"/>' +
  '<input name="source" type="hidden" value="newsletter"/>' +
  '<input name="page" type="hidden" value="footer"/>' +
  '<input name="ref" type="hidden" value=""/>' +
  '<input name="rh" type="hidden" value=""/>' +
  '<input name="nl_from" type="hidden" value="footer"/>' +
  '<button class="btn" type="submit">Sign me up</button>' +
  '</form>' +
  '<p class="nl-fine">Unsubscribe any time. <a href="/privacy/">Privacy</a></p>' +
  '</div>';

class FooterSignup {
  constructor(skip = false) { this.skip = skip; }
  element(element) {
    if (this.skip) return;
    element.append(FOOTER_SIGNUP, { html: true });
  }
}

class SignupScript {
  element(element) {
    element.append('<script src="/js/signup.js?v=nl3" defer></script>', { html: true });
  }
}

// First-party store for home-form leads and site events (calculator runs, tracker views,
// booking clicks, /answers/ views). One SQLite-backed Durable Object, FR account only.
// The box reads it through GET /api/feed with a token whose SHA-256 is below (the token itself
// lives only on the box). No cookies, no IPs stored.
const FEED_TOKEN_SHA256 = "b5b17c27e71dc45793426c7e9b772f772a92c0bd9053731993722adb3dfa6749";
// POST/DELETE /api/feed/delete takes a separate admin token (x-fr-admin-token). Same pattern: only its SHA-256
// is here; the token itself lives only on the box.
const FEED_ADMIN_TOKEN_SHA256 = "a34d6de3ee82cd54006b3b47dd1153c57d636a48ac9db3046827918df8e3e535";
// check_start / check_result come from the inline script on /check/first-sales-hire/ (never the answers; check_result's band label is dropped in handleEvent).
const EVENT_NAMES = new Set(["calc_run", "tracker_view", "book_click", "answers_view", "landing", "check_start", "check_result"]);
const CAPS_PER_HOUR = { lead: 60, event: 1000, capture: 30 };
const DAY_MS = 86400000;
const SITE_ORIGIN = "https://www.foundersramp.net";
const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

export class FrStore {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS rows (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS rows_kind_at ON rows (kind, at)");
    // Daily cleanup alarm: set once on init if none is scheduled; alarm() reschedules itself every 24 hours.
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + DAY_MS);
    });
  }
  cleanup(now) {
    this.sql.exec("DELETE FROM rows WHERE kind IN ('lead', 'cap', 'alert', 'capture') AND at < ?", now - 30 * DAY_MS);
    this.sql.exec("DELETE FROM rows WHERE kind = 'event' AND at < ?", now - 180 * DAY_MS);
  }
  async alarm() {
    const now = Date.now();
    this.cleanup(now);
    await this.ctx.storage.setAlarm(now + DAY_MS);
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/add") {
      const { kind, data } = await request.json();
      const now = Date.now();
      const n = this.sql.exec("SELECT COUNT(*) AS n FROM rows WHERE kind = ? AND at > ?", kind, now - 3600000).one().n;
      if (n >= (CAPS_PER_HOUR[kind] || 0)) {
        // Cap hit: keep an empty marker (no data) so the box log shows it happened.
        if (kind === "lead" && this.sql.exec("SELECT COUNT(*) AS n FROM rows WHERE kind = 'cap' AND at > ?", now - 3600000).one().n < 1000) {
          this.sql.exec("INSERT INTO rows (kind, at, data) VALUES ('cap', ?, '{}')", now);
        }
        return Response.json({ ok: false, capped: true });
      }
      this.sql.exec("INSERT INTO rows (kind, at, data) VALUES (?, ?, ?)", kind, now, JSON.stringify(data));
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/alert") {
      // Worker-side alerts for humans (fr-feed-pull posts kind 'alert' rows to Slack). At most 1 per rolling hour.
      const now = Date.now();
      if (this.sql.exec("SELECT COUNT(*) AS n FROM rows WHERE kind = 'alert' AND at > ?", now - 3600000).one().n >= 1) return Response.json({ ok: false, limited: true });
      const { msg } = await request.json();
      this.sql.exec("INSERT INTO rows (kind, at, data) VALUES ('alert', ?, ?)", now, JSON.stringify({ msg: String(msg || "").slice(0, 300) }));
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/indexnow/state") {
      // IndexNow: remembers each sitemap URL's last pinged lastmod. {get:true} reads it; {set:{...}} replaces it.
      this.sql.exec("CREATE TABLE IF NOT EXISTS indexnow_seen (loc TEXT PRIMARY KEY, lastmod TEXT NOT NULL)");
      const body = await request.json();
      if (body.set) {
        this.sql.exec("DELETE FROM indexnow_seen");
        for (const [loc, lastmod] of Object.entries(body.set)) this.sql.exec("INSERT INTO indexnow_seen (loc, lastmod) VALUES (?, ?)", loc, lastmod);
        return Response.json({ ok: true });
      }
      const seen = {};
      for (const r of this.sql.exec("SELECT loc, lastmod FROM indexnow_seen").toArray()) seen[r.loc] = r.lastmod;
      return Response.json({ ok: true, seen });
    }
    if (url.pathname.startsWith("/welcome-retry/") && request.method === "POST") {
      // First Seller welcome retry queue. A row stays until /done; /take leases rows for 30 min so a dead drain
      // can't lose them. Real failures count toward the 5-try limit and back off (30 min * 2^tries, max 12 h); cap waits don't.
      // Stored per row: raw email (needed to send), due, tries, why (20 chars). Rows go on success, permanent refusal, unsubscribe or 5 failures.
      this.sql.exec("CREATE TABLE IF NOT EXISTS welcome_retry (email TEXT PRIMARY KEY, due INTEGER NOT NULL, tries INTEGER NOT NULL, why TEXT)");
      const now = Date.now();
      if (url.pathname === "/welcome-retry/add") {
        const { email, why } = await request.json();
        const row = this.sql.exec("SELECT tries FROM welcome_retry WHERE email = ?", email).toArray()[0];
        const tries = (row ? row.tries : 0) + (why === "cap" ? 0 : 1);
        if (tries > 5) { this.sql.exec("DELETE FROM welcome_retry WHERE email = ?", email); return Response.json({ ok: false, reason: "gave up after 5 tries" }); }
        if (!row && this.sql.exec("SELECT COUNT(*) AS n FROM welcome_retry").one().n >= 500) return Response.json({ ok: false, reason: "queue full" });
        const due = why === "cap" ? now : now + retryDelayMs(tries); // backoff only for real failures
        this.sql.exec("INSERT OR REPLACE INTO welcome_retry (email, due, tries, why) VALUES (?, ?, ?, ?)", email, due, tries, String(why || "").slice(0, 20));
        return Response.json({ ok: true, tries });
      }
      if (url.pathname === "/welcome-retry/take") {
        const n = Math.min(20, Math.max(1, parseInt(url.searchParams.get("n") || "5", 10) || 5));
        const rows = this.sql.exec("SELECT email FROM welcome_retry WHERE due <= ? ORDER BY due LIMIT ?", now, n).toArray().map((r) => r.email);
        for (const e of rows) this.sql.exec("UPDATE welcome_retry SET due = ? WHERE email = ?", now + 1800000, e);
        return Response.json({ ok: true, emails: rows });
      }
      if (url.pathname === "/welcome-retry/done") {
        const { email } = await request.json();
        this.sql.exec("DELETE FROM welcome_retry WHERE email = ?", email);
        return Response.json({ ok: true });
      }
    }
    if (request.method === "POST" && (url.pathname === "/welcome-slot" || url.pathname === "/capture-slot")) {
      // Per-rolling-24h send budgets, each in its own table: First Seller welcome (/welcome-slot, cap 90) and
      // capture notices to Justin (/capture-slot, cap 20). Table names are fixed here, never taken from the request.
      const t = url.pathname === "/capture-slot" ? "capture_sends" : "welcome_sends";
      const dflt = t === "capture_sends" ? 20 : 90;
      this.sql.exec(`CREATE TABLE IF NOT EXISTS ${t} (at INTEGER NOT NULL)`);
      const now = Date.now(), cap = Math.min(100, parseInt(url.searchParams.get("cap") || String(dflt), 10) || dflt);
      this.sql.exec(`DELETE FROM ${t} WHERE at < ?`, now - DAY_MS);
      if (this.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n >= cap) return Response.json({ ok: false, capped: true });
      this.sql.exec(`INSERT INTO ${t} (at) VALUES (?)`, now);
      return Response.json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/feed") {
      const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
      const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get("limit") || "500", 10) || 500));
      const rows = this.sql.exec("SELECT seq, kind, at, data FROM rows WHERE seq > ? ORDER BY seq LIMIT ?", after, limit).toArray()
        .map((r) => ({ seq: r.seq, kind: r.kind, at: new Date(r.at).toISOString(), data: JSON.parse(r.data) }));
      return Response.json({ ok: true, rows });
    }
    if (request.method === "POST" && url.pathname === "/delete") {
      // Deletion on request: remove the one row with this seq, whatever its kind (lead, event or cap marker).
      // seq is AUTOINCREMENT, so a deleted seq is never reused.
      const seq = parseInt(url.searchParams.get("seq") || "", 10);
      const found = this.sql.exec("SELECT kind, COUNT(*) AS n FROM rows WHERE seq = ? GROUP BY kind", seq).toArray();
      if (!found.length) return Response.json({ ok: false, seq, deleted: 0 }, { status: 404 });
      this.sql.exec("DELETE FROM rows WHERE seq = ?", seq);
      const kinds = Object.fromEntries(found.map((r) => [r.kind, r.n]));
      return Response.json({ ok: true, seq, deleted: found.reduce((a, r) => a + r.n, 0), kinds });
    }
    return new Response("Not found", { status: 404 });
  }
}

function store(env) {
  return env.FR_STORE.get(env.FR_STORE.idFromName("fr"));
}

function clip(v, n) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
}

function sameSite(request) {
  const o = request.headers.get("origin") || request.headers.get("referer") || "";
  try { return new URL(o).origin === SITE_ORIGIN; } catch { return false; }
}

function utmFrom(qs) {
  const out = {};
  try {
    const sp = new URLSearchParams(qs || "");
    for (const k of UTM_KEYS) {
      if (sp.get(k)) out[k] = clip(sp.get(k), 100);
    }
  } catch {}
  return out;
}

// Partner tag from a ?ref= link (e.g. /?ref=acme-cfo): lowercase letters, digits, - and _, max 40. Anything else is dropped.
function refFrom(field, qs) {
  let v = String(field == null ? "" : field);
  if (!v) { try { v = new URLSearchParams(qs || "").get("ref") || ""; } catch {} }
  v = v.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(v) ? v : "";
}

// Referrer host only (never a path or query); our own hosts count as no referrer.
function hostFrom(v) {
  const h = String(v == null ? "" : v).trim().toLowerCase();
  if (h.length > 120 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)) return "";
  return /(^|\.)foundersramp\.net$/.test(h) ? "" : h;
}

// /go/ destination: the listed URL, plus incoming utm_* / ref the URL does not already set. With nothing to add
// it returns the listed URL byte for byte.
function goTarget(slug) {
  if (!Object.hasOwn(GO_REDIRECTS, slug)) return null;
  const t = GO_REDIRECTS[slug];
  return GO_ALLOWED_PREFIXES.some((p) => t.startsWith(p)) ? t : null;
}
function goLocation(target, qs) {
  const hashAt = target.indexOf("#");
  const base = hashAt < 0 ? target : target.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : target.slice(hashAt);
  const qAt = base.indexOf("?");
  const have = new URLSearchParams(qAt < 0 ? "" : base.slice(qAt + 1));
  const add = new URLSearchParams();
  let sp;
  try { sp = new URLSearchParams(qs || ""); } catch { return target; }
  for (const k of UTM_KEYS) {
    const v = clip(sp.get(k), 100);
    if (v && !have.has(k)) add.set(k, v);
  }
  const ref = refFrom("", qs);
  if (ref && !have.has("ref")) add.set("ref", ref);
  const extra = add.toString();
  if (!extra) return target;
  return base + (qAt < 0 ? "?" : "&") + extra + hash;
}
async function countGo(request, env, slug, location) {
  if (await pilotQAReason(request)) return;
  if (request.method !== "GET") return;
  const purpose = (request.headers.get("sec-purpose") || request.headers.get("purpose") || "").toLowerCase();
  if (purpose.includes("prefetch") || purpose.includes("prerender")) return;
  const ua = request.headers.get("user-agent") || "";
  if (!ua || GO_SKIP_UA.test(ua)) return;
  let rh = "";
  try { rh = new URL(request.headers.get("referer") || "").hostname; } catch {}
  let qs = "";
  try { qs = new URL(location).search; } catch {}
  const data = {
    name: "go_click",
    path: "/go/" + slug,
    label: slug,
    referrer_host: hostFrom(rh),
    utm: utmFrom(qs),
    ref: refFrom("", qs),
    country: clip(request.cf && request.cf.country, 4),
  };
  await store(env).fetch("https://fr-store/add", { method: "POST", body: JSON.stringify({ kind: "event", data }) });
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time check of a presented token against a stored SHA-256 (hex). The presented token is hashed to
// 32 bytes and compared with crypto.subtle.timingSafeEqual, so timing never depends on where they differ.
function hexBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
async function tokenMatches(presented, expectedHex) {
  if (!presented || typeof expectedHex !== "string" || !/^[0-9a-f]{64}$/.test(expectedHex)) return false;
  const got = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(presented)));
  return crypto.subtle.timingSafeEqual(got, hexBytes(expectedHex));
}

// One @; local part without whitespace, control or zero-width characters, or < > " ` ( ) , ; : \ [ ] |
// (apostrophes are fine: o'brien@company.com); domain = dot-separated labels of letters, digits and hyphens,
// ending in a TLD of 2+ letters or a punycode TLD (xn--...). Stops Slack control text such as a@<!channel>.com.
const DR_STAGES = ["First call done","In discovery","Demo or pilot running","One person likes it. The company hasn't moved.","Proposal out","Gone quiet"];
// [name, label, server cap = HTML maxlength, multiline, required]
const DR_FIELDS = [
  ["dr_stage","Stands",60,false,true],
  ["dr_problem","Problem and cost",500,true,true],
  ["dr_people","People",500,true,true],
  ["dr_next","Next step",200,false,true],
  ["dr_company","Company",120,false,false],
];
function clipKeepLines(v, n) {
  return String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim()
    .replace(/\n/g, "\n  ").slice(0, n);
}
const EMAIL_OK = /^[^\s<>"`(),;:\\\[\]|@\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]+@(?:[a-z0-9-]+\.)+(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/i;

function leadReferer(request) {
  try { return new URL(request.headers.get("referer") || ""); } catch { return null; }
}

function leadPath(request) {
  const u = leadReferer(request);
  if (u && u.origin === SITE_ORIGIN) return u.pathname || "/";
  return "/";
}

// Form fields win when js/signup.js copied the current URL; otherwise keep the existing Referer query capture.
function utmFromLead(form, refererSearch) {
  const fromForm = {};
  for (const k of UTM_KEYS) {
    const v = clip(form.get(k), 100);
    if (v) fromForm[k] = v;
  }
  return Object.keys(fromForm).length ? fromForm : utmFrom(refererSearch);
}

// Inline newsletter cards: each card has its own source, which is stored with the lead and sent to Kit.
const INLINE_NEWSLETTER_PAGES = {
  case_study_inline: "/case-studies/ai-enterprise-compliance/",
  briefing_inline: "/briefing/",
  services_nl: "/services/",
};
function inlineUTM(utm, source) {
  if (!Object.keys(utm).length) return { utm_source: source, utm_medium: "inline", utm_campaign: "fr_weekly", utm_content: source };
  // Keep every incoming campaign value; add the card placement when the visitor's link has none.
  return utm.utm_content ? utm : { ...utm, utm_content: source };
}

function leadRedirect(source, page, ok, request, fromFooter = false) {
  if (Object.hasOwn(INLINE_NEWSLETTER_PAGES, source)) return INLINE_NEWSLETTER_PAGES[source] + "?nl=" + (ok ? "1" : "0") + "#nl-inline";
  if (source === "first_seller") {
    const fsPage = page === "briefing" ? "/briefing/" : "/";
    return fsPage + "?fs=" + (ok ? "1" : "0") + "#fs-h";
  }
  if (source === "kit") return ok ? "/kit/thanks/" : "/kit/?sent=0#kit-signup";
  if (source === "newsletter") {
    let path = leadPath(request);
    if (page === "briefing") path = "/briefing/";
    if (page === "kit") path = "/kit/";
    if (!path.endsWith("/") && !path.endsWith(".html")) path += "/";
    // Footer signups land on the footer form; the briefing section keeps #nl-h.
    // nl_from=footer marks the footer form; signup.js rewrites its page field to the page name, so page alone can't tell them apart.
    const anchor = page === "briefing" && !fromFooter ? "#nl-h" : "#nl-foot";
    return path + "?nl=" + (ok ? "1" : "0") + anchor;
  }
  return "/?sent=" + (ok ? "1" : "0") + "#form-h";
}

async function handleLead(request, env, ctx) {
  let fromFooter = false;
  const back = (ok, source = "", page = "") => new Response(null, { status: 303, headers: { location: SITE_ORIGIN + leadRedirect(source, page, ok, request, fromFooter), ...NO_STORE } });
  if (!sameSite(request)) return back(false);
  let f;
  try { f = await request.formData(); } catch { return back(false); }
  fromFooter = clip(f.get("nl_from"), 10) === "footer";
  const source = clip(f.get("source"), 40) || "site_form";
  const page = clip(f.get("page"), 40);
  if (clip(f.get("website"), 200)) return back(true, source, page); // honeypot: bots fill it, people never see it
  const email = clip(f.get("email"), 200).toLowerCase();
  if (!EMAIL_OK.test(email)) return back(false, source, page);
  const isDR = source === "deal_read";
  let drMotion = "";
  if (isDR) {
    const vals = {};
    for (const [k, , n, multi, req] of DR_FIELDS) {
      vals[k] = multi ? clipKeepLines(f.get(k), n) : clip(f.get(k), n);
      if (req && !vals[k]) return back(false, source, page);
    }
    if (!DR_STAGES.includes(vals.dr_stage)) return back(false, source, page);
    drMotion = DR_FIELDS.map(([k, l]) => `${l}: ${vals[k] || "-"}`).join("\n").slice(0, 2000);
  }
  const refererUrl = leadReferer(request);
  const refQs = refererUrl ? refererUrl.search : "";
  const data = {
    email,
    motion: isDR ? drMotion : clip(f.get("motion"), 2000),
    source,
    page,
    utm: Object.hasOwn(INLINE_NEWSLETTER_PAGES, source) ? inlineUTM(utmFromLead(f, refQs), source) : utmFromLead(f, refQs),
    ref: refFrom(f.get("ref"), refQs),
    referrer_host: hostFrom(f.get("rh")),
    country: clip(request.cf && request.cf.country, 4),
  };
  try {
    const r = await store(env).fetch("https://fr-store/add", { method: "POST", body: JSON.stringify({ kind: "lead", data }) });
    const j = r.ok ? await r.json().catch(() => ({})) : {};
    if (!j.ok) return back(false, source, page);
  } catch {
    return back(false, source, page);
  }
  // First Seller: add to the Resend list and send the welcome after the lead is stored; the redirect never waits on it.
  if (data.source === "first_seller" && ctx) ctx.waitUntil(firstSellerSignup(env, email));
  // Kit list sync is env-gated. Unset KIT_API_KEY is a no-op; Kit errors never fail the stored signup.
  const kitReferrer = refererUrl && refererUrl.origin === SITE_ORIGIN ? refererUrl.toString() : "";
  const kit = kitSignup(env, data, { referrer: kitReferrer }).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(kit); else await kit;
  return back(true, source, page);
}


// ONE shared email capture for every on-page offer (Justin yes, Nov 2 2026 4:45 PM ET for the check; 4:48 PM ET "Go" for
// the shared system). POST /api/capture with email + source (+ the one detail that source allows). We keep the email,
// the source and that detail, nothing else (no answers, inputs, utm, referrer or country). Stored as kind 'capture'
// (30-day cleanup, 30/hour cap); fr-feed-pull writes it to /home/box/shared/shelly-inbox/captures.jsonl. Justin gets
// one notification email per capture; nothing is sent to the visitor.
// To add an offer: one line here (source -> allowed detail values, or null for none) + the box on the page + a privacy line.
export const CHECK_BANDS = ["hire-ae", "sdr-first", "still-sdr", "write-it-down", "not-yet", "not-yet-sdr"];
export const CAPTURE_SOURCES = {
  check_plan: CHECK_BANDS,   // /check/first-sales-hire/: "Have Justin follow up" after the result; detail = result label
  calc_results: null,        // /tools/first-hire-payback/: "Have Justin follow up"; email only
  tracker_results: null,     // /tracker/: "Have Justin follow up"; email only
};
const CAPTURE_TEST_EMAIL = /^qa-[a-z0-9-]*@foundersramp\.net$/;
async function handleCapture(request, env, ctx) {
  const reply = (ok) => Response.json({ ok }, { headers: NO_STORE });
  if (!sameSite(request)) return reply(false);
  let f;
  try { f = await request.formData(); } catch { return reply(false); }
  if (clip(f.get("website"), 200)) return reply(true); // honeypot: bots fill it, people never see it
  const email = clip(f.get("email"), 200).toLowerCase();
  const source = clip(f.get("source"), 40);
  if (!EMAIL_OK.test(email) || !Object.hasOwn(CAPTURE_SOURCES, source)) return reply(false);
  const allowed = CAPTURE_SOURCES[source];
  const detail = clip(f.get("detail"), 40);
  if (allowed ? !allowed.includes(detail) : detail !== "") return reply(false);
  const data = { email, source, detail };
  try {
    const r = await store(env).fetch("https://fr-store/add", { method: "POST", body: JSON.stringify({ kind: "capture", data }) });
    const j = r.ok ? await r.json().catch(() => ({})) : {};
    if (!j.ok) return reply(false);
  } catch {
    return reply(false);
  }
  if (!CAPTURE_TEST_EMAIL.test(email)) {
    const n = notifyCapture(env, data).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(n); else await n;
  }
  return reply(true);
}

async function handleEvent(request, env) {
  const done = new Response(null, { status: 204, headers: NO_STORE });
  if (!sameSite(request)) return done;
  let b;
  try { b = JSON.parse((await request.text()).slice(0, 2000)); } catch { return done; }
  if (!b || !EVENT_NAMES.has(b.n)) return done;
  if (await pilotQAReason(request, typeof b.q === "string" ? b.q : "")) return done;
  const ua = request.headers.get("user-agent") || "";
  if (/bot|crawl|spider|headless|preview/i.test(ua)) return done;
  const data = {
    name: b.n,
    path: clip(b.p, 200),
    // check_result's label would be the visitor's result band; keep it blank (the result is kept only with consent, via the email step).
    label: b.n === "check_result" ? "" : clip(b.l, 120),
    referrer_host: hostFrom(b.r),
    utm: utmFrom(b.q),
    ref: refFrom("", b.q),
    country: clip(request.cf && request.cf.country, 4),
  };
  try {
    await store(env).fetch("https://fr-store/add", { method: "POST", body: JSON.stringify({ kind: "event", data }) });
  } catch {}
  return done;
}

async function handleFeed(request, env, url) {
  const tok = request.headers.get("x-fr-feed-token") || "";
  if (!tok || (await sha256Hex(tok)) !== FEED_TOKEN_SHA256) {
    return new Response("Unauthorized", { status: 401, headers: NO_STORE });
  }
  const r = await store(env).fetch("https://fr-store/feed" + url.search);
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", ...NO_STORE } });
}

// POST or DELETE /api/feed/delete?seq=N with header x-fr-admin-token (checked against FEED_ADMIN_TOKEN_SHA256).
async function handleFeedDelete(request, env, url) {
  if (!(await tokenMatches(request.headers.get("x-fr-admin-token") || "", FEED_ADMIN_TOKEN_SHA256))) {
    return new Response("Unauthorized", { status: 401, headers: NO_STORE });
  }
  const raw = url.searchParams.get("seq") || "";
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) return Response.json({ ok: false, error: "seq must be a positive integer" }, { status: 400, headers: NO_STORE });
  const r = await store(env).fetch("https://fr-store/delete?seq=" + raw, { method: "POST" });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", ...NO_STORE } });
}

// Retired /api/gate. Used to write gate submits into DNS as TXT records.
// Answer 204 and write nothing so cached pages don't error. /api/hit was removed Nov 9 2026.
function retired() {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

async function handle(request, env, ctx, qa = false) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.hostname === "foundersramp.net") {
      url.hostname = "www.foundersramp.net";
      return Response.redirect(url.toString(), 301);
    }
    const go = path.match(/^\/go\/([a-z0-9-]+)\/?$/);
    const goTo = go ? goTarget(go[1]) : null;
    if (goTo) {
      const location = goLocation(goTo, url.search);
      const counted = countGo(request, env, go[1], location).catch(() => {});
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(counted); else await counted;
      return new Response(null, { status: 302, headers: { location, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
    }
    const legacy = path.match(/^\/([a-z0-9-]+)(?:\.html|\/)?$/);
    if (legacy && WRITINGS.has(legacy[1])) {
      url.pathname = "/writings/" + legacy[1];
      return Response.redirect(url.toString(), 301);
    }
    if (path === "/newsroom" || path === "/newsroom/" || path === "/news" || path === "/news/") {
      url.pathname = "/briefing/";
      return Response.redirect(url.toString(), 301);
    }
    if (path === "/index.html" || path === "/home" || path === "/home/" || path === "/home/index.html") {
      url.pathname = "/";
      return Response.redirect(url.toString(), 301);
    }
    // Never serve one-off ship helper payloads (base64 chunks left from GHA ships).
    if (path === "/.ship-payload" || path.startsWith("/.ship-payload/")) {
      return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    }
    if (path === "/api/lead") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST", ...NO_STORE } });
      return handleLead(request, env, ctx);
    }
    if (path === "/api/capture") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST", ...NO_STORE } });
      return handleCapture(request, env, ctx);
    }
    if (path === "/api/unsubscribe") {
      if (request.method !== "GET" && request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST", ...NO_STORE } });
      return handleUnsubscribe(request, env);
    }
    if (path === "/api/event") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST", ...NO_STORE } });
      return handleEvent(request, env);
    }
    if (path === "/api/feed" && request.method === "GET") return handleFeed(request, env, url);
    if (path === "/api/feed/delete") {
      if (request.method !== "POST" && request.method !== "DELETE") return new Response("Method not allowed", { status: 405, headers: { allow: "POST, DELETE", ...NO_STORE } });
      return handleFeedDelete(request, env, url);
    }
    // /api/hit removed Nov 9 2026 (Sergeant biweekly cleanup): no tracker, no DNS TXT writes.
    if (path === "/api/hit" || path.startsWith("/api/hit/")) {
      return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    }
    if (
      path === "/api/gate" ||
      path.startsWith("/api/gate/")
    ) {
      return retired();
    }
    let response;
    if (path === "/") {
      const homeUrl = new URL("/home/", request.url);
      response = await env.ASSETS.fetch(new Request(homeUrl.toString(), request));
    } else {
      response = await env.ASSETS.fetch(request);
    }
    // Asset routing sends /page.html and /dir to their clean URLs with a 307.
    // Make those redirects permanent so search engines consolidate on the clean URL.
    if (response.status === 307) {
      const loc = response.headers.get("location");
      if (loc) return Response.redirect(new URL(loc, url).toString(), 301);
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) {
      const cc = response.status === 200 ? cacheControlFor(path) : null;
      if (cc) {
        response = new Response(response.body, response);
        response.headers.set("Cache-Control", cc);
        if (path.startsWith("/assets/social/")) response.headers.set("X-Robots-Tag", "noindex");
      }
      if (RANGE_MEDIA.test(path) && response.status === 200 && (request.method === "GET" || request.method === "HEAD")) {
        return mediaRange(request, response);
      }
      return response;
    }
    return new HTMLRewriter()
      .on('script[src*="js/gate.js"]', new DropScript())
      .on("head", new HeadInjector(qa))
      .on("footer .wrap", new FooterSignup(path === "/briefing" || path.startsWith("/briefing/")))
      .on("body", new SignupScript())
      .transform(response);
}

// IndexNow (Bing, Yandex and others): on each cron tick, read the deployed sitemap and ping only URLs whose
// lastmod changed since the last successful ping. The key is public by design and served at /<key>.txt.
const INDEXNOW_KEY = "21f5c85c4d61b6627904b046c026dc6f";
async function indexNowPing(env) {
  try {
    const res = await env.ASSETS.fetch(new Request(SITE_ORIGIN + "/sitemap.xml"));
    if (!res.ok) return;
    const xml = await res.text();
    const now = {};
    for (const m of xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)) now[m[1].trim()] = (m[2] || "").trim();
    const fr = store(env);
    const state = await (await fr.fetch("https://fr-store/indexnow/state", { method: "POST", body: JSON.stringify({ get: true }) })).json();
    const changed = Object.keys(now).filter((loc) => state.seen[loc] !== now[loc] && loc.startsWith(SITE_ORIGIN + "/"));
    if (changed.length === 0) return;
    const ping = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: "www.foundersramp.net", key: INDEXNOW_KEY, keyLocation: SITE_ORIGIN + "/" + INDEXNOW_KEY + ".txt", urlList: changed.slice(0, 10000) }),
    });
    // 200 and 202 mean accepted. Anything else: keep the old state so the next tick retries.
    if (ping.status === 200 || ping.status === 202) {
      await fr.fetch("https://fr-store/indexnow/state", { method: "POST", body: JSON.stringify({ set: now }) });
    }
    console.log("indexnow", ping.status, changed.length);
  } catch (e) {
    console.log("indexnow error", String(e).slice(0, 200));
  }
}

export default {
  async fetch(request, env, ctx) {
    if (isKitFilesPath(new URL(request.url).pathname)) {
      const out = withSecurityHeaders(await serveKitFiles(request, env), false);
      out.headers.set("Referrer-Policy", "no-referrer");
      return out;
    }
    const qa = !!(await pilotQAReason(request));
    return withSecurityHeaders(await handle(request, env, ctx, qa), qa);
  },
  // Cron (wrangler.toml [triggers]): retry First Seller welcomes skipped at the cap or on a 429/5xx,
  // and ping IndexNow for sitemap URLs whose lastmod changed.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(drainRetries(env, 10));
    ctx.waitUntil(indexNowPing(env));
  },
};
