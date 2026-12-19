import { profile } from "@openheard/db/community";
import { useState } from "react";
import { Button } from "@openheard/ui/components/button";

export function AuthForm({ onSuccess }: { onSuccess: () => void }) {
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

  const field = "mt-1 h-10 w-full rounded-lg border border-input bg-card px-3 text-foreground";
  return (
    <form className="flex w-full flex-col gap-4 text-sm" onSubmit={submit}>
      <h1 className="text-center text-[22px] font-semibold">Sign in with {profile.primary.name}</h1>
      <p className="text-center text-muted-foreground">
        {mode === "admin" ? "Administrator password access."
          : mode === "confirm" ? "Enter the six-digit code sent to your email. It expires in 10 minutes."
          : `Use your ${profile.primary.name} email. If you’re new, confirming the code creates your ${profile.primary.name} account.`}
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
