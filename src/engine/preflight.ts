import { Command } from '@tauri-apps/plugin-shell';

export interface PreflightCheck {
  opencode: boolean;
  git: boolean;
  gh: boolean;
  ghLogin: string | null;
}

export async function runPreflightChecks(): Promise<PreflightCheck> {
  const checkOpencode = async (): Promise<boolean> => {
    try {
      const { code } = await Command.create('run-cmd', ['/C', 'opencode --version']).execute();
      return code === 0;
    } catch {
      return false;
    }
  };

  const checkGit = async (): Promise<boolean> => {
    const candidates = ['git --version || "C:\Program Files\Git\cmd\git.exe" --version', 'C:\\Program Files\\Git\\cmd\\git.exe --version'];
    for (const candidate of candidates) {
      try {
        const { stdout, code } = await Command.create('run-cmd', ['/C', candidate]).execute();
        if (code === 0 && /git version/.test(stdout || '')) return true;
      } catch {
        /* try next candidate */
      }
    }
    return false;
  };

  const checkGh = async (): Promise<boolean> => {
    const candidates = ['gh --version || "C:\Program Files\GitHub CLI\gh.exe" --version', 'C:\\Program Files\\GitHub CLI\\gh.exe --version'];
    for (const candidate of candidates) {
      try {
        const { stdout, code } = await Command.create('run-cmd', ['/C', candidate]).execute();
        if (code === 0 && /gh version/.test(stdout || '')) return true;
      } catch {
        /* try next candidate */
      }
    }
    return false;
  };

  const getGhLogin = async (): Promise<string | null> => {
    try {
      const { stdout, code } = await Command.create('run-cmd', ['/C', 'gh api user -q .login']).execute();
      if (code !== 0) return null;
      const trimmed = stdout.trim();
      return trimmed ? trimmed : null;
    } catch {
      return null;
    }
  };

  const [opencode, git, gh, ghLogin] = await Promise.all([
    checkOpencode(),
    checkGit(),
    checkGh(),
    getGhLogin(),
  ]);

  return { opencode, git, gh, ghLogin };
}

const FALLBACK_OPencode_FREE_MODELS = [
  'opencode/deepseek-v4.1-flash-free',
  'opencode/big-pickle',
  'opencode/nemotron-3.5-lightning-free',
  'opencode/nemotron-3.5-super-vl-free',
  'opencode/mimo-v2.6-flash-free',
  'opencode/flint-40b-free',
  'opencode/hy4-flash-free',
  'opencode/iceman-free',
  'opencode/seaglass-alpha-free',
  'opencode/tidepool-alpha-free',
];

const POPULAR_PROVIDER_MODELS = [
  'google/gemini-2.5-flash',
  'groq/llama-3.3-70b-versatile',
  'openai/gpt-4o',
  'anthropic/claude-3-7-sonnet',
];

export async function fetchAvailableModels(): Promise<{value: string; label: string}[]> {
  const { stdout } = await Command.create('run-cmd', ['/C', 'opencode models < NUL']).execute();
  const parsedLines = (stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const modelsFromOutput = parsedLines.map((line) => ({ value: line, label: line }));
  const allModels = [...modelsFromOutput, ...FALLBACK_OPencode_FREE_MODELS, ...POPULAR_PROVIDER_MODELS];
  return Array.from(new Map(allModels.map((m) => { const item = typeof m === 'string' ? { value: m, label: m } : m; return [item.value, item]; })).values());
}

export const INSTALL_COMMANDS = {
  opencode: 'npm install -g opencode-ai',
  git: 'winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements',
  gh: 'winget install --id GitHub.cli -e --accept-package-agreements --accept-source-agreements',
};