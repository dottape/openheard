import { profile } from "@openheard/db/community";
import { LoadingButton } from "@openheard/ui/components/interior/loading-button";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { Row, SectionHead, Toggle } from "@/components/admin/panel";
import { ProductOptions } from "@/components/product-choice";
import { getMailMetrics } from "@/functions/mail-metrics";
import { getEmailPrefs, saveEmailPrefs } from "@/functions/notifications";
import { getNotificationPrefs, saveNotificationPrefs } from "@/functions/settings";
import { PageHead } from "@/routes/dashboard/settings";

export const Route = createFileRoute("/dashboard/settings/notifications")({
  loader: async () => {
    const [team, email] = await Promise.all([getNotificationPrefs(), getEmailPrefs()]);
    const metrics = email.workspaceStatusEmails === undefined ? null : await getMailMetrics().catch(() => "unavailable" as const);
    return { team, email, metrics };
  },
  head: () => ({ meta: [{ title: "Notifications · settings" }] }),
  component: Notifications,
});

function Notifications() {
  const saved = Route.useLoaderData();
  const router = useRouter();
  const [form, setForm] = useState(saved.team);
  const [email, setEmail] = useState(saved.email);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved.team) || JSON.stringify(email) !== JSON.stringify(saved.email);

  async function save() {
    const [, res] = await Promise.all([saveNotificationPrefs({ data: form }), saveEmailPrefs({ data: { ...email, product: email.changelog ? email.product ?? undefined : undefined } })]);
    if (res.confirmSent) {
      toast.success("Check your inbox to confirm changelog emails");
    }
    setEmail(await getEmailPrefs());
    await router.invalidate();
  }

  return (
    <>
      <PageHead title="Notifications" sub="Choose which messages you want to receive. You can also follow the changelog via RSS." />
      <SectionHead title="Email me when" />
      <Row label="Someone posts" help="A new post lands in Pending.">
        <Toggle on={form.notifyNewPost} onChange={(v) => setForm({ ...form, notifyNewPost: v })} label="New post" />
      </Row>
      <Row label="Someone comments" help="A public comment on any post.">
        <Toggle on={form.notifyComment} onChange={(v) => setForm({ ...form, notifyComment: v })} label="New comment" />
      </Row>
      <Row label="A status changes" help="Another admin moves a post.">
        <Toggle on={form.notifyStatus} onChange={(v) => setForm({ ...form, notifyStatus: v })} label="Status change" />
      </Row>
      <Row label="A post I follow moves" help="Posts you voted on, commented on or wrote change status.">
        <Toggle on={email.followedPosts} onChange={(v) => setEmail({ ...email, followedPosts: v })} label="Posts I follow" />
      </Row>
      <Row label="Release notes" help="Choose the products you want to follow. This is separate from post status emails.">
        <Toggle on={email.changelog} onChange={(v) => setEmail({ ...email, changelog: v })} label="Changelog" />
      </Row>
      {email.changelog ? <ProductOptions value={email.product} onChange={(product) => setEmail({ ...email, product })} /> : null}
      {email.workspaceStatusEmails !== undefined && (
        <>
          <div className="pt-6">
            <SectionHead title="Emails to your users" />
          </div>
          <Row label="Status updates" help="People who opted in hear when a post they wrote, voted on or commented on changes status.">
            <Toggle on={email.workspaceStatusEmails} onChange={(v) => setEmail({ ...email, workspaceStatusEmails: v })} label="Status emails to users" />
          </Row>
        </>
      )}
      <div className="flex items-center justify-end gap-3 border-t pt-4">
        <span className="text-xs text-faint">{dirty ? "Unsaved changes" : "Saved"}</span>
        <LoadingButton onAction={save} disabled={!dirty || (email.changelog && !email.product)} successLabel="Saved" onError={(err) => toast.error(err instanceof Error ? err.message : "Could not save")}>
          Save
        </LoadingButton>
      </div>
      {saved.metrics !== null && (
        <section className="mt-8 border-t pt-6">
          <SectionHead title="Newsletter delivery · last 30 days" />
          {saved.metrics === "unavailable" ? (
            <p className="text-sm text-muted-foreground">Delivery metrics are temporarily unavailable.</p>
          ) : saved.metrics.length === 0 ? (
            <p className="text-sm text-muted-foreground">No email events recorded in the last 30 days.</p>
          ) : (
            <DeliveryCounts rows={saved.metrics} />
          )}
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Counts depend on the events Cloudflare reports. Delivered means the recipient’s mail server accepted the message.
            It may still land in spam. One message can generate several events.
          </p>
        </section>
      )}
    </>
  );
}

type Counts = NonNullable<Awaited<ReturnType<typeof getMailMetrics>>>;
const events = [
  ["accepted", "Accepted by Cloudflare"], ["delivered", "Delivered"], ["deferred", "Deferred"],
  ["bounced", "Bounced"], ["complained", "Spam complaints"], ["rejected", "Rejected"],
  ["failed", "Delivery failures"], ["error", "Sending errors"],
] as const;

function DeliveryCounts({ rows }: { rows: Counts }) {
  const count = (product: Counts[number]["product"], kind: Counts[number]["kind"]) =>
    rows.find((row) => row.product === product && row.kind === kind)?.total ?? 0;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <caption className="sr-only">Email events by product in the last 30 days</caption>
        <thead>
          <tr>
            <th scope="col" className="py-2 text-left">Event</th>
            {profile.products.map(({ id, name }) => (
              <th key={id} scope="col" className="px-2">{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {events.map(([kind, label]) => (
            <tr key={kind} className="border-t">
              <th scope="row" className="py-2 text-left font-normal">{label}</th>
              {profile.products.map(({ id }) => (
                <td key={id} className="px-2">{count(id, kind)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
