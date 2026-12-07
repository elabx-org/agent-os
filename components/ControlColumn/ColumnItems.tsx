"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import {
  columnKindFor,
  moreItems,
  moreExtras,
  agentsMoreItem,
  type ColumnItem as Item,
  type ColumnOrder,
} from "@/lib/column-spec";
import { columnOrderStore } from "@/stores/columnOrder";
import { MORE_EVENT, runNav, type NavAction } from "@/lib/nav-actions";
import { isMacLike, shortcutKey } from "@/hooks/useViewShortcuts";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { mobileNavStore } from "@/stores/mobileNav";
import { focusStore } from "@/stores/focus";
import { gitMenuStore } from "@/stores/gitMenu";
import { moveSheetStore, openMoveSheet } from "@/stores/moveSheet";
import { continueSheetStore, openContinueSheet } from "@/stores/continueSheet";
import { runningStore } from "@/stores/running";
import { placesStore } from "@/stores/places";
import { usePullCount } from "@/data/pulls";
import { sessionActionsStore } from "@/stores/sessionActions";
import { useSurface } from "@/stores/surface";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SYNC_OPTIONS } from "@/components/GitPanel/GitMenu";
import { simStore } from "@/stores/simulator";
import { ColumnItem } from "./ColumnItem";
import { columnIcon } from "./icons";

/** Mac shows ⌘, everything else Ctrl; settled after mount to match the server render */
function useModKey(): string {
  const [mod, setMod] = useState("⌘");
  useEffect(() => {
    if (!isMacLike()) setMod("Ctrl+");
  }, []);
  return mod;
}

/** Items that switch something on and off rather than go somewhere */
const TOGGLES: NavAction[] = ["beside", "showFinished"];

/** Items that open a layer: pressed again while it shows, they only nod */
const OPENS: NavAction[] = ["live", "git"];

interface ColumnItemsProps {
  items: Item[];
  orientation: "vertical" | "horizontal";
}

/** The spec's items as buttons, separators where it says, ⋯ as a menu */
export function ColumnItems({ items, orientation }: ColumnItemsProps) {
  const mod = useModKey();
  // What the column shows already, so More doesn't offer it again
  const shown = new Set<NavAction>(items.map((it) => it.id));
  const hint = orientation === "vertical" ? "left" : "top";
  return items.map((item, i) => {
    const key = shortcutKey(item.id);
    // The bar's view showing: a tap shows the other one
    const other =
      item.selected && item.id === "chat"
        ? "terminal"
        : item.selected && item.id === "terminal"
          ? "chat"
          : null;
    const props = {
      icon: columnIcon(item.icon),
      label: item.label,
      shortcut: key ? `${mod}${key}` : undefined,
      // Off a Mac, Ctrl keys in the terminal are the shell's (^K kills the
      // line): useViewShortcuts leaves them there
      shortcutNote: key && mod === "Ctrl+" ? "not in the terminal" : undefined,
      selected: item.selected,
      badge: item.badge,
      badgeTone: item.badgeTone,
      prominent: item.prominent,
      danger: item.danger,
      bold: item.id === "back",
      toggle: TOGGLES.includes(item.id),
      ariaLabel: other
        ? `${item.label}, showing; show ${other}`
        : item.badge && item.badgeTone === "amber"
          ? `${item.label}, ${item.badge} waiting`
          : undefined,
      hint,
    } as const;
    return (
      <Fragment key={`${item.id}-${i}`}>
        {item.sep && i > 0 && (
          <span
            aria-hidden
            className={cn(
              "shrink-0 bg-black/10 dark:bg-white/14",
              orientation === "vertical" ? "my-1 h-px w-6" : "mx-1 h-6 w-px"
            )}
          />
        )}
        {item.id === "more" ? (
          <MoreMenu {...props} shown={shown} />
        ) : (
          <ColumnItem
            {...props}
            onClick={() =>
              item.selected && OPENS.includes(item.id)
                ? haptic("light")
                : runNav(other ?? item.id)
            }
          />
        )}
      </Fragment>
    );
  });
}

type MoreProps = Omit<
  React.ComponentProps<typeof ColumnItem>,
  "onClick" | "ref"
> & { shown: Set<NavAction> };

/** What More lists anyway, so a column that leaves them out doesn't add them twice */
const LISTED: NavAction[] = ["inbox", "beside", "projects", "settings"];

/**
 * ⋯: what the surface's column has no room for. Also opened by
 * runNav("more") (navStore.openMore's MORE_EVENT)
 */
