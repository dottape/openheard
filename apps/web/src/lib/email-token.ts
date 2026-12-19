// Signed tokens for links in emails: unsubscribe and the changelog double
// opt-in. The link itself is the proof, so none of them needs a sign-in.
// Plain Web Crypto, safe in the Worker, in node and in tests.

import type { ProductChoice } from "./products";

export type EmailTokenKind = "status" | "changelog" | "confirm";
export type EmailToken = { k: EmailTokenKind; w: string; e: string; x?: number; product?: ProductChoice; nonce?: string };

// Confirm links go stale; unsubscribe links work for as long as the email is
// in someone's inbox.
export const CONFIRM_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signEmailToken(token: EmailToken, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ ...token, e: token.e.toLowerCase() })));
  return `${body}.${b64url(await hmac(secret, body))}`;
}

// Null for anything forged, malformed or expired.
export async function verifyEmailToken(raw: string, secret: string, now = Date.now()): Promise<EmailToken | null> {
  const [body, sig, extra] = raw.split(".");
  if (!body || !sig || extra !== undefined) return null;
  try {
    if (!sameBytes(fromB64url(sig), await hmac(secret, body))) return null;
    const t = JSON.parse(new TextDecoder().decode(fromB64url(body))) as EmailToken;
    if (!["status", "changelog", "confirm"].includes(t.k) || typeof t.w !== "string" || typeof t.e !== "string") return null;
    if (t.k === "confirm" && t.x === undefined) return null;
    if (t.x !== undefined && (typeof t.x !== "number" || t.x < now)) return null;
    return t;
  } catch {
    return null;
  }
}

const UNSUB_LABEL: Record<Exclude<EmailTokenKind, "confirm">, string> = {
  status: "Stop emails about posts you follow",
  changelog: "Stop changelog emails",
};

export async function unsubLinks(origin: string, workspaceId: string, email: string, kinds: Exclude<EmailTokenKind, "confirm">[], key: string) {
  const unsubs: {label: string; url: string}[] = [];
  let header: Record<string, string> | undefined;
  for (const k of kinds) {
    const t = await signEmailToken({ k, w: workspaceId, e: email }, key);
    unsubs.push({ url: `${origin}/unsubscribe?t=${t}`, label: UNSUB_LABEL[k] });
    // The inbox's own unsubscribe button: one POST, no page, no sign-in.
    // The last kind wins, so a changelog email's button stops changelog mail.
    header = { "List-Unsubscribe": `<${origin}/api/unsubscribe?t=${t}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  }
  return { unsubs, headers: header };
}
