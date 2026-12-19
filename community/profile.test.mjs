import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { profile } from "../packages/db/src/community.ts";
import { migration, validate, normalize, categorySeed, logoModule } from "./profile.mjs";
import { senderFor } from "../packages/db/src/community-mail.ts";

const products = ["Garden", "Field", "Forest"].map(name => ({
  id: name.toLowerCase(), name, domain: name.toLowerCase() + ".example",
  logoWidth: 72, logoHeight: 72, background: "#111111", foreground: "#ffffff",
}));
const { hostedLoginOrigin, hostedOAuthClientId, oauthOnly, ...base } = profile;
const single = { ...base, products:products.slice(0,1), categories:[], authProviders:["magic-link"] };

test("only explicit providers, known category products and safe fields reach the build", () => {
  validate(profile);
  validate(single);
  validate({ ...profile, authProviders:["community"], hostedLoginOrigin: "https://login.example" });
  for (const origin of ["http://login.example", "https://" + profile.host, "https://login.example/other"]) {
    assert.throws(() => validate({ ...profile, authProviders:["community"], hostedLoginOrigin: origin }));
  }
  assert.throws(() => validate({ ...single, hostedLoginOrigin: "https://login.example" }));
  validate({ ...single, authProviders:["password","google","magic-link"] });
  for (const override of [
    { token:"private" }, { products:[] }, { products:[products[0],products[0]] },
    { identityOrigin:"http://issuer.example" }, { statsUrl:"https://name:password@stats.example" },
    { signInPath:"/sign-in/email" }, { signInPath:"/sign-in/social" }, { signInPath:"/sign-in/magic-link" },
    ...[[],["community","google"],["google","google"],["unsupported"]].map(authProviders=>({authProviders})),
    ...[{id:"both"},{name:"*"},{id:"../file"},{name:"A\nB"},{domain:"example.invalid/path"},
      {background:"url(bad)"},{logoWidth:-5},{senderLocalPart:"a@b"},{newsletterDomain:"bad/path"},
      {senderName:"Test\r\nTo: bad"}].map(fields => ({products:[{...products[0],...fields}]})),
    ...[{product:"unknown"}, {link:"javascript:alert(0)"}, {kind:"bad"}, {secret:"private"}]
      .map(fields=>({categories:[{id:"support",name:"Support",...fields}]})),
    {products:products.map(p=>({...p,newsletterDomain:"news.example"}))},
  ]) assert.throws(() => validate({...single,...override}));
});

test("legacy profiles keep two products, the existing provider and category mappings", () => {
  const {products: _,categories,authProviders,...settings} = base;
  const legacy = normalize({...settings,primary:{...products[0],board:"docs"},secondary:{...products[1],board:"player"}});
  assert.deepEqual(legacy.authProviders,["community"]);
  assert.deepEqual(legacy.products,products.slice(0,2));
  assert.equal(legacy.categories.find(c=>c.id==="player").product,"field");
  assert.equal(legacy.categories.length,7);
  assert.throws(()=>normalize({...legacy,primary:products[0]}));
});

test("shared newsletter domain supports distinct sender addresses", () => {
  const brands = products.map(p=>({...p,newsletterDomain:"news.example",newsletterLocalPart:p.id}));
  validate({...single,products:brands});
  assert.equal(senderFor(brands[2],"release"),"forest@news.example");
  assert.equal(senderFor(brands[2],"confirmation"),"updates@forest.example");
  assert.equal(logoModule(brands).match(/png\?inline/g).length,3);
});

const migrations = new URL("../packages/db/migrations/",import.meta.url);
for (const count of [1,2,3]) test("materialize, seed and publish with "+count+" products", () => {
  const list = products.slice(0,count);
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of readdirSync(migrations).filter(f=>f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file,migrations),"utf8");
    if (!/^002[34]_/.test(file)) { db.exec(sql); continue; }
    assert.equal(migration(sql,profile.products,profile.products),sql);
    db.exec(migration(sql,profile.products,list));
  }
  db.exec("INSERT INTO workspace(id) VALUES ('default')");
  const seed = categorySeed([{id:"feedback", name:"What's new"}]);
  db.exec(seed);
  db.exec("UPDATE board SET name='Local name' WHERE id='feedback'");
  db.exec(seed);
  assert.equal(db.prepare("SELECT name FROM board WHERE id='feedback'").get().name,"Local name");
  const insert = db.prepare("INSERT INTO changelog_subscriber(workspace_id,email,confirmed_at,product) VALUES('default',?,1,?)");
  for (const id of [...list.map(p=>p.id),"both"]) insert.run(id+"@example.invalid",id);
  assert.throws(()=>insert.run("unknown@example.invalid","unknown"));
  const publish = db.prepare("INSERT INTO changelog_entry(title,published_at) VALUES(?,1)");
  for (const item of list) publish.run(item.name+" · Release");
  publish.run("Unknown · Release");
  db.exec("UPDATE changelog_entry SET emailed_at=2");
  const queued = db.prepare("SELECT email FROM mail_dispatch WHERE product=? ORDER BY email");
  for (const item of list) {
    assert.deepEqual(queued.all(item.id).map(r=>r.email),["both@example.invalid",item.id+"@example.invalid"]);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_dispatch").get().n,count*2);
  db.close();
});

test("OAuth clients require an explicit hosted issuer and safe public ID", () => {
  const client = { ...base, authProviders: ["community"], hostedOAuthClientId: "forum-web" };
  assert.throws(() => validate(client));
  assert.throws(() => validate({ ...base, oauthOnly: true }));
  assert.throws(() => validate({ ...base, oauthOnly: "false" }));
  validate({ ...single, oauthOnly: false });
  validate({ ...client, hostedLoginOrigin: "https://login.example", oauthOnly: true });
  validate({ ...client, hostedLoginOrigin: "https://login.example" });
  assert.throws(() => validate({ ...client, hostedLoginOrigin: "https://login.example", hostedOAuthClientId: "x&y" }));
});
