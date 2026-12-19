import { createClient } from "@libsql/client";
import { createAuth, sessionForRequest } from "@openheard/auth";
import type { HostedUser } from "@openheard/auth/identity";
import type { Db } from "@openheard/db";
import { profile } from "@openheard/db/community";
import * as schema from "@openheard/db/schema/index";
import { env } from "@openheard/env/server";
import { hashPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: null as unknown as Db, origin: "https://community.example",
  active: vi.fn<() => Promise<boolean>>(),
}));
vi.mock("@openheard/env/server", () => ({ env: {
  ROOT_DOMAIN: "", BETTER_AUTH_URL: h.origin, BETTER_AUTH_SECRET: "test-secret-not-a-real-one-32chars",
  COMMUNITY_IDENTITY: { fetch: vi.fn(), communityActive: h.active },
} }));
vi.mock("@openheard/db", async () => ({ ...(await import("@openheard/db/schema/index")), createDb: () => h.db }));

const migrations = new URL("../../../../packages/db/migrations/", import.meta.url).pathname;
const original = { ...profile };
const member = { id: "subject", email: "member@example.org", alias: "Member", grantId: "grant_1" };
let address = 0;
async function signIn(hostedUser?: HostedUser, password?: string) {
  const path = password ? "/sign-in/email" : profile.signInPath;
  return createAuth({ hostedUser }).handler(new Request(h.origin + "/api/auth" + path, {
    method: "POST", headers: { origin: h.origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2." + ++address },
    body: JSON.stringify(password ? { email: member.email, password } : { email: member.email, alias: member.alias, code: "111111" }),
  }));
}
function headers(response: Response) {
  expect(response.status).toBe(200);
  return new Headers({ cookie: response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ") });
}
async function browser(cookie: Headers) {
  const response = await createAuth().handler(new Request(h.origin + "/api/auth/get-session", { headers: cookie }));
  expect(response.status).toBe(200);
  return response.json();
}
beforeEach(async () => {
  delete profile.oauthOnly;
  Object.assign(profile, { authProviders: ["community"], hostedLoginOrigin: "https://auth.example", hostedOAuthClientId: "forum" });
  h.active.mockReset().mockResolvedValue(true);
  const client = createClient({ url: ":memory:" });
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    await client.executeMultiple(readFileSync(migrations + file, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  h.db = drizzle(client, { schema }) as unknown as Db;
  await h.db.insert(schema.workspace).values({ id: "default" });
  return () => client.close();
});
afterEach(() => {
  delete profile.hostedOAuthClientId;
  delete profile.oauthOnly;
  delete profile.hostedLoginOrigin;
  Object.assign(profile, original);
  Reflect.deleteProperty(env, "CACHE");
});

describe("hosted browser authorization", () => {
  it.each([false, true])("checks a grant on every HTTP and server session read (KV %s)", async (kv) => {
    if (kv) {
      const storage = new Map<string, string>();
      Object.assign(env, { CACHE: {
        get: async (k: string) => storage.get(k) ?? null,
        put: async (k: string, v: string) => storage.set(k, v),
        delete: async (k: string) => storage.delete(k),
      } });
    }
    const cookie = headers(await signIn(member));
    expect(cookie.get("cookie")).not.toContain("session_data");
    const result = await browser(cookie);
    expect(result).toMatchObject({ user: { id: member.id } });
    expect(JSON.stringify(result)).not.toContain(member.grantId);
    expect(await sessionForRequest(createAuth(), cookie)).toMatchObject({ user: { id: member.id } });
    expect(h.active).toHaveBeenCalledTimes(2);
    expect(h.active).toHaveBeenCalledWith({ grantId: member.grantId, subject: member.id });
    h.active.mockResolvedValue(false);
    expect(await browser(cookie)).toBeNull();
    expect(await sessionForRequest(createAuth(), cookie)).toBeNull();
    h.active.mockRejectedValue(new Error("unavailable"));
    expect(await browser(cookie)).toBeNull();
    expect(await sessionForRequest(createAuth(), cookie)).toBeNull();
  });
  it.each(["member", "admin"] as const)("rejects an old unbound %s session including its signed cookie cache", async role => {
    delete profile.hostedOAuthClientId;
    await h.db.insert(schema.user).values({ id: member.id, name: member.alias, email: member.email, role });
    const old = headers(await signIn({ ...member, grantId: undefined }));
    expect(await browser(old)).toMatchObject({ user: { id: member.id } });
    profile.hostedOAuthClientId = "forum";
    expect(await browser(old)).toBeNull();
    expect(await sessionForRequest(createAuth(), old)).toBeNull();
    expect(h.active).not.toHaveBeenCalled();
  });
  it("matches the session renewal and never revives an expired binding", async () => {
    const cookie = headers(await signIn(member));
    const soon = new Date(Date.now() + 60_000);
    await h.db.update(schema.session).set({ expiresAt: soon });
    await h.db.update(schema.verification).set({ expiresAt: soon });
    expect(await browser(cookie)).toMatchObject({ user: { id: member.id } });
    const [renewed] = await h.db.select().from(schema.verification);
    expect(renewed!.expiresAt.getTime()).toBeGreaterThan(soon.getTime());
    await h.db.update(schema.verification).set({ expiresAt: new Date(0) });
    expect(await browser(cookie)).toBeNull();
    expect(h.active).toHaveBeenCalledOnce();
  });
  it("denies a session when the private grant check is missing", async () => {
    const cookie = headers(await signIn(member));
    const identity = (env as unknown as { COMMUNITY_IDENTITY: { communityActive?: typeof h.active } }).COMMUNITY_IDENTITY;
    delete identity.communityActive;
    try {
      expect(await browser(cookie)).toBeNull();
      expect(await sessionForRequest(createAuth(), cookie)).toBeNull();
    } finally {
      identity.communityActive = h.active;
    }
  });
  it("only exempts the administrator's password session, never their hosted session", async () => {
    const password = "test-password-not-real";
    await h.db.insert(schema.user).values({ id: member.id, name: member.alias, email: member.email, role: "admin" });
    await h.db.insert(schema.account).values({
      id: member.id, accountId: member.id, userId: member.id, issuer: "local:credential", providerId: "credential",
      password: await hashPassword(password),
    });
    h.active.mockResolvedValue(false);
    const local = headers(await signIn(undefined, password));
    expect(await browser(local)).toMatchObject({ user: { role: "admin" } });
    expect(await sessionForRequest(createAuth(), local)).toMatchObject({ user: { role: "admin" } });
    expect(h.active).not.toHaveBeenCalled();
    const hosted = headers(await signIn(member));
    expect(await browser(hosted)).toBeNull();
    expect(h.active).toHaveBeenCalledOnce();
    profile.oauthOnly = true;
    expect(await browser(local)).toBeNull();
    expect((await signIn(undefined, password)).headers.has("set-cookie")).toBe(false);
    h.active.mockResolvedValue(true);
    expect(await browser(hosted)).toMatchObject({ user: { role: "admin" } });
  });
  it("rejects a missing grant or the reserved password marker before issuing cookies", async () => {
    for (const grantId of [undefined, "admin:password"]) {
      const response = await signIn({ ...member, grantId });
      expect(response.status).toBe(401);
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    expect(await h.db.select().from(schema.session)).toHaveLength(0);
  });
});
