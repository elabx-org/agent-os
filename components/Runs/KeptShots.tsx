"use client";

import { useEffect, useState } from "react";
import { keptImage } from "@/data/commands";
import type { KeptFileView } from "@/lib/commands/keep";
import { SHOTS_DIR } from "@/lib/pipelines/sim-steps";

/** A pipeline screenshots step's kept PNG */
export const isShotFile = (item: KeptFileView) =>
  item.kind === "file" &&
  item.path.startsWith(`${SHOTS_DIR}/`) &&
  item.path.endsWith(".png");

/** "02-settings.png" → "Settings" */
const shotLabel = (p: string) => {
  const base = (p.split("/").pop() ?? p)
    .replace(/\.png$/, "")
    .replace(/^\d{2}-/, "")
    .replace(/-/g, " ");
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : "Screenshot";
};

type Loaded = { url: string } | { error: string } | null;

function Shot({ runId, item }: { runId: string; item: KeptFileView }) {
  const [shot, setShot] = useState<Loaded>(null);
  useEffect(() => {
    let url: string | null = null;
    let gone = false;
    keptImage(runId, item.n)
      .then((blob) => {
        if (gone) return;
        url = URL.createObjectURL(blob);
        setShot({ url });
      })
      .catch((e) => {
        if (!gone)
          setShot({
            error: e instanceof Error ? e.message : "It didn't load.",
          });
      });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [runId, item.n]);
  const label = shotLabel(item.path);
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <div className="bg-nx-b1 border-border flex aspect-[9/19] w-full items-center justify-center overflow-hidden rounded-[10px] border">
        {shot && "url" in shot ? (
          // A picture the step took: shown as an image only, never a page
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={shot.url}
            alt={`Screenshot: ${label}`}
            className="h-full w-full object-contain"
          />
        ) : (
          <span className="text-muted-foreground px-2 text-center text-[13px]">
            {shot && "error" in shot ? shot.error : "Loading…"}
          </span>
        )}
      </div>
      <figcaption className="text-muted-foreground truncate text-[13px]">
        {label}
      </figcaption>
    </figure>
  );
}

/**
 * The screenshots a pipeline's screenshots step kept, as pictures, where
 * its kept files are shown. Each is read through this server from the Mac
 * that kept it, with the user's proof
 */
export function KeptShots({
  runId,
  items,
}: {
  runId: string;
  items: KeptFileView[];
}) {
  if (items.length === 0) return null;
  return (
    <div
      aria-label="Screenshots"
      className="grid grid-cols-2 gap-3 min-[520px]:grid-cols-3 min-[900px]:grid-cols-4"
    >
      {items.map((item) => (
        <Shot key={item.n} runId={runId} item={item} />
      ))}
    </div>
  );
}
