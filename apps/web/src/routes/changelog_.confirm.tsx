import { Button } from "@openheard/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { subscriptionLabel } from "@/lib/products";
import { EmailLinkPage } from "@/components/email-link-page";
import { confirmChangelog } from "@/functions/notifications";

export const Route = createFileRoute("/changelog_/confirm")({
  validateSearch: (s: Record<string, unknown>) => ({ t: typeof s.t === "string" ? s.t : "" }),
  head: () => ({ meta: [{ title: "Confirm subscription" }, { name: "robots", content: "noindex" }] }),
  component: ConfirmPage,
});

type Result = Awaited<ReturnType<typeof confirmChangelog>>;

// Reading the link, even in a browser with JavaScript, must never opt someone in.
function ConfirmPage() {
  const { t } = Route.useSearch();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const preferences = <Link to="/changelog" hash="updates" className="text-sm text-link hover:underline">Choose release emails</Link>;

  if (!t || result?.ok === false) return <EmailLinkPage title="This link is no longer valid" body="Use the most recent email or request a new link.">{preferences}</EmailLinkPage>;
  if (result?.ok) {
    const product = subscriptionLabel(result.product);
    return <EmailLinkPage title="You’re subscribed" body={`You’ll get release notes for ${product}. Each email includes an unsubscribe link.`}>{preferences}</EmailLinkPage>;
  }
  return (
    <EmailLinkPage title="Confirm release emails" body="Confirm the product choice shown in your email. If you didn’t ask for this change, close this page.">
      <Button className="brand-cta" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          setResult(await confirmChangelog({ data: { t } }));
        } catch {
          setResult({ ok: false });
        } finally {
          setBusy(false);
        }
      }}>{busy ? "Confirming…" : "Confirm subscription"}</Button>
    </EmailLinkPage>
  );
}
