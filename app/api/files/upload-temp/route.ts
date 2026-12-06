import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { PrivateDirError, saveTempUpload } from "@/lib/private-files";
import { bodyOf, ownerDoor, type DoorPaths } from "@/lib/owner-doors-http";

async function handlePost(request: Request) {
  try {
    const { filename, base64, mimeType, destinationDir } = await request.json();

    if (!base64) {
      return NextResponse.json({ error: "No file data" }, { status: 400 });
    }

    let targetDir: string;
    let finalName: string;

    if (destinationDir) {
      // Save to specified directory (e.g. from file browser upload)
      targetDir = destinationDir.replace(/^~/, process.env.HOME || os.homedir());
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      // Keep the original filename, but deduplicate if needed
      const safeName =
        filename?.replace(/[^a-zA-Z0-9._-]/g, "_") || `file-${Date.now()}`;
      finalName = safeName;
      // If a file with that name already exists, add a numeric suffix
      if (fs.existsSync(path.join(targetDir, finalName))) {
        const dotIdx = finalName.lastIndexOf(".");
        const base = dotIdx > 0 ? finalName.slice(0, dotIdx) : finalName;
        const ext = dotIdx > 0 ? finalName.slice(dotIdx) : "";
        let counter = 1;
        while (fs.existsSync(path.join(targetDir, `${base}(${counter})${ext}`))) {
          counter++;
        }
        finalName = `${base}(${counter})${ext}`;
      }
    } else {
      // Save to temp directory (default — for image picker): 0700 folder,
      // 0600 file, so other users on the machine can't read it; in
      // AgentOS's own folder when another user holds the temp one
      const filePath = saveTempUpload(
        Buffer.from(base64, "base64"),
        filename,
        mimeType
      );
      return NextResponse.json({ path: filePath });
    }

    const filePath = path.join(targetDir, finalName);
    const buffer = Buffer.from(base64, "base64");
    fs.writeFileSync(filePath, buffer);

    return NextResponse.json({ path: filePath });
  } catch (error) {
    console.error("Upload error:", error);
    // Says which folder and why, not a bare failure
    if (error instanceof PrivateDirError)
      return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(
      { error: "Failed to save file" },
      { status: 500 }
    );
  }
}

/** A chat may save only into a folder of its own; the temp one is the page's */
async function uploadDestination(request: Request): Promise<DoorPaths> {
  const { destinationDir } = await bodyOf(request);
  return typeof destinationDir === "string" && destinationDir
    ? [destinationDir]
    : null;
}

// Labs' owner-only terminal and files (lib/owner-doors.ts)
export const POST = ownerDoor(handlePost, uploadDestination);
