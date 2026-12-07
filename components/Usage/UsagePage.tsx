"use client";

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  BookOpen,
  Check,
  Folder,
  Laptop,
  Pause,
  RefreshCw,
  Server,
  TriangleAlert,
} from "lucide-react";
import { useClaudeUsage } from "@/components/UsageMonitor";
import {
  useAccountsAcross,
  useMachinesUsage,
  useRescan,
  useUsage,
  type MachineUsageState,
} from "@/data/usage";
import { AccountsAcrossCard } from "./AccountsAcross";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  USAGE_RANGES,
  type UsageAnswer,
  type UsageRange,
} from "@/lib/usage/types";
import {
  LIMIT_WORDS,
  RANGE_LABEL,
  RANGE_TITLE,
  dayLabel,
  formatCost,
  formatTokens,
  gridLevel,
  limitState,
  mergeUsage,
  modelName,
  monthLabels,
  resetText,
  shortDay,
  weekdayPlural,
  weekdayShort,
  type MachineUsage,
  type UsageRow,
  type UsageView,
} from "@/lib/usage/view";
import { cn } from "@/lib/utils";

const HERE = "This server";

/**
 * Labs' Usage, in Settings: the plan's limits, the last 12 weeks of chats,
 * tokens and estimated cost for the range, and every project's share,
 * this server's and each linked machine's that shares its own. Narrow
 * (a phone, the closed Duo, the open Duo's right page) it stacks and the
 * projects are a list; wide (the desktop) they're a table
 */
export function UsagePage() {
  const [range, setRange] = useState<UsageRange>("7d");
  const here = useUsage(range);
  const machines = useMachinesUsage(range);
  const rescan = useRescan();
  // Labs' AI accounts on: every machine's accounts in place of the one card
  const accounts = useAccountsAcross(here.data ?? null, machines);

  const view = useMemo(() => {
    if (!here.data) return null;
    const parts: MachineUsage[] = [
      { id: HUB_TARGET, name: HERE, summary: here.data },
      ...machines
        .filter((m): m is MachineUsageState & { data: UsageAnswer } => !!m.data)
        .map((m) => ({ id: m.id, name: m.name, summary: m.data })),
    ];
    return mergeUsage(parts);
  }, [here.data, machines]);

  const notShared = machines.filter((m) => m.off).map((m) => m.name);
  const failing = machines.filter((m) => m.error).map((m) => m.name);

  return (
    <div className="@container flex flex-col gap-3 pr-[var(--settings-gutter-r,20px)] pl-[var(--settings-gutter-l,20px)]">
      <div className="flex flex-wrap items-center gap-2">
        <RangeSwitch value={range} onChange={setRange} />
        <span className="grow" />
        <ScanLine
          answer={here.data ?? null}
          busy={rescan.busy}
          onScan={() => void rescan.run()}
        />
      </div>
      {rescan.line && (
        <p role="alert" className="text-nx-warn text-[13px]">
          {rescan.line}
        </p>
      )}

      {accounts ? (
        <AccountsAcrossCard machines={accounts} range={range} />
      ) : (
        <AccountCard />
      )}

      {here.isError && !here.data ? (
        <Card>
          <p className="text-muted-foreground text-[14px]">
            {here.error.message}
          </p>
        </Card>
      ) : !view || !here.data ? (
        <Loading />
      ) : (
        <>
          <div className="flex flex-col gap-3 @3xl:flex-row @3xl:items-stretch">
            <ActivityCard view={view} />
            <TotalsCard view={view} range={range} answer={here.data} />
          </div>
          <ProjectsCard view={view} range={range} />
        </>
      )}

      {(notShared.length > 0 || failing.length > 0) && (
        <p className="text-muted-foreground text-[13px]">
          {notShared.length > 0 &&
            `${notShared.join(", ")} ${notShared.length === 1 ? "isn't" : "aren't"} sharing usage: turn on Usage in Labs there. `}
          {failing.length > 0 &&
            `${failing.join(", ")} couldn't be read just now.`}
        </p>
      )}

      <p className="text-muted-foreground flex items-start gap-1.5 text-[13px]">
        <BookOpen aria-hidden className="mt-[2px] h-3.5 w-3.5 shrink-0" />
        <span>
          Costs are estimates in US dollars from the price list that ships with
          AgentOS
          {here.data ? ` (prices as of ${here.data.pricesAsOf})` : ""}. Tokens
          come from Claude Code&apos;s own files on each machine; only totals
          are kept, never what a chat said. Limits are the ones Claude usage
          already shows: nothing here signs in again.
        </span>
      </p>
    </div>
  );
}

