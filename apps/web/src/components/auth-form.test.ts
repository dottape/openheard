import { profile } from "@openheard/db/community";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthForm, hostedLoginPath } from "./auth-form";

vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("@tanstack/react-router", () => ({ Link: ({children}: {children: ReactNode}) => children }));

const original = profile.authProviders;
const initialHost = profile.hostedLoginOrigin;
const initialMode = profile.oauthOnly;
beforeEach(() => { delete profile.oauthOnly; });
afterEach(() => {
  if (initialMode !== undefined) profile.oauthOnly = initialMode;
  else delete profile.oauthOnly;
});
beforeEach(() => { delete profile.hostedLoginOrigin; });
afterEach(() => { if (initialHost) profile.hostedLoginOrigin = initialHost; else delete profile.hostedLoginOrigin; });
afterEach(() => { Object.assign(profile, {authProviders: original}); });

it.each([
  { providers: ["community"], visible: ["Send code", "Administrator access"], hidden: ["Google", "Forgot password?", "Create account", "Use an email link"] },
  { providers: ["password"], visible: ["Forgot password?", "Create account"], hidden: ["Google", "Send code", "Use an email link"] },
  { providers: ["magic-link"], visible: ["Email me a sign-in link"], hidden: ["Google", "Send code", "Password", "Create account"] },
  { providers: ["google"], visible: ["Continue with Google"], hidden: ["Email", "Send code", "Password", "Create account"] },
  { providers: ["google","password","magic-link"], visible: ["Continue with Google","Forgot password?","Create account","Use an email link"], hidden: ["Send code", "Administrator access"] },
])("renders only the chosen methods for $providers", ({providers, visible, hidden}) => {
  Object.assign(profile, {authProviders: providers});
  const html = renderToStaticMarkup(createElement(AuthForm, {onSuccess() {}}));
  for (const label of visible) expect(html).toContain(label);
  for (const label of hidden) expect(html).not.toContain(label);
});

it("delegates the entire email flow to a configured hosted login", () => {
  Object.assign(profile, {authProviders: ["community"], hostedLoginOrigin: "https://login.example"});
  const html = renderToStaticMarkup(createElement(AuthForm, {onSuccess() {}}));
  expect(html).toContain("Sign in with");
  expect(html).not.toContain('type="email"');
  expect(html).not.toContain("Send code");
  expect(html).toContain("Administrator access");
});

it("offers only the hosted action in OAuth-only mode", () => {
  Object.assign(profile, {authProviders: ["community"], hostedLoginOrigin: "https://login.example", oauthOnly: true});
  const html = renderToStaticMarkup(createElement(AuthForm, {onSuccess() {}}));
  expect(html).toContain("Sign in with");
  expect(html).not.toMatch(/Administrator access|Create account|<form|<input/);
});

it("starts issuer-only sign-in at the board login preserving the return path", () => {
  const page = new URL("https://community.example/roadmap?board=reader#updates");
  profile.oauthOnly = true;
  expect(hostedLoginPath(page)).toBe("/login?redirect=%2Froadmap%3Fboard%3Dreader%23updates");
  expect(hostedLoginPath(new URL("/login?redirect=%2Fideas", page))).toBe("/login?redirect=%2Fideas");
  profile.oauthOnly = false;
  expect(hostedLoginPath(page)).toBe("/api/identity/start?redirect=%2Froadmap%3Fboard%3Dreader%23updates");
});
