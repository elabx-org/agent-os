import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AgentType } from "@/lib/providers";
import { isValidProviderId } from "@/lib/providers/registry";
import type { ProjectWithDevServers } from "@/lib/projects";
import { branchForFeature, branchFromTask } from "@/lib/branch-name";
import { registerNavHandlers } from "@/lib/nav-actions";
import { agentName } from "@/components/a/Avatar";
import { useNewSessionForm } from "@/components/NewSessionDialog/hooks/useNewSessionForm";
import { poll as refreshBackgroundAgents } from "@/components/BackgroundAgents";
import { useEnsureTrusted } from "@/components/Projects/TrustConfigPrompt";
import { useProjectConfig } from "@/hooks/useProjectConfig";
import { useClaudeModels } from "@/data/claude-models";
import type { Mode } from "@/lib/permission-mode";
import {
  clearNewDraft,
  loadNewDraft,
  patchNewDraft,
} from "@/stores/newSurface";
import { fetchAsUser } from "@/lib/client/user-fetch";
import { useAccountChoice } from "@/data/ai-accounts";

export type RunAs = "session" | "background";

const RUN_AS_KEY = "agentOS:newRunAs";

/** The agents New → Permissions offers lib/permission-mode.ts's modes for */
const MODE_AGENTS: AgentType[] = ["claude", "codex", "gemini"];

function savedRunAs(): RunAs {
  try {
    return localStorage.getItem(RUN_AS_KEY) === "background"
      ? "background"
      : "session";
  } catch {
    return "session";
  }
}

export interface UseNewFormOptions {
  /** Whether the surface showing the form is open; defaults to true */
  open?: boolean;
  projects: ProjectWithDevServers[];
  selectedProjectId?: string;
  /** Starts on this instead of the remembered choice */
  runAs?: RunAs;
  onCreated: (sessionId: string) => void;
  /** After a background agent starts; onClose when left out */
  onStarted?: () => void;
  onClose: () => void;
  onCreateProject?: (
    name: string,
    workingDirectory: string,
    agentType: AgentType
  ) => Promise<string | null>;
}

/**
 * The New form's state, whatever shows it (page, dialog or sheet): a session
 * or a background agent, with submit, canSubmit and busy for its Start button
 */
