import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parsePatch } from "./patch/parser";
import { dryRun } from "./patch/engine";
import { commit } from "./patch/commit";
import { validateCommand } from "./command-policy";

const execFileP = promisify(execFile);

const CWD = process.cwd();

// Prevent paths from escaping the workspace
function safeResolve(p: string): string {
  if (path.isAbsolute(p)) {
    throw new Error("Absolute paths not allowed");
  }

  const resolved = path.resolve(CWD, p);
  const relative = path.relative(CWD, resolved);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("Path escapes workspace");
  }

  return resolved;
}

async function applyPatchTool(diff: string): Promise<string> {
  const parsed = parsePatch(diff);

  const result = await dryRun(CWD, parsed);

  await commit(CWD, result);

  const summary = result.hunkSummaries
    .map((hunk) => `${hunk.header}: +${hunk.added} -${hunk.removed}`)
    .join("\n");

  return [
    `Successfully patched ${result.filePath}.`,
    `${result.hunkSummaries.length} hunk(s) applied.`,
    summary,
    `Backup: ${result.filePath}.bak`,
  ].join("\n");
}

export async function runTool(
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  try {
    // Read a file
    if (name === "read_file") {
      const p = safeResolve(String(input.path));
      const content = await fs.readFile(p, "utf-8");

      return content.length > 20_000
        ? content.slice(0, 20_000) + "\n…[truncated]"
        : content;
    }

    // List directory contents
    if (name === "list_dir") {
      const p = safeResolve(String(input.path ?? "."));

      const entries = await fs.readdir(p, {
        withFileTypes: true,
      });

      return entries
        .map((entry) => (entry.isDirectory() ? entry.name + "/" : entry.name))
        .join("\n");
    }

    // Execute shell command
    if (name === "run_command") {
      const executable = String(input.executable ?? "");
      const args = input.args;

      if (
        !Array.isArray(args) ||
        !args.every((arg) => typeof arg === "string")
      ) {
        return "TOOL_ERROR: Invalid arguments";
      }

      validateCommand(executable, args);

      const { stdout, stderr } = await execFileP(executable, args, {
        cwd: CWD,
        timeout: 15_000,
        maxBuffer: 200_000,
        shell: false,
      });

      return (
        (stdout + (stderr ? "\n[stderr]\n" + stderr : "")).slice(0, 20_000) ||
        "(empty)"
      );
    }

    // Apply patch
    if (name === "apply_patch") {
      const diff = String(input.diff ?? "");

      if (!diff) {
        return "TOOL_ERROR: missing diff argument";
      }

      try {
        return await applyPatchTool(diff);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }
    return `Unknown tool: ${name}`;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);

    return `TOOL_ERROR: ${message}`;
  }
}
