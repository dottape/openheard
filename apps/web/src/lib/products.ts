import { profile } from "@openheard/db/community";

export const publications = [profile.primary, profile.secondary] as const;
export const productChoices = [profile.primary.id, profile.secondary.id, "both"] as const;
export type ProductChoice = (typeof productChoices)[number];

export function productBrand(product: ProductChoice) {
  return product === profile.secondary.id ? profile.secondary : profile.primary;
}

export function productLabel(product: ProductChoice): string {
  return product === "both" ? "Both" : productBrand(product).name;
}

export function subscriptionLabel(product: ProductChoice): string {
  return product === "both" ? publications.map(({ name }) => name).join(" and ") : productLabel(product);
}

// Match the public changelog convention and the deployment draft generator.
// Untagged entries remain web-only. Never guess a product from the body.
export function releaseProduct(title: string): Exclude<ProductChoice, "both"> | null {
  return publications.find(({ name }) => title.startsWith(name + " · "))?.id ?? null;
}