function Card({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "group-card nx-desk:rounded-[10px] flex min-w-0 flex-col gap-3 p-3.5",
        className
      )}
    >
      {children}
    </section>
  );
}

function RangeSwitch({
  value,
  onChange,
}: {
  value: UsageRange;
  onChange: (range: UsageRange) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Range"
      className="bg-nx-b3 flex rounded-[9px] p-[3px]"
    >
      {USAGE_RANGES.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => onChange(r)}
          className={cn(
            "h-8 rounded-[7px] px-3 text-[13px] font-medium",
            value === r
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {RANGE_LABEL[r]}
        </button>
      ))}
    </div>
  );
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

function ScanLine({
  answer,
  busy,
  onScan,
}: {
  answer: UsageAnswer | null;
  busy: boolean;
  onScan: () => void;
}) {
  const scan = answer?.scan;
  const words = !answer
    ? ""
    : scan?.lastPassAt == null
      ? "Not read yet"
      : scan.behind
        ? "Still reading earlier chats"
        : `Updated ${ago(scan.lastPassAt)}`;
  return (
    <span className="text-muted-foreground flex items-center gap-1 text-[13px]">
      {words}
      <button
        type="button"
        onClick={onScan}
        disabled={busy}
        aria-label="Read Claude Code's files now"
        className="hover:bg-accent active:bg-accent text-foreground/80 flex h-8 items-center gap-1.5 rounded-lg px-2.5 font-medium disabled:opacity-50"
      >
        <RefreshCw
          aria-hidden
          className={cn("h-3.5 w-3.5", busy && "animate-spin")}
        />
        Scan now
      </button>
    </span>
  );
}

/** This server's Claude plan: the 5-hour window and the week */
function AccountCard() {
  const { data, isPending } = useClaudeUsage();
  const usage = data && !data.error ? data : null;
  const state = usage
    ? limitState(usage.five_hour.utilization, usage.seven_day.utilization)
    : null;
  return (
    <Card label="Claude account">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="bg-nx-acbg text-nx-ac2 grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[11px] font-bold"
        >
          C
        </span>
        <b className="font-semibold">Claude</b>
        {usage?.plan && (
          <span className="text-muted-foreground text-[14px]">
            {usage.plan}
          </span>
        )}
        <span className="grow" />
        {state && (
          <span
            className={cn(
              "flex h-6 items-center gap-1 rounded-full px-2 text-[12px] font-medium",
              state === "limit"
                ? "bg-nx-warn-bg text-nx-warn"
                : state === "low"
                  ? "bg-nx-b3 text-foreground/80"
                  : "bg-nx-ok-bg text-nx-ok"
            )}
          >
            {state === "limit" ? (
              <Pause aria-hidden className="h-3 w-3" />
            ) : state === "low" ? (
              <TriangleAlert aria-hidden className="h-3 w-3" />
            ) : (
              <Check aria-hidden className="h-3 w-3" />
            )}
            {LIMIT_WORDS[state]}
          </span>
        )}
      </div>
      {usage ? (
        <div className="flex flex-col gap-3 @lg:flex-row @lg:gap-5">
          <LimitMeter
            label="5-hour window"
            pct={usage.five_hour.utilization}
            resetsAt={usage.five_hour.resets_at}
          />
          <LimitMeter
            label="This week"
            pct={usage.seven_day.utilization}
            resetsAt={usage.seven_day.resets_at}
          />
        </div>
      ) : (
        <p className="text-muted-foreground text-[14px]">
          {isPending
            ? "Reading the limits…"
            : data?.signIn === "waiting"
              ? "Limits come back once Claude Code renews its sign-in, the next time a Claude chat runs."
              : "No limits reported yet."}
        </p>
      )}
      {usage?.stale && (
        <p className="text-muted-foreground text-[12px]">
          These are the last figures AgentOS had.
        </p>
      )}
    </Card>
  );
}

