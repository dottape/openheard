import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { profile } from "../packages/db/src/community.ts";
import { migration, validate } from "./profile.mjs";

test("reject secrets, ambiguous identities and unsafe template fields", () => {
  validate(profile);
  for (const override of [
    { token:"private" }, { secondary:profile.primary }, { identityOrigin:"http://issuer.example" },
    { statsUrl:"https://name:password@stats.example" }, { signInPath:"/sign-in/email" },
    ...[{id:"both"}, {name:"*"}, {name:"Product'"}, {board:"rfc"}, {domain:"example.invalid/path"},
      {background:"url(bad)"}, {logoWidth:-5}].map(fields => ({primary:{...profile.primary,...fields}}))
  ]) assert.throws(() => validate({...profile,...override}));
});

test("migration selects exactly the product and combined subscriptions for a custom release", () => {
  const next = validate({...profile, primary:{...profile.primary, name:"Garden", id:"garden"}});
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE changelog_subscriber(workspace_id TEXT,email TEXT,confirmed_at INTEGER,UNIQUE(workspace_id,email));
    CREATE TABLE changelog_entry(id INTEGER PRIMARY KEY,workspace_id TEXT,title TEXT,author_id TEXT,published_at INTEGER,emailed_at INTEGER);
    CREATE TABLE user(id TEXT,email TEXT);
    CREATE TABLE email_optout(workspace_id TEXT,email TEXT,kind TEXT);
  `);
  for (const file of ["0023_subscriptions.sql","0024_mail_delivery.sql"]) {
    const sql = readFileSync(new URL("../packages/db/migrations/"+file,import.meta.url),"utf8");
    assert.equal(migration(sql,profile),sql);
    db.exec(migration(sql,next));
  }
  const insert = db.prepare("INSERT INTO changelog_subscriber(workspace_id,email,confirmed_at,product) VALUES('default',?,1,?)");
  for (const id of ["garden",next.secondary.id,"both"]) insert.run(id+"@example.invalid",id);
  db.exec("INSERT INTO changelog_entry VALUES(1,'default','Garden · Release',NULL,1,NULL); UPDATE changelog_entry SET emailed_at=2;");
  assert.deepEqual(db.prepare("SELECT product FROM mail_dispatch").all().map(row=>row.product), ["garden","garden"]);
  db.close();
});
