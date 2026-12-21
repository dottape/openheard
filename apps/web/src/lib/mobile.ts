import { configuredProviders, createAuth } from "@openheard/auth";
import { verifiedMember } from "@openheard/auth/identity";
import { createDb, membership, user, type Db } from "@openheard/db";
import { profile } from "@openheard/db/community";
import { env } from "@openheard/env/server";
import { and, eq, gt, inArray } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { consentCopy, isConsentLanguage, type ConsentLanguage } from "./mobile-consent";
import { mobilePosts } from "./mobile-posts";
import { rateLimit } from "./rate-limit";

const grant = sqliteTable("mobile_grant", {
  digest: text("digest").primaryKey(),
  kind: text("kind").notNull(),
  registration: text("registration").notNull(),
  subject: text("subject").notNull(),
  challenge: text("challenge"),
  expires: integer("expires").notNull(),
});
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const client = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,64}$/),
  redirect: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}:\/\/oauth\/callback$/),
  board: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  name: z.string().trim().min(1).max(80),
}).strict();
type Client = z.infer<typeof client>;
const authorization = z.object({
  response_type: z.literal("code"), client_id: client.shape.id, redirect_uri: client.shape.redirect,
  code_challenge_method: z.literal("S256"), code_challenge: opaque,
  state: z.string().regex(/^[A-Za-z0-9._~-]{22,128}$/),
}).strict();
const exchange = z.object({
  grant_type: z.literal("authorization_code"), code: opaque, client_id: client.shape.id,
  redirect_uri: client.shape.redirect, code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
}).strict();
const prefix = "/api/mobile/v1";
const reject = (status: number) => new Response(null, { status });
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const secret = () => encode(crypto.getRandomValues(new Uint8Array(32)));
export async function digest(value: string) {
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
// Bind both grant types to the original issuer, audience, client and board.
// Rotating a registration invalidates tokens without transferring their rights.
const registration = (c: Client) => JSON.stringify([profile.identityOrigin, profile.host, c.id, c.redirect, c.board]);
const escapeHTML = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function member(db: Db, subject: string, email?: string) {
  const [account] = await db.select({ id: user.id, name: user.name }).from(user)
    .innerJoin(membership, eq(membership.userId, user.id))
    .where(and(eq(user.id, subject), email ? eq(user.email, email) : undefined, eq(user.emailVerified, true), inArray(user.role, ["member", "admin"]),
      eq(membership.workspaceId, "default"))).limit(1);
  return account;
}

const approval = "__Host-community-approval";
export async function beginMobileConsent(db: Db, target: URL, subject: string, language?: ConsentLanguage) {
  // Hash the choice with the approval token, keeping the registered app URL unchanged.
  const token = secret() + (language ? "." + language : "");
  await db.insert(grant).values({ digest: await digest(token), kind: "code", registration: "consent",
    subject, challenge: await digest(target.href), expires: Date.now() + 300_000 });
  return approval + "=" + token + "; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=300";
}

async function consentSubject(db: Db, request: Request) {
  if (!profile.hostedLoginOrigin) {
    const session = await createAuth().api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
    return session ? { id: session.user.id } : undefined;
  }
  const token = (request.headers.get("cookie") ?? "").split(/;\s*/).find(v => v.startsWith(approval + "="))?.slice(approval.length + 1);
  if (!token) return;
  const [nonce, language, ...extra] = token.split(".");
  if (!opaque.safeParse(nonce).success || extra.length || (language !== undefined && !isConsentLanguage(language))) return;
  const match = and(eq(grant.kind, "code"), eq(grant.registration, "consent"), eq(grant.digest, await digest(token)),
    eq(grant.challenge, await digest(request.url)), gt(grant.expires, Date.now()));
  const [record] = request.method === "GET" ? await db.select().from(grant).where(match) : await db.delete(grant).where(match).returning();
  return record ? { id: record.subject, language } : undefined;
}

async function authorize(request: Request, db: Db, clients: Client[]) {
  const url = new URL(request.url);
  const params = authorization.safeParse(Object.fromEntries(url.searchParams));
  if (!params.success || url.searchParams.size !== Object.keys(authorization.shape).length) return reject(400);
  const p = params.data;
  const c = clients.find(c => c.id === p.client_id && c.redirect === p.redirect_uri);
  if (!c) return reject(400);
  const read = request.method === "GET";
  if (!read && request.headers.get("origin") !== url.origin) return reject(403);
  const approvalData = await consentSubject(db, request);
  if (!approvalData) {
    if (!read) return reject(401);
    const login = new URL(profile.hostedLoginOrigin ? "/api/identity/start" : "/login", url);
    login.searchParams.set("redirect", url.pathname + url.search);
    return Response.redirect(login.toString(), 303);
  }
  const account = await member(db, approvalData.id);
  if (!account) return reject(403);
  if (read) {
    const t = consentCopy(request, approvalData.language);
    const name = escapeHTML(c.name);
    const details = await mobileProfile(account.id);
    const handle = details?.username ? escapeHTML(details.username) : null;
    const label = handle ? handle + " · " + escapeHTML(account.name) : escapeHTML(account.name);
    return new Response(`<!doctype html><html lang="${t.language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.question(name)}</title><style>body{font:1.1rem/1.5 system-ui;margin:12vh auto;padding:1.5rem;max-width:28rem;color:#222;background:#faf9f5}button{font:inherit;padding:.6rem 1rem;margin:.5rem .3rem 0 0;border:1px solid;border-radius:.6rem}button:first-child{background:#222;color:white}</style>
<main><h1>${t.question(name)}</h1><p>${t.signedIn} <strong>${label}</strong>.</p>
<p>${t.permissions(escapeHTML(c.board))}</p>
<form method="post"><button name="choice" value="allow">${t.allow}</button><button name="choice" value="deny">${t.cancel}</button></form></main></html>`,
      { headers: { "content-type": "text/html; charset=utf-8", "content-language": t.language, "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" } });
  }
  const choice = await request.text();
  const callback = new URL(c.redirect);
  callback.searchParams.set("state", p.state);
  if (choice === "choice=allow") {
    const code = secret();
    await db.insert(grant).values({ digest: await digest(code), kind: "code", registration: registration(c),
      subject: account.id, challenge: p.code_challenge, expires: Date.now() + 90_000 });
    callback.searchParams.set("code", code);
  } else if (choice === "choice=deny") {
    callback.searchParams.set("error", "access_denied");
  } else return reject(400);
  const headers = new Headers({ location: callback.toString() });
  if (profile.hostedLoginOrigin) headers.set("set-cookie", approval + "=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  return new Response(null, { status: 303, headers });
}

const provider = z.enum(["google", "apple"]);
const social = { provider, intent: z.enum(["login", "signup", "link"]) };
const startInput = authorization.extend(social);
const tokenInput = z.union([exchange, exchange.extend(social)]);
const subject = z.object({
  issuer: z.literal(profile.identityOrigin), subject: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  alias: z.string().min(1).max(128), email: z.string().trim().toLowerCase().max(254).email(),
});
type Identity = {
  introspect(token: string): Promise<unknown>;
  providers(): Promise<unknown>;
  profile(subject: string): Promise<unknown>;
  start(input: z.infer<typeof startInput> & { subject?: string }): Promise<unknown>;
  redeem(input: z.infer<typeof exchange> & Pick<z.infer<typeof startInput>, "provider" | "intent">): Promise<unknown>;
};
const identity = () => (env as unknown as { MOBILE_IDENTITY?: Identity }).MOBILE_IDENTITY;

async function mobileProfile(id: string) {
  // A temporary issuer outage must not break an existing session.
  const service = identity();
  if (!service) return;
  const details = z.object({ username: z.string().max(128).nullable(), linkedProviders: z.array(provider).max(2) });
  const result = details.safeParse(await service.profile(id).catch(() => null));
  return result.success ? result.data : undefined;
}

async function start(request: Request, clients: Client[], subjectId?: string) {
  const input = startInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  const p = input.data;
  if ((p.intent === "link") !== Boolean(subjectId)) return reject(403);
  if (!clients.some(c => c.id === p.client_id && c.redirect === p.redirect_uri)) return reject(400);
  const service = identity();
  if (!service) return reject(503);
  const result = await service.start(subjectId ? { ...p, subject: subjectId } : p);
  if (!result) return reject(400);
  const { url } = z.object({ url: z.string() }).parse(result);
  const prefix = profile.identityOrigin + "/api/community/mobile/start?ticket=";
  if (!url.startsWith(prefix) || !opaque.safeParse(url.slice(prefix.length)).success) return reject(503);
  return Response.json({ url });
}

async function token(request: Request, db: Db, clients: Client[]) {
  const input = tokenInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  const p = input.data;
  const c = clients.find(c => c.id === p.client_id && c.redirect === p.redirect_uri);
  if (!c) return reject(400);
  let id: string;
  if ("provider" in p) {
    const service = identity();
    if (!service) return reject(503);
    const verified = subject.safeParse(await service.redeem(p));
    if (!verified.success) return reject(400);
    const { subject: stable, email, alias } = verified.data;
    id = stable;
    // The verified issuer owns the stable subject. No mailbox-based joins.
    if (p.intent !== "link") {
      const [created] = await db.insert(user).values({
        id, email, name: alias, emailVerified: true, role: "member",
      }).onConflictDoNothing().returning({ id: user.id });
      if (created) await db.insert(membership).values({ workspaceId: "default", userId: id, role: "member" }).onConflictDoNothing();
    }
    const [existing] = await db.select({ email: user.email }).from(user).where(eq(user.id, id)).limit(1);
    if (!existing || existing.email !== email) return reject(409);
  } else {
    const [code] = await db.delete(grant).where(and(eq(grant.kind, "code"), eq(grant.digest, await digest(p.code)),
      eq(grant.registration, registration(c)), eq(grant.challenge, await digest(p.code_verifier)), gt(grant.expires, Date.now()))).returning();
    if (!code) return reject(400);
    id = code.subject;
  }
  if (!await member(db, id)) return reject(403);
  const value = secret();
  const seconds = 7 * 86400;
  await db.insert(grant).values({ digest: await digest(value), kind: "access", subject: id,
    registration: registration(c), expires: Date.now() + seconds * 1000 });
  return Response.json({ access_token: value, token_type: "Bearer", expires_in: seconds });
}

export async function boundedRequest(request: Request, path: string) {
  if (request.method === "GET") return request;
  if (request.method !== "POST" || !request.body) return reject(405);
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type !== (path === "/authorize" ? "application/x-www-form-urlencoded" : "application/json")) return reject(415);
  const reader = request.body.getReader();
  const buffer = new Uint8Array(32_768);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > buffer.length - length) {
      await reader.cancel();
      return reject(413);
    }
    buffer.set(value, length);
    length += value.length;
  }
  return new Request(request.url, { method: "POST", headers: request.headers, body: buffer.slice(0, length) });
}

