"use client";

import type { ReactNode } from "react";
import {
  Bot,
  Camera,
  Check,
  Circle,
  Hand,
  House,
  Keyboard,
  Lock,
  Pause,
  Play,
  RotateCw,
  Square,
  TriangleAlert,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PAGE_TEXT, qualityLine, type ChipTone } from "@/lib/sim/client/view";
import { driverParts } from "@/lib/sim/client/chat-view";
import {
  SIM_TEXT,
  type DriverView,
  type QualityView,
  type SimNotice,
  type SimPref,
} from "@/lib/sim/protocol";
import { cn } from "@/lib/utils";

const TONE: Record<ChipTone, string> = {
  ok: "bg-nx-ok-bg text-nx-ok",
  warn: "bg-nx-warn-bg text-nx-warn",
  run: "bg-nx-run-bg text-nx-run",
  q: "bg-foreground/10 text-muted-foreground",
};

/** "Live", "Still picture", "Reconnecting": a dot and the word, never colour alone */
export function LiveChip({ label, tone }: { label: string; tone: ChipTone }) {
  return (
    <span
      data-sim-chip={label}
      role="status"
      className={cn(
        "nx-desk:h-[22px] nx-desk:text-[length:var(--nx-fs-xs)] inline-flex h-[26px] flex-none items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium whitespace-nowrap",
        TONE[tone]
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-1.5 w-1.5 flex-none rounded-full bg-current",
          tone === "ok" && "animate-pulse motion-reduce:animate-none"
        )}
      />
      {label}
    </span>
  );
}

/**
 * Who is driving: the machine's words, a hand when it is you or your device.
 * While a chat drives, Take over; while you drive and a chat waits, Hand
 * back (only when the Mac's state offers it, so an older Mac never gets
 * the message)
 */
export function DriverBar({
  driver,
  lookOnly,
  className,
  onDrive,
}: {
  driver: DriverView | null;
  lookOnly: boolean;
  className?: string;
  onDrive?: (act: "take" | "give") => void;
}) {
  const owner = driver?.kind === "owner";
  const parts = driverParts(driver, lookOnly ? SIM_TEXT.lookOnlyBar : null);
  const label = parts.strong;
  const hint = parts.rest;
  const action = onDrive ? parts.action : null;
  // A chat drives: the bar is tinted and names it with a robot, as the mock
  const chatDrives = driver?.kind === "chat" && !lookOnly;
  const Icon = owner ? Hand : chatDrives ? Bot : Circle;
  return (
    <div
      data-sim-driver={driver?.kind ?? "none"}
      aria-live="polite"
      title={hint ? `${label} · ${hint}` : label}
      // One line at one height in every state: a change of driver never
      // resizes the picture under a finger
      className={cn(
        "nx-desk:h-[34px] nx-desk:rounded-[9px] nx-desk:text-[length:var(--nx-fs-sm)] flex h-[40px] min-w-0 flex-none items-center gap-2 rounded-2xl border px-3 text-[14px]",
        chatDrives ? "bg-nx-acbg border-primary/40" : "bg-card border-border",
        className
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "h-4 w-4 flex-none",
          (owner && driver?.you) || chatDrives
            ? "text-nx-ac2"
            : "text-muted-foreground"
        )}
      />
      {action || parts.twoLines ? (
        // A chat's states: two short lines, so the name and what it means
        // both show in the dock's narrow column
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <Named
            className="font-semibold"
            text={label}
            named={parts.strongNamed}
          />
          {hint && (
            <Named
              className="text-muted-foreground nx-desk:text-[11.5px] text-[12.5px]"
              text={hint}
              named={parts.restNamed}
            />
          )}
        </span>
      ) : (
        <span className="min-w-0 truncate">
          <span className="font-semibold">{label}</span>
          {hint && <span className="text-muted-foreground"> · {hint}</span>}
        </span>
      )}
      {action && (
        <button
          type="button"
          data-sim-drive={action.act}
          onClick={() => onDrive?.(action.act)}
          className={cn(
            // 28px drawn in a bar of fixed height; the touch area reaches
            // 40px so the bar never grows under a finger
            "nx-desk:h-[26px] nx-desk:px-2.5 relative ml-auto h-[30px] flex-none rounded-full px-3 text-[13px] font-medium whitespace-nowrap after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-['']",
            action.act === "take"
              ? "bg-primary text-primary-foreground"
              : "bg-secondary text-foreground hover:bg-accent"
          )}
        >
          {action.act === "take" && (
            <Hand
              aria-hidden
              className="mr-1 hidden h-3.5 w-3.5 align-[-2px] pointer-coarse:inline"
            />
          )}
          {action.label}
        </button>
      )}
    </div>
  );
}

/**
 * One line of the driver bar: a chat's long name gives way first, so "is
 * driving" or "waits" always shows
 */
function Named({
  text,
  named,
  className,
}: {
  text: string;
  named?: { name: string; tail: string };
  className?: string;
}) {
  if (!named) return <span className={cn("truncate", className)}>{text}</span>;
  return (
    <span className={cn("flex min-w-0", className)}>
      <span className="min-w-0 truncate">{named.name}</span>
      <span className="flex-none whitespace-pre">{named.tail}</span>
    </span>
  );
}

