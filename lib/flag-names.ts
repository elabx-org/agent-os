/**
 * Flag names, defaults and labels, with no server imports so the Labs
 * section can use them. lib/flags.ts re-exports these and reads the values.
 */

export const FLAG_NAMES = [
  "queue",
  "snapshots",
  "limits",
  "autoResume",
  "autoSettle",
  "searchIndex",
  "prPoller",
  "chatDefault",
  "liveFullAccess",
  "modeAtIdle",
  "portProxy",
  "bgSendCleanup",
  "running",
  "claudeFullscreen",
  "machines",
  "newLook",
  "runs",
  "pipelines",
  "simulator",
  "pullRequests",
  "todos",
  "phoneApprovalLog",
  "automations",
  "chatBrowser",
  "coordinator",
  "usage",
  "phoneApproval",
  "limitCard",
  "ownerDoors",
  "accounts",
  "pipelineTriggers",
  "bringIn",
  "research",
  "compare",
] as const;

export type FlagName = (typeof FLAG_NAMES)[number];

export type Flags = Record<FlagName, boolean>;

/** Flags that start a background ticker (forced off by AGENTOS_DISABLE_TICKERS) */
export const TICKER_FLAGS: readonly FlagName[] = [
  "queue",
  "snapshots",
  "limits",
  "autoResume",
  "autoSettle",
  "searchIndex",
  "prPoller",
  "modeAtIdle",
];

export const FLAG_DEFAULTS: Flags = {
  queue: false,
  snapshots: false,
  limits: false,
  autoResume: false,
  autoSettle: false,
  searchIndex: false,
  prPoller: false,
  chatDefault: false,
  liveFullAccess: false,
  modeAtIdle: false,
  // The code-server replacement: on unless turned off (or AGENTOS_PROXY=0)
  portProxy: true,
  // M10: on, so "Send and start a new session" doesn't litter Now; Labs
  // turns it off (fresh sessions are then kept)
  bgSendCleanup: true,
  // M16: the Running view, off until it settles
  running: false,
  // Claude's own full-screen view keeps its history to itself, so a swipe
  // back is a round trip per row; normal mode leaves it to tmux, scrolled
  // on the device
  claudeFullscreen: false,
  // Linked machines (lib/link): another AgentOS, e.g. on a Mac, that dials
  // out to this one. Off: nothing can link and no request leaves this server
  machines: false,
  // AgentOS Next: grey surfaces, the compact desktop and its sidebar
  newLook: true,
  // AgentOS Next: every run (jobs, scripts, workflows, background agents)
  // on one page
  runs: false,
  // AgentOS Next: named steps saved in a project, run from Runs. Needs Runs
  pipelines: false,
  // The iOS Simulator of a linked Mac, live beside the chat (lib/sim). It
  // needs "machines" on too (lib/sim/hub-word.ts hubSimOn)
  simulator: false,
  // AgentOS Next phase 4: open pull requests of every project, read-only
  pullRequests: false,
  // AgentOS Next phase 5: to-dos and the board, each one started as a chat
  todos: false,
  // Phone approval, slice 0: only notes which owner-only changes will ask
  // for the owner's phone (lib/owner-approval). Nothing is blocked
  phoneApprovalLog: false,
  // AgentOS Next phase 5: saved automations that start a chat on a
  // schedule, and goals that keep one chat going within hard limits
  automations: false,
  // AgentOS Next phase 6: a browser on this server a chat can drive, with
  // the owner watching, holding the switch and the list of allowed sites
  chatBrowser: false,
  // AgentOS Next phase 6: one chat plans work as tasks and hands each to a
  // worker chat here or on a linked machine, a few at a time
  coordinator: false,
  // AgentOS Next phase 6: tokens, estimated cost and chats per project from
  // Claude Code's own transcripts on this server, read-only
  usage: false,
  // Phone approval, slice 1: owner-only changes wait for a signature from
  // the owner's enrolled iPhone once its switch in Settings is on
  // (lib/owner-approval/gate.ts). Off: every route acts as before
  phoneApproval: false,
  // AgentOS Next phase 6: a chat stopped at its usage limit gets its own
  // card on Now and Needs you (several at one reset share one), one phone
  // notice, and a switch that sends "continue" once when the limit resets
  limitCard: false,
  // Owner-only terminal and files (lib/owner-doors.ts): the terminal
  // socket, the routes that read or change any path and the ones that
  // start commands need the owner's proof, not just a call from this
  // machine. A chat keeps its own folder. Off: every route acts as before
  ownerDoors: false,
  // Several Claude sign-ins under the owner's profile (lib/ai-accounts):
  // pick one per chat, carry a chat on under another at its limit. Off:
  // every chat runs under Claude's own config as before
  accounts: false,
  // A saved pipeline runs by itself on a schedule, a push or a pull
  // request (lib/pipelines/triggers*.ts). Needs Pipelines. Off: nothing
  // fires and the Triggers block isn't shown
  pipelineTriggers: false,
  // Claude Code chats started with `claude` in a terminal on this server
  // can be listed and brought into AgentOS (lib/outside-chats.ts). Off:
  // nothing is read and the link isn't shown
  bringIn: false,
  // Labs' Research (lib/asks): the owner types a question and a Claude chat
  // on this server searches and reads the web, then writes a report. Off:
  // nothing runs and the Research button isn't shown
  research: false,
  // Labs' Compare models (lib/asks): one prompt, answered by two to four
  // models in chats of their own; the names stay hidden until the owner
  // picks. Off: nothing runs and the Compare models button isn't shown
  compare: false,
};

