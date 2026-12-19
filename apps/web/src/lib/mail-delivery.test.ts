import { senderFor } from "@openheard/db/community-mail";
import { profile } from "@openheard/db/community";
import { DatabaseSync } from "node:sqlite";
import { readFileSync,readdirSync } from "node:fs";
import { beforeEach,afterEach,expect,it,vi } from "vitest";
import { collectDelivery, dailyLimit, dispatchReleases } from "./mail-delivery";

const last = profile.products.at(-1)!;
vi.mock("@openheard/env/server", () => ({ env: {} }));
let sql: DatabaseSync;
const sender = vi.fn();
const root = new URL("../../../../packages/db/migrations/",import.meta.url);
function prepare(query:string) {
  function bind(...args: (number|string)[]) {
    const stmt = sql.prepare(query);
    const params = Object.fromEntries(args.map((a,i)=>[i+1,a]));
    return {
      first:()=>query.includes("?1") ? stmt.get(params) : stmt.get(...args),
      all:()=>({results:stmt.all(...args)}),run:()=>stmt.run(...args),
    };
  }
  return {...bind(),bind};
}
const db = { prepare, batch:(stmts:{run:()=>void}[])=>stmts.map(stmt=>stmt.run()) } as unknown as D1Database;
const run = () => dispatchReleases({ DB:db, BETTER_AUTH_URL:"https://" + profile.host, BETTER_AUTH_SECRET:"test-only", NEWS_EMAIL:{ send:sender } as unknown as SendEmail });
function signup(email:string,product="both",confirmed=true) {
  sql.prepare("INSERT INTO changelog_subscriber(workspace_id,email,product,confirmed_at) VALUES('default',?,?,?)").run(email,product,confirmed?1:null);
}
function release(product:string=last.name) {
  sql.prepare("INSERT INTO changelog_entry(workspace_id,title,body,published_at) VALUES ('default',?,'Read me',unixepoch()*1000)").run(product+" · Update");
  sql.exec("UPDATE changelog_entry SET emailed_at=published_at WHERE id=last_insert_rowid()");
}
function event(kind="delivered",eventId="event-1") {
  return {body:{type:"cf.email.sending.message."+kind,source:{type:"email.sending",domain:senderFor(last, "release").split("@")[1]},payload:{
    eventId,sender:senderFor(last, "release"),recipient:"hidden@example.org",subject:"private"
  }}};
}
beforeEach(()=>{
  sql=new DatabaseSync(":memory:");
  for (const name of readdirSync(root).filter(n=>n.endsWith(".sql")).sort()) sql.exec(readFileSync(new URL(name,root),"utf8"));
  sql.exec("PRAGMA foreign_keys=ON; INSERT OR IGNORE INTO workspace(id,name) VALUES ('default','Example')");
  sender.mockReset().mockResolvedValue({messageId:"ok"});
});
afterEach(()=>sql.close());

it("snapshots the intended audience and rechecks preferences before sending",async()=>{
  signup("correct@example.org",last.id);signup("off@example.org");signup("pending@example.org","both",false);
  if (profile.products.length > 1) {
    signup("change@example.org");
    signup("other@example.org",profile.products[0].id);
  }
  release();
  signup("later@example.org");
  sql.exec(`DELETE FROM changelog_subscriber WHERE email='off@example.org'; UPDATE changelog_subscriber SET product='${profile.products[0].id}' WHERE email='change@example.org'`);
  await run();await run();
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0][0]).toMatchObject({to:"correct@example.org",from:{email:senderFor(last, "release")}});
  expect(sender.mock.calls[0][0].headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
});

it("starts at five per cycle and 25 per day per product, then grows only with clean days",async()=>{
  for (let i=0;i<32;i++) signup("reader"+i+"@example.org");
  release();
  await run();expect(sender).toHaveBeenCalledTimes(5);
  for(let i=0;i<6;i++) await run();
  expect(sender).toHaveBeenCalledTimes(25);
  sql.exec(`INSERT INTO mail_events VALUES('clean','${last.id}','delivered',unixepoch('now','-1 day'))`);
  await run();expect(sender).toHaveBeenCalledTimes(30);
  expect([0,1,2,3,4,50].map(n=>dailyLimit(n,0,0))).toEqual([25,50,100,200,300,300]);
  expect(dailyLimit(1,0,2)).toBe(0);
});

it("rejects a mismatched domain or an unconfigured sender", async () => {
  const wrongDomain = event("complained", "wrong-domain");
  wrongDomain.body.source.domain = "not-" + wrongDomain.body.source.domain;
  const wrongMailbox = event("complained", "wrong-mailbox");
  wrongMailbox.body.payload.sender = "!unconfigured@" + wrongMailbox.body.source.domain;
  await collectDelivery(db, [wrongDomain, wrongMailbox]);
  expect(sql.prepare("SELECT count(*) n FROM mail_events").get()?.n).toBe(0);
});

it("counts events once without personal details and stops only the affected sender",async()=>{
  await collectDelivery(db,[event("complained"),event("complained"),event("unknown","other"),{body:null}]);
  const rows=sql.prepare("SELECT * FROM mail_events").all();
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/hidden|private|@/);
  signup("fan@example.org");
  for (const product of profile.products) release(product.name);
  await run();
  expect(sender.mock.calls.map(([message]) => message.from.email).sort()).toEqual(
    profile.products.filter(({ id }) => id !== last.id).map((product) => senderFor(product, "release")).sort()
  );
});

it("does not repeat ambiguous sends or send a withdrawn release",async()=>{
  signup("reader@example.org");release();
  sender.mockRejectedValueOnce(new Error("lost"));
  await run();await run();
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sql.prepare("SELECT count(*) n FROM mail_events WHERE kind='error'").get()?.n).toBe(1);
  release();sql.exec("UPDATE changelog_entry SET published_at=NULL");await run();
  expect(sender).toHaveBeenCalledTimes(1);
});