function LimitMeter({
  label,
  pct,
  resetsAt,
}: {
  label: string;
  pct: number | null;
  resetsAt: string | null;
}) {
  const value = Math.max(0, Math.min(100, Math.round(pct ?? 0)));
  const full = value >= 100;
  const when = resetText(resetsAt);
  return (
    <div className="flex min-w-0 grow basis-0 flex-col gap-1.5">
      <div className="flex items-center text-[13px]">
        <span className="text-foreground/80">{label}</span>
        <span className="grow" />
        <b className={cn("font-semibold tabular-nums", full && "text-nx-warn")}>
          {value}%
        </b>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="bg-nx-b4 h-1.5 overflow-hidden rounded-[3px]"
      >
        <div
          className={cn("h-full", full ? "bg-nx-warn" : "bg-primary")}
          style={{ width: `${value}%` }}
        />
      </div>
      {when && (
        <span className="text-muted-foreground text-[12px]">
          {full ? `Back at ${when}` : `Resets ${when}`}
        </span>
      )}
    </div>
  );
}

const LEVEL_OPACITY = [0, 0.3, 0.55, 0.8, 1];
const ROW_LABELS = ["Mon", "", "Wed", "", "Fri", "", "Sun"];

export function ActivityCard({ view }: { view: UsageView }) {
  const max = Math.max(0, ...view.grid.map((d) => d.chats));
  const months = monthLabels(view.grid);
  return (
    <Card label="Activity" className="@3xl:flex-none">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <b className="font-semibold">Activity</b>
        <span className="text-muted-foreground text-[13px]">
          last 12 weeks, chats per day
        </span>
      </div>
      <div
        className="flex gap-2 overflow-x-auto"
        // 17px squares, smaller when the page is too narrow for 12 weeks
        style={
          {
            "--cell": "min(17px, calc((100cqw - 104px) / 12))",
          } as CSSProperties
        }
      >
        <div
          aria-hidden
          className="text-muted-foreground grid shrink-0 grid-rows-[12px_repeat(7,var(--cell))] gap-y-1 text-[10px] leading-[var(--cell)]"
        >
          <span />
          {ROW_LABELS.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </div>
        <div className="flex shrink-0 flex-col gap-1">
          <div
            aria-hidden
            className="text-muted-foreground grid h-3 grid-cols-[repeat(12,var(--cell))] gap-x-1 text-[10px] leading-3"
          >
            {months.map((m, i) => (
              <span key={i} className="overflow-visible whitespace-nowrap">
                {m ?? ""}
              </span>
            ))}
          </div>
          <div
            role="img"
            aria-label={`Chats per day over the last 12 weeks, ${view.grid.reduce((n, d) => n + d.chats, 0)} in all`}
            className="grid grid-flow-col grid-cols-[repeat(12,var(--cell))] grid-rows-[repeat(7,var(--cell))] gap-1"
          >
            {view.grid.map((d) => {
              const level = gridLevel(d.chats, max);
              return (
                <i
                  key={d.day}
                  title={
                    d.future
                      ? undefined
                      : `${d.chats} ${d.chats === 1 ? "chat" : "chats"} on ${dayLabel(d.day)}`
                  }
                  className={cn(
                    "block rounded-[3px]",
                    d.future
                      ? "border-nx-ln border border-dashed"
                      : level === 0
                        ? "bg-nx-b3"
                        : "bg-primary"
                  )}
                  style={
                    !d.future && level > 0
                      ? { opacity: LEVEL_OPACITY[level] }
                      : undefined
                  }
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
        <span>
          {view.busiestWeekday === null
            ? "No chats yet"
            : `Busiest: ${weekdayPlural(view.busiestWeekday)}`}
        </span>
        <span className="min-w-6 grow" />
        <span className="mr-0.5">Less</span>
        {LEVEL_OPACITY.map((o, i) => (
          <i
            key={i}
            aria-hidden
            className={cn(
              "block h-2.5 w-2.5 rounded-[2px]",
              i === 0 ? "bg-nx-b3" : "bg-primary"
            )}
            style={i > 0 ? { opacity: o } : undefined}
          />
        ))}
        <span className="ml-0.5">More</span>
      </div>
    </Card>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-muted-foreground text-[13px]">{label}</span>
      <span className="text-[20px] font-semibold tracking-[-0.01em] tabular-nums">
        {children}
      </span>
    </div>
  );
}

export function TotalsCard({
  view,
  range,
  answer,
}: {
  view: UsageView;
  range: UsageRange;
  answer: UsageAnswer;
}) {
  const { totals } = view;
  const bars =
    range === "today"
      ? view.hours.map((h) => ({
          key: String(h.hour),
          label: `${h.hour}:00`,
          cost: h.cost,
          tokens: h.tokens,
        }))
      : view.days.map((d) => ({
          key: d.day,
          label: dayLabel(d.day),
          cost: d.cost,
          tokens: d.tokens,
        }));
  // Cost when anything has a price, else tokens
  const byCost = bars.some((b) => b.cost > 0);
  const value = (b: (typeof bars)[number]) => (byCost ? b.cost : b.tokens);
  const max = Math.max(0, ...bars.map(value));
  const where =
    view.machines.length === 1
      ? "this server"
      : `this server and ${view.machines.slice(1).join(", ")}`;
  const first = bars[0];
  const middle = bars[Math.floor(bars.length / 2)];
  const empty = totals.tokens === 0;

  return (
    <Card label={RANGE_TITLE[range]} className="@3xl:grow">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <b className="font-semibold">{RANGE_TITLE[range]}</b>
        <span className="text-muted-foreground text-[13px]">{where}</span>
        <span className="grow" />
        {!empty && (
          <span className="text-muted-foreground flex items-center gap-1.5 text-[12px]">
            <i aria-hidden className="bg-primary block h-2 w-2 rounded-[2px]" />
            {byCost ? "estimated cost" : "tokens"} per{" "}
            {range === "today" ? "hour" : "day"}
          </span>
        )}
      </div>
      {empty ? (
        <p className="text-muted-foreground py-6 text-center text-[14px]">
          {answer.scan.lastPassAt == null
            ? "Reading Claude Code's files for the first time…"
            : range === "today"
              ? "No Claude chats yet today."
              : "No Claude chats in this range."}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 @lg:flex @lg:gap-7">
            <Stat label="Tokens">{formatTokens(totals.tokens)}</Stat>
            <Stat label="Estimated cost">{formatCost(totals.cost)}</Stat>
            <Stat label="Chats">{totals.chats}</Stat>
            {range === "today" || !view.busiest ? (
              <Stat label="Messages">{totals.messages}</Stat>
            ) : (
              <Stat label="Busiest day">
                {byCost
                  ? formatCost(view.busiest.cost)
                  : formatTokens(view.busiest.tokens)}{" "}
                <span className="text-muted-foreground text-[13px] font-normal">
                  {dayLabel(view.busiest.day)}
                </span>
              </Stat>
            )}
          </div>
          {totals.unpriced > 0 && (
            <p className="text-muted-foreground text-[12px]">
              {formatTokens(totals.unpriced)} of these tokens are on models the
              price list doesn&apos;t know, so they aren&apos;t in the cost.
            </p>
          )}
          <div
            role="img"
            aria-label={`${byCost ? "Estimated cost" : "Tokens"} per ${range === "today" ? "hour" : "day"}`}
            className={cn(
              "border-nx-ln flex min-h-[70px] grow items-end border-b",
              bars.length > 12 ? "gap-[3px]" : "gap-2"
            )}
          >
            {bars.map((b) => (
              <i
                key={b.key}
                title={`${b.label}: ${byCost ? formatCost(b.cost) : formatTokens(b.tokens)}`}
                className="bg-primary block min-w-0 flex-1 rounded-t-[3px]"
                style={{
                  height:
                    max > 0
                      ? `${Math.max(value(b) > 0 ? 3 : 0, (value(b) / max) * 100)}%`
                      : 0,
                }}
              />
            ))}
          </div>
          <div className="text-muted-foreground flex text-[11px]">
            {range === "7d" ? (
              view.days.map((d, i) => (
                <span key={d.day} className="flex-1 text-center">
                  {i === view.days.length - 1 ? "Today" : weekdayShort(d.day)}
                </span>
              ))
            ) : (
              <>
                <span>
                  {range === "today" ? "0:00" : first && shortDay(first.key)}
                </span>
                <span className="grow" />
                {range === "30d" && middle && (
                  <>
                    <span>{shortDay(middle.key)}</span>
                    <span className="grow" />
                  </>
                )}
                <span>{range === "today" ? "Now" : "Today"}</span>
              </>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function MachineIcon({ row }: { row: UsageRow }) {
  const Icon = row.machineId === HUB_TARGET ? Server : Laptop;
  return <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />;
}

export function ProjectsCard({
  view,
  range,
}: {
  view: UsageView;
  range: UsageRange;
}) {
  const rows = view.rows;
  const totalCost = rows.reduce((n, r) => n + r.cost, 0);
  const share = (r: UsageRow) =>
    totalCost > 0 ? Math.round((r.cost / totalCost) * 100) : 0;
  const cost = (r: UsageRow) =>
    r.cost > 0 || r.unpriced === 0 ? formatCost(r.cost) : "Unknown";
  if (rows.length === 0) return null;
  const machines = new Set(rows.map((r) => r.machineId)).size;
  const total = {
    tokens: rows.reduce((n, r) => n + r.tokens, 0),
    chats: view.totals.chats,
  };

  return (
    <>
      {/* Wide: a table, scrolling inside its own box when it must */}
      <section
        aria-label="Projects"
        className="group-card nx-desk:rounded-[10px] hidden overflow-x-auto py-1 @2xl:block"
      >
        <table className="w-full min-w-[640px] border-collapse text-[14px]">
          <thead>
            <tr className="text-muted-foreground border-nx-ln border-b text-left text-[13px]">
              <th className="px-4 py-2 font-medium">Project</th>
              <th className="px-2 py-2 font-medium">Machine</th>
              <th className="px-2 py-2 font-medium">Mostly on</th>
              <th className="px-2 py-2 text-right font-medium">Tokens</th>
              <th className="px-2 py-2 text-right font-medium">Est. cost</th>
              <th className="px-2 py-2 text-right font-medium">Chats</th>
              <th className="w-[150px] py-2 pr-4 pl-6 font-medium">
                Share of cost
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.machineId}:${r.key}`}>
                <td className="px-4 py-2">
                  <span className="flex items-center gap-2">
                    <Folder
                      aria-hidden
                      className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                    />
                    <span className="truncate">{r.name}</span>
                  </span>
                </td>
                <td className="text-foreground/80 px-2 py-2">
                  <span className="flex items-center gap-1.5">
                    <MachineIcon row={r} />
                    {r.machine}
                  </span>
                </td>
                <td className="text-foreground/80 px-2 py-2">
                  {modelName(r.model)}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {formatTokens(r.tokens)}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{cost(r)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.chats}</td>
                <td className="py-2 pr-4 pl-6">
                  <span
                    aria-label={`${share(r)}% of the cost`}
                    className="bg-nx-b4 block h-1.5 rounded-[3px]"
                  >
                    <span
                      className="bg-primary block h-full rounded-[3px]"
                      style={{ width: `${share(r)}%` }}
                    />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-nx-ln border-t font-semibold">
              <td className="px-4 py-2">All projects</td>
              <td className="text-muted-foreground px-2 py-2 font-normal">
                {machines === 1 ? "1 machine" : `${machines} machines`}
              </td>
              <td />
              <td className="px-2 py-2 text-right tabular-nums">
                {formatTokens(total.tokens)}
              </td>
              <td className="px-2 py-2 text-right tabular-nums">
                {formatCost(totalCost)}
              </td>
              <td className="px-2 py-2 text-right tabular-nums">
                {total.chats}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </section>

      {/* Narrow: the top projects as a list */}
      <section aria-label="Projects" className="@2xl:hidden">
        <div className="text-muted-foreground flex items-center px-1 pb-1.5 text-[13px] font-medium">
          Projects
          <span className="grow" />
          <span className="font-normal">{RANGE_TITLE[range]}</span>
        </div>
        <ul className="group-card nx-desk:rounded-[10px] divide-hair divide-y">
          {rows.map((r) => (
            <li
              key={`${r.machineId}:${r.key}`}
              className="flex items-center gap-3 px-3.5 py-2.5"
            >
              <Folder
                aria-hidden
                className="text-muted-foreground h-4 w-4 shrink-0"
              />
              <span className="flex min-w-0 grow flex-col">
                <span className="truncate text-[15px]">{r.name}</span>
                <span className="text-muted-foreground truncate text-[13px]">
                  {r.machine} · {r.chats} {r.chats === 1 ? "chat" : "chats"} ·{" "}
                  {formatTokens(r.tokens)} tokens
                </span>
              </span>
              <span className="text-foreground/80 shrink-0 text-[14px] tabular-nums">
                {cost(r)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Reading usage"
      className="flex flex-col gap-3"
    >
      <div className="bg-nx-b3 h-[190px] animate-pulse rounded-[14px]" />
      <div className="bg-nx-b3 h-[160px] animate-pulse rounded-[14px]" />
    </div>
  );
}
