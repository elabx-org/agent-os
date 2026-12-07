"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { LoaderCircle } from "lucide-react";
import type { LivePicture, LiveSnapshot } from "@/lib/sim/client/live";
import {
  TouchTracker,
  turnedRects,
  zoomRect,
  unturn,
  type PointerIn,
  type Turn,
} from "@/lib/sim/client/input";
import { RepeatGate, mapKey, splitText } from "@/lib/sim/client/keys";
import {
  RING_R,
  addMark,
  placeMark,
  ringFrames,
  trailFrames,
  type PlacedMark,
} from "@/lib/sim/client/marks";
import { PAGE_TEXT } from "@/lib/sim/client/view";
import { SIM_TEXT, type SimButton } from "@/lib/sim/protocol";
import { cn } from "@/lib/utils";

/** The device's shape before its first picture: an iPhone in points */
const FALLBACK = { w: 402, h: 874 };

/** How far each half of a half-open foldable tilts */
const FOLD_DEG = 16;

/**
 * The simulator's screen: the picture letterboxed in whatever room it has,
 * the only dark surface on the page. Touch, mouse and pen tap and swipe on
 * it; with focus, the keyboard types into it; on touch, the Keyboard button
 * opens the phone's own keyboard through a hidden field here.
 */
export function SimViewer({
  live,
  snap,
  deviceName,
  macName,
  touchOn,
  keysOn,
  buttons,
  mac,
  keyboardRef,
  onUnmappable,
  zoom = 1,
  overlay,
  fold = false,
  banner,
  turn = 0,
}: {
  /** Quarter turns clockwise the picture is shown at */
  turn?: Turn;
  live: LivePicture;
  snap: LiveSnapshot;
  deviceName: string;
  macName: string;
  touchOn: boolean;
  keysOn: boolean;
  buttons: readonly SimButton[];
  /** The person's ⌘ key is Command (a Mac) */
  mac: boolean;
  keyboardRef: RefObject<HTMLInputElement | null>;
  onUnmappable: () => void;
  /** How much of the panel the picture fills (1: all it can) */
  zoom?: number;
  /** Words over the picture (Lost, with its Try again) */
  overlay?: React.ReactNode;
  /** A foldable held half open: its crease is drawn across the picture */
  fold?: boolean;
  /** A short note over the top of the picture, without moving it */
  banner?: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const tracker = useRef(new TouchTracker());
  const raf = useRef(0);
  const repeat = useRef(new RepeatGate());
  // The focus ring only once the keyboard is in use: a touch or a click
  // focuses the picture (so keys reach it) without ringing it
  const [ring, setRing] = useState(false);
  const pointerFocus = useRef(false);

  const surfaceW = snap.size?.surfaceWidth ?? FALLBACK.w;
  const surfaceH = snap.size?.surfaceHeight ?? FALLBACK.h;
  // Turned, the canvas keeps its own shape and CSS rotates it; touches are
  // turned back, so the tracker works on the unturned box
  const rect = zoomRect(
    turnedRects(box.w, box.h, surfaceW, surfaceH, turn).canvas,
    zoom
  );
  // The two halves of a foldable held half open, copied from the picture
  const foldA = useRef<HTMLCanvasElement>(null);
  const foldB = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!fold) return;
    let id = 0;
    const copy = () => {
      id = requestAnimationFrame(copy);
      const src = canvasRef.current;
      if (!src || src.width < 2 || src.height < 2) return;
      const h = Math.floor(src.height / 2);
      [foldA.current, foldB.current].forEach((c, i) => {
        if (!c) return;
        if (c.width !== src.width || c.height !== h) {
          c.width = src.width;
          c.height = h;
        }
        c.getContext("2d", { alpha: false })?.drawImage(
          src,
          0,
          i * h,
          src.width,
          h,
          0,
          0,
          src.width,
          h
        );
      });
    };
    id = requestAnimationFrame(copy);
    return () => cancelAnimationFrame(id);
  }, [fold]);
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const turnRef = useRef(turn);
  turnRef.current = turn;
  const radius = Math.round(
    Math.min(rect.w, rect.h) * (/iPad/i.test(deviceName) ? 0.04 : 0.13)
  );

  // The box's size, as it changes
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      setBox((b) =>
        Math.round(r.width) === b.w && Math.round(r.height) === b.h
          ? b
          : { w: Math.round(r.width), h: Math.round(r.height) }
      );
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The decoder draws on this canvas while it is here
  useEffect(() => {
    live.picture.attach(canvasRef.current);
    return () => live.picture.attach(null);
  }, [live]);

  // A finger the panel loses mid-gesture is lifted; no timers stay
  useEffect(() => {
    const t = tracker.current;
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
      const up = t.release();
      if (up) live.conn.sendBinary(up);
    };
  }, [live]);

  const at = (e: PointerEvent<HTMLDivElement>): PointerIn => {
    const r = boxRef.current!.getBoundingClientRect();
    return {
      pointerId: e.pointerId,
      isPrimary: e.isPrimary,
      pointerType: e.pointerType,
      button: e.button,
      ...unturn(
        e.clientX - r.left,
        e.clientY - r.top,
        rectRef.current,
        turnRef.current
      ),
    };
  };

  const pump = () => {
    raf.current = 0;
    const m = tracker.current.flush();
    if (m) live.conn.sendBinary(m);
    if (tracker.current.active) raf.current = requestAnimationFrame(pump);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!touchOn) return;
    const bytes = tracker.current.down(at(e), rectRef.current);
    if (!bytes) return;
    e.preventDefault();
    pointerFocus.current = true;
    setRing(false);
    boxRef.current?.focus({ preventScroll: true });
    pointerFocus.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    live.conn.sendBinary(bytes);
    if (!raf.current) raf.current = requestAnimationFrame(pump);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (tracker.current.active) tracker.current.move(at(e), rectRef.current);
  };
  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const last = e.type === "pointerup" ? at(e) : undefined;
    for (const b of tracker.current.up(e, rectRef.current, last))
      live.conn.sendBinary(b);
  };

  // Typed text goes in pieces, every 50 ms; a key sent meanwhile waits
  // behind it (lib/sim/client/connection.ts type)
  const queueText = (text: string) => {
    const { pieces, dropped } = splitText(text);
    if (dropped) onUnmappable();
    live.conn.type(pieces.join(""));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The hidden field's keys type through beforeinput instead
    if (e.target !== e.currentTarget) return;
    setRing(true);
    if (!keysOn || e.nativeEvent.isComposing) return;
    // Shift+Tab leaves the picture; Tab itself goes to the simulator
    if (e.code === "Tab" && e.shiftKey) return;
    const out = mapKey(e, { mac, buttons });
    if (!out) return;
    e.preventDefault();
    e.stopPropagation();
    if (out.t === "button") {
      if (!e.repeat) live.conn.send(out);
      return;
    }
    if (!repeat.current.allow(performance.now(), e.repeat)) return;
    live.conn.send(out);
  };

  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    e.stopPropagation();
    if (!keysOn) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    queueText(text);
  };

  // The phone's keyboard, through a hidden field: what it types, never kept
  useEffect(() => {
    const input = keyboardRef.current;
    if (!input) return;
    const onBefore = (ev: Event) => {
      const e = ev as InputEvent;
      e.preventDefault();
      if (!keysOn) return;
      switch (e.inputType) {
        case "insertText":
        case "insertReplacementText":
        case "insertFromPaste":
          if (e.data) queueText(e.data);
          else if (e.dataTransfer)
            queueText(e.dataTransfer.getData("text/plain"));
          break;
        case "deleteContentBackward":
          live.conn.send({ t: "key", usage: 42, action: "press", mods: 0 });
          break;
        case "insertLineBreak":
        case "insertParagraph":
          live.conn.send({ t: "key", usage: 40, action: "press", mods: 0 });
          break;
      }
    };
    const onComposed = (ev: Event) => {
      const e = ev as CompositionEvent;
      if (keysOn && e.data) queueText(e.data);
      input.value = "";
    };
    input.addEventListener("beforeinput", onBefore);
    input.addEventListener("compositionend", onComposed);
    return () => {
      input.removeEventListener("beforeinput", onBefore);
      input.removeEventListener("compositionend", onComposed);
    };
    // queueText reads refs only
  }, [keyboardRef, live, keysOn]);

  const c = snap.conn;
  const grey =
    (c.status === "reconnecting" && c.showReconnecting) ||
    c.status === "lost" ||
    c.status === "paused" ||
    c.status === "final";
  const waiting =
    !snap.drawn && (c.status === "connecting" || c.status === "open");

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      role="application"
      aria-roledescription="simulator screen"
      aria-label={`${deviceName} screen on ${macName}. ${
        touchOn
          ? "Touch or click to drive; type to send keys."
          : SIM_TEXT.lookOnlyBar
      }`}
      data-sim-viewer=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        if (e.target === e.currentTarget) setRing(!pointerFocus.current);
      }}
      onBlur={(e) => {
        if (e.target === e.currentTarget) setRing(false);
      }}
      onPaste={onPaste}
      onContextMenu={(e) => e.preventDefault()}
      className="group relative min-h-0 flex-1 touch-none outline-none select-none [-webkit-touch-callout:none]"
      // The new look's desktop outline would ring the whole box: the ring
      // is drawn on the picture instead
      style={{ outline: "none" }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        className={cn(
          // The keyboard's ring hugs the picture, not the box around it
          "absolute bg-black transition-[filter,opacity] duration-300",
          ring && "ring-ring ring-offset-background ring-2 ring-offset-2",
          grey && "opacity-60 grayscale",
          touchOn && "cursor-pointer"
        )}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          borderRadius: radius,
          transform: turn ? `rotate(${turn * 90}deg)` : undefined,
          visibility: rect.w > 0 ? "visible" : "hidden",
          opacity: fold ? 0 : undefined,
        }}
      />
      {fold && rect.w > 0 && (
        // A foldable half open: the picture is copied onto two halves that
        // tilt about the hinge, which runs across the middle of the inner
        // screen's long side. Touches still go to the flat picture under it.
        <div
          aria-hidden
          data-sim-fold
          className="pointer-events-none absolute"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
            perspective: Math.max(rect.w, rect.h) * 2.4,
            transform: `${turn ? `rotate(${turn * 90}deg) ` : ""}scale(0.94)`,
          }}
        >
          {(["a", "b"] as const).map((which) => (
            <div
              key={which}
              className="absolute left-0 w-full overflow-hidden bg-black"
              style={{
                top: which === "a" ? 0 : "50%",
                height: "50%",
                borderRadius:
                  which === "a"
                    ? `${radius}px ${radius}px 0 0`
                    : `0 0 ${radius}px ${radius}px`,
                transformOrigin: which === "a" ? "50% 100%" : "50% 0%",
                transform: `rotateX(${which === "a" ? -FOLD_DEG : FOLD_DEG}deg)`,
              }}
            >
              <canvas
                ref={which === "a" ? foldA : foldB}
                className={cn("h-full w-full", grey && "opacity-60 grayscale")}
              />
              <div
                className="absolute inset-0"
                style={{
                  background: `linear-gradient(${which === "a" ? "to top" : "to bottom"}, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.06) 10%, rgba(0,0,0,0) 40%)`,
                }}
              />
            </div>
          ))}
        </div>
      )}
      {rect.w > 0 && (
        <ChatMarks
          live={live}
          rect={rect}
          turn={turn}
          scale={fold ? 0.94 : 1}
        />
      )}
      {(waiting ||
        (grey &&
          c.status !== "lost" &&
          c.status !== "final" &&
          !(c.status === "paused" && overlay))) && (
        <div
          className="pointer-events-none absolute inset-0 grid place-items-center"
          aria-hidden={waiting ? undefined : true}
        >
          <span className="flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-[13px] font-medium text-white">
            <LoaderCircle
              aria-hidden
              className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
            />
            {c.status === "paused"
              ? "Paused while hidden"
              : grey
                ? PAGE_TEXT.reconnecting
                : PAGE_TEXT.connecting}
          </span>
        </div>
      )}
      {overlay && (
        <div className="absolute inset-0 grid place-items-center p-4">
          {overlay}
        </div>
      )}
      {banner && (
        <div className="pointer-events-none absolute inset-x-2 top-2 flex justify-center shadow-sm">
          {banner}
        </div>
      )}
      <input
        ref={keyboardRef}
        aria-label={`Type into ${deviceName}`}
        tabIndex={-1}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        inputMode="text"
        enterKeyHint="go"
        onKeyDown={(e) => {
          // A hardware keyboard on a tablet: the same keys as the picture
          if (e.key === "Unidentified" || e.nativeEvent.isComposing) return;
          if (["Backspace", "Enter"].includes(e.key)) return;
          const out = mapKey(e, { mac, buttons });
          if (out?.t === "button") {
            e.preventDefault();
            live.conn.send(out);
          }
        }}
        onPaste={onPaste}
        className="pointer-events-none absolute bottom-0 left-0 h-px w-px opacity-0"
        style={{ fontSize: 16 }}
      />
    </div>
  );
}

