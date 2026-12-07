import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import type { Session } from "@/lib/db";
import type { ViewProps } from "@/components/views/types";
import type { WorkspacePage, WorkspacePageKind } from "@/stores/workspacePage";

export interface PageProps<K extends WorkspacePageKind = WorkspacePageKind> {
  page: Extract<WorkspacePage, { kind: K }>;
  /** What the views have: sessions, projects, statuses and their handlers */
  view: ViewProps;
  /** Opens a session the way this view does (a phone leaves the home too) */
  onOpenSession: (session: Session) => void;
}

/** Each kind loads only when first opened */
export const PAGES: { [K in WorkspacePageKind]: ComponentType<PageProps<K>> } =
  {
    project: dynamic(
      () => import("@/components/ProjectPage").then((m) => m.ProjectPage),
      { ssr: false }
    ),
    new: dynamic(
      () => import("@/components/New/NewPage").then((m) => m.NewPage),
      { ssr: false }
    ),
    agent: dynamic(
      () =>
        import("@/components/BackgroundAgents/AgentDetail").then(
          (m) => m.AgentDetailPage
        ),
      { ssr: false }
    ),
    projectSettings: dynamic(
      () =>
        import("@/components/Projects/ProjectSettingsPage").then(
          (m) => m.ProjectSettingsPage
        ),
      { ssr: false }
    ),
    inbox: dynamic(
      () =>
        import("@/components/Notifications/NeedsYouPage").then(
          (m) => m.NeedsYouPage
        ),
      { ssr: false }
    ),
    running: dynamic(
      () => import("@/components/Running").then((m) => m.RunningPage),
      { ssr: false }
    ),
    mocks: dynamic(
      () => import("@/components/Mocks").then((m) => m.MocksPage),
      { ssr: false }
    ),
    runners: dynamic(
      () => import("@/components/Jobs/RunnersPage").then((m) => m.RunnersPage),
      { ssr: false }
    ),
    all: dynamic(
      () =>
        import("@/components/AllSessions/AllSessionsPage").then(
          (m) => m.AllSessionsPage
        ),
      { ssr: false }
    ),
    now: dynamic(() => import("./NowPage").then((m) => m.NowPage), {
      ssr: false,
    }),
    runs: dynamic(
      () => import("@/components/Runs/RunsPage").then((m) => m.RunsPage),
      { ssr: false }
    ),
    simulator: dynamic(
      () =>
        import("@/components/Simulator/SimulatorPage").then(
          (m) => m.SimulatorPage
        ),
      { ssr: false }
    ),
    pulls: dynamic(
      () => import("@/components/Pulls/PullsPage").then((m) => m.PullsPage),
      { ssr: false }
    ),
    projects: dynamic(
      () =>
        import("@/components/Projects/NextProjectList").then(
          (m) => m.ProjectsPage
        ),
      { ssr: false }
    ),
    todos: dynamic(
      () => import("@/components/Todos/TodosPage").then((m) => m.TodosPage),
      { ssr: false }
    ),
    automations: dynamic(
      () =>
        import("@/components/Automations/AutomationsPage").then(
          (m) => m.AutomationsPage
        ),
      { ssr: false }
    ),
    browser: dynamic(
      () =>
        import("@/components/Browser/BrowserPage").then((m) => m.BrowserPage),
      { ssr: false }
    ),
    work: dynamic(
      () => import("@/components/Coordinator/WorkPage").then((m) => m.WorkPage),
      { ssr: false }
    ),
    library: dynamic(
      () =>
        import("@/components/Coordinator/LibraryPage").then(
          (m) => m.LibraryPage
        ),
      { ssr: false }
    ),
    chatRuns: dynamic(
      () => import("@/components/Dock/RunPage").then((m) => m.RunPage),
      { ssr: false }
    ),
  };
