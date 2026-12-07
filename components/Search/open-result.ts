/**
 * M11: what opening a search result does, as plain steps (no stores, no
 * React), so the palette and the page share it and it can be tested.
 * useOpenSearchResult runs the steps; useSearchAction and useChatJump use
 * the small rules below.
 */

import type { PlaceId } from "@/lib/places";
import type { PaletteRun } from "@/lib/palette-actions";
import type { SearchRequest } from "@/stores/searchActions";
import type { WorkspacePage } from "@/stores/workspacePage";
import type { FindRow } from "./find-sources";
import type { OpenResultOptions, SearchResult } from "./types";

export type OpenStep =
  /** Open the session in the focused pane (props.onSelectSession) */
  | { kind: "select"; sessionId: string }
  /** Open it in a pane beside the focused one, in chat */
  | { kind: "beside"; sessionId: string }
  /** Show the session's chat (mobileNavActions.requestViewMode) */
  | { kind: "chat"; sessionId: string }
  /** ReplyContext's jumpTo */
  | { kind: "jump"; sessionId: string; itemId: string; switchView: boolean }
  /** props.onSelectFile, absolute path */
  | { kind: "file"; file: string; line: number }
  /** Run with the active project's runner (same project, script loaded) */
  | { kind: "runScript"; projectId: string; scriptId: string }
  /** The Scripts sheet for another project (or a script not loaded yet) */
  | { kind: "openScripts"; projectId: string }
  /** Go to a place (lib/places-open.ts openPlace) */
  | { kind: "place"; placeId: PlaceId }
  /** New look's project, Settings section or action (lib/palette-run.ts) */
  | { kind: "item"; run: PaletteRun }
  /** A page of its own: a run, a pull request, a to-do, an automation */
  | { kind: "page"; page: WorkspacePage }
  /** A chat on another machine: the tab moves there, onto it */
  | { kind: "away"; target: string; sessionId: string }
  /** A slash command or turn action for the session's views */
  | {
      kind: "request";
      request:
        | Omit<Extract<SearchRequest, { kind: "slash" }>, "at">
        | Omit<Extract<SearchRequest, { kind: "turn" }>, "at">;
    };

export interface OpenContext {
  /** The focused session */
  currentSessionId?: string;
  /** The project whose scripts the runner holds (the focused session's) */
  runnerProjectId?: string | null;
  /** Ids of that project's loaded scripts */
  runnerScriptIds?: readonly string[];
}

/** `root` and a path relative to it, as one absolute path */
export function joinPath(root: string, rel: string): string {
  const clean = rel.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  if (!root) return rel;
  if (!clean) return root;
  return `${root.replace(/\/+$/, "")}/${clean}`;
}

/** Opens `sessionId` unless it's already the focused one */
function openSession(
  sessionId: string,
  ctx: OpenContext,
  beside: boolean | undefined
): OpenStep[] {
  if (beside) return [{ kind: "beside", sessionId }];
  if (sessionId === ctx.currentSessionId) return [];
  return [{ kind: "select", sessionId }];
}

/** The steps for one chosen result, in order */
export function openSteps(
  result: SearchResult,
  ctx: OpenContext,
  { beside, fromKeyboard }: OpenResultOptions = {}
): OpenStep[] {
  switch (result.kind) {
    case "session": {
      const id = result.hit.id;
      return beside
        ? [{ kind: "beside", sessionId: id }]
        : [{ kind: "select", sessionId: id }];
    }
    case "message": {
      const { sessionId, itemId } = result.hit;
      return [
        ...openSession(sessionId, ctx, beside),
        // Beside opens in chat already; the focused pane switches to it
        { kind: "jump", sessionId, itemId, switchView: !beside },
      ];
    }
    case "place":
      return [{ kind: "place", placeId: result.placeId }];
    case "item":
      return [{ kind: "item", run: result.item.run }];
    case "find":
      return findSteps(result.row);
    case "more":
      // The palette shows the rest in place; nothing opens
      return [];
    case "file": {
      const { root, path, line } = result.hit;
      return [{ kind: "file", file: joinPath(root, path), line: line ?? 1 }];
    }
    case "command": {
      const cmd = result.hit;
      if (cmd.kind === "script") {
        const runnable =
          !fromKeyboard &&
          !!ctx.runnerProjectId &&
          cmd.projectId === ctx.runnerProjectId &&
          !!ctx.runnerScriptIds?.includes(cmd.scriptId);
        return runnable
          ? [
              {
                kind: "runScript",
                projectId: cmd.projectId,
                scriptId: cmd.scriptId,
              },
            ]
          : [{ kind: "openScripts", projectId: cmd.projectId }];
      }
      if (cmd.kind === "slash") {
        return [
          ...openSession(cmd.sessionId, ctx, false),
          // The chat's composer takes it: on Files or Git nothing would
          { kind: "chat", sessionId: cmd.sessionId },
          {
            kind: "request",
            request: {
              kind: "slash",
              sessionId: cmd.sessionId,
              command: cmd.command,
            },
          },
        ];
      }
      return [
        ...openSession(cmd.sessionId, ctx, false),
        { kind: "chat", sessionId: cmd.sessionId },
        {
          kind: "request",
          request: {
            kind: "turn",
            sessionId: cmd.sessionId,
            turnNo: cmd.turnNo,
            action: cmd.action,
          },
        },
      ];
    }
  }
}

