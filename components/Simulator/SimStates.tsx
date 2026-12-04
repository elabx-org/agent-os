"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import { ChevronDown, LoaderCircle, Smartphone } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { pickerGroups } from "@/lib/sim/client/picker";
import { byRuntime, type PanelAction } from "@/lib/sim/client/view";
import type { SimDevice, SimTarget } from "@/lib/sim/protocol";
import { cn } from "@/lib/utils";
import { mobileNavStore } from "@/stores/mobileNav";

const ACTION_LABEL: Record<Exclude<PanelAction, null | "start">, string> = {
  settings: "Open Settings",
  labs: "Open Labs",
  check: "Check again",
  retry: "Try again",
  reprove: "Check",
};

/**
 * A touch menu's sheet clear of the closed Duo's control column. In the
 * app, globals.css stops sheets at the column (right: the safe area) and in
 * Book at the fold (left), but the sheet's full width would win over both;
 * the web column gives its width (as SwitchSheet).
 */
export function useSheetInset(): {
  sheetClassName: string;
  sheetStyle?: CSSProperties;
} {
  const { railWidth } = useSnapshot(mobileNavStore);
  return {
    sheetClassName:
      "[html[data-native]_&]:w-auto [html[data-fold=vertical]_&]:w-auto",
    sheetStyle:
      railWidth > 0
        ? { right: railWidth, width: "auto", maxWidth: "none" }
        : undefined,
  };
}

/** A plain button for the panel's states (Runs' NoteButton) */
export function StateButton({
  onClick,
  busy,
  primary,
  children,
}: {
  onClick: () => void;
  busy?: boolean;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={cn(
        "pill nx-desk:h-[30px] nx-desk:text-[length:var(--nx-fs)] h-[40px] px-4 text-[14px] whitespace-nowrap disabled:opacity-60",
        primary ? "pill-primary" : "pill-secondary"
      )}
    >
      {children}
    </button>
  );
}

/** One state, in the middle of the panel: a heading, a line, one action */
export function SimMessage({
  id,
  heading,
  line,
  action,
  busy,
  onAction,
  actionBusy,
  children,
}: {
  id: string;
  heading: string;
  line: string;
  action: PanelAction;
  busy?: boolean;
  onAction?: (a: Exclude<PanelAction, null>) => void;
  actionBusy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      data-sim-state={id}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 py-8 text-center"
    >
      <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 flex-none place-items-center rounded-full">
        {busy ? (
          <LoaderCircle
            aria-label="Starting"
            className="h-6 w-6 animate-spin motion-reduce:animate-none"
          />
        ) : (
          <Smartphone aria-hidden className="h-6 w-6" />
        )}
      </span>
      <p
        role={busy ? "status" : undefined}
        className="nx-desk:text-[14px] max-w-[420px] text-[17px] font-semibold [overflow-wrap:anywhere]"
      >
        {heading}
      </p>
      {line && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] max-w-[420px] text-[14px] leading-relaxed">
          {line}
        </p>
      )}
      {action && action !== "start" && onAction && (
        <StateButton onClick={() => onAction(action)} busy={actionBusy}>
          {actionBusy ? "Checking" : ACTION_LABEL[action]}
        </StateButton>
      )}
      {children}
    </div>
  );
}

/**
 * The device's menu rows: by runtime, running ones to watch, others to
 * start. Simulators never used (Xcode's own, never started) wait under
 * Other devices, closed until tapped; the one shown now stays in the list.
 */
function DeviceItems({
  devices,
  selected,
  onPick,
}: {
  devices: readonly SimDevice[];
  /** The one shown now */
  selected: string | null;
  onPick: (d: SimDevice) => void;
}) {
  const [showOther, setShowOther] = useState(false);
  const { main, other } = pickerGroups(devices, selected);
  const runtimes = new Set(devices.map((d) => d.runtime)).size;
  const row = (d: SimDevice, withRuntime: boolean) => {
    const running = d.state === "booted" || d.state === "booting";
    const what = running ? "Running · Watch" : "Start";
    return (
      <DropdownMenuItem
        key={d.udid}
        data-sim-device={d.udid}
        onSelect={() => onPick(d)}
      >
        <span className="min-w-0 flex-1 truncate">{d.name}</span>
        <span className="text-muted-foreground ml-3 flex-none text-[12px]">
          {withRuntime ? `${d.runtime} · ${what}` : what}
        </span>
      </DropdownMenuItem>
    );
  };
  return (
    <>
      {byRuntime(main).map((g, i) => (
        <div key={g.runtime}>
          {i > 0 && <DropdownMenuSeparator />}
          <DropdownMenuLabel className="text-muted-foreground text-[12px] font-semibold">
            {g.runtime}
          </DropdownMenuLabel>
          {g.devices.map((d) => row(d, false))}
        </div>
      ))}
      {other.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            data-sim-other-devices={showOther ? "open" : "closed"}
            aria-expanded={showOther}
            // Opens in place: the menu stays
            onSelect={(e) => {
              e.preventDefault();
              setShowOther((v) => !v);
            }}
          >
            <span className="min-w-0 flex-1 truncate">Other devices</span>
            <span className="text-muted-foreground ml-3 flex flex-none items-center gap-1 text-[12px]">
              {other.length}
              <ChevronDown
                aria-hidden
                className={cn(
                  "h-4 w-4 transition-transform",
                  showOther && "rotate-180"
                )}
              />
            </span>
          </DropdownMenuItem>
          {showOther && other.map((d) => row(d, runtimes > 1))}
        </>
      )}
    </>
  );
}

