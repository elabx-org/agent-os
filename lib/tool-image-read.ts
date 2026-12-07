/**
 * The server side of a tool's pictures in the chat (lib/tool-images.ts):
 * finding one in a chat's transcript, and who may have it. Server only.
 */

import fs from "fs";
import readline from "readline";
import { agentActorSessionId } from "./agent-actions";
import { getDb } from "./db";
import { ownerDoorsOn } from "./owner-doors";
import { ownerProofRefusal, type DoorRefusal } from "./owner-doors-http";
import {
  TOOL_IMAGE_MAX,
  base64Bytes,
  resultImages,
  sniffImage,
  type ImageType,
} from "./tool-images";

/** The transcript line of one entry, read until found */
export async function findEntry(
  file: string,
  uuid: string
): Promise<Record<string, unknown> | null> {
  const lines = readline.createInterface({
    input: fs.createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes(uuid)) continue;
      try {
        const entry = JSON.parse(line) as { uuid?: string };
        if (entry.uuid === uuid) return entry as Record<string, unknown>;
      } catch {
        // A line still being written
      }
    }
  } finally {
    lines.close();
  }
  return null;
}

export type ToolImageFound =
  | { kind: "ok"; type: ImageType; bytes: Buffer }
  | { kind: "missing" }
  | { kind: "too_large" }
  | { kind: "not_image" };

/**
 * Picture n of the result to tool call `tool` in transcript line `entry`:
 * at most TOOL_IMAGE_MAX bytes, and only a PNG, JPEG, GIF or WebP by its
 * own first bytes, whatever the transcript says it is
 */
export async function findToolImage(
  file: string,
  entry: string,
  tool: string,
  n: number
): Promise<ToolImageFound> {
  const line = (await findEntry(file, entry).catch(() => null)) as {
    type?: string;
    message?: { content?: unknown };
    toolUseResult?: unknown;
  } | null;
  if (line?.type !== "user" || !Array.isArray(line.message?.content))
    return { kind: "missing" };
  const part = (
    line.message.content as { type?: string; tool_use_id?: string }[]
  ).find((p) => p?.type === "tool_result" && p.tool_use_id === tool);
  if (!part) return { kind: "missing" };
  const image = resultImages(part, line.toolUseResult)[n];
  if (!image) return { kind: "missing" };
  if (base64Bytes(image.data) > TOOL_IMAGE_MAX) return { kind: "too_large" };
  const bytes = Buffer.from(image.data, "base64");
  if (bytes.length === 0) return { kind: "missing" };
  if (bytes.length > TOOL_IMAGE_MAX) return { kind: "too_large" };
  const type = sniffImage(bytes);
  return type ? { kind: "ok", type, bytes } : { kind: "not_image" };
}

/**
 * Who may see a chat's tool pictures: whoever may read its transcript. With
 * Labs' "Owner-only terminal and files" on, that is the owner's page (its
 * proof, signed in when sign-in is set up) or the chat itself naming its
 * own session; another chat is refused. Off: as the transcript, no check
 * here. null when it may go on
 */
export function toolImageRefusal(
  request: Request,
  sessionId: string,
  on: boolean = ownerDoorsOn()
): DoorRefusal | null {
  if (!on) return null;
  const refusal = ownerProofRefusal(request);
  if (!refusal) return null;
  try {
    if (agentActorSessionId(request, getDb()) === sessionId) return null;
  } catch {
    // No database to say who it is: refused
  }
  return refusal;
}