/** What opening one of Find's extra rows does: its own page, or its machine */
export function findSteps(row: FindRow): OpenStep[] {
  switch (row.kind) {
    case "run":
      return [{ kind: "page", page: { kind: "runs", runId: row.run.id } }];
    case "pull":
      return [
        {
          kind: "page",
          page: { kind: "pulls", repo: row.pull.repo, number: row.pull.number },
        },
      ];
    case "todo":
      return [{ kind: "page", page: { kind: "todos", todoId: row.todo.id } }];
    case "automation":
      return [
        {
          kind: "page",
          page: { kind: "automations", automationId: row.automation.id },
        },
      ];
    case "pipeline":
      return [
        {
          kind: "page",
          page: {
            kind: "project",
            projectId: row.projectId,
            pipeline: row.pipeline.file,
          },
        },
      ];
    case "elsewhere":
      return [
        {
          kind: "away",
          target: row.machine.target,
          sessionId: row.session.id,
        },
      ];
  }
}

/** useSearchAction's test: take it, drop it (stale), or leave it */
export function searchRequestVerdict(
  request: SearchRequest | null,
  sessionId: string,
  kind: SearchRequest["kind"],
  active: boolean,
  ttlMs: number,
  now = Date.now()
): "take" | "drop" | "wait" {
  if (!request) return "wait";
  if (now - request.at > ttlMs) return "drop";
  if (!active || !sessionId) return "wait";
  if (request.kind !== kind || request.sessionId !== sessionId) return "wait";
  return "take";
}

/**
 * A slash command at the start of the composer's text: it replaces a
 * command already there ("/rev" typed, or another one), and the rest stays
 * after it, one space apart
 */
export function prependCommand(
  text: string,
  command: string
): { text: string; caret: number } {
  const cmd = command.endsWith(" ") ? command : `${command} `;
  const rest = text.replace(/^\s*\/\S*\s*/, "").replace(/^\s+/, "");
  return { text: cmd + rest, caret: cmd.length };
}

/** Pages of earlier history a jump may load before giving up */
export const JUMP_MAX_PAGES = 10;
/** A pinned message can be far up a long chat: more pages, more time */
export const JUMP_DEEP_PAGES = 80;
export const JUMP_DEEP_TTL_MS = 60_000;
/** A deep jump with nothing above to load waits this long for the chat */
export const JUMP_SETTLE_MS = 3_000;

/**
 * useChatJump's next move: scroll to the item once it's there, load the
 * page above while it may be in older history, wait for a load in flight,
 * or drop the jump (too old, or nothing more to load)
 */
export function jumpVerdict({
  found,
  ageMs,
  ttlMs,
  canLoad,
  loading,
  pages,
  maxPages = JUMP_MAX_PAGES,
  deep = false,
}: {
  found: boolean;
  ageMs: number;
  ttlMs: number;
  /** Older history exists and a loader was given */
  canLoad: boolean;
  loading: boolean;
  /** Pages already loaded for this jump */
  pages: number;
  /** Pages it may load: JUMP_MAX_PAGES, or JUMP_DEEP_PAGES for a pin */
  maxPages?: number;
  /**
   * A deep jump (a pinned message) says when the item can't be there:
   * nothing above to load once the chat has settled
   */
  deep?: boolean;
}): "scroll" | "load" | "wait" | "drop" | "missing" {
  if (ageMs > ttlMs) return deep ? "missing" : "drop";
  if (found) return "scroll";
  if (loading) return "wait";
  if (canLoad && pages < maxPages) return "load";
  if (deep && !canLoad && ageMs > JUMP_SETTLE_MS) return "missing";
  // The chat may still be loading its latest page: the TTL drops it
  return "wait";
}
