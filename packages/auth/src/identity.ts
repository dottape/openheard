import { profile } from "@openheard/db/community";
import type { Db } from "@openheard/db";
import { user } from "@openheard/db/schema/auth";
import { membership } from "@openheard/db/schema/feedback";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { grantPattern } from "./hosted-session";

export type IdentityService = {
  fetch(request: Request): Promise<Response>;
  communityActive?(input: { grantId: string; subject: string }): Promise<boolean>;
};
const issuer = profile.identityOrigin;
// A custom identity endpoint must never replace the administrator password route.
if (!/^\/sign-in\/[a-z0-9-]+$/.test(profile.signInPath) || ["/sign-in/email", "/sign-in/social", "/sign-in/magic-link"].includes(profile.signInPath)) {
  throw new Error("Invalid community sign-in path");
}

const email = z.string().trim().toLowerCase().max(254).email();
const challenge = z.object({ email }).strict();
const confirmation = z.object({
  email,
  alias: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,31}$/u),
  code: z.string().regex(/^\d{6}$/),
}).strict();
const identityResponse = z.object({ user: z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), alias: z.string().min(1).max(128) }) });

// Only call the trusted Worker binding. Never copy a browser session into the
// issuer, or send an issuer cookie back to the browser. The temporary issuer
// session identifies the subject, not the email address or any supplied role.
async function exchange(service: IdentityService, request: Request, body: z.infer<typeof confirmation> | z.infer<typeof challenge>, delegated: boolean) {
  async function call(action: "code" | "verify" | "thread" | "identity" | "logout", cookie?: string) {
    const headers = new Headers({ origin: issuer, "content-type": "application/json" });
    if (cookie) headers.set("cookie", cookie);
    const ip = request.headers.get("cf-connecting-ip");
    if (ip) headers.set("cf-connecting-ip", ip);
    const read = action === "thread" || action === "identity";
    return service.fetch(new Request(issuer + "/api/community/" + action + profile.identityQuery, {
      method: read ? "GET" : "POST", headers, redirect: "manual",
      body: read ? undefined : JSON.stringify(action === "logout" ? {} : body),
    }));
  }
  const verify = "code" in body;
  const response = await call(verify ? "verify" : "code");
  if (!response.ok) return new Response(null, { status: response.status === 429 ? 429 : response.status >= 500 ? 503 : 400 });
  if (!verify) return Response.json({ ok: true });
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (!cookie) return new Response(null, { status: 401 });
  try {
    if (delegated) {
      const response = await call("identity", cookie);
      if (!response.ok) return new Response(null, { status: 503 });
      const { subject, alias } = z.object({
        issuer: z.literal(issuer), subject: identityResponse.shape.user.shape.id, alias: identityResponse.shape.user.shape.alias,
      }).parse(await response.json());
      return { id: subject, alias };
    }
    const thread = await call("thread", cookie);
    if (!thread.ok) return new Response(null, { status: 503 });
    return identityResponse.parse(await thread.json()).user;
  } finally {
    const logout = await call("logout", cookie);
    if (!logout.ok) throw new Error("Identity logout failed");
  }
}

export async function verifiedMember(db: Db, id: string, email: string, alias: string) {
  // Never join an account by matching its email. A conflict with an
  // existing subject or mailbox requires an operator to investigate.
  await db.insert(user).values({ id, email, name: alias, emailVerified: true, role: "member" }).onConflictDoNothing();
  const [account] = await db.select().from(user).where(eq(user.id, id)).limit(1);
  if (!account || account.email !== email) return null;
  if (!account.emailVerified) {
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, id));
    account.emailVerified = true;
  }
  await db.insert(membership).values({ workspaceId: "default", userId: id, role: "member" }).onConflictDoNothing();
  return account;
}

export type HostedUser = { id: string; email: string; alias: string; grantId?: string };

export function communityIdentity(db: Db, service?: IdentityService, delegated = false, hosted?: HostedUser) {
  return {
    id: profile.identityId,
    endpoints: {
      signInCommunity: createAuthEndpoint(profile.signInPath, {
        method: "POST", requireRequest: true, body: z.union([challenge, confirmation]),
      }, async (ctx) => {
        if (!service) return new Response(null, { status: 503 });
        if (profile.hostedOAuthClientId && (!hosted?.grantId || !grantPattern.test(hosted.grantId))) {
          return new Response(null, { status: 401 });
        }
        let subject;
        try {
          // Hosted identity is supplied only by the server after it redeems the code.
          if (hosted && hosted.email !== ctx.body.email) return new Response(null, { status: 409 });
          subject = hosted ?? await exchange(service, ctx.request, ctx.body, delegated);
        } catch {
          return new Response(null, { status: 503 });
        }
        if (subject instanceof Response) return subject;
        const { id, alias } = subject;
        const email = ctx.body.email;
        const account = await verifiedMember(db, id, email, alias);
        if (!account) return new Response(null, { status: 409 });
        const session = await ctx.context.internalAdapter.createSession(id);
        await setSessionCookie(ctx, { session, user: account });
        return ctx.json({ ok: true });
      }),
    },
  } satisfies BetterAuthPlugin;
}

// Expose no management, account-linking or unconfigured provider endpoints.
export function permittedAuthRoute(request: Request, origin: string, providers = profile.authProviders): boolean {
  const url = new URL(request.url);
  if (url.origin !== origin || !url.pathname.startsWith("/api/auth/")) return false;
  const path = url.pathname.slice("/api/auth".length);
  if (profile.oauthOnly) {
    return (request.method === "GET" && path === "/get-session") ||
      (request.method === "POST" && request.headers.get("origin") === origin && path === "/sign-out");
  }
  const community = providers.includes("community");
  const password = providers.includes("password");
  if (request.method === "GET") {
    return path === "/get-session" ||
      (password && (path === "/verify-email" || /^\/reset-password\/[A-Za-z0-9_-]+$/.test(path))) ||
      (providers.includes("magic-link") && path === "/magic-link/verify") ||
      (providers.includes("google") && path === "/callback/google");
  }
  if (request.method !== "POST" || request.headers.get("origin") !== origin) return false;
  return path === "/sign-out" ||
    (community && ((!profile.hostedLoginOrigin && path === profile.signInPath) || path === "/sign-in/email")) ||
    (password && ["/sign-in/email", "/sign-up/email", "/request-password-reset", "/reset-password", "/send-verification-email"].includes(path)) ||
    (providers.includes("magic-link") && path === "/sign-in/magic-link") ||
    (providers.includes("google") && path === "/sign-in/social");
}
