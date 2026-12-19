import { profile } from "@openheard/db/community";
// The emails that close the loop with voters: a post changed status, a
// changelog entry went out, and the changelog double opt-in. Pure string
// building; lib/notify.ts decides who gets them.
import { publications, productBrand, productLabel, subscriptionLabel, type ProductChoice } from "./products";
import { escapeHtml } from "./email";

// Match the Community palette without depending on web fonts or remote assets.
const TEXT = "font-family: 'Helvetica Neue', Arial, sans-serif;";
const MONO = "font-family: SFMono-Regular, Menlo, Consolas, monospace;";
const SMALL = TEXT + " font-size: 14px; color: #474a48; line-height: 1.55;";
const TITLE = TEXT + " font-size: 24px; font-weight: 700; line-height: 1.2; letter-spacing: -0.035em; margin: 0 0 16px;";
const BODY = TEXT + " font-size: 16px; line-height: 1.55; margin: 0; white-space: pre-wrap;";
const LINK = "color: #181a1b; text-decoration: underline;";

type Product = Exclude<ProductChoice, "both">;

function communityName(product: ProductChoice) {
  return productBrand(product).name + " Community";
}

function mark(product: Product) {
  const { logoWidth: width, logoHeight: height } = productBrand(product);
  return `<img src="cid:${product}-logo" alt="${escapeHtml(productLabel(product))}" width="${width}" height="${height}" style="width: ${width}px; height: auto; border: 0; vertical-align: middle; display: inline-block; margin: 0 12px 10px 0;">`;
}

function layout(product: ProductChoice, content: string, controls: string) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin: 0; padding: 0; background-color: #fbfbf8; color: #181a1b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout: fixed;">
    <tr><td style="padding: 24px 18px;">
      <div style="${TEXT} max-width: 520px; margin: 0 auto; overflow-wrap: anywhere; word-wrap: break-word;">
        <div style="border-bottom: 2px solid #181a1b; padding-bottom: 12px; margin-bottom: 24px;">
          ${product === "both" ? publications.map(({ id }) => mark(id)).join("") : mark(product)}
          <p style="${MONO} color: #474a48; font-size: 14px; margin: 0;">${escapeHtml(communityName(product))}</p>
        </div>
        ${content}
        ${controls ? `<div style="${SMALL} margin-top: 24px; padding-top: 16px; border-top: 1px solid #d5d7d2;">${controls}</div>` : ""}
      </div>
    </td></tr>
  </table>
