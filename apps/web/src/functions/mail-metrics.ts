import type { Publication } from "@/lib/mail-brand";
import { createDb, membership, user } from "@openheard/db";
import { createServerFn } from "@tanstack/react-start";
import { and, eq, sql } from "drizzle-orm";

import { requireAdmin, sessionMiddleware } from "@/lib/session";

type MailCount = {
  product: Publication;
  kind: "accepted" | "delivered" | "deferred" | "bounced" | "complained" | "rejected" | "failed" | "error";
  total: number;
};

export const getMailMetrics = createServerFn({ method: "GET" })
  .middleware([sessionMiddleware])
  .handler(async ({ context }) => {
    const actor = requireAdmin(context.user);
    // This deployment's mail stream belongs only to the default workspace.
    if (context.workspace.id !== "default") return null;
    const db = createDb();
    const [admin] = await db.select({ id: user.id }).from(membership)
      .innerJoin(user, eq(membership.userId, user.id))
      .where(and(eq(membership.workspaceId, context.workspace.id), eq(membership.userId, actor.id),
        eq(membership.role, "admin")));
    if (!admin) return null;
    return db.all<MailCount>(sql`
      SELECT product, kind, count(*) AS total FROM mail_events
      WHERE kind <> 'reserved' AND received_at BETWEEN unixepoch('now', '-30 days') AND unixepoch('now')
      GROUP BY product, kind
    `);
  });