export interface SimButton {
  id:
    | "home"
    | "lock"
    | "rotate"
    | "screenshot"
    | "stop"
    | "keyboard"
    | "pause"
    | "resume"
    | "pose-closed"
    | "pose-book"
    | "pose-open";
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

type IconProps = { className?: string; "aria-hidden"?: boolean };

function PoseIcon({ children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {children}
    </svg>
  );
}

/** A foldable's poses, drawn the way Xcode's Device Hub draws them */
export function PoseClosedIcon(props: IconProps) {
  return (
    <PoseIcon {...props}>
      <rect x="8" y="4" width="8" height="16" rx="2" />
    </PoseIcon>
  );
}

/** Half open: the two halves at an angle, seen from above */
export function PoseBookIcon(props: IconProps) {
  return (
    <PoseIcon {...props}>
      <path d="M12 7 4 5v13l8 2 8-2V5l-8 2Z" />
      <path d="M12 7v13" />
    </PoseIcon>
  );
}

export function PoseOpenIcon(props: IconProps) {
  return (
    <PoseIcon {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
    </PoseIcon>
  );
}

const ICONS = {
  home: House,
  lock: Lock,
  rotate: RotateCw,
  screenshot: Camera,
  stop: Square,
  keyboard: Keyboard,
  pause: Pause,
  resume: Play,
  "pose-closed": PoseClosedIcon,
  "pose-book": PoseBookIcon,
  "pose-open": PoseOpenIcon,
};

/** One icon button of a mouse bar: its name is its tooltip */
export interface SimTool {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  /** A switch that is on */
  pressed?: boolean;
  danger?: boolean;
}

/**
 * A row of icon buttons in rounded groups, for a mouse: the simulator's
 * view tools above the picture and the device's own buttons under it
 */
export function SimIconBar({
  groups,
  label,
  narrow,
}: {
  groups: SimTool[][];
  label: string;
  /** The dock's narrow column */
  narrow: boolean;
}) {
  const shown = groups.filter((g) => g.length > 0);
  if (shown.length === 0) return null;
  return (
    <div
      role="toolbar"
      aria-label={label}
      data-sim-bar={label}
      className={cn(
        "flex flex-none flex-wrap items-center justify-center",
        narrow ? "gap-1.5" : "gap-2"
      )}
    >
      {shown.map((g) => (
        <div
          key={g[0].id}
          className="border-border bg-card flex items-center rounded-full border p-[3px]"
        >
          {g.map((b) => (
            <button
              key={b.id}
              type="button"
              data-sim-button={b.id}
              aria-label={b.label}
              aria-pressed={b.pressed === undefined ? undefined : b.pressed}
              title={b.label}
              disabled={b.disabled || b.busy}
              onClick={b.onClick}
              className={cn(
                "grid h-[30px] place-items-center rounded-full disabled:opacity-40",
                narrow ? "w-[31px]" : "w-[34px]",
                b.pressed
                  ? "bg-secondary text-foreground"
                  : b.danger
                    ? "text-nx-bad enabled:hover:bg-secondary"
                    : "text-foreground/80 enabled:hover:bg-secondary enabled:hover:text-foreground",
                b.busy && "animate-pulse motion-reduce:animate-none"
              )}
            >
              <b.icon aria-hidden className="h-[17px] w-[17px]" />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Home, Lock, Screenshot, Stop and (on touch) Keyboard: an icon and its word */
export function SimButtons({
  buttons,
  touch,
  compact,
}: {
  buttons: SimButton[];
  /** Touch sizes (40px) */
  touch: boolean;
  /** The dock's narrow column: icons over small words */
  compact: boolean;
}) {
  return (
    <div
      role="toolbar"
      aria-label="Simulator buttons"
      className={cn(
        "flex flex-none flex-wrap items-start justify-center",
        compact ? "gap-1" : "gap-x-2 gap-y-1"
      )}
    >
      {buttons.map((b) => {
        const Icon = ICONS[b.id];
        const danger = b.id === "stop";
        return (
          <button
            key={b.id}
            type="button"
            data-sim-button={b.id}
            aria-label={b.label}
            title={b.label}
            disabled={b.disabled || b.busy}
            // The keyboard opens only when the field is focused inside the tap
            onPointerDown={
              b.id === "keyboard" ? (e) => e.preventDefault() : undefined
            }
            onClick={b.onClick}
            className={cn(
              "group flex min-w-0 flex-col items-center gap-1 rounded-lg disabled:opacity-45",
              compact ? "min-h-[48px] flex-1 px-1 py-1" : "w-[68px]",
              danger ? "text-nx-bad" : "text-foreground/80",
              compact && "hover:bg-secondary"
            )}
          >
            {compact ? (
              <Icon aria-hidden className="h-[18px] w-[18px]" />
            ) : (
              <span
                className={cn(
                  "grid place-items-center rounded-full border",
                  touch ? "h-11 w-11" : "h-[38px] w-[38px]",
                  danger
                    ? "border-nx-bad/40"
                    : "border-border bg-card group-hover:bg-secondary"
                )}
              >
                <Icon aria-hidden className="h-[18px] w-[18px]" />
              </span>
            )}
            <span
              className={cn(
                "max-w-full truncate",
                compact ? "text-[11px]" : "text-[12px]"
              )}
            >
              {b.busy ? `${b.label}…` : b.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const PREFS: { value: SimPref; label: string; line: string }[] = [
  { value: "auto", label: "Auto", line: "Sharpest your connection allows" },
  {
    value: "sharp",
    label: "Sharp",
    line: "Full size. Can be less smooth on a slow connection",
  },
  { value: "saver", label: "Data saver", line: "Small and light on data" },
];

/** "Sharp · 42 fps · 38 ms": a button for the Picture menu; slow in words */
export function QualityLine({
  quality,
  pref,
  onPref,
  jpeg,
  keyboard,
  mac,
  home,
}: {
  quality: QualityView | null;
  pref: SimPref;
  onPref: (p: SimPref) => void;
  /** This page shows the lighter picture */
  jpeg: boolean;
  keyboard: boolean;
  mac: boolean;
  home: boolean;
}) {
  const q = qualityLine(quality, { keyboard, mac, home });
  // The second line: what is wrong when something is, else the shortcut
  const second = q.note ?? q.hint.replace(/^ · /, "");
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-sim-quality={q.slow ? "slow" : q.note ? "lowered" : "ok"}
          aria-label={`Picture: ${q.text}${q.note ? `. ${q.note}` : ""}. Change the picture`}
          className={cn(
            // Two lines, always: the picture above must never move when
            // "Slow connection" comes and goes under a finger
            "hover:bg-secondary nx-desk:h-[38px] nx-desk:text-[length:var(--nx-fs-xs)] flex h-[44px] w-full min-w-0 flex-none flex-col items-start justify-center rounded-lg px-2 text-left text-[12.5px] leading-[1.35] tabular-nums",
            q.slow ? "text-nx-warn" : "text-muted-foreground"
          )}
        >
          <span className="flex max-w-full min-w-0 items-center gap-x-1.5">
            {q.slow && (
              <TriangleAlert aria-hidden className="h-3.5 w-3.5 flex-none" />
            )}
            <span className="truncate">{q.text}</span>
          </span>
          <span
            data-sim-quality-second
            title={second || undefined}
            className={cn("max-w-full truncate", q.note && "font-medium")}
          >
            {second || "\u00a0"}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={8}
        className="min-w-[260px]"
      >
        <DropdownMenuLabel>Picture</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={pref}
          onValueChange={(v) => onPref(v as SimPref)}
        >
          {PREFS.map((p) => (
            <DropdownMenuRadioItem key={p.value} value={p.value}>
              <span className="flex flex-col">
                <span>{p.label}</span>
                <span className="text-muted-foreground text-[12px]">
                  {p.line}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {jpeg && (
          <p className="text-muted-foreground px-2 pt-1 pb-1.5 text-[12px]">
            {PAGE_TEXT.jpegNote}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The machine's notice over the picture, with its one action */
export function NoticeLine({
  notice,
  action,
}: {
  notice: SimNotice | { code: "local"; text: string };
  action?: { label: string; onClick: () => void } | null;
}) {
  const warn =
    notice.code === "lost" ||
    notice.code === "busy" ||
    notice.code === "failed" ||
    notice.code === "look_only" ||
    notice.code === "input_failed";
  return (
    <div
      role="status"
      data-sim-notice={notice.code}
      className={cn(
        "nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 flex-none flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 text-[13.5px]",
        warn ? "bg-nx-warn-bg text-foreground" : "bg-secondary text-foreground"
      )}
    >
      {warn && (
        <TriangleAlert aria-hidden className="text-nx-warn h-4 w-4 flex-none" />
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {notice.text}
      </span>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] h-[38px] flex-none px-3 text-[13px]"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** A tick or a cross, and the words: a check in Settings */
export function CheckRow({
  ok,
  title,
  detail,
}: {
  ok: boolean;
  title: string;
  detail?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-start gap-2.5 py-1.5">
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid h-[18px] w-[18px] flex-none place-items-center rounded-full",
          ok ? "bg-nx-ok-bg text-nx-ok" : "bg-nx-bad-bg text-nx-bad"
        )}
      >
        {ok ? (
          <Check className="h-3 w-3" strokeWidth={3} />
        ) : (
          <span className="text-[11px] leading-none font-bold">×</span>
        )}
      </span>
      <span className="min-w-0">
        <span className="sr-only">{ok ? "Done: " : "Missing: "}</span>
        <span className="block text-[15px]">{title}</span>
        {detail && (
          <span className="text-muted-foreground block text-[13px] [overflow-wrap:anywhere]">
            {detail}
          </span>
        )}
      </span>
    </li>
  );
}
