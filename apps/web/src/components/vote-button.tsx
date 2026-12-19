import { CaretDownIcon, CaretUpIcon } from "@phosphor-icons/react";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@openheard/ui/lib/utils";
import { toggleAnonVote, toggleVote } from "@/functions/posts";
import { getAnonToken, getAnonVotes, setAnonVoted } from "@/lib/anon-vote";
import { openSignIn } from "@/lib/pending-action";

const labels = {
  en: { up: "Upvote", down: "Downvote", failed: "Could not save your vote. Try again." },
  it: { up: "Voto favorevole", down: "Voto contrario", failed: "Impossibile salvare il voto. Riprova." },
  fr: { up: "Vote pour", down: "Vote contre", failed: "Impossible de sauvegarder votre vote. Réessayez." },
  es: { up: "Voto a favor", down: "Voto en contra", failed: "No se pudo guardar tu voto. Inténtalo de nuevo." },
};

type Direction = "up" | "down";
type Props = {
  postId: number;
  count: number;
  voted: boolean;
  downvoteCount?: number;
  downvoted?: boolean;
  signedIn: boolean;
  anonymousVoting?: boolean;
  size?: "sm" | "md" | "lg";
  lang?: keyof typeof labels;
  className?: string;
  headers?: Record<string, string>;
  onSignIn?: () => void;
};

export function VoteButton(props: Props) {
  // A widget can change post or account while a vote is still in flight.
  return <VotePair key={`${props.postId}:${props.signedIn}`} {...props} />;
}

function VotePair({
  postId, count, voted, downvoteCount = 0, downvoted = false, signedIn, anonymousVoting,
  size = "md", lang = "en", className, headers, onSignIn,
}: Props) {
  const router = useRouter();
  const copy = labels[lang];
  const [values, setValues] = useState({ voteCount: count, voted, downvoteCount, downvoted });
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    if (busy.current) return;
    setValues({
      voteCount: count,
      voted: signedIn ? voted : !!anonymousVoting && getAnonVotes().has(postId),
      downvoteCount,
      downvoted: signedIn && downvoted,
    });
  }, [count, voted, downvoteCount, downvoted, anonymousVoting, signedIn, postId]);

  async function cast(e: React.MouseEvent, direction: Direction) {
    e.preventDefault();
    e.stopPropagation();
    if (busy.current) return;
    if (!signedIn && (direction === "down" || !anonymousVoting)) {
      // Authentication may reveal a prior vote. Do not silently toggle it.
      if (onSignIn) onSignIn();
      else openSignIn({ type: "vote", postId, direction });
      return;
    }
    busy.current = true;
    setPending(true);
    try {
      if (signedIn) {
        // Widget data is loaded outside the router. Reflect the server's
        // authoritative counts here, including when switching directions.
        setValues(await toggleVote({ data: { postId, direction }, headers }));
      } else {
        const result = await toggleAnonVote({ data: { postId, anonToken: getAnonToken() } });
        setAnonVoted(postId, result.voted);
        setValues({ ...values, voted: result.voted, voteCount: Math.max(0, values.voteCount + (result.voted ? 1 : -1)) });
      }
      void router.invalidate();
    } catch {
      toast.error(copy.failed);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <span className={cn("inline-flex shrink-0 gap-1 tabular-nums", size !== "sm" && "flex-col")} aria-busy={pending}>
      {(["up", "down"] as const).map((direction) => {
        const up = direction === "up";
        const selected = up ? values.voted : values.downvoted;
        const total = up ? values.voteCount : values.downvoteCount;
        const Icon = up ? CaretUpIcon : CaretDownIcon;
        return (
          <button
            key={direction}
            type="button"
            data-vote={up || undefined}
            data-direction={direction}
            onClick={(event) => cast(event, direction)}
            onKeyDown={(event) => event.stopPropagation()}
            aria-label={`${copy[direction]} (${total})`}
            aria-pressed={selected}
            disabled={pending}
            className={cn(
              "inline-flex touch-manipulation items-center justify-center gap-1 rounded-lg border px-1.5 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-70",
              size === "lg" ? "h-10 min-w-14 text-sm" : size === "sm" ? "h-8 min-w-9" : "h-9 min-w-12",
              selected ? "border-link bg-link text-[var(--link-foreground,#0d0d0f)]" : "border-border bg-card text-muted-foreground hover:border-foreground/30",
              className,
            )}
          >
            <Icon aria-hidden weight="bold" className="size-3.5" />
            {total}
          </button>
        );
      })}
    </span>
  );
}
