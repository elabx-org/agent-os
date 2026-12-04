"use client";

import {
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  memo,
  useState,
  useMemo,
} from "react";
import dynamic from "next/dynamic";
import { usePanes } from "@/contexts/PaneContext";
import { PageEdge } from "@/components/ui/page-edge";
import { getAllPaneIds } from "@/lib/panes";
import { useViewport } from "@/hooks/useViewport";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import type {
  TerminalHandle,
  TerminalScrollState,
} from "@/components/Terminal";
import type { Session, Project } from "@/lib/db";
import { sessionRegistry } from "@/lib/client/session-registry";
import { cn } from "@/lib/utils";
import { AgentsView } from "@/components/Session/AgentsView";
import { useAgentCount } from "@/components/Session/agent-tree-count";
import { canonicalViewMode } from "@/lib/agent-views";
import { useFileEditor } from "@/hooks/useFileEditor";
import { SessionTitleBar } from "./SessionTitleBar";
import { SendMenuDim } from "@/components/Composer/SendMenuDim";
import { MoveToWorktreeSheetHost } from "@/components/Session/MoveToWorktreeSheet";
import { DesktopTabBar } from "./DesktopTabBar";
import {
  TerminalSkeleton,
  FileExplorerSkeleton,
  GitPanelSkeleton,
} from "./PaneSkeletons";
import {
  Panel as ResizablePanel,
  Group as ResizablePanelGroup,
  Separator as ResizablePanelHandle,
} from "react-resizable-panels";
import { ShellDrawer } from "@/components/ShellDrawer";
import { useSnapshot } from "valtio";
import { fileOpenStore, fileOpenActions } from "@/stores/fileOpen";
import {
  mobileNavStore,
  mobileNavActions,
  type PaneViewMode,
} from "@/stores/mobileNav";
import { focusStore } from "@/stores/focus";
import { macHostStore, setMacPreview } from "@/stores/macHost";
import { useMacApp } from "@/hooks/useMacHost";
import {
  getSessionView,
  openingView,
  setSessionView,
} from "@/lib/session-views";
import { useFlag } from "@/hooks/useFlags";
import { usePaneChrome } from "@/components/Session/usePaneChrome";
import { takePaneLaunch } from "@/stores/beside";
import { runDraftRecent } from "@/stores/runDraft";
import { isEnded } from "@/lib/settle-types";
import { ActivityStrip } from "@/components/Session/ActivityStrip";
import { GoalStrip } from "@/components/Goals/GoalStrip";
import { isNative } from "@/lib/native-bridge";
import { useSharedFiles } from "@/hooks/useSharedFiles";
import { useGitStatus } from "@/data/git/queries";
import { useTerminalRunRequest } from "@/stores/scriptTerminal";
import { PickSession } from "./PickSession";
import {
  useBackgroundAgent,
  useParkedAgent,
} from "@/components/BackgroundAgents";
import { InBackgroundBanner } from "@/components/Session/InBackground";
import { WHEEL_BINDINGS } from "@/lib/tmux-wheel";
import { useReattachRestarted } from "./useReattachRestarted";
import {
  attachBackgroundCommand,
  backgroundAgentOfTmux,
} from "@/lib/background-tmux";
import { placesStore } from "@/stores/places";
import { setSplitOn, splitStore } from "@/stores/split";
import {
  minTerm,
  splitColumns,
  splitMode,
  splitOffered,
  splitWanted,
} from "@/lib/split";
import { useSplitFold, useSpreadPages } from "@/components/views/SessionSpread";
import { SplitCaption, SplitDivider } from "./SplitDivider";

// The page the session's web server serves, in place of its views
const SessionPreview = dynamic(
  () =>
    import("@/components/Running/SessionPreview").then(
      (mod) => mod.SessionPreview
    ),
  { ssr: false }
);

// Dynamic imports for client-only components with loading states
const Terminal = dynamic(
  () => import("@/components/Terminal").then((mod) => mod.Terminal),
  { ssr: false, loading: () => <TerminalSkeleton /> }
);

const FileExplorer = dynamic(
  () => import("@/components/FileExplorer").then((mod) => mod.FileExplorer),
  { ssr: false, loading: () => <FileExplorerSkeleton /> }
);

const ChatView = dynamic(
  () => import("@/components/ChatView").then((mod) => mod.ChatView),
  { ssr: false }
);

const GitPanel = dynamic(
  () => import("@/components/GitPanel").then((mod) => mod.GitPanel),
  { ssr: false, loading: () => <GitPanelSkeleton /> }
);

interface PaneProps {
  paneId: string;
  sessions: Session[];
  projects: Project[];
  onRegisterTerminal: (
    paneId: string,
    tabId: string,
    ref: TerminalHandle | null
  ) => void;
  onSelectSession?: (sessionId: string) => void;
}

type ViewMode = PaneViewMode;