function MoreMenu({ shown, ...props }: MoreProps) {
  const [open, setOpen] = useState(false);
  const keepFocus = useRef(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(MORE_EVENT, show);
    return () => window.removeEventListener(MORE_EVENT, show);
  }, []);
  const surface = useSurface();
  const mode = useLayoutMode();
  const { needsYou, viewMode, agentCount, agentLive } =
    useSnapshot(mobileNavStore);
  const { on: focus } = useSnapshot(focusStore);
  const { actions: git } = useSnapshot(gitMenuStore);
  const { offer: movable } = useSnapshot(moveSheetStore);
  const { offer: portable } = useSnapshot(continueSheetStore);
  const { enabled: running, runners, previewPort } = useSnapshot(runningStore);
  const { runs } = useSnapshot(placesStore);
  const { available: simulator } = useSnapshot(simStore);
  const { pullRequests, todos, automations } = useSnapshot(placesStore);
  const { coordinator, newLook } = useSnapshot(placesStore);
  // Labs' Pull requests: how many need you, from the server's last count
  const pullCount = usePullCount()?.needYou ?? 0;
  const actions = useSnapshot(sessionActionsStore);
  const inSession = surface === "session" || surface === "beside";
  const wide = mode === "duo-open" || mode === "book" || mode === "desktop";
  const go = (action: NavAction) => () => runNav(action);
  const has = (...ids: NavAction[]) => ids.some((id) => shown.has(id));
  // What the person took out of this column; the menu already lists some
  const { order } = useSnapshot(columnOrderStore);
  const kind = columnKindFor(surface, mode);
  const agentsMore = inSession
    ? agentsMoreItem(agentCount, agentLive, viewMode)
    : null;
  // A session's column has no Find of its own (M11): the menu lists it once
  const ownFind = inSession && !has("search", "find");
  const takenOut = kind
    ? moreItems(kind, order as ColumnOrder, viewMode).filter(
        (it) =>
          !LISTED.includes(it.id) &&
          !shown.has(it.id) &&
          !(ownFind && it.id === "search")
      )
    : [];
  // The other view from Changes or Files, the session's ⋯, Running
  const extras = moreExtras({
    surface,
    viewMode,
    shown: [...shown],
    running,
    runners,
    runs,
    simulator,
    pullRequests,
    todos,
    automations,
    library: coordinator && newLook,
    preview: previewPort !== null,
    wide,
    session: {
      model: actions.model,
      scripts: actions.scripts,
      settle: actions.settle,
      copyId: !!actions.sessionId,
      goal: actions.goal,
      attention: actions.attention,
    },
  });
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <ColumnItem {...props} selected={open} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(e) => {
          if (!keepFocus.current) return;
          keepFocus.current = false;
          e.preventDefault();
        }}
        side={props.hint === "left" ? "left" : "top"}
        align={props.hint === "left" ? "start" : "center"}
        // Rows a finger can hit off the desktop (44pt)
        className={cn(
          "w-56",
          mode !== "desktop" &&
            "[&_[role^=menuitem]]:min-h-11 [&_[role^=menuitem]]:text-base"
        )}
      >
        {git && (
          <>
            <DropdownMenuItem onSelect={() => git.refresh()}>
              Refresh
            </DropdownMenuItem>
            {git.prUrl && (
              <DropdownMenuItem
                onSelect={() => window.open(git.prUrl!, "_blank", "noopener")}
              >
                Open #{git.prNumber} on GitHub
              </DropdownMenuItem>
            )}
            <DropdownMenuLabel className="text-muted-foreground text-xs font-medium">
              Fetch in the background
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={String(git.syncInterval)}
              onValueChange={(v) => git.setSyncInterval(parseInt(v, 10) || 0)}
            >
              {SYNC_OPTIONS.map((o) => (
                <DropdownMenuRadioItem key={o.value} value={String(o.value)}>
                  {o.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {inSession && !has("inbox") && (
          <DropdownMenuItem onSelect={go("inbox")}>
            Needs you{needsYou > 0 && !focus ? ` (${needsYou})` : ""}
          </DropdownMenuItem>
        )}
        {surface === "now" && !has("live") && (
          <DropdownMenuItem onSelect={go("live")}>
            Live activity
          </DropdownMenuItem>
        )}
        {extras.map((it) => (
          <DropdownMenuItem
            key={it.id}
            onSelect={() => {
              // Find in chat takes the keyboard: the menu doesn't hand it
              // back to ⋯ as it closes
              keepFocus.current = it.id === "findInChat";
              runNav(it.id);
            }}
          >
            {it.label}
            {it.id === "pulls" && pullCount > 0 ? ` (${pullCount})` : ""}
          </DropdownMenuItem>
        ))}
        {/* Over a session, or beside Now on a wide screen */}
        {movable && (inSession || (surface === "now" && wide)) && (
          <DropdownMenuItem onSelect={() => openMoveSheet(movable)}>
            Move to a worktree
          </DropdownMenuItem>
        )}
        {portable && (inSession || (surface === "now" && wide)) && (
          <DropdownMenuItem
            onSelect={() =>
              openContinueSheet(portable.sessionId, portable.name)
            }
          >
            Work on another machine
          </DropdownMenuItem>
        )}
        {ownFind && (
          <DropdownMenuItem onSelect={go("search")}>Find</DropdownMenuItem>
        )}
        {inSession && wide && surface !== "beside" && !has("beside") && (
          <DropdownMenuItem onSelect={go("beside")}>
            Open beside
          </DropdownMenuItem>
        )}
        {takenOut.map((it) => (
          <DropdownMenuItem key={it.id} onSelect={go(it.id)}>
            {it.label}
          </DropdownMenuItem>
        ))}
        {agentsMore && !has("agents") && (
          <DropdownMenuItem onSelect={go("agents")}>
            {agentsMore.label}
          </DropdownMenuItem>
        )}
        {!has("projects") && surface !== "projects" && (
          <DropdownMenuItem onSelect={go("projects")}>
            Projects
          </DropdownMenuItem>
        )}
        {!has("settings") && (
          <DropdownMenuItem onSelect={go("settings")}>
            Settings
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={go("focus")}>
          {focus ? "Leave Focus" : "Focus"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
