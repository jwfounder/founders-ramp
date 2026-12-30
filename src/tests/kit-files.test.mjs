import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

test("private kit routes require the secret token and allow only known files", async () => {
 const token = "a".repeat(32);
 const reads = [];
 const env = {
  KIT_FILE_TOKEN: token,
  FR_PRIVATE_FILES: { async get(key) { reads.push(key); return new TextEncoder().encode("%PDF-test").buffer; } },
  ASSETS: { fetch() { throw new Error("private route fell through to assets"); } },
 };
 const get = (p, e = env, method = "GET") => worker.fetch(new Request("https://www.foundersramp.net" + p, { method }), e, { waitUntil() {} });
 const page = await get("/kit/files/" + token + "/");
 assert.equal(page.status, 200);
 const html = await page.text();
 const files = ["First-Sales-Hire-Kit-v3.pdf","01-job-description.pdf","02-interview-scorecard.pdf","03-comp-plan-guide.pdf","04-90-day-ramp-plan.pdf"];
 for (const f of files) {
  assert.ok(html.includes('href="' + f + '"'));
  const r = await get("/kit/files/" + token + "/" + f);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.match(r.headers.get("content-disposition"), /^inline; filename="Founders-Ramp-/);
 }
 assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
 assert.equal(page.headers.get("referrer-policy"), "no-referrer");
 reads.length = 0;
 for (const p of ["/kit/files","/kit/files/","/kit/files/"+token,"/kit/files/"+"b".repeat(32)+"/","/kit/files/"+"b".repeat(32)+"/"+files[0],"/kit/files/"+token+"/other.pdf","/kit/files/"+token+"/__proto__","/kit//files/"+token+"/","/kit%2ffiles/"+token+"/"]) {
  const r=await get(p);
  assert.equal(r.status,404,p);
  assert.equal(r.headers.get("x-robots-tag"),"noindex, nofollow");
 }
 assert.equal((await get("/kit/files/"+token+"/", {...env,KIT_FILE_TOKEN:undefined})).status,404);
 assert.equal((await get("/kit/files/"+token+"/",env,"POST")).status,404);
 assert.equal(reads.length,0);
});
