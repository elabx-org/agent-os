"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Play, Share, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  SimError,
  simClipBlob,
  simDeleteClip,
  simKeys,
  simSaveClip,
  useSimClips,
  type SimClip,
} from "@/data/simulator";
import { ClipRecorder, clipTime } from "@/lib/sim/client/clip";
import type { LivePicture } from "@/lib/sim/client/live";
import { downloadBlob, screenshotWay } from "@/lib/sim/client/screenshot";
import { CLIP_MS_MAX } from "@/lib/sim/clip-limits";
import type { SimDevice } from "@/lib/sim/protocol";
import { cn } from "@/lib/utils";

export const CLIP_WORDS = {
  record: "Record a clip",
  stop: "Stop recording",
  clips: "Clips",
  recording: (t: string) => `Recording ${t}`,
  limit: `A clip stops by itself after ${CLIP_MS_MAX / 1000} seconds.`,
  kept: "Clip kept",
  keptWhere: "It's under Clips.",
  noRecord: "Couldn't record the picture here.",
  empty: "Nothing was recorded. Try again.",
  notKept: "Couldn't keep the clip",
  none: "No clips of this simulator yet.",
  about: "Clips you recorded of this simulator. The newest 12 are kept.",
};

/**
 * Record, then Stop: a clip of the picture this page shows, kept on this
 * server (lib/sim/client/clip.ts records; /api/sim/clips keeps). The owner's
 * page only: a chat never gets here
 */
export function useSimRecorder({
  live,
  device,
  machine,
  turn,
}: {
  live: LivePicture | null;
  device: SimDevice | null;
  machine: string;
  /** Quarter turns the picture is shown at, read when each frame is copied */
  turn: React.RefObject<number>;
}) {
  const queryClient = useQueryClient();
  const [canRecord, setCanRecord] = useState(false);
  useEffect(() => setCanRecord(ClipRecorder.type() !== null), []);
  const rec = useRef<ClipRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [ms, setMs] = useState(0);
  const [saving, setSaving] = useState(false);
  const facts = useRef({ device, machine });
  facts.current = { device, machine };

  // Ticks the time while recording
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setMs(rec.current?.elapsed ?? 0), 250);
    return () => clearInterval(t);
  }, [recording]);

  // Another picture or simulator, or the panel going: the clip ends there
  useEffect(
    () => () => {
      rec.current?.stop();
    },
    [live]
  );

  const start = () => {
    if (!live || !device || rec.current) return;
    const at = { device: device.name, udid: device.udid };
    const r = new ClipRecorder(
      () => live.picture.drawnOn,
      () => turn.current ?? 0,
      (done) => {
        rec.current = null;
        setRecording(false);
        setMs(0);
        if (!done.ok) {
          toast.error(
            done.why === "empty" ? CLIP_WORDS.empty : CLIP_WORDS.noRecord
          );
          return;
        }
        setSaving(true);
        simSaveClip(done.blob, {
          device: at.device,
          machine: facts.current.machine,
          udid: at.udid,
          ms: done.ms,
        })
          .then(() => {
            toast.success(CLIP_WORDS.kept, {
              description: CLIP_WORDS.keptWhere,
            });
            void queryClient.invalidateQueries({ queryKey: simKeys.clips() });
          })
          .catch((e) =>
            toast.error(
              e instanceof SimError && e.text ? e.text : CLIP_WORDS.notKept
            )
          )
          .finally(() => setSaving(false));
      }
    );
    if (!r.start()) {
      toast.error(CLIP_WORDS.noRecord);
      return;
    }
    rec.current = r;
    setMs(0);
    setRecording(true);
  };

  const stop = () => rec.current?.stop();

  return { canRecord, recording, ms, saving, start, stop };
}

/** While recording: the time, and Stop */
export function SimRecordingLine({
  ms,
  onStop,
  touch,
}: {
  ms: number;
  onStop: () => void;
  touch: boolean;
}) {
  return (
    <div
      role="status"
      data-sim-recording=""
      className="flex min-w-0 flex-none flex-wrap items-center justify-center gap-x-3 gap-y-1.5"
    >
      <span className="flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap tabular-nums">
        <span
          aria-hidden
          className="bg-destructive h-2 w-2 flex-none rounded-full motion-safe:animate-pulse"
        />
        {CLIP_WORDS.recording(clipTime(ms))}
        <span className="text-muted-foreground font-normal">
          {` / ${clipTime(CLIP_MS_MAX)}`}
        </span>
      </span>
      <button
        type="button"
        data-sim-record-stop=""
        onClick={onStop}
        className={cn(
          "pill pill-secondary flex items-center gap-1.5",
          touch ? "h-[40px] px-4 text-[15px]" : "h-[28px] px-3 text-[13px]"
        )}
      >
        <Square aria-hidden className="h-3.5 w-3.5 fill-current" />
        {CLIP_WORDS.stop}
      </button>
    </div>
  );
}

