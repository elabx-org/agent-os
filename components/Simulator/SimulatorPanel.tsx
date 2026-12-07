"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useSnapshot } from "valtio";
import { useQueryClient } from "@tanstack/react-query";
import {
  Camera,
  ChevronLeft,
  Circle,
  Film,
  House,
  Keyboard,
  Lock,
  Pause,
  Play,
  Power,
  RotateCcw,
  RotateCw,
  RotateCwSquare,
  Scan,
  ZoomIn,
  Square,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { SimChatAsks } from "./SimChatAsks";
import { PanelClose } from "@/components/ui/page-panel";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import {
  SimError,
  simCheck,
  simKeys,
  simScreenshot,
  simStart,
  simStop,
  useSimDevices,
  useSimHere,
  useSimTargets,
  type SimPlace,
} from "@/data/simulator";
import { useMachines } from "@/data/machines";
import { useIsNative } from "@/hooks/useIsNative";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useMacApp } from "@/hooks/useMacHost";
import { useViewport } from "@/hooks/useViewport";
import { reprove } from "@/lib/client/user-fetch";
import { runNav } from "@/lib/nav-actions";
import {
  SIM_TURN_KEY,
  SIM_ZOOMS,
  effectiveTurn,
  parseTurns,
  type Turn,
} from "@/lib/sim/client/input";
import { isMacPlatform } from "@/lib/sim/client/keys";
import {
  everyLive,
  holdLive,
  releaseLive,
  type LivePicture,
  type LiveSnapshot,
} from "@/lib/sim/client/live";
import { downloadBlob, screenshotWay } from "@/lib/sim/client/screenshot";
import {
  PAGE_TEXT,
  chipFor,
  clientKind,
  finalText,
  lookOnly,
  panelState,
  pickDevice,
  startChoice,
  type PanelAction,
  type PanelInput,
} from "@/lib/sim/client/view";
import {
  SIM_CLOSE,
  SIM_TEXT,
  type SimClient,
  type SimDevice,
  type SimPref,
  type SimTarget,
} from "@/lib/sim/protocol";
import { cn } from "@/lib/utils";
import { openSettings } from "@/stores/settingsPage";
import {
  loadSim,
  markEnded,
  markStarting,
  setSimDevice,
  setSimPref,
  setSimTarget,
  setStartNote,
  simKey,
  simStore,
} from "@/stores/simulator";
import type { TouchMoreId, TouchRowId } from "@/lib/sim/client/touch-row";
import {
  DriverBar,
  DriverChip,
  LiveChip,
  NoticeLine,
  QualityLine,
  QualityMenuRow,
  PoseBookIcon,
  PoseClosedIcon,
  PoseOpenIcon,
  SimIconBar,
  SimTouchRow,
  type SimTool,
} from "./SimControls";
import { DevicePicker, SimMessage, StartState, StateButton } from "./SimStates";
import { SimViewer } from "./SimViewer";
import { ScreenshotSheet } from "./ScreenshotSheet";
import {
  CLIP_WORDS,
  SimClipsDialog,
  SimRecordingLine,
  useClipCount,
  useSimRecorder,
} from "./SimClips";

export type SimVariant = "dock" | "page" | "beside";

/** Stops asked on this page: their "was stopped" isn't news here */
const stoppingHere = new Set<string>();

/** A foldable's poses, as Xcode's Device Hub orders them */
const POSES = [
  {
    name: "pose-closed",
    label: "Closed",
    short: "Closed",
    icon: PoseClosedIcon,
  },
  {
    name: "pose-book",
    label: "Book (half open)",
    short: "Book",
    icon: PoseBookIcon,
  },
  { name: "pose-open", label: "Open", short: "Open", icon: PoseOpenIcon },
] as const;

const noSub = () => () => {};
const noSnap = () => null;