export function useNewForm({
  open = true,
  projects,
  selectedProjectId,
  runAs: initialRunAs,
  onCreated,
  onStarted,
  onClose,
  onCreateProject,
}: UseNewFormOptions) {
  const session = useNewSessionForm({
    open,
    projects,
    selectedProjectId,
    // Started: the draft is done with
    onCreated: (sessionId) => {
      clearNewDraft();
      onCreated(sessionId);
    },
    onClose,
    onCreateProject,
    // The worktree toggle starts off: the session works on the current branch
    gitBranchMode: "none",
  });

  const [runAs, setRunAsState] = useState<RunAs>(initialRunAs ?? "session");
  useEffect(() => {
    if (open) setRunAsState(initialRunAs ?? savedRunAs());
  }, [open, initialRunAs]);
  const setRunAs = useCallback((value: RunAs) => {
    setRunAsState(value);
    try {
      localStorage.setItem(RUN_AS_KEY, value);
    } catch {
      // Not remembered
    }
  }, []);

  // Settings → Claude Code: what "Default" starts a Claude session on
  const { models: claudeDefaults } = useClaudeModels();

  // Labs' AI accounts: the account picked here; null, the default for new
  // chats (the server's own choice, so nothing is sent)
  const accounts = useAccountChoice();
  const [aiAccount, setAiAccount] = useState<string | null>(null);
  useEffect(() => {
    if (open) setAiAccount(null);
  }, [open]);

  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const background = runAs === "background";
  const task = session.initialPrompt;
  const worktree = session.branchMode === "worktree";
  const isGit = !!session.gitInfo?.isGitRepo;
  const busy = session.isLoading || starting;

  // Own worktree's branch: what was typed, else the task's, else the
  // folder's generated feature name
  const [branchEdit, setBranchEdit] = useState<string | null>(null);
  useEffect(() => {
    if (open) setBranchEdit(null);
  }, [open]);
  const featureName =
    branchEdit?.trim() || branchFromTask(task) || session.featureName.trim();
  const branch = featureName ? branchForFeature(featureName) : "";

  const canSubmit =
    !busy &&
    !!session.workingDirectory.trim() &&
    (background ? !!task.trim() : !worktree || (isGit && !!featureName));

  const setWorktree = (on: boolean) =>
    session.setBranchMode(on && isGit ? "worktree" : "none");

  const startBackground = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const res = await fetchAsUser("/api/background-agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: session.workingDirectory,
          prompt: task,
          model: session.model || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("Started in the background");
      session.setInitialPrompt("");
      clearNewDraft();
      // So it shows under its project now rather than at the next poll
      refreshBackgroundAgents();
      (onStarted ?? onClose)();
    } catch (error) {
      setStartError(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't start it"
      );
    } finally {
      setStarting(false);
    }
  };

  // A new worktree runs the project's setup steps: an unapproved
  // .agent-os.json asks first (M3)
  const trust = useEnsureTrusted(session.projectId);
  // Held across the trust check's fetch, so a second ✓ or Enter waits
  const submitting = useRef(false);
  const submit = async () => {
    if (!canSubmit || submitting.current) return;
    if (background) return startBackground();
    submitting.current = true;
    try {
      if (worktree && !(await trust.ensure())) return;
      await session.handleSubmit({
        featureName,
        aiAccount: showAccount ? (aiAccount ?? undefined) : undefined,
      });
    } finally {
      submitting.current = false;
    }
  };

  // The column's ✓ (E-New) starts what the form holds while it shows
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    if (!open) return;
    return registerNavHandlers({ startNew: () => void submitRef.current() });
  }, [open]);

  // Background agents are Claude Code, so the model applies to them always;
  // other agents name their models differently
  const showModel = background || session.agentType === "claude";
  useEffect(() => {
    if (!showModel) session.setModel("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModel]);

  // Which AI account: a Claude chat, with two accounts or more
  const showAccount =
    !background && session.agentType === "claude" && !!accounts;

  // Modes only for agents that take them; the rest keep auto-approve
  const showPermissions =
    !background && MODE_AGENTS.includes(session.agentType);
  useEffect(() => {
    if (!showPermissions) session.setPermissionMode(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPermissions]);

  // The project's .agent-os.json defaults (approved ones only, as the
  // server resolves them) preset the form once per project; what the user
  // then picks is sent as usual
  const { data: projectConfig } = useProjectConfig(session.projectId);
  const presetFor = useRef<string | null>(null);
  useEffect(() => {
    const id = session.projectId;
    if (!id || !projectConfig || presetFor.current === id) return;
    presetFor.current = id;
    const d = projectConfig.defaults;
    // Never over what the draft says you picked
    const picked = loadNewDraft() ?? {};
    if (d.agent && isValidProviderId(d.agent) && !picked.agentType)
      session.setAgentType(d.agent);
    if (d.permissionMode && picked.permissionMode === undefined)
      session.setPermissionMode(d.permissionMode);
    // Other agents' models come from the file on the server (showModel)
    if (d.model && d.agent === "claude" && picked.model === undefined)
      session.setModel(d.model);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.projectId, projectConfig]);

  // The draft (stores/newSurface) over the defaults: after a fold, a turn
  // or a reload New shows what you had typed and picked. Again whenever
  // the defaults are set again (the projects arriving)
  useEffect(() => {
    if (!open) return;
    const draft = loadNewDraft();
    if (!draft) return;
    if (draft.projectId && projects.some((p) => p.id === draft.projectId))
      session.handleProjectChange(draft.projectId);
    if (draft.workingDirectory !== undefined)
      session.setWorkingDirectory(draft.workingDirectory);
    if (draft.agentType) session.setAgentType(draft.agentType);
    if (draft.model !== undefined) session.setModel(draft.model);
    if (draft.subagentModel !== undefined)
      session.setSubagentModel(draft.subagentModel);
    if (draft.permissionMode !== undefined)
      session.setPermissionMode(draft.permissionMode);
    if (draft.task !== undefined) session.setInitialPrompt(draft.task);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedProjectId, projects]);

  const project = projects.find((p) => p.id === session.projectId);
  // Labs' AI accounts: the project's account, New's choice until you pick
  const projectAccount =
    accounts && project?.ai_account
      ? (accounts.find((a) => a.id === project.ai_account)?.id ?? null)
      : null;
  const projectName =
    project && !project.is_uncategorized
      ? project.name
      : session.workingDirectory.replace(/\/+$/, "").split("/").pop() ||
        session.workingDirectory;

  return {
    ...session,
    // What you change goes in the draft too
    handleProjectChange: (projectId: string | null) => {
      session.handleProjectChange(projectId);
      const project = projects.find((p) => p.id === projectId);
      patchNewDraft({
        projectId,
        // The project's folder and agent come with it
        workingDirectory: undefined,
        agentType: project?.agent_type,
      });
    },
    setWorkingDirectory: (workingDirectory: string) => {
      session.setWorkingDirectory(workingDirectory);
      patchNewDraft({ workingDirectory });
    },
    handleAgentTypeChange: (agentType: AgentType) => {
      session.handleAgentTypeChange(agentType);
      patchNewDraft({ agentType });
    },
    setModel: (model: string) => {
      session.setModel(model);
      patchNewDraft({ model });
    },
    setSubagentModel: (subagentModel: string) => {
      session.setSubagentModel(subagentModel);
      patchNewDraft({ subagentModel });
    },
    setPermissionMode: (permissionMode: Mode | null) => {
      session.setPermissionMode(permissionMode);
      patchNewDraft({ permissionMode });
    },
    runAs,
    setRunAs,
    task,
    setTask: (value: string) => {
      session.setInitialPrompt(value);
      patchNewDraft({ task: value });
    },
    worktree,
    setWorktree,
    isGit,
    showModel,
    claudeDefaults,
    /** A Claude session's sub-agents (background agents run as they are) */
    showSubagents: !background && session.agentType === "claude",
    showPermissions,
    /** Labs' AI accounts: the accounts to pick from, when shown */
    accounts: showAccount ? accounts : null,
    /** The picked account's id; null: the project's, else the default */
    aiAccount,
    /** The project's account (its id), when it names one that exists */
    projectAccount,
    setAiAccount,
    /** The branch Own worktree makes, as the server will name it */
    branch,
    /** The branch field: what was typed, else the suggestion */
    branchInput: branchEdit ?? branch,
    branchEdited: branchEdit !== null,
    setBranch: setBranchEdit,
    /** Claude, Codex…: the agent as Start names it */
    agentLabel: agentName(session.agentType),
    projectName,
    submit,
    canSubmit,
    trustPrompt: trust.prompt,
    busy,
    error: background ? startError : session.error,
    handleClose: () => {
      setStartError(null);
      clearNewDraft();
      session.handleClose();
    },
  };
}

export type NewFormState = ReturnType<typeof useNewForm>;