/** Nothing running: Start the usual one, or any of them from its menu */
export function StartState({
  heading,
  line,
  note,
  choice,
  devices,
  starting,
  onPick,
}: {
  heading: string;
  line: string;
  note: string | null;
  choice: SimDevice | null;
  devices: readonly SimDevice[];
  starting: boolean;
  onPick: (d: SimDevice) => void;
}) {
  return (
    <SimMessage id="start" heading={heading} line={line} action={null}>
      {choice && (
        <div className="flex flex-none items-stretch">
          <button
            type="button"
            data-sim-start={choice.udid}
            disabled={starting}
            onClick={() => onPick(choice)}
            className="pill pill-primary nx-desk:h-[30px] nx-desk:text-[length:var(--nx-fs)] h-[40px] rounded-r-none pr-3 pl-4 text-[14px] whitespace-nowrap disabled:opacity-60"
          >
            {choice.state === "booted"
              ? `Watch ${choice.name}`
              : `Start ${choice.name}`}
          </button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Choose simulator"
                disabled={starting}
                className="pill pill-primary nx-desk:h-[30px] border-primary-foreground/25 h-[40px] w-[40px] rounded-l-none border-l px-0 disabled:opacity-60"
              >
                <ChevronDown aria-hidden className="mx-auto h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[240px]">
              <DeviceItems
                devices={devices}
                selected={choice.udid}
                onPick={onPick}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {note && (
        <p
          role="alert"
          className="text-nx-warn nx-desk:text-[length:var(--nx-fs-sm)] max-w-[420px] text-[13.5px]"
        >
          {note}
        </p>
      )}
    </SimMessage>
  );
}

/** The device's name as a menu: other simulators on this Mac, other Macs */
export function DevicePicker({
  text,
  devices,
  targets,
  targetId,
  onPick,
  onTarget,
  className,
  touch = false,
  wrap = false,
  selected = null,
}: {
  text: string;
  devices: readonly SimDevice[];
  /** The simulator shown now: listed even if never used */
  selected?: string | null;
  targets: readonly SimTarget[];
  targetId: string | null;
  onPick: (d: SimDevice) => void;
  onTarget: (id: string) => void;
  className?: string;
  /** Touch height (40px) */
  touch?: boolean;
  /** Two lines rather than cut short (the dock's narrow header) */
  wrap?: boolean;
}) {
  const macs = targets.length > 1;
  const inset = useSheetInset();
  const words = wrap ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate";
  if (!devices.length && !macs)
    return (
      <span className={cn("min-w-0", words, className)} title={text}>
        {text}
      </span>
    );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${text}. Choose simulator`}
          title="Choose simulator"
          className={cn(
            "hover:bg-secondary -mx-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 text-left",
            // 40px on any touch screen, whatever the panel was told
            touch
              ? "min-h-[40px]"
              : "nx-touch:min-h-[40px] min-h-[32px] pointer-coarse:min-h-[40px]",
            className
          )}
        >
          <span className={cn("min-w-0", words)}>{text}</span>
          <ChevronDown
            aria-hidden
            className="text-muted-foreground h-4 w-4 flex-none"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[240px]" {...inset}>
        {macs && (
          <>
            <DropdownMenuLabel className="text-muted-foreground text-[12px] font-semibold">
              Mac
            </DropdownMenuLabel>
            {targets.map((t) => (
              <DropdownMenuItem key={t.id} onSelect={() => onTarget(t.id)}>
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                <span className="text-muted-foreground ml-3 flex-none text-[12px]">
                  {t.id === targetId
                    ? "Shown"
                    : t.state === "ready"
                      ? ""
                      : t.state === "older"
                        ? "Needs an update"
                        : "Offline"}
                </span>
              </DropdownMenuItem>
            ))}
            {devices.length > 0 && <DropdownMenuSeparator />}
          </>
        )}
        <DeviceItems devices={devices} selected={selected} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
