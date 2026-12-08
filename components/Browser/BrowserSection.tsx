"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { SettingGroup, SettingRow } from "@/components/Settings/SettingGroup";
import { Switch } from "@/components/ui/switch";
import { useBrowserChange, useBrowserSettings } from "@/data/browser";
import type {
  AllowEntry,
  BrowserMachineView,
  RecentAsk,
} from "@/lib/browser/types";

/** The section's grey heading above its card (.t-sec) */
function Heading({ children, aside }: { children: ReactNode; aside?: string }) {
  return (
    <div className="mt-5 mr-[var(--settings-gutter-r,20px)] mb-2 ml-[calc(var(--settings-gutter-l,20px)+4px)] flex items-baseline gap-2 first:mt-0">
      <h3 className="t-sec flex-1">{children}</h3>
      {aside && (
        <span className="text-muted-foreground text-[12px]">{aside}</span>
      )}
    </div>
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

const ANSWER: Record<RecentAsk["answer"], string> = {
  once: "Allowed once",
  always: "Allowed always",
  no: "You said no",
  timeout: "No answer, timed out after 5 min",
};

function when(at: number): string {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(undefined, {
    ...(today ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

function machineHint(m: BrowserMachineView): string {
  if (!m.online) return m.on ? "On · offline now" : "Offline now";
  if (!m.able)
    return "It needs Chrome, Edge or Chromium installed there, and an AgentOS update";
  return m.on ? "On · runs there, never here" : "Off";
}

const rowButton =
  "text-muted-foreground hover:text-foreground hover:bg-secondary nx-touch:min-h-11 pointer-coarse:min-h-11 min-h-8 shrink-0 rounded-lg px-2.5 text-[13px] font-medium disabled:opacity-50";

/**
 * Settings → Browser (Labs' Browser for chats): "Let chats use a browser",
 * which Chrome on this server, the allowed sites by project, and the last
 * week's asks. Only the owner's page can change any of it
 */
export function BrowserSection() {
  const { data, error, isLoading } = useBrowserSettings();
  const change = useBrowserChange();
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const [site, setSite] = useState("");
  const [project, setProject] = useState<string>("");
  const [pathError, setPathError] = useState<string | null>(null);

  const run = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await change(body);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't work");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return <Note>Loading</Note>;
  if (error || !data)
    return <Note tone="error">{error?.message ?? "It didn't load"}</Note>;

  const projectName = (id: string | null) =>
    id === null
      ? "All projects"
      : (data.projects.find((p) => p.id === id)?.name ?? "A project");
  const groups = new Map<string | null, AllowEntry[]>();
  for (const e of data.allow) {
    const list = groups.get(e.projectId) ?? [];
    list.push(e);
    groups.set(e.projectId, list);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) =>
    a === null
      ? -1
      : b === null
        ? 1
        : projectName(a).localeCompare(projectName(b))
  );

  const savePath = async (value: string) => {
    setPathError(null);
    setBusy(true);
    try {
      await change({ chromePath: value });
      setPath("");
    } catch (e) {
      setPathError(e instanceof Error ? e.message : "That isn't Chrome");
    } finally {
      setBusy(false);
    }
  };

  const addSite = async (e: FormEvent) => {
    e.preventDefault();
    if (!site.trim()) return;
    if (await run({ allow: { host: site, projectId: project || null } }))
      setSite("");
  };

  const engine = data.engine;

  return (
    <div data-browser-settings="">
      <Heading>Chats on this server</Heading>
      <SettingGroup>
        <SettingRow
          label="Let chats use a browser"
          hint="A chat opens its own previews and the sites you allow, and asks you in the chat before any other site. You watch it beside the chat."
        >
          <Switch
            checked={data.on}
            disabled={busy}
            onCheckedChange={(on) => void run({ chats: on })}
          />
        </SettingRow>
      </SettingGroup>
      <Note>
        Each chat gets a fresh, empty profile that is deleted when its browser
        closes: no saved sign-ins, no passwords, no cookies kept. AgentOS itself
        is never reachable from it. At most {data.most} open at once; each
        closes after 10 minutes unused or an hour at most.
      </Note>

      {!!data.machines?.length && (
        <>
          <Heading>Chats on linked machines</Heading>
          <SettingGroup>
            {data.machines.map((m) => (
              <SettingRow
                key={m.id}
                label={`Chats on ${m.name} use its own browser`}
                hint={machineHint(m)}
              >
                <Switch
                  data-browser-machine={m.id}
                  aria-label={`Chats on ${m.name} use its own browser`}
                  checked={m.on}
                  disabled={busy || (!m.on && m.able === false)}
                  onCheckedChange={(on) =>
                    void run({ machine: { id: m.id, on } })
                  }
                />
              </SettingRow>
            ))}
          </SettingGroup>
          <Note>
            A chat there opens that machine&apos;s own dev servers in a hidden
            browser on that machine, with a fresh profile deleted afterwards.
            Other sites stay closed to it there. Off: its chats have no browser.
          </Note>
        </>
      )}

      <Heading>Browser on this server</Heading>
      <SettingGroup>
        <SettingRow
          as="div"
          label={
            engine.state === "ready" || engine.state === "fake"
              ? (engine.version ?? "Chrome")
              : "No browser is set up on this machine"
          }
          hint={
            engine.state === "ready"
              ? engine.path
              : engine.state === "bad"
                ? (engine.text ?? "That path didn't check out.")
                : engine.state === "fake"
                  ? "The test rig's stand-in. Nothing is started."
                  : "Give the path to Chrome or Chromium on this server, or pick one found here."
          }
        >
          {engine.state === "ready" && (
            <button
              type="button"
              className={rowButton}
              disabled={busy}
              onClick={() => void run({ chromePath: null })}
            >
              Clear
            </button>
          )}
        </SettingRow>
        {engine.state !== "fake" && (
          <form
            className="flex items-center gap-2 px-3.5 py-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (path.trim()) void savePath(path.trim());
            }}
          >
            <input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/usr/bin/chromium"
              aria-label="Path to Chrome or Chromium"
              autoComplete="off"
              spellCheck={false}
              className="bg-secondary nx-touch:min-h-11 min-h-8 min-w-0 flex-1 rounded-lg px-3 text-[14px] outline-none pointer-coarse:min-h-11"
            />
            <button
              type="submit"
              disabled={busy || !path.trim()}
              className="bg-secondary nx-touch:min-h-11 min-h-8 shrink-0 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11"
            >
              Check and use
            </button>
          </form>
        )}
        {engine.state !== "fake" &&
          data.candidates
            .filter((c) => c !== engine.path)
            .map((c) => (
              <SettingRow
                key={c}
                as="div"
                label={<span className="[overflow-wrap:anywhere]">{c}</span>}
                hint="Found on this server"
              >
                <button
                  type="button"
                  className={rowButton}
                  disabled={busy}
                  onClick={() => void savePath(c)}
                >
                  Use this
                </button>
              </SettingRow>
            ))}
        <SettingRow
          label="Run without Chrome's sandbox"
          hint="Only if Chrome won't start in this container. The address rules still hold."
        >
          <Switch
            checked={data.noSandbox}
            disabled={busy}
            onCheckedChange={(v) => void run({ noSandbox: v })}
          />
        </SettingRow>
      </SettingGroup>
      {pathError && <Note tone="error">{pathError}</Note>}

      <Heading aside="Local previews are always allowed">Allowed sites</Heading>
      <SettingGroup>
        {ordered.length === 0 && (
          <SettingRow
            as="div"
            muted
            label="No sites yet"
            hint="When a chat asks for a site, Always adds it here."
          />
        )}
        {ordered.map(([pid, entries]) => (
          <div key={pid ?? "all"} className="flex flex-col">
            <p className="text-muted-foreground px-3.5 pt-2.5 text-[12px] font-medium">
              {projectName(pid)}
            </p>
            {entries.map((e) => (
              <SettingRow
                key={`${e.host}:${pid}`}
                as="div"
                label={
                  <span className="[overflow-wrap:anywhere]">{e.host}</span>
                }
                hint={`and its subdomains · added ${when(e.at)}`}
              >
                <button
                  type="button"
                  className={rowButton}
                  disabled={busy}
                  aria-label={`Remove ${e.host}`}
                  onClick={() =>
                    void run({ disallow: { host: e.host, projectId: pid } })
                  }
                >
                  Remove
                </button>
              </SettingRow>
            ))}
          </div>
        ))}
        <form
          onSubmit={addSite}
          className="flex flex-wrap items-center gap-2 px-3.5 py-2.5"
        >
          <input
            value={site}
            onChange={(e) => setSite(e.target.value)}
            placeholder="github.com"
            aria-label="A site to allow"
            autoComplete="off"
            spellCheck={false}
            className="bg-secondary nx-touch:min-h-11 min-h-8 min-w-[10rem] flex-1 rounded-lg px-3 text-[14px] outline-none pointer-coarse:min-h-11"
          />
          <select
            value={project}
            onChange={(e) => setProject(e.target.value)}
            aria-label="For which project"
            className="bg-secondary nx-touch:min-h-11 min-h-8 max-w-[12rem] rounded-lg px-2 text-[13px] pointer-coarse:min-h-11"
          >
            <option value="">All projects</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busy || !site.trim()}
            className="bg-secondary nx-touch:min-h-11 min-h-8 shrink-0 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11"
          >
            Add
          </button>
        </form>
      </SettingGroup>
      <Note>
        Private network addresses open only when you list them here. Link-local
        and cloud metadata addresses never do.
      </Note>

      <Heading aside="Last 7 days">Recent requests</Heading>
      <SettingGroup>
        {data.recent.length === 0 ? (
          <SettingRow as="div" muted label="No requests yet" />
        ) : (
          data.recent
            .slice(0, 20)
            .map((r) => (
              <SettingRow
                key={`${r.host}:${r.at}`}
                as="div"
                label={
                  <span className="[overflow-wrap:anywhere]">{r.host}</span>
                }
                hint={`${ANSWER[r.answer]} · ${r.title} · ${when(r.at)}`}
              />
            ))
        )}
      </SettingGroup>

      {data.open.length > 0 && (
        <>
          <Heading>Open now</Heading>
          <SettingGroup>
            {data.open.map((o) => (
              <SettingRow
                key={o.sessionId}
                as="div"
                label={o.title}
                hint={o.url ?? "Blank page"}
              />
            ))}
          </SettingGroup>
        </>
      )}
      <Note>
        Sign-ins stay out of it. Agents see the page, never your passwords.
      </Note>
    </div>
  );
}