const accessClaims = subject.extend({
  active: z.literal(true), audience: z.string(), client_id: client.shape.id,
  scope: z.literal("profile community:read community:write"), expires_at: z.number().int(),
});

async function issuerResource(token: string, request: Request, path: string, db: Db, clients: Client[]) {
  // Keep the issuer bearer out of browser sessions, grant exchange and account management.
  const allowed = request.method === "GET"
    ? path === "/me" || /^\/posts(?:\/[1-9]\d{0,14})?$/.test(path)
    : path === "/feedback" || /^\/posts\/[1-9]\d{0,14}\/(vote|comments)$/.test(path);
  if (!allowed) return reject(403);
  const service = identity();
  if (!service) return reject(503);
  // Revocation must take effect on the next request, even for an existing member.
  const proof = accessClaims.safeParse(await service.introspect(token));
  if (!proof.success || proof.data.audience !== "https://" + profile.host || proof.data.expires_at <= Date.now() / 1000) return reject(401);
  const { subject: id, email, alias, client_id } = proof.data;
  const c = clients.find(c => c.id === client_id);
  if (!c) return reject(401);
  let account = await member(db, id, email);
  if (!account) {
    if (!await verifiedMember(db, id, email, alias)) return reject(409);
    account = await member(db, id, email);
  }
  if (!account) return reject(401);
  return resource(request, path, db, account, c);
}

