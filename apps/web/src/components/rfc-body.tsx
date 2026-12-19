import { profile } from "@openheard/db/community";
import type { WidgetLanguage } from "./widget/inline";

const read = {
  en: `Read the full RFC on ${profile.primary.name}`,
  it: `Leggi la RFC completa su ${profile.primary.name}`,
  fr: `Lire la RFC complète sur ${profile.primary.name}`,
  es: `Leer la RFC completa en ${profile.primary.name}`,
};

// The initial RFC threads share their numeric IDs with the corresponding documents.
export function RfcBody({ post, lang = "en", embedded = false }: {
  post: { id: number; body: string };
  lang?: WidgetLanguage;
  embedded?: boolean;
}) {
  const number = String(post.id).padStart(4, "0");
  const path = lang === "en" ? "" : "/" + lang;
  const paragraphs = post.body.split("\n\n");
  const question = paragraphs.length > 1 && paragraphs.at(-1)?.endsWith("?") ? paragraphs.pop() : null;
  return (
    <div className="flex max-w-[640px] flex-col gap-3 text-sm leading-relaxed">
      <p className="whitespace-pre-wrap text-muted-foreground">{paragraphs.join("\n\n")}</p>
      {question && <p className="font-medium text-foreground">{question}</p>}
      <a className="self-start py-2 font-medium text-link underline underline-offset-4"
        href={`${profile.identityOrigin}${path}/rfc/${number}/`} target={embedded ? "_blank" : undefined} rel="noopener">
        {read[lang]} <span aria-hidden="true">↗</span>
      </a>
    </div>
  );
}

export function isRfcThread(post: { id: number; boardId: string }) {
  return post.boardId === "rfc" && post.id >= 1 && post.id <= profile.rfcCount;
}
