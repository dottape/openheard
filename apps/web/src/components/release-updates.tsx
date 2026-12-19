import { Button } from "@openheard/ui/components/button";
import { Input } from "@openheard/ui/components/input";
import { useEffect, useState } from "react";

import { getEmailPrefs, saveEmailPrefs, subscribeChangelog } from "@/functions/notifications";
import type { ProductChoice } from "@/lib/products";
import { ProductOptions } from "./product-choice";

type Prefs = Awaited<ReturnType<typeof getEmailPrefs>>;

export function ReleaseUpdates({ signedIn }: { signedIn: boolean }) {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [product, setProduct] = useState<ProductChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(signedIn);

  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    getEmailPrefs().then((data) => {
      if (!active) return;
      setPrefs(data);
      setProduct(data.product);
    }, () => {
      if (active) setError("Could not load your email preferences. Please reload this page.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [signedIn]);

  const enabled = !signedIn || prefs?.changelog;
  return (
    <section id="updates" aria-labelledby="updates-title" className="scroll-mt-20 rounded-xl border bg-card p-4 sm:p-5">
      <h2 id="updates-title" className="mb-3 text-base font-semibold">{signedIn ? "Email preferences" : "Get release notes by email"}</h2>
      {loading ? <p role="status" className="text-sm">Loading your preferences…</p> : null}
      {!signedIn || prefs ? (
        <form method="post" className="flex flex-col gap-3" onChange={() => { setMessage(""); setError(""); }}
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || (enabled && !product)) return;
            const form = event.currentTarget;
            setBusy(true);
            setMessage("");
            setError("");
            try {
              if (prefs) {
                const data = { followedPosts: prefs.followedPosts, changelog: prefs.changelog, product: prefs.changelog ? product ?? undefined : undefined };
                const result = await saveEmailPrefs({ data });
                const current = await getEmailPrefs();
                setPrefs(current);
                setProduct(current.product);
                setMessage(result.confirmSent ? "Check your inbox to confirm the change to your release emails." : "Your email preferences are saved.");
              } else if (product) {
                const email = String(new FormData(form).get("email")).trim();
                await subscribeChangelog({ data: { email, product } });
                form.reset();
                setProduct(null);
                setMessage("Check your inbox. Follow the link and confirm your choice to start or change your subscription.");
              }
            } catch {
              setError("We couldn’t save your request. Check your details and try again later.");
            } finally {
              setBusy(false);
            }
          }}>
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
            {prefs ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-foreground" checked={prefs.changelog} onChange={(e) => setPrefs({ ...prefs, changelog: e.target.checked })} />
                Send me release notes
              </label>
            ) : null}
            {enabled ? <ProductOptions value={product} onChange={setProduct} /> : null}
            {prefs ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-foreground" checked={prefs.followedPosts} onChange={(e) => setPrefs({ ...prefs, followedPosts: e.target.checked })} />
                <span>Send status changes for posts I wrote, voted on or commented on.
                  <span className="block text-xs text-muted-foreground">These emails are separate from release notes.</span>
                </span>
              </label>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              {!signedIn ? <label className="flex min-w-0 flex-1 flex-col gap-1 text-[13px] font-medium">
                Email address
                <Input type="email" name="email" autoComplete="email" maxLength={254} required placeholder="you@example.com" className="text-base sm:text-sm" />
              </label> : null}
              <Button className="brand-cta" type="submit" disabled={busy}>{busy ? "Saving…" : signedIn ? "Save preferences" : "Send confirmation link"}</Button>
            </div>
          </fieldset>
          {!signedIn ? <p className="text-xs leading-relaxed text-muted-foreground">Use the same address to change your choice. Confirm by email and unsubscribe at any time.</p> : null}
        </form>
      ) : null}
      {message ? <p role="status" className="mt-3 text-sm font-medium">{message}</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
