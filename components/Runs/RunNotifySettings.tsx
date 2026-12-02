"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { SectionHeader } from "@/components/rows/AgentRow";
import { SettingGroup, SettingRow } from "@/components/Settings/SettingGroup";
import { Switch } from "@/components/ui/switch";
import {
  runKeys,
  setRunNotify,
  useRunNotify,
  type RunNotifySettings as Settings,
} from "@/data/runs";
import type { RunNotify } from "@/lib/runs/notify";
import { placesStore } from "@/stores/places";

/**
 * Settings, Notifications, Runs: whether a run that fails, or one that
 * took a while, tells you when it ends. Drawn only with Labs' Runs on
 */
export function RunNotifySettings() {
  const { runs } = useSnapshot(placesStore);
  if (!runs) return null;
  return <Switches />;
}

function Switches() {
  const { data, isError, refetch } = useRunNotify();
  const client = useQueryClient();

  const flip = async (patch: Partial<RunNotify>) => {
    const before = client.getQueryData<Settings>(runKeys.notify());
    if (before) client.setQueryData(runKeys.notify(), { ...before, ...patch });
    try {
      const saved = await setRunNotify(patch);
      client.setQueryData(runKeys.notify(), saved);
    } catch (e) {
      if (before) client.setQueryData(runKeys.notify(), before);
      toast.error(e instanceof Error ? e.message : "It wasn't saved.");
    }
  };

  const minutes = data?.longMinutes ?? 5;
  return (
    <section aria-label="Runs">
      <SectionHeader className="px-5 pt-4">Runs</SectionHeader>
      <SettingGroup>
        {data ? (
          <>
            <SettingRow label="When a run fails">
              <Switch
                checked={data.failed}
                onCheckedChange={(failed) => void flip({ failed })}
              />
            </SettingRow>
            <SettingRow
              label={`When a run that took over ${minutes} minutes finishes`}
            >
              <Switch
                checked={data.long}
                onCheckedChange={(long) => void flip({ long })}
              />
            </SettingRow>
          </>
        ) : (
          <div className="flex min-h-[50px] items-center justify-center gap-3">
            {isError ? (
              <>
                <span className="text-muted-foreground text-xs">
                  Couldn&apos;t load these choices
                </span>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="text-nx-ac2 min-h-[38px] text-xs font-medium"
                >
                  Try again
                </button>
              </>
            ) : (
              <Loader2
                aria-label="Loading"
                className="text-muted-foreground h-4 w-4 animate-spin"
              />
            )}
          </div>
        )}
      </SettingGroup>
      <p className="text-muted-foreground px-5 pt-1.5 text-xs">
        For commands and jobs, on this server or a linked machine. Never for a
        run you cancelled. On the iPhone app, it opens the chat that started the
        run.
      </p>
    </section>
  );
}
