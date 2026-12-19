import { profile } from "@openheard/db/community";

export const publications = profile.products;
export type ProductChoice = (typeof publications)[number]["id"] | "both";
const [first, ...others] = publications;

// Keep the original combined-choice value in existing links and subscriptions.
export const productChoices: [ProductChoice, ...ProductChoice[]] = [
  first.id,
  ...others.map(({ id }) => id),
  ...(others.length ? ["both"] : []),
];

export function productBrand(product: ProductChoice) {
  if (product === "both") return first;
  const brand = publications.find(({ id }) => id === product);
  if (!brand) throw new Error("Unknown product");
  return brand;
}

export function productLabel(product: ProductChoice): string {
  if (product !== "both") return productBrand(product).name;
  if (!others.length) return first.name;
  return publications.length === 2 ? "Both" : "All products";
}

export function subscriptionLabel(product: ProductChoice): string {
  return product === "both"
    ? new Intl.ListFormat("en").format(publications.map(({ name }) => name))
    : productLabel(product);
}

export const releasePrefixes = new Intl.ListFormat("en", { type: "disjunction" })
  .format(publications.map(({ name }) => "“" + name + " · ”"));

// Untagged entries remain web-only. Never guess a product from the body.
export function releaseProduct(title: string): Exclude<ProductChoice, "both"> | null {
  return publications.find(({ name }) => title.startsWith(name + " · "))?.id ?? null;
}
