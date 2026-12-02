/**
 * On a linked machine: which sessions' "needs you" went to the hub, so an
 * "answered" goes out once per such notice and never for a session the hub
 * wasn't told about (lib/push/watcher.ts). In memory: after a restart the
 * hub's "asking" waits for that session's next notice, as before.
 */
export class HubAsked {
  private asked = new Set<string>();

  /** A notice went to the hub */
  told(kind: string, sessionId: string | undefined): void {
    if (kind === "needsYou" && sessionId) this.asked.add(sessionId);
  }

  /** The session went back to work: whether to tell the hub so */
  answered(sessionId: string): boolean {
    return this.asked.delete(sessionId);
  }
}
