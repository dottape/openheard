import { profile } from "@openheard/db/community";
// Who gets a status or changelog email, run against the real schema, plus the
// signed links inside those emails.
import { createClient } from "@libsql/client";
import type { Db } from "@openheard/db";
import * as schema from "@openheard/db/schema/index";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@openheard/env/server", () => ({ env: {} }));

import { confirmPending, optOut, requestPending } from "./email-prefs";
import { confirmSubscriptionEmail } from "./notify-email";
import { signEmailToken, verifyEmailToken } from "./email-token";
import { MAX_RECIPIENTS_PER_EVENT, buildChangelogEmails, buildStatusEmails, changelogRecipients, deliver, pickRecipients, statusRecipients } from "./notify";

const MIGRATIONS = new URL("../../../../packages/db/migrations/", import.meta.url).pathname;
const KEY = "test-secret-not-a-real-one-32chars";

async function freshDb(): Promise<Db> {
  const client = createClient({ url: ":memory:" });
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    await client.executeMultiple(readFileSync(MIGRATIONS + file, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  await client.execute("PRAGMA foreign_keys = ON");
  return drizzle(client, { schema }) as unknown as Db;
}

const WS = { id: "acme", name: "Acme", statusEmails: true };
const ADMIN = { id: "admin", email: "admin@acme.test" };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.workspace).values([{ id: "acme", name: "Acme" }, { id: "other", name: "Other" }, { id: "demo", name: "Demo" }]);
  await db.insert(schema.user).values(
    ["admin", "author", "voter", "commenter", "both", "quiet", "outsider"].map((id) => ({ id, name: id, email: `${id === "both" ? "Both" : id}@acme.test`, emailVerified: true })),
  );
  // An imported author or an unconfirmed password sign-up: no proof of the inbox.
  await db.insert(schema.user).values({ id: "unverified", name: "unverified", email: "unverified@acme.test", emailVerified: false });
  await db.insert(schema.statusSubscription).values(
    ["admin", "author", "voter", "commenter", "both", "quiet", "unverified"].map((id) => ({ workspaceId: "acme", email: `${id}@acme.test` })),
  );
  await db.insert(schema.board).values({ id: "b", workspaceId: "acme", name: "Ideas" });
  await db.insert(schema.post).values([
    { id: 1, workspaceId: "acme", boardId: "b", authorId: "author", title: "Dark mode" },
    { id: 2, workspaceId: "acme", boardId: "b", authorId: "admin", title: "CSV export" },
  ]);
  await db.insert(schema.vote).values([
    { postId: 1, userId: "voter" },
    { postId: 1, userId: "both" },
    { postId: 1, userId: "admin" },
    { postId: 1, userId: "quiet" },
    { postId: 1, userId: "unverified" },
    { postId: 2, userId: "both" },
  ]);
  await db.insert(schema.anonymousVote).values({ postId: 1, anonToken: "anon-cookie" });
  await db.insert(schema.comment).values([
    { postId: 1, authorId: "commenter", body: "yes please" },
    { postId: 1, authorId: "both", body: "and me" },
    { postId: 1, authorId: "admin", body: "on it" },
  ]);
  await db.insert(schema.emailOptout).values({ workspaceId: "acme", email: "quiet@acme.test", kind: "status" });
});

const emails = (rs: { email: string }[]) => rs.map((r) => r.email).sort();

describe("pickRecipients", () => {
  it("dedupes by address, case-insensitively", () => {
    const out = pickRecipients(
      [
        { userId: "a", email: "Sam@x.test" },
        { userId: "a", email: "sam@x.test" },
        { userId: null, email: " SAM@x.test " },
      ],
      { optedOut: new Set() },
    );
    expect(out).toEqual([{ userId: "a", email: "sam@x.test" }]);
  });

  it("drops the actor by id and by address, opted-out, demo and reserved addresses", () => {
    const out = pickRecipients(
      [
        { userId: "me", email: "me@x.test" },
        { userId: null, email: "ME@x.test" },
        { userId: "gone", email: "gone@x.test" },
        { userId: "demo-admin", email: "admin@demo.invalid" },
        { userId: "x", email: "someone@example.invalid" },
        { userId: "x", email: "" },
        { userId: "ok", email: "ok@x.test" },
      ],
      { actorId: "me", actorEmail: "me@x.test", optedOut: new Set(["gone@x.test"]) },
    );
    expect(emails(out)).toEqual(["ok@x.test"]);
  });
});

