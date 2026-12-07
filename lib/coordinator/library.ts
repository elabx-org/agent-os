/**
 * Labs' Coordinator chats: the Library, everything the plans' workers
 * delivered as files, across plans, and what runs their workers started
 * kept. The shapes GET /api/coordinator/library sends, what kind a file
 * is, and the page's search, filters and sort. Pure: no server imports.
 */

import type { FileShow, PlanState } from "./types";

/** What a Library file is, from its name (a picture also from its bytes) */
export type LibraryKind =
  | "document"
  | "picture"
  | "code"
  | "data"
  | "other"
  | "run";

export const LIBRARY_KINDS: readonly LibraryKind[] = [
  "document",
  "picture",
  "code",
  "data",
  "other",
  "run",
];

export const KIND_LABEL: Record<LibraryKind, string> = {
  document: "Document",
  picture: "Picture",
  code: "Code",
  data: "Data",
  other: "Other",
  run: "Run output",
};

const PICTURE = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "heic",
  "bmp",
  "ico",
  "tif",
  "tiff",
]);
const DOCUMENT = new Set([
  "md",
  "markdown",
  "txt",
  "pdf",
  "doc",
  "docx",
  "rtf",
  "odt",
  "pages",
  "html",
  "htm",
  "rst",
  "tex",
  "epub",
  "key",
  "ppt",
  "pptx",
]);
const CODE = new Set([
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "py",
  "rb",
  "sh",
  "bash",
  "zsh",
  "swift",
  "kt",
  "go",
  "rs",
  "java",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "m",
  "mm",
  "cs",
  "php",
  "css",
  "scss",
  "vue",
  "svelte",
  "sql",
  "diff",
  "patch",
]);
const DATA = new Set([
  "json",
  "jsonl",
  "csv",
  "tsv",
  "yml",
  "yaml",
  "toml",
  "ini",
  "xml",
  "plist",
  "xls",
  "xlsx",
  "numbers",
  "sqlite",
  "db",
  "parquet",
  "log",
]);

/** "Report.FINAL.md" → "md"; "" when it has none */
export function extOf(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? "";
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : "";
}

/**
 * A delivered file's kind: a picture when it is shown as one (its bytes
 * said so), else by its name
 */
export function kindOf(name: string, show: FileShow): LibraryKind {
  if (show === "image") return "picture";
  const ext = extOf(name);
  if (PICTURE.has(ext)) return "picture";
  if (DOCUMENT.has(ext)) return "document";
  if (CODE.has(ext)) return "code";
  if (DATA.has(ext)) return "data";
  return "other";
}

/** One file in the Library */
export interface LibraryItem {
  /** Unique: "dlv:<plan id>:<item id>" or "run:<run id>:<n>" */
  key: string;
  source: "delivered" | "run";
  /** The name it downloads as */
  name: string;
  /**
   * Where it was, relative to the worker's folder (a delivered file), or
   * the run's kept path; never a path on this server
   */
  path: string;
  kind: LibraryKind;
  /** How it can be shown: a picture, text, or neither */
  show: FileShow;
  size: number;
  /** Its copy is gone (removed after 14 days, or missing) */
  gone: boolean;
  /** When it was delivered or kept */
  at: number;
  planId: string;
  planTitle: string;
  taskId: string;
  taskTitle: string;
  /** The worker chat that delivered it or started the run */
  workerSessionId: string | null;
  workerName: string | null;
  /** The worker ran on this server (not a linked machine) */
  here: boolean;
  /** A delivered file: its newest version's id (the file routes' itemId) */
  itemId: string | null;
  versions: number;
  /** A run output: the run and the kept file's number */
  runId: string | null;
  runTitle: string | null;
  n: number | null;
}

/** A plan as the Library's filter and "Open board" need it */
export interface LibraryPlan {
  id: string;
  title: string;
  /** The coordinator chat (the board opens in its Work) */
  sessionId: string;
  state: PlanState;
}

/** GET /api/coordinator/library */
export interface LibraryResponse {
  items: LibraryItem[];
  /** The plans the items come from, newest first */
  plans: LibraryPlan[];
  /** Labs' Runs is on: run outputs are looked for */
  runs: boolean;
}

export type LibrarySort = "date" | "name";

export interface LibraryQuery {
  /** Matched against the file's name, any case */
  q?: string;
  /** A plan's id, or "all" */
  plan?: string;
  /** A kind, or "all" */
  kind?: LibraryKind | "all";
  sort?: LibrarySort;
}

/** The Library's rows for a search, filters and sort: newest first unless by name */
export function filterLibrary(
  items: readonly LibraryItem[],
  query: LibraryQuery = {}
): LibraryItem[] {
  const q = (query.q ?? "").trim().toLowerCase();
  const plan = query.plan && query.plan !== "all" ? query.plan : null;
  const kind = query.kind && query.kind !== "all" ? query.kind : null;
  const out = items.filter(
    (it) =>
      (!q || it.name.toLowerCase().includes(q)) &&
      (!plan || it.planId === plan) &&
      (!kind || it.kind === kind)
  );
  if (query.sort === "name")
    return out.sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, {
          sensitivity: "base",
          numeric: true,
        }) || b.at - a.at
    );
  return out.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** "14 files from 3 plans" */
export function libraryCountLine(items: readonly LibraryItem[]): string {
  const plans = new Set(items.map((i) => i.planId)).size;
  return `${plural(items.length, "file", "files")} from ${plural(plans, "plan", "plans")}`;
}
