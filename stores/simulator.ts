import { proxy } from "valtio";
import { closeBrowserBeside } from "@/stores/browser";
import { closeWorkBeside } from "@/stores/coordinator";
import { SIM_PREFS, UDID_RE, type SimPref } from "@/lib/sim/protocol";

/**
 * The simulator panel's choices on this device: which Mac, which simulator
 * on each Mac, the picture (Auto, Sharp, Data saver), and on the open Duo
 * whether it sits beside the chat. What happened to a simulator here (it is
 * starting, it was stopped elsewhere, Start was refused) lasts this visit.
 * Nothing reads storage until loadSim(), which the panel calls.
 */
export const simStore = proxy({
  loaded: false,
  /** The chosen Mac (a target id), when there is more than one */
  target: null as string | null,
  /** The chosen simulator per Mac */
  device: {} as Record<string, string>,
  pref: "auto" as SimPref,
  /** The open Duo: the simulator on the right page beside the chat */
  besideOpen: false,
  /** This page's decoder failed: JPEG until the page reloads */
  jpegOnly: false,
  /** "<target>:<udid>" asked to start, not running yet (since, ms) */
  starting: {} as Record<string, number>,
  /** "<target>:<udid>" the words that ended its picture */
  ended: {} as Record<string, { reason: string; text: string }>,
  /** <target> Start's refusal, said under it */
  startNote: {} as Record<string, string>,
  /** Labs' iOS Simulator is on: the column's More lists Simulator
      (components/Simulator/SimulatorAvailability.tsx) */
  available: false,
  /** The desktop's sidebar row for a chat using a simulator is out of sight
      (the home column closed, or the avatar rail): the focused session's
      title bar shows the small sign instead (DesktopView sets it) */
  deskSign: false,
});

let opener: (() => void) | null = null;

/** The way "Simulator" opens it here, from the mounted availability */
export function setSimOpener(fn: (() => void) | null) {
  opener = fn;
}

/** runNav("simulator"): the dock's tab, the open Duo's page, or the page */
export function openSimulator() {
  if (simStore.available) opener?.();
}

const DEVICE_KEY = "agentos:sim:device";
const PREF_KEY = "agentos:sim:pref";
const TARGET_KEY = "agentos:sim:target";

export function loadSim() {
  if (simStore.loaded) return;
  simStore.loaded = true;
  try {
    const pref = localStorage.getItem(PREF_KEY);
    if (pref && (SIM_PREFS as readonly string[]).includes(pref))
      simStore.pref = pref as SimPref;
    const target = localStorage.getItem(TARGET_KEY);
    if (target && /^[A-Za-z0-9_-]{1,40}$/.test(target))
      simStore.target = target;
    const raw = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "null");
    if (raw && typeof raw === "object")
      for (const [k, v] of Object.entries(raw))
        if (
          /^[A-Za-z0-9_-]{1,40}$/.test(k) &&
          typeof v === "string" &&
          UDID_RE.test(v)
        )
          simStore.device[k] = v;
  } catch {}
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export function setSimTarget(id: string) {
  simStore.target = id;
  save(TARGET_KEY, id);
}

export function setSimDevice(target: string, udid: string) {
  simStore.device[target] = udid;
  save(DEVICE_KEY, JSON.stringify(simStore.device));
}

export function setSimPref(pref: SimPref) {
  simStore.pref = pref;
  save(PREF_KEY, pref);
}

export const simKey = (target: string, udid: string) => `${target}:${udid}`;

export function markStarting(target: string, udid: string, on: boolean) {
  const k = simKey(target, udid);
  if (on) simStore.starting[k] = Date.now();
  else delete simStore.starting[k];
}

export function markEnded(
  target: string,
  udid: string,
  ended: { reason: string; text: string } | null
) {
  const k = simKey(target, udid);
  if (ended) simStore.ended[k] = ended;
  else delete simStore.ended[k];
}

export function setStartNote(target: string, note: string | null) {
  if (note) simStore.startNote[target] = note;
  else delete simStore.startNote[target];
}

export function openSimBeside() {
  // The right page is the simulator's now, not the chat's browser
  closeBrowserBeside();
  closeWorkBeside();
  simStore.besideOpen = true;
}

export function closeSimBeside() {
  simStore.besideOpen = false;
}
