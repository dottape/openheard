import { profile } from "@openheard/db/community";
import { describe, expect, it } from "vitest";
import { changelogEmail, confirmSubscriptionEmail, statusChangeEmail } from "./notify-email";

const origin = "https://" + profile.host;
const confirmUrl = origin + "/changelog/confirm?t=" + "a".repeat(265) + "&v=1";
const unsubs = [{ url: origin + "/unsubscribe?t=sample", label: "Unsubscribe" }];
const confirmation = confirmSubscriptionEmail({ workspaceName: profile.primary.name, product: "both", confirmUrl });
const release = changelogEmail({
  product: profile.secondary.id, title: "Read a <booklet>", body: "Try it on your phone.",
  entryUrl: origin + "/changelog", posts: [{ title: "Booklet", url: origin + "/p/1" }], unsubs,
});
const update = statusChangeEmail({
  workspaceName: profile.primary.name, postTitle: "Cover art", postUrl: origin + "/p/2",
  from: { label: "Planned", color: "#abc123" }, to: { label: "Shipped", color: "#abcdef" },
  note: "A & B", unsubs,
});

describe("Community email design", () => {
  it.each([confirmation, release, update])("renders a readable, self-contained $subject", ({ html, text }) => {
    const brand = html.includes(`cid:${profile.primary.id}-logo`) ? profile.primary.name + " Community" : profile.secondary.name + " Community";
    expect(html).toContain(brand);
    expect(text).toContain(brand);
    expect(html).toContain('lang="en"');
    expect(html).toContain("width=device-width");
    expect(html).not.toMatch(/<(link|script|iframe)\b|url\(|src="(?!cid:)/i);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
  });

  it("includes only the relevant embedded product marks and an accessible name", () => {
    const primaryMark = `src="cid:${profile.primary.id}-logo" alt="${profile.primary.name}" width="${profile.primary.logoWidth}" height="${profile.primary.logoHeight}"`;
    const secondaryMark = `src="cid:${profile.secondary.id}-logo" alt="${profile.secondary.name}" width="${profile.secondary.logoWidth}" height="${profile.secondary.logoHeight}"`;
    expect(confirmation.html).toContain(primaryMark);
    expect(confirmation.html).toContain(secondaryMark);
    expect(release.html).toContain(secondaryMark);
    expect(release.html).not.toContain(`cid:${profile.primary.id}-logo`);
    expect(release.html).toContain(profile.secondary.background);
    expect(update.html).toContain(primaryMark);
    expect(update.html).not.toContain(`cid:${profile.secondary.id}-logo`);
    const playerUpdate = statusChangeEmail({
      product: profile.secondary.id, workspaceName: profile.primary.name, postTitle: "Open a file", postUrl: origin + "/p/5",
      from: { label: "Open", color: "#abc123" }, to: { label: "Done", color: "#abc123" }, unsubs,
    });
    expect(playerUpdate.html).toContain(secondaryMark);
    expect(playerUpdate.html).not.toContain(`cid:${profile.primary.id}-logo`);
    expect(playerUpdate.text).toContain(profile.secondary.name);
  });

  it("provides an escaped, wrappable link for people who cannot use the button", () => {
    const safe = confirmUrl.replace("&", "&amp;");
    expect(confirmation.html).toContain(`href="${safe}"`);
    expect(confirmation.html).toContain(`>${safe}</a>`);
    expect(confirmation.html).toContain("word-break: break-all");
    expect(confirmation.text).toContain(confirmUrl);
    expect(confirmation.text).toContain("7 days");
  });

  it("keeps product preferences, status labels and independent opt-outs in both formats", () => {
    for (const mail of [release, update]) {
      expect(mail.text).toContain(unsubs[0].url);
      expect(mail.html).toContain(unsubs[0].url);
    }
    for (const body of [release.html, release.text]) {
      expect(body).toContain(profile.secondary.name);
      expect(body).toContain(origin + "/changelog#updates");
      expect(body).toContain(origin + "/p/1");
    }
    expect(release.html).toContain("&lt;booklet&gt;");
    expect(update.html).toContain("A &amp; B");
    expect(update.text).toContain("Planned -> Shipped");
  });
});
