"use client";

import { SimulatorAvailability } from "@/components/Simulator/SimulatorAvailability";
import { useEffect, useMemo, type CSSProperties } from "react";
import { useSnapshot } from "valtio";
import { SessionList } from "@/components/SessionList";
import { ProjectList } from "@/components/Projects";
import { NextProjectList } from "@/components/Projects/NextProjectList";
import { MissionControl } from "@/components/MissionControl";
import { NewSurfaceHost } from "@/components/New/NewSurface";
import { BringInHost } from "@/components/BringIn/BringInSheet";
import { ProjectSettingsHost } from "@/components/Projects/ProjectSettingsDialog";
import { StartServerDialog } from "@/components/DevServers/StartServerDialog";
import { PaneLayout } from "@/components/PaneLayout";
import { SearchHost } from "@/components/Search/SearchHost";
import type { ViewProps } from "./types";
import { fileOpenActions } from "@/stores/fileOpen";
import { mobileNavStore } from "@/stores/mobileNav";
import { ControlColumn } from "@/components/ControlColumn";
import { LiveSheet } from "@/components/ControlColumn/LiveSheet";
import { useRunningFlag } from "@/hooks/useRunningFlag";
import { useLookFlags } from "@/hooks/useLookFlags";
import { useSideRail } from "@/hooks/useSideRail";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { isNative, nativeCaps } from "@/lib/native-bridge";
import { dropHome, setHome, surfaceStore } from "@/stores/surface";
import { runNav } from "@/lib/nav-actions";
import { runningStore } from "@/stores/running";
import { placesStore } from "@/stores/places";
import { loadDuoPreview } from "@/stores/duoPreview";
import { cn } from "@/lib/utils";
import { WorkspacePage } from "@/components/WorkspacePage";
import { workspacePageStore } from "@/stores/workspacePage";
import { useNeedsYouPage } from "@/components/Notifications/NeedsYouPage";

