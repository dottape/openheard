import { profile } from "@openheard/db/community";
import { createClient } from "@libsql/client";
import { hashPassword } from "better-auth/crypto";
import { configuredProviders, createAuth } from "@openheard/auth";
import { env } from "@openheard/env/server";
import { permittedAuthRoute } from "@openheard/auth/identity";
import type { Db } from "@openheard/db";
import * as schema from "@openheard/db/schema/index";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as unknown as Db, fetch: vi.fn<(request: Request) => Promise<Response>>(), origin: "https://community.example" }));
vi.mock("@openheard/env/server", () => ({ env: {
  ROOT_DOMAIN: "", BETTER_AUTH_URL: h.origin, BETTER_AUTH_SECRET: "test-secret-not-a-real-one-32chars",
  COMMUNITY_IDENTITY: { fetch: h.fetch }, EMAIL: { send: vi.fn() }, EMAIL_FROM: "auth@example.org",
} }));
vi.mock("@openheard/db", async () => ({ ...(await import("@openheard/db/schema/index")), createDb: () => h.db }));

const migrations = new URL("../../../../packages/db/migrations/", import.meta.url).pathname;
const address = "member@example.org";
const input = { email: " Member@example.org ", alias: "Local name", code: "111111" };
let addressIndex = 0;
function request(action: string, data: unknown, origin = h.origin) {
  return new Request(h.origin + "/api/auth/" + action, { method: "POST", headers: {
    origin, cookie: "browser=private", "content-type": "application/json", "cf-connecting-ip": "192.0.2." + ++addressIndex,
  }, body: JSON.stringify(data) });
}
function login(data: unknown = input) {
  return createAuth().handler(request(profile.signInPath.slice(1), data));
}
const originalProviders = profile.authProviders;
afterEach(() => { Object.assign(profile, { authProviders: originalProviders }); });
beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(profile, { authProviders: ["community"] });
  const client = createClient({ url: ":memory:" });
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
    await client.executeMultiple(readFileSync(migrations + file, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  h.db = drizzle(client, { schema }) as unknown as Db;
  await h.db.insert(schema.workspace).values({ id: "default" });
  h.fetch.mockReset().mockImplementation(async (req) => {
    switch (new URL(req.url).pathname) {
      case "/api/community/code": return Response.json({ ok: true });
      case "/api/community/verify": return Response.json({ ok: true }, { headers: { "set-cookie": "issuer=private; HttpOnly; Secure" } });
      case "/api/community/thread": return Response.json({ user: { id: "canonical", alias: "Canon", moderator: true } });
      case "/api/community/logout": return Response.json({ ok: true });
      default: throw new Error("unexpected route");
    }
  });
});

describe("Community identity", () => {
  it("only sends the normalized address for the challenge", async () => {
    const response = await login({ email: input.email });
    expect(response.status).toBe(200);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const req = h.fetch.mock.calls[0]![0];
    expect(req.url).toBe(profile.identityOrigin + "/api/community/code" + profile.identityQuery);
    expect(await req.json()).toEqual({ email: address });
    expect(req.headers.has("cookie")).toBe(false);
    expect(response.headers.has("set-cookie")).toBe(false);
  });
  it("uses the issuer subject and a local member session, never its cookie or moderator role", async () => {
    const response = await login();
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain("session_token");
    expect(cookie).not.toContain("issuer=");
    const requests = h.fetch.mock.calls.map(([r]) => r);
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/api/community/verify", "/api/community/thread", "/api/community/logout"]);
    expect(requests.map((r) => r.headers.get("cookie"))).toEqual([null, "issuer=private", "issuer=private"]);
    expect(await h.db.select().from(schema.user)).toMatchObject([{ id: "canonical", role: "member", name: "Canon", email: address, emailVerified: true }]);
    expect(await h.db.select().from(schema.membership)).toMatchObject([{ userId: "canonical", role: "member" }]);
    expect((await login()).status).toBe(200);
    expect(await h.db.select().from(schema.user)).toHaveLength(1);
  });
  it("refuses conflicting identities even for admin mailboxes", async () => {
    await h.db.insert(schema.user).values({ id: "other", name: "owner", role: "admin", email: address });
    expect((await login()).status).toBe(409);
    expect(await h.db.select().from(schema.session)).toHaveLength(0);
  });
  it("does not grant a session after a missing identity and logs out the bridge", async () => {
    h.fetch.mockResolvedValueOnce(Response.json({}, { headers: { "set-cookie": "issuer=temporary" } })).mockResolvedValueOnce(Response.json({ user: null }));
    expect((await login()).status).toBe(503);
    expect(h.fetch.mock.calls[2]![0].url).toBe(profile.identityOrigin + "/api/community/logout" + profile.identityQuery);
    expect(await h.db.select().from(schema.user)).toHaveLength(0);
  });
  it("propagates rate limits and rejects caller-supplied identity data", async () => {
    expect((await login({ ...input, id: "chosen" })).status).toBe(400);
    expect(h.fetch).not.toHaveBeenCalled();
    h.fetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect((await login()).status).toBe(429);
  });
  it("only lets the seeded administrator use a password", async () => {
    const password = "test-password-not-real";
    const hash = await hashPassword(password);
    for (const role of ["admin", "member"] as const) {
      const email = role + "@example.org";
      await h.db.insert(schema.user).values({ id: role, name: role, role, email });
      await h.db.insert(schema.account).values({ id: role, userId: role, accountId: role, issuer: "local:credential", providerId: "credential", password: hash });
      const response = await createAuth().handler(request("sign-in/email", { email, password }));
      expect(response.headers.has("set-cookie")).toBe(role === "admin");
    }
    expect(await h.db.select().from(schema.session)).toMatchObject([{ userId: "admin" }]);
  });
  it("closes independent sign-ups and cross-origin auth", async () => {
    for (const action of ["sign-up/email", "sign-in/magic-link", "change-email", "request-password-reset", "sign-in/social"]) {
      expect(permittedAuthRoute(request(action, {}), h.origin)).toBe(false);
    }
    expect(permittedAuthRoute(request(profile.signInPath.slice(1), {}, "https://unrelated.example"), h.origin)).toBe(false);
    expect(permittedAuthRoute(request(profile.signInPath.slice(1), {}), h.origin)).toBe(true);
    expect(permittedAuthRoute(request("sign-out", {}), h.origin)).toBe(true);
  });
});

