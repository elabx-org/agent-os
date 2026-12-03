/**
 * Where a screenshot goes on each kind of page: a browser saves the PNG as a
 * download; the iOS app's and the Mac app's web views can't download, so
 * there the panel shows the picture in a sheet to copy, share or save.
 */

export type ShotWay = "download" | "sheet";

export function screenshotWay(i: { native: boolean; mac: boolean }): ShotWay {
  return i.native || i.mac ? "sheet" : "download";
}

/** Save through the browser's download, then let the object URL go */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The line under the picture in the sheet: how to keep it */
export function sheetHint(i: { native: boolean; mac: boolean }): string {
  if (i.native) return "Touch and hold the picture to save it to Photos.";
  if (i.mac) return "Drag the picture out to save it.";
  return "";
}
