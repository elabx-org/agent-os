"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import type { DevicesResponse } from "@/lib/devices-types";

export const deviceKeys = {
  all: ["devices"] as const,
};

async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  // Opened on the server itself (no sign-in there): no device to be
  if (body.reason === "no_session") {
    return "This page isn't signed in, so it has no devices to show. Open AgentOS at its web address to see them.";
  }
  return refusalText(body);
}

/** GET /api/devices: the devices signed in to this server */
export function useDevices() {
  return useQuery<DevicesResponse>({
    queryKey: deviceKeys.all,
    queryFn: async () => {
      const res = await fetchAsUser("/api/devices");
      if (!res.ok) throw new Error(await readError(res));
      return res.json();
    },
    staleTime: 0,
    retry: false,
  });
}

/** Signs one device out, or every one but this ({ endOthers: true }) */
export async function endDevices(
  body: { end: string } | { endOthers: true }
): Promise<number> {
  const res = await fetchAsUser("/api/devices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return ((await res.json()) as { ended: number }).ended;
}
