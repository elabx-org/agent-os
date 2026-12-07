import { proxy } from "valtio";

/**
 * Labs' New look and Runs, mirrored from the flags (hooks/useLookFlags.ts)
 * for what reads stores outside React: nav, the iOS app's column and More.
 * flagsKnown: the flags have loaded (until then newLook is the boot
 * script's guess, so nothing new is asked of the server on a guess)
 */
export const placesStore = proxy<{
  newLook: boolean;
  runs: boolean;
  flagsKnown: boolean;
  /** Labs' Pull requests */
  pullRequests: boolean;
  /** Labs' To-dos */
  todos: boolean;
  /** Labs' Automations and goals */
  automations: boolean;
  /** Labs' Coordinator chats (its Library shows only in the new look) */
  coordinator: boolean;
}>({
  newLook: false,
  runs: false,
  flagsKnown: false,
  pullRequests: false,
  todos: false,
  automations: false,
  coordinator: false,
});
