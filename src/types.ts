export type Adapter = 'native' | 'fixture';
export type Scalar = string | number | boolean | null;
export type State = Record<string, Scalar>;

export type Probe =
  | { kind: 'text'; selector: string }
  | { kind: 'visible'; selector: string }
  | { kind: 'count'; selector: string }
  | { kind: 'attribute'; selector: string; name: string };

export interface Case {
  name: string;
  click: string;
  tool: string;
  args: Record<string, unknown>;
  observe: Record<string, Probe>;
  before: State;
  after: State;
  after_stable_ms?: number;
}

export interface Config {
  schema_version: 1;
  url: string;
  timeout_ms: number;
  cases: Case[];
}

export interface LaneError {
  kind: 'infrastructure' | 'fixture' | 'unsupported' | 'tool_missing' | 'tool_error' | 'unstable';
  message: string;
}

export interface Outcome {
  before: State | null;
  after: State | null;
  error: LaneError | null;
  tool_status?: 'success' | null;
  after_stable?: boolean;
}

export interface CaseTrace {
  name: string;
  human: Outcome;
  agent: Outcome;
}

export interface Trace {
  browser: string | null;
  browser_error: string | null;
  cases: CaseTrace[];
}

