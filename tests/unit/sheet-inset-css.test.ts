// Bottom sheets in the iOS app stop at the system column, and in the book
// pose at the fold (app/globals.css): the width comes from the two edges,
// since the sheet's own w-full would win over right and left. Read as text:
// no browser here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) =>
  fs.readFileSync(path.join(process.cwd(), p), "utf8");
const css = read("app/globals.css");

/** The declarations of the one rule with exactly this selector */
function rule(selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `a rule for ${selector}`);
  assert.equal(css.indexOf(`${selector} {`, at + 1), -1, "only one");
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return Object.fromEntries(
    body
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const i = d.indexOf(":");
        return [d.slice(0, i).trim(), d.slice(i + 1).trim()];
      })
  );
}

test("in the app every bottom sheet stops at the system column", () => {
  assert.deepEqual(rule('html[data-native] [data-slot="sheet-content"]'), {
    right: "env(safe-area-inset-right)",
    width: "auto",
  });
});

test("in the book pose every bottom sheet sits right of the fold", () => {
  assert.deepEqual(
    rule('html[data-fold="vertical"] [data-slot="sheet-content"]'),
    {
      left: "var(--fold-end)",
      width: "auto",
    }
  );
});

test("the rules aren't in a layer, so they win over the sheet's own w-full", () => {
  const at = css.indexOf('html[data-native] [data-slot="sheet-content"] {');
  const before = css.slice(0, at);
  // Every @layer block opened before the rule is closed before it
  let depth = 0;
  let inLayer = false;
  for (let i = 0; i < before.length; i++) {
    if (before.startsWith("@layer", i) && depth === 0) inLayer = true;
    if (before[i] === "{") depth++;
    if (before[i] === "}") {
      depth--;
      if (depth === 0) inLayer = false;
    }
  }
  assert.equal(depth, 0);
  assert.equal(inLayer, false);
});

test("the bottom sheets are the ones marked sheet-content: ui/sheet and a dialog on touch", () => {
  for (const file of ["components/ui/sheet.tsx", "components/ui/dialog.tsx"]) {
    const src = read(file);
    assert.match(src, /data-slot="sheet-content"/, file);
    assert.match(src, /from "vaul"/, file);
    // vaul's default: from the bottom, never a side or the top
    assert.doesNotMatch(src, /direction=/, file);
  }
  // The touch menu (a dropdown on touch) is ui/sheet's
  assert.match(read("components/ui/touch-menu.tsx"), /<SheetContent/);
});
