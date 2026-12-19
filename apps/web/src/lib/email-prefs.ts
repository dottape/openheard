// Opting in and out of workspace emails. Server-only: pulls the database in.
// Server functions and the one-click route import it; never a component.
import { changelogSubscriber, createDb, emailOptout, statusSubscription, workspace } from "@openheard/db";
import type { Db, EmailKind } from "@openheard/db";
import { env } from "@openheard/env/server";
import { and, eq, exists } from "drizzle-orm";

import type { ProductChoice } from "./products";
import { verifyEmailToken } from "./email-token";

export const emailSecret = () => (env as unknown as { BETTER_AUTH_SECRET: string }).BETTER_AUTH_SECRET;

export async function optOut(db: Db, workspaceId: string, email: string, kind: EmailKind) {
  const target = kind === "changelog" ? changelogSubscriber : statusSubscription;
  await db.batch([
    db.insert(emailOptout).values({ workspaceId, email, kind }).onConflictDoNothing(),
    db.delete(target).where(and(eq(target.workspaceId, workspaceId), eq(target.email, email))),
  ]);
}

function optedOutAddress(workspaceId: string, email: string, kind: EmailKind) {
  return and(eq(emailOptout.workspaceId, workspaceId), eq(emailOptout.email, email), eq(emailOptout.kind, kind));
}

export async function optIn(db: Db, workspaceId: string, email: string, ...[kind, product]: ["status"] | ["changelog", ProductChoice]) {
  const allow = db.delete(emailOptout).where(optedOutAddress(workspaceId, email, kind));
  if (kind === "status") {
    await db.batch([allow, db.insert(statusSubscription).values({ workspaceId, email }).onConflictDoNothing()]);
    return;
  }
  const confirmed = { product, confirmedAt: new Date(), pendingNonce: null };
  await db.batch([
    allow,
    db.insert(changelogSubscriber).values({ workspaceId, email, ...confirmed })
      .onConflictDoUpdate({ target: [changelogSubscriber.workspaceId, changelogSubscriber.email], set: confirmed }),
  ]);
}

// The signed link holds the requested choice. Until it is confirmed, a public
// request can only replace the pending nonce, never an active subscription.
export async function requestPending(db: Db, workspaceId: string, email: string) {
  const pendingNonce = crypto.randomUUID();
  await db.insert(changelogSubscriber).values({ workspaceId, email, pendingNonce })
    .onConflictDoUpdate({ target: [changelogSubscriber.workspaceId, changelogSubscriber.email], set: { pendingNonce } });
  return pendingNonce;
}

export async function confirmPending(db: Db, workspaceId: string, email: string, nonce: string, product: ProductChoice): Promise<boolean> {
  const pending = and(eq(changelogSubscriber.workspaceId, workspaceId), eq(changelogSubscriber.email, email), eq(changelogSubscriber.pendingNonce, nonce));
  // Clear a previous opt-out only if this exact request is still valid. D1
  // batches the two statements atomically with respect to unsubscribe.
  const [, claimed] = await db.batch([
    db.delete(emailOptout).where(and(optedOutAddress(workspaceId, email, "changelog"),
      exists(db.select({ email: changelogSubscriber.email }).from(changelogSubscriber).where(pending)))),
    db.update(changelogSubscriber).set({ confirmedAt: new Date(), product, pendingNonce: null })
      .where(pending).returning({ email: changelogSubscriber.email }),
  ]);
  return claimed.length === 1;
}

export async function workspaceName(db: Db, id: string) {
  const [row] = await db.select({ name: workspace.name }).from(workspace).where(eq(workspace.id, id));
  return row?.name ?? null;
}

// Also answers the inbox's one-click unsubscribe (routes/api/unsubscribe.ts).
// Only ever opts out: the link never expires, so it must not opt anyone back in.
export async function applyUnsubscribe(raw: string) {
  const t = await verifyEmailToken(raw, emailSecret());
  if (!t || t.k === "confirm") return null;
  const db = createDb();
  const name = await workspaceName(db, t.w);
  if (!name) return null;
  await optOut(db, t.w, t.e, t.k);
  return { kind: t.k, workspaceName: name };
}