/**
 * Where a chat tapped or swiped (lib/sim/client/marks.ts): a brief ring on
 * the picture, and a short trail for a swipe. Laid over the picture and
 * turned with it; it never takes a touch
 */
function ChatMarks({
  live,
  rect,
  turn,
  scale,
}: {
  live: LivePicture;
  rect: { x: number; y: number; w: number; h: number };
  turn: Turn;
  scale: number;
}) {
  const [marks, setMarks] = useState<PlacedMark[]>([]);
  const boxRef = useRef(rect);
  boxRef.current = rect;
  useEffect(() => {
    let next = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const off = live.conn.onMark((m) => {
      const placed = placeMark(m, boxRef.current, ++next);
      setMarks((list) => addMark(list, placed));
      const t = setTimeout(() => {
        timers.delete(t);
        setMarks((list) => list.filter((x) => x.id !== placed.id));
      }, placed.lifeMs + 50);
      timers.add(t);
    });
    return () => {
      off();
      for (const t of timers) clearTimeout(t);
      setMarks([]);
    };
  }, [live]);
  if (marks.length === 0) return null;
  const transform = [
    turn ? `rotate(${turn * 90}deg)` : "",
    scale !== 1 ? `scale(${scale})` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      aria-hidden
      data-sim-marks=""
      className="pointer-events-none absolute overflow-visible"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        transform: transform || undefined,
      }}
    >
      {marks.map((m) => (
        <ChatMark key={m.id} m={m} w={rect.w} h={rect.h} />
      ))}
    </div>
  );
}

