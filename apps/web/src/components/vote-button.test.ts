// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VoteButton } from "./vote-button";

const mocks = vi.hoisted(() => ({ vote: vi.fn(), anon: vi.fn(), login: vi.fn(), invalidate: vi.fn(), error: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: mocks.invalidate }) }));
vi.mock("@/lib/pending-action", () => ({ openSignIn: mocks.login }));
vi.mock("@/functions/posts", () => ({ toggleVote: mocks.vote, toggleAnonVote: mocks.anon }));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

const base = { postId: 6, count: 4, voted: true, downvoteCount: 1, downvoted: false, signedIn: true };
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("switches directions and retracts the vote using returned widget totals", async () => {
  const headers = { "x-widget": "test-token" };
  render(createElement(VoteButton, { ...base, lang: "it", headers }));
  mocks.vote.mockResolvedValueOnce({ voted: false, downvoted: true, voteCount: 3, downvoteCount: 2 });
  fireEvent.click(button("Voto contrario (1)"));
  expect(mocks.vote).toHaveBeenCalledWith({ data: { postId: 6, direction: "down" }, headers });
  await waitFor(() => expect(button("Voto contrario (2)").getAttribute("aria-pressed")).toBe("true"));
  expect(button("Voto favorevole (3)").getAttribute("aria-pressed")).toBe("false");
  mocks.vote.mockResolvedValueOnce({ voted: false, downvoted: false, voteCount: 3, downvoteCount: 1 });
  fireEvent.click(button("Voto contrario (2)"));
  await waitFor(() => expect(button("Voto contrario (1)").getAttribute("aria-pressed")).toBe("false"));
});

it("prevents concurrent clicks and keeps the confirmed selection when a write fails", async () => {
  render(createElement(VoteButton, { ...base, lang: "es" }));
  mocks.vote.mockRejectedValueOnce(new Error("internal"));
  fireEvent.click(button("Voto en contra (1)"));
  expect(button("Voto a favor (4)").disabled).toBe(true);
  fireEvent.click(button("Voto a favor (4)"));
  await waitFor(() => expect(button("Voto en contra (1)").disabled).toBe(false));
  expect(mocks.vote).toHaveBeenCalledTimes(1);
  expect(mocks.error).toHaveBeenCalledWith("No se pudo guardar tu voto. Inténtalo de nuevo.");
  expect(button("Voto a favor (4)").getAttribute("aria-pressed")).toBe("true");
});

it("asks guests to sign in for downvotes even when anonymous upvotes are enabled", () => {
  const widgetLogin = vi.fn();
  const view = render(createElement(VoteButton, { ...base, lang: "fr", signedIn: false, anonymousVoting: true, onSignIn: widgetLogin }));
  fireEvent.click(button("Vote contre (1)"));
  expect(widgetLogin).toHaveBeenCalledOnce();
  view.rerender(createElement(VoteButton, { ...base, signedIn: true }));
  expect(mocks.vote).not.toHaveBeenCalled();
  expect(mocks.anon).not.toHaveBeenCalled();
});

it("keeps keyboard activation on the vote control and requests sign-in for a guest", () => {
  const key = vi.fn();
  render(createElement("div", { onKeyDown: key }, createElement(VoteButton, { ...base, signedIn: false, voted: false })));
  fireEvent.keyDown(button("Upvote (4)"), { key: "Enter" });
  expect(key).not.toHaveBeenCalled();
  fireEvent.click(button("Upvote (4)"));
  expect(mocks.login).toHaveBeenCalledWith({ type: "vote", postId: 6, direction: "up" });
  expect(mocks.vote).not.toHaveBeenCalled();
});
