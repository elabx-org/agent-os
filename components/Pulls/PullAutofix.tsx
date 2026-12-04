"use client";

import { useEffect, useId, useState } from "react";
import { confirmAction } from "@/components/ui/confirm";
import { Switch } from "@/components/ui/switch";
import { useAutofixSwitch } from "@/data/pulls";
import {
  AUTOFIX_CONFIRM,
  AUTOFIX_LABEL,
  autofixLine,
  blockLine,
} from "@/lib/pulls/autofix-rules";
import type { PullView } from "@/lib/pulls/types";
import { cn } from "@/lib/utils";

/**
 * "Auto-fix failing checks": the owner's switch for this pull request and
 * where it is, in plain words. Turning it on asks first; turning it off
 * never does. Shown wherever the page shows its checks
 */
export function AutofixRow({
  view,
  hubName,
  className,
}: {
  view: PullView;
  hubName: string;
  className?: string;
}) {
  const a = view.autofix;
  const flip = useAutofixSwitch();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // The page can hold two (the side column's and the narrow one's)
  const id = useId();
  const sent = a?.state === "sent";
  // "Try 2 of 3 sent 4 min ago" keeps its minutes right
  useEffect(() => {
    if (!sent) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [sent]);
  if (!a) return null;
  const change = async (next: boolean) => {
    setError(null);
    if (next) {
      const ok = await confirmAction({
        title: `Auto-fix failing checks on #${view.pull.number}?`,
        message: AUTOFIX_CONFIRM,
        confirmLabel: "Turn on",
        cancelLabel: "Not now",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const line = await flip({
        repo: view.pull.repo,
        number: view.pull.number,
        on: next,
      });
      setError(line);
    } finally {
      setSaving(false);
      setNow(Date.now());
    }
  };
  const status = autofixLine(a, now);
  const why = !a.on && !a.offer && a.block ? blockLine(a.block, hubName) : null;
  return (
    <section
      aria-label={AUTOFIX_LABEL}
      data-pull-autofix={a.state}
      className={cn("flex min-w-0 flex-col gap-1 px-1", className)}
    >
      <div className="flex min-w-0 items-start gap-3">
        <label htmlFor={id} className="flex min-w-0 flex-1 flex-col">
          <span className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-medium">
            {AUTOFIX_LABEL}
          </span>
          <span
            data-pull-autofix-line
            className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] [overflow-wrap:anywhere]"
          >
            {status}
          </span>
        </label>
        <Switch
          id={id}
          checked={a.on}
          // Off is always possible; on only where it is offered
          disabled={saving || (!a.on && !a.offer)}
          onCheckedChange={(next) => void change(next)}
        />
      </div>
      {why && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px] [overflow-wrap:anywhere]">
          {why}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="text-nx-bad nx-desk:text-[length:var(--nx-fs-xs)] text-[12px] [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      )}
    </section>
  );
}
