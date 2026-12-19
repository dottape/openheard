import { senderFor } from "@openheard/db/community-mail";
import { logos } from "../assets/mail/catalog";
import { publications, productBrand, type ProductChoice } from "./products";

export type Publication = Exclude<ProductChoice, "both">;
export type MailKind = { stream: "confirmation"; product: ProductChoice } | { stream: "release" | "status"; product: Publication };

export function mailBrand({ stream, product }: MailKind) {
  if (product === "both" && stream !== "confirmation") throw new Error("A sender requires a single product");
  const brand = productBrand(product);
  const name = brand.senderName ?? (product === "both" ? brand.name + " Community" : brand.name);
  const from = { name, email: senderFor(brand, stream) };
  const marks = product === "both" ? publications : [brand];
  const attachments = marks.map(({ id: key }) => {
    const png = logos[key];
    if (!png?.startsWith("data:image/png;base64,")) throw new Error("Missing inline brand image");
    return { filename: key + ".png", type: "image/png", disposition: "inline" as const, contentId: key + "-logo",
      content: Uint8Array.from(atob(png.split(",")[1]), (value) => value.charCodeAt(0)) };
  });
  return { from, attachments };
}
