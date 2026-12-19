import type { Product } from "./community-types";

export function senderFor(product: Product, stream: "confirmation" | "release" | "status") {
  const localPart = product.senderLocalPart ?? "updates";
  return stream === "release"
    ? (product.newsletterLocalPart ?? localPart) + "@" + (product.newsletterDomain ?? "news." + product.domain)
    : localPart + "@" + product.domain;
}
