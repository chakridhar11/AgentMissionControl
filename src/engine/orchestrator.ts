import { Command } from '@tauri-apps/plugin-shell';
import { exists, mkdir, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';
import type {
  CommandResult,
  LogHandler,
  PhaseId,
  PhaseState,
  PhaseUpdateHandler,
  ProjectConfig,
} from '../types';

const PHASES: Array<{ id: PhaseId; title: string }> = [
  { id: 'research', title: 'Research' },
  { id: 'planning', title: 'Planning' },
  { id: 'design', title: 'Design' },
  { id: 'implementation', title: 'Implementation' },
  { id: 'testing', title: 'Testing' },
  { id: 'quality', title: 'Quality' },
  { id: 'deployment', title: 'Deployment' },
];

export function createInitialPhases(): PhaseState[] {
  return PHASES.map((p) => ({
    id: p.id,
    title: p.title,
    status: 'pending',
    attempt: 0,
    logs: [],
    durationMs: 0,
  }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const joinPath = (...parts: string[]) =>
  parts
    .filter(Boolean)
    .map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join('\\');

const PROMPT_FILE = '.opencode-prompt.txt';

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Pipeline aborted', 'AbortError');
  }
}

async function ensureDir(path: string) {
  if (!(await exists(path))) {
    await mkdir(path, { recursive: true });
  }
}

async function fileHasContent(path: string): Promise<boolean> {
  try {
    if (!(await exists(path))) return false;
    const content = await readTextFile(path);
    return content.trim().length > 0;
  } catch {
    return false;
  }
}

async function readFileSafe(path: string): Promise<string> {
  try {
    if (!(await exists(path))) return '';
    return await readTextFile(path);
  } catch {
    return '';
  }
}

const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

type JsonObject = Record<string, unknown>;

function toObject(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null ? (value as JsonObject) : null;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function sanitizeLog(text: string, apiKey: string | undefined): string {
  if (!apiKey) return text;
  return text.split(apiKey).join('***REDACTED***');
}

function parseOutputLine(line: string): { isJson: boolean; display: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { isJson: false, display: line };
  }

  const event = toObject(parsed);
  if (!event) return { isJson: true, display: null };

  const part = toObject(event.part) ?? event;
  const type =
    (typeof part.type === 'string' ? part.type : '') ||
    (typeof event.type === 'string' ? event.type : '');

  if (type === 'text' || typeof part.text === 'string') {
    const text =
      (typeof part.text === 'string' ? part.text : '') ||
      (typeof event.text === 'string' ? event.text : '');
    return { isJson: true, display: text.trim().length > 0 ? text : null };
  }

  if (type === 'tool_use' || type === 'tool' || typeof part.tool === 'string') {
    const tool =
      (typeof part.tool === 'string' ? part.tool : '') ||
      (typeof event.tool === 'string' ? event.tool : '') ||
      'tool';
    const state = toObject(part.state) ?? toObject(event.state);
    const input = part.input ?? event.input ?? (state ? state.input : undefined);
    const title = state && typeof state.title === 'string' ? state.title : '';
    const detail = title || (input === undefined ? '' : safeStringify(input));
    return {
      isJson: true,
      display: `[tool] ${tool}${detail ? ` ${truncate(detail, 300)}` : ''}`,
    };
  }

  if (type === 'tool_result') {
    const content = part.content ?? event.content;
    const text =
      typeof content === 'string'
        ? content
        : content === undefined
          ? ''
          : safeStringify(content);
    return {
      isJson: true,
      display: text.trim().length > 0 ? `[result] ${truncate(text, 300)}` : null,
    };
  }

  if (type === 'error') {
    const message =
      (typeof part.message === 'string' ? part.message : '') ||
      (typeof event.message === 'string' ? event.message : '') ||
      safeStringify(part);
    return { isJson: true, display: `[error] ${message}` };
  }

  return { isJson: true, display: null };
}

export async function execCmd(
  command: string,
  cwd: string,
  onLog: LogHandler,
  phaseId: PhaseId,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<CommandResult> {
  assertNotAborted(signal);
  const normalizedCwd = cwd.replace(/\//g, '\\');
  await ensureDir(normalizedCwd);
  const sanitizedCommand = sanitizeLog(`$ ${command}`, apiKey);
  onLog(sanitizedCommand, phaseId);

  const cmd = Command.create('run-cmd', ['/C', `${command} < NUL`], { cwd: normalizedCwd });
  let output = '';
  const lineBuffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };

  const emit = (line: string) => {
    const { display } = parseOutputLine(line);
    if (display === null) return;
    for (const outLine of display.split(/\r?\n/)) {
      const cleaned = outLine.trimEnd();
      if (cleaned.length > 0) onLog(cleaned, phaseId);
    }
  };

  const flushLine = (source: 'stdout' | 'stderr', text: string) => {
    lineBuffers[source] += text;
    const lines = lineBuffers[source].split(/\r?\n/);
    lineBuffers[source] = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length === 0) continue;
      output += line + '\n';
      emit(line);
    }
  };

  cmd.stdout.on('data', (line: string) => flushLine('stdout', line));
  cmd.stderr.on('data', (line: string) => flushLine('stderr', line));

  const closePromise = new Promise<{ code: number }>((resolve, reject) => {
    cmd.on('close', (data: { code: number | null }) => resolve({ code: data.code ?? 1 }));
    cmd.on('error', (err: unknown) => reject(err));
  });

  const child = await cmd.spawn();

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      child.kill().catch(() => {});
      reject(new Error(`Command timed out after ${COMMAND_TIMEOUT_MS / 60000} minutes: ${command}`));
    }, COMMAND_TIMEOUT_MS);
  });

  let abortHandler: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    if (!signal) return;
    abortHandler = () => {
      child.kill().catch(() => {});
      reject(new DOMException('Pipeline aborted', 'AbortError'));
    };
    if (signal.aborted) abortHandler();
    else signal.addEventListener('abort', abortHandler, { once: true });
  });

  try {
    const racers: Array<Promise<{ code: number }>> = [closePromise, timeoutPromise];
    if (signal) racers.push(abortPromise);
    const result = await Promise.race(racers);
    for (const src of ['stdout', 'stderr'] as const) {
      if (lineBuffers[src].trim().length > 0) {
        const tail = lineBuffers[src].trimEnd();
        output += tail + '\n';
        emit(tail);
      }
    }
    return { code: result.code, output };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (abortHandler && signal) signal.removeEventListener('abort', abortHandler);
  }
}

