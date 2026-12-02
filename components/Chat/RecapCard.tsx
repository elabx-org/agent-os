"use client";

import { Check, CircleDashed, Clock, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Recap, RecapTone } from "./recap";

/** Each line's shape as well as its colour: never colour alone */
function ToneMark({ tone }: { tone: RecapTone }) {
  const cls = "mt-[3px] h-3.5 w-3.5 flex-none";
  if (tone === "ok")
    return <Check aria-hidden className={cn(cls, "text-nx-ok")} />;
  if (tone === "bad")
    return <X aria-hidden className={cn(cls, "text-nx-bad")} />;
  if (tone === "wait")
    return <CircleDashed aria-hidden className={cn(cls, "text-nx-warn")} />;
  return <Clock aria-hidden className={cn(cls, "text-nx-t3")} />;
}

/**
 * Where the part since the owner last looked starts: "While you were away"
 * with a few plain lines worked out from the transcript (when enough
 * happened), then a hairline. In the flow above that row, never over it
 */
export function NewSinceMarker({
  recap,
  onClose,
}: {
  /** null: the hairline alone */
  recap: Recap | null;
  onClose: () => void;
}) {
  return (
    <div data-nx="new-since" className="flex min-w-0 flex-col gap-3">
      {recap && (
        <section
          aria-label="While you were away"
          data-nx="recap"
          className="bg-nx-b2 border-nx-ln relative flex min-w-0 flex-col gap-1.5 rounded-[var(--nx-card-radius)] border py-3 pr-11 pl-3.5"
        >
          <h3 className="text-foreground text-[13px] font-semibold">
            While you were away
          </h3>
          <ul className="flex flex-col gap-1">
            {recap.lines.map((line, i) => (
              <li
                key={i}
                className="text-nx-t2 flex min-w-0 items-start gap-2 text-[13.5px] leading-snug [overflow-wrap:anywhere]"
              >
                <ToneMark tone={line.tone} />
                <span className="min-w-0">{line.text}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close summary"
            title="Close summary"
            className="text-nx-t3 hover:text-foreground hover:bg-nx-b3 nx-touch:h-[38px] nx-touch:w-[38px] nx-touch:top-1 nx-touch:right-1 absolute top-2 right-2 grid h-7 w-7 place-items-center rounded-md"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </section>
      )}
      <div
        role="separator"
        aria-label="New since you were last here"
        className="text-nx-t3 flex items-center gap-3 text-[11.5px] font-medium"
      >
        <span className="bg-nx-ln h-px flex-1" />
        <span aria-hidden>New since you were last here</span>
        <span className="bg-nx-ln h-px flex-1" />
      </div>
    </div>
  );
}
