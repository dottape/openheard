import { createFileRoute, redirect } from "@tanstack/react-router";

import { AuthForm } from "@/components/auth-form";
import { WorkspaceLogo } from "@/components/logo";
import { myWorkspaces } from "@/functions/admin";
import { getUser } from "@/functions/get-user";
import { getWorkspace } from "@/functions/workspace";
import { workspaceUrl } from "@/lib/workspace-url";

type Search = { redirect?: string };

export const Route = createFileRoute("/login")({
  // Same-site paths only, query string included (the widget's sign-in popup
  // carries its nonce through here), so it goes by href rather than route.
  validateSearch: (s: Record<string, unknown>): Search => ({
    redirect: typeof s.redirect === "string" && /^\/(?![/\\])/.test(s.redirect) ? s.redirect : undefined,
  }),
  beforeLoad: async ({ search }) => {
    const [user, root] = await Promise.all([getUser(), getWorkspace()]);
    if (!user) return;
    if ((search as Search).redirect) throw redirect({ href: (search as Search).redirect! });
    if (!root.marketing) throw redirect({ to: "/" });
    const own = (await myWorkspaces()).filter((w) => w.id !== "default");
    if (own.length > 0) throw redirect({ href: workspaceUrl(own[own.length - 1]!.id, root.rootDomain, "/dashboard") });
    throw redirect({ to: "/new" });
  },
  head: () => ({ meta: [{ title: "Sign in · feedback" }] }),
  component: LoginPage,
});

function LoginPage() {
  const search = Route.useSearch();

  function afterAuth() {
    // A fresh document reads the new host-only session without replaying the
    // login route's beforeLoad redirect and a second navigation concurrently.
    window.location.replace(search.redirect ?? "/");
  }

  return (
    <main className="flex flex-1 items-center justify-center px-5 py-16">
      <div className="flex w-full max-w-[380px] flex-col items-center gap-6">
        <WorkspaceLogo size={32} />
        <AuthForm onSuccess={afterAuth} />
      </div>
    </main>
  );
}
