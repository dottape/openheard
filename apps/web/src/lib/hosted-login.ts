import { configuredProviders, createAuth } from "@openheard/auth";
import { verifiedMember } from "@openheard/auth/identity";
import { createDb } from "@openheard/db";
import { profile } from "@openheard/db/community";
import { env } from "@openheard/env/server";
import { z } from "zod";
import { beginMobileConsent, boundedRequest, digest, secret } from "./mobile";
import { isConsentLanguage } from "./mobile-consent";

const flow = "__Host-community-login";
const key = /^[A-Za-z0-9_-]{43}$/;
const proof = z.object({
  issuer: z.literal(profile.identityOrigin), subject: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  email: z.string().trim().toLowerCase().max(254).email(), alias: z.string().min(1).max(128),
});
const grant = proof.extend({ grantId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
type Issuer = {
  hostedRedeem(input: { code: string; verifier: string }): Promise<unknown>;
  communityExchange(input: { code: string; verifier: string }, ip: string): Promise<unknown>;
};

function redirect(location: string, cookies: string[]) {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}
function fail(status: number) {
  return new Response("Sign-in could not be completed. Return to the app or the community and try again.", { status });
}
function destination(path: string, origin: string) {
  if (path.length > 1800 || !/^\/(?![/\\])/.test(path) || /[\x00-\x1f\\]/.test(path)) return null;
  const url = new URL(path, origin);
  if (url.origin !== origin || url.pathname.startsWith("//") || url.pathname === "/login" || url.pathname === "/account/return") return null;
  if (url.pathname.startsWith("/api/") && url.pathname !== "/api/mobile/v1/authorize") return null;
  return url;
}

async function handle(request: Request) {
  const url = new URL(request.url);
  const host = profile.hostedLoginOrigin;
  const client = profile.hostedOAuthClientId;
  const providers = configuredProviders();
  if (!host || providers.length !== 1 || providers[0] !== "community" || url.origin !== "https://" + profile.host) return fail(404);
  if (url.pathname === "/api/identity/start" || url.pathname === "/login") {
    if (request.method !== "GET") return fail(405);
    const target = destination(url.searchParams.get("redirect") ?? "/", url.origin);
    if (!target || (profile.oauthOnly && target.pathname === "/api/mobile/v1/authorize")) return fail(400);
    const state = secret();
    const verifier = secret();
    const login = new URL(client ? "/oauth/authorize" : "/login", host);
    if (client) {
      login.search = new URLSearchParams({
        response_type: "code", client_id: client, redirect_uri: url.origin + "/account/return",
        scope: "profile", code_challenge_method: "S256", code_challenge: await digest(verifier),
      }).toString();
    } else login.searchParams.set("challenge", await digest(verifier));
    login.searchParams.set("state", state);
    const next = encodeURIComponent(target.pathname + target.search + target.hash);
    if (next.length > 3400) return fail(400);
    return redirect(login.href, [
      flow + "=" + state + "." + verifier + "." + next + "; Path=/; Max-Age=900; Secure; HttpOnly; SameSite=" + (client ? "Lax" : "None"),
    ]);
  }
  if (client) {
    if (url.pathname !== "/account/return") return fail(404);
    if (request.method !== "GET") return fail(405);
  } else {
    if (url.pathname !== "/api/identity/callback" || url.search) return fail(404);
    if (request.method !== "POST" || request.headers.get("origin") !== host) return fail(403);
  }
  const cookiesIn = request.headers.get("cookie")?.split(/;\s*/).filter(v => v.startsWith(flow + "="));
  const cookie = cookiesIn?.length === 1 ? cookiesIn[0]!.slice(flow.length + 1) : undefined;
  if (!cookie || cookie[43] !== "." || cookie[87] !== ".") return fail(400);
  const state = cookie.slice(0, 43), verifier = cookie.slice(44, 87);
  const target = destination(decodeURIComponent(cookie.slice(88)), url.origin);
  if (!target || (profile.oauthOnly && target.pathname === "/api/mobile/v1/authorize") || !key.test(state) || !key.test(verifier)) return fail(400);
  const service = (env as unknown as { COMMUNITY_IDENTITY: Issuer }).COMMUNITY_IDENTITY;
  const clear = flow + "=; Path=/; Secure; HttpOnly; Max-Age=0; SameSite=" + (client ? "Lax" : "None");
  let language: Parameters<typeof beginMobileConsent>[3];
  let verified: z.infer<typeof proof> & { grantId?: string };
  if (client) {
    const params = url.searchParams;
    if (params.get("iss") !== host || params.get("state") !== state || params.size !== 3) return fail(400);
    if (params.get("error") === "access_denied") return redirect(url.origin + "/", [clear]);
    const code = params.get("code");
    if (!code || code.length > 1024) return fail(400);
    const result = grant.safeParse(await service.communityExchange({ code, verifier }, request.headers.get("cf-connecting-ip") || ""));
    if (!result.success) return fail(401);
    verified = result.data;
  } else {
    const form = await boundedRequest(request, "/authorize");
    if (form instanceof Response) return form;
    const data = new URLSearchParams(await form.text());
    const code = data.get("code");
    const lang = data.get("lang") ?? undefined;
    if (lang !== undefined && !isConsentLanguage(lang)) return fail(400);
    if (data.size !== (lang ? 3 : 2) || data.get("state") !== state || !code || !key.test(code)) return fail(400);
    const result = proof.safeParse(await service.hostedRedeem({ code, verifier }));
    if (!result.success) return fail(401);
    language = lang;
    verified = result.data;
  }
  const { subject: id, email, alias, grantId } = verified;
  // A mobile callback authorizes one consent screen only. It must not mint a
  // general browser session even if the verified subject administers the site.
  if (target.pathname === "/api/mobile/v1/authorize") {
    const db = createDb();
    if (!await verifiedMember(db, id, email, alias)) return fail(409);
    return redirect(target.href, [clear, await beginMobileConsent(db, target, id, language)]);
  }
  const headers = new Headers({ origin: url.origin, "content-type": "application/json" });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  const result = await createAuth({ hostedUser: { id, email, alias, grantId } }).handler(
    new Request(url.origin + "/api/auth" + profile.signInPath, { method: "POST", headers, body: JSON.stringify({ email }) }),
  );
  const cookies = result.headers.getSetCookie();
  if (!result.ok || !cookies.length) return fail(result.ok ? 503 : result.status);
  return redirect(target.href, [clear, ...cookies]);
}

export async function hostedLogin(request: Request) {
  const response = await handle(request).catch(() => fail(503));
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("x-robots-tag", "noindex, nofollow");
  return response;
}
