"use client";

import { useEffect, useState } from "react";
import { useSnapshot } from "valtio";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  approvalHostMounted,
  approvalStore,
  finishAsk,
  type ApprovalAsk,
} from "@/lib/client/approval-prompt";
import { mobileNavStore } from "@/stores/mobileNav";

const POLL_MS = 1500;

/** Its buttons: touch height, sm:'s 36px, the new look's compact desktop */
const DESK_BUTTON =
  "h-11 sm:h-9 nx-desk:h-[var(--nx-btn)] nx-desk:px-3 nx-desk:text-[length:var(--nx-fs)]";

function secondsLeft(expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

/** Polls the challenge until the phone answers or time runs out */
function useAnswer(ask: ApprovalAsk | null): {
  left: number;
  note: string | null;
} {
  const [left, setLeft] = useState(0);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!ask) return;
    let stopped = false;
    setNote(null);
    setLeft(secondsLeft(ask.expiresAt));
    const tick = window.setInterval(() => {
      const n = secondsLeft(ask.expiresAt);
      setLeft(n);
      if (n === 0) {
        setNote("Ran out of time");
        window.setTimeout(() => !stopped && finishAsk(null), 1200);
      }
    }, 1000);
    const poll = async () => {
      while (!stopped) {
        await new Promise((r) => window.setTimeout(r, POLL_MS));
        if (stopped) return;
        try {
          const res = await fetch(`/api/approvals/challenges/${ask.id}`, {
            cache: "no-store",
          });
          if (!res.ok) continue;
          const body = (await res.json()) as { status?: string };
          if (body.status === "approved") {
            stopped = true;
            finishAsk(ask.id);
            return;
          }
          if (body.status === "denied" || body.status === "expired") {
            stopped = true;
            setNote(body.status === "denied" ? "Cancelled" : "Ran out of time");
            window.setTimeout(() => finishAsk(null), 1200);
            return;
          }
        } catch {
          // Offline for a moment: the next poll tries again
        }
      }
    };
    void poll();
    return () => {
      stopped = true;
      window.clearInterval(tick);
    };
  }, [ask]);

  return { left, note };
}

function cancel(ask: ApprovalAsk | null) {
  if (ask) {
    void fetch(`/api/approvals/challenges/${ask.id}/deny`, {
      method: "POST",
    }).catch(() => {});
  }
  finishAsk(null);
}

/**
 * "Confirm on your iPhone": the change in plain words, the two words the
 * phone shows too, a countdown and Cancel. Mounted once, in Providers;
 * fetchAsUser opens it on a 428 approval_needed
 */
export function ApprovalHost() {
  const { ask } = useSnapshot(approvalStore);
  const { railWidth } = useSnapshot(mobileNavStore);
  const current = ask as ApprovalAsk | null;
  const { left, note } = useAnswer(current);

  useEffect(() => {
    approvalHostMounted(true);
    return () => approvalHostMounted(false);
  }, []);

  const minutes = Math.floor(left / 60);
  const seconds = String(left % 60).padStart(2, "0");

  return (
    <Dialog open={!!current} onOpenChange={(open) => !open && cancel(current)}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-sm"
        style={
          railWidth > 0
            ? { right: railWidth, width: "auto", maxWidth: "none" }
            : undefined
        }
      >
        <DialogHeader>
          <DialogTitle className="nx-desk:text-[0.9375rem]">
            Confirm on your iPhone
          </DialogTitle>
          <DialogDescription className="nx-desk:text-[length:var(--nx-fs)]">
            {current?.summary}
          </DialogDescription>
        </DialogHeader>
        <div className="bg-muted flex flex-col items-center gap-1 rounded-xl px-4 py-5">
          <span className="text-muted-foreground text-[13px]">
            Your iPhone shows the same two words
          </span>
          <span className="text-[28px] leading-tight font-semibold">
            {current?.words[0]} {current?.words[1]}
          </span>
          <span
            className="text-muted-foreground text-[13px] tabular-nums"
            aria-live="polite"
          >
            {note ?? `${minutes}:${seconds} left`}
          </span>
        </div>
        <p className="text-muted-foreground text-center text-[13px]">
          Open AgentOS on your iPhone and tap Phone approval
        </p>
        <DialogFooter>
          <Button
            variant="secondary"
            className={DESK_BUTTON}
            onClick={() => cancel(current)}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