export const FLAGS_PREFERENCE_KEY = "flags";

/**
 * Per-session overrides (preference key "flagSessions"): a flag that is off
 * can be switched on for listed sessions only, e.g. the queue on one
 * non-critical live session before everywhere
 */
export const FLAG_SESSIONS_PREFERENCE_KEY = "flagSessions";

/** The flags that take a per-session override */
export const SESSION_FLAGS = [
  "queue",
  "snapshots",
] as const satisfies readonly FlagName[];

export type SessionFlagName = (typeof SESSION_FLAGS)[number];

export type FlagSessions = Partial<Record<SessionFlagName, string[]>>;

/** Known flags' lists of session ids from a stored value */
export function parseFlagSessions(value: unknown): FlagSessions {
  const out: FlagSessions = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const stored = value as Record<string, unknown>;
  for (const name of SESSION_FLAGS) {
    const ids = stored[name];
    if (Array.isArray(ids))
      out[name] = ids.filter((id): id is string => typeof id === "string");
  }
  return out;
}

/** What the Labs section shows for each flag */
export const FLAG_LABELS: Record<FlagName, { label: string; hint: string }> = {
  queue: {
    label: "Message queue",
    hint: "Holds messages until the session is ready for them",
  },
  snapshots: {
    label: "Turn snapshots",
    hint: "Records each turn's changes so it can be undone",
  },
  limits: {
    label: "Usage limits",
    hint: "Marks sessions that hit a usage limit and holds messages until it resets",
  },
  autoResume: {
    label: "Auto-resume",
    hint: "Resumes sessions when a usage limit resets",
  },
  autoSettle: {
    label: "Auto-settle",
    hint: "Settles idle sessions once their PR is merged",
  },
  searchIndex: {
    label: "Search index",
    hint: "Indexes transcripts in the background",
  },
  prPoller: {
    label: "PR checks",
    hint: "Polls GitHub for the PR of each session's branch",
  },
  chatDefault: {
    label: "Open sessions in chat",
    hint: "Off opens them in the terminal",
  },
  liveFullAccess: {
    label: "Instant full access",
    hint: "Full access joins Shift+Tab, so an agent could switch it on. New sessions only",
  },
  modeAtIdle: {
    label: "Permission changes wait for the turn",
    hint: "A mode picked mid-turn applies when the turn ends. Off applies it at once",
  },
  portProxy: {
    label: "Port proxy",
    hint: "Apps in the container at /proxy/<port>/, sign-in links from sessions. Off keeps the origin gate on",
  },
  bgSendCleanup: {
    label: "Remove unused new sessions",
    hint: "A session opened by Send and start a new session is deleted when left without a message",
  },
  running: {
    label: "Running",
    hint: "Lists the dev servers sessions started, with a live preview through the port proxy",
  },
  claudeFullscreen: {
    label: "Claude full screen",
    hint: "Claude's own full-screen view, with its pinned prompt. Off scrolls smoothly on touch. Sessions started or restarted after",
  },
  machines: {
    label: "Linked machines",
    hint: "Run sessions on another computer, such as a Mac, from here. Adds Machines to Settings",
  },
  newLook: {
    label: "New look",
    hint: "Grey surfaces, a compact desktop with a new sidebar, and normal text instead of code text in lists. Turn it off to go back to the old look",
  },
  runs: {
    label: "Runs",
    hint: "One page for the work AgentOS runs for you: jobs sent to machines, project scripts, workflows and background agents",
  },
  pipelines: {
    label: "Pipelines",
    hint: "Named steps saved in a project, run one after another from Runs. Needs Runs",
  },
  simulator: {
    label: "iOS Simulator",
    hint: "Watch and touch the iOS Simulator of a linked Mac from here. Needs Linked machines",
  },
  pullRequests: {
    label: "Pull requests",
    hint: "One page for your projects' open pull requests, with their changes, review threads and checks. Reads GitHub with this server's GitHub sign-in",
  },
  todos: {
    label: "To-dos",
    hint: "A list of things you want done, shown as a list or a board. You start each one as a chat on the machine you pick; chats can add and update them but never start them",
  },
  phoneApprovalLog: {
    label: "Phone approval (preview)",
    hint: "Notes the changes that will ask for your phone once it is set up, and lists them in Settings. Nothing is blocked",
  },
  automations: {
    label: "Automations and goals",
    hint: "Automations start a fresh chat on a schedule you set, on this server or a linked machine, never in Full access. A goal keeps one chat going turn after turn until it is done or hits your limits on turns, time and usage",
  },
  chatBrowser: {
    label: "Browser for chats",
    hint: "A browser on this server a chat can open its own previews in, click through and screenshot, while you watch beside the chat. It asks you before any new site. You turn it on for chats in Settings, Browser",
  },
  coordinator: {
    label: "Coordinator chats",
    hint: "A chat can plan work as a list of tasks and hand each one to a worker chat on this server or a linked machine that allows it, a few at a time. Every worker asks you first: only you answer their permission requests, in Work beside the chat",
  },
  usage: {
    label: "Usage",
    hint: "Settings, Usage shows tokens, estimated cost and chats per project, read from Claude Code's own files on this server. Only hourly totals are kept, never what a chat said",
  },
  phoneApproval: {
    label: "Approve on your iPhone",
    hint: "Lets you add your iPhone in Settings, Phone approval, so owner-only changes can wait for it. Nothing changes until you turn it on there. A lost phone can be reset there: after 24 hours ask-first turns off, and any signed-in device can cancel it",
  },
  limitCard: {
    label: "Usage limit card",
    hint: 'A chat that stops at its Claude usage limit gets a card on Now and Needs you with its reset time, and one notice on your phone. Its switch sends the chat "continue" once, within 2 minutes of the reset, only if the chat is still waiting at the limit. Off by default for every chat',
  },
  ownerDoors: {
    label: "Owner-only terminal and files",
    hint: "Opening a terminal, reading or changing files outside a chat's project, and starting commands from AgentOS need you, not a chat",
  },
  accounts: {
    label: "Several AI accounts",
    hint: "Add more than one Claude sign-in, pick one per chat, and carry a chat on under another when it reaches its usage limit. Chats share their history and memory across accounts",
  },
  pipelineTriggers: {
    label: "Pipeline triggers",
    hint: "A saved pipeline can run by itself on a schedule, when a branch is pushed or when a pull request changes. Only you add and turn on triggers, and only a version you approved runs. Needs Pipelines",
  },
  bringIn: {
    label: "Bring in chats from the terminal",
    hint: "Lists the Claude Code chats you started with claude in a terminal on this server, so you can carry one on in AgentOS. Bringing one in starts a session that resumes it; the chat's file is left as it is",
  },
  research: {
    label: "Research",
    hint: "You type a question and a Claude chat on this server writes a report on it. That chat can search and read the web without asking you, and write only in its own folder. Anything else it asks you first. Needs Runs",
  },
  compare: {
    label: "Compare models",
    hint: "You type one prompt and pick two to four models. Each answers in its own chat on this server, which asks you first before it does anything. You see the answers as A, B, C with the names hidden, and the names show once you pick the best. Needs Runs",
  },
};

/** Known boolean flags from a stored value, the rest from the defaults */
export function parseFlags(value: unknown): Flags {
  const flags = { ...FLAG_DEFAULTS };
  if (!value || typeof value !== "object" || Array.isArray(value)) return flags;
  const stored = value as Record<string, unknown>;
  for (const name of FLAG_NAMES) {
    if (typeof stored[name] === "boolean") flags[name] = stored[name];
  }
  return flags;
}