/** Holds the live picture of (place, udid) while the panel shows it */
function useLive(
  place: SimPlace | null,
  udid: string | null,
  client: SimClient
): { live: LivePicture | null; snap: LiveSnapshot | null } {
  const [live, setLive] = useState<LivePicture | null>(null);
  const id = place?.id ?? null;
  const kind = place?.kind ?? null;
  useEffect(() => {
    if (!id || !kind || !udid) return;
    const l = holdLive({ id, kind }, udid, {
      client,
      pref: () => simStore.pref,
      jpegOnly: () => simStore.jpegOnly,
      onBroken: () => {
        if (simStore.jpegOnly) return;
        simStore.jpegOnly = true;
        for (const x of everyLive()) x.toJpeg();
      },
    });
    setLive(l);
    // A hidden page stops asking for pictures; it closes after a minute
    const vis = () =>
      l.conn.setVisible(
        document.visibilityState === "visible",
        document.hasFocus()
      );
    const hide = () => l.conn.pause();
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) vis();
    };
    vis();
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("focus", vis);
    window.addEventListener("blur", vis);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("focus", vis);
      window.removeEventListener("blur", vis);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      releaseLive(l);
      setLive(null);
    };
  }, [id, kind, udid, client]);
  const snap = useSyncExternalStore(
    live ? live.subscribe : noSub,
    live ? live.getSnapshot : noSnap,
    noSnap
  );
  return { live, snap };
}

/**
 * Notices that come and go with a touch or a key: drawn over the top of the
 * picture so they never move it under a finger
 */
const transient = (code: string) =>
  code === "input_failed" ||
  code === "typing_full" ||
  code === "typing_unmappable";

/**
 * The iOS Simulator of a linked Mac (or of this Mac), watched and touched
 * from here: which Mac and which simulator, what it can do, Start, the live
 * picture with who is driving, Home, Lock, Screenshot, Stop and the
 * picture's quality, and one plain line for every other state. The same
 * panel is the dock's tab, the phone's page and the open Duo's right page.
 */
