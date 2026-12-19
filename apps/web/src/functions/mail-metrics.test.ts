import { profile } from "@openheard/db/community";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getMailMetrics } from "./mail-metrics";

let client: ReturnType<typeof createClient>;

vi.mock("@openheard/db", async () => ({ ...(await import("@openheard/db/schema/index")), createDb: () => drizzle(client) }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<object>()),
  createServerFn: () => ({ middleware: () => ({ handler: (handler: unknown) => handler }) }),
}));

const load = (role = "admin", workspace = "default") =>
  (getMailMetrics as unknown as (input: unknown) => Promise<unknown>)({ context: { workspace: { id: workspace }, user: { id: "staff", role } } });

beforeEach(async () => {
  client = createClient({ url: ":memory:" });
  await client.executeMultiple(`
    CREATE TABLE user(id TEXT, email_verified INTEGER);
    CREATE TABLE membership(user_id TEXT, workspace_id TEXT, role TEXT);
    INSERT INTO user VALUES ('staff', 1);
    INSERT INTO membership VALUES ('staff','default','admin');
    CREATE TABLE mail_events(event_key TEXT PRIMARY KEY, product TEXT, kind TEXT, received_at INTEGER);
  `);
});
afterEach(() => client.close());

it("requires a current administrator of the Community workspace", async () => {
  await expect(load("member")).rejects.toThrow("Admins only");
  expect(await load("admin", "different")).toBeNull();
  await client.execute("UPDATE user SET email_verified=0");
  expect(await load()).toEqual([]); // The password-based owner is not a newsletter subscriber.
  await client.execute("UPDATE membership SET role='member'");
  expect(await load()).toBeNull();
});

it("returns only aggregate event counts for the last 30 days", async () => {
  expect(await load()).toEqual([]);
  await client.executeMultiple(`
    INSERT INTO mail_events VALUES
      ('a','${profile.primary.id}','bounced',unixepoch()),
      ('b','${profile.secondary.id}','delivered',unixepoch()),
      ('c','${profile.secondary.id}','delivered',unixepoch('now','-29 days')),
      ('d','${profile.secondary.id}','delivered',unixepoch('now','-31 days'));
  `);
  expect(await load()).toEqual([
    {product: profile.primary.id, kind: "bounced", total: 1},
    {product: profile.secondary.id, kind: "delivered", total: 2},
  ]);
});
