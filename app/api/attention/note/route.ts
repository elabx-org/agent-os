import {
  bad,
  json,
  offResponse,
  readGuard,
  readJson,
  sessionKey,
  writeGuard,
} from "@/lib/attention/http";
import { getNote, listPins, setNote } from "@/lib/attention/store";
import { NOTE_BODY_MAX, NOTE_MAX } from "@/lib/attention/types";

// A session's note and pinned messages: the owner's own words, read and
// written only by the owner's page. Nothing sends the note to a session
// or puts it into a prompt: this route is its only reader.

// GET /api/attention/note?machine=&id= - {text, updatedAt, pins}
export async function GET(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = readGuard(request);
  if (refused) return refused;
  const params = new URL(request.url).searchParams;
  const key = sessionKey(params.get("machine") ?? "", params.get("id"));
  if ("error" in key) return bad(key.error);
  try {
    const note = getNote(key.machine, key.id);
    return json({ ...note, pins: listPins(key.machine, key.id) });
  } catch (error) {
    console.error("[attention] note:", error);
    return bad("Couldn't read the note", 500);
  }
}

/** Control characters other than newline and tab are dropped */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

// PUT /api/attention/note - {machine, id, text}: empty text clears it
export async function PUT(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = writeGuard(request);
  if (refused) return refused;
  const read = await readJson(request, NOTE_BODY_MAX);
  if ("refused" in read) return read.refused;
  const { body } = read;
  const key = sessionKey(body.machine, body.id);
  if ("error" in key) return bad(key.error);
  if (typeof body.text !== "string") return bad("Bad text");
  if (body.text.length > NOTE_MAX)
    return bad(
      `Too long: ${NOTE_MAX.toLocaleString("en")} characters at most`,
      413
    );
  const text = body.text.replace(/\r\n?/g, "\n").replace(CONTROL, "");
  try {
    return json({
      updatedAt: setNote(key.machine, key.id, text.trim() ? text : ""),
    });
  } catch (error) {
    console.error("[attention] note:", error);
    return bad("Couldn't save the note", 500);
  }
}
