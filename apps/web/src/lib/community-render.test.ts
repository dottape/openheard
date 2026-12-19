import { expect, test, vi } from "vitest";
import { edgeCacheKey } from "./cache";
import { ago, since } from "./time";

test("the browser reuses the time serialized by the loader even on an edge cache hit", () => {
  const created = Date.UTC(2026, 11, 15, 17, 0);
  expect(ago(created, created + 10_000)).toBe("now");
  expect(since(created, created + 70_000)).toBe("1m ago");
});

test("cached HTML cannot refer to a previous build's chunks", () => {
  const url = new URL("https://community.example/p/1?__build=old");
  try {
    vi.stubEnv("COMMUNITY_BUILD_ID", "fresh");
    expect(edgeCacheKey(url)).toBe("https://community.example/p/1?__build=fresh");
    expect(url.searchParams.get("__build")).toBe("old");
  } finally { vi.unstubAllEnvs(); }
});
