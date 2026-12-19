import { profile } from "@openheard/db/community";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { isRfcThread, RfcBody } from "./rfc-body";

test("the public thread explains the proposal before asking for feedback and linking to the localised RFC", () => {
  const post = { id: 8, boardId: "rfc", body: "A frame <too many>.\n\nWhat should happen?" };
  expect(isRfcThread(post)).toBe(true);
  expect(isRfcThread({ ...post, boardId: profile.secondary.board })).toBe(false);
  expect(isRfcThread({ ...post, id: profile.rfcCount + 1 })).toBe(false);
  for (const lang of ["en", "it", "fr", "es"] as const) {
    const html = renderToStaticMarkup(createElement(RfcBody, { post, lang, embedded: true }));
    expect(html).toContain(`href="${profile.identityOrigin}${lang === "en" ? "" : "/" + lang}/rfc/0008/"`);
    expect(html).toMatch(/A frame &lt;too many&gt;.*What should happen\?.*href=/);
    expect(html).toContain('target="_blank"');
  }
});
