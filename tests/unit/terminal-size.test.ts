import { test } from "node:test";
import assert from "node:assert/strict";
import { canSendTerminalSize, pageInUse } from "../../lib/terminal-size";

const shown = { offsetParent: {} as Element, clientWidth: 466 };
const hidden = { offsetParent: null, clientWidth: 0 };

test("only a terminal on screen at a usable size resizes tmux", () => {
  assert.equal(canSendTerminalSize(shown, 66, 28), true);
  assert.equal(canSendTerminalSize(shown, 66, 5), true);
  // A hidden tab's terminal, at any size
  assert.equal(canSendTerminalSize(hidden, 66, 28), false);
  assert.equal(canSendTerminalSize(undefined, 66, 28), false);
  // Squeezed mid-layout: the 14x5 that shrank sessions to a corner of dots
  assert.equal(canSendTerminalSize(shown, 14, 5), false);
  assert.equal(canSendTerminalSize(shown, 66, 1), false);
});

test("side by side: a terminal squeezed under its side's minimum says nothing", () => {
  const inBox = (width: number, min: string | null) => ({
    ...shown,
    closest: () =>
      min === null
        ? null
        : {
            clientWidth: width,
            getAttribute: (n: string) => (n === "data-term-min" ? min : null),
          },
  });
  // The window shrinking past the fallback: a 23-column frame
  assert.equal(canSendTerminalSize(inBox(190, "478"), 23, 39), false);
  // At or over the minimum, as usual
  assert.equal(canSendTerminalSize(inBox(478, "478"), 58, 39), true);
  assert.equal(canSendTerminalSize(inBox(900, "478"), 110, 39), true);
  // No box asking (one view, the flag off): today's rule
  assert.equal(canSendTerminalSize(inBox(190, null), 23, 39), true);
});

test("a hidden page's terminal never resizes tmux", () => {
  // A background tab, the iOS app in the background: layout kept, so the
  // terminal itself looks shown
  assert.equal(canSendTerminalSize(shown, 66, 28, false), false);
  assert.equal(canSendTerminalSize(shown, 66, 28, true), true);
});

test("a page is in use when shown, or focused whatever it says", () => {
  assert.equal(
    pageInUse({ visibilityState: "visible", hasFocus: () => false }),
    true
  );
  assert.equal(
    pageInUse({ visibilityState: "hidden", hasFocus: () => false }),
    false
  );
  // WebKit missed the iOS app's return to the foreground: touched, it's in use
  assert.equal(
    pageInUse({ visibilityState: "hidden", hasFocus: () => true }),
    true
  );
  assert.equal(pageInUse({ visibilityState: "hidden" }), false);
});
