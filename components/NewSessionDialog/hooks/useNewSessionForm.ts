import { useState, useEffect, useCallback } from "react";
import type { AgentType } from "@/lib/providers";
import type { ProjectWithDevServers } from "@/lib/projects";
import type { Mode } from "@/lib/permission-mode";
import { setPendingPrompt } from "@/stores/initialPrompt";
import { useCreateSession } from "@/data/sessions";
import {
  type GitInfo,
  SKIP_PERMISSIONS_KEY,
  AGENT_TYPE_KEY,
  RECENT_DIRS_KEY,
  USE_TMUX_KEY,
  CONTINUE_SESSION_KEY,
  MAX_RECENT_DIRS,
  AGENT_OPTIONS,
  generateFeatureName,
} from "../NewSessionDialog.types";
import type { BranchMode } from "../WorktreeSection";
import { fetchAsUser } from "@/lib/client/user-fetch";

interface UseNewSessionFormOptions {
  open: boolean;
  projects: ProjectWithDevServers[];
  selectedProjectId?: string;
  onCreated: (sessionId: string) => void;
  onClose: () => void;
  onCreateProject?: (
    name: string,
    workingDirectory: string,
    agentType: AgentType
  ) => Promise<string | null>;
  /** What a git folder starts with; the New form starts on its branch */
  gitBranchMode?: BranchMode;
}