describe("status change recipients", () => {
  it("does not turn a vote into an email subscription", async () => {
    await db.insert(schema.vote).values({ postId: 1, userId: "outsider" });
    expect(emails(await statusRecipients(db, WS, [1], ADMIN))).not.toContain("outsider@acme.test");
  });

  it("is the author, voters and commenters once each, minus the actor and opt-outs", async () => {
    const out = await statusRecipients(db, WS, [1], ADMIN);
    // both@ voted and commented: one email. admin moved it: none. quiet@
    // unsubscribed. The anonymous vote has no address and cannot appear.
    expect(emails(out)).toEqual(["author@acme.test", "both@acme.test", "commenter@acme.test", "voter@acme.test"]);
  });

  it("skips accounts whose email is not verified, even as the post author", async () => {
    await db.insert(schema.post).values({ id: 3, workspaceId: "acme", boardId: "b", authorId: "unverified", title: "Imported" });
    expect(emails(await statusRecipients(db, WS, [1, 3], ADMIN))).not.toContain("unverified@acme.test");
  });

  it("is nobody when the workspace turned status emails off", async () => {
    expect(await statusRecipients(db, { ...WS, statusEmails: false }, [1], ADMIN)).toEqual([]);
  });

  it("is nobody in the demo workspace", async () => {
    expect(await statusRecipients(db, { ...WS, id: "demo" }, [1], ADMIN)).toEqual([]);
  });

  it("only honours opt-outs from the same workspace", async () => {
    await db.insert(schema.emailOptout).values({ workspaceId: "other", email: "voter@acme.test", kind: "status" });
    expect(emails(await statusRecipients(db, WS, [1], ADMIN))).toContain("voter@acme.test");
  });

  it("builds one email per person with a signed unsubscribe link and one-click header", async () => {
    const out = await buildStatusEmails({
      db,
      workspace: WS,
      origin: "https://acme.example.com",
      actor: ADMIN,
      change: { postId: 1, postTitle: "Dark <mode>", from: { label: "Planned", color: "#cdb37a" }, to: { label: "Shipped", color: "#7fb894" }, note: "Out today" },
      key: KEY,
    });
    expect(out).toHaveLength(4);
    const mail = out.find((m) => m.to === "voter@acme.test")!;
    expect(mail.subject).toBe("Dark <mode> is now shipped");
    expect(mail.html).toContain("Dark &lt;mode&gt;");
    expect(mail.html).toContain("Out today");
    expect(mail.html).toContain("https://acme.example.com/p/1");
    const token = mail.html.match(/unsubscribe\?t=([\w.-]+)/)![1];
    expect(await verifyEmailToken(token, KEY)).toMatchObject({ k: "status", w: "acme", e: "voter@acme.test" });
    expect(mail.headers?.["List-Unsubscribe"]).toContain("/api/unsubscribe?t=");
    expect(mail.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });
});

describe("changelog recipients", () => {
  beforeEach(async () => {
    const now = new Date();
    await db.insert(schema.changelogSubscriber).values([
      { workspaceId: "acme", email: "reader@elsewhere.test", confirmedAt: now },
      { workspaceId: "acme", email: "voter@acme.test", confirmedAt: now },
      { workspaceId: "acme", email: "pending@elsewhere.test", confirmedAt: null },
      { workspaceId: "acme", email: "left@elsewhere.test", confirmedAt: now },
      { workspaceId: "acme", email: "admin@acme.test", confirmedAt: now },
      { workspaceId: "other", email: "stranger@elsewhere.test", confirmedAt: now },
    ]);
    await db.insert(schema.emailOptout).values({ workspaceId: "acme", email: "left@elsewhere.test", kind: "changelog" });
  });

  it("selects only confirmed readers of the right product, including both, independently of votes", async () => {
    await db.insert(schema.changelogSubscriber).values([
      {workspaceId: "acme", email: "author@acme.test", product: profile.primary.id, confirmedAt: new Date()},
      {workspaceId: "acme", email: "music@acme.test", product: profile.secondary.id, confirmedAt: new Date()},
    ]);
    const shared = ["reader@elsewhere.test", "voter@acme.test"];
    expect(emails(await changelogRecipients(db, WS, profile.primary.id, ADMIN))).toEqual(["author@acme.test", ...shared]);
    expect(emails(await changelogRecipients(db, WS, profile.secondary.id, ADMIN))).toEqual(["music@acme.test", ...shared]);
    expect(emails(await changelogRecipients(db, { ...WS, statusEmails: false }, profile.secondary.id, ADMIN))).toEqual(["music@acme.test", ...shared]);
  });

  it("uses the release tag for delivery and keeps untagged announcements web-only", async () => {
    const build = (title: string) => buildChangelogEmails({ db, workspace: WS, origin: "https://acme.example.com", actor: ADMIN,
      entry: { title, body: profile.secondary.name }, posts: [{ id: 1, title: "Dark mode" }], key: KEY });
    expect(await build("Other news")).toEqual([]);
    const out = await build(profile.primary.name + " · Dark mode");
    expect(out).toHaveLength(2);
    const mail = out.find((m) => m.to === "voter@acme.test")!;
    expect(mail.html).not.toContain("Stop emails about posts you follow");
    expect(mail.html).toContain("Stop changelog emails");
    expect(mail.subject).toBe(profile.primary.name + " · Dark mode");
    const header = mail.headers!["List-Unsubscribe"];
    const token = header.match(/t=([\w.-]+)>/)![1];
    expect(await verifyEmailToken(token, KEY)).toMatchObject({ k: "changelog", e: "voter@acme.test" });
  });

  it("names the requested products in both versions of the confirmation", () => {
    const mail = confirmSubscriptionEmail({ workspaceName: "Community", product: "both", confirmUrl: "https://acme.example.com/confirm" });
    for (const content of [mail.html, mail.text, mail.subject]) expect(content).toContain(`${profile.primary.name} and ${profile.secondary.name}`);
  });

  it("caps recipients before any email is built", async () => {
    await db.insert(schema.changelogSubscriber).values(
      Array.from({ length: MAX_RECIPIENTS_PER_EVENT + 50 }, (_, i) => ({ workspaceId: "acme", email: `many${i}@elsewhere.test`, confirmedAt: new Date() })),
    );
    expect(await changelogRecipients(db, WS, profile.primary.id, ADMIN)).toHaveLength(MAX_RECIPIENTS_PER_EVENT);
  });
});

describe("changelog confirm links", () => {
  it("confirm a pending signup once and do nothing after an unsubscribe", async () => {
    const nonce = await requestPending(db, "acme", "new@elsewhere.test");
    expect(await confirmPending(db, "acme", "new@elsewhere.test", nonce, "both")).toBe(true);
    expect((await changelogRecipients(db, WS, profile.secondary.id, ADMIN)).map((r) => r.email)).toContain("new@elsewhere.test");

    await optOut(db, "acme", "new@elsewhere.test", "changelog");
    // Replaying the old link must not put them back on the list.
    expect(await confirmPending(db, "acme", "new@elsewhere.test", nonce, "both")).toBe(false);
    expect((await changelogRecipients(db, WS, profile.secondary.id, ADMIN)).map((r) => r.email)).not.toContain("new@elsewhere.test");
  });
});

describe("email tokens", () => {
  it("round-trips and normalises the address", async () => {
    const t = await signEmailToken({ k: "changelog", w: "acme", e: "Sam@X.test" }, KEY);
    expect(await verifyEmailToken(t, KEY)).toEqual({ k: "changelog", w: "acme", e: "sam@x.test" });
  });

  it("rejects another secret, a tampered body and junk", async () => {
    const t = await signEmailToken({ k: "status", w: "acme", e: "sam@x.test" }, KEY);
    expect(await verifyEmailToken(t, "another-secret-entirely-32-chars!")).toBeNull();
    const [, sig] = t.split(".");
    const forged = btoa(JSON.stringify({ k: "status", w: "other", e: "sam@x.test" })).replace(/=+$/, "");
    expect(await verifyEmailToken(`${forged}.${sig}`, KEY)).toBeNull();
    expect(await verifyEmailToken("nope", KEY)).toBeNull();
    expect(await verifyEmailToken(`${t}.extra`, KEY)).toBeNull();
  });

  it("expires confirm links and refuses one with no expiry", async () => {
    const t = await signEmailToken({ k: "confirm", w: "acme", e: "sam@x.test", x: 1000 }, KEY);
    expect(await verifyEmailToken(t, KEY, 999)).toMatchObject({ k: "confirm" });
    expect(await verifyEmailToken(t, KEY, 1001)).toBeNull();
    const forever = await signEmailToken({ k: "confirm", w: "acme", e: "sam@x.test" }, KEY);
    expect(await verifyEmailToken(forever, KEY)).toBeNull();
  });
});

describe("deliver", () => {
  const msg = (to: string) => ({ to, product: profile.primary.id, subject: "s", html: "h", text: "t" });

  it("retries a rate limit, stops at the daily cap and never throws", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const send = vi.fn(async (to: string) => {
      calls++;
      if (to === "slow@x.test" && calls < 3) return { ok: false, code: "E_RATE_LIMIT_EXCEEDED" };
      if (to === "cap@x.test") return { ok: false, code: "E_DAILY_LIMIT_EXCEEDED" };
      return { ok: true };
    });
    const run = deliver([msg("slow@x.test")], send);
    await vi.runAllTimersAsync();
    expect(await run).toEqual({ sent: 1, failed: 0, skipped: 0 });
    vi.useRealTimers();

    const capped = await deliver([msg("cap@x.test"), ...Array.from({ length: 10 }, (_, i) => msg(`p${i}@x.test`))], send);
    expect(capped.failed).toBeGreaterThanOrEqual(1);
    expect(capped.skipped).toBeGreaterThan(0);
  });
});
