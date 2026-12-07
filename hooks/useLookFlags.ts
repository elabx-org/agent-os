"use client";

import { useEffect, useLayoutEffect } from "react";
import { subscribeKey } from "valtio/utils";
import { usePreference } from "@/data/preferences/queries";
import { FLAGS_PREFERENCE_KEY, parseFlags, type Flags } from "@/lib/flag-names";
import { layoutStore } from "@/hooks/useLayoutMode";
import { densityFor } from "@/lib/density-class";
import { NEW_LOOK_STORAGE_KEY } from "@/lib/look";
import { placesStore } from "@/stores/places";
import { loadSplit } from "@/stores/split";
import { loadDock } from "@/stores/dock";

/**
 * Mirrors Labs' New look and Runs into placesStore (for nav and the iOS
 * app's column), and with New look on keeps html[data-look="next"] and
 * html[data-density] (styles/next.css) in step with the layout. Off, it only
 * takes them away again, so the page is as without it. The flags come from
 * the same query the views already make (useRunningFlag): no new request.
 */
export function useLookFlags() {
  const { data, isSuccess } = usePreference<Partial<Flags> | null>(
    FLAGS_PREFERENCE_KEY,
    null
  );
  const { newLook, runs } = parseFlags(data);
  const pullRequests = parseFlags(data).pullRequests;
  const todos = parseFlags(data).todos;
  const automations = parseFlags(data).automations;
  const coordinator = parseFlags(data).coordinator;

  // Until the flags arrive (or if they never do), the shell follows what the
  // boot script decided, so the grey look and the new sidebar always come
  // together and the old sidebar is never drawn first. Only ever turns it
  // on: without the boot attribute nothing changes.
  useLayoutEffect(() => {
    if (document.documentElement.getAttribute("data-look") === "next") {
      placesStore.newLook = true;
      loadSplit();
      loadDock();
    }
  }, []);

  useEffect(() => {
    placesStore.runs = runs;
  }, [runs]);

  // Labs' Pull requests: the place, its count and its page
  useEffect(() => {
    placesStore.pullRequests = pullRequests;
  }, [pullRequests]);

  // Labs' To-dos: the place, its count and its page
  useEffect(() => {
    placesStore.todos = todos;
  }, [todos]);

  // Labs' Automations and goals: the place, its page and the goal strip
  useEffect(() => {
    placesStore.automations = automations;
  }, [automations]);

  // Labs' Coordinator chats: the Library place and its page
  useEffect(() => {
    placesStore.coordinator = coordinator;
  }, [coordinator]);

  useEffect(() => {
    // Until the flags load, what the boot script set stays (no flash)
    if (!isSuccess) return;
    placesStore.newLook = newLook;
    placesStore.flagsKnown = true;
    const root = document.documentElement;
    if (!newLook) {
      root.removeAttribute("data-look");
      root.removeAttribute("data-density");
      try {
        localStorage.removeItem(NEW_LOOK_STORAGE_KEY);
      } catch {}
      return;
    }
    root.setAttribute("data-look", "next");
    // Per-device layout choices, read only once New look is on
    loadSplit();
    loadDock();
    try {
      localStorage.setItem(NEW_LOOK_STORAGE_KEY, "1");
    } catch {}
    const coarse = window.matchMedia("(pointer: coarse)");
    const apply = () =>
      root.setAttribute(
        "data-density",
        densityFor({
          mode: layoutStore.mode,
          native: !!window.agentosNative,
          coarse: coarse.matches,
        })
      );
    apply();
    const stop = subscribeKey(layoutStore, "mode", apply);
    coarse.addEventListener("change", apply);
    return () => {
      stop();
      coarse.removeEventListener("change", apply);
    };
  }, [newLook, isSuccess]);
}
