"use client";

import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Globe, Laptop, Smartphone, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deviceKeys, endDevices, useDevices } from "@/data/devices";
import { timeAgo } from "@/lib/agent-state";
import type { DeviceView } from "@/lib/devices-types";
import { useFlag } from "@/hooks/useFlags";
import { SettingGroup } from "./SettingGroup";

/** "3 signed in" for the Settings list; undefined while unknown */
export function devicesSummary(
  data: { enabled: boolean; devices: unknown[] } | undefined
): string | undefined {
  if (!data) return undefined;
  if (!data.enabled) return "No sign-in";
  return `${data.devices.length} signed in`;
}

/** The section's grey heading above its card (.t-sec) */
function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="t-sec mt-5 mr-[var(--settings-gutter-r,20px)] mb-2 ml-[calc(var(--settings-gutter-l,20px)+4px)] first:mt-0">
      {children}
    </h3>
  );
}

function Note({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <p
      className={
        "px-[calc(var(--settings-gutter-l,20px)+4px)] pt-1.5 text-[13px] " +
        (tone === "error" ? "text-red-500" : "text-muted-foreground")
      }
    >
      {children}
    </p>
  );
}

/** The 36px tile before a device, from its label */
function DeviceTile({ label }: { label: string }) {
  const Icon = /iPad/.test(label)
    ? Tablet
    : /iPhone|Android/.test(label)
      ? Smartphone
      : /Mac|Windows|Linux|Chromebook/.test(label)
        ? Laptop
        : Globe;
  return (
    <span
      aria-hidden
      className="bg-foreground/[0.07] grid h-9 w-9 shrink-0 place-items-center rounded-[10px]"
    >
      <Icon className="text-muted-foreground h-[18px] w-[18px]" />
    </span>
  );
}

/**
 * Labs' owner-only terminal and files, while it's on: what now needs the
 * owner (lib/owner-doors.ts). With no sign-in, a program on this machine
 * can still get the proof the page gets, so it says so
 */
function OwnerDoorsNote({ signIn }: { signIn: boolean }) {
  return (
    <Note>
      Owner-only is on: opening a terminal, reading or changing files outside a
      chat&apos;s own folder, and starting commands from AgentOS need you, not a
      chat.
      {signIn
        ? ""
        : " Without sign-in this only stops a chat that isn't trying hard."}
    </Note>
  );
}

function signedInOn(at: number): string {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function usedText(device: DeviceView): string {
  if (device.current) return "In use now";
  const ago = timeAgo(device.lastSeenAt);
  return ago === "just now" ? "Last used just now" : `Last used ${ago}`;
}

/**
 * Settings → Devices: every browser and app signed in to this server, with
 * a sign-out for each and for all but this one. Signing a device out ends
 * its access at once: its next request is refused and its open terminals
 * close (lib/devices.ts).
 */
export function DevicesSection() {
  const { data, error, isLoading } = useDevices();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const ownerDoors = useFlag("ownerDoors");

  if (isLoading) return null;
  if (error) {
    return <Note tone="error">{error.message}</Note>;
  }
  if (!data) return null;
  if (!data.enabled) {
    return (
      <>
        <Note>
          This server doesn&apos;t ask anyone to sign in, so there are no
          signed-in devices to show.
        </Note>
        {ownerDoors && <OwnerDoorsNote signIn={false} />}
      </>
    );
  }

  const others = data.devices.filter((d) => !d.current);

  const run = async (body: { end: string } | { endOthers: true }) => {
    setBusy(true);
    setFailure(null);
    try {
      await endDevices(body);
      setConfirming(null);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Couldn't sign it out");
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries({ queryKey: deviceKeys.all });
    }
  };

  const signOut = (device: DeviceView) => {
    // This device: the usual sign-out, which ends it and clears its cookie
    if (device.current) window.location.assign("/auth/logout");
    else void run({ end: device.id });
  };

  return (
    <div className="flex flex-col pb-4">
      <Heading>Signed in</Heading>
      {data.devices.length === 0 ? (
        <Note>No devices are signed in.</Note>
      ) : (
        <SettingGroup className="my-0">
          {data.devices.map((device) => {
            const asking = confirming === device.id;
            return (
              <div
                key={device.id}
                className="flex min-h-[64px] flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5"
              >
                <DeviceTile label={device.label} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px]">
                    <span className="min-w-0 truncate">{device.label}</span>
                    {device.current && (
                      <span className="bg-primary/15 text-primary shrink-0 rounded-full px-2 py-px text-[12px] font-medium">
                        This device
                      </span>
                    )}
                  </span>
                  <span className="text-muted-foreground block text-[13px]">
                    {asking
                      ? device.current
                        ? "Sign out here? You'll need to sign in again."
                        : `Sign out ${device.label}? It will need to sign in again.`
                      : `${usedText(device)} · Signed in ${signedInOn(device.createdAt)}`}
                  </span>
                </span>
                {asking ? (
                  <span className="ml-auto flex shrink-0 gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => signOut(device)}
                    >
                      {busy ? "Signing out..." : "Sign out"}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto shrink-0 text-red-500 hover:text-red-500"
                    disabled={busy}
                    aria-label={`Sign out ${device.label}`}
                    onClick={() => {
                      setFailure(null);
                      setConfirming(device.id);
                    }}
                  >
                    Sign out
                  </Button>
                )}
              </div>
            );
          })}
        </SettingGroup>
      )}
      <Note>
        Signing a device out ends its access at once. Its open terminals close
        and it has to sign in again.
      </Note>
      {ownerDoors && <OwnerDoorsNote signIn />}

      {others.length > 0 && (
        <>
          <SettingGroup className="mt-5">
            <div className="flex min-h-[56px] flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] text-red-500">
                  Sign out everywhere else
                </span>
                <span className="text-muted-foreground block text-[13px]">
                  {confirming === "others"
                    ? `Sign out ${others.length === 1 ? "the other device" : `all ${others.length} other devices`}? This one stays signed in.`
                    : "Keeps only this device signed in."}
                </span>
              </span>
              {confirming === "others" ? (
                <span className="ml-auto flex shrink-0 gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirming(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => run({ endOthers: true })}
                  >
                    {busy ? "Signing out..." : "Sign out others"}
                  </Button>
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto shrink-0 text-red-500 hover:text-red-500"
                  disabled={busy}
                  onClick={() => {
                    setFailure(null);
                    setConfirming("others");
                  }}
                >
                  Sign out others
                </Button>
              )}
            </div>
          </SettingGroup>
        </>
      )}
      {failure && <Note tone="error">{failure}</Note>}
    </div>
  );
}
