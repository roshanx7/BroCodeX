
export interface HunkLine {
  type: "context" | "remove" | "add";
  content: string;
}

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: HunkLine[];
}

export interface ParsedPatch {
  filePath: string;
  hunks: Hunk[];
}

export interface HunkSummary {
  header: string;
  added: number;
  removed: number;
}

export interface DryRunResult {
  filePath: string;
  before: string;
  after: string;
  originalHash: string;
  hunkSummaries: HunkSummary[];
}
