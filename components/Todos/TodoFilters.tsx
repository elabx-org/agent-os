"use client";

import { useState } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import {
  COLUMN_LABEL,
  PRIORITY_LABEL,
  TODO_COLUMNS,
  TODO_PRIORITIES,
  type TodoColumn,
  type TodoPriority,
} from "@/lib/todos/types";
import {
  activeFilters,
  DEFAULT_FILTERS,
  DUE_LABEL,
  NO_PROJECT,
  parseFilters,
  SORT_LABEL,
  type DueFilter,
  type TodoFilters,
  type TodoSort,
} from "@/lib/todos/view";
import { cn } from "@/lib/utils";

const KEY = "agentos:todos-filters";

/** The page's filters and order, kept on this device */
export function useTodoFilters(): [TodoFilters, (next: TodoFilters) => void] {
  const [filters, setFilters] = useState<TodoFilters>(() => {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? parseFilters(JSON.parse(raw)) : DEFAULT_FILTERS;
    } catch {
      return DEFAULT_FILTERS;
    }
  });
  const set = (next: TodoFilters) => {
    setFilters(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {}
  };
  return [filters, set];
}

/**
 * Find in the to-dos, and narrow them by project, state, priority and due
 * day, in an order. Wide (the desktop's bar): every control in one row.
 * Narrow: the search, and Filters opens the rest
 */
export function TodoFilterBar({
  filters,
  onChange,
  projects,
  wide,
  touch,
}: {
  filters: TodoFilters;
  onChange: (next: TodoFilters) => void;
  /** The projects the to-dos name */
  projects: string[];
  wide: boolean;
  touch: boolean;
}) {
  const [open, setOpen] = useState(false);
  const count = activeFilters(filters);
  const set = (patch: Partial<TodoFilters>) =>
    onChange({ ...filters, ...patch });
  const size = touch
    ? "h-[44px] text-[15px]"
    : "h-[var(--nx-btn-sm)] text-[length:var(--nx-fs-sm)]";
  const field = cn(
    "bg-nx-b2 border-nx-ln min-w-0 rounded-full border px-2.5",
    size
  );

  const select = <T extends string>(
    name: string,
    label: string,
    value: T,
    options: { id: T; label: string }[],
    onPick: (v: T) => void
  ) => (
    <select
      aria-label={label}
      data-todo-filter={name}
      value={value}
      onChange={(e) => onPick(e.target.value as T)}
      className={cn(field, wide ? "max-w-[170px]" : "w-full")}
    >
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );

  const controls = (
    <>
      {select(
        "project",
        "Project",
        filters.project,
        [
          { id: "", label: "All projects" },
          ...projects.map((p) => ({ id: p.toLowerCase(), label: p })),
          { id: NO_PROJECT, label: "No project" },
          // Kept while no to-do names it any more
          ...(filters.project &&
          filters.project !== NO_PROJECT &&
          !projects.some((p) => p.toLowerCase() === filters.project)
            ? [{ id: filters.project, label: filters.project }]
            : []),
        ],
        (project) => set({ project })
      )}
      {select<TodoColumn | "all">(
        "state",
        "State",
        filters.state,
        [
          { id: "all", label: "Any state" },
          ...TODO_COLUMNS.map((c) => ({ id: c, label: COLUMN_LABEL[c] })),
        ],
        (state) => set({ state })
      )}
      {select<TodoPriority | "any">(
        "priority",
        "Priority",
        filters.priority,
        [
          { id: "any", label: "Any priority" },
          ...[...TODO_PRIORITIES]
            .reverse()
            .map((p) => ({ id: p, label: PRIORITY_LABEL[p] })),
        ],
        (priority) => set({ priority })
      )}
      {select<DueFilter>(
        "due",
        "Due date",
        filters.due,
        (Object.keys(DUE_LABEL) as DueFilter[]).map((d) => ({
          id: d,
          label: DUE_LABEL[d],
        })),
        (due) => set({ due })
      )}
      {select<TodoSort>(
        "sort",
        "Order",
        filters.sort,
        (Object.keys(SORT_LABEL) as TodoSort[]).map((s) => ({
          id: s,
          label: `Order: ${SORT_LABEL[s]}`,
        })),
        (sort) => set({ sort })
      )}
    </>
  );

  const clear = (count > 0 || filters.sort !== "order") && (
    <button
      type="button"
      onClick={() => onChange(DEFAULT_FILTERS)}
      className={cn(
        "text-nx-t3 hover:text-foreground flex-none px-1.5 whitespace-nowrap",
        touch ? "min-h-[44px] text-[14px]" : "text-[length:var(--nx-fs-sm)]"
      )}
    >
      Clear filters
    </button>
  );

  const search = (
    <label
      className={cn(
        "bg-nx-b2 border-nx-ln flex min-w-0 items-center gap-1.5 rounded-full border px-2.5",
        size,
        wide ? "w-[200px] flex-none" : "flex-1"
      )}
    >
      <Search aria-hidden className="text-nx-t3 h-3.5 w-3.5 flex-none" />
      <input
        type="search"
        data-todos-search
        aria-label="Find in to-dos"
        placeholder="Find, or #12"
        value={filters.text}
        maxLength={200}
        onChange={(e) => set({ text: e.target.value })}
        className="min-w-0 flex-1 bg-transparent outline-none"
      />
      {filters.text && (
        <button
          type="button"
          aria-label="Clear the search"
          onClick={() => set({ text: "" })}
          className="text-nx-t3 hover:text-foreground grid flex-none place-items-center"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </label>
  );

  if (wide)
    return (
      <div
        data-todos-filters="wide"
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        {search}
        {controls}
        {clear}
      </div>
    );

  return (
    <div data-todos-filters="narrow" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {search}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn(
            "pill pill-secondary inline-flex flex-none items-center gap-1.5 px-3 whitespace-nowrap",
            size
          )}
        >
          <SlidersHorizontal aria-hidden className="h-3.5 w-3.5" />
          Filters
          {count > 0 && (
            <span className="bg-nx-b4 rounded-full px-1.5 text-[12px] tabular-nums">
              {count}
            </span>
          )}
        </button>
      </div>
      {open && (
        <div className="grid min-w-0 grid-cols-1 gap-2 min-[380px]:grid-cols-2">
          {controls}
          {clear}
        </div>
      )}
    </div>
  );
}
