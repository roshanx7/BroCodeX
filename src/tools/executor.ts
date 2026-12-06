import fs from "node:fs/promises";
import path from "node:path";
import { parsePatch } from "./patch/parser";
import { dryRun } from "./patch/engine";
import { commit } from "./patch/commit";
import { validateCommand } from "./command-policy";
import type { SandboxManager } from "../sandbox/sandbox-manager";

// The sandbox is set once at startup (see index.ts)
let sandbox: SandboxManager | null = null;

export function useSandbox(sb: SandboxManager) {
  sandbox = sb;
}

// Where file tools work: the sandbox's temp copy (never your real project)
function root(): string {
  if (!sandbox) throw new Error("sandbox not started");
  return sandbox.workDir;
}

// Prevent paths from escaping the workspace
function safeResolve(p: string): string {
  if (path.isAbsolute(p)) {
    throw new Error("Absolute paths not allowed");
  }

  const base = root();
  const resolved = path.resolve(base, p);
  const relative = path.relative(base, resolved);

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
  const result = await dryRun(root(), parsed);
  await commit(root(), result);

  const summary = result.hunkSummaries
    .map((hunk) => `${hunk.header}: +${hunk.added} -${hunk.removed}`)
    .join("\n");

  return [
    `Successfully patched ${result.filePath}.`,
    `${result.hunkSummaries.length} hunk(s) applied.`,
    summary,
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
      const entries = await fs.readdir(p, { withFileTypes: true });

      return entries
        .map((entry) => (entry.isDirectory() ? entry.name + "/" : entry.name))
        .join("\n");
    }

    // Create a new file
    if (name === "write_file") {
      const p = safeResolve(String(input.path));
      const content = String(input.content ?? "");
      const overwrite = input.overwrite === true;

      let exists = false;
      try {
        await fs.access(p);
        exists = true;
      } catch {
        // doesn't exist yet
      }

      if (exists && !overwrite) {
        return "TOOL_ERROR: file already exists. Use apply_patch to edit it, or call write_file again with overwrite=true to replace it.";
      }

      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, content, "utf-8");
      return `${exists ? "Overwrote" : "Created"} ${String(input.path)} (${content.length} chars).`;
    }

    // Execute a command INSIDE the Docker sandbox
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

      if (!sandbox) return "TOOL_ERROR: sandbox not started";

      const r = await sandbox.execArgs(executable, args, 15);

      if (r.timedOut) return "TOOL_ERROR: command timed out";

      return (
        (r.stdout + (r.stderr ? "\n[stderr]\n" + r.stderr : "")).slice(
          0,
          20_000,
        ) || `(empty, exit code ${r.exitCode})`
      );
    }

    if (name === "install_packages") {
      if (!sandbox) return "TOOL_ERROR: sandbox not started";

      const pkgs = input.packages;
      const validName = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._^~*-]+)?$/i;

      if (
        pkgs !== undefined &&
        (!Array.isArray(pkgs) ||
          !pkgs.every((p) => typeof p === "string" && validName.test(p)))
      ) {
        return "TOOL_ERROR: invalid package name";
      }

      const list = (pkgs as string[] | undefined) ?? [];
      const args = list.length > 0 ? ["add", ...list] : ["install"];

      const r = await sandbox.execWithNetwork("pnpm", args);
      if (r.timedOut) return "TOOL_ERROR: install timed out";

      return (r.stdout + (r.stderr ? "\n[stderr]\n" + r.stderr : "")).slice(
        -5_000,
      );
    }

    // Edit an existing file
    if (name === "apply_patch") {
      const diff = String(input.diff ?? "");

      if (!diff) {
        return "TOOL_ERROR: missing diff argument";
      }

      try {
        return await applyPatchTool(diff);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return (
          msg +
          "\nHINT: apply_patch only accepts unified diffs starting with '--- a/PATH' and '+++ b/PATH'. " +
          "Do NOT use the '*** Begin Patch' format. Easiest fix: read_file, then call write_file " +
          "with overwrite=true and the full updated content."
        );
      }
    }

    return `Unknown tool: ${name}`;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return `TOOL_ERROR: ${message}`;
  }
}
