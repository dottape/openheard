import { profile } from "@openheard/db/community";
import primary from "../assets/mail/primary.png?inline";
import secondary from "../assets/mail/secondary.png?inline";
import { productBrand, type ProductChoice } from "./products";

export type Publication = Exclude<ProductChoice, "both">;
export type MailKind = { stream: "confirmation"; product: ProductChoice } | { stream: "release" | "status"; product: Publication };

export function mailBrand({ stream, product }: MailKind) {
  const brand = productBrand(product);
  const name = product === "both" ? brand.name + " Community" : brand.name;
  const from = { name, email: "updates@" + (stream === "release" ? "news." : "") + brand.domain };
  const assets = { [profile.primary.id]: primary, [profile.secondary.id]: secondary };
  const logos: Publication[] = product === "both" ? [profile.primary.id, profile.secondary.id] : [product];
  const attachments = logos.map((key) => {
    const png = assets[key];
    if (!png.startsWith("data:image/png;base64,")) throw new Error("Missing inline brand image");
    return { filename: key + ".png", type: "image/png", disposition: "inline" as const, contentId: key + "-logo",
      content: Uint8Array.from(atob(png.split(",")[1]), (value) => value.charCodeAt(0)) };
  });
  return { from, attachments };
}
