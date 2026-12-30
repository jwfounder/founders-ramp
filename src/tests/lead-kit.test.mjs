// Local tests for /api/lead newsletter + kit sources, UTM capture, and env-gated Kit v4 sync.
// Run: node --test src/tests/lead-kit.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { kitSubscriberPayload, kitFormPayload, kitTagIds, kitSignup, kitReady, KIT_SYNC_SOURCES } from "../email/kit.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = mkdtempSync(join(tmpdir(), "fr-lead-"));
cpSync(join(root, "src"), tmp, { recursive: true });
writeFileSync(join(tmp, "package.json"), '{"type":"module"}');
const worker = (await import(pathToFileURL(join(tmp, "worker.js")).href)).default;

function makeEnv(extra = {}) {
  const added = [];
  const stub = {
    fetch: async (u, init) => {
      if (String(u) === "https://fr-store/add") { added.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
      return new Response("nf", { status: 404 });
    },
  };
  return {
    added,
    FR_STORE: { idFromName: () => "id", get: () => stub },
    ASSETS: { fetch: async () => new Response("Not found page", { status: 404, headers: { "content-type": "text/plain" } }) },
    ...extra,
  };
}

async function postLead(fields, { env = makeEnv(), referer = "https://www.foundersramp.net/briefing/?utm_source=linkedin&utm_medium=social&utm_campaign=signup-cta-wk&utm_content=footer&utm_term=ae&ref=acme-cfo", origin = "https://www.foundersramp.net" } = {}) {
  const waits = [];
  const body = new URLSearchParams({ website: "", ...fields });
  const res = await worker.fetch(new Request("https://www.foundersramp.net/api/lead", {
    method: "POST",
    headers: { origin, referer, "content-type": "application/x-www-form-urlencoded" },
    body,
  }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return { res, env, loc: res.headers.get("location"), lead: env.added.find((r) => r.kind === "lead") };
}

test("newsletter signup stores UTM, ref, page and redirects back with nl=1", async () => {
  const { res, loc, lead } = await postLead({
    email: "Pat@Acme.io", source: "newsletter", page: "briefing",
  });
  assert.equal(res.status, 303);
  assert.equal(loc, "https://www.foundersramp.net/briefing/?nl=1#nl-h");
  assert.equal(lead.data.email, "pat@acme.io");
  assert.equal(lead.data.source, "newsletter");
  assert.equal(lead.data.page, "briefing");
  assert.deepEqual(lead.data.utm, {
    utm_source: "linkedin", utm_medium: "social", utm_campaign: "signup-cta-wk", utm_content: "footer", utm_term: "ae",
  });
  assert.equal(lead.data.ref, "acme-cfo");
});

test("newsletter form fields supply UTM when present", async () => {
  const { lead, loc } = await postLead({
    email: "a@acme.com", source: "newsletter", page: "home",
    utm_source: "x", utm_medium: "social", utm_campaign: "signup-cta-wk", utm_content: "reply", ref: "partner-one",
  }, { referer: "https://www.foundersramp.net/" });
  assert.equal(loc, "https://www.foundersramp.net/?nl=1#nl-foot"); // footer signup lands on the footer form
  assert.equal(lead.data.utm.utm_source, "x");
  assert.equal(lead.data.utm.utm_content, "reply");
  assert.equal(lead.data.ref, "partner-one");
});

test("kit signup stores source=kit and redirects to /kit/thanks/", async () => {
  const { loc, lead } = await postLead({
    email: "kit@acme.com", source: "kit", page: "kit",
  }, { referer: "https://www.foundersramp.net/kit/?utm_source=search&utm_medium=answers&utm_campaign=first-sales-hire-kit-30d&utm_content=founding-ae-salary" });
  assert.equal(loc, "https://www.foundersramp.net/kit/thanks/");
  assert.equal(lead.data.source, "kit");
  assert.equal(lead.data.page, "kit");
  assert.equal(lead.data.utm.utm_source, "search");
  assert.equal(lead.data.utm.utm_campaign, "first-sales-hire-kit-30d");
  assert.equal(lead.data.utm.utm_content, "founding-ae-salary");
});

test("kit invalid email returns to /kit/?sent=0 and stores nothing", async () => {
  const { loc, env } = await postLead({ email: "not-an-email", source: "kit", page: "kit" }, { referer: "https://www.foundersramp.net/kit/" });
  assert.equal(loc, "https://www.foundersramp.net/kit/?sent=0#kit-signup"); // land on the form so the error is on screen
  assert.equal(env.added.length, 0);
});

test("first_seller keeps existing thanks redirect and still stores UTM from the Referer", async () => {
  const { loc, lead } = await postLead({
    email: "fs@acme.com", source: "first_seller", page: "home",
  }, { referer: "https://www.foundersramp.net/?utm_source=tools&utm_medium=calculator&utm_campaign=first-sales-hire-kit-30d" });
  assert.equal(loc, "https://www.foundersramp.net/?fs=1#fs-h");
  assert.equal(lead.data.source, "first_seller");
  assert.equal(lead.data.utm.utm_source, "tools");
});

test("deal_read still redirects to /?sent=1", async () => {
  const { loc, lead } = await postLead({
    email: "dr@acme.com", source: "deal_read", page: "home",
    dr_stage: "First call done", dr_problem: "p", dr_people: "p", dr_next: "n",
  }, { referer: "https://www.foundersramp.net/" });
  assert.equal(loc, "https://www.foundersramp.net/?sent=1#form-h");
  assert.equal(lead.data.source, "deal_read");
});

test("KIT_API_KEY unset: newsletter still succeeds and Kit is not called", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o) => { calls.push(String(u)); return orig(u, o); };
  try {
    const { res, loc, lead } = await postLead({ email: "n@acme.com", source: "newsletter", page: "briefing" });
    assert.equal(res.status, 303);
    assert.equal(loc, "https://www.foundersramp.net/briefing/?nl=1#nl-h");
    assert.equal(lead.data.source, "newsletter");
    assert.equal(calls.filter((u) => u.includes("api.kit.com")).length, 0);
  } finally {
    globalThis.fetch = orig;
  }
});

test("Kit payload records source and utm_source on the v4 upsert body", () => {
  const data = {
    email: "pat@acme.io", source: "newsletter", page: "briefing", ref: "acme-cfo",
    utm: { utm_source: "linkedin", utm_medium: "social", utm_campaign: "signup-cta-wk", utm_content: "footer", utm_term: "ae" },
  };
  const body = kitSubscriberPayload(data, {});
  assert.equal(body.email_address, "pat@acme.io");
  assert.equal(body.state, "active");
  assert.equal(body.fields.source, "newsletter");
  assert.equal(body.fields.utm_source, "linkedin");
  assert.equal(body.fields.utm_medium, "social");
  assert.equal(body.fields.page, "briefing");
  assert.equal(body.fields.ref, "acme-cfo");
  const kit = kitSubscriberPayload({ ...data, source: "kit", utm: { utm_source: "search" } }, {});
  assert.equal(kit.fields.source, "kit");
  assert.equal(kit.fields.utm_source, "search");
  const fs = kitSubscriberPayload({ ...data, source: "first_seller", utm: { utm_source: "tools" } }, { KIT_FIELD_SOURCE: "signup_source" });
  assert.equal(fs.fields.signup_source, "first_seller");
  assert.equal(fs.fields.source, undefined);
  assert.deepEqual(kitFormPayload(data, "https://www.foundersramp.net/briefing/?utm_source=linkedin"), {
    email_address: "pat@acme.io",
    referrer: "https://www.foundersramp.net/briefing/?utm_source=linkedin",
  });
  assert.deepEqual(kitTagIds(data, { KIT_TAG_ID: "11", KIT_TAG_NEWSLETTER: "22", KIT_TAG_UTM_LINKEDIN: "33" }), ["11", "22", "33"]);
  assert.equal(kitReady({}), false);
  assert.equal(kitReady({ KIT_API_KEY: "k" }), true);
  assert.deepEqual([...KIT_SYNC_SOURCES].sort(), ["briefing_inline", "case_study_inline", "first_seller", "kit", "newsletter", "services_nl"]);
});

test("Kit enabled: /api/lead upserts the subscriber with X-Kit-Api-Key and source fields", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => {
    calls.push({ u: String(u), method: o.method || "GET", headers: o.headers || {}, body: o.body ? JSON.parse(o.body) : null });
    return Response.json({ subscriber: { id: 1 } }, { status: 200 });
  };
  try {
    const env = makeEnv({ KIT_API_KEY: "kit-test-key", KIT_FORM_ID: "99", KIT_TAG_NEWSLETTER: "22", KIT_TAG_UTM_LINKEDIN: "33" });
    const { loc, lead } = await postLead({ email: "pat@acme.io", source: "newsletter", page: "briefing" }, { env });
    assert.equal(loc, "https://www.foundersramp.net/briefing/?nl=1#nl-h");
    assert.equal(lead.data.source, "newsletter");
    const upsert = calls.find((c) => c.u === "https://api.kit.com/v4/subscribers");
    assert.ok(upsert, "upsert called");
    assert.equal(upsert.headers["X-Kit-Api-Key"], "kit-test-key");
    assert.equal(upsert.body.email_address, "pat@acme.io");
    assert.equal(upsert.body.fields.source, "newsletter");
    assert.equal(upsert.body.fields.utm_source, "linkedin");
    const form = calls.find((c) => c.u === "https://api.kit.com/v4/forms/99/subscribers");
    assert.ok(form);
    assert.equal(form.body.email_address, "pat@acme.io");
    assert.ok(calls.some((c) => c.u === "https://api.kit.com/v4/tags/22/subscribers"));
    assert.ok(calls.some((c) => c.u === "https://api.kit.com/v4/tags/33/subscribers"));
  } finally {
    globalThis.fetch = orig;
  }
});

