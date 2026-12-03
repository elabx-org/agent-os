import { uploadFilesToTemp } from "@/lib/file-upload";

/** Pictures bigger than this are pasted as the clipboard's text instead */
export const PASTE_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/**
 * The picture type to take from one clipboard item, or null when it holds
 * none we upload. PNG first: it is what every browser offers for a copied
 * picture or screenshot.
 */
export function pastedImageType(types: readonly string[]): string | null {
  for (const t of Object.keys(EXT)) if (types.includes(t)) return t;
  return null;
}

/**
 * The pictures among pasted files (a copied screenshot, or picture files
 * copied in the Finder or Explorer), within the size limit
 */
export function pastedPictures<T extends { type: string; size: number }>(
  files: readonly T[]
): T[] {
  return files.filter(
    (f) => f.type in EXT && f.size > 0 && f.size <= PASTE_IMAGE_MAX_BYTES
  );
}

/** The file name a pasted picture is uploaded under */
export function pastedImageName(type: string, n = 0): string {
  return `Pasted image${n ? ` ${n + 1}` : ""}.${EXT[type] ?? "png"}`;
}

/**
 * What a paste into a terminal or a chat should type. A copied picture is
 * uploaded to this server and its path is typed, the way Claude Code takes a
 * pasted picture in a local terminal; anything else is the clipboard's text.
 * Undefined when the clipboard can't be read or is empty.
 */
export async function clipboardForPaste(): Promise<string | undefined> {
  const clip = navigator.clipboard;
  if (!clip) return undefined;
  if (typeof clip.read === "function") {
    try {
      const files: File[] = [];
      for (const item of await clip.read()) {
        const type = pastedImageType(item.types);
        if (!type) continue;
        const blob = await item.getType(type);
        if (!blob.size || blob.size > PASTE_IMAGE_MAX_BYTES) continue;
        files.push(
          new File([blob], pastedImageName(type, files.length), { type })
        );
      }
      if (files.length) {
        const paths = await uploadFilesToTemp(files);
        if (paths.length) return `${paths.join(" ")} `;
      }
    } catch {
      // No permission, or a browser without read(): the text below
    }
  }
  const text = await clip.readText?.();
  return text || undefined;
}
