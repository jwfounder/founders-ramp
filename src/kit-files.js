// Subscriber-only kit. Files live in KV; the access token is a Worker secret.
const FILES = new Map([
  ["First-Sales-Hire-Kit-v3.pdf", ["Complete First-Sales-Hire Kit", "Founders-Ramp-First-Sales-Hire-Kit.pdf"]],
  ["01-job-description.pdf", ["Founding AE job description", "Founders-Ramp-Founding-AE-Job-Description.pdf"]],
  ["02-interview-scorecard.pdf", ["Interview scorecard", "Founders-Ramp-Interview-Scorecard.pdf"]],
  ["03-comp-plan-guide.pdf", ["Comp plan guide", "Founders-Ramp-Compensation-Plan-Guide.pdf"]],
  ["04-90-day-ramp-plan.pdf", ["90-day ramp plan", "Founders-Ramp-90-Day-Ramp-Plan.pdf"]],
]);

export function isKitFilesPath(path) {
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch {}
  return [path, decoded].some(p => {
    const n = p.replace(/\/{2,}/g, "/").toLowerCase();
    return n === "/kit/files" || n.startsWith("/kit/files/");
  });
}

async function matches(a, b) {
  if (typeof b !== "string" || !/^[a-f0-9]{32}$/.test(b) || !/^[a-f0-9]{32}$/.test(a)) return false;
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const xx = new Uint8Array(x), yy = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xx.length; i++) diff |= xx[i] ^ yy[i];
  return diff === 0;
}

function page() {
  const base = "";
  const [combined, ...rest] = [...FILES.entries()];
  const rows = rest.map(([file, [label]], i) =>
    '<li><a href="' + base + file + '" rel="noreferrer"><span class="num">0' + (i + 1) + '</span><span>' + label + '</span><span class="pdf">PDF</span></a></li>'
  ).join("");
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
    '<title>First-Sales-Hire Kit · Founders Ramp</title><link rel="stylesheet" href="/css/fonts.css?v=b1"><link rel="icon" href="/favicon.ico">' +
    '<style>*{box-sizing:border-box}body{margin:0;background:#FAF8F3;color:#161616;font-family:Inter,Arial,Helvetica,sans-serif}' +
    '.top{max-width:960px;margin:auto;padding:24px 28px}.top img{display:block;width:210px;height:auto}' +
    'header.hero{background:#161616;color:#FAF8F3;border-bottom:6px solid #C4A04A}header.hero>div,main{max-width:960px;margin:auto;padding:48px 28px}' +
    '.kicker{margin:0 0 14px;color:#C4A04A;font-size:13px;font-weight:800;letter-spacing:.1em;text-transform:uppercase}' +
    'h1{font-family:"Libre Franklin",Arial,sans-serif;font-size:clamp(38px,7vw,68px);line-height:1.02;letter-spacing:-1.5px;margin:0 0 20px}' +
    '.hero p:last-child{margin:0;font-size:18px;line-height:1.5;max-width:650px}.button{display:inline-block;background:#234A70;color:#fff;padding:17px 24px;text-decoration:none;font-weight:800;font-size:17px}' +
    'h2{font-family:"Libre Franklin",Arial,sans-serif;margin:42px 0 16px;font-size:25px}ul{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:1fr 1fr;gap:14px}' +
    'li a{display:flex;align-items:center;gap:16px;background:#F1ECE0;border-top:4px solid #234A70;padding:22px 18px;min-height:90px;color:#161616;text-decoration:none;font-weight:700;line-height:1.3}' +
    'li a:hover,.button:hover{filter:brightness(.92)}a:focus-visible{outline:3px solid #9B2F2F;outline-offset:3px}.num{font-size:28px;font-weight:800;color:#9B2F2F}.pdf{margin-left:auto;font-size:12px;color:#234A70}' +
    'footer{background:#161616;color:#FAF8F3;padding:24px 28px;text-align:center;font-size:14px}@media(max-width:640px){ul{grid-template-columns:1fr}.top{padding:20px 18px}header.hero>div,main{padding:32px 18px}.button{display:block;text-align:center}}</style>' +
    '</head><body><div class="top"><img src="/assets/fr-lockup.png" alt="Founders Ramp" width="210"></div>' +
    '<header class="hero"><div><p class="kicker">For subscribers</p><h1>First-Sales-Hire Kit</h1>' +
    '<p>This kit is for enterprise software founders who still close every deal themselves and are getting ready to hire their first seller.</p></div></header>' +
    '<main><a class="button" href="' + combined[0] + '" rel="noreferrer">Open the complete kit (PDF)</a>' +
    '<h2>Individual templates</h2><ul>' + rows + '</ul></main><footer>© 2026 Founders Ramp</footer></body></html>';
}

export async function serveKitFiles(request, env) {
  const headers = new Headers({
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  });
  const notFound = () => new Response(request.method === "HEAD" ? null : "Not found", {
    status: 404, headers: new Headers([...headers, ["Content-Type", "text/plain; charset=utf-8"]]),
  });
  if (request.method !== "GET" && request.method !== "HEAD") return notFound();
  const path = new URL(request.url).pathname;
  const m = path.match(/^\/kit\/files\/([^/]+)\/([^/]*)$/);
  if (!m || !(await matches(m[1], env && env.KIT_FILE_TOKEN))) return notFound();

  if (m[2] === "") {
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Content-Disposition", 'inline; filename="Founders-Ramp-First-Sales-Hire-Kit.html"');
    return new Response(request.method === "HEAD" ? null : page(), { status: 200, headers });
  }
  const file = FILES.get(m[2]);
  if (!file || !env.FR_PRIVATE_FILES) return notFound();
  try {
    const data = await env.FR_PRIVATE_FILES.get("kit/" + m[2], { type: "arrayBuffer" });
    if (!data) return notFound();
    headers.set("Content-Type", "application/pdf");
    headers.set("Content-Length", String(data.byteLength));
    headers.set("Content-Disposition", 'inline; filename="' + file[1] + '"');
    return new Response(request.method === "HEAD" ? null : data, { status: 200, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
