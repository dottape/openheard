import { senderFor } from "@openheard/db/community-mail";
import { profile } from "@openheard/db/community";
import { beforeEach, expect, it, vi } from "vitest";
import { sendUpdate } from "./email";
import { logos } from "../assets/mail/catalog";

const last = profile.products.at(-1)!;

const bindings = vi.hoisted(() => ({ UPDATES_EMAIL: { send: vi.fn() }, NEWS_EMAIL: { send: vi.fn() } }));
vi.mock("@openheard/env/server", () => ({ env: bindings }));
beforeEach(() => {
  for (const binding of Object.values(bindings)) binding.send.mockReset().mockResolvedValue({messageId: "test"});
});

it.each(profile.products)("sends $name releases and confirmations from separate domains with the official PNG", async (brand) => {
  const product = brand.id;
  const headers = { "List-Unsubscribe": `<https://${profile.host}/api/unsubscribe?t=example>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  const png = Buffer.from(logos[product]!.split(",")[1]!, "base64");
  expect(await sendUpdate("reader@example.org","News","<p>Hello</p>","Hello",{stream:"release",product,headers})).toEqual({ok:true});
  const news = bindings.NEWS_EMAIL.send.mock.calls[0][0];
  expect(news.from.email).toBe(senderFor(brand, "release"));
  expect(news.headers).toEqual(headers);
  expect(news.attachments).toHaveLength(1);
  expect(news.attachments[0].contentId).toBe(product+"-logo");
  expect(Buffer.from(news.attachments[0].content).equals(png)).toBe(true);
  await sendUpdate("reader@example.org","Confirm","<p>Hello</p>","Hello",{stream:"confirmation",product});
  expect(bindings.UPDATES_EMAIL.send.mock.calls[0][0].from.email).toBe(senderFor(brand, "confirmation"));
});

it("uses one Community confirmation with all brands", async () => {
  await sendUpdate("reader@example.org","Confirm","HTML","Text",{stream:"confirmation",product:"both"});
  const msg = bindings.UPDATES_EMAIL.send.mock.calls[0][0];
  expect(msg.from).toEqual({name:profile.products[0].senderName ?? profile.products[0].name + " Community",email:senderFor(profile.products[0], "confirmation")});
  expect(msg.attachments.map((file:{contentId:string})=>file.contentId)).toEqual(profile.products.map(({ id }) => id + "-logo"));
  expect(bindings.NEWS_EMAIL.send).not.toHaveBeenCalled();
});

it("does not claim success after a missing receipt or disclose provider details", async () => {
  bindings.UPDATES_EMAIL.send.mockResolvedValueOnce({}).mockRejectedValueOnce({code: "E_DAILY_LIMIT_EXCEEDED", message: "private"});
  const send = () => sendUpdate("reader@example.org","News","<p>Hello</p>","Hello",{stream:"status",product:last.id});
  expect(await send()).toEqual({ok: false});
  expect(await send()).toEqual({ok: false, code: "E_DAILY_LIMIT_EXCEEDED"});
});
