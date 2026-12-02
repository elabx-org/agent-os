"use client";

import { useEffect } from "react";
import { useSnapshot } from "valtio";
import { isRunLink } from "@/lib/runs/screen";
import { placesStore } from "@/stores/places";
import { openPage } from "@/stores/workspacePage";

/**
 * Opens the run a notification points at (`?run=<id>`, a browser or ntfy's
 * Open), once Labs' Runs is on. With Runs off the link is left alone: no
 * page, no request
 */
export function useRunLink() {
  const { runs } = useSnapshot(placesStore);
  useEffect(() => {
    if (!runs) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get("run");
    if (id === null) return;
    url.searchParams.delete("run");
    window.history.replaceState(window.history.state, "", url);
    if (isRunLink(id)) openPage({ kind: "runs", runId: id });
  }, [runs]);
}