export function MobileView(props: ViewProps) {
  const {
    sessions,
    projects,
    sessionStatuses,
    sidebarOpen,
    setSidebarOpen,
    activeSession,
    focusedActiveTab,
    showQuickSwitcher,
    setShowQuickSwitcher,
    attachToSession,
    openSessionInNewTab,
    handleNewSessionInProject,
    handleOpenTerminal,
    handleSessionCreated,
    handleCreateProject,
    handleStartDevServer,
    handleCreateDevServer,
    startDevServerProject,
    setStartDevServerProjectId,
    renderPane,
  } = props;
  const native = isNative();
  const mode = useLayoutMode();
  // The iOS app puts this navigation in the system's own bar
  const railWidth = useSideRail(!native);
  // Without a system column the column is a bar: the tabletop's on the base,
  // else the phone's tab bar. Inside the app only for builds that draw the
  // column from the spec (they hide theirs where the page draws a bar)
  const bar: "hbar" | "tabs" | null =
    native && !nativeCaps().column
      ? null
      : mode === "tabletop"
        ? "hbar"
        : railWidth
          ? null
          : !native || mode === "phone"
            ? "tabs"
            : null;
  const showBar = !!bar;

  useEffect(loadDuoPreview, []);

  useEffect(() => {
    mobileNavStore.statuses = sessionStatuses;
  }, [sessionStatuses]);

  useEffect(() => {
    // The column, the bar or the iOS app's own bar is always showing here
    mobileNavStore.railActive = true;
    mobileNavStore.railWidth = railWidth;
    return () => {
      mobileNavStore.railWidth = 0;
    };
  }, [railWidth]);

  const { page } = useSnapshot(workspacePageStore);
  const pageOpen = !!page;
  const { behind } = useSnapshot(surfaceStore);
  const { enabled: running } = useSnapshot(runningStore);
  const { runs, newLook } = useSnapshot(placesStore);
  // Needs you is a page here, over the home like the others
  useNeedsYouPage(true);
  useRunningFlag();
  useLookFlags();

  // A page covers the pane too
  useEffect(() => {
    mobileNavStore.homeOpen = sidebarOpen || pageOpen;
    return () => {
      mobileNavStore.homeOpen = false;
    };
  }, [sidebarOpen, pageOpen]);

  // The home itself, for the surface (a page over it is the page)
  useEffect(() => setHome(sidebarOpen), [sidebarOpen]);
  useEffect(() => dropHome, []);

  const { request: viewRequest } = useSnapshot(mobileNavStore);
  // Picking a view in the column or bar leaves the home for the session
  const hasSession = !!focusedActiveTab?.sessionId;
  useEffect(() => {
    if (viewRequest && hasSession) setSidebarOpen(false);
  }, [viewRequest, hasSession, setSidebarOpen]);
  const projectNames = useMemo(
    () =>
      Object.fromEntries(
        projects
          .filter((p) => p.name !== "Uncategorized")
          .map((p) => [p.id, p.name])
      ),
    [projects]
  );

  // The Projects tab: a project opens its page over the home; the old tree
  // stays one row away for managing sessions. Labs' New look: the new list
  const projectList = newLook ? (
    <NextProjectList
      sessions={sessions}
      projects={projects}
      sessionStatuses={sessionStatuses}
      onNewSession={handleNewSessionInProject}
      onOpenTerminal={handleOpenTerminal}
      onStartDevServer={handleStartDevServer}
    />
  ) : (
    <ProjectList
      sessions={sessions}
      projects={projects}
      sessionStatuses={sessionStatuses}
      onNewSession={handleNewSessionInProject}
      onOpenTerminal={handleOpenTerminal}
      onStartDevServer={handleStartDevServer}
      allSessions={
        <SessionList
          activeSessionId={focusedActiveTab?.sessionId || undefined}
          sessionStatuses={sessionStatuses}
          onSelect={(id) => {
            const session = sessions.find((s) => s.id === id);
            if (session) attachToSession(session);
            setSidebarOpen(false);
          }}
          onOpenInTab={(id) => {
            const session = sessions.find((s) => s.id === id);
            if (session) openSessionInNewTab(session);
            setSidebarOpen(false);
          }}
          onNewSessionInProject={handleNewSessionInProject}
          onOpenTerminal={handleOpenTerminal}
          onStartDevServer={handleStartDevServer}
          onCreateDevServer={handleCreateDevServer}
        />
      }
    />
  );

  // The home and pages: a full screen beside the column or above the bar
  const layerClass = cn(
    "bg-background fixed inset-0 z-40 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)]",
    !railWidth && "pr-[env(safe-area-inset-right)]",
    !showBar && "pb-[env(safe-area-inset-bottom)]"
  );
  // The tab bar floats: the layer goes under it, so the pane doesn't show
  // around the glass, and its content stops above it
  const layerStyle = railWidth
    ? { right: railWidth }
    : bar === "tabs"
      ? { paddingBottom: "var(--control-bar-h, 0px)" }
      : showBar
        ? { bottom: "var(--control-bar-h, 0px)" }
        : undefined;

  // The home scrolls on under the glass (E-iPhone): its list pads itself
  // with --home-pad-b instead
  const homeStyle =
    !railWidth && bar === "tabs"
      ? ({ "--home-pad-b": "var(--control-bar-h, 0px)" } as CSSProperties)
      : layerStyle;

  return (
    <main
      className="bg-background flex h-dvh flex-col overflow-hidden"
      style={railWidth ? { paddingRight: railWidth } : undefined}
    >
      {/* Labs' iOS Simulator in the column's More (nothing while off) */}
      <SimulatorAvailability />
      {railWidth > 0 && !bar && (
        <ControlColumn variant="column" sideRailWidth={railWidth} />
      )}
      {/* The home: a page of its own rather than a drawer, the same in the
          app and a browser. The column or bar stays beside it */}
      {sidebarOpen && (
        // Out of reach while a page covers it
        <div className={layerClass} style={homeStyle} inert={pageOpen}>
          <MissionControl
            sessions={sessions}
            sessionStatuses={sessionStatuses}
            projectNames={projectNames}
            activeSessionId={focusedActiveTab?.sessionId || undefined}
            onOpenSession={(session) => {
              attachToSession(session);
              setSidebarOpen(false);
            }}
            // New and the way back are in the column, the bar or the
            // iOS app's own bar; the phone's tab bar has no way back to
            // the session left under Now, so the page has it
            onClose={
              bar === "tabs" && behind ? () => runNav("resume") : undefined
            }
            // Nor anywhere for Labs' Running but a session's bar
            onRunning={
              bar === "tabs" && running ? () => runNav("running") : undefined
            }
            // Labs' Runs, the same way
            onRuns={bar === "tabs" && runs ? () => runNav("runs") : undefined}
            projectsView={projectList}
          />
        </div>
      )}

      {/* A workspace page: over the home it was opened from, so back
          shows the home again */}
      {pageOpen && (
        <div className={layerClass} style={layerStyle}>
          <WorkspacePage
            view={props}
            onOpenSession={(session) => {
              attachToSession(session);
              setSidebarOpen(false);
            }}
          />
        </div>
      )}

      {/* Terminal fills the screen; out of reach while a page covers it */}
      <div className="min-h-0 w-full flex-1" inert={pageOpen}>
        <PaneLayout renderPane={renderPane} />
      </div>
      {bar && <ControlColumn variant={bar} />}
      <LiveSheet session={activeSession} />

      {/* Dialogs */}
      <NewSurfaceHost
        projects={projects}
        onCreated={handleSessionCreated}
        onCreateProject={handleCreateProject}
      />
      <BringInHost projects={projects} onCreated={handleSessionCreated} />
      <ProjectSettingsHost />
      <SearchHost
        sessions={sessions}
        open={showQuickSwitcher}
        onOpenChange={setShowQuickSwitcher}
        currentSessionId={focusedActiveTab?.sessionId ?? undefined}
        activeSessionWorkingDir={activeSession?.working_directory ?? undefined}
        onSelectSession={(sessionId) => {
          const session = sessions.find((s) => s.id === sessionId);
          if (session) attachToSession(session);
          setSidebarOpen(false);
        }}
        onSelectFile={(file, line) => {
          // Search results pass absolute paths; others are relative to the session folder
          const absolutePath = file.startsWith("/")
            ? file
            : activeSession?.working_directory
              ? `${activeSession.working_directory}/${file.replace(/^\.\//, "")}`
              : file;
          fileOpenActions.requestOpen(absolutePath, line);
        }}
      />
      {startDevServerProject && (
        <StartServerDialog
          project={startDevServerProject}
          projectDevServers={startDevServerProject.devServers}
          onStart={handleCreateDevServer}
          onClose={() => setStartDevServerProjectId(null)}
        />
      )}
    </main>
  );
}
