import { configuredProviders, createAuth } from "@openheard/auth";
import { createDb, membership, user, type Db } from "@openheard/db";
import { profile } from "@openheard/db/community";
import { env } from "@openheard/env/server";
import { and, eq, gt } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";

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
const secret = () => encode(crypto.getRandomValues(new Uint8Array(32)));
async function digest(value: string) {
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
// Bind both grant types to the original issuer, audience, client and board.
// Rotating a registration invalidates tokens without transferring their rights.
const registration = (c: Client) => JSON.stringify([profile.identityOrigin, profile.host, c.id, c.redirect, c.board]);
const escapeHTML = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function member(db: Db, subject: string) {
  const [account] = await db.select({ id: user.id, name: user.name }).from(user)
    .innerJoin(membership, eq(membership.userId, user.id))
    .where(and(eq(user.id, subject), eq(user.emailVerified, true), eq(user.role, "member"),
      eq(membership.workspaceId, "default"))).limit(1);
  return account;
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
  const session = await createAuth().api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  if (!session) {
    if (!read) return reject(401);
    const login = new URL("/login", url);
    login.searchParams.set("redirect", url.pathname + url.search);
    return Response.redirect(login.toString(), 303);
  }
  const account = await member(db, session.user.id);
  if (!account) return reject(403);
  if (read) {
    const name = escapeHTML(c.name);
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name}</title><style>body{font:1.1rem/1.5 system-ui;margin:12vh auto;padding:1.5rem;max-width:28rem;color:#222;background:#faf9f5}button{font:inherit;padding:.6rem 1rem;margin:.5rem .3rem 0 0;border:1px solid;border-radius:.6rem}button:first-child{background:#222;color:white}</style>
<main><h1>Connect ${name}?</h1><p>Signed in as <strong>${escapeHTML(account.name)}</strong>.</p>
<p>Allow this app to read your profile and the ${escapeHTML(c.board)} board, vote, comment and submit public or private feedback for seven days. Only approve a sign-in you started.</p>
<form method="post"><button name="choice" value="allow">Connect</button><button name="choice" value="deny">Cancel</button></form></main></html>`,
      { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" } });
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
  return new Response(null, { status: 303, headers: { location: callback.toString() } });
}

async function token(request: Request, db: Db, clients: Client[]) {
  const input = exchange.safeParse(await request.json().catch(() => null));
  if (!input.success) return reject(400);
  const p = input.data;
  const c = clients.find(c => c.id === p.client_id && c.redirect === p.redirect_uri);
  if (!c) return reject(400);
  const [code] = await db.delete(grant).where(and(eq(grant.kind, "code"), eq(grant.digest, await digest(p.code)),
    eq(grant.registration, registration(c)), eq(grant.challenge, await digest(p.code_verifier)), gt(grant.expires, Date.now()))).returning();
  if (!code || !await member(db, code.subject)) return reject(400);
  const value = secret();
  const seconds = 7 * 86400;
  await db.insert(grant).values({ digest: await digest(value), kind: "access", subject: code.subject,
    registration: registration(c), expires: Date.now() + seconds * 1000 });
  return Response.json({ access_token: value, token_type: "Bearer", expires_in: seconds });
}

async function boundedRequest(request: Request, path: string) {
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

async function handle(raw: Request) {
  const url = new URL(raw.url);
  const config = (env as unknown as { MOBILE_CLIENTS?: string }).MOBILE_CLIENTS;
  const providers = configuredProviders();
  if (!config || providers.length !== 1 || providers[0] !== "community" || url.origin !== "https://" + profile.host) return reject(404);
  const clients = z.array(client).min(1).parse(JSON.parse(config));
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
  if (path === "/authorize") return authorize(request, db, clients);
  if (url.search || request.headers.has("origin") || request.headers.has("cookie")) return reject(400);
  if (path === "/token") return write ? token(request, db, clients) : reject(405);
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
  if (path === "/me" && !write) return Response.json(account);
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
