import { describe, expect, it } from "vitest";
import { expandUrl, parseInline, widgetText } from "./inline";

describe("inline widget", () => {
  it("uses a board by default and ignores deep links in the launcher", () => {
    expect(parseInline({ inline: 1, lang: "es" })).toEqual({ inline: true, lang: "es", post: undefined });
    expect(parseInline({ post: 9, lang: "it" })).toEqual({ inline: false, lang: "en", post: undefined });
    expect(expandUrl(false, "feedback", { kind: "post", id: 8 })).toBe("/");
  });
  it("selects only positive, safe post IDs and supported translations", () => {
    const parsed = parseInline({ inline: 1, post: 6, lang: "it" });
    expect(parseInline(parsed)).toEqual(parsed);
    for (const post of [6, "6"]) expect(parseInline({ inline: "1", post, lang: "it" })).toEqual({ inline: true, post: 6, lang: "it" });
    for (const post of ["6x", "0", -1, 0.1, false, {}, [6], 1e22, "https://example.org"]) {
      expect(parseInline({ inline: 1, post, lang: "constructor" })).toEqual({ inline: true, lang: "en", post: undefined });
    }
  });
  it("opens the post currently on screen, even after switching views", () => {
    const view = { kind: "post", id: 17 } as const;
    expect(expandUrl(true, "feedback", view)).toBe("/p/17");
    expect(expandUrl(true, "roadmap", view)).toBe("/roadmap");
    expect(expandUrl(true, "feedback", { kind: "list" })).toBe("/");
  });
  it("offers a localized sign-in prompt in each host language", () => {
    expect((["en", "it", "fr", "es"] as const).map(lang => widgetText(lang)("login"))).toEqual([
      "Sign in to comment", "Accedi per commentare", "Se connecter pour commenter", "Accede para comentar",
    ]);
  });
});