test("Kit enabled: kit and first_seller sources sync; deal_read does not", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => {
    calls.push({ u: String(u), body: o.body ? JSON.parse(o.body) : null });
    return Response.json({ subscriber: { id: 1 } });
  };
  try {
    const env = makeEnv({ KIT_API_KEY: "k" });
    await postLead({ email: "kit@acme.com", source: "kit", page: "kit" }, { env, referer: "https://www.foundersramp.net/kit/?utm_source=partners&ref=acme" });
    await postLead({ email: "fs@acme.com", source: "first_seller", page: "home" }, { env, referer: "https://www.foundersramp.net/?utm_source=tools" });
    await postLead({
      email: "dr@acme.com", source: "deal_read", page: "home",
      dr_stage: "First call done", dr_problem: "p", dr_people: "p", dr_next: "n",
    }, { env, referer: "https://www.foundersramp.net/" });
    const sources = calls.filter((c) => c.u.endsWith("/subscribers")).map((c) => c.body.fields.source);
    assert.deepEqual(sources, ["kit", "first_seller"]);
  } finally {
    globalThis.fetch = orig;
  }
});

test("Kit field upsert failure retries without fields and still succeeds the signup", async () => {
  const bodies = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => {
    const body = o.body ? JSON.parse(o.body) : null;
    bodies.push(body);
    if (String(u).endsWith("/subscribers") && body && body.fields) return Response.json({ errors: ["unknown field"] }, { status: 422 });
    return Response.json({ subscriber: { id: 1 } });
  };
  try {
    const env = makeEnv({ KIT_API_KEY: "k" });
    const { loc, lead } = await postLead({ email: "pat@acme.io", source: "newsletter", page: "briefing" }, { env });
    assert.equal(loc, "https://www.foundersramp.net/briefing/?nl=1#nl-h");
    assert.equal(lead.data.email, "pat@acme.io");
    assert.equal(bodies.length, 2);
    assert.ok(bodies[0].fields);
    assert.equal(bodies[1].fields, undefined);
    assert.equal(bodies[1].email_address, "pat@acme.io");
  } finally {
    globalThis.fetch = orig;
  }
});

