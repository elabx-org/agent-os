"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { cutText } from "./filters";

/**
 * Someone else's text, drawn as text: past `limit` characters it shows the
 * start and "Show all", so one long comment can't bury the rest
 */
export function LongText({
  text,
  limit,
  className,
}: {
  text: string;
  limit: number;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const long = text.length > limit;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p
        className={cn(
          "min-w-0 self-stretch [overflow-wrap:anywhere] whitespace-pre-wrap",
          className
        )}
      >
        {long && !all ? cutText(text, limit) : text}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="text-nx-ac2 nx-desk:min-h-0 nx-desk:text-[length:var(--nx-fs-sm)] min-h-[38px] text-[14px] font-medium hover:underline"
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}
