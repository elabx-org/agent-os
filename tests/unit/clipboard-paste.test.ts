import assert from "node:assert/strict";
import { test } from "node:test";
import { pastedImageName, pastedImageType } from "../../lib/clipboard-paste";

test("a copied picture is taken, PNG first", () => {
  assert.equal(pastedImageType(["text/plain", "image/png"]), "image/png");
  assert.equal(pastedImageType(["image/jpeg", "image/png"]), "image/png");
  assert.equal(pastedImageType(["text/html", "image/jpeg"]), "image/jpeg");
});

test("text, files and unknown picture kinds are left as text", () => {
  assert.equal(pastedImageType(["text/plain", "text/html"]), null);
  assert.equal(pastedImageType(["image/svg+xml", "text/plain"]), null);
  assert.equal(pastedImageType([]), null);
});

test("pasted pictures get plain names", () => {
  assert.equal(pastedImageName("image/png"), "Pasted image.png");
  assert.equal(pastedImageName("image/jpeg", 1), "Pasted image 2.jpg");
});
