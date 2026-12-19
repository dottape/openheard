import { profile } from "@openheard/db/community";
import { createClient } from "@libsql/client";
import type { Db } from "@openheard/db";
import * as schema from "@openheard/db/schema/index";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@openheard/env/server", () => ({ env: {} }));

import { confirmPending, optIn, optOut, requestPending } from "./email-prefs";
import { signEmailToken, verifyEmailToken } from "./email-token";

const migrations = new URL("../../../../packages/db/migrations/", import.meta.url).pathname;
const address = "reader@example.org";
let db: Db;
let client: ReturnType<typeof createClient>;

beforeEach(async () => {
  client = createClient({ url: ":memory:" });
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
    await client.executeMultiple(readFileSync(migrations + file, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  db = drizzle(client, { schema }) as unknown as Db;
  await db.insert(schema.workspace).values([{ id: "default", name: "Community" }, { id: "other", name: "Other" }]);
});

afterEach(() => client.close());

describe("product subscriptions", () => {
  it("only switches a live choice after the newest request is confirmed once", async () => {
    await optIn(db, "default", address, "changelog", profile.primary.id);
    const old = await requestPending(db, "default", address);
    const latest = await requestPending(db, "default", address);
    expect(await confirmPending(db, "default", address, old, "both")).toBe(false);
    expect(await confirmPending(db, "other", address, latest, profile.secondary.id)).toBe(false);
    expect((await db.select().from(schema.changelogSubscriber))[0]?.product).toBe(profile.primary.id);
    expect(await confirmPending(db, "default", address, latest, profile.secondary.id)).toBe(true);
    expect(await confirmPending(db, "default", address, latest, "both")).toBe(false);
    expect((await db.select().from(schema.changelogSubscriber))[0]?.product).toBe(profile.secondary.id);
  });

  it("does not undo an unsubscribe with an old link, even when a new signup is pending", async () => {
    const first = await requestPending(db, "default", address);
    await optOut(db, "default", address, "changelog");
    const fresh = await requestPending(db, "default", address);
    expect(await confirmPending(db, "default", address, first, "both")).toBe(false);
    expect(await db.select().from(schema.emailOptout)).toHaveLength(1);
    expect((await db.select().from(schema.changelogSubscriber))[0]?.confirmedAt).toBeNull();
    expect(await confirmPending(db, "default", address, fresh, "both")).toBe(true);
    expect(await db.select().from(schema.emailOptout)).toHaveLength(0);
  });

  it("invalidates earlier pending changes when saving account preferences and keeps status permission independent", async () => {
    const first = await requestPending(db, "default", address);
    await optIn(db, "default", address, "changelog", profile.secondary.id);
    expect(await confirmPending(db, "default", address, first, profile.primary.id)).toBe(false);
    expect(await db.select().from(schema.statusSubscription)).toHaveLength(0);
    await optIn(db, "default", address, "status");
    expect(await db.select().from(schema.statusSubscription)).toHaveLength(1);
    await optOut(db, "default", address, "status");
    expect(await db.select().from(schema.statusSubscription)).toHaveLength(0);
    expect((await db.select().from(schema.changelogSubscriber))[0]?.product).toBe(profile.secondary.id);
  });

  it("preserves the request identity and product in the signed confirmation", async () => {
    const nonce = await requestPending(db, "default", address);
    const token = { k: "confirm", w: "default", e: address, x: 1000, product: profile.primary.id, nonce } as const;
    expect(await verifyEmailToken(await signEmailToken(token, "test-secret"), "test-secret", 800)).toEqual(token);
  });
});
