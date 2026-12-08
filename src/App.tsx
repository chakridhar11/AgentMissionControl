import { openUrl } from '@tauri-apps/plugin-opener';
import { checkLatestRelease, openUpdateDownload } from './engine/updater';
import { Command } from '@tauri-apps/plugin-shell';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { readTextFile } from '@tauri-apps/plugin-fs';
import {
  Play,
  Square,
  Plus,
  FolderOpen,
  TerminalSquare,
  FileText,
  Clock,
  GitBranch,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Circle,
  RefreshCw,
  Settings,
  X,
  LogOut,
  Download,
  Trash2,
  Sun,
  Moon,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import './App.css';
import { createInitialPhases, runAutonomousPipeline } from './engine/orchestrator';
import type { AppSettings, PhaseId, PhaseState, ProjectConfig } from './types';
import { runPreflightChecks, INSTALL_COMMANDS, type PreflightCheck } from './engine/preflight';

const STORAGE_KEY = 'amc.projects.v1';
const SETTINGS_STORAGE_KEY = 'amc.settings.v1';
const ARTIFACT_FILES = [
  'docs/01-research.md',
  'docs/02-plan.md',
  'docs/03-design.md',
  'docs/04-quality.md',
  'docs/05-risk.md',
];
const normalizeVersion = (v: string | null | undefined) =>
  v ? v.replace(/^v+/i, '').trim() : '';

const CURRENT_VERSION = '0.1.13';

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function defaultProject(): ProjectConfig {
  return {
    id: uid(),
    name: 'New Project',
    workspacePath: 'C:\\Projects\\NewApp',
    requirements: '',
    stack: 'web',
    githubRepo: '',
    model: 'opencode/deepseek-v4.1-flash-free',
    maxRetries: 3,
  };
}

function loadProjects(): ProjectConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [defaultProject()];
    const parsed = JSON.parse(raw) as ProjectConfig[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [defaultProject()];
  } catch {
    return [defaultProject()];
  }
}

function saveProjects(projects: ProjectConfig[]) {
  const sanitized = projects.map((p) => {
    const { apiKey, ...rest } = p;
    return rest;
  });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
}



function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { deployEnabled: true, theme: 'dark' };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      deployEnabled: typeof parsed.deployEnabled === 'boolean' ? parsed.deployEnabled : true,
      theme: parsed.theme === 'light' ? 'light' : 'dark',
    };
  } catch {
    return { deployEnabled: true, theme: 'dark' };
  }
}

