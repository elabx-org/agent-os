"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ListTodo, Plus } from "lucide-react";
import { useSnapshot } from "valtio";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import { confirmAction } from "@/components/ui/confirm";
import {
  useSpreadFold,
  useSpreadPages,
} from "@/components/views/SessionSpread";
import type { PageProps } from "@/components/WorkspacePage/pages";
import { showPull } from "@/components/Pulls/nav";
import { useTodos, useTodoWrite } from "@/data/todos";
import { useViewport } from "@/hooks/useViewport";
import { runNav } from "@/lib/nav-actions";
import {
  groupByColumn,
  stepIndex,
  todosSubline,
  type TodoLook,
} from "@/lib/todos/rules";
import {
  COLUMN_LABEL,
  TODO_COLUMNS,
  type Todo,
  type TodoColumn,
} from "@/lib/todos/types";
import { cn } from "@/lib/utils";
import { setMacPageDetail } from "@/stores/macHost";
import { placesStore } from "@/stores/places";
import { filterTodos, NO_PROJECT, sortTodos } from "@/lib/todos/view";
import { HERE } from "@/lib/todos/types";
import { StartSheet, type StartWish } from "./StartSheet";
import { TodoCard, TodoMark, whereLine, type TodoActions } from "./TodoCard";
import { TodoDetail } from "./TodoDetail";
import { TodoFilterBar, useTodoFilters } from "./TodoFilters";
import { TodoForm } from "./TodoForm";
import { TodoQuestion } from "./TodoQuestion";
import { showTodo, showTodoList } from "./nav";
import { useToday } from "./useToday";
import { useTodoWorld } from "./useTodoWorld";

type ViewKind = "list" | "board";
/** The list's filter on a phone and the closed Duo, as the plan draws it */
type ListFilter = "all" | "needs" | "working" | "review";

const VIEW_KEY = "agentos:todos-view";
const COLUMN_KEY = "agentos:todos-column";
/** The list's order: what needs you first */
const LIST_ORDER: TodoColumn[] = ["needs", "working", "review", "todo", "done"];
/** Done shows this many before "more" */
const DONE_SHOWN = 10;

function saved<T extends string>(key: string, allowed: readonly T[], or: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {}
  return or;
}
function keep(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {}
}

/** The page's width, measured before it paints */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

interface Item {
  todo: Todo;
  look: TodoLook;
}