test("kitSignup is a no-op without KIT_API_KEY", async () => {
  const r = await kitSignup({}, { email: "a@b.com", source: "newsletter", utm: {} });
  assert.deepEqual(r, { skipped: "unset" });
});

test("briefing and kit pages post to /api/lead with the planned sources", () => {
  const briefing = readFileSync(join(root, "briefing/index.html"), "utf8");
  assert.ok(briefing.includes('action="/api/lead"'));
  assert.ok(briefing.includes('name="source" type="hidden" value="newsletter"'));
  assert.ok(briefing.includes('name="page" type="hidden" value="briefing"'));
  const kit = readFileSync(join(root, "kit/index.html"), "utf8");
  assert.ok(kit.includes('value="kit"'));
  assert.ok(kit.includes("Sign me up")); // button no longer promises delivery of unreviewed templates
  assert.ok(kit.includes("The first-sales-hire kit"));
  const thanks = readFileSync(join(root, "kit/thanks/index.html"), "utf8");
  assert.ok(thanks.includes("noindex"));
  const workerSrc = readFileSync(join(root, "src/worker.js"), "utf8");
  assert.ok(workerSrc.includes('value="newsletter"'));
  assert.ok(workerSrc.includes("FOOTER_SIGNUP"));
  for (const html of [briefing, kit, thanks, workerSrc]) {
    assert.ok(!/FinRep/i.test(html));
    assert.ok(!/write it down/i.test(html));
  }
});