function saveSettings(settings: AppSettings) {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

const PHASES_STORAGE_KEY = 'amc.phases.v1';

function loadPhaseStore(): Record<string, PhaseState[]> {
  try {
    const raw = localStorage.getItem(PHASES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, PhaseState[]>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePhaseStore(store: Record<string, PhaseState[]>) {
  try {
    localStorage.setItem(PHASES_STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* storage full - keep running */
  }
}

function normalizePhases(stored: PhaseState[] | undefined): PhaseState[] {
  const base = createInitialPhases();
  if (!stored || !Array.isArray(stored)) return base;
  return base.map((phase) => {
    const saved = stored.find((p) => p.id === phase.id);
    if (!saved) return phase;
    return {
      ...phase,
      ...saved,
      attempt: Number(saved.attempt) || 0,
      durationMs: Number(saved.durationMs) || 0,
      logs: Array.isArray(saved.logs) ? saved.logs : [],
    };
  });
}

function flattenPhaseLogs(phases: PhaseState[]): string[] {
  return phases.flatMap((p) => p.logs).slice(-4000);
}

function fmtDuration(ms: number) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}:${String(rs).padStart(2, '0')}`;
}

function requiresApiKey(model: string): boolean {
  if (model.endsWith('-free')) return false;
  if (model === 'opencode/big-pickle') return false;
  return /^google\//.test(model) || /^groq\//.test(model) || /^openai\//.test(model) || /^anthropic\//.test(model);
}

function phaseDuration(phase: PhaseState, startedAt?: number) {
  if ((phase.status === 'running' || phase.status === 'fixing') && startedAt) {
    return Math.max(phase.durationMs, Date.now() - startedAt);
  }
  return phase.durationMs;
}

function phaseError(phase: PhaseState): string {
  if (phase.status !== 'failed' && phase.status !== 'fixing') return '';
  const errorLine = [...phase.logs]
    .reverse()
    .find((line) => /(error|failed|timed out|exception|denied|not found)/i.test(line));
  const cleaned = errorLine?.replace(/^\[[^\]]+\]\s*/, '') ?? '';
  if (phase.status === 'failed') {
    return cleaned || `Phase failed after ${phase.attempt || 0} attempt(s).`;
  }
  return cleaned ? `Auto-fixing: ${cleaned}` : 'Auto-fixing detected issues...';
}

const STATUS_ICON: Record<PhaseState['status'], JSX.Element> = {
  pending: <Circle size={14} />,
  running: <Loader2 size={14} className="spin" />,
  fixing: <AlertTriangle size={14} />,
  completed: <CheckCircle2 size={14} />,
  failed: <XCircle size={14} />,
};

export default function App() {
  const [projects, setProjects] = useState<ProjectConfig[]>(loadProjects);
  const [selectedId, setSelectedId] = useState<string>(() => projects[0]?.id ?? '');
  const [draft, setDraft] = useState<ProjectConfig>(() => projects[0] ?? defaultProject());
  const [phaseStore] = useState<Record<string, PhaseState[]>>(loadPhaseStore);
  const [phases, setPhases] = useState<PhaseState[]>(() =>
    normalizePhases(phaseStore[projects[0]?.id ?? '']),
  );
  const [activeTab, setActiveTab] = useState<'terminal' | 'artifacts'>('terminal');
  const [activePhaseTab, setActivePhaseTab] = useState<'all' | PhaseId>('all');
  const [terminalLines, setTerminalLines] = useState<string[]>(() =>
    flattenPhaseLogs(normalizePhases(phaseStore[projects[0]?.id ?? ''])),
  );
  const [updateRequest, setUpdateRequest] = useState('');
  const [running, setRunning] = useState(false);
  const [latestVersion, setLatestVersion] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatus, setUpdateStatus] = useState('');
  const [releaseInfo, setReleaseInfo] = useState<{ tag: string; exeUrl: string | null; htmlUrl: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [artifacts, setArtifacts] = useState<Record<string, string>>({});
  const [artifactLoading, setArtifactLoading] = useState(false);
  const [preflight, setPreflight] = useState<PreflightCheck | null>(null);
  const [isModelsLoading, setIsModelsLoading] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [ghDeviceCode, setGhDeviceCode] = useState<string | null>(null);
  const [modelOptions, setModelOptions] = useState<{value: string; label: string}[]>([]);
  const [apiKey, setApiKey] = useState<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const phaseStartRef = useRef<Partial<Record<PhaseId, number>>>({});
  const phasesProjectRef = useRef<string>(selectedId);
  const saveTimerRef = useRef<number | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? projects[0],
    [projects, selectedId],
  );

  const livePhaseId = phases.find((p) => p.status === 'running' || p.status === 'fixing')?.id;
  const activePhase =
    activePhaseTab === 'all' ? null : phases.find((p) => p.id === activePhaseTab) ?? null;
  const activeLogs = activePhase ? activePhase.logs : terminalLines;
  const activeError = activePhase ? phaseError(activePhase) : '';

  useEffect(() => {
    if (selectedProject) setDraft(selectedProject);
  }, [selectedProject?.id]);

  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    const projectId = phasesProjectRef.current;
    if (!projectId) return;
    phaseStore[projectId] = phases;
    if (saveTimerRef.current !== null) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      savePhaseStore(phaseStore);
    }, 500);
  }, [phases, phaseStore]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        savePhaseStore(phaseStore);
      }
    };
  }, [phaseStore]);

  useEffect(() => {
    if (!running || !startedAt) return;
    const t = setInterval(() => setElapsed(Date.now() - startedAt), 500);
    return () => clearInterval(t);
  }, [running, startedAt]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (livePhaseId) setActivePhaseTab(livePhaseId);
  }, [livePhaseId]);

  useEffect(() => {
    void runPreflightChecks().then((result) => setPreflight(result));
  }, []);

  useEffect(() => {
    void fetchModelOptions();
  }, []);

  useEffect(() => {
    setCheckingUpdate(true);
    checkLatestRelease()
      .then((info) => {
        if (info) {
          setLatestVersion(info.tag);
          setReleaseInfo(info);
        }
      })
      .catch(() => {})
      .finally(() => setCheckingUpdate(false));
  }, []);

  useEffect(() => {
    if (preflight?.ghLogin) {
      updateDraft('githubRepo', preflight.ghLogin);
    }
  }, [preflight?.ghLogin]);

  useEffect(() => {
    terminalRef.current?.scrollTo({ top: terminalRef.current.scrollHeight });
  }, [activePhaseTab, activeLogs.length]);

  const updateDraft = <K extends keyof ProjectConfig>(key: K, value: ProjectConfig[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  async function install(tool: 'opencode' | 'git' | 'gh') {
    const commands: Record<'opencode' | 'git' | 'gh', string> = {
      gh: 'winget install --id GitHub.cli -e --silent --accept-package-agreements --accept-source-agreements',
      git: 'winget install --id Git.Git -e --silent --accept-package-agreements --accept-source-agreements',
      opencode: 'npm install -g opencode-ai',
    };
    setIsInstalling(true);
    try {
      const res = await Command.create('run-cmd', ['/C', commands[tool]]).execute();
      if (res.code !== 0) {
        onLog(`Install failed: ${res.stderr || res.stdout || 'Exit code ' + res.code}`);
      } else {
        onLog(`Installed ${tool} successfully`);
      }
    } catch (err) {
      onLog(`Install failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsInstalling(false);
      const result = await runPreflightChecks();
      setPreflight(result);
    }
  }

  async function loginGh() {
    onLog('Requesting GitHub login code...');
    setGhDeviceCode(null);
    try {
      const cmd = Command.create('run-cmd', [
        '/C',
        'set "PATH=%PATH%;C:\\Program Files\\GitHub CLI" && echo. | gh auth login --web -p https -h github.com --skip-ssh-key'
      ]);
      let opened = false;
      const handleChunk = async (chunk: string) => {
        const match = chunk.match(/([A-Z0-9]{4}-[A-Z0-9]{4})/);
        if (match && !opened) {
          opened = true;
          const deviceCode = match[1];
          setGhDeviceCode(deviceCode);
          try { await navigator.clipboard.writeText(deviceCode); } catch {}
          onLog(`GitHub one-time code: ${deviceCode} (copied to clipboard)`);
          await openUrl('https://github.com' + '/login/device');
        }
      };
      cmd.stdout.on('data', (line) => { void handleChunk(line); });
      cmd.stderr.on('data', (line) => { void handleChunk(line); });
      cmd.on('close', async () => {
        setGhDeviceCode(null);
        onLog('GitHub login finished');
        setPreflight(await runPreflightChecks());
      });
      await cmd.spawn();
    } catch (err) {
      setGhDeviceCode(null);
      onLog(`Login error: ${String(err)}`);
    }
  }

  async function logoutGh() {
    try {
      await Command.create('run-cmd', ['/C', 'gh auth logout --hostname github.com || "C:\\Program Files\\GitHub CLI\\gh.exe" auth logout --hostname github.com']).execute();
      onLog('Logged out of GitHub');
    } catch (err) {
      onLog(`GitHub logout failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      const result = await runPreflightChecks();
      setPreflight(result);
    }
  }

  async function openFolder() {
    try {
      const result = await open({ directory: true });
      if (result) {
        const path = result;
        const stack = draft.stack;
        let workspacePath = path;
        if (stack === 'android') {
          workspacePath = `${path}\\android-app`;
        } else if (stack === 'python') {
          workspacePath = `${path}\\python-app`;
        }
        updateDraft('workspacePath', workspacePath);
        updateDraft('name', workspacePath.split('\\').pop() || 'Project');
        onLog(`Project folder opened: ${workspacePath}`);
      }
    } catch (err) {
      onLog(`Failed to open folder: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function cloneRepo() {
    const repo = prompt('Enter Git repo (owner/repo or full URL):', 'owner/repo');
    if (!repo) return;
    const cleanRepo = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').trim();
    const githubUser = preflight?.ghLogin || '';
    const fullRepo = cleanRepo.includes('/') ? cleanRepo : (githubUser ? `${githubUser}/${cleanRepo}` : cleanRepo);
    const folderName = fullRepo.split('/').pop() || 'Project';
    const targetPath = `C:\\Projects\\${folderName}`;
    try {
      const res = await Command.create('run-cmd', ['/C', `if not exist "C:\\Projects" mkdir "C:\\Projects" && git clone https://github.com/${fullRepo}.git "${targetPath}"`]).execute();
      if (res.code !== 0) {
        onLog(`Clone failed: ${res.stderr || res.stdout}`);
      } else {
        onLog(`Cloned ${fullRepo} to ${targetPath}`);
        updateDraft('workspacePath', targetPath);
        updateDraft('name', folderName);
      }
    } catch (err) {
      onLog(`Clone failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function fetchModelOptions() {
    setIsModelsLoading(true);
    const commonModels = [
      { value: 'opencode/deepseek-v4.1-flash-free', label: 'opencode/deepseek-v4.1-flash-free' },
      { value: 'opencode/big-pickle', label: 'opencode/big-pickle' },
      { value: 'opencode/nemotron-3.5-lightning-free', label: 'opencode/nemotron-3.5-lightning-free' },
      { value: 'opencode/nemotron-3.5-super-vl-free', label: 'opencode/nemotron-3.5-super-vl-free' },
      { value: 'opencode/mimo-v2.6-flash-free', label: 'opencode/mimo-v2.6-flash-free' },
      { value: 'opencode/flint-40b-free', label: 'opencode/flint-40b-free' },
      { value: 'opencode/hy4-flash-free', label: 'opencode/hy4-flash-free' },
      { value: 'opencode/iceman-free', label: 'opencode/iceman-free' },
      { value: 'opencode/seaglass-alpha-free', label: 'opencode/seaglass-alpha-free' },
      { value: 'opencode/tidepool-alpha-free', label: 'opencode/tidepool-alpha-free' },
      { value: 'google/gemini-2.5-flash', label: 'google/gemini-2.5-flash' },
      { value: 'groq/llama-3.3-70b-versatile', label: 'groq/llama-3.3-70b-versatile' },
      { value: 'openai/gpt-4o', label: 'openai/gpt-4o' },
      { value: 'anthropic/claude-3-7-sonnet', label: 'anthropic/claude-3-7-sonnet' },
    ];
    try {
      const res = await Command.create('run-cmd', ['/C', 'opencode models']).execute();
      if (res.code === 0 && res.stdout.trim()) {
        const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l.includes('/'));
        if (lines.length > 0) {
          setModelOptions(lines.map((m) => ({ value: m, label: m })));
          setIsModelsLoading(false);
          return;
        }
      }
      setModelOptions(commonModels);
      setIsModelsLoading(false);
    } catch {
      setModelOptions(commonModels);
      setIsModelsLoading(false);
    }
  }

  useEffect(() => {
    setProjects((prev) => prev.map((p) => (p.id === draft.id ? draft : p)));
  }, [draft]);

  const selectProject = (projectId: string) => {
    if (projectId === selectedId) return;
    if (phasesProjectRef.current) {
      phaseStore[phasesProjectRef.current] = phases;
    }
    savePhaseStore(phaseStore);
    phasesProjectRef.current = projectId;
    const project = projects.find((p) => p.id === projectId);
    const nextPhases = normalizePhases(phaseStore[projectId]);
    setSelectedId(projectId);
    if (project) setDraft(project);
    setPhases(nextPhases);
    setTerminalLines(flattenPhaseLogs(nextPhases));
    setActivePhaseTab('all');
    phaseStartRef.current = {};
  };

  const addProject = () => {
    if (phasesProjectRef.current) {
      phaseStore[phasesProjectRef.current] = phases;
    }
    savePhaseStore(phaseStore);
    const p = defaultProject();
    const nextPhases = createInitialPhases();
    phaseStore[p.id] = nextPhases;
    phasesProjectRef.current = p.id;
    setProjects((prev) => [...prev, p]);
    setSelectedId(p.id);
    setDraft(p);
    setPhases(nextPhases);
    setTerminalLines([]);
    setActivePhaseTab('all');
    phaseStartRef.current = {};
  };

  const loadArtifacts = async (workspacePath: string, silent = false) => {
    if (!silent) setArtifactLoading(true);
    const next: Record<string, string> = {};
    for (const f of ARTIFACT_FILES) {
      const full = `${workspacePath.replace(/[\\/]+$/, '')}\\${f.replace(/\//g, '\\')}`;
      try {
        next[f] = await readTextFile(full);
      } catch {
        next[f] = '';
      }
    }
    setArtifacts(next);
    if (!silent) setArtifactLoading(false);
  };

  useEffect(() => {
    if (activeTab !== 'artifacts' || !draft.workspacePath) return;
    void loadArtifacts(draft.workspacePath);
    if (!running) return;
    const timer = setInterval(() => void loadArtifacts(draft.workspacePath, true), 2500);
    return () => clearInterval(timer);
  }, [activeTab, draft.workspacePath, running]);

  const onPhaseUpdate = (phaseId: PhaseId, patch: Partial<PhaseState>) => {
    if ((patch.status === 'running' || patch.status === 'fixing') && !phaseStartRef.current[phaseId]) {
      phaseStartRef.current[phaseId] = Date.now();
    }
    setPhases((prev) =>
      prev.map((p) => (p.id === phaseId ? { ...p, ...patch } : p)),
    );
    if (patch.status === 'completed' || patch.status === 'failed') {
      if (draft.workspacePath) void loadArtifacts(draft.workspacePath);
    }
  };

  const onLog = (line: string, phaseId?: PhaseId) => {
    const stamped = `[${new Date().toLocaleTimeString()}] ${line}`;
    setTerminalLines((prev) => [...prev.slice(-4000), stamped]);
    if (phaseId) {
      setPhases((prev) =>
        prev.map((p) =>
          p.id === phaseId ? { ...p, logs: [...p.logs.slice(-2000), stamped] } : p,
        ),
      );
    }
  };

  const startPipeline = async (fresh = false, updateRequestText = '') => {
    if (running) return;
    const config = { ...draft, maxRetries: Math.max(1, Number(draft.maxRetries) || 3) };
    updateDraft('maxRetries', config.maxRetries);
    if (fresh) {
      const nextPhases = createInitialPhases();
      phaseStore[config.id] = nextPhases;
      savePhaseStore(phaseStore);
      setPhases(nextPhases);
      setTerminalLines([]);
      setActivePhaseTab('all');
    }
    phaseStartRef.current = {};
    setActiveTab('terminal');
    setRunning(true);
    setStartedAt(Date.now());
    setElapsed(0);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await runAutonomousPipeline(config, onPhaseUpdate, onLog, ac.signal, {
        fresh,
        updateRequest: updateRequestText.trim() || undefined,
        deployEnabled: settings.deployEnabled,
      });
      onLog('Pipeline finished successfully.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog(`Pipeline stopped: ${msg}`);
    } finally {
      setRunning(false);
      abortRef.current = null;
      await loadArtifacts(config.workspacePath);
    }
  };

  const runUpdateCycle = () => {
    const request = updateRequest.trim();
    if (!request) return;
    void startPipeline(false, request);
  };

  const openRelease = async () => {
    setUpdateStatus('Opening download in browser...');
    try {
      await openUpdateDownload(releaseInfo);
      setUpdateStatus('Download started in browser');
    } catch (err) {
      onLog(`Update error: ${String(err)}`);
      setUpdateStatus('Could not open update');
    }
  };

  const renderUpdateWidget = () => {
    const normalizedLatest = normalizeVersion(latestVersion);
    const normalizedCurrent = normalizeVersion(CURRENT_VERSION);
    const hasUpdate = Boolean(normalizedLatest) && normalizedLatest !== normalizedCurrent;

    return (
      <div className="update-widget">
        <button
          className={"update-btn " + (hasUpdate ? '' : 'update-btn-uptodate')}
          onClick={() => void openRelease()}
          disabled={checkingUpdate}
          title={hasUpdate ? `Update available: v${latestVersion}` : 'You are on the latest version'}
        >
          {checkingUpdate ? (
            <>
              <Loader2 size={12} className="spin" /> Checking for updates...
            </>
          ) : hasUpdate ? (
            <>
              <Download size={12} /> Update Available (v{latestVersion})
            </>
          ) : (
            <>
              <CheckCircle2 size={12} /> Up to date: v{CURRENT_VERSION}
            </>
          )}
        </button>
        {updateStatus && <span className="muted">{updateStatus}</span>}
      </div>
    );
  };

  const abortPipeline = () => {
    abortRef.current?.abort();
    onLog('Abort requested by user.');
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="brand">
            <div className="brand-mark">MC</div>
            <div>
              <div className="brand-title">Mission Control</div>
              <div className="brand-sub">Autonomous AI Dashboard</div>
            </div>
          </div>
          <div className="sidebar-actions">
            <button className="btn btn-primary btn-sm" onClick={addProject}>
              <Plus size={14} /> New Project
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => void openFolder()}>
              <FolderOpen size={14} /> Open Project Folder
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => cloneRepo()}>
              <GitBranch size={14} /> Clone Git Repo
            </button>
          </div>
        </div>
        <div className="project-list">
          {projects.map((p) => (
            <button
              key={p.id}
              className={"project-item " + (p.id === selectedId ? 'active' : '')}
              onClick={() => selectProject(p.id)}
            >
              <div className="project-name">{p.name || 'Untitled'}</div>
              <div className="project-meta">
                <span className="pill">{p.stack}</span>
                <span className="muted path-ellipsis">{p.workspacePath}</span>
                <button
                  className="btn btn-danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm('Delete this project?')) {
                      setProjects((prev) => prev.filter((pr) => pr.id !== p.id));
                    }
                  }}
                  title="Delete project"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <button className="settings-btn" onClick={() => setSettingsOpen(true)}>
            <Settings size={14} /> Settings &amp; GitHub
            {preflight?.ghLogin ? <span className="settings-user">@{preflight.ghLogin}</span> : null}
          </button>
          <button
            className="settings-btn theme-toggle-btn"
            onClick={() => setSettings((s) => ({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' }))}
            title="Toggle theme"
          >
            {settings.theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            {settings.theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
            <span className="theme-pill">{settings.theme}</span>
          </button>
          {renderUpdateWidget()}
        </div>
        <div className="sidebar-footer">
          <FolderOpen size={14} />
          <span>Windows 11 â€¢ Tauri</span>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-left">
            <div className="page-title">{draft.name || 'Project'}</div>
            <div className="page-sub">
              <GitBranch size={14} /> {draft.githubRepo || 'No repo configured'}
              <span className="sep">â€¢</span>
              <Clock size={14} /> {fmtDuration(elapsed)}
            </div>
          </div>
          <div className="topbar-right">
            <span className={"run-badge " + (running ? 'running' : 'idle')}>
              {running ? <Loader2 size={14} className="spin" /> : <Circle size={14} />}
              {running ? 'Running' : 'Idle'}
            </span>
          </div>
        </header>

        <section className="stepper-section">
          <div className="stepper-toolbar">
            <span className="stepper-label">Phase Terminals</span>
            <button
              type="button"
              className={"all-logs-toggle " + (activePhaseTab === 'all' ? 'active' : '')}
              onClick={() => setActivePhaseTab('all')}
            >
              <TerminalSquare size={13} /> All Logs
            </button>
          </div>
          <div className="stepper">
            {phases.map((p, i) => (
              <button
                type="button"
                key={p.id}
                className={"step " + p.status + " " + (activePhaseTab === p.id ? 'selected' : '')}
                onClick={() => setActivePhaseTab(p.id)}
                aria-pressed={activePhaseTab === p.id}
              >
                <div className="step-head">
                  <span className="step-index">{i + 1}</span>
                  <span className="step-title">{p.title}</span>
                </div>
                <div className="step-status">
                  <span className={"status-badge " + p.status}>
                    {STATUS_ICON[p.status]} {p.status}
                  </span>
                </div>
                <div className="step-meta">
                  <span>Attempt {p.attempt || 0}/{Math.max(draft.maxRetries || 3, p.attempt || 0)}</span>
                  <span>
                    {p.status === 'pending'
                      ? '--:--'
                      : fmtDuration(phaseDuration(p, phaseStartRef.current[p.id]))}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="content">
          <div className="tabs">
            <button className={"tab " + (activeTab === 'terminal' ? 'active' : '')} onClick={() => setActiveTab('terminal')}>
              <TerminalSquare size={15} /> Configuration & Live Terminal
            </button>
            <button className={"tab " + (activeTab === 'artifacts' ? 'active' : '')} onClick={() => setActiveTab('artifacts')}>
              <FileText size={15} /> Live Artifacts
            </button>
            {activeTab === 'artifacts' && (
              <button className="btn btn-ghost btn-sm ml-auto" onClick={() => void loadArtifacts(draft.workspacePath)}>
                <RefreshCw size={14} /> Refresh
              </button>
            )}
          </div>

          {activeTab === 'terminal' ? (
            <div className="terminal-layout">
              <div className="panel config-panel">
                <div className="panel-title">Project Configuration</div>
                <div className="form-grid">
                  <label>
                    <span>Name</span>
                    <input value={draft.name} onChange={(e) => updateDraft('name', e.target.value)} />
                  </label>
                  <label>
                    <span>Stack</span>
                    <select value={draft.stack} onChange={(e) => updateDraft('stack', e.target.value as ProjectConfig['stack'])}>
                      <option value="web">web</option>
                      <option value="android">android</option>
                      <option value="python">python</option>
                    </select>
                  </label>
                  <label className="full">
                    <span>Workspace Path</span>
                    <input value={draft.workspacePath} onChange={(e) => updateDraft('workspacePath', e.target.value)} />
                  </label>
                  <label className="full">
                    <span>GitHub Repo (owner/name)</span>
                    <input value={draft.githubRepo} onChange={(e) => updateDraft('githubRepo', e.target.value)} placeholder="owner/repo" />
                  </label>
                  <label>
                    <span>Model</span>
                    <select value={draft.model} onChange={(e) => updateDraft('model', e.target.value as string)}>
                      <option value="opencode/deepseek-v4.1-flash-free">opencode/deepseek-v4.1-flash-free</option>
                      {modelOptions.map(({value, label}) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    {isModelsLoading && <span className="muted">Loading models...</span>}
                  </label>
                  {requiresApiKey(draft.model) && (
                    <label>
                      <span>API Key</span>
                      <input
                        type="password"
                        value={apiKey || ''}
                        onChange={(e) => setApiKey(e.target.value || undefined)}
                        placeholder="Enter API key"
                        className="form-control"
                      />
                    </label>
                  )}
                  <label>
                    <span>Max Retries</span>
                    <input type="number" min={1} max={20} value={draft.maxRetries}
                      onChange={(e) => updateDraft('maxRetries', Number(e.target.value))} />
                  </label>
                  <label className="full">
                    <span>Requirements</span>
                    <textarea rows={8} value={draft.requirements} onChange={(e) => updateDraft('requirements', e.target.value)}
                      placeholder="Describe what to build, constraints, acceptance criteria..." />
                  </label>
                    <label className="full">
                      <span>Add Feature / Request Update</span>
                      <textarea rows={4} value={updateRequest} onChange={(e) => setUpdateRequest(e.target.value)}
                        placeholder="Describe a feature or change to add. Runs planning, implementation, testing, quality, and deployment (if enabled)." />
                    </label>
                </div>
                <div className="actions">
                  <button className="btn btn-primary" onClick={() => void startPipeline()} disabled={running || !draft.workspacePath.trim()}>
                    <Play size={15} /> Start / Resume Pipeline
                  </button>
                  <button className="btn btn-primary" onClick={runUpdateCycle}
                    disabled={running || !draft.workspacePath.trim() || !updateRequest.trim()}>
                    <GitBranch size={15} /> Run Update Cycle
                  </button>
                  <button className="btn btn-warn" onClick={() => void startPipeline(true)} disabled={running || !draft.workspacePath.trim()}>
                    <RefreshCw size={15} /> Reset & Run Fresh
                  </button>
                  <button className="btn btn-danger" onClick={abortPipeline} disabled={!running}>
                    <Square size={15} /> Abort
                  </button>
                </div>
              </div>

              <div className="panel terminal-panel">
                <div className="phase-terminal-header">
                  <div className="phase-terminal-heading">
                    <span className={"phase-terminal-icon " + (activePhase?.status ?? 'all')}>
                      {activePhase ? STATUS_ICON[activePhase.status] : <TerminalSquare size={16} />}
                    </span>
                    <div className="phase-terminal-text">
                      <div className="phase-terminal-name">
                        {activePhase ? `${activePhase.title} Terminal` : 'All Logs'}
                      </div>
                      <div className="phase-terminal-meta">
                        {activePhase ? (
                          <>
                            <span className={"status-badge " + activePhase.status}>
                              {STATUS_ICON[activePhase.status]} {activePhase.status}
                            </span>
                            <span>
                              Attempt {activePhase.attempt || 0}/
                              {Math.max(draft.maxRetries || 3, activePhase.attempt || 0)}
                            </span>
                            <span className="phase-terminal-timer">
                              <Clock size={12} />
                              {fmtDuration(phaseDuration(activePhase, phaseStartRef.current[activePhase.id]))}
                            </span>
                          </>
                        ) : (
                          <span>Combined stream from all 7 phases</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="muted">{activeLogs.length} lines</span>
                </div>
                {activeError && (
                  <div className={"phase-error-banner " + (activePhase?.status === 'failed' ? 'failed' : 'fixing')}>
                    <AlertTriangle size={14} />
                    <span>{activeError}</span>
                  </div>
                )}
                <div className="terminal" ref={terminalRef}>
                  {activeLogs.length === 0 ? (
                    <div className="terminal-empty">
                      {activePhase
                        ? `Waiting for ${activePhase.title} output...`
                        : 'Pipeline output will stream here...'}
                    </div>
                  ) : (
                    activeLogs.map((line, i) => (
                      <div key={i} className={"term-line " + (line.includes('failed') || line.includes('Error') ? 'err' : '') + " " + (line.includes('completed') ? 'ok' : '')}>
                        {line}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="artifacts-layout">
              {ARTIFACT_FILES.map((file) => (
                <div key={file} className="panel artifact-panel">
                  <div className="panel-title">
                    <span>{file}</span>
                    <span className="muted">{artifacts[file] ? `${artifacts[file].length} chars` : 'missing'}</span>
                  </div>
                  <pre className="artifact-content">
                    {artifactLoading ? 'Loading...' : (artifacts[file] || 'File not found or empty.')}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {settingsOpen && (
        <div className="modal-overlay" onClick={() => setSettingsOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="modal-title">Settings &amp; GitHub</div>
                <div className="modal-sub">Prerequisites, GitHub authentication, and 1-click installers</div>
              </div>
              <button className="modal-close" onClick={() => setSettingsOpen(false)} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="settings-section">
                <div className="settings-label">Pipeline</div>
                <div className="settings-toggle-row">
                  <div>
                    <div className="dependency-name">Enable Git Deployment</div>
                    <div className="muted">Run the final commit/push phase (saved locally)</div>
                  </div>
                  <button
                    type="button"
                    className={"toggle-switch " + (settings.deployEnabled ? 'on' : '')}
                    onClick={() => setSettings((s) => ({ ...s, deployEnabled: !s.deployEnabled }))}
                    aria-pressed={settings.deployEnabled}
                    aria-label="Enable Git Deployment"
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
                <div className="settings-toggle-row">
                  <div>
                    <div className="dependency-name">Theme</div>
                    <div className="muted">Switch between dark and light appearance</div>
                  </div>
                  <div className="theme-segment">
                    <button type="button" className={settings.theme === 'dark' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, theme: 'dark' }))}><Moon size={12} /> Dark</button>
                    <button type="button" className={settings.theme === 'light' ? 'active' : ''} onClick={() => setSettings((s) => ({ ...s, theme: 'light' }))}><Sun size={12} /> Light</button>
                  </div>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-label">GitHub Account</div>
                <div className="gh-account-row">
                  <div className="gh-account">
                    <GitBranch size={16} />
                    <span>{preflight?.ghLogin ? `@${preflight.ghLogin}` : 'Not logged in'}</span>
                  </div>
                  {preflight?.ghLogin ? (
                    <button className="btn btn-small btn-danger" onClick={logoutGh}>
                      <LogOut size={13} /> Logout GitHub
                    </button>
                  ) : (
                    <button
                      className="btn btn-small btn-primary"
                      onClick={loginGh}
                      disabled={preflight?.gh === false}
                    >
                      <GitBranch size={13} /> Login to GitHub
                    </button>
                  )}
                </div>
                {ghDeviceCode && (
                  <div style={{ marginTop: '10px', padding: '10px 12px', borderRadius: '8px', background: 'rgba(59, 130, 246, 0.14)', border: '1px solid rgba(59, 130, 246, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '0.75rem', color: '#93c5fd' }}>Paste this code on GitHub (auto-copied):</div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 700, letterSpacing: '0.12em', color: '#ffffff', marginTop: '2px' }}>{ghDeviceCode}</div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => { void navigator.clipboard.writeText(ghDeviceCode); }}
                    >
                      Copy Code
                    </button>
                  </div>
                )}
              </div>

              <div className="settings-section">
                <div className="settings-label">Prerequisites &amp; 1-Click Installers</div>
                <div className="dependency-list">
                  <div className="dependency-row">
                    <div className="dependency-info">
                      <span className={preflight?.opencode ? 'dep-dot ok' : 'dep-dot missing'} />
                      <span className="dependency-name">opencode-ai</span>
                      <span className="muted">{preflight?.opencode ? 'Installed' : 'Missing'}</span>
                    </div>
                    {preflight?.opencode === false && (
                      <button className="btn btn-small btn-opencode" onClick={() => install('opencode')} disabled={isInstalling}>
                        {isInstalling ? (
                          <>
                            <Loader2 size={13} /> Installing
                          </>
                        ) : (
                          <>
                            <Download size={13} /> Install
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <div className="dependency-row">
                    <div className="dependency-info">
                      <span className={preflight?.git ? 'dep-dot ok' : 'dep-dot missing'} />
                      <span className="dependency-name">Git</span>
                      <span className="muted">{preflight?.git ? 'Installed' : 'Missing'}</span>
                    </div>
                    {preflight?.git === false && (
                      <button className="btn btn-small btn-git" onClick={() => install('git')} disabled={isInstalling}>
                        {isInstalling ? (
                          <>
                            <Loader2 size={13} /> Installing
                          </>
                        ) : (
                          <>
                            <Download size={13} /> Install
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <div className="dependency-row">
                    <div className="dependency-info">
                      <span className={preflight?.gh ? 'dep-dot ok' : 'dep-dot missing'} />
                      <span className="dependency-name">GitHub CLI</span>
                      <span className="muted">{preflight?.gh ? 'Installed' : 'Missing'}</span>
                    </div>
                    {preflight?.gh === false && (
                      <button className="btn btn-small btn-gh" onClick={() => install('gh')} disabled={isInstalling}>
                        {isInstalling ? (
                          <>
                            <Loader2 size={13} /> Installing
                          </>
                        ) : (
                          <>
                            <Download size={13} /> Install
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
                <div className="dependency-hints">
                  <span>{INSTALL_COMMANDS.opencode}</span>
                  <span>{INSTALL_COMMANDS.git}</span>
                  <span>{INSTALL_COMMANDS.gh}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
