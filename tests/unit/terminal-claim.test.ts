import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SIZE_LOG_MAX,
  clientKind,
  createClaimTracker,
  logSizeEvent,
  plausibleSize,
  sizeFromQuery,
  sizeLog,
  typedByUser,
} from "../../lib/terminal-claim";

test("a terminal turned to claims the window only after another was used", () => {
  const claims = createClaimTracker();
  // Never used: it claims
  assert.equal(claims.needsClaim("desk"), true);
  claims.active("desk");
  // The only one used: already tmux's latest, nothing to redraw
  assert.equal(claims.needsClaim("desk"), false);
  // The phone typed (or attached, or resized): the desk must take it back
  claims.active("phone");
  assert.equal(claims.needsClaim("desk"), true);
  assert.equal(claims.needsClaim("phone"), false);
  claims.active("desk");
  assert.equal(claims.needsClaim("desk"), false);
  assert.equal(claims.needsClaim("phone"), true);
  // A PTY gone no longer counts
  claims.forget("desk");
  assert.equal(claims.needsClaim("phone"), false);
});

test("only whole sizes in a usable range reach the PTY", () => {
  assert.deepEqual(plausibleSize(243, 41), { cols: 243, rows: 41 });
  assert.deepEqual(plausibleSize(53, 30), { cols: 53, rows: 30 });
  // Squeezed mid-layout, as the page's own rule
  assert.equal(plausibleSize(14, 5), null);
  assert.equal(plausibleSize(66, 1), null);
  // Garbage
  assert.equal(plausibleSize(Number.NaN, 24), null);
  assert.equal(plausibleSize(80.5, 24), null);
  assert.equal(plausibleSize("80", 24), null);
  assert.equal(plausibleSize(undefined, undefined), null);
  assert.equal(plausibleSize(5000, 24), null);
  assert.equal(plausibleSize(80, 5000), null);
});

test("a new PTY starts at the size on the socket's URL, if usable", () => {
  assert.deepEqual(sizeFromQuery({ cols: "243", rows: "41" }), {
    cols: 243,
    rows: 41,
  });
  assert.equal(sizeFromQuery({}), null);
  assert.equal(sizeFromQuery({ cols: "243" }), null);
  assert.equal(sizeFromQuery({ cols: "1e3", rows: "41" }), null);
  assert.equal(sizeFromQuery({ cols: ["80", "90"], rows: "24" }), null);
  assert.equal(sizeFromQuery({ cols: "10", rows: "24" }), null);
});

test("the size log names the app, never more", () => {
  assert.equal(
    clientKind("Mozilla/5.0 (iPhone) Mobile/15E148 AgentOSiOS/0.1.84"),
    "ios-app"
  );
  assert.equal(
    clientKind("Mozilla/5.0 (Macintosh) AgentOSMac/1.2 MacChrome/1"),
    "mac-app"
  );
  assert.equal(
    clientKind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari"),
    "iphone"
  );
  assert.equal(clientKind("Mozilla/5.0 (Linux; Android 15) Chrome"), "android");
  assert.equal(
    clientKind("Mozilla/5.0 (X11; Linux x86_64) Chrome/140"),
    "desktop"
  );
  assert.equal(clientKind(undefined), "unknown");
});

test("the size log keeps the last 200 events", () => {
  for (let i = 0; i < SIZE_LOG_MAX + 25; i++) {
    logSizeEvent({
      pty: `p${i}`,
      event: "resize",
      client: "desktop",
      cols: 80,
      rows: 24,
    });
  }
  const log = sizeLog();
  assert.equal(log.length, SIZE_LOG_MAX);
  assert.equal(log[0].pty, "p25");
  assert.equal(log.at(-1)?.pty, `p${SIZE_LOG_MAX + 24}`);
  assert.match(log[0].at, /^\d{4}-\d\d-\d\dT/);
  // A copy: the caller can't change the log
  log.length = 0;
  assert.equal(sizeLog().length, SIZE_LOG_MAX);
});

test("only typing, not a terminal's answer to a query, says the page is in use", () => {
  assert.equal(typedByUser("a"), true);
  assert.equal(typedByUser("\r"), true);
  assert.equal(typedByUser("\x03"), true);
  assert.equal(typedByUser("\x1b[A"), true); // an arrow key
  assert.equal(typedByUser("\x1b"), true); // Escape
  assert.equal(typedByUser("\x1b[<64;10;5M"), true); // the wheel
  // Answers xterm gives by itself
  assert.equal(typedByUser("\x1b[?1;2c"), false);
  assert.equal(typedByUser("\x1b[>0;276;0c"), false);
  assert.equal(typedByUser("\x1b[12;40R"), false);
  assert.equal(typedByUser("\x1b[0n"), false);
  assert.equal(typedByUser("\x1b[I"), false);
  assert.equal(typedByUser("\x1b[O"), false);
  assert.equal(typedByUser("\x1b]11;rgb:0000/0000/0000\x1b\\"), false);
  assert.equal(typedByUser("\x1bP>|xterm.js(5.5.0)\x1b\\"), false);
  assert.equal(typedByUser(""), false);
  assert.equal(typedByUser(undefined), false);
});
