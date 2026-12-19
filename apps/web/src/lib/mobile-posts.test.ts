import { createClient, type Client } from "@libsql/client";
import type { Db } from "@openheard/db";
import * as schema from "@openheard/db/schema/index";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@openheard/env/server", () => ({ env: {} }));
vi.mock("./integration-db", () => ({ notifyIntegrations: vi.fn() }));
vi.mock("./notify", () => ({ inBackground: vi.fn(), buildStatusEmails: vi.fn(), deliver: vi.fn() }));
vi.mock("./cache", () => ({ purgeWorkspaceCache: vi.fn() }));
vi.mock("./kv-cache", () => ({ invalidate: vi.fn() }));

import { notifyIntegrations } from "./integration-db";
import { mobilePosts } from "./mobile-posts";
import { seedStatuses } from "./status-db";

const root = new URL("../../../../packages/db/", import.meta.url).pathname;
const member = { id: "reader", name: "Reader" };
let client: Client;
let db: Db;

function call(path: string, value?: unknown, board = "music") {
  return mobilePosts(new Request("https://example.test/api/mobile/v1" + path, value === undefined ? {} : {
    method: "POST", body: JSON.stringify(value), headers: { "content-type": "application/json" },
  }), path, db, member, board);
}

beforeEach(async () => {
  vi.clearAllMocks();
  client = createClient({ url: ":memory:" });
  for (const file of readdirSync(root + "migrations").filter((f) => f.endsWith(".sql")).sort()) {
    await client.executeMultiple(readFileSync(root + "migrations/" + file, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  await client.executeMultiple(readFileSync(root + "mobile-feedback.sql", "utf8"));
  await client.execute("PRAGMA foreign_keys = ON");
  db = drizzle(client, { schema }) as unknown as Db;
  await db.insert(schema.workspace).values({ id: "space", name: "Space", requireApproval: true });
  await seedStatuses(db, "space");
  await db.insert(schema.user).values({ ...member, email: "reader@example.test", emailVerified: true });
  await db.insert(schema.board).values(["music", "other"].map((id) => ({ id, workspaceId: "space", name: id })));
  const base = { workspaceId: "space", boardId: "music", title: "Test" };
  await db.insert(schema.post).values([
    { ...base, id: 8 }, { ...base, id: 9, boardId: "other" },
    { ...base, id: 10, mergedIntoId: 8 }, { ...base, id: 11, status: schema.DEFAULT_STATUSES.find((s) => s.kind === "review")!.key },
  ]);
  await db.insert(schema.comment).values({ postId: 8, internal: true, body: "Secret note" });
});

afterEach(() => client.close());

describe("mobile community", () => {
  it("scopes the board, detail, comments and votes to public unmerged posts", async () => {
    expect(await (await call("/posts")).json()).toEqual({ posts: [{ id: 8, title: "Test", body: "", votes: 0, voted: false }] });
    for (const id of [9, 10, 11]) {
      expect((await call("/posts/" + id)).status).toBe(404);
      expect((await call("/posts/" + id + "/vote", { voted: true })).status).toBe(404);
      expect((await call("/posts/" + id + "/comments", { body: "hello" })).status).toBe(404);
    }
    expect((await call("/posts", undefined, "missing")).status).toBe(404);
    expect(await db.select().from(schema.vote)).toHaveLength(0);
    expect(await db.select().from(schema.comment)).toHaveLength(1);
    expect(notifyIntegrations).not.toHaveBeenCalled();
  });

  it("sets a vote idempotently and adds public comments without disclosing internal notes", async () => {
    for (const voted of [true, true, false, false, true]) {
      expect(await (await call("/posts/8/vote", { voted })).json()).toEqual({ voted, votes: Number(voted) });
    }
    expect((await call("/posts/8/comments", { body: " Hello " })).status).toBe(201);
    expect(await (await call("/posts/8")).json()).toEqual({
      post: { id: 8, title: "Test", body: "", votes: 1, voted: true },
      comments: [{ id: expect.any(Number), author: "Reader", body: "Hello" }],
    });
    expect((await db.select().from(schema.post).where(eq(schema.post.id, 8)))[0]?.commentCount).toBe(1);
  });

  it("stores private messages separately with no notification, then cascades deletion", async () => {
    const data = { visibility: "private", title: "Help", body: "Private request" };
    expect((await call("/feedback", data)).status).toBe(201);
    expect((await client.execute("SELECT title,body,board_id,author_id FROM mobile_private_feedback")).rows)
      .toEqual([{ title: data.title, body: data.body, board_id: "music", author_id: member.id }]);
    expect(await db.select().from(schema.post)).toHaveLength(4);
    expect(await db.select().from(schema.vote)).toHaveLength(0);
    expect(notifyIntegrations).not.toHaveBeenCalled();
    await db.delete(schema.user).where(eq(schema.user.id, member.id));
    expect((await client.execute("SELECT * FROM mobile_private_feedback")).rows).toHaveLength(0);
  });

  it("fails closed when the inbox is unavailable", async () => {
    await client.execute("DROP TABLE mobile_private_feedback");
    const result = await call("/feedback", { visibility: "private", title: "Help", body: "Confidential" });
    expect(result.status).toBe(503);
    expect(await result.text()).toBe("");
    expect(await db.select().from(schema.post)).toHaveLength(4);
    expect(notifyIntegrations).not.toHaveBeenCalled();
  });

  it("requires explicit visibility and enforces board and moderation policy on publication", async () => {
    const data = { title: "Public request", body: "Please add this" };
    expect((await call("/feedback", data)).status).toBe(400);
    expect((await call("/posts/8/comments", { body: "x", internal: true })).status).toBe(400);
    expect((await call("/posts/8/vote", { voted: true, userId: "other" })).status).toBe(400);
    await db.update(schema.workspace).set({ whoCanPost: "members" }).where(eq(schema.workspace.id, "space"));
    const send = () => call("/feedback", { ...data, visibility: "public" });
    expect((await send()).status).toBe(403);
    await db.insert(schema.membership).values({ userId: member.id, workspaceId: "space" });
    const pending = await (await send()).json() as { id: number; pending: boolean };
    expect(pending.pending).toBe(true);
    expect((await call("/posts/" + pending.id)).status).toBe(404);
    expect(notifyIntegrations).not.toHaveBeenCalled();
    await db.update(schema.workspace).set({ requireApproval: false }).where(eq(schema.workspace.id, "space"));
    const created = await (await send()).json() as { id: number; pending: boolean };
    expect(created.pending).toBe(false);
    expect(await (await call("/posts/" + created.id)).json()).toMatchObject({ post: { ...data, votes: 1, voted: true } });
    expect(notifyIntegrations).toHaveBeenCalledTimes(1);
  });
});
