import { senderFor } from "@openheard/db/community-mail";
import { sendUpdate } from "./email";
import { unsubLinks } from "./email-token";
import { changelogEmail } from "./notify-email";
import { publications, releaseProduct } from "./products";
import type { Publication } from "./mail-brand";

const kinds = ["delivered", "bounced", "complained", "deferred", "failed", "rejected"];
const senders = new Map(publications.map(product => [senderFor(product, "release"), product.id]));

export async function collectDelivery(db: D1Database, messages: readonly {body: unknown}[]) {
  const events = [];
  for (const { body } of messages) {
    const event = body as { type?: string; source?: { type: string; domain: string }; payload?: { sender: string; eventId: string } };
    const source = event?.source;
    const sender = event?.payload?.sender;
    if (source?.type !== "email.sending" || typeof sender !== "string" || sender.split("@")[1] !== source.domain) continue;
    const product = senders.get(sender);
    if (!product) continue;
    const kind = kinds.find((k) => event.type === "cf.email.sending.message." + k);
    const id = event.payload?.eventId;
    if (!kind || typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) continue;
    events.push(db.prepare("INSERT OR IGNORE INTO mail_events(event_key,product,kind) VALUES (?,?,?)")
      .bind("cf-" + id, product, kind));
  }
  if (events.length) await db.batch(events);
}

// Prior days with real deliveries count toward a larger allowance. A complaint or
// repeated failures pause just that product for a day. Missing telemetry never
// increases the allowance.
export function dailyLimit(cleanDays: number, complaints: number, failures: number) {
  return complaints > 0 || failures >= 2 ? 0 : [25, 50, 100, 200, 300][Math.min(4, cleanDays)];
}

type Dispatch = { id: number; entry_id: number; email: string; workspace_id: string; publication: number };
type Env = {DB: D1Database; BETTER_AUTH_URL: string; BETTER_AUTH_SECRET: string; NEWS_EMAIL: SendEmail};

export async function dispatchReleases(env: Env) {
  const db = env.DB;
  await db.batch([
    db.prepare("DELETE FROM mail_events WHERE received_at < unixepoch('now','-30 days')"),
    db.prepare(`DELETE FROM mail_dispatch WHERE claimed_at IS NOT NULL AND claimed_at < unixepoch('now','-1 day')
      OR publication < unixepoch('now','-14 days')*1000
      OR NOT EXISTS (SELECT 1 FROM changelog_entry e WHERE e.id=entry_id AND e.published_at=publication)
      OR NOT EXISTS (SELECT 1 FROM changelog_subscriber s WHERE s.workspace_id=mail_dispatch.workspace_id AND s.email=mail_dispatch.email
        AND s.confirmed_at IS NOT NULL AND s.product IN ('both',mail_dispatch.product))`),
  ]);
  for (const { id: product } of publications) {
    const waiting = await db.prepare("SELECT 1 FROM mail_dispatch WHERE product=? AND claimed_at IS NULL LIMIT 1").bind(product).first();
    if (!waiting) continue;
    const stats = await db.prepare(`SELECT
      count(DISTINCT CASE WHEN kind='delivered' AND received_at < unixepoch('now','start of day') AND NOT EXISTS
        (SELECT 1 FROM mail_events b WHERE b.product=e.product AND b.kind IN ('bounced','complained','failed','rejected','error')
          AND b.received_at/86400=e.received_at/86400) THEN received_at/86400 END) AS days,
      count(CASE WHEN kind='complained' AND received_at>unixepoch('now','-1 day') THEN 1 END) AS complaints,
      count(CASE WHEN kind IN ('bounced','failed','rejected','error') AND received_at>unixepoch('now','-1 day') THEN 1 END) AS failures
      FROM mail_events e WHERE product=?`).bind(product).first<{days:number;complaints:number;failures:number}>();
    if (!stats) continue;
    const cap = dailyLimit(stats.days,stats.complaints,stats.failures);
    for (let i=0; i<5 && cap>0; i++) {
      // Atomic reservation plus trigger prevent overlapping workers exceeding the budget.
      const job = await db.prepare(`UPDATE mail_dispatch SET claimed_at=unixepoch()
        WHERE id=(SELECT id FROM mail_dispatch WHERE product=?1 AND claimed_at IS NULL ORDER BY id LIMIT 1)
          AND claimed_at IS NULL AND (SELECT count(*) FROM mail_events WHERE product=?1 AND kind='reserved'
          AND received_at>=unixepoch('now','start of day')) < ?2
        RETURNING id,entry_id,email,workspace_id,publication`).bind(product,cap).first<Dispatch>();
      if (!job) break;
      const ok = await sendReserved(env,job,product);
      const writes = [db.prepare("DELETE FROM mail_dispatch WHERE id=?").bind(job.id)];
      if (ok !== null) writes.push(db.prepare("INSERT INTO mail_events(event_key,product,kind) VALUES(?,?,?)")
        .bind("result-"+job.id,product,ok ? "accepted" : "error"));
      await db.batch(writes);
      if (ok === false) break; // An ambiguous handoff is never repeated.
    }
  }
}

async function sendReserved(env: Env, job: Dispatch, product: Publication) {
  const origin = new URL(env.BETTER_AUTH_URL).origin;
  const {headers,unsubs} = await unsubLinks(origin,job.workspace_id,job.email,["changelog"],env.BETTER_AUTH_SECRET);
  const links = await env.DB.prepare(`SELECT p.id,p.title FROM changelog_post cp JOIN post p ON cp.post_id=p.id
    WHERE cp.entry_id=? AND p.workspace_id=? ORDER BY p.id`).bind(job.entry_id,job.workspace_id).all<{id:number;title:string}>();
  const row = await env.DB.prepare(`SELECT e.title,e.body,e.version FROM mail_dispatch j
    JOIN changelog_entry e ON e.id=j.entry_id AND j.publication=e.published_at AND e.workspace_id=j.workspace_id
    JOIN changelog_subscriber s ON s.workspace_id=j.workspace_id AND s.email=j.email
    WHERE j.id=? AND s.product IN ('both',j.product) AND s.confirmed_at IS NOT NULL AND e.emailed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM email_optout o WHERE o.workspace_id=j.workspace_id AND o.email=j.email AND o.kind='changelog')`)
    .bind(job.id).first<{title:string;body:string;version:string|null}>();
  if (!row || releaseProduct(row.title)!==product) return null;
  const mail = changelogEmail({product,title:row.title.slice(row.title.indexOf(" · ")+3),
    body:row.body,version:row.version,entryUrl:origin+"/changelog",unsubs,
    posts:links.results.map((p)=>({title:p.title,url:origin+"/p/"+p.id}))});
  return (await sendUpdate(job.email,mail.subject,mail.html,mail.text,{stream:"release",product,headers},env)).ok;
}
