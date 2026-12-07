"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { useRuns } from "@/data/runs";
import { usePulls } from "@/data/pulls";
import { useTodos } from "@/data/todos";
import { useAutomations } from "@/data/automations";
import { pipelineKeys, readPipelines } from "@/data/pipelines";
import { useMachines } from "@/data/machines";
import { useProjectsQuery } from "@/data/projects";
import { useFlag } from "@/hooks/useFlags";
import { useMachineSessions } from "@/components/Attention/RowMarks";
import { tabMachine } from "@/lib/client/machine";
import { placesStore } from "@/stores/places";
import { SEARCH_DEBOUNCE_MS } from "@/data/search";
import {
  findSourcesOn,
  matchAutomations,
  matchElsewhere,
  matchPipelines,
  matchPulls,
  matchRuns,
  matchTodos,
  type FindRow,
  type FindSource,
} from "./find-sources";

/** Hub projects whose pipelines Find reads, at most */
const PIPELINE_PROJECTS = 30;
/** Runs Find looks through: the newest */
const RUNS_READ = 100;

/** What the feeds found for the query, and what couldn't be read */
export interface FindFeedResult {
  on: Set<FindSource>;
  matches: Partial<Record<FindSource, FindRow[]>>;
  loading: boolean;
  /** One plain line per source or machine that couldn't be read */
  notes: string[];
}

export const NO_FEEDS: FindFeedResult = {
  on: new Set(),
  matches: {},
  loading: false,
  notes: [],
};

/** Whether any of Find's extra sources is on (so FindFeeds is worth mounting) */
export function useAnyFindSource(): boolean {
  const { runs, pullRequests, todos, automations } = useSnapshot(placesStore);
  const { data } = useMachines();
  return (
    runs ||
    pullRequests ||
    todos ||
    automations ||
    !!data?.machines.some((m) => data.enabled && m.status === "approved")
  );
}

/**
 * Mounted by Find only while a query is being searched: reads each list
 * the way its own page does (the same hook, so the same route and guard,
 * and the same cache), each only with its switch on, and matches them
 * against the settled query. Nothing is asked per keystroke: the lists are
 * read once (then as their pages would) and matched here
 */
export function FindFeeds({
  query: typed,
  onResult,
}: {
  query: string;
  onResult: (result: FindFeedResult) => void;
}) {
  // Matched once typing settles, as the search route is asked
  const [query, setQuery] = useState(typed);
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [typed]);
  const places = useSnapshot(placesStore);
  const pipelinesFlag = useFlag("pipelines");
  const { data: machines } = useMachines();
  const here = tabMachine();
  const onHub = !here;
  const others =
    !!machines?.enabled &&
    machines.machines.some((m) => m.status === "approved" && m.id !== here);
  const on = useMemo(
    () =>
      findSourcesOn(
        {
          runs: places.runs,
          pipelines: pipelinesFlag,
          pullRequests: places.pullRequests,
          todos: places.todos,
          automations: places.automations,
          machines: others || (!!machines?.enabled && !!here),
        },
        onHub
      ),
    [
      places.runs,
      places.pullRequests,
      places.todos,
      places.automations,
      pipelinesFlag,
      others,
      machines?.enabled,
      here,
      onHub,
    ]
  );

  // Each hook asks nothing with its own switch off
  const runs = useRuns({ limit: RUNS_READ }, on.has("runs"));
  const pulls = usePulls();
  const todos = useTodos();
  const automations = useAutomations();
  const { data: projects } = useProjectsQuery();
  const pipelineProjects = useMemo(
    () =>
      on.has("pipelines")
        ? (projects ?? [])
            .filter((p) => !p.is_uncategorized)
            .slice(0, PIPELINE_PROJECTS)
        : [],
    [on, projects]
  );
  const pipelineLists = useQueries({
    queries: pipelineProjects.map((p) => ({
      queryKey: pipelineKeys.list(p.id),
      queryFn: () => readPipelines(p.id),
      staleTime: 30_000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  const away = useMachineSessions();

  const runList = runs.data?.runs;
  const pullData = pulls.data;
  const todoList = todos.data;
  const autoList = automations.data?.automations;
  const pipelineData = pipelineLists.map((r) => r.data);
  const pipelineKey = pipelineLists.map((r) => r.dataUpdatedAt).join(",");

  const result = useMemo<FindFeedResult>(() => {
    const matches: Partial<Record<FindSource, FindRow[]>> = {};
    const notes: string[] = [];
    if (on.has("runs")) {
      matches.runs = matchRuns(query, runList ?? []);
      if (runs.isError && !runList) notes.push("Runs couldn't be read.");
    }
    if (on.has("pulls")) {
      const repos = pullData?.repos ?? [];
      matches.pulls = matchPulls(
        query,
        pullData?.pulls ?? [],
        (repo) =>
          repos.find((r) => r.slug.toLowerCase() === repo.toLowerCase())
            ?.label ?? null
      );
      if (pulls.isError && !pullData)
        notes.push("Pull requests couldn't be read.");
      else if (
        pullData &&
        pullData.state !== "ok" &&
        pullData.state !== "no_repos"
      )
        notes.push("Pull requests couldn't be read from GitHub.");
    }
    if (on.has("todos")) {
      matches.todos = matchTodos(query, todoList ?? []);
      if (todos.isError && !todoList) notes.push("To-dos couldn't be read.");
    }
    if (on.has("automations")) {
      matches.automations = matchAutomations(query, autoList ?? []);
      if (automations.isError && !autoList)
        notes.push("Automations couldn't be read.");
    }
    if (on.has("pipelines"))
      matches.pipelines = matchPipelines(
        query,
        pipelineData.flatMap((d) =>
          d && d.folder === "ok"
            ? [
                {
                  project: d.project,
                  pipelines: d.pipelines.filter((p) => !p.error),
                },
              ]
            : []
        )
      );
    if (on.has("elsewhere")) {
      matches.elsewhere = matchElsewhere(
        query,
        [...away.values()].map((r) => ({
          session: r.session,
          machine: { target: r.tag.target, name: r.tag.name },
          status: r.status,
        }))
      );
      for (const m of machines?.machines ?? [])
        if (m.status === "approved" && m.id !== here && m.presence !== "online")
          notes.push(`${m.name} is offline: its chats aren't listed.`);
    }
    return {
      on,
      matches,
      loading:
        (on.has("runs") && runs.isPending) ||
        (on.has("pulls") && pulls.isPending) ||
        (on.has("todos") && todos.isPending) ||
        (on.has("automations") && automations.isPending),
      notes,
    };
    // pipelineData is a new array each render: pipelineKey stands for it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    on,
    query,
    runList,
    runs.isError,
    runs.isPending,
    pullData,
    pulls.isError,
    pulls.isPending,
    todoList,
    todos.isError,
    todos.isPending,
    autoList,
    automations.isError,
    automations.isPending,
    pipelineKey,
    away,
    machines,
    here,
  ]);

  useEffect(() => onResult(result), [result, onResult]);
  useEffect(() => () => onResult(NO_FEEDS), [onResult]);
  return null;
}