export function SimulatorPanel({
  variant,
  onClose,
  session,
}: {
  variant: SimVariant;
  /** The open Duo's page closes */
  onClose?: () => void;
  /** The chat beside it (the dock's tab): only its question shows on top */
  session?: string;
}) {
  useEffect(() => loadSim(), []);
  const snap = useSnapshot(simStore);
  const mode = useLayoutMode();
  const mac = useMacApp();
  const native = useIsNative();
  const { isTouch, isMobile } = useViewport();
  // A wide touch screen (the open Duo): menus stay by their button, since a
  // bottom sheet would open across the fold
  const anchorMenus = variant === "beside" || !isMobile;
  // Touch-sized controls on a touch screen and in the iOS app
  const touchUi = isTouch || native;
  const layout = useRunsLayout();
  const client = clientKind({ mac, mode });
  const queryClient = useQueryClient();
  const keyboardRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [shooting, setShooting] = useState(false);
  // How each simulator's picture is turned, kept on this device
  const [turns, setTurns] = useState<Record<string, Turn>>({});
  useEffect(() => {
    try {
      setTurns(parseTurns(localStorage.getItem(SIM_TURN_KEY)));
    } catch {}
  }, []);
  // Rotate adds a quarter turn on top of the screen's own, and is kept
  // The pose last asked for here, per simulator: it marks the button and
  // draws the crease. Another viewer or Xcode can change it unseen.
  const [poses, setPoses] = useState<Record<string, string>>({});
  const turnPicture = (udid: string) =>
    setTurns((was) => {
      const next = { ...was, [udid]: (((was[udid] ?? 0) + 1) % 4) as Turn };
      try {
        localStorage.setItem(SIM_TURN_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  const [stopping, setStopping] = useState(false);
  // Shut down asks first when AgentOS didn't start this simulator
  const [askOff, setAskOff] = useState(false);
  const [zoom, setZoom] = useState(0);
  // The picture this viewer paused (a new picture starts live)
  const [heldLive, setHeldLive] = useState<LivePicture | null>(null);
  const [shot, setShot] = useState<{ blob: Blob; name: string } | null>(null);
  const [typingNote, setTypingNote] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [cmdKey, setCmdKey] = useState(true);
  useEffect(() => setCmdKey(mac || isMacPlatform(navigator)), [mac]);
  useEffect(
    () => () => {
      if (typingTimer.current) clearTimeout(typingTimer.current);
    },
    []
  );

  const targetsQ = useSimTargets({ poll: true });
  const machinesQ = useMachines();
  const targets = targetsQ.data?.targets ?? [];
  const target: SimTarget | null =
    targets.find((t) => t.id === snap.target) ??
    targets.find((t) => t.state === "ready") ??
    targets[0] ??
    null;
  const place = target?.state === "ready" ? target : null;
  const anyStarting =
    !!place &&
    Object.keys(snap.starting).some((k) => k.startsWith(`${place.id}:`));
  const hereQ = useSimHere(place);
  const devicesQ = useSimDevices(place, { fast: anyStarting });
  const devices = devicesQ.data?.devices ?? [];
  const device = target ? pickDevice(devices, snap.device[target.id]) : null;
  const key = target && device ? simKey(target.id, device.udid) : null;
  const starting = !!key && !!snap.starting[key];
  const ended = key ? (snap.ended[key] ?? null) : null;
  const otherMachines = (machinesQ.data?.machines ?? [])
    .filter(
      (m) =>
        m.status === "approved" &&
        m.platform !== "darwin" &&
        !targets.some((t) => t.id === m.id)
    )
    .map((m) => m.name);

  const asError = (e: unknown) =>
    e instanceof SimError
      ? { status: e.status, error: e.error, text: e.text }
      : { status: 0 };
  const input: PanelInput = {
    targets: targetsQ.data
      ? { status: "ok", view: targetsQ.data }
      : targetsQ.isError
        ? { status: "error", error: asError(targetsQ.error) }
        : { status: "loading" },
    otherMachines,
    target,
    here: hereQ.data
      ? { status: "ok", view: hereQ.data }
      : hereQ.isError
        ? { status: "error", error: asError(hereQ.error) }
        : { status: "loading" },
    devices: devicesQ.data
      ? { status: "ok", view: devicesQ.data }
      : devicesQ.isError
        ? { status: "error", error: asError(devicesQ.error) }
        : { status: "loading" },
    device,
    starting,
    ended,
    startNote: target ? (snap.startNote[target.id] ?? null) : null,
  };
  const state = panelState(input);
  const showLive = state.kind === "live" && !!place && !!device;
  const { live, snap: liveSnap } = useLive(
    showLive ? place : null,
    showLive ? device!.udid : null,
    client
  );

  // The simulator being watched stays the one shown after it stops, so
  // "was stopped" lands on it rather than on another one in the list
  const watchedId = showLive && target && device ? target.id : null;
  const watchedUdid = showLive && device ? device.udid : null;
  useEffect(() => {
    if (watchedId && watchedUdid && simStore.device[watchedId] !== watchedUdid)
      setSimDevice(watchedId, watchedUdid);
  }, [watchedId, watchedUdid]);

  // Started and now running: not starting any more (or given up after 3 min)
  useEffect(() => {
    if (!target || !device || !starting) return;
    if (device.state === "booted") {
      markStarting(target.id, device.udid, false);
      return;
    }
    const since = simStore.starting[simKey(target.id, device.udid)] ?? 0;
    const t = setTimeout(
      () => markStarting(target.id, device.udid, false),
      Math.max(0, since + 180_000 - Date.now())
    );
    return () => clearTimeout(t);
  }, [target, device, starting]);

  // The picture ended for good: keep the words, look at the list again
  const conn = liveSnap?.conn ?? null;
  const finalCode = conn?.status === "final" ? conn.closeCode : null;
  useEffect(() => {
    if (!conn || conn.status !== "final" || !target || !device) return;
    const k = simKey(target.id, device.udid);
    if (conn.closeCode === SIM_CLOSE.ended || conn.ended) {
      if (stoppingHere.has(k) || conn.ended?.reason === "off") {
        stoppingHere.delete(k);
        markEnded(target.id, device.udid, null);
      } else
        markEnded(target.id, device.udid, {
          reason: conn.ended?.reason ?? "stopped",
          text: finalText(conn, device.name, target.name),
        });
    }
    if (
      conn.closeCode === SIM_CLOSE.ended ||
      conn.closeCode === SIM_CLOSE.gone
    ) {
      void queryClient.invalidateQueries({
        queryKey: simKeys.devices(target.id),
      });
      if (conn.ended?.reason === "off")
        void queryClient.invalidateQueries({ queryKey: simKeys.all });
    }
    // Only when it turns final (conn is a fresh object on every change)
  }, [finalCode]);

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: simKeys.all });

  const onAction = async (a: Exclude<PanelAction, null>) => {
    if (a === "settings") return openSettings("machines");
    if (a === "labs") return openSettings("labs");
    if (a === "reprove") {
      await reprove().catch(() => {});
      return refresh();
    }
    if (a === "check" && place) {
      setChecking(true);
      try {
        await simCheck(place);
      } catch {
        toast.error(`Couldn't check ${place.name}`);
      }
      setChecking(false);
    }
    refresh();
  };

  const pick = async (d: SimDevice) => {
    if (!target) return;
    setSimDevice(target.id, d.udid);
    markEnded(target.id, d.udid, null);
    setStartNote(target.id, null);
    if (d.state === "booted" || d.state === "booting" || !place) return;
    markStarting(target.id, d.udid, true);
    try {
      await simStart(place, d.udid, client);
    } catch (e) {
      markStarting(target.id, d.udid, false);
      const err = e instanceof SimError ? e : null;
      if (err?.error === "most" && err.text) setStartNote(target.id, err.text);
      else toast.error(err?.text ?? `Couldn't start ${d.name}`);
    }
    void queryClient.invalidateQueries({
      queryKey: simKeys.devices(target.id),
    });
  };

  const s = conn?.state ?? null;
  const live_ = !!conn && conn.status === "open" && !!s?.live;
  const canTouch = live_ && !!s?.input.touch;
  const canKeys = live_ && !!s && (s.input.keys || s.input.text);
  const deviceButtons = s?.input.buttons ?? [];
  const setPose = (name: (typeof POSES)[number]["name"]) => {
    if (!device || !live) return;
    if (live.conn.send({ t: "button", name }))
      setPoses((was) => ({ ...was, [device.udid]: name }));
  };

  const takeShot = async () => {
    if (!place || !device) return;
    setShooting(true);
    try {
      const got = await simScreenshot(place, device.udid);
      if (screenshotWay({ native, mac }) === "download") {
        downloadBlob(got.blob, got.name);
        toast.success("Screenshot saved");
      } else setShot(got);
    } catch (e) {
      toast.error(
        e instanceof SimError && e.status === 429
          ? "One screenshot at a time. Try again in a moment."
          : `Couldn't take a screenshot of ${device.name}`
      );
    }
    setShooting(false);
  };

  const stop = async () => {
    if (!place || !device || !target) return;
    const k = simKey(target.id, device.udid);
    stoppingHere.add(k);
    setStopping(true);
    try {
      await simStop(place, device.udid, client, !device.startedByAgentOS);
      toast(`${device.name} shut down`);
    } catch (e) {
      stoppingHere.delete(k);
      toast.error(
        e instanceof SimError && e.text
          ? e.text
          : `Couldn't shut down ${device.name}`
      );
    }
    setStopping(false);
    void queryClient.invalidateQueries({
      queryKey: simKeys.devices(target.id),
    });
  };

  // Record a clip of the picture shown here (the owner's page only)
  const turnRef = useRef(0);
  const recorder = useSimRecorder({
    live,
    device: showLive ? device : null,
    machine: target?.name ?? "",
    turn: turnRef,
  });
  const clipCount = useClipCount(showLive ? (device?.udid ?? null) : null);
  const [clipsOpen, setClipsOpen] = useState(false);

  // Another simulator: the question about the last one goes
  const askUdid = device?.udid ?? null;
  useEffect(() => setAskOff(false), [askUdid]);

  const held = !!live && heldLive === live;
  const togglePause = () => {
    if (!live) return;
    if (held) {
      setHeldLive(null);
      live.conn.release();
    } else {
      setHeldLive(live);
      live.conn.hold();
    }
  };

  const onPref = (p: SimPref) => {
    setSimPref(p);
    live?.conn.send({ t: "pref", pref: p });
  };

  const onUnmappable = () => {
    setTypingNote(true);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTypingNote(false), 6000);
  };

  // ---- the header ----
  const page = variant === "page";
  const compact = variant !== "page";
  const chip = showLive ? chipFor(conn) : null;
  // On touch, one short line: the name and the Mac
  const deviceText = device
    ? touchUi
      ? `${device.name} · ${target!.name}`
      : page
        ? `${device.name} on ${target!.name} · ${device.runtime}`
        : `${device.name}, ${device.runtime}, on ${target!.name}`
    : target
      ? `iOS Simulator on ${target.name}`
      : "iOS Simulator";
  const picker = (
    <DevicePicker
      text={deviceText}
      devices={place ? devices : []}
      selected={device?.udid ?? null}
      targets={targets}
      targetId={target?.id ?? null}
      onPick={(d) => void pick(d)}
      onTarget={(id) => setSimTarget(id)}
      touch={touchUi}
      wrap={variant === "dock" && !touchUi}
      className={cn(
        page && touchUi
          ? "text-foreground text-[15px] font-medium"
          : page
            ? "text-muted-foreground text-[14px]"
            : "text-foreground/80 nx-desk:text-[length:var(--nx-fs-sm)] text-[14px]"
      )}
    />
  );

  const back = page && layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className={cn(
        "text-muted-foreground active:bg-accent -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full",
        !touchUi && "-mb-2"
      )}
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  // On touch the page has no big title: Back, the picker and Live, one line
  const header =
    page && touchUi ? (
      <header className="flex min-h-[44px] min-w-0 flex-none items-center gap-2">
        {back}
        <div className="flex min-w-0 flex-1">{picker}</div>
        {chip && <LiveChip {...chip} />}
      </header>
    ) : page ? (
      <header className="flex min-w-0 flex-none items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="t-large">Simulator</h1>
          <div className="flex min-h-[24px] min-w-0">{picker}</div>
        </div>
        {chip && (
          <div className="pb-1">
            <LiveChip {...chip} />
          </div>
        )}
      </header>
    ) : (
      <header className="flex min-h-[34px] min-w-0 flex-none items-center gap-2">
        {chip && <LiveChip {...chip} />}
        <div className="flex min-w-0 flex-1">{picker}</div>
        {onClose && (
          <PanelClose
            label="Simulator"
            onClose={onClose}
            className={
              touchUi
                ? "h-[40px] w-[40px]"
                : "nx-touch:h-[40px] nx-touch:w-[40px] pointer-coarse:h-[40px] pointer-coarse:w-[40px]"
            }
          />
        )}
      </header>
    );

  // ---- the body ----
  let body: ReactNode;
  if (state.kind === "loading")
    body = (
      <div
        aria-busy
        aria-label="Loading the simulator"
        className="flex min-h-0 flex-1 items-center justify-center py-6"
      >
        <ShimmeringLoader className="aspect-[402/874] h-full max-h-[420px] rounded-[28px]" />
      </div>
    );
  else if (state.kind === "message")
    body = (
      <SimMessage
        id={state.id}
        heading={state.heading}
        line={state.line}
        action={state.action}
        busy={state.busy}
        onAction={(a) => void onAction(a)}
        actionBusy={checking}
      />
    );
  else if (state.kind === "start")
    body = (
      <StartState
        heading={state.heading}
        line={state.line}
        note={state.note}
        choice={startChoice(devices, target ? snap.device[target.id] : null)}
        devices={devices}
        starting={anyStarting}
        onPick={(d) => void pick(d)}
      />
    );
  else if (!live || !liveSnap || !device || !target)
    body = <div className="min-h-0 flex-1" />;
  else {
    const c = liveSnap.conn;
    const notice = s?.notice ?? null;
    const noticeAction =
      notice?.code === "lost"
        ? {
            label: "Try live again",
            onClick: () => live.conn.send({ t: "retry" }),
          }
        : notice?.code === "busy"
          ? {
              label: "Try again",
              onClick: () => live.conn.send({ t: "retry" }),
            }
          : null;
    const overlay =
      c.status === "lost" || c.status === "final" ? (
        <div
          role="alert"
          className="bg-card/95 border-border flex max-w-[300px] flex-col items-center gap-3 rounded-2xl border px-4 py-4 text-center shadow-lg"
        >
          <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">
            {c.status === "lost"
              ? PAGE_TEXT.lost(target.name)
              : finalText(c, device.name, target.name)}
          </p>
          <StateButton
            primary
            onClick={() => {
              if (c.closeCode === SIM_CLOSE.forbidden)
                void reprove().finally(() => live.conn.retry());
              else live.conn.retry();
            }}
          >
            Try again
          </StateButton>
        </div>
      ) : null;
    const turn = effectiveTurn(turns[device.udid], s?.turn);
    turnRef.current = turn;
    const recordTool: SimTool | null = recorder.canRecord
      ? {
          id: recorder.recording ? "record-stop" : "record",
          label: recorder.recording ? CLIP_WORDS.stop : CLIP_WORDS.record,
          icon: recorder.recording ? Square : Circle,
          pressed: touchUi ? undefined : recorder.recording,
          busy: recorder.saving,
          disabled:
            !recorder.recording && (!liveSnap.drawn || c.status !== "open"),
          onClick: recorder.recording ? recorder.stop : recorder.start,
        }
      : null;
    const clipsTool: SimTool | null =
      clipCount > 0
        ? {
            id: "clips",
            label: `${CLIP_WORDS.clips} (${clipCount})`,
            icon: Film,
            onClick: () => setClipsOpen(true),
          }
        : null;
    const shutDown = () =>
      device.startedByAgentOS ? void stop() : setAskOff(true);
    const pausedBox =
      held && c.status === "paused" ? (
        <div
          role="status"
          className="bg-popover text-popover-foreground flex max-w-[300px] flex-col items-center gap-2.5 rounded-xl border px-4 py-3 text-center shadow-lg"
        >
          <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">
            {PAGE_TEXT.pausedByYou(device.name)}
          </p>
          <StateButton primary onClick={togglePause}>
            Resume
          </StateButton>
        </div>
      ) : null;
    const press = (name: "home" | "lock") =>
      live.conn.send({ t: "button", name });
    const viewTools: SimTool[][] = [
      [
        {
          id: "smaller",
          label: "Smaller",
          icon: ZoomOut,
          disabled: zoom >= SIM_ZOOMS.length - 1,
          onClick: () => setZoom((z) => Math.min(SIM_ZOOMS.length - 1, z + 1)),
        },
        {
          id: "fit",
          label: "Fit the panel",
          icon: Scan,
          disabled: zoom === 0,
          onClick: () => setZoom(0),
        },
        {
          id: "larger",
          label: "Larger",
          icon: ZoomIn,
          disabled: zoom === 0,
          onClick: () => setZoom((z) => Math.max(0, z - 1)),
        },
      ],
      [
        {
          id: "rotate",
          label: "Turn the picture",
          icon: RotateCwSquare,
          onClick: () => turnPicture(device.udid),
        },
      ],
      [
        {
          id: held ? "resume" : "pause",
          label: held ? "Resume" : "Pause the picture",
          icon: held ? Play : Pause,
          pressed: held,
          disabled: c.status === "final" || c.status === "lost",
          onClick: togglePause,
        },
        {
          id: "stop",
          label: "Shut down",
          icon: Power,
          danger: true,
          busy: stopping,
          onClick: shutDown,
        },
      ],
    ];
    const deviceTools: SimTool[][] = [
      [
        ...(deviceButtons.includes("home")
          ? [
              {
                id: "home",
                label: "Home",
                icon: House,
                disabled: !canTouch,
                onClick: () => press("home"),
              },
            ]
          : []),
        ...(deviceButtons.includes("lock")
          ? [
              {
                id: "lock",
                label: "Lock",
                icon: Lock,
                disabled: !canTouch,
                onClick: () => press("lock"),
              },
            ]
          : []),
      ],
      [
        {
          id: "screenshot",
          label: "Screenshot",
          icon: Camera,
          busy: shooting,
          onClick: () => void takeShot(),
        },
        ...(recordTool ? [recordTool] : []),
        ...(clipsTool ? [clipsTool] : []),
      ],
      (["rotate-left", "rotate-right"] as const)
        .filter((b) => deviceButtons.includes(b))
        .map((b) => ({
          id: b,
          label: b === "rotate-left" ? "Rotate left" : "Rotate right",
          icon: b === "rotate-left" ? RotateCcw : RotateCw,
          disabled: !canTouch,
          onClick: () => live.conn.send({ t: "button", name: b }),
        })),
      POSES.filter((x) => deviceButtons.includes(x.name)).map((x) => ({
        id: x.name,
        label: x.label,
        icon: x.icon,
        disabled: !canTouch,
        pressed: poses[device.udid] === x.name,
        onClick: () => setPose(x.name),
      })),
    ];
    // Touch: one row of icons under the picture, the rest under More
    const poseTool = (x: (typeof POSES)[number]): SimTool => ({
      id: x.name,
      label: x.short,
      icon: x.icon,
      disabled: !canTouch,
      pressed: poses[device.udid] === x.name,
      onClick: () => setPose(x.name),
    });
    const rowTools: Partial<Record<Exclude<TouchRowId, "more">, SimTool>> = {
      home: {
        id: "home",
        label: "Home",
        icon: House,
        disabled: !canTouch,
        onClick: () => press("home"),
      },
      keyboard: {
        id: "keyboard",
        label: "Keyboard",
        icon: Keyboard,
        disabled: !canKeys,
        onClick: () => keyboardRef.current?.focus({ preventScroll: true }),
      },
      screenshot: {
        id: "screenshot",
        label: "Screenshot",
        icon: Camera,
        busy: shooting,
        onClick: () => void takeShot(),
      },
    };
    for (const x of POSES) rowTools[x.name] = poseTool(x);
    const moreTools: Partial<Record<TouchMoreId, SimTool>> = {
      lock: {
        id: "lock",
        label: "Lock",
        icon: Lock,
        disabled: !canTouch,
        onClick: () => press("lock"),
      },
      "rotate-left": {
        id: "rotate-left",
        label: "Rotate left",
        icon: RotateCcw,
        disabled: !canTouch,
        onClick: () => live.conn.send({ t: "button", name: "rotate-left" }),
      },
      "rotate-right": {
        id: "rotate-right",
        label: "Rotate right",
        icon: RotateCw,
        disabled: !canTouch,
        onClick: () => live.conn.send({ t: "button", name: "rotate-right" }),
      },
      turn: {
        id: "rotate",
        label: "Turn the picture",
        icon: RotateCwSquare,
        onClick: () => turnPicture(device.udid),
      },
      pause: {
        id: held ? "resume" : "pause",
        label: held ? "Resume" : "Pause",
        icon: held ? Play : Pause,
        disabled: c.status === "final" || c.status === "lost",
        onClick: togglePause,
      },
      stop: {
        id: "stop",
        label: "Shut down",
        icon: Power,
        danger: true,
        busy: stopping,
        onClick: shutDown,
      },
    };
    for (const x of POSES) moreTools[x.name] = poseTool(x);
    if (recordTool) moreTools.record = recordTool;
    if (clipsTool) moreTools.clips = clipsTool;
    // Nothing to measure once it has ended or is lost: the box says so
    const measured = c.status !== "final" && c.status !== "lost" && !held;
    const quality = c.status === "open" ? (s?.quality ?? null) : null;
    // Busy: the notice says it all, no bar under it. Away from the Mac,
    // who was driving is old news: the bar keeps its room, empty
    const driver =
      notice?.code === "busy" || touchUi ? null : (
        <DriverBar
          driver={s?.driver ?? null}
          lookOnly={lookOnly(s)}
          className={c.status === "open" ? undefined : "invisible"}
          onDrive={(action) => live.conn.send({ t: "drive", action })}
        />
      );
    body = (
      <>
        {page && driver}
        {/* Touch: a slim line above the picture, never on it (the device's
            status bar stays in view) */}
        {touchUi && notice?.code !== "busy" && (
          <div className="flex min-w-0 flex-none justify-center">
            <DriverChip
              driver={s?.driver ?? null}
              lookOnly={lookOnly(s)}
              hidden={c.status !== "open"}
              onDrive={(action) => live.conn.send({ t: "drive", action })}
            />
          </div>
        )}
        {notice && !transient(notice.code) && (
          <NoticeLine notice={notice} action={noticeAction} />
        )}
        {!touchUi && (
          <SimIconBar
            groups={viewTools}
            label="Simulator view"
            narrow={compact}
          />
        )}
        <SimViewer
          live={live}
          snap={liveSnap}
          deviceName={device.name}
          macName={target.name}
          touchOn={canTouch}
          keysOn={canKeys}
          buttons={deviceButtons}
          mac={cmdKey}
          keyboardRef={keyboardRef}
          onUnmappable={onUnmappable}
          turn={turn}
          fold={poses[device.udid] === "pose-book"}
          zoom={SIM_ZOOMS[zoom]}
          overlay={overlay ?? pausedBox}
          banner={
            typingNote || notice?.code === "typing_unmappable" ? (
              <NoticeLine
                notice={{ code: "local", text: SIM_TEXT.typingUnmappable }}
              />
            ) : notice && transient(notice.code) ? (
              <NoticeLine notice={notice} />
            ) : null
          }
        />
        {!page && driver}
        {recorder.recording && (
          <SimRecordingLine
            ms={recorder.ms}
            onStop={recorder.stop}
            touch={touchUi}
          />
        )}
        {askOff ? (
          <div
            role="alertdialog"
            aria-label={`Shut down ${device.name}?`}
            data-sim-ask-off=""
            className="flex flex-none flex-wrap items-center justify-center gap-x-3 gap-y-2 text-center"
          >
            <p className="text-[13px] [overflow-wrap:anywhere]">
              {PAGE_TEXT.askShutDown(device.name, target.name)}
            </p>
            <span className="flex gap-2">
              <StateButton onClick={() => setAskOff(false)}>Cancel</StateButton>
              <StateButton
                primary
                onClick={() => {
                  setAskOff(false);
                  void stop();
                }}
              >
                Shut down
              </StateButton>
            </span>
          </div>
        ) : touchUi ? (
          <SimTouchRow
            buttons={deviceButtons}
            keyboard={isTouch && !!s?.input.text}
            tools={rowTools}
            more={moreTools}
            anchored={anchorMenus}
            slow={measured && !!quality?.slow}
            quality={
              measured ? (
                <QualityMenuRow
                  quality={quality}
                  pref={snap.pref}
                  onPref={onPref}
                  jpeg={liveSnap.jpeg}
                  inline={anchorMenus}
                />
              ) : null
            }
          />
        ) : (
          <SimIconBar
            groups={deviceTools}
            label="Simulator buttons"
            narrow={compact}
          />
        )}
        {!touchUi && measured && (
          <QualityLine
            quality={quality}
            pref={snap.pref}
            onPref={onPref}
            jpeg={liveSnap.jpeg}
            keyboard={!isTouch}
            mac={cmdKey}
            home={deviceButtons.includes("home")}
          />
        )}
      </>
    );
  }

  return (
    <div
      data-sim-panel={variant}
      data-sim-target={target?.id}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden",
        page
          ? cn(
              // On touch the page's layer already keeps clear of the home
              // indicator: the picture takes the rest
              touchUi
                ? "gap-2 pb-2"
                : "gap-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]",
              pagePad(mode)
            )
          : variant === "beside"
            ? "gap-2.5 pt-3 pr-4 pb-3 pl-6"
            : "gap-2.5 px-3.5 pt-2.5 pb-2"
      )}
    >
      {!touchUi && back}
      {header}
      <SimChatAsks session={session} />
      {body}
      {device && clipsOpen && (
        <SimClipsDialog
          open={clipsOpen}
          onClose={() => setClipsOpen(false)}
          device={device}
          native={native}
          mac={mac}
        />
      )}
      <ScreenshotSheet
        shot={shot}
        native={native}
        mac={mac}
        onClose={() => setShot(null)}
      />
    </div>
  );
}
