"use client";

import { useEffect, useState } from "react";
import { ImageViewer } from "@/components/ImageViewer";
import { keptImage } from "@/data/commands";
import {
  cardThumbs,
  isKeptPicture,
  type KeptFileView,
} from "@/lib/commands/keep";
import { SHOTS_DIR } from "@/lib/pipelines/sim-steps";

/** A kept picture: a screenshots step's PNG, or a kept file named as one */
export const isShotFile = (item: KeptFileView) => isKeptPicture(item);

/** "02-settings.png" → "Settings"; another kept picture by its file name */
export const shotLabel = (p: string) => {
  const file = p.split("/").pop() ?? p;
  if (!p.startsWith(`${SHOTS_DIR}/`)) return file || "Screenshot";
  const base = file
    .replace(/\.png$/, "")
    .replace(/^\d{2}-/, "")
    .replace(/-/g, " ");
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : "Screenshot";
};

type Loaded = { url: string } | { error: string } | null;

/**
 * Pictures read at once from this page: the hub reads a few at a time
 * from the machines, so the page asks no faster than that
 */
const AT_ONCE = 3;
let reading = 0;
const waiting: (() => void)[] = [];

async function readOne(runId: string, n: number): Promise<Blob> {
  if (reading >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  reading++;
  try {
    return await keptImage(runId, n);
  } finally {
    reading--;
    waiting.shift()?.();
  }
}

/** A kept picture as a blob: URL while it is shown, revoked after */
function useKeptPicture(runId: string, n: number, on = true): Loaded {
  const [shot, setShot] = useState<Loaded>(null);
  useEffect(() => {
    if (!on) return;
    let url: string | null = null;
    let gone = false;
    readOne(runId, n)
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
  }, [runId, n, on]);
  return shot;
}

function Shot({ runId, item }: { runId: string; item: KeptFileView }) {
  const shot = useKeptPicture(runId, item.n);
  const [open, setOpen] = useState(false);
  const label = shotLabel(item.path);
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <div className="bg-nx-b1 border-border flex aspect-[9/19] w-full items-center justify-center overflow-hidden rounded-[10px] border">
        {shot && "url" in shot ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={`View ${label}`}
            className="focus-visible:ring-ring h-full w-full focus-visible:ring-2 focus-visible:outline-none"
          >
            {/* A picture the run kept: shown as an image only, never a page */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={shot.url}
              alt={`Screenshot: ${label}`}
              className="h-full w-full object-contain"
            />
          </button>
        ) : (
          <span className="text-muted-foreground px-2 text-center text-[13px]">
            {shot && "error" in shot ? shot.error : "Loading…"}
          </span>
        )}
      </div>
      <figcaption className="text-muted-foreground truncate text-[13px]">
        {label}
      </figcaption>
      {open && shot && "url" in shot && (
        <ImageViewer
          path={item.path}
          src={shot.url}
          name={label}
          size={item.size}
          onClose={() => setOpen(false)}
        />
      )}
    </figure>
  );
}

/**
 * The pictures a run kept (a pipeline's screenshots step, a screenshot a
 * command kept), as pictures, where its kept files are shown. Each is read
 * through this server from the machine that kept it, with the user's proof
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

function Thumb({
  runId,
  item,
  on,
}: {
  runId: string;
  item: KeptFileView;
  on: boolean;
}) {
  const shot = useKeptPicture(runId, item.n, on);
  const [open, setOpen] = useState(false);
  const label = shotLabel(item.path);
  const box =
    "bg-nx-b1 border-border flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-[8px] border";
  if (!shot || !("url" in shot))
    return (
      <span
        className={`${box} text-muted-foreground px-1 text-center text-[11px]`}
        title={shot && "error" in shot ? shot.error : undefined}
      >
        {shot && "error" in shot ? "Not loaded" : "…"}
      </span>
    );
  return (
    <>
      <button
        type="button"
        data-nx="run-thumb"
        onClick={() => setOpen(true)}
        aria-label={`View ${label}`}
        className={`${box} focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={shot.url}
          alt={`Screenshot: ${label}`}
          className="h-full w-full object-cover"
        />
      </button>
      {open && (
        <ImageViewer
          path={item.path}
          src={shot.url}
          name={label}
          size={item.size}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * A chat's run card's pictures: up to four thumbnails in fixed boxes, a
 * "+N" for the rest (all of them are on the run's page). Read only while
 * `on` (the card is on screen)
 */
export function KeptThumbs({
  runId,
  items,
  on,
  onMore,
}: {
  runId: string;
  items: readonly KeptFileView[];
  on: boolean;
  /** "+N": the run's page */
  onMore: () => void;
}) {
  const { shown, more } = cardThumbs(items);
  if (!shown.length) return null;
  return (
    <div
      role="group"
      aria-label="Screenshots"
      data-nx="run-thumbs"
      className="grid max-w-[22rem] min-w-0 grid-cols-5 gap-1.5"
    >
      {shown.map((item) => (
        <Thumb key={item.n} runId={runId} item={item} on={on} />
      ))}
      {more > 0 && (
        <button
          type="button"
          onClick={onMore}
          aria-label={`${more} more on the run's page`}
          className="bg-nx-b1 border-border text-muted-foreground focus-visible:ring-ring flex aspect-[3/4] w-full items-center justify-center rounded-[8px] border text-[13px] font-medium focus-visible:ring-2 focus-visible:outline-none"
        >
          +{more}
        </button>
      )}
    </div>
  );
}
