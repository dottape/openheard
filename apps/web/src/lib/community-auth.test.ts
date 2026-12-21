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
const initialHost = profile.hostedLoginOrigin;
const initialMode = profile.oauthOnly;
beforeEach(() => { delete profile.oauthOnly; });
afterEach(() => {
  if (initialMode !== undefined) profile.oauthOnly = initialMode;
  else delete profile.oauthOnly;
});
const initialClient = profile.hostedOAuthClientId;
beforeEach(() => { delete profile.hostedOAuthClientId; });
afterEach(() => {
  if (initialClient) profile.hostedOAuthClientId = initialClient;
  else delete profile.hostedOAuthClientId;
});
beforeEach(() => { delete profile.hostedLoginOrigin; });
afterEach(() => { if (initialHost) profile.hostedLoginOrigin = initialHost; else delete profile.hostedLoginOrigin; });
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
    expect(await h.db.select().from(schema.account)).toMatchObject([{ providerId: "credential", issuer: "local:credential" }]);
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

describe("Delegated mobile client", () => {
  const client = { id: "reader-ios", redirect: "org.example.reader.ios://oauth/callback", board: "ideas", name: "Reader" };
  const host = profile.host;
  const categories = profile.categories;
  const settings = env as unknown as { MOBILE_CLIENTS?: string; MOBILE_IDENTITY?: unknown };
  const verifier = "a".repeat(43);
  const state = "s".repeat(43);
  const base = h.origin + "/api/mobile/v1";
  let authorize: string;
  beforeEach(async () => {
    Object.assign(profile, { host: new URL(h.origin).host, categories: [
      { id: "ideas", name: "Ideas", link: "https://example.test/" }, { id: "support", name: "Support" },
    ] });
    settings.MOBILE_CLIENTS = JSON.stringify([client]);
    const migration = readFileSync(migrations + "../mobile-grants.sql", "utf8");
    const { sql } = await import("drizzle-orm");
    for (const statement of migration.split(";").filter(v => v.trim())) await h.db.run(sql.raw(statement));
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
    authorize = base + "/authorize?" + new URLSearchParams({ client_id: client.id, redirect_uri: client.redirect,
      code_challenge_method: "S256", code_challenge: hash, response_type: "code", state });
  });
  afterEach(() => {
    delete settings.MOBILE_CLIENTS;
    delete settings.MOBILE_IDENTITY;
    Object.assign(profile, { host, categories });
  });
  describe("hosted login", () => {
    const host = "https://login.example";
    const code = "c".repeat(43);
    const issuer = () => (env as unknown as { COMMUNITY_IDENTITY: { hostedRedeem?: ReturnType<typeof vi.fn> } }).COMMUNITY_IDENTITY;
    beforeEach(() => {
      profile.hostedLoginOrigin = host;
      issuer().hostedRedeem = vi.fn().mockResolvedValue({
        issuer: profile.identityOrigin, subject: "owner", email: address, alias: "Original", username: "handle",
      });
    });
    afterEach(() => {
      delete profile.hostedLoginOrigin;
      delete issuer().hostedRedeem;
    });
    async function launch(redirect: string) {
      const { hostedLogin } = await import("./hosted-login");
      const start = await hostedLogin(new Request(h.origin + "/api/identity/start?redirect=" + encodeURIComponent(redirect)));
      expect(start.status).toBe(303);
      const target = new URL(start.headers.get("location")!);
      expect(target.origin).toBe(host);
      const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
      const state = target.searchParams.get("state")!;
      const finish = (source = host, value = state, extra = "") => hostedLogin(new Request(h.origin + "/api/identity/callback", {
        method: "POST", headers: { origin: source, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ state: value, code }).toString() + extra,
      }));
      return { finish, target };
    }
    it("never downgrades an OAuth-only board to the old challenge flow without its client", async () => {
      profile.oauthOnly = true;
      const { hostedLogin } = await import("./hosted-login");
      for (const path of ["/login", "/api/identity/start", "/api/identity/callback"]) {
        const response = await hostedLogin(new Request(h.origin + path));
        expect(response.status).toBe(503);
        expect(response.headers.has("location")).toBe(false);
        expect(response.headers.has("set-cookie")).toBe(false);
      }
      expect(issuer().hostedRedeem).not.toHaveBeenCalled();
    });
    it("blocks alternate sign-in and local signup for issuer-only deployments", async () => {
      Object.assign(profile, { hostedOAuthClientId: "forum-web", oauthOnly: true });
      for (const action of ["sign-in/email", "sign-up/email", "request-password-reset", profile.signInPath.slice(1)]) {
        expect(permittedAuthRoute(request(action, {}), h.origin)).toBe(false);
      }
      expect(permittedAuthRoute(request("sign-out", {}), h.origin)).toBe(true);
      const { mobile } = await import("./mobile");
      expect((await mobile(new Request(authorize))).status).toBe(401);
      const { hostedLogin } = await import("./hosted-login");
      expect((await hostedLogin(new Request(h.origin + "/login?admin=1"))).headers.get("location")).toMatch(/^https:\/\/login\.example\/oauth\/authorize/);
    });
    it("requires the registered issuer, state and verifier, then enforces the returned grant", async () => {
      profile.hostedOAuthClientId = "forum-web";
      profile.oauthOnly = true;
      const service = Object.assign(issuer(), {
        communityExchange: vi.fn().mockResolvedValue({
          issuer: profile.identityOrigin, subject: "owner", email: address, alias: "Original", grantId: "grant-1",
        }),
        communityActive: vi.fn().mockResolvedValue(true),
      });
      const { hostedLogin } = await import("./hosted-login");
      const { finish, target } = await launch("/roadmap");
      expect(target.pathname).toBe("/oauth/authorize");
      expect(target.searchParams.get("scope")).toBe("profile");
      expect(target.searchParams.get("client_id")).toBe("forum-web");
      expect(target.searchParams.get("code_challenge_method")).toBe("S256");
      expect(target.searchParams.get("redirect_uri")).toBe(h.origin + "/account/return");
      expect((await finish()).status).toBe(404);
      const start = await hostedLogin(new Request(h.origin + "/login?redirect=/roadmap"));
      const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
      const auth = new URL(start.headers.get("location")!);
      const state = auth.searchParams.get("state")!;
      const back = (iss = host, value = state, suffix = "") => hostedLogin(new Request(h.origin +
        "/account/return?" + new URLSearchParams({ code, state: value, iss }) + suffix,
        { headers: { cookie, "cf-connecting-ip": "192.0.2.9" } }));
      expect((await back("https://other.example")).status).toBe(400);
      expect((await back(host, "invalid")).status).toBe(400);
      expect((await back(host, state, "&code=x")).status).toBe(400);
      expect(service.communityExchange).not.toHaveBeenCalled();
      const response = await back();
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(h.origin + "/roadmap");
      const verifier = service.communityExchange.mock.calls[0]![0].verifier;
      expect(await (await import("./mobile")).digest(verifier)).toEqual(auth.searchParams.get("code_challenge"));
      const browser = response.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      expect(browser).not.toContain("grant-1");
      const session = () => createAuth().api.getSession({ headers: new Headers({ cookie: browser }) });
      expect((await session())?.user.id).toBe("owner");
      service.communityActive.mockResolvedValue(false);
      expect(await session()).toBeNull();
      expect(service.hostedRedeem).not.toHaveBeenCalled();
    });
    it("binds a supported language to the approval without changing the app request", async () => {
      const { mobile } = await import("./mobile");
      const { finish } = await launch(authorize.slice(h.origin.length));
      for (const extra of ["&lang=de", "&lang=fr&lang=en", "&lang=", "&unexpected=fr"]) {
        expect((await finish(host, undefined, extra)).status).toBe(400);
      }
      expect(issuer().hostedRedeem).not.toHaveBeenCalled();
      const approved = await finish(host, undefined, "&lang=it");
      expect(approved.headers.get("location")).toBe(authorize);
      const cookie = approved.headers.getSetCookie().find(c => c.startsWith("__Host-community-approval="))!.split(";")[0]!;
      const consent = await mobile(new Request(authorize, { headers: { cookie, "accept-language": "fr" } }));
      expect(consent.headers.get("content-language")).toBe("it");
      expect(await consent.text()).toContain("Annulla");
      const tampered = await mobile(new Request(authorize, { headers: { cookie: cookie.replace(/\.it$/, ".es") } }));
      expect(tampered.status).toBe(303);
    });
    it("keeps a verified administrator limited to member capabilities in mobile sessions", async () => {
      await h.db.insert(schema.user).values({ id: "owner", name: "Original", role: "admin", email: address });
      await h.db.insert(schema.membership).values({ userId: "owner", workspaceId: "default", role: "admin" });
      settings.MOBILE_IDENTITY = { profile: async () => ({ username: "handle", linkedProviders: [] }) };
      const { mobile } = await import("./mobile");
      const start = await mobile(new Request(authorize));
      const redirect = new URL(start.headers.get("location")!);
      expect(redirect.pathname).toBe("/api/identity/start");
      const { finish, target } = await launch(redirect.searchParams.get("redirect")!);
      expect((await finish("https://other.example")).status).toBe(403);
      expect((await finish(host, "x".repeat(43))).status).toBe(400);
      expect(issuer().hostedRedeem).not.toHaveBeenCalled();
      const approved = await finish();
      expect(approved.status).toBe(303);
      const verifierValue = issuer().hostedRedeem!.mock.calls[0]![0].verifier;
      expect(Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifierValue))).toString("base64url"))
        .toBe(target.searchParams.get("challenge"));
      expect(approved.headers.get("location")).toBe(authorize);
      expect(approved.headers.get("set-cookie")).not.toContain("session_token");
      const cookie = approved.headers.getSetCookie().find(c => c.startsWith("__Host-community-approval="))!.split(";")[0]!;
      const consent = await mobile(new Request(authorize, { headers: { cookie } }));
      expect(await consent.text()).toContain("handle · Original");
      const allow = (url: string) => mobile(new Request(url, { method: "POST", body: "choice=allow",
        headers: { origin: h.origin, cookie, "content-type": "application/x-www-form-urlencoded" } }));
      expect((await allow(authorize.replace(state, "y".repeat(43)))).status).toBe(401);
      const result = await allow(authorize);
      expect(result.status).toBe(303);
      expect((await allow(authorize)).status).toBe(401);
      const token = await mobile(new Request(base + "/token", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: client.id, redirect_uri: client.redirect, code_verifier: verifier,
          code: new URL(result.headers.get("location")!).searchParams.get("code"), grant_type: "authorization_code" }) }));
      const { access_token } = await token.json() as { access_token: string };
      const headers = { authorization: "Bearer " + access_token };
      const me = await mobile(new Request(base + "/me", { headers }));
      expect(await me.json()).toEqual({ id: "owner", name: "Original", username: "handle", linkedProviders: [] });
      expect((await mobile(new Request(base + "/admin", { headers }))).status).toBe(404);
      expect(await h.db.select().from(schema.session)).toHaveLength(0);
      expect(await h.db.select().from(schema.user)).toMatchObject([{ role: "admin", emailVerified: true }]);
      expect(await h.db.select().from(schema.membership)).toMatchObject([{ role: "admin" }]);
    });
    it("returns a host session for a verified web login and rejects invalid redirects, collisions and wrong issuers", async () => {
      const { hostedLogin } = await import("./hosted-login");
      for (const redirect of ["//other.example", "/..//other.example", "/api/auth/sign-out", "/\\other.example"]) {
        expect((await hostedLogin(new Request(h.origin + "/api/identity/start?redirect=" + encodeURIComponent(redirect)))).status).toBe(400);
      }
      const { finish } = await launch("/p/5?source=test");
      issuer().hostedRedeem!.mockResolvedValueOnce({ issuer: "https://wrong.example", email: address, alias: "Alias", subject: "id" });
      expect((await finish()).status).toBe(401);
      const result = await finish();
      expect(result.status).toBe(303);
      expect(result.headers.get("set-cookie")).toContain("session_token");
      expect(result.headers.get("location")).toBe(h.origin + "/p/5?source=test");
      issuer().hostedRedeem!.mockResolvedValueOnce({ issuer: profile.identityOrigin, email: address, alias: "Other", subject: "other" });
      expect((await finish()).status).toBe(409);
      expect(await h.db.select().from(schema.user)).toHaveLength(1);
    });
  });
  async function signedIn(issuer = profile.identityOrigin) {
    h.fetch.mockResolvedValueOnce(Response.json({}, { headers: { "set-cookie": "issuer=temporary" } }))
      .mockResolvedValueOnce(Response.json({ issuer, subject: "network-subject", alias: "A & B" }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    return login();
  }
  it("fails closed on a different issuer, and still logs out the bridge", async () => {
    expect((await signedIn("https://other.example")).status).toBe(503);
    expect(h.fetch.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual([
      "/api/community/verify", "/api/community/identity", "/api/community/logout",
    ]);
    expect(await h.db.select().from(schema.user)).toHaveLength(0);
  });
  describe("issuer access tokens", () => {
    const token = "dt_" + "t".repeat(43);
    const claims = {
      active: true, issuer: profile.identityOrigin, audience: h.origin, client_id: client.id,
      subject: "owner", email: address, alias: "Alias", scope: "profile community:read community:write",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    };
    const introspect = vi.fn();
    const details = { username: "test", linkedProviders: ["google"] };
    let ip: string;
    beforeEach(() => {
      ip = "198.51.100." + ++addressIndex;
      introspect.mockReset().mockResolvedValue(claims);
      settings.MOBILE_IDENTITY = { introspect, profile: async () => details };
    });
    async function send(path: string, value?: unknown, headers: Record<string, string> = {}) {
      const { mobile } = await import("./mobile");
      return mobile(new Request(base + path, { method: value ? "POST" : "GET",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip, authorization: "Bearer " + token, ...headers },
        body: value ? JSON.stringify(value) : undefined }));
    }
    it("never starts legacy mobile login or linking on an issuer-only board", async () => {
      profile.oauthOnly = true;
      const start = vi.fn();
      Object.assign(settings.MOBILE_IDENTITY!, { start });
      for (const authorization of ["", "Bearer " + "x".repeat(43), "Bearer " + token]) {
        const response = await send("/social/start", {}, { authorization });
        expect(response.status).toBe(authorization.endsWith(token) ? 403 : 401);
        expect(response.headers.has("location")).toBe(false);
      }
      expect(start).not.toHaveBeenCalled();
      expect(introspect).not.toHaveBeenCalled();
    });
    it("allows explicit localhost metadata only for issuer tokens and never redirects to it", async () => {
      const before = profile.oauthOnly;
      try {
        profile.oauthOnly = true;
        const desktop = { ...client, id: "reader-desktop", redirect: "http://127.0.0.1:46001/oauth/callback" };
        settings.MOBILE_CLIENTS = JSON.stringify([client, desktop]);
        introspect.mockResolvedValueOnce({ ...claims, client_id: desktop.id });
        expect((await send("/me")).status).toBe(200);
        const { mobile } = await import("./mobile");
        const response = await mobile(new Request(authorize));
        expect(response.status).toBe(401);
        expect(response.headers.has("location")).toBe(false);
        for (const redirect of ["http://localhost:46001/oauth/callback", "http://127.0.0.1:65536/oauth/callback",
            "http://127.0.0.1:46001/oauth/callback?next=1", "http://192.0.2.1:46001/oauth/callback"]) {
          settings.MOBILE_CLIENTS = JSON.stringify([{ ...desktop, redirect }]);
          expect((await send("/me")).ok).toBe(false);
        }
      } finally {
        if (before === undefined) delete profile.oauthOnly;
        else profile.oauthOnly = before;
      }
    });
    it("rechecks the issuer on every request and never creates a local grant or web session", async () => {
      const { sql } = await import("drizzle-orm");
      const response = await send("/me");
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ id: "owner", name: "Alias", ...details });
      expect(introspect).toHaveBeenCalledWith(token);
      introspect.mockResolvedValueOnce(null);
      expect((await send("/me")).status).toBe(401);
      expect(introspect).toHaveBeenCalledTimes(2);
      expect(await h.db.all(sql.raw("SELECT * FROM mobile_grant"))).toHaveLength(0);
      expect(await h.db.select().from(schema.session)).toHaveLength(0);
      expect(await h.db.select().from(schema.user)).toMatchObject([{ role: "member", emailVerified: true }]);
    });
    it("rejects foreign, inactive, expired, malformed or insufficiently scoped claims before provisioning", async () => {
      for (const extra of [{ issuer: "https://other.invalid" }, { audience: "https://other.invalid" }, { client_id: "other" },
        { active: false }, { expires_at: Math.floor(Date.now() / 1000) }, { expires_at: "invalid" }, { subject: "" },
        { scope: "profile community:read" }, { scope: claims.scope + " admin" }]) {
        introspect.mockResolvedValueOnce({ ...claims, ...extra });
        expect((await send("/me")).status).toBe(401);
      }
      introspect.mockRejectedValueOnce(new Error("issuer unavailable"));
      expect((await send("/me")).status).toBe(503);
      expect(await h.db.select().from(schema.user)).toHaveLength(0);
    });
    it("never uses a resource bearer for login, linking, local logout or browser requests", async () => {
      for (const path of ["/token", "/social/start", "/logout", "/admin"]) {
        expect((await send(path, {})).ok).toBe(false);
      }
      expect((await send("/authorize")).ok).toBe(false);
      expect((await send("/me", undefined, { cookie: "session=browser" })).status).toBe(400);
      expect((await send("/me", undefined, { authorization: "Bearer " + token + "x" })).status).toBe(401);
      expect(introspect).not.toHaveBeenCalled();
    });
    it("keeps the existing subject and administrator role without granting access to internal notes", async () => {
      await h.db.insert(schema.user).values({ id: "owner", name: "Original", role: "admin", email: address });
      await h.db.insert(schema.membership).values({ userId: "owner", workspaceId: "default", role: "admin" });
      await h.db.insert(schema.board).values(["ideas", "other"].map(id => ({ id, workspaceId: "default", name: id })));
      await h.db.insert(schema.post).values([{ id: 8, workspaceId: "default", title: "Test", boardId: "ideas" },
        { id: 9, workspaceId: "default", title: "Other", boardId: "other" }]);
      await h.db.insert(schema.comment).values({ postId: 8, internal: true, body: "Secret note" });
      expect(await (await send("/me")).json()).toEqual({ id: "owner", name: "Original", ...details });
      const thread = await send("/posts/8");
      expect(thread.status).toBe(200);
      expect(await thread.text()).not.toContain("Secret note");
      expect((await send("/posts/9")).status).toBe(404);
      expect((await send("/posts/8/comments", { body: "Internal", internal: true })).status).toBe(400);
      expect((await send("/posts/8/vote", { voted: "invalid" })).status).toBe(400);
      expect((await send("/feedback", { title: "Test", body: "missing visibility" })).status).toBe(400);
      expect(introspect).toHaveBeenCalledTimes(6);
      expect(await h.db.select().from(schema.user)).toMatchObject([{ role: "admin", emailVerified: true }]);
    });
    it("authorizes only the registered board for private feedback, public posts, votes and comments", async () => {
      const { sql } = await import("drizzle-orm");
      const { seedStatuses } = await import("./status-db");
      const migration = readFileSync(migrations + "../mobile-feedback.sql", "utf8");
      for (const statement of migration.split(";").filter(v => v.trim())) await h.db.run(sql.raw(statement));
      await seedStatuses(h.db, "default");
      await h.db.insert(schema.board).values({ id: "ideas", workspaceId: "default", name: "Ideas" });
      await h.db.insert(schema.post).values({ id: 8, workspaceId: "default", title: "Test", boardId: "ideas" });
      expect((await send("/feedback", { visibility: "private", title: "Help", body: "Private" })).status).toBe(201);
      expect((await send("/feedback", { visibility: "public", title: "Idea", body: "Public" })).status).toBe(201);
      expect((await send("/posts/8/vote", { voted: true })).status).toBe(200);
      expect((await send("/posts/8/comments", { body: "Reply" })).status).toBe(201);
      const posts = await send("/posts");
      expect(posts.status).toBe(200);
      expect(await posts.text()).not.toContain("Private");
      expect(await h.db.all(sql.raw("SELECT board_id,author_id FROM mobile_private_feedback")))
        .toEqual([{ board_id: "ideas", author_id: "owner" }]);
      expect(introspect).toHaveBeenCalledTimes(5);
    });
    it("refuses a matching email on another subject and a different email on the same subject", async () => {
      await h.db.insert(schema.user).values({ id: "owner", name: "Original", role: "member", email: address });
      for (const extra of [{ subject: "other" }, { email: "other@example.org" }]) {
        introspect.mockResolvedValueOnce({ ...claims, ...extra });
        expect((await send("/me")).status).toBe(409);
      }
      expect(await h.db.select().from(schema.user)).toMatchObject([{ id: "owner", emailVerified: false }]);
    });
  });

  it("only starts mobile links for the bearer subject, and exchanges an issuer response without exposing email", async () => {
    const { mobile } = await import("./mobile");
    const request = (path: string, value?: unknown, bearer?: string) => mobile(new Request(base + path, {
      method: value ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) },
      body: value ? JSON.stringify(value) : undefined,
    }));
    expect(await (await request("/providers")).json()).toEqual({ providers: [] });
    const details = { username: "test", linkedProviders: ["apple"] };
    const ticket = { url: profile.identityOrigin + "/api/community/mobile/start?ticket=" + "a".repeat(43) };
    const actor = { issuer: profile.identityOrigin, subject: "abc", alias: "Tester", email: "tester@example.org" };
    const start = vi.fn(async (_input: unknown) => ticket);
    const redeem = vi.fn(async () => actor);
    settings.MOBILE_IDENTITY = { providers: async () => ["apple"], profile: async () => details, start, redeem };
    expect(await (await request("/providers")).json()).toEqual({ providers: ["apple"] });
    const fields = { ...Object.fromEntries(new URL(authorize).searchParams), provider: "apple", intent: "signup" };
    expect((await request("/social/start", { ...fields, subject: "x" })).status).toBe(400);
    expect((await request("/social/start", { ...fields, intent: "link" })).status).toBe(403);
    expect((await request("/social/start", { ...fields, provider: "other" })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
    start.mockResolvedValueOnce({ url: "https://other.invalid/?ticket=123" });
    expect((await request("/social/start", fields)).status).toBe(503);
    expect(await (await request("/social/start", fields)).json()).toEqual(ticket);
    const input = { client_id: client.id, redirect_uri: client.redirect, provider: "apple", intent: "signup",
      code: "x".repeat(43), code_verifier: verifier, grant_type: "authorization_code" };
    redeem.mockResolvedValueOnce({ ...actor, issuer: "https://other.invalid" });
    expect((await request("/token", input)).status).toBe(400);
    expect((await request("/token", { ...input, intent: "link" })).status).toBe(409);
    const { access_token } = await (await request("/token", input)).json() as { access_token: string };
    expect(await (await request("/me", undefined, access_token)).json()).toEqual({ id: "abc", name: "Tester", ...details });
    expect((await request("/social/start", { ...fields, intent: "link" }, access_token)).status).toBe(200);
    expect(start).toHaveBeenLastCalledWith({ ...fields, intent: "link", subject: "abc" });
    redeem.mockResolvedValueOnce({ ...actor, subject: "someone-else" });
    expect((await request("/token", input)).status).toBe(409);
    expect(await h.db.select().from(schema.user)).toHaveLength(1);
  });

  it("localizes consent, permissions and both decisions by weighted language preference", async () => {
    const { mobile } = await import("./mobile");
    const login = await signedIn();
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    for (const [languages, lang, allow, cancel, duration] of [
      ["de-DE", "en", "Connect", "Cancel", "seven days"],
      ["IT-it", "it", "Collega", "Annulla", "sette giorni"],
      ["it;q=0,es;q=0.4,fr-CA;q=0.8", "fr", "Connecter", "Annuler", "sept jours"],
      ["es-MX, en;q=0.9", "es", "Conectar", "Cancelar", "siete días"],
    ] as const) {
      const consent = await mobile(new Request(authorize, { headers: { cookie, "accept-language": languages } }));
      expect(consent.headers.get("content-language")).toBe(lang);
      const html = await consent.text();
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain("A &amp; B");
      expect(html).toContain(duration);
      expect(html).toContain(`value="allow">${allow}</button>`);
      expect(html).toContain(`value="deny">${cancel}</button>`);
    }
  });

  it("requires consent, exact redirect and S256, consumes a code once and revokes bearer access", async () => {
    const { mobile } = await import("./mobile");
    const run = (url: string, init?: RequestInit) => mobile(new Request(url, init));
    const start = await run(authorize);
    expect(start.status).toBe(303);
    expect(new URL(start.headers.get("location")!).searchParams.get("redirect")).toBe(authorize.slice(h.origin.length));
    expect(start.headers.get("cache-control")).toContain("no-store");
    expect((await run(authorize.replace("S256", "plain"))).status).toBe(400);
    expect((await run(authorize.replace("reader.ios", "malicious.ios"))).status).toBe(400);
    expect((await run(authorize + "&state=duplicate")).status).toBe(400);
    const login = await signedIn();
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const consent = await run(authorize, { headers: { cookie } });
    expect(consent.status).toBe(200);
    expect(await consent.text()).toContain("A &amp; B");
    const decide = (choice: string, origin = h.origin) => run(authorize, { method: "POST",
      headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: "choice=" + choice });
    expect((await decide("allow", "https://other.example")).status).toBe(403);
    expect((await decide("deny")).headers.get("location")).toContain("error=access_denied");
    const approved = await decide("allow");
    expect(approved.status).toBe(303);
    const location = new URL(approved.headers.get("location")!);
    expect(location.href.split("?")[0]).toBe(client.redirect);
    expect(location.searchParams.get("state")).toBe(state);
    const redeem = (code_verifier: string) => run(base + "/token", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: client.id, redirect_uri: client.redirect, code_verifier,
        code: location.searchParams.get("code"), grant_type: "authorization_code" }),
    });
    expect((await redeem("b".repeat(43))).status).toBe(400);
    const exchanges = await Promise.all([redeem(verifier), redeem(verifier)]);
    expect(exchanges.map(r => r.status).sort()).toEqual([200, 400]);
    const { access_token } = await exchanges.find(r => r.ok)!.json() as { access_token: string };
    const headers = { authorization: "Bearer " + access_token, "content-type": "application/json" };
    const me = () => run(base + "/me", { headers });
    expect((await run(base + "/me", { headers: { cookie } })).status).toBe(400);
    expect(await (await me()).json()).toEqual({ id: "network-subject", name: "A & B" });
    settings.MOBILE_CLIENTS = JSON.stringify([{ ...client, board: "support" }]);
    expect((await me()).status).toBe(401);
    settings.MOBILE_CLIENTS = JSON.stringify([client]);
    expect((await run(base + "/logout", { method: "POST", headers, body: "{}" })).status).toBe(204);
    expect((await me()).status).toBe(401);
    delete settings.MOBILE_CLIENTS;
    expect((await run(authorize)).status).toBe(404);
  });
});
