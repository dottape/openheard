import { board, comment, membership, post, user, vote, workspace, type Db } from "@openheard/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { notifyIntegrations } from "./integration-db";
import { OpError, refresh, type OpCtx } from "./ops/context";
import { setVote, visiblePost } from "./ops/posts";
import { statusOfKind } from "./status-db";

const body = z.string().trim().min(1).max(4000);
const feedback = z.object({
  visibility: z.enum(["public", "private"]),
  title: z.string().trim().min(3).max(120),
  body,
}).strict();
const message = z.object({ body }).strict();
const choice = z.object({ voted: z.boolean() }).strict();
const reject = (status: number) => new Response(null, { status });

async function submit(ctx: OpCtx, boardId: string, authorId: string, data: z.infer<typeof feedback>) {
  const { db, workspace: ws } = ctx;
  const { title, body } = data;
  if (data.visibility === "private") {
    // A missing private inbox must fail closed, never fall back to a public post.
    try {
      await db.run(sql`INSERT INTO mobile_private_feedback (board_id, author_id, title, body)
        VALUES (${boardId}, ${authorId}, ${title}, ${body})`);
    } catch {
      // A query error can contain the message text in its bound parameters.
      return reject(503);
    }
    return new Response(null, { status: 201 });
  }
  const initial = await statusOfKind(db, ws.id, ws.requireApproval ? "review" : "open");
  if (ws.requireApproval && !initial) return reject(503);
  // As in the web composer, D1 executes both statements atomically.
  const [[created]] = await db.batch([
    db.insert(post).values({
      workspaceId: ws.id, boardId, authorId, title, body, voteCount: 1, status: initial?.key ?? "open",
    }).returning({ id: post.id }),
    db.insert(vote).values({ postId: sql`(SELECT max(${post.id}) FROM ${post} WHERE ${post.authorId} = ${authorId})`, userId: authorId }),
  ]);
  refresh(ctx);
  if (!ws.requireApproval) notifyIntegrations(db, ws.id, { type: "post.created", postId: created!.id }, ctx.origin);
  return Response.json({ id: created!.id, pending: ws.requireApproval }, { status: 201 });
}

// The caller authenticates the bearer and supplies its bound board. Never accept
// a board, author, role or internal note flag from the client.
export async function mobilePosts(request: Request, path: string, db: Db, actor: { id: string; name: string }, boardId: string): Promise<Response> {
  const match = /^\/posts\/([1-9]\d{0,14})(?:\/(vote|comments))?$/.exec(path);
  if (!match && path !== "/posts" && path !== "/feedback") return reject(404);
  const postId = match ? Number(match[1]) : undefined;
  const action = match?.[2];
  const write = path === "/feedback" || !!action;
  if (request.method !== (write ? "POST" : "GET")) return reject(405);

  const [scope] = await db.select({ ws: workspace, role: membership.role }).from(board)
    .innerJoin(workspace, eq(board.workspaceId, workspace.id))
    .leftJoin(membership, and(eq(membership.workspaceId, workspace.id), eq(membership.userId, actor.id)))
    .where(eq(board.id, boardId));
  if (!scope) return reject(404);
  const ctx: OpCtx = { db, workspace: scope.ws, actor: { ...actor, email: "" }, origin: new URL(request.url).origin };
  const visible = visiblePost(ctx, postId, boardId);

  if (write) {
    const input: unknown = await request.json().catch(() => null);
    if (path === "/feedback") {
      if (scope.ws.whoCanPost === "members" && !scope.role) return reject(403);
      const parsed = feedback.safeParse(input);
      return parsed.success ? submit(ctx, boardId, actor.id, parsed.data) : reject(400);
    }
    if (!postId) return reject(404);
    if (action === "vote") {
      const parsed = choice.safeParse(input);
      if (!parsed.success) return reject(400);
      try {
        const state = await setVote(ctx, postId, actor.id, parsed.data.voted, "up", boardId);
        return Response.json({ voted: state.voted, votes: state.voteCount });
      } catch (error) {
        if (error instanceof OpError) return reject(error.status);
        throw error;
      }
    }
    const parsed = message.safeParse(input);
    if (!parsed.success) return reject(400);
    // Recheck visibility inside the batch in case moderation moved the post.
    const [[created]] = await db.batch([
      db.insert(comment).select(db.select({
        id: sql`null`.as("id"), postId: post.id, authorId: sql`${actor.id}`.as("author_id"), body: sql`${parsed.data.body}`.as("body"),
        internal: sql`0`.as("internal"), createdAt: sql`${Date.now()}`.as("created_at"),
      }).from(post).where(visible)).returning({ id: comment.id }),
      db.update(post).set({ commentCount: sql`${post.commentCount} + 1` }).where(visible),
    ]);
    if (!created) return reject(404);
    refresh(ctx, [postId]);
    notifyIntegrations(db, scope.ws.id, { type: "comment.created", commentId: created.id }, ctx.origin);
    return Response.json({ id: created.id }, { status: 201 });
  }

  const posts = await db.select({
    id: post.id, title: post.title, body: post.body, votes: post.voteCount,
    voted: sql`EXISTS(SELECT 1 FROM vote v WHERE v.post_id = ${post.id} AND v.user_id = ${actor.id})`.mapWith(Boolean),
  }).from(post).where(visible).orderBy(desc(post.pinned), desc(post.createdAt), desc(post.id)).limit(50);
  if (!postId) return Response.json({ posts });
  if (!posts[0]) return reject(404);
  const comments = await db.select({
    id: comment.id, author: sql<string>`coalesce(${user.name}, '')`, body: comment.body,
  }).from(comment).innerJoin(post, eq(comment.postId, post.id)).leftJoin(user, eq(user.id, comment.authorId))
    .where(and(visible, eq(comment.internal, false))).orderBy(desc(comment.id)).limit(100);
  return Response.json({ post: posts[0], comments });
}