export function useNewSessionForm({
  open,
  projects,
  selectedProjectId,
  onCreated,
  onClose,
  onCreateProject,
  gitBranchMode = "branch",
}: UseNewSessionFormOptions) {
  // React Query mutation
  const createSession = useCreateSession();

  // Form state
  const [name, setName] = useState("");
  const [workingDirectory, setWorkingDirectory] = useState("~");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [agentType, setAgentType] = useState<AgentType>("claude");
  const [skipPermissions, setSkipPermissions] = useState(false);
  const [continueSession, setContinueSession] = useState(false);
  const [useTmux, setUseTmux] = useState(true);
  const [initialPrompt, setInitialPrompt] = useState("");
  // "" keeps the server's default
  const [model, setModel] = useState("");
  // "": Settings → Claude Code's default; "same" or a Claude alias
  const [subagentModel, setSubagentModel] = useState("");
  // New → Permissions; null keeps the agent's (or project's) default
  const [permissionMode, setPermissionMode] = useState<Mode | null>(null);

  // Branch/worktree state
  const [branchMode, setBranchMode] = useState<BranchMode>("none");
  const [featureName, setFeatureName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [gitInfo, setGitInfo] = useState<GitInfo | null>(null);
  const [checkingGit, setCheckingGit] = useState(false);

  // UI state
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showDirectoryPicker, setShowDirectoryPicker] = useState(false);

  // Creation step for loading overlay
  const [creationStep, setCreationStep] = useState<
    "creating" | "worktree" | "setup" | "done"
  >("creating");

  // Recent directories
  const [recentDirs, setRecentDirs] = useState<string[]>([]);

  // Check if working directory is a git repo
  const checkGitRepo = useCallback(
    async (path: string) => {
      if (!path || path === "~") {
        setGitInfo(null);
        setBranchMode("none");
        setFeatureName("");
        return;
      }

      setCheckingGit(true);
      try {
        const res = await fetchAsUser("/api/git/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        });
        const data = await res.json();
        setGitInfo(data);
        if (data.defaultBranch) {
          setBaseBranch(data.defaultBranch);
        }
        if (data.isGitRepo) {
          setBranchMode(gitBranchMode);
          setFeatureName(generateFeatureName());
        } else {
          setBranchMode("none");
          setFeatureName("");
        }
      } catch {
        setGitInfo(null);
        setBranchMode("none");
        setFeatureName("");
      } finally {
        setCheckingGit(false);
      }
    },
    [gitBranchMode]
  );

  // Debounce git check
  useEffect(() => {
    const timer = setTimeout(() => {
      checkGitRepo(workingDirectory);
    }, 500);
    return () => clearTimeout(timer);
  }, [workingDirectory, checkGitRepo]);

  // Load preferences from localStorage
  useEffect(() => {
    const savedSkipPerms = localStorage.getItem(SKIP_PERMISSIONS_KEY);
    if (savedSkipPerms !== null) {
      setSkipPermissions(savedSkipPerms === "true");
    }
    const savedAgentType = localStorage.getItem(AGENT_TYPE_KEY);
    if (
      savedAgentType &&
      AGENT_OPTIONS.some((opt) => opt.value === savedAgentType)
    ) {
      setAgentType(savedAgentType as AgentType);
    }
    const savedUseTmux = localStorage.getItem(USE_TMUX_KEY);
    if (savedUseTmux !== null) {
      setUseTmux(savedUseTmux === "true");
    }
    const savedContinueSession = localStorage.getItem(CONTINUE_SESSION_KEY);
    if (savedContinueSession !== null) {
      setContinueSession(savedContinueSession === "true");
    }
    try {
      const saved = localStorage.getItem(RECENT_DIRS_KEY);
      if (saved) {
        setRecentDirs(JSON.parse(saved));
      }
    } catch {
      // Ignore parse errors
    }
  }, []);

  // Initialize from selectedProjectId or first available project when dialog opens
  useEffect(() => {
    if (open) {
      // Use selectedProjectId if provided
      if (selectedProjectId) {
        setProjectId(selectedProjectId);
        const project = projects.find((p) => p.id === selectedProjectId);
        if (project && !project.is_uncategorized) {
          setWorkingDirectory(project.working_directory);
          setAgentType(project.agent_type);
        }
      } else {
        // Otherwise, select first non-uncategorized project
        const firstProject = projects.find((p) => !p.is_uncategorized);
        if (firstProject) {
          setProjectId(firstProject.id);
          setWorkingDirectory(firstProject.working_directory);
          setAgentType(firstProject.agent_type);
        }
      }
    }
  }, [open, selectedProjectId, projects]);

  // Save directory to recent list
  const addRecentDirectory = useCallback((dir: string) => {
    if (!dir || dir === "~") return;
    setRecentDirs((prev) => {
      const filtered = prev.filter((d) => d !== dir);
      const updated = [dir, ...filtered].slice(0, MAX_RECENT_DIRS);
      localStorage.setItem(RECENT_DIRS_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  // Handlers
  const handleProjectChange = useCallback(
    (newProjectId: string | null) => {
      setProjectId(newProjectId);
      if (newProjectId) {
        const project = projects.find((p) => p.id === newProjectId);
        if (project && !project.is_uncategorized) {
          setWorkingDirectory(project.working_directory);
          setAgentType(project.agent_type);
        }
      }
    },
    [projects]
  );

  const handleSkipPermissionsChange = (checked: boolean) => {
    setSkipPermissions(checked);
    localStorage.setItem(SKIP_PERMISSIONS_KEY, String(checked));
  };

  const handleAgentTypeChange = (value: AgentType) => {
    setAgentType(value);
    localStorage.setItem(AGENT_TYPE_KEY, value);
  };

  const handleUseTmuxChange = (checked: boolean) => {
    setUseTmux(checked);
    localStorage.setItem(USE_TMUX_KEY, String(checked));
  };

  const handleContinueSessionChange = (checked: boolean) => {
    setContinueSession(checked);
    localStorage.setItem(CONTINUE_SESSION_KEY, String(checked));
  };

  /**
   * featureName: the branch New shows (from the task), over the stored one;
   * aiAccount: the AI account New picked (Labs' accounts)
   */
  const handleSubmit = async (
    overrides: { featureName?: string; aiAccount?: string } = {}
  ) => {
    createSession.reset(); // Clear any previous errors
    const feature = (overrides.featureName ?? featureName).trim();

    if (branchMode !== "none") {
      if (!feature) {
        return; // Validation handled by button disabled state
      }
      if (!gitInfo?.isGitRepo) {
        return;
      }
    }

    setCreationStep("creating");

    // For worktree sessions, show step progression
    let stepTimer: NodeJS.Timeout | undefined;
    if (branchMode === "worktree") {
      setCreationStep("worktree");
      // Progress to "setup" step after 2s (worktree creation is usually fast)
      stepTimer = setTimeout(() => {
        setCreationStep("setup");
      }, 2000);
    }

    createSession.mutate(
      {
        name: name.trim() || undefined,
        workingDirectory,
        projectId,
        agentType,
        useWorktree: branchMode === "worktree",
        createBranch: branchMode === "branch",
        featureName: branchMode !== "none" ? feature : null,
        baseBranch: branchMode !== "none" ? baseBranch : null,
        // A chosen mode says it all (full access is bypassPermissions)
        autoApprove: permissionMode ? false : skipPermissions,
        permissionMode,
        continueSession,
        useTmux,
        initialPrompt: initialPrompt.trim() || null,
        model: model || undefined,
        subagentModel:
          agentType === "claude" ? subagentModel || undefined : undefined,
        ...(agentType === "claude" && overrides.aiAccount
          ? { aiAccount: overrides.aiAccount }
          : {}),
      },
      {
        onSuccess: (data) => {
          if (stepTimer) clearTimeout(stepTimer);
          setCreationStep("done");
          if (data.initialPrompt) {
            setPendingPrompt(data.session.id, data.initialPrompt);
          }
          addRecentDirectory(workingDirectory);
          // Small delay to show "done" state before closing
          setTimeout(() => {
            resetForm();
            onCreated(data.session.id);
          }, 300);
        },
        onError: () => {
          if (stepTimer) clearTimeout(stepTimer);
          setCreationStep("creating");
        },
      }
    );
  };

  const handleCreateProject = async () => {
    if (
      !newProjectName.trim() ||
      !onCreateProject ||
      !workingDirectory ||
      workingDirectory === "~"
    )
      return;
    setCreatingProject(true);
    try {
      const newId = await onCreateProject(
        newProjectName.trim(),
        workingDirectory,
        agentType
      );
      if (newId) {
        setProjectId(newId);
        setShowNewProject(false);
        setNewProjectName("");
      }
    } finally {
      setCreatingProject(false);
    }
  };

  const resetForm = () => {
    setName("");
    setWorkingDirectory("~");
    setProjectId(null);
    setBranchMode("none");
    setFeatureName("");
    setInitialPrompt("");
    setModel("");
    setSubagentModel("");
    setPermissionMode(null);
    setShowNewProject(false);
    setNewProjectName("");
    setCreationStep("creating");
    createSession.reset();
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  return {
    // Form values
    name,
    setName,
    workingDirectory,
    setWorkingDirectory,
    projectId,
    agentType,
    // Not remembered as the last agent (a project's .agent-os.json default)
    setAgentType,
    skipPermissions,
    continueSession,
    useTmux,
    initialPrompt,
    setInitialPrompt,
    model,
    setModel,
    subagentModel,
    setSubagentModel,
    permissionMode,
    setPermissionMode,
    // Branch/Worktree
    branchMode,
    setBranchMode,
    featureName,
    setFeatureName,
    baseBranch,
    setBaseBranch,
    gitInfo,
    checkingGit,
    // UI
    showNewProject,
    setShowNewProject,
    newProjectName,
    setNewProjectName,
    creatingProject,
    advancedOpen,
    setAdvancedOpen,
    showDirectoryPicker,
    setShowDirectoryPicker,
    // Submission
    isLoading: createSession.isPending,
    creationStep,
    error: createSession.error?.message ?? null,
    // Recent
    recentDirs,
    // Handlers
    handleProjectChange,
    handleSkipPermissionsChange,
    handleContinueSessionChange,
    handleAgentTypeChange,
    handleUseTmuxChange,
    handleSubmit,
    handleCreateProject,
    handleClose,
  };
}
