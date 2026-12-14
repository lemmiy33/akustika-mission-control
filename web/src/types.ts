export type AgentWorkState =
  | 'idle'
  | 'working'
  | 'completed'
  | 'briefing'
  | 'meeting'
  | 'approval'
  | 'blocked';

export interface AgentBoardEntry {
  state: AgentWorkState;
  task: string;
  say: string;
  since: string;
  heartbeat: string;
  intendedRoom: string | null;
  voice: string;
  directiveAt?: string | null;
}

export interface PlanTask {
  id: string;
  title: string;
  owner: string;
  files: string[];
}

export interface PlanFile {
  status: 'awaiting-approval' | 'approved' | 'changes-requested' | 'rejected';
  title: string;
  scope: string;
  risks: string[];
  tasks: PlanTask[];
  note?: string;
  decidedAt?: string;
}

export interface ApprovalItem {
  id: string;
  title: string;
  risk: 'low' | 'med' | 'high';
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'discuss';
  createdAt: string;
  decidedAt?: string;
  note?: string;
}

export interface BoardTask {
  id: string;
  title: string;
  owner: string;
  status: 'planned' | 'in-progress' | 'review' | 'blocked' | 'done';
  files?: string[];
  since?: string;
  verified?: boolean;
}

export interface ProjectInfo {
  slug: string;
  name: string;
  path: string;
  git?: {
    branch: string | null;
    dirty: boolean;
  };
}

export interface TelemetryEvent {
  ts: string;
  agent: string | null;
  type:
    | 'session_start'
    | 'session_end'
    | 'prompt'
    | 'idle'
    | 'spawn'
    | 'done'
    | 'file_touch'
    | 'command'
    | 'stage'
    | 'note';
  project: string | null;
  payload: Record<string, unknown>;
  dayFile?: string;
  line?: number;
  cursor?: string;
}

export interface ModelTokenUsage {
  model: string;
  contextTokens: number;
  contextWindow: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens?: number;
  totalOutputTokens: number;
  steps: number;
  lastUsedAt?: string;
}

export interface TokenUsage {
  model: string | null;
  contextTokens: number;
  contextWindow: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens?: number;
  totalOutputTokens: number;
  totalTokens?: number;
  subagentTokens?: number;
  transcriptCount?: number;
  steps: number;
  sessionId: string | null;
  updatedAt: string;
  byModel?: Record<string, ModelTokenUsage>;
}

export interface AvailableModel {
  id: string;
  label: string;
  group?: string;
  source: 'agy' | 'session';
}

export interface QuotaBucket {
  id: string;
  name: string;
  description?: string;
  window: string;
  remainingFraction: number;
  resetTime: string | null;
  disabled?: boolean;
}

export interface QuotaGroup {
  name: string;
  description?: string;
  buckets: QuotaBucket[];
}

export interface ModelsOverview {
  models: AvailableModel[];
  quotaGroups: QuotaGroup[];
  quotaDescription?: string;
  fetchedAt: string;
  available: boolean;
  error?: string;
}

export interface MissionBoard {
  agents: Record<string, AgentBoardEntry>;
  tasks: BoardTask[];
  plan: PlanFile | null;
  approvals: ApprovalItem[];
  mission: { summary: string; updatedAt?: string };
  usage: TokenUsage | null;
}

export interface MissionControlState {
  activeProject: string | null;
  projectsRoot?: string;
  registry: { projects: ProjectInfo[] };
  board: MissionBoard;
  telemetryStatus: {
    lastEventTs: string | null;
    liveSession: boolean;
  };
}