/** How many clips this simulator has (for the Clips button) */
export function useClipCount(udid: string | null): number {
  const q = useSimClips(!!udid);
  return udid ? (q.data ?? []).filter((c) => c.udid === udid).length : 0;
}

/**
 * The clips of one simulator: each one's time and length, Play (in the
 * sheet), Download (or Share where the page can't download) and Delete
 */
export function SimClipsDialog({
  open,
  onClose,
  device,
  native,
  mac,
}: {
  open: boolean;
  onClose: () => void;
  device: SimDevice;
  native: boolean;
  mac: boolean;
}) {
  const queryClient = useQueryClient();
  const q = useSimClips(open);
  const clips = (q.data ?? []).filter((c) => c.udid === device.udid);
  const [playing, setPlaying] = useState<{
    id: string;
    url: string;
    blob: Blob;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (playing) URL.revokeObjectURL(playing.url);
    },
    [playing]
  );
  useEffect(() => {
    if (!open) setPlaying(null);
  }, [open]);

  const blobOf = async (c: SimClip): Promise<Blob | null> => {
    if (playing?.id === c.id) return playing.blob;
    setBusy(c.id);
    try {
      return await simClipBlob(c.id);
    } catch (e) {
      toast.error(
        e instanceof SimError && e.text ? e.text : "Couldn't open the clip"
      );
      return null;
    } finally {
      setBusy(null);
    }
  };

  const play = async (c: SimClip) => {
    const blob = await blobOf(c);
    if (!blob) return;
    setPlaying({ id: c.id, url: URL.createObjectURL(blob), blob });
  };

  const save = async (c: SimClip) => {
    const blob = await blobOf(c);
    if (!blob) return;
    if (screenshotWay({ native, mac }) === "download") {
      downloadBlob(blob, c.name);
      return;
    }
    try {
      const file = new File([blob], c.name, { type: blob.type });
      if (navigator.canShare?.({ files: [file] }))
        await navigator.share({ files: [file] });
      else
        toast.error(
          "This page can't save the clip. Open AgentOS in a browser to download it."
        );
    } catch {
      // Share closed
    }
  };

  const remove = async (c: SimClip) => {
    setBusy(c.id);
    try {
      await simDeleteClip(c.id);
      if (playing?.id === c.id) setPlaying(null);
    } catch {
      toast.error("Couldn't delete the clip");
    }
    setBusy(null);
    void queryClient.invalidateQueries({ queryKey: simKeys.clips() });
  };

  const when = (at: number) =>
    new Date(at).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const saveWord =
    screenshotWay({ native, mac }) === "download" ? "Download" : "Share";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        data-sim-clips=""
        className="nx-desk:max-w-[460px] gap-3 sm:max-w-[460px]"
      >
        <DialogHeader className="text-left">
          <DialogTitle>{`${CLIP_WORDS.clips} of ${device.name}`}</DialogTitle>
          <DialogDescription>{CLIP_WORDS.about}</DialogDescription>
        </DialogHeader>
        {playing && (
          <video
            key={playing.id}
            data-sim-clip-video=""
            src={playing.url}
            controls
            autoPlay
            playsInline
            muted
            className="mx-auto max-h-[50vh] w-auto rounded-xl border bg-black"
          />
        )}
        {q.isLoading ? (
          <p className="text-muted-foreground text-[14px]">Loading…</p>
        ) : clips.length === 0 ? (
          <p className="text-muted-foreground text-[14px]">{CLIP_WORDS.none}</p>
        ) : (
          <ul className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto">
            {clips.map((c) => (
              <li
                key={c.id}
                data-sim-clip={c.id}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5",
                  playing?.id === c.id && "bg-secondary"
                )}
              >
                <span className="min-w-0 flex-1 truncate text-[14px]">
                  {when(c.at)}
                  <span className="text-muted-foreground">{` · ${clipTime(c.ms)}`}</span>
                </span>
                <ClipButton
                  label="Play"
                  icon={Play}
                  disabled={busy !== null}
                  onClick={() => void play(c)}
                  testid="play"
                />
                <ClipButton
                  label={saveWord}
                  icon={saveWord === "Download" ? Download : Share}
                  disabled={busy !== null}
                  onClick={() => void save(c)}
                  testid="save"
                />
                <ClipButton
                  label="Delete"
                  icon={Trash2}
                  disabled={busy !== null}
                  onClick={() => void remove(c)}
                  testid="delete"
                />
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ClipButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  testid,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  onClick: () => void;
  disabled?: boolean;
  testid: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-sim-clip-action={testid}
      onClick={onClick}
      disabled={disabled}
      className="text-foreground/80 hover:bg-secondary active:bg-secondary grid h-[36px] w-[36px] flex-none place-items-center rounded-full disabled:opacity-40"
    >
      <Icon aria-hidden className="h-4 w-4" />
    </button>
  );
}