</body></html>`;
}

function button(url: string, label: string, product: ProductChoice) {
  const { background, foreground } = productBrand(product);
  const colors = `background-color: ${background}; color: ${foreground};`;
  return `<p style="margin: 24px 0;"><a href="${escapeHtml(url)}" style="${MONO} display: inline-block; padding: 12px 16px; ${colors} font-size: 14px; line-height: 20px; text-decoration: none;">${escapeHtml(label)}</a></p>`;
}

export type Rendered = { subject: string; html: string; text: string };
export type Unsub = { url: string; label: string };

// Subject lines are single-line plain text; a title with a newline in it must
// not start a new header.
function oneLine(s: string, max = 120): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

function footer(unsubs: Unsub[], why: string) {
  const links = unsubs.map((u) => `<a href="${escapeHtml(u.url)}" style="${LINK} display: inline-block; padding: 10px 0;">${escapeHtml(u.label)}</a>`).join(" &middot; ");
  return `<p style="margin: 0;">${escapeHtml(why)}</p>${links}`;
}

function textFooter(unsubs: Unsub[]): string {
  return unsubs.map((u) => `${u.label}: ${u.url}`).join("\n");
}

function statusPill(label: string, color: string): string {
  const c = /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#999999";
  return `<span style="${TEXT} display: inline-block; padding: 2px 10px; border-radius: 999px; background: ${c}1a; color: #111; font-size: 13px; font-weight: 600;"><span style="display: inline-block; width: 7px; height: 7px; border-radius: 999px; background: ${c}; margin-right: 6px; vertical-align: 1px;"></span>${escapeHtml(label)}</span>`;
}

export type StatusLabel = { label: string; color: string };

export function statusChangeEmail(input: {
  workspaceName: string;
  product?: Product;
  postTitle: string;
  postUrl: string;
  from: StatusLabel;
  to: StatusLabel;
  note?: string | null;
  unsubs: Unsub[];
}): Rendered {
  const { workspaceName, postTitle, postUrl, from, to, note, unsubs, product = publications[0].id } = input;
  const brand = input.product ? productLabel(product) : workspaceName;
  const subject = `${oneLine(postTitle, 80)} is now ${oneLine(to.label, 30).toLowerCase()}`;
  const why = "You chose to receive status updates on posts you wrote, voted on or commented on.";
  const html = layout(
    product,
    `
      <p style="${SMALL} margin: 0 0 8px;">Post update &middot; ${escapeHtml(brand)}</p>
      <h1 style="${TITLE}">${escapeHtml(postTitle)}</h1>
      <p style="${TEXT} margin: 0;">${statusPill(from.label, from.color)} &rarr; ${statusPill(to.label, to.color)}</p>
      ${note ? `<p style="${BODY} border-left: 2px solid #747773; padding-left: 14px; margin-top: 20px;">${escapeHtml(note)}</p>` : ""}
      ${button(postUrl, "View the post", product)}
    `,
    footer(unsubs, why),
  );
  const text = [
    `${communityName(product)} · Post update · ${brand}`,
    "",
    postTitle,
    `${from.label} -> ${to.label}`,
    ...(note ? ["", `Note from the team: ${note}`] : []),
    "",
    `View the post: ${postUrl}`,
    "",
    why,
    textFooter(unsubs),
  ].join("\n");
  return { subject, html, text };
}

export function changelogEmail(input: {
  product: Product;
  title: string;
  version?: string | null;
  body: string;
  entryUrl: string;
  posts: { title: string; url: string }[];
  unsubs: Unsub[];
}): Rendered {
  const { product, title, version, body, entryUrl, posts, unsubs } = input;
  const workspaceName = productLabel(product);
  const subject = `${oneLine(workspaceName, 40)} · ${oneLine(title, 80)}`;
  const excerpt = body.length > 600 ? body.slice(0, 597).trimEnd() + "…" : body;
  const postsHtml = posts.length
    ? `<p style="${TEXT} font-size: 14px; color: #474a48; margin: 20px 0 6px;">Related posts</p>
       <ul style="${TEXT} margin: 0; padding: 0 0 0 18px; font-size: 14px; line-height: 1.7;">
         ${posts.map((p) => `<li><a href="${escapeHtml(p.url)}" style="${LINK}">${escapeHtml(p.title)}</a></li>`).join("")}
       </ul>`
    : "";
  const why = `You signed up for ${workspaceName} updates on ${profile.host}.`;
  const html = layout(
    product,
    `
      <p style="${SMALL} margin: 0 0 8px;">New in ${escapeHtml(workspaceName)}${version ? ` &middot; ${escapeHtml(version)}` : ""}</p>
      <h1 style="${TITLE}">${escapeHtml(title)}</h1>
      ${excerpt ? `<p style="${BODY}">${escapeHtml(excerpt)}</p>` : ""}
      ${postsHtml}
      ${button(entryUrl, "Read the changelog", product)}
      <p style="${SMALL}"><a href="${escapeHtml(entryUrl)}#updates" style="${LINK}">Change which updates you receive</a></p>
    `,
    footer(unsubs, why),
  );
  const text = [
    `${communityName(product)} · New in ${workspaceName}${version ? ` · ${version}` : ""}`,
    "",
    title,
    ...(excerpt ? ["", excerpt] : []),
    ...(posts.length ? ["", "Related posts", ...posts.map((p) => `- ${p.title}: ${p.url}`)] : []),
    "",
    `Read the changelog: ${entryUrl}`,
    `Change your updates: ${entryUrl}#updates`,
    "",
    why,
    textFooter(unsubs),
  ].join("\n");
  return { subject, html, text };
}

export function confirmSubscriptionEmail(input: { workspaceName: string; confirmUrl: string; product: ProductChoice }): Rendered {
  const { confirmUrl, product } = input;
  const selected = subscriptionLabel(product);
  const title = `Confirm updates for ${selected}`;
  const detail = "Open the link and confirm your choice to receive release notes. The link expires in 7 days.";
  const notice = "If you didn’t request this email, ignore it. Your preferences will stay the same.";
  const url = escapeHtml(confirmUrl);
  return {
    subject: title,
    html: layout(product, `
      <h1 style="${TITLE}">${escapeHtml(title)}</h1>
      <p style="${BODY}">${detail}</p>
      ${button(confirmUrl, "Review subscription", product)}
      <p style="${SMALL}">If the button doesn’t work, copy this link into your browser.<br>
        <a href="${url}" style="${LINK} word-break: break-all; overflow-wrap: anywhere;">${url}</a></p>
    `, notice),
    text: [communityName(product), title, "", detail, confirmUrl, "", notice].join("\n"),
  };
}