describe("selected authentication providers", () => {
  it.each([
    ["community", [profile.signInPath.slice(1), "sign-in/email"]],
    ["password", ["sign-in/email", "sign-up/email", "request-password-reset", "reset-password", "send-verification-email"]],
    ["magic-link", ["sign-in/magic-link"]],
    ["google", ["sign-in/social"]],
  ] as const)("limits routes to %s", (provider, allowed) => {
    for (const action of [profile.signInPath.slice(1), "sign-in/email", "sign-up/email", "sign-in/social", "sign-in/magic-link",
      "link-social", "request-password-reset", "reset-password", "send-verification-email"]) {
      expect(permittedAuthRoute(request(action, {}), h.origin, [provider])).toBe(allowed.some((path) => path === action));
      expect(permittedAuthRoute(request(action, {}, "https://other.example"), h.origin, [provider])).toBe(false);
    }
    for (const [action, owner] of [["callback/google","google"],["magic-link/verify","magic-link"],["verify-email","password"],["reset-password/token","password"]] as const) {
      expect(permittedAuthRoute(new Request(h.origin+"/api/auth/"+action), h.origin, [provider])).toBe(owner === provider);
    }
  });

  it("creates a member awaiting verification even on an empty installation", async () => {
    Object.assign(profile, { authProviders: ["password", "magic-link"] });
    const auth = createAuth();
    const response = await auth.handler(request("sign-up/email", { email: address, name: "Reader", password: "example-password" }));
    expect(response.status).toBe(200);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await h.db.select().from(schema.user)).toMatchObject([{ role: "member", emailVerified: false }]);
    expect(await h.db.select().from(schema.membership)).toMatchObject([{ role: "member" }]);
    expect(auth.options.account?.accountLinking?.enabled).toBe(false);
    expect((await auth.handler(request(profile.signInPath.slice(1), input))).status).toBe(404);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("handles a sign-in link without enabling password accounts", async () => {
    Object.assign(profile, { authProviders: ["magic-link"] });
    const auth = createAuth();
    const response = await auth.handler(request("sign-in/magic-link", { email: address, callbackURL: "/" }));
    expect(response.status).toBe(200);
    expect(auth.options.emailAndPassword?.enabled).toBe(false);
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: address, subject: "Your sign-in link" }));
    const message = vi.mocked(env.EMAIL.send).mock.calls[0]![0] as unknown as { text: string };
    const link = message.text.replace("Sign in: ", "");
    const verify = new Request(link);
    expect(permittedAuthRoute(verify, h.origin)).toBe(true);
    const signedIn = await auth.handler(verify);
    expect(signedIn.headers.has("set-cookie")).toBe(true);
    expect(await h.db.select().from(schema.user)).toMatchObject([{ role: "member", emailVerified: true }]);
    expect(await h.db.select().from(schema.membership)).toMatchObject([{ role: "member" }]);
  });

  it("enables Google only with both credentials and a selected provider", async () => {
    Object.assign(profile, { authProviders: ["google"] });
    expect(createAuth().options.socialProviders?.google).toBeUndefined();
    Object.assign(env, { GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret" });
    try {
      const auth = createAuth();
      expect(auth.options.socialProviders?.google).toBeDefined();
      const response = await auth.handler(request("sign-in/social", { provider: "google", callbackURL: "/" }));
      expect(response.status).toBe(200);
      const authorize = new URL((await response.json() as { url: string }).url);
      expect(authorize.origin).toBe("https://accounts.google.com");
      expect(authorize.searchParams.get("redirect_uri")).toBe(h.origin + "/api/auth/callback/google");
      expect(await h.db.select().from(schema.session)).toHaveLength(0);
      Object.assign(profile, { authProviders: ["community"] });
      expect(createAuth().options.socialProviders?.google).toBeUndefined();
    } finally {
      Object.assign(env, { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined });
    }
  });

  it("restricts the local password bootstrap exception to loopback without a trusted binding", () => {
    const saved = { COMMUNITY_IDENTITY: {fetch:h.fetch}, BETTER_AUTH_URL: h.origin, OPENHEARD_LOCAL: undefined };
    try {
      Object.assign(env, { OPENHEARD_LOCAL:"1", COMMUNITY_IDENTITY:undefined });
      expect(configuredProviders()).toEqual(["community"]);
      Object.assign(env, { BETTER_AUTH_URL:"http://localhost:3001" });
      expect(configuredProviders()).toEqual(["password"]);
      Object.assign(env, { COMMUNITY_IDENTITY:saved.COMMUNITY_IDENTITY });
      expect(configuredProviders()).toEqual(["community"]);
    } finally {
      Object.assign(env, saved);
    }
  });
});
