import { profile } from "@openheard/db/community";
import { Link } from "@tanstack/react-router";
import { authClient } from "@/lib/auth-client";
import { useState } from "react";
import { Button } from "@openheard/ui/components/button";

type Props = { onSuccess: () => void };

export function AuthForm(props: Props) {
  return profile.authProviders.includes("community") ? <CommunityForm {...props} /> : <ProviderForm {...props} />;
}

const field = "mt-1 h-10 w-full rounded-lg border border-input bg-card px-3 text-foreground";

export function hostedLoginPath(current: URL) {
  const next = current.pathname === "/login" ? current.searchParams.get("redirect") || "/"
    : current.pathname + current.search + current.hash;
  const entry = profile.oauthOnly ? "/login" : "/api/identity/start";
  return entry + "?redirect=" + encodeURIComponent(next);
}

function CommunityForm({ onSuccess }: Props) {
  const [mode, setMode] = useState<"email" | "confirm" | "admin">("email");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      const body = mode === "admin" ? { email, password: fields.get("password") }
        : mode === "confirm" ? { email, code: fields.get("code"), alias: fields.get("alias") }
        : { email };
      const response = await fetch(mode === "admin" ? "/api/auth/sign-in/email" : "/api/auth" + profile.signInPath, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError(response.status === 429 ? "Too many attempts. Please wait before trying again."
          : response.status >= 500 ? "Sign-in is unavailable. Please try again later."
          : mode === "confirm" ? "Check your code and public name, or request a new code."
          : "Sign-in failed. Check your details.");
      } else if (mode === "email") {
        setMode("confirm");
      } else {
        await onSuccess();
      }
    } catch {
      setError("Connection failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (profile.hostedLoginOrigin && (profile.oauthOnly || mode !== "admin")) {
    const launch = () => window.location.assign(hostedLoginPath(new URL(window.location.href)));
    return <div className="flex flex-col gap-4 text-sm">
      <Button full size="lg" type="button" onClick={launch}>Sign in with {profile.products[0].name}</Button>
      {!profile.oauthOnly && <button type="button" className="text-xs text-muted-foreground hover:underline"
        onClick={() => setMode("admin")}>Administrator access</button>}
    </div>;
  }
  return (
    <form className="flex w-full flex-col gap-4 text-sm" onSubmit={submit}>
      <h1 className="text-center text-[22px] font-semibold">Sign in with {profile.products[0].name}</h1>
      <p className="text-center text-muted-foreground">
        {mode === "admin" ? "Administrator password access."
          : mode === "confirm" ? "Enter the six-digit code sent to your email. It expires in 10 minutes."
          : `Use your ${profile.products[0].name} email. If you’re new, confirming the code creates your ${profile.products[0].name} account.`}
      </p>
      <label>Email
        <input className={field} type="email" autoComplete="email" value={email} required maxLength={254}
          readOnly={mode === "confirm"} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {mode === "confirm" && <>
        <label>Public name for new accounts
          <input className={field} name="alias" required minLength={2} maxLength={32} autoComplete="nickname" aria-describedby="name-hint" />
          <span id="name-hint" className="text-xs text-muted-foreground">Use 2–32 letters, numbers, spaces, dots, underscores or hyphens. Existing accounts keep their name.</span>
        </label>
        <label>Email code
          <input className={field} name="code" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" />
        </label>
      </>}
      {mode === "admin" && <label>Password
        <input className={field} name="password" type="password" required autoComplete="current-password" />
      </label>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button full size="lg" type="submit" disabled={busy}>{busy ? "Please wait…" : mode === "email" ? "Send code" : "Sign in"}</Button>
      <button type="button" className="text-xs text-muted-foreground hover:underline" disabled={busy}
        onClick={() => { setError(""); setMode(mode === "email" ? "admin" : "email"); }}>
        {mode === "email" ? "Administrator access" : "Back to email sign-in"}
      </button>
    </form>
  );
}

function ProviderForm({ onSuccess }: Props) {
  const passwordEnabled = profile.authProviders.includes("password");
  const magicEnabled = profile.authProviders.includes("magic-link");
  const [mode, setMode] = useState<"in" | "up" | "magic">(passwordEnabled ? "in" : "magic");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  function change(next: typeof mode) {
    setMode(next);
    setError("");
    setSent(false);
  }

  async function submit(method: typeof mode | "google", data?: FormData) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      // Re-enter the login loader to preserve the widget's validated redirect.
      const callbackURL = window.location.origin + window.location.pathname + window.location.search;
      const password = String(data?.get("password") ?? "");
      const result = method === "google" ? await authClient.signIn.social({ provider: "google", callbackURL })
        : method === "magic" ? await authClient.signIn.magicLink({ email, callbackURL })
        : method === "up" ? await authClient.signUp.email({ email, name: String(data?.get("name") ?? ""), password, callbackURL })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        setError(result.error.status === 429 ? "Please wait before trying again." : "Sign-in failed. Check your details or try again later.");
      } else if (method === "magic" || method === "up") {
        setSent(true);
      } else if (method === "in") {
        onSuccess();
      }
    } catch {
      setError("Connection failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex w-full flex-col gap-4 text-sm">
      <h1 className="text-center text-[22px] font-semibold">{mode === "up" ? "Create an account" : "Sign in"}</h1>
      {profile.authProviders.includes("google") &&
        <Button type="button" variant="secondary" full disabled={busy} onClick={() => submit("google")}>Continue with Google</Button>}
      {(passwordEnabled || magicEnabled) && (sent ? (
        <div role="status">
          <p>Check your inbox for a {mode === "up" ? "verification" : "sign-in"} link.</p>
          <button type="button" className="mt-2 underline" onClick={() => change(passwordEnabled ? "in" : "magic")}>Back to sign-in</button>
        </div>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(event) => {
          event.preventDefault();
          void submit(mode, new FormData(event.currentTarget));
        }}>
          {mode === "up" && <label>Public name<input className={field} name="name" required maxLength={128} autoComplete="nickname" /></label>}
          <label>Email<input className={field} type="email" autoComplete="email" value={email} required maxLength={254} onChange={(e) => setEmail(e.target.value)} /></label>
          {mode !== "magic" && <label>Password<input className={field} name="password" type="password" minLength={8} required autoComplete={mode === "up" ? "new-password" : "current-password"} /></label>}
          <Button type="submit" full disabled={busy}>{mode === "magic" ? "Email me a sign-in link" : mode === "up" ? "Create account" : "Sign in"}</Button>
          {mode === "in" && <Link to="/reset-password" className="text-center underline">Forgot password?</Link>}
          {passwordEnabled && <button type="button" disabled={busy} onClick={() => change(mode === "in" ? "up" : "in")}>
            {mode === "in" ? "Create account" : "Sign in with a password"}
          </button>}
          {magicEnabled && mode !== "magic" && <button type="button" disabled={busy} onClick={() => change("magic")}>Use an email link</button>}
        </form>
      ))}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
