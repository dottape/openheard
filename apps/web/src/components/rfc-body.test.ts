import { profile } from "@openheard/db/community";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { categoryBoard, communityCategory } from "@/lib/community-category";
import { isRfcThread, RfcBody } from "./rfc-body";

vi.mock("@openheard/db/community", () => ({
  profile: {
    rfcCount: 12,
    products: [{ id: "docs", name: "Library", domain: "library.example" }],
    categories: [
      { id: "specs", name: "Proposals", kind: "rfc", product: "docs", link: "https://specs.example/" },
      { id: "rfc", name: "Other requests" },
    ],
  },
}));

test("profile categories overlay default workspace labels without changing board data", () => {
  const board = { id: "specs", name: "Original", count: 10 };
  expect(categoryBoard("default", board)).toEqual({ ...board, name: "Proposals" });
  expect(communityCategory("default", "specs")?.link).toBe("https://specs.example/");
  expect(categoryBoard("guest", board)).toBe(board);
  expect(communityCategory("guest", "specs")).toBeUndefined();
  expect(communityCategory("default", "unlisted")).toBeUndefined();
  expect(board.name).toBe("Original");
});

test("only a configured RFC category links to the localised proposal", () => {
  const post = { id: 8, workspaceId: "default", boardId: "specs", body: "A frame <too many>.\n\nWhat should happen?" };
  expect(isRfcThread(post)).toBe(true);
  expect(isRfcThread({ ...post, workspaceId: "another" })).toBe(false);
  expect(isRfcThread({ ...post, boardId: "rfc" })).toBe(false);
  expect(isRfcThread({ ...post, id: profile.rfcCount + 1 })).toBe(false);
  for (const lang of ["en", "it", "fr", "es"] as const) {
    const html = renderToStaticMarkup(createElement(RfcBody, { post, lang, embedded: true }));
    expect(html).toContain(`href="https://specs.example${lang === "en" ? "" : "/" + lang}/rfc/0008/"`);
    expect(html).toContain("Library");
    expect(html).toMatch(/A frame &lt;too many&gt;.*What should happen\?.*href=/);
    expect(html).toContain('target="_blank"');
  }
});
