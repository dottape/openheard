import { createFileRoute, redirect } from "@tanstack/react-router";

// Federated accounts sign in with a code. Do not collect reset tokens here.
export const Route = createFileRoute("/reset-password")({
  beforeLoad: () => { throw redirect({ to: "/login" }); },
});
