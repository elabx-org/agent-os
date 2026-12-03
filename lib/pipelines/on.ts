/**
 * Whether saved pipelines are on, and their refusal: kept apart from the
 * routes' guard (which needs Next's server modules) so the server's start
 * (lib/tickers.ts) can import the runner. Server only.
 */

import { getFlag } from "../flags";
import { isMachineMode } from "../link/machine";

/** Runs and Pipelines on, and this is the hub */
export const pipelinesOn = () =>
  getFlag("runs") && getFlag("pipelines") && !isMachineMode();

export class PipelineRefused extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}
