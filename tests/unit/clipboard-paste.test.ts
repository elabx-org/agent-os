import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PASTE_IMAGE_MAX_BYTES,
  pastedImageName,
  pastedImageType,
  pastedPictures,
} from "../../lib/clipboard-paste";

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

test("only pictures within the limit are taken from pasted files", () => {
  const files = [
    { type: "image/png", size: 10 },
    { type: "text/plain", size: 10 },
    { type: "image/jpeg", size: 0 },
    { type: "image/png", size: PASTE_IMAGE_MAX_BYTES + 1 },
    { type: "image/gif", size: 5 },
  ];
  assert.deepEqual(
    pastedPictures(files).map((f) => f.type),
    ["image/png", "image/gif"]
  );
});
