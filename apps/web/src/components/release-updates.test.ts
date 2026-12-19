import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { ReleaseUpdates } from "./release-updates";

vi.mock("@/functions/notifications", () => ({
  getEmailPrefs: vi.fn(),
  saveEmailPrefs: vi.fn(),
  subscribeChangelog: vi.fn(),
}));

test("the public changelog offers an email confirmation without a default subscription", () => {
  const html = renderToStaticMarkup(createElement(ReleaseUpdates, { signedIn: false }));
  expect(html).toContain('id="updates"');
  expect(html).toContain('type="email"');
  expect(html).toContain('method="post"');
  expect(html).toContain("Send confirmation link");
  expect(html).toContain("unsubscribe");
  expect(html).not.toContain('checked=""');
});

test("members wait for their own preferences instead of seeing a guest signup", () => {
  const html = renderToStaticMarkup(createElement(ReleaseUpdates, { signedIn: true }));
  expect(html).toContain("Loading your preferences");
  expect(html).not.toContain("<form");
});
