/**
 * Whether Claude is mid-turn in a tmux pane, by its screen: its spinner,
 * or a prompt it waits on. True when the screen can't be read. Server only.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { readClaudeScreen } from "./claude-screen";
import { readScreenPrompt } from "./agent-origin";

const execFileAsync = promisify(execFile);

export async function midTurn(target: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("tmux", [
      "capture-pane",
      "-t",
      target,
      "-p",
    ]);
    if (readClaudeScreen(stdout.split("\n")).spinner) return true;
    return (await readScreenPrompt(target)) !== null;
  } catch {
    return true;
  }
}
