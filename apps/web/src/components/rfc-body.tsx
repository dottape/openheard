import { profile } from "@openheard/db/community";
import { communityCategory } from "@/lib/community-category";
import type { WidgetLanguage } from "./widget/inline";

// The initial RFC threads share their numeric IDs with the corresponding documents.
export function RfcBody({ post, lang = "en", embedded = false }: {
  post: { id: number; body: string; boardId: string; workspaceId: string };
  lang?: WidgetLanguage;
  embedded?: boolean;
}) {
  const category = communityCategory(post.workspaceId, post.boardId);
  const brand = profile.products.find(product => product.id === category?.product) ?? profile.products[0];
  const read = {
    en: `Read the full RFC on ${brand.name}`,
    it: `Leggi la RFC completa su ${brand.name}`,
    fr: `Lire la RFC complète sur ${brand.name}`,
    es: `Leer la RFC completa en ${brand.name}`,
  };
  const origin = category?.link ? new URL(category.link).origin : `https://${brand.domain}`;
  const number = String(post.id).padStart(4, "0");
  const path = lang === "en" ? "" : "/" + lang;
  const paragraphs = post.body.split("\n\n");
  const question = paragraphs.length > 1 && paragraphs.at(-1)?.endsWith("?") ? paragraphs.pop() : null;
  return (
    <div className="flex max-w-[640px] flex-col gap-3 text-sm leading-relaxed">
      <p className="whitespace-pre-wrap text-muted-foreground">{paragraphs.join("\n\n")}</p>
      {question && <p className="font-medium text-foreground">{question}</p>}
      <a className="self-start py-2 font-medium text-link underline underline-offset-4"
        href={`${origin}${path}/rfc/${number}/`} target={embedded ? "_blank" : undefined} rel="noopener">
        {read[lang]} <span aria-hidden="true">↗</span>
      </a>
    </div>
  );
}

export function isRfcThread(post: { id: number; boardId: string; workspaceId: string }) {
  return communityCategory(post.workspaceId, post.boardId)?.kind === "rfc" && post.id >= 1 && post.id <= profile.rfcCount;
}
