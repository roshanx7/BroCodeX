import { execFile } from "node:child_process";
import type { ExecResult } from "./types.js";

export function docker(args: string[], timeoutMs = 120_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      "docker",
      args,
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        resolve({
          exitCode: e ? (typeof e.code === "number" ? e.code : 1) : 0,
          stdout,
          stderr,
          timedOut: !!e?.killed,
        });
      }
    );
  });
}