async function handle(raw: Request) {
  const url = new URL(raw.url);
  const config = (env as unknown as { MOBILE_CLIENTS?: string }).MOBILE_CLIENTS;
  const providers = configuredProviders();
  if (!config || providers.length !== 1 || providers[0] !== "community" || url.origin !== "https://" + profile.host) return reject(404);
  // An issuer-only deployment consumes scoped bearer tokens. Exact loopback
  // endpoints are registration metadata here, never a local redirect target.
  const resourceClient = client.extend({
    redirect: z.union([client.shape.redirect, z.string().refine(value => {
      const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/oauth\/callback$/.exec(value);
      return !!match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
    })]),
  });
  const clients = z.array(profile.oauthOnly ? resourceClient : client).min(1).parse(JSON.parse(config));
  if (new Set(clients.map(c => c.id)).size !== clients.length ||
      new Set(clients.map(c => c.redirect)).size !== clients.length ||
      clients.some(c => !profile.categories.some(b => b.id === c.board && b.kind !== "rfc"))) return reject(503);
  const path = url.pathname.substring(prefix.length);
  const ip = raw.headers.get("cf-connecting-ip") || "unknown";
  const write = raw.method !== "GET";
  const limited = await rateLimit("mobile:" + ip + (write ? ":write" : ":read"), { max: write ? 30 : 120, failClosed: true });
  if (!limited.allowed) return reject(429);
  const request = await boundedRequest(raw, path);
  if (request instanceof Response) return request;
  const db = createDb();
  const issued = /^Bearer (dt_[A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  // Strict deployments accept only scoped grants issued by the identity server.
  if (profile.oauthOnly && !issued) return reject(401);
  if (!issued && path === "/authorize") return authorize(request, db, clients);
  if (url.search || request.headers.has("origin") || request.headers.has("cookie")) return reject(400);
  if (issued) return issuerResource(issued[1]!, request, path, db, clients);
  if (path === "/token") return write ? token(request, db, clients) : reject(405);
  if (path === "/providers" && !write) {
    const list = await identity()?.providers();
    return Response.json({ providers: z.array(provider).max(2).parse(list ?? []) });
  }
  if (path === "/social/start" && write && !request.headers.has("authorization")) return start(request, clients);
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return reject(401);
  const key = await digest(bearer[1]!);
  const [access] = await db.select().from(grant).where(and(eq(grant.kind, "access"), eq(grant.digest, key), gt(grant.expires, Date.now())));
  const c = clients.find(c => registration(c) === access?.registration);
  if (!access || !c) return reject(401);
  if (path === "/logout" && write) {
    await db.delete(grant).where(eq(grant.digest, key));
    return new Response(null, { status: 204 });
  }
  const account = await member(db, access.subject);
  if (!account) return reject(401);
  if (path === "/social/start" && write) return start(request, [c], account.id);
  return resource(request, path, db, account, c);
}

async function resource(request: Request, path: string, db: Db, account: { id: string; name: string }, c: Client) {
  const write = request.method !== "GET";
  if (path === "/me" && !write) {
    const extra = await mobileProfile(account.id);
    return Response.json({ ...account, ...extra });
  }
  if (write && !(await rateLimit("mobile:member:" + account.id, { max: 15, failClosed: true })).allowed) return reject(429);
  return mobilePosts(request, path, db, account, c.board);
}

export async function mobile(request: Request) {
  // Do not log request bodies, grant codes, or SQL errors with bound values.
  const response = await handle(request).catch(() => reject(503));
  const result = new Response(response.body, response);
  result.headers.set("cache-control", "private, no-store");
  result.headers.set("referrer-policy", "same-origin");
  result.headers.set("x-robots-tag", "noindex, nofollow");
  return result;
}
