export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface SandboxOptions {
  projectPath: string;   // your real project
  image?: string;        // default "agent-sandbox"
  network?: boolean;     // default false (no internet)
}