import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("@openheard/db/community");
  vi.doUnmock("../assets/mail/catalog");
  vi.resetModules();
});

it.each([
  { names: ["One"], choices: ["one"], label: "One" },
  { names: ["One", "Two"], choices: ["one", "two", "both"], label: "One and Two" },
  { names: ["One", "Two", "Three"], choices: ["one", "two", "three", "both"], label: "One, Two, and Three" },
])("routes subscriptions and delivery across $names", async ({ names, choices, label }) => {
  const products = names.map((name) => ({ id: name.toLowerCase(), name, domain: name.toLowerCase() + ".example" }));
  vi.doMock("@openheard/db/community", () => ({ profile: { products } }));
  vi.doMock("../assets/mail/catalog", () => ({
    logos: Object.fromEntries(products.map(({ id }) => [id, "data:image/png;base64,QQ=="])),
  }));
  const { productChoices, productLabel, releaseProduct, subscriptionLabel } = await import("./products");
  const { mailBrand } = await import("./mail-brand");
  expect(productChoices).toEqual(choices);
  expect(subscriptionLabel("both")).toBe(label);
  expect(productLabel("both")).toBe(["One", "Both", "All products"][products.length - 1]);
  expect(releaseProduct("Unknown · Change")).toBeNull();
  expect(() => mailBrand({ stream: "release", product: "missing" })).toThrow();
  expect(() => mailBrand({ stream: "release", product: "both" })).toThrow();
  for (const { id, domain, name } of products) {
    expect(releaseProduct(name + " · Change")).toBe(id);
    const mail = mailBrand({ stream: "release", product: id });
    expect(mail.from.email).toBe("updates@news." + domain);
    expect(mail.attachments.map(({ contentId }) => contentId)).toEqual([id + "-logo"]);
  }
  expect(mailBrand({ stream: "confirmation", product: "both" }).attachments.map(({ contentId }) => contentId))
    .toEqual(products.map(({ id }) => id + "-logo"));
});

it("supports a custom display name and independent release sender", async () => {
  const product = { id: "paper", name: "Paper", domain: "paper.example", senderName: "Paper Team",
    senderLocalPart: "hello", newsletterDomain: "letters.example", newsletterLocalPart: "digest" };
  vi.doMock("@openheard/db/community", () => ({ profile: { products: [product] } }));
  vi.doMock("../assets/mail/catalog", () => ({ logos: { paper: "data:image/png;base64,QQ==" } }));
  const { mailBrand } = await import("./mail-brand");
  expect(mailBrand({ stream: "status", product: "paper" }).from)
    .toEqual({ name: "Paper Team", email: "hello@paper.example" });
  expect(mailBrand({ stream: "release", product: "paper" }).from)
    .toEqual({ name: "Paper Team", email: "digest@letters.example" });
});