for (const restricted of [false, true]) {
 test("Kit form signup prefers inactive subscribers; restricted key: " + restricted, async () => {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, opts) => {
   const body = JSON.parse(opts.body);
   calls.push({ u: String(u), body });
   if (String(u).endsWith("/v4/subscribers")) {
    if (restricted && body.state === "inactive") return Response.json({ errors: ["missing scope"] }, { status: 403 });
    if (body.fields) return Response.json({ errors: ["unknown field"] }, { status: 422 });
   }
   return Response.json({ subscriber: { id: 1 } });
  };
  try {
   const r = await kitSignup({ KIT_API_KEY: "k", KIT_FORM_ID: "10364861" }, { email: "pat@example.com", source: "kit", utm: {} });
   assert.equal(r.ok, true);
   const states = calls.filter(c => c.u.endsWith("/v4/subscribers")).map(c => c.body.state);
   assert.deepEqual(states, restricted ? ["inactive", "active", "active"] : ["inactive", "inactive"]);
   assert.equal(calls.at(-1).u, "https://api.kit.com/v4/forms/10364861/subscribers");
  } finally {
   globalThis.fetch = orig;
  }
 });
}

test("inline newsletter cards store distinct attribution, preserve incoming UTMs, and reach Kit", async () => {
  const cases = [
    ["case_study_inline", "/case-studies/ai-enterprise-compliance/", "case-studies/ai-enterprise-compliance/index.html"],
    ["briefing_inline", "/briefing/", "briefing/index.html"],
  ];
  for (const [source, path, file] of cases) {
    assert.ok(readFileSync(join(root, file), "utf8").includes('name="source" type="hidden" value="' + source + '"'));
    const calls = [];
    const orig = globalThis.fetch;
    globalThis.fetch = async (u, o = {}) => {
      calls.push({ u: String(u), body: o.body ? JSON.parse(o.body) : null });
      return Response.json({ subscriber: { id: 1 } });
    };
    try {
      const env = makeEnv({ KIT_API_KEY: "test-key", KIT_FORM_ID: "10364861", KIT_TAG_NEWSLETTER: "22" });
      const direct = await postLead({ email: "pat@acme.io", source, page: "" }, { env, referer: "https://www.foundersramp.net" + path });
      assert.equal(direct.loc, "https://www.foundersramp.net" + path + "?nl=1#nl-inline");
      assert.equal(direct.lead.data.source, source);
      assert.deepEqual(direct.lead.data.utm, { utm_source: source, utm_medium: "inline", utm_campaign: "fr_weekly", utm_content: source });
      const upsert = calls.find((c) => c.u === "https://api.kit.com/v4/subscribers");
      assert.equal(upsert.body.fields.source, source);
      assert.ok(calls.some((c) => c.u === "https://api.kit.com/v4/forms/10364861/subscribers"));
      assert.ok(calls.some((c) => c.u === "https://api.kit.com/v4/tags/22/subscribers"));
    } finally { globalThis.fetch = orig; }
    const incoming = await postLead({ email: "pat@acme.io", source });
    assert.equal(incoming.lead.data.source, source);
    assert.deepEqual(incoming.lead.data.utm, { utm_source: "linkedin", utm_medium: "social", utm_campaign: "signup-cta-wk", utm_content: "footer", utm_term: "ae" });
    const partial = await postLead({ email: "pat@acme.io", source, utm_source: "x" });
    assert.deepEqual(partial.lead.data.utm, { utm_source: "x", utm_content: source });
    const bad = await postLead({ email: "bad", source });
    assert.equal(bad.loc, "https://www.foundersramp.net" + path + "?nl=0#nl-inline");
  }
});
