/**
 * Labs' To-dos, the questions in a to-do's timeline. Server only.
 *
 * When a chat a to-do was started as (on this server) stops at a question
 * on screen, its timeline gets "asked" with the question; when that
 * question is answered through POST /api/sessions/[id]/prompt (the card,
 * Now, the chat), "answered" with the option. Permission prompts are not
 * questions and are never logged here. Chats on linked machines aren't
 * watched from here.
 */

import { agentMayAnswer, readScreenPrompt } from "@/lib/agent-origin";
import { getFlag } from "@/lib/flags";
import { isMachineMode } from "@/lib/link/machine";
import { onEdge } from "@/lib/session-watch";
import { hubSession } from "./server";
import { lastEvent, recordEvent, todoOfChat } from "./store";

const on = () => getFlag("todos") && !isMachineMode();

/** The chat stopped: a question on screen goes in its to-do's timeline */
export async function noteAsked(
  sessionId: string,
  tmuxName: string
): Promise<void> {
  if (!on()) return;
  const todo = todoOfChat(sessionId);
  if (!todo) return;
  const session = hubSession(sessionId);
  if (!session) return;
  const prompt = await readScreenPrompt(tmuxName).catch(() => null);
  if (!prompt || !prompt.question.trim()) return;
  if (!(await agentMayAnswer(session, prompt))) return;
  const question = prompt.question.trim();
  const last = lastEvent(todo.id);
  // The same question still open: once
  if (last?.kind === "asked" && last.detail === question) return;
  recordEvent(todo.id, "asked", "the chat", question);
}

/**
 * A prompt of a to-do's chat was answered: logged when the timeline's last
 * word is that chat's open question
 */
export function noteAnswered(
  sessionId: string,
  label: string,
  by: string
): void {
  if (!on()) return;
  const todo = todoOfChat(sessionId);
  if (!todo) return;
  const last = lastEvent(todo.id);
  if (last?.kind !== "asked") return;
  recordEvent(todo.id, "answered", by, label);
}

let started = false;

/** From lib/tickers.ts, once */
export function startTodoWatch(): void {
  if (started) return;
  started = true;
  onEdge((edge) => {
    if (edge.to !== "waiting" || !on()) return;
    noteAsked(edge.sessionId, edge.tmuxName).catch((error) =>
      console.error("[todos] asked:", error)
    );
  });
}
