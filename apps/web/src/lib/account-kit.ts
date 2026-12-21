// SPDX-License-Identifier: Apache-2.0
export interface Client {
  issuer: string;
  clientId: string;
  redirectUri: string;
  scope: string;
}

export interface Pending {
  state: string;
  verifier: string;
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const nonce = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const validNonce = (value: string) => /^[A-Za-z0-9_-]{43}$/.test(value);

function validate(client: Client) {
  const issuer = new URL(client.issuer);
  const redirect = new URL(client.redirectUri);
  if (issuer.protocol !== "https:" || issuer.origin !== client.issuer ||
      redirect.protocol !== "https:" || redirect.username || redirect.password ||
      redirect.origin + redirect.pathname !== client.redirectUri ||
      !client.clientId || !client.scope.trim()) throw new TypeError("Invalid OAuth client");
}

/** Save pending in your session store and navigate to url in the browser. */
export async function begin(client: Client, signup = false) {
  validate(client);
  const state = nonce(), verifier = nonce();
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const url = new URL("/oauth/authorize", client.issuer);
  url.search = new URLSearchParams({
    response_type: "code", client_id: client.clientId, redirect_uri: client.redirectUri,
    scope: client.scope, code_challenge_method: "S256", code_challenge: encode(new Uint8Array(hash)), state,
  }).toString();
  if (signup) url.searchParams.set("screen_hint", "signup");
  return { url, pending: { state, verifier } };
}

/** Consume the saved pending value once. A declined request returns null. */
export function finish(client: Client, pending: Pending, callback: URL) {
  validate(client);
  const params = callback.searchParams;
  if (callback.href.split("?")[0] !== client.redirectUri || callback.href.includes("#") ||
      !validNonce(pending.state) || !validNonce(pending.verifier) || params.size !== 3 ||
      params.get("iss") !== client.issuer || params.get("state") !== pending.state)
    throw new TypeError("Invalid authorization response");
  if (params.get("error") === "access_denied") return null;
  const code = params.get("code");
  if (!code?.trim() || code.length > 1024) throw new TypeError("Invalid code");
  return { code, verifier: pending.verifier };
}

export function tokenBody(client: Client, grant: { code: string; verifier: string }, resource?: string) {
  validate(client);
  if (!validNonce(grant.verifier) || !grant.code?.trim()) throw new TypeError("Invalid grant");
  const fields = new URLSearchParams({
    grant_type: "authorization_code", client_id: client.clientId, redirect_uri: client.redirectUri,
    code: grant.code, code_verifier: grant.verifier,
  });
  if (resource) fields.set("resource", resource);
  return fields;
}
