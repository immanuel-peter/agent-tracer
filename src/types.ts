export const HARNESSES = ['cc', 'codex', 'grok', 'opencode', 'cursor', 'muse'] as const;
export type Harness = (typeof HARNESSES)[number];

export type Item =
  | { k: 'text'; t: string }
  | { k: 'think'; t: string }
  | { k: 'event'; t: string }
  | { k: 'tool'; name: string; args: string };

export interface Turn {
  u: string;
  ts: string;
  items: Item[];
  stats: string;
}

export interface Usage {
  steps: number;
  cached: number;
  uncached: number;
  output: number;
  reasoning: number;
  cost: number | null;
}

export interface Session {
  harness: Harness;
  id: string;
  title: string;
  cwd: string;
  date: string;
  updated: number;
  machine: string;
  models: string[];
  usage: Usage | null;
  turns: Turn[];
}

export type SessionSummary = Omit<Session, 'turns' | 'usage'> & { turnCount: number };

export interface Candidate {
  harness: Harness;
  id: string;
  updated: number;
  load: () => Session | null;
}
