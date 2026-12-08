export type StackType = 'web' | 'android' | 'python';

export interface ProjectConfig {
  id: string;
  name: string;
  workspacePath: string;
  requirements: string;
  stack: StackType;
  githubRepo: string;
  model: string;
  apiKey?: string;
  maxRetries: number;
}

export type PhaseId =
  | 'research'
  | 'planning'
  | 'design'
  | 'implementation'
  | 'testing'
  | 'quality'
  | 'deployment';

export type PhaseStatus = 'pending' | 'running' | 'fixing' | 'completed' | 'failed';

export interface PhaseState {
  id: PhaseId;
  title: string;
  status: PhaseStatus;
  attempt: number;
  logs: string[];
  durationMs: number;
}

export interface CommandResult {
  code: number;
  output: string;
}

export type PhaseUpdateHandler = (phaseId: PhaseId, patch: Partial<PhaseState>) => void;
export type LogHandler = (line: string, phaseId?: PhaseId) => void;

export type ThemeMode = 'dark' | 'light';

export interface AppSettings {
  deployEnabled: boolean;
  theme: ThemeMode;
}