const reducedMotion = () => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

function ChatMark({ m, w, h }: { m: PlacedMark; w: number; h: number }) {
  const ringRef = useRef<HTMLSpanElement>(null);
  const trailRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const reduced = reducedMotion();
    const opts = { duration: m.lifeMs, fill: "forwards" as const };
    const a = ringRef.current?.animate?.(ringFrames(m, reduced), opts);
    const b = trailRef.current?.animate?.(trailFrames(), opts);
    return () => {
      a?.cancel();
      b?.cancel();
    };
  }, [m]);
  return (
    <>
      {m.kind === "swipe" && (
        <svg
          ref={trailRef}
          data-sim-mark-trail=""
          className="absolute inset-0 overflow-visible"
          width={w}
          height={h}
        >
          <line
            x1={m.x}
            y1={m.y}
            x2={m.toX}
            y2={m.toY}
            stroke="white"
            strokeOpacity={0.85}
            strokeWidth={4}
            strokeLinecap="round"
          />
          <line
            x1={m.x}
            y1={m.y}
            x2={m.toX}
            y2={m.toY}
            className="stroke-nx-ac2"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
      )}
      <span
        ref={ringRef}
        data-sim-mark={m.kind}
        className="border-nx-ac2 absolute rounded-full border-[3px] bg-white/20 shadow-[0_0_0_2px_rgba(255,255,255,0.75)]"
        style={{
          left: -RING_R,
          top: -RING_R,
          width: RING_R * 2,
          height: RING_R * 2,
          transform: `translate(${m.toX}px, ${m.toY}px)`,
        }}
      />
    </>
  );
}
