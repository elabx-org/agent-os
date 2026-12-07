"use client";

import type { ComponentType } from "react";
import dynamic from "next/dynamic";
import { ChevronRight } from "lucide-react";
import type { Session } from "@/lib/db";
import { changedFiles, type DockTabId } from "@/lib/dock";
import { runNav } from "@/lib/nav-actions";
import { useGitStatus } from "@/data/git/queries";
import { FileRow, LiveActivity } from "@/components/Session/LiveActivity";
import { NotesPanel } from "@/components/Attention/NotesPanel";
import { attentionKey } from "@/data/attention";
import { jumpTo } from "@/components/ReplyContext/store";

// Labs' iOS Simulator: loaded when the tab is first opened
const SimulatorDockTab = dynamic(
  () =>
    import("@/components/Simulator/SimulatorDockTab").then(
      (m) => m.SimulatorDockTab
    ),
  { ssr: false }
);

// Labs' Browser for chats: loaded when the tab is first opened
const BrowserDockTab = dynamic(
  () =>
    import("@/components/Browser/BrowserDockTab").then((m) => m.BrowserDockTab),
  { ssr: false }
);

// Labs' Coordinator chats: loaded when the tab is first opened
const WorkDockTab = dynamic(
  () =>
    import("@/components/Coordinator/WorkDockTab").then((m) => m.WorkDockTab),
  { ssr: false }
);

// Labs' Runs: this chat's runs, loaded when the tab is first opened
const RunDockTab = dynamic(() => import("./RunPanel").then((m) => m.RunPanel), {
  ssr: false,
});

// The chat's folder, read-only: loaded when the tab is first opened
const FilesDockTab = dynamic(
  () => import("./FilesPanel").then((m) => m.FilesPanel),
  { ssr: false }
);

/** What the Activity tab shows: Live activity without its heading */
function ActivityTab({ session }: { session: Session }) {
  return (
    <LiveActivity
      session={session}
      variant="rail"
      part="activity"
      className="flex-1"
    />
  );
}

/** Every file changed in the session's folder, and the way to review them */
function ChangesTab({ session }: { session: Session }) {
  // The same query (and shared poll) the rail and the title bar use
  const { data } = useGitStatus(session.working_directory ?? "");
  const files = changedFiles(data);
  return (
    <div
      data-nx-page=""
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-[18px] py-4"
    >
      {files.length === 0 ? (
        <p className="text-muted-foreground text-[13px]">No changes yet</p>
      ) : (
        <>
          {files.map((file) => (
            <FileRow key={file.path} file={file} fullPath letter />
          ))}
          <button
            type="button"
            onClick={() => runNav("git")}
            className="nx-row text-foreground mt-2 justify-between"
          >
            Review changes
            <ChevronRight
              aria-hidden
              className="text-muted-foreground h-4 w-4"
            />
          </button>
        </>
      )}
    </div>
  );
}

/** The owner's note and pinned messages (the new look's marks) */
function NotesTab({ session }: { session: Session }) {
  return (
    <div
      data-nx-page=""
      className="flex min-h-0 flex-1 flex-col px-[18px] py-4"
    >
      <NotesPanel
        markKey={attentionKey(session.id)}
        touch={false}
        onJump={(itemId) =>
          jumpTo(session.id, itemId, { deep: true, switchView: true })
        }
      />
    </div>
  );
}

/**
 * Each dock tab's body. Exhaustive over DockTabId, so a tab added to
 * lib/dock.ts needs its body here
 */
export const DOCK_BODIES: Record<
  DockTabId,
  ComponentType<{ session: Session }>
> = {
  activity: ActivityTab,
  changes: ChangesTab,
  notes: NotesTab,
  run: RunDockTab,
  simulator: SimulatorDockTab,
  browser: BrowserDockTab,
  files: FilesDockTab,
  work: WorkDockTab,
};