let lastOpenCodeAt = 0;

export async function runOpenCode(
  prompt: string,
  cwd: string,
  model: string,
  onLog: LogHandler,
  phaseId: PhaseId,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<CommandResult> {
  assertNotAborted(signal);
  await ensureDir(cwd);

  const sanitizedOnLog = (line: string, phaseId?: PhaseId) => {
    const text = sanitizeLog(line, apiKey);
    onLog(text, phaseId);
  };

  const promptPath = joinPath(cwd, PROMPT_FILE);
  await writeTextFile(promptPath, prompt);
  sanitizedOnLog(`[${phaseId}] Wrote prompt to ${PROMPT_FILE} (${prompt.length} chars).`, phaseId);

  const now = Date.now();
  const wait = Math.max(0, 5000 - (now - lastOpenCodeAt));
  if (wait > 0) {
    sanitizedOnLog(`[${phaseId}] Rate-limit cooldown ${Math.ceil(wait / 1000)}s...`, phaseId);
    await sleep(wait);
  }

  function envVarCmd(): string {
    if (!apiKey) return '';
    if (/^google\//.test(model)) return `set GEMINI_API_KEY=${apiKey} && `;
    if (/^groq\//.test(model)) return `set GROQ_API_KEY=${apiKey} && `;
    if (/^openai\//.test(model)) return `set OPENAI_API_KEY=${apiKey} && `;
    if (/^anthropic\//.test(model)) return `set ANTHROPIC_API_KEY=${apiKey} && `;
    return '';
  }

  try {
    const instruction = `Follow all instructions in the attached ${PROMPT_FILE} file strictly.`;
    const baseCommand = `opencode run --auto --format json -m ${model} -f ${PROMPT_FILE} -- "${instruction}"`;
    const fileCommand = envVarCmd() + baseCommand;
    let result = await execCmd(fileCommand, cwd, onLog, phaseId, signal, apiKey);

    const flagUnsupported =
      result.code !== 0 &&
      /(unknown|unexpected|invalid|unrecognized|usage)/i.test(result.output) &&
      /\-f\b/.test(result.output);
    if (flagUnsupported) {
      sanitizedOnLog(`[${phaseId}] "-f" unsupported by opencode, piping prompt via stdin.`, phaseId);
      const typeCommand = envVarCmd() + `type ${PROMPT_FILE} | opencode run --auto --format json -m ${model} -- "${instruction}"`;
      result = await execCmd(typeCommand, cwd, onLog, phaseId, signal, apiKey);
    }
    return result;
  } finally {
    lastOpenCodeAt = Date.now();
  }
}

function lastLines(text: string, count: number): string {
  const lines = text.split(/\r?\n/);
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

async function withRetries(
  config: ProjectConfig,
  phaseId: PhaseId,
  onPhaseUpdate: PhaseUpdateHandler,
  onLog: LogHandler,
  signal: AbortSignal | undefined,
  fn: (attempt: number, feedback: string) => Promise<{ ok: boolean; feedback?: string }>,
): Promise<void> {
  let feedback = '';
  for (let attempt = 1; attempt <= config.maxRetries; attempt++) {
    assertNotAborted(signal);
    onPhaseUpdate(phaseId, { attempt, status: attempt > 1 ? 'fixing' : 'running' });
    let result: { ok: boolean; feedback?: string };
    try {
      result = await fn(attempt, feedback);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      const msg = err instanceof Error ? err.message : String(err);
      result = { ok: false, feedback: msg };
    }
    if (result.ok) return;
    feedback = result.feedback || 'Verification failed.';
    onLog(sanitizeLog(`[${phaseId}] Attempt ${attempt} failed: ${feedback}`, config.apiKey), phaseId);
    if (attempt < config.maxRetries) {
      onLog(sanitizeLog(`[${phaseId}] Cooling down 5s before retry...`, config.apiKey), phaseId);
      await sleep(5000);
    }
  }
  throw new Error(`Phase ${phaseId} failed after ${config.maxRetries} attempts.`);
}

async function phaseResearch(config: ProjectConfig, ctx: Ctx) {
  const { cwd, docsDir, onLog, onPhaseUpdate, signal } = ctx;
  await ensureDir(docsDir);
  const outFile = joinPath(docsDir, '01-research.md');
  await withRetries(config, 'research', onPhaseUpdate, onLog, signal, async (_attempt, feedback) => {
    const prompt = [
      `You are an autonomous software engineer. Project: ${config.name}. Stack: ${config.stack}.`,
      `Workspace: ${cwd}.`,
      `Requirements: ${config.requirements}`,
      feedback ? `Previous attempt feedback: ${feedback}` : '',
      `Task: Analyze requirements, architecture, dependencies, risks, and implementation strategy.`,
      `Write the complete research document to docs/01-research.md in the workspace.`,
      `Be thorough and specific. Create the docs directory if needed.`,
    ].filter(Boolean).join('\n');
    await runOpenCode(prompt, cwd, config.model, onLog, 'research', signal, config.apiKey);
    const ok = await fileHasContent(outFile);
    return { ok, feedback: ok ? undefined : 'docs/01-research.md is missing or empty.' };
  });
}

async function phasePlanning(config: ProjectConfig, ctx: Ctx) {
  const { cwd, docsDir, onLog, onPhaseUpdate, signal, updateRequest } = ctx;
  const outFile = joinPath(docsDir, '02-plan.md');
  await withRetries(config, 'planning', onPhaseUpdate, onLog, signal, async (_attempt, feedback) => {
    const prompt = updateRequest
      ? [
          `You are an autonomous software engineer adding a feature/update to ${config.name} (${config.stack}).`,
          `Workspace: ${cwd}.`,
          `Original requirements: ${config.requirements}`,
          `Update request: ${updateRequest}`,
          feedback ? `Previous attempt feedback: ${feedback}` : '',
          `Task: Read docs/02-plan.md and APPEND new granular implementation tasks for this update request.`,
          `If docs/02-plan.md does not exist, create it.`,
          `Append the new tasks under a new "## Update: ..." heading using markdown checkboxes: "- [ ] Task description".`,
          `Do NOT remove, rewrite, or modify existing tasks or checkboxes.`,
          `Each new checklist item MUST ONLY cover source code files and configuration.`,
          `Do NOT include test execution, preview servers, browser screenshots, or deployment tasks.`,
          `Do not mark the new tasks complete yet.`,
        ].filter(Boolean).join('\n')
      : [
          `You are an autonomous software engineer. Project: ${config.name}. Stack: ${config.stack}.`,
          `Read docs/01-research.md for context.`,
          `Requirements: ${config.requirements}`,
          feedback ? `Previous attempt feedback: ${feedback}` : '',
          `Task: Write a granular implementation plan in docs/02-plan.md.`,
          `Use markdown checkboxes for every actionable task: "- [ ] Task description".`,
          `Each checklist item MUST ONLY cover source code files and configuration.`,
          `Do NOT include test execution, preview servers, browser screenshots, or deployment tasks in docs/02-plan.md; Phases 5-7 handle those.`,
          `Do not mark tasks complete yet.`,
        ].filter(Boolean).join('\n');
    await runOpenCode(prompt, cwd, config.model, onLog, 'planning', signal, config.apiKey);
    const content = await readFileSafe(outFile);
    const ok = content.includes('- [ ]');
    return { ok, feedback: ok ? undefined : 'docs/02-plan.md missing or has no "- [ ]" checkboxes.' };
  });
}

async function phaseDesign(config: ProjectConfig, ctx: Ctx) {
  const { cwd, docsDir, onLog, onPhaseUpdate, signal } = ctx;
  const outFile = joinPath(docsDir, '03-design.md');
  await withRetries(config, 'design', onPhaseUpdate, onLog, signal, async (_attempt, feedback) => {
    const prompt = [
      `You are an autonomous software engineer. Project: ${config.name}. Stack: ${config.stack}.`,
      `Read docs/01-research.md and docs/02-plan.md for context.`,
      `Requirements: ${config.requirements}`,
      feedback ? `Previous attempt feedback: ${feedback}` : '',
      `Task: Write UI/UX layouts, data schemas, component/API specs, and design decisions in docs/03-design.md.`,
      `Be concrete enough to guide implementation.`,
    ].filter(Boolean).join('\n');
    await runOpenCode(prompt, cwd, config.model, onLog, 'design', signal, config.apiKey);
    const ok = await fileHasContent(outFile);
    return { ok, feedback: ok ? undefined : 'docs/03-design.md is missing or empty.' };
  });
}

async function phaseImplementation(config: ProjectConfig, ctx: Ctx) {
  const { cwd, docsDir, onLog, onPhaseUpdate, signal } = ctx;
  const planFile = joinPath(docsDir, '02-plan.md');
  const maxLoops = Math.max(10, config.maxRetries * 5);
  for (let attempt = 1; attempt <= maxLoops; attempt++) {
    assertNotAborted(signal);
    const plan = await readFileSafe(planFile);
    if (!plan.includes('- [ ]')) {
      onPhaseUpdate('implementation', { attempt, status: 'running' });
      return;
    }
    onPhaseUpdate('implementation', { attempt, status: attempt > 1 ? 'fixing' : 'running' });
    const prompt = [
      `You are an autonomous software engineer implementing ${config.name} (${config.stack}).`,
      `Read docs/01-research.md, docs/02-plan.md, docs/03-design.md.`,
      `Requirements: ${config.requirements}`,
      `Implement the unchecked tasks in docs/02-plan.md by writing code files only.`,
      `Do NOT start dev/preview servers, do NOT launch browsers, and immediately update docs/02-plan.md replacing - [ ] with - [x] for every completed file before exiting.`,
      `Make real code changes in the workspace. Do not leave placeholders.`,
      `If blocked by an error, fix it and continue.`,
    ].join('\n');
    try {
      await runOpenCode(prompt, cwd, config.model, onLog, 'implementation', signal, config.apiKey);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      const msg = err instanceof Error ? err.message : String(err);
      onLog(`[implementation] Loop ${attempt} failed: ${msg}. Retrying.`, 'implementation');
      if (attempt < maxLoops) await sleep(5000);
      continue;
    }
    const updated = await readFileSafe(planFile);
    if (!updated.includes('- [ ]')) return;
    onLog(`[implementation] Unchecked tasks remain, continuing (loop ${attempt}).`, 'implementation');
    if (attempt < maxLoops) await sleep(5000);
  }
  throw new Error('Implementation did not complete all plan checkboxes.');
}

function buildTestCommand(stack: ProjectConfig['stack']): string {
  if (stack === 'web') return 'npm install && npm run build';
  if (stack === 'android') return 'gradlew.bat testDebugUnitTest assembleDebug';
  return 'pytest';
}

async function runBuildVerification(
  config: ProjectConfig,
  ctx: Ctx,
  phaseId: PhaseId = 'testing',
): Promise<CommandResult> {
  const cmd = buildTestCommand(config.stack);
  return execCmd(cmd, ctx.cwd, ctx.onLog, phaseId, ctx.signal);
}

async function phaseTesting(config: ProjectConfig, ctx: Ctx) {
  const { cwd, onLog, onPhaseUpdate, signal } = ctx;
  await withRetries(config, 'testing', onPhaseUpdate, onLog, signal, async (_attempt, feedback) => {
    if (feedback) {
      onPhaseUpdate('testing', { status: 'fixing' });
      const fixPrompt = [
        `You are an autonomous software engineer fixing build/test failures.`,
        `Project: ${config.name}. Stack: ${config.stack}. Workspace: ${cwd}.`,
        `Requirements: ${config.requirements}`,
        `The verification command failed. Fix the exact errors below.`,
        `Errors:\n${feedback}`,
        `After fixing, ensure the project builds/tests successfully.`,
      ].join('\n');
      await runOpenCode(fixPrompt, cwd, config.model, onLog, 'testing', signal, config.apiKey);
    }
    onPhaseUpdate('testing', { status: 'running' });
    const result = await runBuildVerification(config, ctx);
    if (result.code === 0) return { ok: true };
    const err = lastLines(result.output, 80);
    return { ok: false, feedback: err || `Command exited with code ${result.code}` };
  });
}

async function phaseQuality(config: ProjectConfig, ctx: Ctx) {
  const { cwd, onLog, onPhaseUpdate, signal } = ctx;
  await withRetries(config, 'quality', onPhaseUpdate, onLog, signal, async (attempt, feedback) => {
    onPhaseUpdate('quality', { status: attempt > 1 ? 'fixing' : 'running' });
    const prompt = [
      `You are an autonomous QA/quality engineer for ${config.name} (${config.stack}).`,
      `Audit the entire codebase against the original requirements: ${config.requirements}`,
      `Check for missing features, edge cases, security issues, polish, and broken flows.`,
      `Apply fixes directly in the workspace.`,
      feedback ? `Previous verification feedback: ${feedback}` : '',
      `Only when the codebase fully satisfies requirements and is polished, output <QUALITY_PASSED>.`,
      `When you output <QUALITY_PASSED>, also write a brief audit summary to docs/04-quality.md that contains the marker QUALITY_PASSED.`,
      `Also write docs/05-risk.md with identified security, dependency, and edge-case risks and concrete mitigations.`,
      `If anything is missing or broken, fix it and do NOT output <QUALITY_PASSED>.`,
    ].filter(Boolean).join('\n');
    const ai = await runOpenCode(prompt, cwd, config.model, onLog, 'quality', signal, config.apiKey);
    const passed = ai.output.includes('<QUALITY_PASSED>');
    if (!passed) {
      return { ok: false, feedback: 'OpenCode did not output <QUALITY_PASSED>.' };
    }
    onLog('[quality] QUALITY_PASSED received, running build verification.', 'quality');
    const build = await runBuildVerification(config, ctx, 'quality');
    if (build.code !== 0) {
      return { ok: false, feedback: lastLines(build.output, 80) };
    }
    return { ok: true };
  });
}

async function phaseDeployment(config: ProjectConfig, ctx: Ctx) {
  const { cwd, onLog, onPhaseUpdate, signal } = ctx;
  await withRetries(config, 'deployment', onPhaseUpdate, onLog, signal, async (_attempt, feedback) => {
    if (feedback) onLog(`[deployment] Retry feedback: ${feedback}`, 'deployment');
    const gitignorePath = joinPath(cwd, '.gitignore');
    if (!(await exists(gitignorePath))) {
      const defaults = [
        'node_modules/',
        'dist/',
        'build/',
        'target/',
        '.env',
        '.DS_Store',
        '*.log',
        '.opencode-prompt.txt',
      ].join('\n');
      await writeTextFile(gitignorePath, defaults + '\n');
      onLog('[deployment] Created .gitignore', 'deployment');
    }

    const nameCheck = await execCmd('git config user.name', cwd, onLog, 'deployment', signal);
    if (nameCheck.code === 0 && nameCheck.output.trim().length === 0) {
      await execCmd('git config user.name "AgentMissionControl"', cwd, onLog, 'deployment', signal);
    }
    const emailCheck = await execCmd('git config user.email', cwd, onLog, 'deployment', signal);
    if (emailCheck.code === 0 && emailCheck.output.trim().length === 0) {
      await execCmd('git config user.email "agent@github.com"', cwd, onLog, 'deployment', signal);
    }
    const gitInit = await execCmd('git init && git add . && git commit -m Autonomous-Release --allow-empty', cwd, onLog, 'deployment', signal);
    if (gitInit.code !== 0) {
      // allow "nothing to commit" / already initialized cases by checking output
      const out = gitInit.output.toLowerCase();
      const benign = out.includes('nothing to commit') || out.includes('already exists');
      if (!benign) return { ok: false, feedback: lastLines(gitInit.output, 40) };
    }

    if (config.githubRepo.trim()) {
      const repo = config.githubRepo.trim();
      const remote = await execCmd('git remote get-url origin', cwd, onLog, 'deployment', signal);
      if (remote.code === 0) {
        const push = await execCmd('git push -u origin main', cwd, onLog, 'deployment', signal);
        if (push.code !== 0) return { ok: false, feedback: lastLines(push.output, 40) };
      } else {
        const createCmd = `gh repo create ${repo} --public --source=. --push`;
        let gh = await execCmd(createCmd, cwd, onLog, 'deployment', signal);
        if (gh.code !== 0) {
          const out = gh.output.toLowerCase();
          if (out.includes('already exists')) {
            gh = await execCmd('git push -u origin main', cwd, onLog, 'deployment', signal);
          }
          if (gh.code !== 0) return { ok: false, feedback: lastLines(gh.output, 40) };
        }
      }
    }

    if (config.stack === 'android') {
      const apkDir = joinPath(cwd, 'app', 'build', 'outputs', 'apk', 'debug');
      if (!(await exists(apkDir))) {
        return { ok: false, feedback: `APK output directory not found: ${apkDir}` };
      }
      const apkList = await execCmd('dir /b *.apk', apkDir, onLog, 'deployment', signal);
      const apkFile = apkList.output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.toLowerCase().endsWith('.apk'));
      if (apkList.code !== 0 || !apkFile) {
        return { ok: false, feedback: `No .apk file found in ${apkDir}` };
      }
      onLog(`[deployment] Verified APK artifact: ${apkFile}`, 'deployment');
    }

    return { ok: true };
  });
}

interface Ctx {
  cwd: string;
  docsDir: string;
  onPhaseUpdate: PhaseUpdateHandler;
  onLog: LogHandler;
  signal?: AbortSignal;
  updateRequest?: string;
}

export interface PipelineOptions {
  fresh?: boolean;
  updateRequest?: string;
  deployEnabled?: boolean;
}

async function phaseAlreadyComplete(phaseId: PhaseId, ctx: Ctx): Promise<boolean> {
  if (phaseId === 'research') {
    return fileHasContent(joinPath(ctx.docsDir, '01-research.md'));
  }
  if (phaseId === 'planning') {
    const plan = await readFileSafe(joinPath(ctx.docsDir, '02-plan.md'));
    return plan.includes('- [');
  }
  if (phaseId === 'design') {
    return fileHasContent(joinPath(ctx.docsDir, '03-design.md'));
  }
  if (phaseId === 'implementation') {
    const plan = await readFileSafe(joinPath(ctx.docsDir, '02-plan.md'));
    return /- \[[xX]\]/.test(plan) && !/- \[ \]/.test(plan);
  }
  if (phaseId === 'quality') {
    const audit = await readFileSafe(joinPath(ctx.docsDir, '04-quality.md'));
    return audit.includes('QUALITY_PASSED');
  }
  return false;
}

export async function runAutonomousPipeline(
  config: ProjectConfig,
  onPhaseUpdate: PhaseUpdateHandler,
  onLog: LogHandler,
  signal?: AbortSignal,
  options: PipelineOptions = {},
): Promise<void> {
  const cwd = config.workspacePath;
  const docsDir = joinPath(cwd, 'docs');
  const updateRequest = options.updateRequest?.trim() ?? '';
  const updateMode = updateRequest.length > 0;
  const deployEnabled = options.deployEnabled ?? true;
  const ctx: Ctx = { cwd, docsDir, onPhaseUpdate, onLog, signal, updateRequest };

  await ensureDir(cwd);
  await ensureDir(docsDir);

  if (updateMode) {
    await writeTextFile(
      joinPath(docsDir, '04-quality.md'),
      '# Quality Audit\n\nPending quality audit for the latest update request.\n',
    );
  }

  const runners: Record<PhaseId, (config: ProjectConfig, ctx: Ctx) => Promise<void>> = {
    research: phaseResearch,
    planning: phasePlanning,
    design: phaseDesign,
    implementation: phaseImplementation,
    testing: phaseTesting,
    quality: phaseQuality,
    deployment: phaseDeployment,
  };

  for (const phase of PHASES) {
    assertNotAborted(signal);
    if (phase.id === 'deployment' && !deployEnabled) {
      onPhaseUpdate(phase.id, { status: 'completed', durationMs: 0, logs: [] });
      onLog('=== Deployment skipped (disabled in settings) ===', phase.id);
      continue;
    }
    const started = Date.now();

    if (updateMode && (phase.id === 'research' || phase.id === 'design')) {
      if (await phaseAlreadyComplete(phase.id, ctx)) {
        onPhaseUpdate(phase.id, { status: 'completed' });
      }
      onLog(`=== Update cycle: skipping ${phase.title} ===`, phase.id);
      continue;
    }

    const forceRun = updateMode && (phase.id === 'planning' || phase.id === 'quality');
    if (!options.fresh && !forceRun && (await phaseAlreadyComplete(phase.id, ctx))) {
      onPhaseUpdate(phase.id, { status: 'completed', durationMs: Date.now() - started });
      onLog(`=== Phase already complete, resuming past: ${phase.title} ===`, phase.id);
      continue;
    }

    onPhaseUpdate(phase.id, { status: 'running', attempt: 1, logs: [] });
    onLog(`=== Phase: ${phase.title} ===`, phase.id);
    try {
      await runners[phase.id](config, ctx);
      onPhaseUpdate(phase.id, { status: 'completed', durationMs: Date.now() - started });
      onLog(`=== Phase completed: ${phase.title} ===`, phase.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      onPhaseUpdate(phase.id, {
        status: aborted ? 'failed' : 'failed',
        durationMs: Date.now() - started,
      });
      onLog(`=== Phase ${aborted ? 'aborted' : 'failed'}: ${phase.title} - ${msg} ===`, phase.id);
      throw err;
    }
  }
}
