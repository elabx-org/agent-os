"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, Share } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { sheetHint } from "@/lib/sim/client/screenshot";

/**
 * A screenshot where the page can't download (the iOS and Mac apps' web
 * views): the picture, Copy, Share when the system can, and how to keep it
 */
export function ScreenshotSheet({
  shot,
  native,
  mac,
  onClose,
}: {
  shot: { blob: Blob; name: string } | null;
  native: boolean;
  mac: boolean;
  onClose: () => void;
}) {
  const url = useMemo(
    () => (shot ? URL.createObjectURL(shot.blob) : null),
    [shot]
  );
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url]
  );
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    if (!shot) return;
    try {
      const file = new File([shot.blob], shot.name, { type: shot.blob.type });
      setCanShare(!!navigator.canShare?.({ files: [file] }));
    } catch {
      setCanShare(false);
    }
  }, [shot]);

  const copy = () => {
    if (!shot) return;
    try {
      // Started inside the tap, so Safari keeps the gesture
      const item = new ClipboardItem({
        [shot.blob.type || "image/png"]: Promise.resolve(shot.blob),
      });
      navigator.clipboard.write([item]).then(
        () => toast.success("Screenshot copied"),
        () => toast.error("Couldn't copy the screenshot")
      );
    } catch {
      toast.error("Couldn't copy the screenshot");
    }
  };

  const share = () => {
    if (!shot) return;
    const file = new File([shot.blob], shot.name, { type: shot.blob.type });
    void navigator.share?.({ files: [file] }).catch(() => {});
  };

  return (
    <Dialog open={!!shot} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="nx-desk:max-w-[420px] gap-3 sm:max-w-[420px]">
        <DialogHeader className="text-left">
          <DialogTitle>Screenshot</DialogTitle>
          <DialogDescription>{sheetHint({ native, mac })}</DialogDescription>
        </DialogHeader>
        {url && (
          // A plain img, so it can be held (iOS) or dragged out (the Mac)
          <img
            src={url}
            alt={shot?.name ?? "Screenshot"}
            draggable
            className="mx-auto max-h-[56vh] w-auto rounded-xl border"
          />
        )}
        <div className="flex justify-end gap-2">
          {canShare && (
            <button
              type="button"
              onClick={share}
              className="pill pill-secondary nx-desk:h-[30px] flex h-[40px] items-center gap-1.5 px-4"
            >
              <Share aria-hidden className="h-4 w-4" />
              Share
            </button>
          )}
          <button
            type="button"
            onClick={copy}
            className="pill pill-primary nx-desk:h-[30px] flex h-[40px] items-center gap-1.5 px-4"
          >
            <Copy aria-hidden className="h-4 w-4" />
            Copy
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
