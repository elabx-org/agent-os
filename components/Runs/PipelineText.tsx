"use client";

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { diffText } from "@/lib/pipelines/screen";
import type { DiffLine } from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { CODE_BOX } from "./PipelineSteps";

/** A line of words that opens what is under it ("See the file") */
export function Disclosure({
  label,
  touch,
  startOpen = false,
  children,
}: {
  label: string;
  touch: boolean;
  startOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cn(
          "text-nx-ac2 focus-visible:ring-ring inline-flex items-center gap-1 self-start rounded font-medium hover:underline focus-visible:ring-2 focus-visible:outline-none",
          touch
            ? "min-h-[38px] text-[14px]"
            : "min-h-[26px] text-[length:var(--nx-fs-sm)]"
        )}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "h-3.5 w-3.5 flex-none transition-transform",
            open && "rotate-90"
          )}
        />
        {label}
      </button>
      {open && (
        <div id={id} className="min-w-0">
          {children}
        </div>
      )}
    </div>
  );
}

/** A pipeline file's own text, as text */
export function FileText({ text }: { text: string }) {
  return (
    <pre
      tabIndex={0}
      aria-label="The file"
      className={cn(
        CODE_BOX,
        "focus-visible:ring-ring max-h-[40vh] focus-visible:ring-2 focus-visible:outline-none"
      )}
    >
      {text || " "}
    </pre>
  );
}

/**
 * What changed from the approved version, line by line: "+ " added, "- "
 * removed, "  " the same. The marks say it; the colour only helps
 */
export function DiffText({ diff }: { diff: readonly DiffLine[] }) {
  return (
    <pre
      tabIndex={0}
      aria-label="What changed"
      className={cn(
        CODE_BOX,
        "focus-visible:ring-ring max-h-[40vh] focus-visible:ring-2 focus-visible:outline-none"
      )}
    >
      {diff.map((line, i) => (
        <span
          key={i}
          className={cn(
            "block",
            line.kind === "+" && "text-nx-ok bg-nx-ok-bg",
            line.kind === "-" && "text-nx-bad bg-nx-bad-bg"
          )}
        >
          {diffText(line)}
        </span>
      ))}
    </pre>
  );
}
