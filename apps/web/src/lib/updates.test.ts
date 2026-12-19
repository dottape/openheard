import { profile } from "@openheard/db/community";
import { beforeEach, expect, it, vi } from "vitest";
import { sendUpdate } from "./email";
import { readFileSync } from "node:fs";

const bindings = vi.hoisted(() => ({ UPDATES_EMAIL: { send: vi.fn() }, NEWS_EMAIL: { send: vi.fn() } }));
vi.mock("@openheard/env/server", () => ({ env: bindings }));
beforeEach(() => {
  for (const binding of Object.values(bindings)) binding.send.mockReset().mockResolvedValue({messageId: "test"});
});

it.each([profile.primary.id,profile.secondary.id] as const)("sends %s releases and confirmations from separate domains with the official PNG", async (product) => {
  const headers = { "List-Unsubscribe": `<https://${profile.host}/api/unsubscribe?t=example>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  const domain = product === profile.secondary.id ? profile.secondary.domain : profile.primary.domain;
  const png = readFileSync(new URL("../assets/mail/"+(product === profile.primary.id ? "primary" : "secondary")+".png", import.meta.url));
  expect(await sendUpdate("reader@example.org","News","<p>Hello</p>","Hello",{stream:"release",product,headers})).toEqual({ok:true});
  const news = bindings.NEWS_EMAIL.send.mock.calls[0][0];
  expect(news.from.email).toBe("updates@news."+domain);
  expect(news.headers).toEqual(headers);
  expect(news.attachments).toHaveLength(1);
  expect(news.attachments[0].contentId).toBe(product+"-logo");
  expect(Buffer.from(news.attachments[0].content).equals(png)).toBe(true);
  await sendUpdate("reader@example.org","Confirm","<p>Hello</p>","Hello",{stream:"confirmation",product});
  expect(bindings.UPDATES_EMAIL.send.mock.calls[0][0].from.email).toBe("updates@"+domain);
});

it("uses one Community confirmation with both brands", async () => {
  await sendUpdate("reader@example.org","Confirm","HTML","Text",{stream:"confirmation",product:"both"});
  const msg = bindings.UPDATES_EMAIL.send.mock.calls[0][0];
  expect(msg.from).toEqual({name:profile.primary.name + " Community",email:"updates@" + profile.primary.domain});
  expect(msg.attachments.map((file:{contentId:string})=>file.contentId)).toEqual([`${profile.primary.id}-logo`,`${profile.secondary.id}-logo`]);
  expect(bindings.NEWS_EMAIL.send).not.toHaveBeenCalled();
});

it("does not claim success after a missing receipt or disclose provider details", async () => {
  bindings.UPDATES_EMAIL.send.mockResolvedValueOnce({}).mockRejectedValueOnce({code: "E_DAILY_LIMIT_EXCEEDED", message: "private"});
  const send = () => sendUpdate("reader@example.org","News","<p>Hello</p>","Hello",{stream:"status",product:profile.secondary.id});
  expect(await send()).toEqual({ok: false});
  expect(await send()).toEqual({ok: false, code: "E_DAILY_LIMIT_EXCEEDED"});
});