/** Two choices in a pill: List | Board, All | Needs you … */
function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  compact,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; count?: number }[];
  onChange: (v: T) => void;
  compact: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "flex flex-none gap-0.5",
        compact
          ? "bg-nx-b2 rounded-[16px] p-[3px]"
          : "seg bg-foreground/[0.06] [&>button]:h-[38px] [&>button]:whitespace-nowrap"
      )}
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          aria-label={o.count ? `${o.label}, ${o.count}` : o.label}
          onClick={() => onChange(o.id)}
          className={cn(
            compact &&
              "text-nx-t2 aria-pressed:bg-nx-b4 aria-pressed:text-foreground h-6 rounded-[13px] px-3 text-[length:var(--nx-fs)] font-medium whitespace-nowrap"
          )}
        >
          {o.label}
          {!!o.count && (
            <span className="text-muted-foreground ml-1.5 tabular-nums">
              {o.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** The plain-words empty state */
function Empty({ touch }: { touch: boolean }) {
  return (
    <div
      data-todos-empty
      className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center"
    >
      <span className="bg-foreground/[0.06] text-muted-foreground grid h-12 w-12 place-items-center rounded-full">
        <ListTodo aria-hidden className="h-6 w-6" />
      </span>
      <p
        className={cn(
          "text-nx-t2 max-w-[340px]",
          touch ? "text-[15px]" : "text-[length:var(--nx-fs)]"
        )}
      >
        Nothing to do yet. Add a to-do: one line is enough. When you start one,
        it becomes a chat on the machine you pick, and its card follows that
        chat.
      </p>
    </div>
  );
}

/**
 * Labs' To-dos: things the owner wants done, as a list or a board whose
 * columns are their states (To do, Working, Needs you, Review, Done). A
 * started to-do follows its chat. Desktop: the board's five columns, one
 * to-do beside it. The open Duo: the list or one column on the left page,
 * the to-do on the right. A phone and the closed Duo: one column at a time,
 * a to-do on its own page
 */
export function TodosPage({ page, view, onOpenSession }: PageProps<"todos">) {
  const layout = useRunsLayout();
  const { bar, mode } = layout;
  const { isTouch } = useViewport();
  const touch = isTouch || mode !== "desktop";
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const pages = useSpreadPages(ref, useSpreadFold());
  const short = mode === "phone" || mode === "duo-closed";
  const { pullRequests } = useSnapshot(placesStore);
  const world = useTodoWorld(view, onOpenSession);
  const query = useTodos(true);
  const write = useTodoWrite();
  const [viewKind, setViewKind] = useState<ViewKind>(() =>
    saved(VIEW_KEY, ["list", "board"], "board")
  );
  const [column, setColumn] = useState<TodoColumn>(() =>
    saved(COLUMN_KEY, TODO_COLUMNS, "todo")
  );
  const [filter, setFilter] = useState<ListFilter>("all");
  const [filters, setFilters] = useTodoFilters();
  const today = useToday();
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState<Todo | null>(null);
  const [wish, setWish] = useState<StartWish | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: string | null } | null>(
    null
  );

  const split = pages
    ? "spread"
    : mode === "desktop" && width >= 1000
      ? "desk"
      : null;

  const todos = useMemo(() => query.data ?? [], [query.data]);
  const projectChoices = useMemo(() => {
    const names = new Map<string, string>();
    for (const t of todos)
      if (t.projectName) names.set(t.projectName.toLowerCase(), t.projectName);
    // This server's projects too, so a project can be picked before it has
    // a to-do
    for (const p of world.projectsOn(HERE) ?? [])
      if (!names.has(p.name.toLowerCase()))
        names.set(p.name.toLowerCase(), p.name);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }, [todos, world]);
  const items = useMemo<Item[]>(
    () =>
      filterTodos(
        todos.map((todo) => ({ todo, look: world.look(todo) })),
        filters,
        today
      ),
    [todos, filters, today, world]
  );
  // Each column in the chosen order ("Your order": the board's own)
  const groups = useMemo(() => {
    const g = groupByColumn(items);
    if (filters.sort === "order") return g;
    for (const c of TODO_COLUMNS) g[c] = sortTodos(g[c], filters.sort);
    return g;
  }, [items, filters.sort]);
  const reorderable = filters.sort === "order";
  const counts = useMemo(() => {
    const out = {} as Record<TodoColumn, number>;
    for (const c of TODO_COLUMNS) out[c] = groups[c].length;
    return out;
  }, [groups]);
  const todoIds = groups.todo.map((i) => i.todo.id);
  const startWith = (todo: Todo, w: StartWish | null) => {
    setWish(w);
    setStarting(todo);
  };

  const subline = query.data ? todosSubline(counts) : "";
  useEffect(() => {
    setMacPageDetail(subline || null);
    return () => setMacPageDetail(null);
  }, [subline]);

  const selected = page.todoId
    ? (items.find((i) => i.todo.id === page.todoId) ??
      (() => {
        const todo = todos.find((t) => t.id === page.todoId);
        return todo ? { todo, look: world.look(todo) } : null;
      })())
    : null;

  const run = async (
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body?: unknown
  ) => {
    setLine(null);
    const result = await write(path, method, body);
    if (!result.ok) setLine(result.line);
    return result.ok;
  };

  const actionsFor = (
    todo: Todo
  ): TodoActions & {
    openPull?: (() => void) | null;
  } => {
    const pull = world.pullOf(todo);
    const at = todoIds.indexOf(todo.id);
    const isTodo = todo.state === "todo";
    return {
      open: () => showTodo(todo.id, !!split),
      start: isTodo ? () => startWith(todo, null) : undefined,
      openChat: world.openChat(todo),
      openPull: pull
        ? pull.repo && pullRequests
          ? () => showPull(pull.repo!, pull.number, false)
          : pull.url
            ? () => window.open(pull.url!, "_blank", "noopener,noreferrer")
            : null
        : null,
      up:
        isTodo && reorderable && at > 0
          ? () =>
              void run(`/api/todos/${todo.id}`, "PATCH", {
                position: stepIndex(todoIds, todo.id, -1)!,
              })
          : undefined,
      down:
        isTodo && reorderable && at >= 0 && at < todoIds.length - 1
          ? () =>
              void run(`/api/todos/${todo.id}`, "PATCH", {
                position: stepIndex(todoIds, todo.id, 1)!,
              })
          : undefined,
      done:
        todo.state !== "done"
          ? () => void run(`/api/todos/${todo.id}/done`, "POST")
          : undefined,
      reopen:
        todo.state === "done"
          ? () => void run(`/api/todos/${todo.id}/reopen`, "POST")
          : undefined,
      remove: () =>
        void (async () => {
          const ok = await confirmAction({
            title: "Delete this to-do?",
            message: todo.chat
              ? `"${todo.title}" goes from the list. Its chat stays.`
              : `"${todo.title}" goes from the list.`,
            confirmLabel: "Delete",
            destructive: true,
          });
          if (!ok) return;
          if (await run(`/api/todos/${todo.id}`, "DELETE"))
            if (page.todoId === todo.id) showTodoList();
        })(),
    };
  };

  // Desktop: drag within To do to reorder (in your order), onto Working or
  // a project to start it (the start sheet asks first). Never on touch
  const dragFor = (todo: Todo) =>
    touch || todo.state !== "todo"
      ? undefined
      : {
          over: reorderable && drag?.over === todo.id && drag.id !== todo.id,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", todo.id);
            setDrag({ id: todo.id, over: null });
          },
          onDragOver: (e: React.DragEvent) => {
            if (!drag || !reorderable) return;
            e.preventDefault();
            if (drag.over !== todo.id) setDrag({ ...drag, over: todo.id });
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            if (drag && reorderable && drag.id !== todo.id) {
              const without = todoIds.filter((id) => id !== drag.id);
              void run(`/api/todos/${drag.id}`, "PATCH", {
                position: without.indexOf(todo.id),
              });
            }
            setDrag(null);
          },
          onDragEnd: () => setDrag(null),
        };

  // The chat's question, answered on the card when it is on this machine
  const questionFor = (item: Item) =>
    item.look.asking && item.todo.chat && world.chatHere(item.todo) ? (
      <TodoQuestion
        sessionId={item.todo.chat.sessionId}
        title={item.todo.title}
        touch={touch}
        onOpenChat={world.openChat(item.todo)}
      />
    ) : undefined;

  const card = (item: Item, board: boolean) => (
    <TodoCard
      key={item.todo.id}
      todo={item.todo}
      look={item.look}
      where={whereLine(item.todo, world.machineName)}
      actions={actionsFor(item.todo)}
      touch={touch}
      board={board}
      today={today}
      question={questionFor(item)}
      selected={!!split && page.todoId === item.todo.id}
      drag={mode === "desktop" ? dragFor(item.todo) : undefined}
    />
  );

  // While a to-do is dragged: In progress and this server's projects take
  // the drop, and the start sheet asks before anything starts. Laid over
  // the page's foot, so the card being dragged doesn't move
  const dropProjects = world.projectsOn(HERE) ?? [];
  const dropTarget = (key: string, onDrop: (todo: Todo) => void) => ({
    "data-todo-drop": key,
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (drag.over !== key) setDrag({ ...drag, over: key });
    },
    onDragLeave: () => {
      if (drag?.over === key) setDrag({ ...drag, over: null });
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const todo = drag ? todos.find((t) => t.id === drag.id) : null;
      setDrag(null);
      if (todo && todo.state === "todo") onDrop(todo);
    },
  });
  const dropStrip = drag && (
    <div
      data-todo-drop-strip
      className="border-nx-ln bg-nx-b1 absolute inset-x-3 bottom-3 z-10 flex min-w-0 flex-wrap items-center gap-1.5 rounded-[12px] border border-dashed p-2 shadow-lg"
    >
      <span className="text-nx-t3 px-1 text-[length:var(--nx-fs-sm)]">
        Drop to start it:
      </span>
      {[
        { key: "working", label: COLUMN_LABEL.working, project: undefined },
        ...dropProjects.map((p) => ({
          key: `project:${p.name}`,
          label: p.name,
          project: p.name,
        })),
      ].map((t) => (
        <span
          key={t.key}
          {...dropTarget(t.key, (todo) =>
            startWith(
              todo,
              t.project ? { target: HERE, projectName: t.project } : null
            )
          )}
          className={cn(
            "bg-nx-b2 border-nx-ln max-w-[200px] truncate rounded-full border px-2.5 py-1 text-[length:var(--nx-fs-sm)]",
            drag.over === t.key && "border-primary bg-nx-acbg"
          )}
        >
          {t.label}
        </span>
      ))}
    </div>
  );

  const addForm = (
    <div
      className={cn(
        "bg-nx-b2 border-nx-ln rounded-[10px] border",
        touch ? "p-3" : "p-2"
      )}
    >
      <TodoForm
        // A new to-do starts in the project the page is narrowed to
        key={filters.project}
        world={world}
        defaultProject={
          filters.project && filters.project !== NO_PROJECT
            ? filters.project
            : undefined
        }
        touch={touch}
        autoFocus={adding}
        onDone={() => setAdding(false)}
        onCancel={() => setAdding(false)}
      />
    </div>
  );

  const doneMore = Math.max(0, groups.done.length - DONE_SHOWN);
  const columnBody = (c: TodoColumn, board: boolean) => {
    const list = c === "done" ? groups.done.slice(0, DONE_SHOWN) : groups[c];
    return (
      <>
        {list.map((i) => card(i, board))}
        {c === "done" && doneMore > 0 && (
          <p className="text-nx-t3 px-1.5 text-[13px]">{doneMore} more done</p>
        )}
      </>
    );
  };

  const heading = (c: TodoColumn, extra?: React.ReactNode) => (
    <h3
      className={cn(
        "flex min-w-0 items-center gap-2 px-1 font-semibold",
        touch ? "text-[15px]" : "text-[length:var(--nx-fs)]"
      )}
    >
      <TodoMark column={c} />
      {COLUMN_LABEL[c]}
      <span className="text-nx-t3 font-medium tabular-nums">{counts[c]}</span>
      <span className="flex-1" />
      {extra}
    </h3>
  );

  const loading = query.isPending;
  const failed = query.error ? (query.error as Error).message : null;
  const none = !loading && !failed && todos.length === 0;

  // The list: needs you first, each state under its heading
  const listView = (shownFilter: ListFilter) => (
    <div className="flex min-w-0 flex-col gap-4" data-todos-view="list">
      {(adding || none) && addForm}
      {none && <Empty touch={touch} />}
      {LIST_ORDER.filter(
        (c) =>
          (shownFilter === "all" || c === shownFilter) && groups[c].length > 0
      ).map((c) => (
        <section
          key={c}
          aria-label={COLUMN_LABEL[c]}
          className="flex min-w-0 flex-col gap-1"
        >
          {heading(c)}
          <div className="flex min-w-0 flex-col gap-0.5">
            {columnBody(c, false)}
          </div>
        </section>
      ))}
      {!none && shownFilter !== "all" && groups[shownFilter].length === 0 && (
        <p className="text-nx-t3 px-1 text-[15px]">
          Nothing in {COLUMN_LABEL[shownFilter]}.
        </p>
      )}
    </div>
  );

  // One column at a time, with the switcher above (touch, the Duo's page)
  const oneColumn = (
    <div className="flex min-w-0 flex-col gap-3" data-todos-view="column">
      <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none]">
        <Segments
          label="Column"
          value={column}
          options={TODO_COLUMNS.map((c) => ({
            id: c,
            label: COLUMN_LABEL[c],
            count: counts[c],
          }))}
          onChange={(c) => {
            setColumn(c);
            keep(COLUMN_KEY, c);
          }}
          compact={false}
        />
      </div>
      {column === "todo" && (adding || none) && addForm}
      {none && <Empty touch={touch} />}
      <div className="flex min-w-0 flex-col gap-1.5">
        {columnBody(column, true)}
      </div>
      {!none && groups[column].length === 0 && (
        <p className="text-nx-t3 px-1 text-[15px]">
          Nothing in {COLUMN_LABEL[column]}.
        </p>
      )}
    </div>
  );

  // The desktop board: every column side by side
  const board = (
    <div
      data-todos-view="board"
      className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-auto overscroll-contain pb-4"
    >
      {TODO_COLUMNS.map((c) => (
        <section
          key={c}
          aria-label={COLUMN_LABEL[c]}
          data-todos-column={c}
          onDragOver={
            c === "working" && drag
              ? (e) => {
                  e.preventDefault();
                }
              : undefined
          }
          onDrop={
            c === "working" && drag
              ? (e) => {
                  e.preventDefault();
                  const todo = todos.find((t) => t.id === drag.id);
                  setDrag(null);
                  if (todo && todo.state === "todo") startWith(todo, null);
                }
              : undefined
          }
          className="bg-nx-b1 flex w-[244px] flex-none flex-col gap-1.5 self-start rounded-[12px] p-2"
        >
          {heading(
            c,
            c === "todo" && (
              <button
                type="button"
                aria-label="Add a to-do"
                onClick={() => setAdding(true)}
                className="text-nx-t3 hover:bg-nx-b3 hover:text-foreground grid h-[24px] w-[24px] place-items-center rounded-full"
              >
                <Plus aria-hidden className="h-4 w-4" />
              </button>
            )
          )}
          {c === "todo" && (adding || none) && addForm}
          {columnBody(c, true)}
          {c === "todo" && !adding && !none && (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="text-nx-t3 hover:text-foreground flex h-[30px] items-center gap-1.5 px-1.5 text-[length:var(--nx-fs-sm)]"
            >
              <Plus aria-hidden className="h-3.5 w-3.5" />
              Add a to-do
            </button>
          )}
          {c === "working" && drag && (
            <p className="border-nx-ln text-nx-t3 rounded-[10px] border border-dashed px-2 py-3 text-center text-[length:var(--nx-fs-sm)]">
              Drop a to-do here to start a chat for it
            </p>
          )}
        </section>
      ))}
    </div>
  );

  const newButton = (
    <button
      type="button"
      onClick={() => {
        setAdding(true);
        if (short && viewKind === "board") setColumn("todo");
      }}
      className={cn(
        "pill pill-secondary inline-flex flex-none items-center gap-1.5 whitespace-nowrap",
        bar
          ? "h-[var(--nx-btn-sm)] px-2.5 text-[length:var(--nx-fs-sm)]"
          : "h-[38px] px-3.5 text-[14px]"
      )}
    >
      <Plus aria-hidden className="h-3.5 w-3.5" />
      New to-do
    </button>
  );

  const viewSwitch = (
    <Segments
      label="Show as"
      value={viewKind}
      options={[
        { id: "list", label: "List" },
        { id: "board", label: "Board" },
      ]}
      onChange={(v) => {
        setViewKind(v);
        keep(VIEW_KEY, v);
      }}
      compact={bar}
    />
  );

  const filterBar = (
    <TodoFilterBar
      filters={filters}
      onChange={setFilters}
      projects={projectChoices}
      wide={mode === "desktop" && !touch}
      touch={touch}
    />
  );

  const back = layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  const header = bar ? (
    <header className="border-border flex h-[var(--nx-topbar)] flex-none items-center gap-2.5 overflow-hidden border-b px-3.5">
      <h1 className="flex-none text-[0.875rem] font-semibold">To-dos</h1>
      {viewSwitch}
      <span className="text-nx-t3 hidden min-w-0 truncate text-[length:var(--nx-fs-sm)] min-[1100px]:inline">
        {subline}
      </span>
      <span className="min-w-0 flex-1" />
      {newButton}
    </header>
  ) : (
    <header className="flex min-w-0 flex-none flex-col gap-3">
      {back}
      <div className="flex min-w-0 items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="t-large">To-dos</h1>
          <p className="text-muted-foreground min-h-[20px] truncate text-[14px]">
            {subline}
          </p>
        </div>
        {newButton}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {viewSwitch}
      </div>
      {filterBar}
      {short && viewKind === "list" && (
        <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none]">
          <Segments
            label="Show"
            value={filter}
            options={[
              { id: "all", label: "All" },
              { id: "needs", label: "Needs you", count: counts.needs },
              { id: "working", label: "Working", count: counts.working },
              { id: "review", label: "Review", count: counts.review },
            ]}
            onChange={setFilter}
            compact={false}
          />
        </div>
      )}
    </header>
  );

  const notice = (failed || line) && (
    <p
      role="status"
      className="text-nx-bad px-1 text-[14px] [overflow-wrap:anywhere]"
    >
      {line ?? failed}
    </p>
  );
  const reading = loading ? (
    <p className="text-nx-t3 px-1 text-[15px]">Reading to-dos…</p>
  ) : (
    !none &&
    items.length === 0 && (
      <p data-todos-no-match className="text-nx-t3 px-1 text-[15px]">
        No to-do matches these filters.
      </p>
    )
  );

  const detailOf = (
    item: Item,
    onBack: (() => void) | undefined,
    pad: string
  ) => (
    <TodoDetail
      key={item.todo.id}
      todo={item.todo}
      look={item.look}
      world={world}
      actions={actionsFor(item.todo)}
      touch={touch}
      onBack={onBack}
      pad={pad}
      today={today}
      question={questionFor(item)}
    />
  );
  const pick = (
    <div className="text-nx-t3 flex flex-1 items-center justify-center px-6 text-center text-[15px]">
      Pick a to-do to read it, start it or follow its chat.
    </div>
  );

  let content: React.ReactNode;
  if (split === "spread" && pages) {
    content = (
      <div className="flex min-h-0 flex-1">
        <div
          className="flex min-h-0 flex-none flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pt-5 pb-6"
          style={{ width: pages.left }}
        >
          {header}
          {notice}
          {reading}
          {viewKind === "list" ? listView("all") : oneColumn}
        </div>
        <div aria-hidden style={{ width: pages.gutter }} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? detailOf(selected, undefined, "px-5 pt-5") : pick}
        </div>
      </div>
    );
  } else if (selected && split !== "desk") {
    content = detailOf(
      selected,
      layout.column ? undefined : showTodoList,
      pagePad(mode)
    );
  } else if (mode === "desktop") {
    const main = (
      <div
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col gap-3",
          bar ? "px-3 pt-3" : "px-6 pt-4"
        )}
      >
        {bar && filterBar}
        {notice}
        {reading}
        {dropStrip}
        {viewKind === "board" ? (
          board
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6">
            <div className="max-w-[760px]">{listView("all")}</div>
          </div>
        )}
      </div>
    );
    content = (
      <>
        {bar ? (
          header
        ) : (
          <div className={cn("flex-none pb-3", pagePad(mode))}>{header}</div>
        )}
        <div className="border-border flex min-h-0 flex-1 border-t">
          {main}
          {selected && split === "desk" && (
            <aside
              aria-label="To-do"
              className="border-border flex min-h-0 w-[400px] flex-none flex-col border-l"
            >
              {detailOf(selected, showTodoList, "px-5 pt-4")}
            </aside>
          )}
        </div>
      </>
    );
  } else {
    content = (
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
          pagePad(mode)
        )}
      >
        {header}
        {notice}
        {reading}
        {viewKind === "list" ? listView(short ? filter : "all") : oneColumn}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      data-todos-page={split ?? (selected ? "detail" : "list")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {content}
      <StartSheet
        todo={starting}
        world={world}
        wish={wish}
        onClose={() => {
          setStarting(null);
          setWish(null);
        }}
      />
    </div>
  );
}
