import { profile } from "@openheard/db/community";
import type { Db } from "@openheard/db";
import { verification } from "@openheard/db/schema/auth";
import type { BetterAuthPlugin, Session } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { and, eq, gt, like, lt } from "drizzle-orm";
import type { IdentityService } from "./identity";

export const grantPattern = /^[A-Za-z0-9_-]{1,128}$/;
const adminPassword = "admin:password"; // Cannot be a grant ID.
const key = (clientId: string, session: Session) => `hosted-session:${clientId}:${session.userId}:${session.id}`;

// Keep the grant server-side even when Better Auth stores sessions in KV.
// Only the password route, after the administrator check, gets the local marker.
export async function bindHostedSession(db: Db, clientId: string, session: Session, grantId: string | null) {
  await db.delete(verification).where(and(like(verification.identifier, "hosted-session:%"), lt(verification.expiresAt, new Date())));
  await db.insert(verification).values({
    id: crypto.randomUUID(), identifier: key(clientId, session), expiresAt: session.expiresAt, value: grantId ?? adminPassword,
  });
}

export function hostedSession(db: Db, clientId: string, service?: IdentityService) {
  return {
    id: "hosted-session",
    hooks: {
      after: [{
        matcher: (ctx) => ctx.path === "/get-session",
        handler: createAuthMiddleware(async (ctx) => {
          const result = ctx.context.session;
          if (!ctx.context.returned) return;
          if (!result) return ctx.json(null);
          const { session, user } = result;
          const [binding] = await db.select().from(verification).where(and(
            eq(verification.identifier, key(clientId, session)), gt(verification.expiresAt, new Date()),
          )).limit(1);
          let active = false;
          if (binding?.value === adminPassword) {
            active = !profile.oauthOnly && "role" in user && user.role === "admin";
          } else if (binding && grantPattern.test(binding.value)) {
            try {
              active = await service?.communityActive?.({ grantId: binding.value, subject: user.id }) === true;
            } catch {
              // No cached access when the issuer is unavailable.
            }
          }
          if (!active || !binding) {
            ctx.context.session = null;
            return ctx.json(null);
          }
          // Better Auth rolls the session expiry on active browsers.
          const refreshed = (ctx.context.returned as { session: Session }).session;
          if (refreshed.expiresAt > binding.expiresAt) {
            await db.update(verification).set({ expiresAt: refreshed.expiresAt }).where(eq(verification.id, binding.id));
          }
        }),
      }],
    },
  } satisfies BetterAuthPlugin;
}