/** Each pane's view and session, by pane id */
const paneViewModes = new Map<string, ViewMode>();
const paneSessions = new Map<string, string | undefined>();
export const Pane = memo(function Pane({
  paneId,
  sessions,
  projects,
  onRegisterTerminal,
  onSelectSession,
}: PaneProps) {
  const { isMobile } = useViewport();
  const layoutMode = useLayoutMode();
  const {
    state: paneState,
    focusedPaneId,
    canSplit,
    canClose,
    focusPane,
    paneCount,
    splitHorizontal,
    splitVertical,
    close,
    getPaneData,
    getActiveTab,
    addTab,
    closeTab,
    switchTab,
    attachSession,
    detachSession,
  } = usePanes();

  // Kept across remounts: folding an iPhone Duo swaps the layout around the
  // pane, and the view you were reading should still be there
  const [viewMode, setViewModeState] = useState<ViewMode>(
    () => paneViewModes.get(paneId) ?? "terminal"
  );
  const setViewMode = useCallback(
    (next: ViewMode | ((mode: ViewMode) => ViewMode)) =>
      setViewModeState((mode) => {
        const value = canonicalViewMode(
          typeof next === "function" ? next(mode) : next
        );
        paneViewModes.set(paneId, value);
        return value;
      }),
    [paneId]
  );
  const [gitDrawerOpen, setGitDrawerOpen] = useState(() => {
    if (typeof window === "undefined") return true;
    // The iOS app shows changes as a view instead
    if (isNative()) return false;
    const stored = localStorage.getItem("gitDrawerOpen");
    // Default closed where it would squeeze the terminal beside the live
    // activity rail
    return stored === null ? window.innerWidth >= 1600 : stored === "true";
  });
  const [shellDrawerOpen, setShellDrawerOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    const stored = localStorage.getItem("shellDrawerOpen");
    return stored === "true";
  });
  const terminalRefs = useRef<Map<string, TerminalHandle | null>>(new Map());
  const initializedTabs = useRef<Set<string>>(new Set());
  const paneData = getPaneData(paneId);
  const activeTab = getActiveTab(paneId);

  // Get ref for active terminal
  const terminalRef = activeTab
    ? (terminalRefs.current.get(activeTab.id) ?? null)
    : null;
  const isFocused = focusedPaneId === paneId;
  // Files shared to the iOS app attach to the focused session
  useSharedFiles(terminalRef, isFocused);
  const session = activeTab
    ? sessions.find((s) => s.id === activeTab.sessionId)
    : null;
  // Handed off (M4) or settled (M8): no terminal to attach or launch, its
  // chat stays
  const sessionPaused = isEnded(session);
  // A background agent opened here (its own tmux), or this session moved
  // to Claude's background agents
  const backgroundId = session
    ? null
    : backgroundAgentOfTmux(activeTab?.attachedTmux);
  const backgroundAgent = useBackgroundAgent(backgroundId ?? "");
  const parkedAgent = useParkedAgent(session?.id);
  // M3: a script for this session's shell drawer opens it
  const terminalRun = useTerminalRunRequest(session?.id);
  useEffect(() => {
    if (terminalRun) setShellDrawerOpen(true);
  }, [terminalRun]);

  // File editor state - lifted here so it persists across view switches
  const fileEditor = useFileEditor(paneId);

  // Its agents (the agents view; the column's Agents item and the ⋯)
  const agentCounts = useAgentCount({
    session,
    sessions,
    isFocused,
    agentsShown: viewMode === "agents",
  });

  // Get current project and its repositories
  const currentProject = useMemo(() => {
    if (!session?.project_id) return null;
    return projects.find((p) => p.id === session.project_id) || null;
  }, [session?.project_id, projects]);

  // Type assertion for repositories (projects passed here should have repositories)
  const projectRepositories = useMemo(() => {
    if (!currentProject) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (currentProject as any).repositories || [];
  }, [currentProject]);

  // Watch for file open requests
  const { request: fileOpenRequest } = useSnapshot(fileOpenStore);
  // The line an open request asked for, for Files to put the cursor on
  const [fileJump, setFileJump] = useState<{
    path: string;
    line: number;
  } | null>(null);

  // The activity strip says what the session is doing, unless the rail
  // beside the pane already does, Focus hides both, or the view on the fold
  // deck shows its own state line
  const { railShown } = useSnapshot(mobileNavStore);
  const { on: focusOn } = useSnapshot(focusStore);
  const [deckShown, setDeckShown] = useState(false);
  // The column's Stop and working state; a header that says the activity
  const chrome = usePaneChrome({ session, isFocused, paneCount });
  // The desktop header's Preview tab: the page the session's web server
  // serves takes the views' place under the header (the Mac window puts it
  // over the whole pane itself, its toolbar holding the tab)
  const { preview } = useSnapshot(macHostStore);
  const mac = useMacApp();
  const previewHere =
    preview && !mac && chrome.variant === "desktop" && !!session;
  // Picking a view in the header leaves the preview
  const pickViewMode = useCallback(
    (mode: PaneViewMode) => {
      setMacPreview(false);
      setViewMode(mode);
    },
    [setViewMode]
  );
  const showStrip =
    !!session &&
    (viewMode === "chat" || viewMode === "terminal") &&
    !focusOn &&
    !railShown &&
    !deckShown &&
    !chrome.headerHasActivity;
  // The strip or the rail (beside the focused pane) lists its agents already
  const agentsShown = showStrip || (railShown && isFocused);

  // Reset view mode and file editor when session changes
  const chatDefault = useFlag("chatDefault");
  // The view a session opened in by default: not one you chose, so not
  // remembered until you change it
  const defaultedRef = useRef<ViewMode | null>(null);
  useEffect(() => {
    // A remount (folding) shows the same session: keep its view
    const previous = paneSessions.get(paneId);
    paneSessions.set(paneId, session?.id);
    if (previous === session?.id) return;
    // Each session opens in the view you last used there, else chat for
    // Claude (flag chatDefault) or the terminal
    const next = session
      ? isEnded(session)
        ? "chat"
        : openingView(session.id, session.agent_type, chatDefault)
      : "terminal";
    defaultedRef.current = next;
    setViewMode(next);
    fileEditor.reset();
  }, [session?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The flags load after the first render: a session opened before they
  // did, still in the terminal it got by default, opens its chat then
  useEffect(() => {
    if (!chatDefault || !session || getSessionView(session.id)) return;
    const next = openingView(session.id, session.agent_type, true);
    if (next === viewMode || viewMode !== "terminal") return;
    defaultedRef.current = next;
    setViewMode(next);
  }, [chatDefault]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opened in chat by default, but nothing has been said yet: the terminal
  // is where there's something to see
  const chatEmpty = useCallback(() => {
    if (defaultedRef.current !== "chat" || sessionPaused) return;
    // A run's failure was just put in this chat's message box (Labs' Runs):
    // the chat stays, so the draft can be read and sent
    if (session && runDraftRecent(session.id)) {
      defaultedRef.current = null;
      return;
    }
    defaultedRef.current = "terminal";
    setViewMode((mode) => (mode === "chat" ? "terminal" : mode));
  }, [setViewMode, sessionPaused, session?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Handed off or settled while showing here: its terminal ended, its chat
  // stays
  const wasPaused = useRef(sessionPaused);
  useEffect(() => {
    if (sessionPaused && !wasPaused.current) {
      defaultedRef.current = "chat";
      setViewMode((mode) => (mode === "terminal" ? "chat" : mode));
    }
    wasPaused.current = sessionPaused;
  }, [sessionPaused, setViewMode]);

  // Remember a change of view; a switch of session alone isn't one
  const viewSessionId = useRef(session?.id);
  viewSessionId.current = session?.id;
  const viewMounted = useRef(false);
  useEffect(() => {
    const id = viewSessionId.current;
    // Nor is the view a pane mounts with, or the one it opened in
    if (!viewMounted.current) {
      viewMounted.current = true;
      return;
    }
    if (viewMode === defaultedRef.current) return;
    defaultedRef.current = null;
    if (id && (viewMode === "terminal" || viewMode === "chat"))
      setSessionView(id, viewMode);
  }, [viewMode]);

  // Persist drawer states
  useEffect(() => {
    localStorage.setItem("gitDrawerOpen", String(gitDrawerOpen));
  }, [gitDrawerOpen]);

  useEffect(() => {
    localStorage.setItem("shellDrawerOpen", String(shellDrawerOpen));
  }, [shellDrawerOpen]);

  // Handle file open requests (only if this pane is focused)
  useEffect(() => {
    if (fileOpenRequest && isFocused && session) {
      // Switch to files view
      setViewMode("files");
      // Open the file, at its line
      fileEditor.openFile(fileOpenRequest.path);
      setFileJump(
        fileOpenRequest.line > 0
          ? { path: fileOpenRequest.path, line: fileOpenRequest.line }
          : null
      );
      // Clear the request
      fileOpenActions.clearRequest();
    }
  }, [fileOpenRequest, isFocused, session, fileEditor]);

  // Mobile nav rail: mirror the focused pane's view and take view requests
  const { request: navRequest } = useSnapshot(mobileNavStore);

  useEffect(() => {
    if (!isFocused) return;
    mobileNavStore.viewMode = viewMode;
    // Where the closed column's "Back to session" returns from Changes or Files
    if (viewMode === "chat" || viewMode === "terminal")
      mobileNavStore.conversationView = viewMode;
  }, [isFocused, viewMode]);

  // The column badges Changes with the focused session's changed files
  const { data: gitStatus } = useGitStatus(session?.working_directory ?? "", {
    enabled: isFocused,
  });
  useEffect(() => {
    if (!isFocused) return;
    mobileNavStore.changes = gitStatus
      ? new Set(
          [...gitStatus.staged, ...gitStatus.unstaged, ...gitStatus.untracked].map(
            (f) => f.path
          )
        ).size
      : 0;
  }, [isFocused, gitStatus]);

  useEffect(() => {
    if (!navRequest) return;
    // Asked for a session that's still attaching: wait until it's this one's,
    // but not for ever, nor apply it once it's that old. It needn't be the
    // focused pane's: one opened beside leaves the focus where it was
    if (navRequest.sessionId) {
      if (Date.now() - navRequest.timestamp > 10_000) {
        if (isFocused) mobileNavActions.clearRequest();
        return;
      }
      if (navRequest.sessionId !== session?.id) return;
    } else if (!isFocused) return;
    if (navRequest.mode === "terminal" || session?.working_directory) {
      // Asked for, so not a default an empty chat swaps for the terminal
      defaultedRef.current = null;
      setViewMode(navRequest.mode);
    }
    mobileNavActions.clearRequest();
  }, [
    navRequest,
    isFocused,
    session?.id,
    session?.working_directory,
  ]);

  // Not twice: Changes as the view takes the drawer's place
  const showGitDrawer = gitDrawerOpen && viewMode !== "git";

  // New look: chat and terminal side by side (lib/split.ts). The desktop
  // measures the box the views share; the open Duo splits at its fold
  const { newLook } = useSnapshot(placesStore);
  const { on: splitOn, ratio: splitRatio } = useSnapshot(splitStore);
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentBox, setContentBox] = useState({ width: 0, rem: 16 });
  const contentWidth = contentBox.width;
  const measureSplit =
    newLook && splitOn && !isMobile && layoutMode === "desktop";
  // Measured as the box changes, before paint (not a frame later): which
  // side shows must change in the same frame as the room for it, or the
  // terminal fits itself to a squeezed column and tells tmux
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!measureSplit || !el) return;
    const measure = () => {
      const width = Math.round(el.getBoundingClientRect().width);
      const rem =
        parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setContentBox((box) =>
        box.width === width && box.rem === rem ? box : { width, rem }
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureSplit]);
  const splitPages = useSpreadPages(contentRef, useSplitFold());
  const split =
    isMobile ||
    !splitWanted({
      newLook,
      on: splitOn,
      hasSession: !!session,
      paused: sessionPaused,
      viewMode,
    })
      ? "off"
      : splitMode({
          newLook,
          on: splitOn,
          layout: layoutMode,
          viewMode,
          width: contentWidth,
          duoPages: !!splitPages,
          rem: contentBox.rem,
        });
  const splitShown = split !== "off";
  const splitGrid: React.CSSProperties | undefined =
    split === "desk"
      ? {
          // The browser works the columns out in the same layout pass as
          // the box (lib/split.ts), each side kept to its minimum
          gridTemplateColumns: splitColumns(splitRatio),
          gridTemplateRows: "2rem minmax(0,1fr)",
        }
      : split === "pages" && splitPages
        ? {
            gridTemplateColumns: `${splitPages.left}px ${splitPages.gutter}px minmax(0,1fr)`,
            gridTemplateRows: "2rem minmax(0,1fr)",
          }
        : undefined;
  const splitProp = useMemo(
    () =>
      // A paused session stays one view, so it isn't offered there
      newLook && session && !sessionPaused && !isMobile && splitOffered(layoutMode)
        ? {
            on: splitOn,
            shown: splitShown,
            onToggle: () => setSplitOn(!splitStore.on),
          }
        : undefined,
    [newLook, session, sessionPaused, isMobile, layoutMode, splitOn, splitShown]
  );
  // Side by side, picking Chat or Terminal (the header, ⌘1 and ⌘2) moves
  // the keyboard to that side. Only with a fine pointer: on touch focus
  // would bring the keyboard up
  const splitViewRef = useRef(viewMode);
  // A view picked by where the keyboard went (below) is already focused
  const followedFocus = useRef(false);
  useEffect(() => {
    const before = splitViewRef.current;
    splitViewRef.current = viewMode;
    const followed = followedFocus.current;
    followedFocus.current = false;
    if (!splitShown || before === viewMode || followed) return;
    if (document.documentElement.getAttribute("data-density") !== "desk")
      return;
    const frame = requestAnimationFrame(() => {
      if (viewMode === "terminal") {
        if (activeTab) terminalRefs.current.get(activeTab.id)?.focus();
      } else if (viewMode === "chat") {
        const box = contentRef.current?.querySelector<HTMLTextAreaElement>(
          '[data-nx="split-chat"] textarea'
        );
        box?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [viewMode, splitShown, activeTab]);

  // Side by side, the view in front follows the side the keyboard is in, so
  // Chat or Terminal (the header, ⌘1 and ⌘2) always moves it across
  const onSplitFocus = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      const side = target.closest('[data-nx="split-chat"]')
        ? "chat"
        : target.closest('[data-nx="split-term"]')
          ? "terminal"
          : null;
      if (!side || side === splitViewRef.current) return;
      followedFocus.current = true;
      setViewMode(side);
    },
    [setViewMode]
  );

  const handleFocus = useCallback(() => {
    focusPane(paneId);
  }, [focusPane, paneId]);

  // A tab with neither a session nor a tmux: a bare shell. The pane offers
  // its sessions first; "Open a terminal" keeps the shell for that tab
  const [shellTabs, setShellTabs] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const bareTab =
    activeTab &&
    !activeTab.sessionId &&
    !activeTab.attachedTmux &&
    !shellTabs.has(activeTab.id)
      ? activeTab
      : null;
  const pickSession = viewMode === "terminal" && bareTab && (
    // Focused on the press, so the pick (on the click, after a render)
    // opens in this pane
    <div className="contents" onPointerDownCapture={handleFocus}>
      <PickSession
        key={bareTab.id}
        sessions={sessions}
        onPick={(id) => onSelectSession?.(id)}
        onShell={() => {
          setShellTabs((tabs) => new Set(tabs).add(bareTab.id));
          terminalRef?.focus();
        }}
      />
    </div>
  );

  const handleDetach = useCallback(() => {
    if (terminalRef) {
      terminalRef.sendInput("\x02d"); // Ctrl+B d to detach
    }
    detachSession(paneId);
  }, [detachSession, paneId, terminalRef]);

  // Create ref callback for a specific tab
  const getTerminalRef = useCallback(
    (tabId: string) => (handle: TerminalHandle | null) => {
      if (handle) {
        terminalRefs.current.set(tabId, handle);
      } else {
        terminalRefs.current.delete(tabId);
        initializedTabs.current.delete(tabId);
      }
    },
    []
  );

  // Tmux setup commands shared across all attach points
  const tmuxSetup = [
    `tmux set-option -g mouse on`,
    `tmux set-option -sg escape-time 10`,
    // The most recently active client sets the width, so a phone and a
    // desktop on one session each get a window that wraps at their screen
    `tmux set-option -g window-size latest`,
    `tmux set-window-option -g aggressive-resize on`,
    // A row per wheel event: the page sends one per row of travel
    ...WHEEL_BINDINGS.map((b) => `tmux ${b}`),
    // Tmux menu
    `tmux bind-key m display-menu -T "Tmux" -x R -y P "Copy Mode" c copy-mode "Paste Buffer" p paste-buffer "" "" "" "Split Horizontal" h 'split-window -h' "Split Vertical" v 'split-window -v'`,
  ].map(c => `${c} 2>/dev/null`).join("; ") +
    // Wipe the echoed setup line (screen and scrollback) before attaching.
    // Not tmux clear-history: that would drop the session's own history.
    `; printf '\\033[H\\033[2J\\033[3J'`;

  // The tabs as they are now, for a delayed start to check; its timers,
  // cleared with the pane
  const paneDataRef = useRef(paneData);
  paneDataRef.current = paneData;
  // A session restarted from elsewhere comes back in its tab by itself
  useReattachRestarted({
    paneDataRef,
    terminals: terminalRefs,
    sessions,
    tmuxSetup,
  });
  const startTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = startTimers.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  // Create onConnected callback for a specific tab
  const getTerminalConnectedHandler = useCallback(
    (tab: (typeof paneData.tabs)[0]) => (info?: { replacedPty: boolean }) => {
      console.log(
        `[AgentOS] Terminal connected for pane: ${paneId}, tab: ${tab.id}`
      );
      const handle = terminalRefs.current.get(tab.id);
      if (!handle) return;

      onRegisterTerminal(paneId, tab.id, handle);

      // Skip tmux command on WebSocket reconnect — PTY is still alive with tmux running.
      // A replaced PTY (old one expired or server restarted) is a bare shell: re-attach.
      if (initializedTabs.current.has(tab.id) && !info?.replacedPty) {
        console.log(`[AgentOS] Tab ${tab.id} already initialized, skipping tmux attach (reconnect)`);
        return;
      }
      initializedTabs.current.add(tab.id);

      // A paused (handed-off) or settled session's tmux ended: nothing to
      // attach, and never a launch
      if (isEnded(sessions.find((s) => s.id === tab.sessionId))) return;

      // Determine tmux session name to attach
      const tmuxName = tab.sessionId
        ? sessions.find((s) => s.id === tab.sessionId)?.tmux_name ||
          tab.attachedTmux
        : tab.attachedTmux;

      // Opened beside: the session runs here instead of a shell
      const launch = !tmuxName && takePaneLaunch(paneId);
      // An empty tab you didn't ask a terminal of waits for a session: no
      // tmux shell of its own to count, or to race a session picked now
      if (!launch && !tmuxName && !tab.shell) return;

      const timer = setTimeout(() => {
        startTimers.current.delete(timer);
        // A session picked meanwhile runs here instead
        const current = () =>
          paneDataRef.current.tabs.find((t) => t.id === tab.id);
        const now = current();
        if (
          !now ||
          now.sessionId !== tab.sessionId ||
          now.attachedTmux !== tab.attachedTmux
        ) {
          return;
        }
        if (launch) {
          launch(handle);
        } else if (tmuxName && !tab.sessionId && backgroundAgentOfTmux(tmuxName)) {
          // A background agent it showed: attach it again, or open it anew
          handle.sendShellCommand(
            `${tmuxSetup}; ${attachBackgroundCommand(backgroundAgentOfTmux(tmuxName)!)}`
          );
        } else if (tmuxName) {
          // Existing session — re-attach
          handle.sendShellCommand(`${tmuxSetup}; tmux attach -t ${tmuxName}`);
        } else {
          // Asked-for terminal — a persistent tmux shell
          const shellTmuxName = `shell-${tab.id}`;
          handle
            .sendShellCommand(
              `${tmuxSetup}; tmux attach -t ${shellTmuxName} 2>/dev/null || tmux new -s ${shellTmuxName}`
            )
            .then((ok) => {
              const after = current();
              if (
                ok &&
                after &&
                !after.sessionId &&
                !after.attachedTmux &&
                paneDataRef.current.activeTabId === tab.id
              ) {
                attachSession(paneId, "", shellTmuxName);
              }
            });
        }
      }, 100);
      startTimers.current.add(timer);
    },
    [paneId, sessions, onRegisterTerminal, attachSession, tmuxSetup]
  );

  // Track current tab ID for cleanup
  const activeTabIdRef = useRef<string | null>(null);
  activeTabIdRef.current = activeTab?.id || null;

  // Cleanup on unmount only
  useEffect(() => {
    console.log(
      `[AgentOS] Pane ${paneId} mounted, activeTab: ${activeTab?.id || "null"}`
    );
    return () => {
      console.log(
        `[AgentOS] Pane ${paneId} unmounting, clearing terminal ref for tab: ${activeTabIdRef.current}`
      );
      if (activeTabIdRef.current) {
        onRegisterTerminal(paneId, activeTabIdRef.current, null);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, onRegisterTerminal]);

  // Swipe gesture handling for mobile session switching (terminal view only)
  const touchStartX = useRef<number | null>(null);
  const currentIndex = session
    ? sessions.findIndex((s) => s.id === session.id)
    : -1;
  const SWIPE_THRESHOLD = 120;

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (viewMode !== "terminal") return;
      touchStartX.current = e.touches[0].clientX;
    },
    [viewMode]
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (viewMode !== "terminal" || touchStartX.current === null) return;

      const diff = e.changedTouches[0].clientX - touchStartX.current;
      touchStartX.current = null;

      if (Math.abs(diff) <= SWIPE_THRESHOLD) return;

      const nextIndex = diff > 0 ? currentIndex - 1 : currentIndex + 1;
      if (nextIndex >= 0 && nextIndex < sessions.length) {
        onSelectSession?.(sessions[nextIndex].id);
      }
    },
    [viewMode, currentIndex, sessions, onSelectSession]
  );

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col overflow-hidden",
        !isMobile &&
          (chrome.variant === "card"
            ? // Desk-Beside: each session on its own card
              "border-hair rounded-[20px] border"
            : "rounded-lg shadow-lg shadow-black/10 dark:shadow-black/30"),
        // Two or more on screen: the one you type into is marked
        paneCount > 1 && isFocused && "ring-primary/60 ring-1 ring-inset"
      )}
      onClick={handleFocus}
    >
      {/* Two side by side on the open Duo: the right one's fold-side grip
          closes it, as Live activity's does */}
      {(layoutMode === "duo-open" || layoutMode === "book") &&
        paneCount > 1 &&
        getAllPaneIds(paneState.layout).at(-1) === paneId && (
          <PageEdge
            label={`Close ${session?.name ?? "this side"}`}
            onClose={() => close(paneId)}
          />
        )}
      {/* Tabs (wide, two or more), then the header naming the session */}
      {/* Not in the iOS app: its panes hold one tab (contexts/PaneContext) */}
      {!isMobile && !isNative() && (
        <DesktopTabBar
          tabs={paneData.tabs}
          activeTabId={paneData.activeTabId}
          sessions={sessions}
          isFocused={isFocused}
          onTabSwitch={(tabId) => switchTab(paneId, tabId)}
          onTabClose={(tabId) => closeTab(paneId, tabId)}
          onTabAdd={() => addTab(paneId, true)}
        />
      )}
      {/* E-Git, E-Files: on the Duo those pages carry their own title, and
          the column goes back; a phone keeps the header's way back */}
      {!(layoutMode !== "phone" && layoutMode !== "desktop" && (viewMode === "git" || viewMode === "files")) && (
      <SessionTitleBar
        session={session}
        projects={projects}
        fallbackTitle={backgroundId ? "Background agent" : activeTab?.attachedTmux}
        backgroundAgent={backgroundId ? backgroundAgent : undefined}
        inBackground={!!parkedAgent}
        isMobile={isMobile}
        isFocused={isFocused}
        viewMode={viewMode}
        agentCount={agentCounts.total}
        agentLive={agentCounts.live}
        onViewModeChange={pickViewMode}
        hasAttachedTmux={!!activeTab?.attachedTmux}
        onDetach={handleDetach}
        gitDrawerOpen={gitDrawerOpen}
        shellDrawerOpen={shellDrawerOpen}
        canSplit={canSplit}
        canClose={canClose}
        onGitDrawerToggle={() => setGitDrawerOpen((prev) => !prev)}
        onShellDrawerToggle={() => setShellDrawerOpen((prev) => !prev)}
        onTabAdd={() => addTab(paneId, true)}
        onSplitHorizontal={() => splitHorizontal(paneId, undefined, true)}
        onSplitVertical={() => splitVertical(paneId, true)}
        onClose={() => close(paneId)}
        split={splitProp}
      />
      )}
      {/* Here, not in the header: Changes and Files on the Duo have none */}
      {session && <MoveToWorktreeSheetHost session={session} />}
      {showStrip && session && <ActivityStrip session={session} />}
      {/* Labs' Automations and goals: the chat's goal, and its sheet */}
      {session && <GoalStrip session={session} />}
      {session && parkedAgent && (
        <InBackgroundBanner session={session} agent={parkedAgent} />
      )}

      {/* Content Area - Mobile: simple flex, Desktop: resizable panels */}
      {isMobile ? (
        <div
          className="native-column-inset relative min-h-0 w-full flex-1"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {/* Terminals - one per tab */}
          {paneData.tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id;
            const savedState = sessionRegistry.getTerminalState(paneId, tab.id);

            return (
              <div
                key={tab.id}
                className={
                  viewMode === "terminal" && isActive
                    ? "h-full w-full"
                    : "hidden"
                }
              >
                <Terminal
                  ref={getTerminalRef(tab.id)}
                  draftId={tab.sessionId}
                  mediaDraft={
                    backgroundAgentOfTmux(tab.attachedTmux)
                      ? tab.attachedTmux
                      : null
                  }
                  active={viewMode === "terminal" && isActive}
                  agentType={
                    sessions.find((s) => s.id === tab.sessionId)?.agent_type
                  }
                  session={sessions.find((s) => s.id === tab.sessionId)}
                  onDeck={
                    viewMode === "terminal" && isActive
                      ? setDeckShown
                      : undefined
                  }
                  onConnected={getTerminalConnectedHandler(tab)}
                  onBeforeUnmount={(scrollState) => {
                    sessionRegistry.saveTerminalState(paneId, tab.id, {
                      scrollTop: scrollState.scrollTop,
                      scrollHeight: 0,
                      lastActivity: Date.now(),
                      cursorY: scrollState.cursorY,
                    });
                  }}
                  initialScrollState={
                    savedState
                      ? {
                          scrollTop: savedState.scrollTop,
                          cursorY: savedState.cursorY,
                          baseY: 0,
                        }
                      : undefined
                  }
                />
              </div>
            );
          })}

          {pickSession}

          {/* Chat: mounted only while shown, it polls the transcript */}
          {viewMode === "chat" && session && (
            <ChatView
              session={session}
              active
              hideAgentsBar={agentsShown}
              onOpenTerminal={() => setViewMode("terminal")}
              onDeck={setDeckShown}
              onEmpty={chatEmpty}
            />
          )}

          {/* Files */}
          {session?.working_directory && (
            <div className={viewMode === "files" ? "h-full" : "hidden"}>
              <FileExplorer
                sessionId={session.id}
                active={isFocused && viewMode === "files"}
                workingDirectory={session.working_directory}
                fileEditor={fileEditor}
                jumpRequest={fileJump}
              />
            </div>
          )}

          {/* Changes */}
          {session?.working_directory && (
            <div className={viewMode === "git" ? "h-full" : "hidden"}>
              <GitPanel
                sessionId={session.id}
                active={isFocused && viewMode === "git"}
                workingDirectory={session.working_directory}
                projectId={currentProject?.id}
                repositories={projectRepositories}
              />
            </div>
          )}

          {/* Agents */}
          {viewMode === "agents" && session && (
            <AgentsView
              session={session}
              active
              onOpenSession={(id) => onSelectSession?.(id)}
              onClose={() =>
                setViewMode(openingView(session.id, session.agent_type, chatDefault))
              }
            />
          )}
        </div>
      ) : (
        <ResizablePanelGroup
          orientation="horizontal"
          // Hidden, not unmounted: the terminal keeps its place (the group
          // sets its own display, so this one has to win)
          className={cn("min-h-0 flex-1", previewHere && "hidden!")}
        >
          {/* Left column: Main content + Shell drawer */}
          <ResizablePanel defaultSize={showGitDrawer ? 70 : 100} minSize={20}>
            <ResizablePanelGroup orientation="vertical" className="h-full">
              {/* Main content */}
              <ResizablePanel
                defaultSize={shellDrawerOpen ? 70 : 100}
                minSize={10}
              >
                <div
                  ref={contentRef}
                  className={cn("relative h-full", splitShown && "grid")}
                  style={splitGrid}
                  onFocus={splitShown ? onSplitFocus : undefined}
                >
                  {/* Terminals - one per tab */}
                  {paneData.tabs.map((tab) => {
                    const isActive = tab.id === activeTab?.id;
                    const savedState = sessionRegistry.getTerminalState(
                      paneId,
                      tab.id
                    );

                    return (
                      <div
                        key={tab.id}
                        className={
                          splitShown && isActive
                            ? "h-full min-h-0 min-w-0 overflow-hidden"
                            : viewMode === "terminal" && isActive
                            ? "h-full"
                            : "hidden"
                        }
                        style={
                          splitShown && isActive
                            ? { gridColumn: 3, gridRow: 2 }
                            : undefined
                        }
                        // Side by side on the desktop: never tell tmux a
                        // size under the terminal side's minimum
                        data-nx={
                          splitShown && isActive ? "split-term" : undefined
                        }
                        data-term-min={
                          split === "desk" && isActive
                            ? Math.floor(minTerm(contentBox.rem)) - 2
                            : undefined
                        }
                      >
                        <Terminal
                          ref={getTerminalRef(tab.id)}
                          draftId={tab.sessionId}
                          mediaDraft={
                            backgroundAgentOfTmux(tab.attachedTmux)
                              ? tab.attachedTmux
                              : null
                          }
                          active={
                            (viewMode === "terminal" || splitShown) && isActive
                          }
                          agentType={
                            sessions.find((s) => s.id === tab.sessionId)
                              ?.agent_type
                          }
                          session={sessions.find(
                            (s) => s.id === tab.sessionId
                          )}
                          onDeck={
                            viewMode === "terminal" && isActive && !splitShown
                              ? setDeckShown
                              : undefined
                          }
                          {...(splitShown
                            ? { takeFocus: false, composerOff: true }
                            : {})}
                          onConnected={getTerminalConnectedHandler(tab)}
                          onBeforeUnmount={(scrollState) => {
                            sessionRegistry.saveTerminalState(paneId, tab.id, {
                              scrollTop: scrollState.scrollTop,
                              scrollHeight: 0,
                              lastActivity: Date.now(),
                              cursorY: scrollState.cursorY,
                            });
                          }}
                          initialScrollState={
                            savedState
                              ? {
                                  scrollTop: savedState.scrollTop,
                                  cursorY: savedState.cursorY,
                                  baseY: 0,
                                }
                              : undefined
                          }
                        />
                      </div>
                    );
                  })}

                  {pickSession}

                  {/* Chat. New look: in a wrapper that holds its place, so it
                      stays mounted as side by side comes and goes */}
                  {newLook ? (
                    <div
                      data-nx="split-chat"
                      className={
                        splitShown
                          ? "flex min-h-0 min-w-0 flex-col"
                          : "contents"
                      }
                      style={
                        splitShown
                          ? { gridColumn: 1, gridRow: "1 / 3" }
                          : undefined
                      }
                    >
                      {splitShown && <SplitCaption kind="chat" />}
                      <div
                        className={
                          splitShown ? "relative min-h-0 flex-1" : "contents"
                        }
                      >
                        {(viewMode === "chat" || splitShown) && session && (
                          <ChatView
                            session={session}
                            active
                            hideAgentsBar={agentsShown}
                            onOpenTerminal={() => setViewMode("terminal")}
                            onDeck={setDeckShown}
                            onEmpty={chatEmpty}
                          />
                        )}
                      </div>
                    </div>
                  ) : (
                    viewMode === "chat" &&
                    session && (
                      <ChatView
                        session={session}
                        active
                        hideAgentsBar={agentsShown}
                        onOpenTerminal={() => setViewMode("terminal")}
                        onDeck={setDeckShown}
                        onEmpty={chatEmpty}
                      />
                    )
                  )}

                  {/* Files */}
                  {session?.working_directory && (
                    <div className={viewMode === "files" ? "h-full" : "hidden"}>
                      <FileExplorer
                        sessionId={session.id}
                        active={isFocused && viewMode === "files"}
                        workingDirectory={session.working_directory}
                        fileEditor={fileEditor}
                      />
                    </div>
                  )}

                  {/* Changes */}
                  {viewMode === "git" && session?.working_directory && (
                    <div className="h-full">
                      <GitPanel
                        sessionId={session.id}
                        active={isFocused && viewMode === "git"}
                        workingDirectory={session.working_directory}
                        projectId={currentProject?.id}
                        repositories={projectRepositories}
                      />
                    </div>
                  )}

                  {/* Agents */}
                  {viewMode === "agents" && session && (
                    <AgentsView
                      session={session}
                      active
                      onOpenSession={(id) => onSelectSession?.(id)}
                      onClose={() =>
                        setViewMode(
                          openingView(session.id, session.agent_type, chatDefault)
                        )
                      }
                    />
                  )}

                  {/* Side by side: the terminal's caption and the line */}
                  {splitShown && (
                    <SplitCaption
                      kind="terminal"
                      style={{ gridColumn: 3, gridRow: 1 }}
                    />
                  )}
                  {split === "desk" && (
                    <SplitDivider
                      width={contentWidth}
                      rem={contentBox.rem}
                      ratio={splitRatio}
                      style={{ gridColumn: 2, gridRow: "1 / 3" }}
                    />
                  )}
                  {split === "pages" && (
                    <div
                      aria-hidden
                      data-nx="split-fold"
                      style={{ gridColumn: 2, gridRow: "1 / 3" }}
                    />
                  )}
                </div>
              </ResizablePanel>

              {/* Shell drawer - under main content */}
              {shellDrawerOpen && session?.working_directory && (
                <>
                  <ResizablePanelHandle className="bg-border/30 hover:bg-primary/30 active:bg-primary/50 h-px cursor-row-resize transition-colors" />
                  <ResizablePanel defaultSize={30} minSize={10}>
                    <ShellDrawer
                      open={true}
                      onOpenChange={setShellDrawerOpen}
                      workingDirectory={session.working_directory}
                      sessionId={session.id}
                    />
                  </ResizablePanel>
                </>
              )}
            </ResizablePanelGroup>
          </ResizablePanel>

          {/* Git drawer - right side, full height */}
          {showGitDrawer && session?.working_directory && (
            <>
              <ResizablePanelHandle className="bg-border/30 hover:bg-primary/30 active:bg-primary/50 w-px cursor-col-resize transition-colors" />
              <ResizablePanel defaultSize={30} minSize={10}>
                <GitPanel
                  sessionId={session.id}
                  workingDirectory={session.working_directory}
                  projectId={currentProject?.id}
                  repositories={projectRepositories}
                  onClose={() => setGitDrawerOpen(false)}
                />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
      )}
      {previewHere && session && (
        <div className="min-h-0 flex-1">
          <SessionPreview session={session} />
        </div>
      )}
      <SendMenuDim sessionId={session?.id} />
    </div>
  );
});
