// Kit (ConvertKit) v4 subscriber sync for /api/lead. Secrets live only as Worker secrets / vars
// (KIT_API_KEY required to enable). Never in git. Nothing runs unless KIT_API_KEY is set.
// Signup storage already happened before this runs; Kit errors never fail the lead.
//
// Kit v4: POST https://api.kit.com/v4/subscribers upserts by email_address.
// Auth header is X-Kit-Api-Key (not Authorization: Bearer).
// Optional: KIT_FORM_ID, KIT_TAG_ID, per-source tags, custom field key overrides.

const API = "https://api.kit.com/v4";
export const KIT_SYNC_SOURCES = new Set(["newsletter", "kit", "first_seller", "case_study_inline", "briefing_inline", "services_nl"]);

const SOURCE_TAG_ENV = {
  newsletter: "KIT_TAG_NEWSLETTER",
  case_study_inline: "KIT_TAG_NEWSLETTER",
  briefing_inline: "KIT_TAG_NEWSLETTER",
  services_nl: "KIT_TAG_NEWSLETTER",
  kit: "KIT_TAG_KIT",
  first_seller: "KIT_TAG_FIRST_SELLER",
};
const UTM_TAG_ENV = {
  linkedin: "KIT_TAG_UTM_LINKEDIN",
  x: "KIT_TAG_UTM_X",
  search: "KIT_TAG_UTM_SEARCH",
  tools: "KIT_TAG_UTM_TOOLS",
  partners: "KIT_TAG_UTM_PARTNERS",
  newsletter: "KIT_TAG_UTM_NEWSLETTER",
};

export function kitReady(env) {
  return !!(env && env.KIT_API_KEY);
}

function fieldKey(env, name, fallback) {
  const v = env && env[name];
  return (typeof v === "string" && v.trim()) ? v.trim() : fallback;
}

function tagId(env, name) {
  const v = env && env[name];
  if (v == null || v === "") return "";
  const s = String(v).trim();
  return /^[0-9]+$/.test(s) ? s : "";
}

// Build the Kit upsert body. Custom field keys default to source, utm_source, and the other
// attribution fields /api/lead already stores. Empty values are omitted.
export function kitSubscriberPayload(data, env = {}) {
  const fields = {};
  const put = (key, value) => {
    if (key && value) fields[key] = String(value);
  };
  put(fieldKey(env, "KIT_FIELD_SOURCE", "source"), data.source);
  put(fieldKey(env, "KIT_FIELD_UTM_SOURCE", "utm_source"), data.utm && data.utm.utm_source);
  put(fieldKey(env, "KIT_FIELD_UTM_MEDIUM", "utm_medium"), data.utm && data.utm.utm_medium);
  put(fieldKey(env, "KIT_FIELD_UTM_CAMPAIGN", "utm_campaign"), data.utm && data.utm.utm_campaign);
  put(fieldKey(env, "KIT_FIELD_UTM_CONTENT", "utm_content"), data.utm && data.utm.utm_content);
  put(fieldKey(env, "KIT_FIELD_UTM_TERM", "utm_term"), data.utm && data.utm.utm_term);
  put(fieldKey(env, "KIT_FIELD_PAGE", "page"), data.page);
  put(fieldKey(env, "KIT_FIELD_REF", "ref"), data.ref);
  // With a form, create unconfirmed subscribers so the form's double opt-in applies.
  const state = env && env.KIT_FORM_ID && /^[0-9]+$/.test(String(env.KIT_FORM_ID).trim()) ? "inactive" : "active";
  const body = { email_address: data.email, state };
  if (Object.keys(fields).length) body.fields = fields;
  return body;
}

export function kitFormPayload(data, referrer) {
  const body = { email_address: data.email };
  if (referrer) body.referrer = referrer;
  return body;
}

export function kitTagIds(data, env = {}) {
  const ids = [];
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id); };
  add(tagId(env, "KIT_TAG_ID"));
  add(tagId(env, SOURCE_TAG_ENV[data.source]));
  const utm = data.utm && data.utm.utm_source;
  if (utm) add(tagId(env, UTM_TAG_ENV[utm]));
  return ids;
}

async function kitCall(env, path, body) {
  const r = await fetch(API + path, {
    method: "POST",
    headers: { "X-Kit-Api-Key": env.KIT_API_KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  let json = null;
  try { json = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, json };
}

// Never throws. Returns { skipped } when Kit is unset or the source is not a list signup.
export async function kitSignup(env, data, opts = {}) {
  if (!kitReady(env)) return { skipped: "unset" };
  if (!data || !KIT_SYNC_SOURCES.has(data.source)) return { skipped: "source" };
  try {
    const payload = kitSubscriberPayload(data, env);
    let up = await kitCall(env, "/subscribers", payload);
    // Creating an inactive subscriber needs the subscribers:unsubscribe permission.
    // A restricted collection key can still create an active subscriber; Kit says
    // adding that subscriber to a double opt-in form still sends the confirmation email.
    if (up.status === 403 && payload.state === "inactive") {
      console.log("kit: key cannot create inactive subscribers, retrying as active");
      payload.state = "active";
      up = await kitCall(env, "/subscribers", payload);
    }
    // Custom fields must exist on the Kit account. If they do not, still put the email on the list.
    if (!up.ok && payload.fields) {
      console.log("kit: subscriber upsert with fields failed", up.status, "retrying without fields");
      up = await kitCall(env, "/subscribers", { email_address: data.email, state: payload.state });
    }
    if (!up.ok) {
      console.log("kit: subscriber upsert failed", up.status);
      return { ok: false, status: up.status };
    }
    const formId = tagId(env, "KIT_FORM_ID") || (env.KIT_FORM_ID && String(env.KIT_FORM_ID).trim());
    let form = null;
    if (formId && /^[0-9]+$/.test(formId)) {
      form = await kitCall(env, "/forms/" + formId + "/subscribers", kitFormPayload(data, opts.referrer));
      if (!form.ok) console.log("kit: add to form failed", form.status);
    }
    const tags = [];
    for (const id of kitTagIds(data, env)) {
      const t = await kitCall(env, "/tags/" + id + "/subscribers", { email_address: data.email });
      tags.push({ id, ok: t.ok, status: t.status });
      if (!t.ok) console.log("kit: tag failed", id, t.status);
    }
    return { ok: true, status: up.status, form, tags };
  } catch (e) {
    console.log("kit: error", String(e && e.message).slice(0, 200));
    return { skipped: "error" };
  }
}
