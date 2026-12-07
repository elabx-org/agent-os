"use client";

import { useState } from "react";
import { ImageOff } from "lucide-react";
import { showImage } from "@/lib/client/image-view";
import {
  TOOL_IMAGE_MAX,
  thumbAspect,
  toolImageUrl,
  toolLabel,
} from "@/lib/tool-images";
import type { LineImage } from "./rows";

const BOX =
  "bg-nx-b1 border-border relative block w-28 max-w-full overflow-hidden rounded-[10px] border sm:w-36";

function Thumb({ sessionId, img }: { sessionId: string; img: LineImage }) {
  const [failed, setFailed] = useState(false);
  const from = toolLabel(img.toolName);
  const style = { aspectRatio: String(thumbAspect(img)) };
  if (img.bytes > TOOL_IMAGE_MAX || failed) {
    return (
      <span
        data-nx="tool-image-off"
        style={style}
        className={`${BOX} text-muted-foreground flex flex-col items-center justify-center gap-1 px-2 text-center text-[12px]`}
      >
        <ImageOff aria-hidden className="h-4 w-4" />
        {img.bytes > TOOL_IMAGE_MAX ? "Too large to show" : "Couldn't load it"}
      </span>
    );
  }
  const src = toolImageUrl(sessionId, img);
  return (
    <button
      type="button"
      data-nx="tool-image"
      onClick={(e) => {
        e.stopPropagation();
        showImage(e.currentTarget, src);
      }}
      aria-label={`View screenshot from ${from}`}
      style={style}
      className={`${BOX} focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none`}
    >
      {/* A picture from the transcript, served as an image only */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={`Screenshot from ${from}`}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
        className="h-full w-full object-cover"
      />
    </button>
  );
}

/**
 * The pictures a tool line's calls gave back, under the line: thumbnails
 * in boxes of their own shape (so nothing jumps as they load), wrapping
 * inside the reading column, each opening the chat's picture viewer
 */
export function ToolImages({
  sessionId,
  images,
}: {
  sessionId?: string;
  images?: LineImage[];
}) {
  if (!sessionId || !images?.length) return null;
  return (
    <div
      data-nx="tool-images"
      role="group"
      aria-label={`Pictures from ${toolLabel(images[0].toolName)}`}
      className="flex max-w-full min-w-0 flex-wrap items-start gap-2 px-3 pt-1 pb-2"
    >
      {images.map((img) => (
        <Thumb
          key={`${img.entry}-${img.tool}-${img.n}`}
          sessionId={sessionId}
          img={img}
        />
      ))}
    </div>
  );
}
