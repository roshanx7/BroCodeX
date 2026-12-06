#!/usr/bin/env node

// src/index.ts
import readline3 from "node:readline/promises";
import { stdin as input3, stdout as output3 } from "node:process";
import http from "node:http";
import fs5 from "node:fs";
import path5 from "node:path";

// src/tools/executor.ts
import fs3 from "node:fs/promises";
import path3 from "node:path";

// src/tools/patch/parser.ts
var HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
function reject(message) {
  throw new Error(`PATCH_REJECTED: ${message}`);
}
function parsePatch(diff) {
  if (!diff.trim()) {
    reject("empty patch");
  }
  const normalized = diff.replace(/\r\n/g, "\n");
  if (normalized.includes("\r")) {
    reject("unsupported patch line endings");
  }
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  if (lines.length < 3) {
    reject("incomplete patch");
  }
  const oldHeader = lines[0].match(/^--- a\/(.+)$/);
  const newHeader = lines[1].match(/^\+\+\+ b\/(.+)$/);
  if (!oldHeader || !newHeader) {
    reject("invalid file header pair");
  }
  const filePath = oldHeader[1];
  if (filePath !== newHeader[1]) {
    reject("patch must target exactly one file");
  }
  if (filePath.includes("\\") || filePath.includes("\0") || filePath.startsWith("/") || filePath.split("/").some(
    (part) => part === "." || part === ".." || part === ""
  )) {
    reject("invalid or unsafe file path");
  }
  const hunks = [];
  let current = null;
  let oldCount = 0;
  let newCount = 0;
  function finishHunk() {
    if (!current) return;
    if (oldCount !== current.oldCount || newCount !== current.newCount) {
      reject(
        `hunk count mismatch: expected -${current.oldCount}/+${current.newCount}, got -${oldCount}/+${newCount}`
      );
    }
    hunks.push(current);
    current = null;
    oldCount = 0;
    newCount = 0;
  }
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(HUNK_RE);
    if (match) {
      finishHunk();
      current = {
        oldStart: Number(match[1]),
        oldCount: match[2] === void 0 ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newCount: match[4] === void 0 ? 1 : Number(match[4]),
        lines: []
      };
      continue;
    }
    if (line.startsWith("@@")) {
      reject(`invalid hunk header at patch line ${i + 1}`);
    }
    if (!current) {
      reject(`unexpected content at patch line ${i + 1}`);
    }
    if (line.startsWith("\\ No newline at end of file")) {
      reject("no-newline markers are not supported");
    }
    const prefix = line[0];
    const content = line.slice(1);
    if (prefix === " ") {
      current.lines.push({ type: "context", content });
      oldCount++;
      newCount++;
    } else if (prefix === "-") {
      current.lines.push({ type: "remove", content });
      oldCount++;
    } else if (prefix === "+") {
      current.lines.push({ type: "add", content });
      newCount++;
    } else {
      reject(`invalid hunk line at patch line ${i + 1}`);
    }
  }
  finishHunk();
  if (hunks.length === 0) {
    reject("no hunks in patch");
  }
  return { filePath, hunks };
}

// src/tools/patch/engine.ts
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
function reject2(message) {
  throw new Error(`PATCH_REJECTED: ${message}`);
}
function hash(content) {
  return createHash("sha256").update(content).digest("hex");
}
async function resolveTarget(cwd, filePath) {
  const root2 = await fs.realpath(cwd);
  const target = path.resolve(root2, filePath);
  const relative = path.relative(root2, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    reject2("path escapes workspace");
  }
  let realTarget;
  try {
    realTarget = await fs.realpath(target);
  } catch {
    reject2("target file does not exist");
  }
  const realRelative = path.relative(root2, realTarget);
  if (realRelative === ".." || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
    reject2("symlink escapes workspace");
  }
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    reject2("target is not a regular file");
  }
  return realTarget;
}
function splitFile(content) {
  const hasCRLF = content.includes("\r\n");
  const withoutCRLF = content.replace(/\r\n/g, "");
  if (hasCRLF && withoutCRLF.includes("\n")) {
    reject2("mixed line endings are not supported");
  }
  const newline = hasCRLF ? "\r\n" : "\n";
  const hasFinalNewline = content.endsWith(newline);
  if (content.length === 0) {
    return {
      lines: [],
      newline,
      hasFinalNewline: false
    };
  }
  const lines = content.split(newline);
  if (hasFinalNewline) {
    lines.pop();
  }
  return {
    lines,
    newline,
    hasFinalNewline
  };
}
function applyHunks(original, patch) {
  const result = [];
  const summaries = [];
  let sourceCursor = 0;
  for (const hunk of patch.hunks) {
    const oldIndex = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const newIndex = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
    if (oldIndex < 0 || oldIndex < sourceCursor || oldIndex > original.length) {
      reject2("invalid or overlapping hunk positions");
    }
    const expectedNewIndex = result.length + (oldIndex - sourceCursor);
    if (newIndex !== expectedNewIndex) {
      reject2("old/new hunk positions are inconsistent");
    }
    result.push(
      ...original.slice(sourceCursor, oldIndex)
    );
    sourceCursor = oldIndex;
    let added = 0;
    let removed = 0;
    for (const line of hunk.lines) {
      if (line.type === "add") {
        result.push(line.content);
        added++;
        continue;
      }
      const actual = original[sourceCursor];
      if (actual === void 0) {
        reject2("hunk references lines beyond end of file");
      }
      if (actual !== line.content) {
        reject2(
          `${line.type} mismatch at line ${sourceCursor + 1}: expected ${JSON.stringify(line.content)}, got ${JSON.stringify(actual)}`
        );
      }
      if (line.type === "context") {
        result.push(actual);
      } else {
        removed++;
      }
      sourceCursor++;
    }
    summaries.push({
      header: `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
      added,
      removed
    });
  }
  result.push(...original.slice(sourceCursor));
  return {
    lines: result,
    summaries
  };
}
async function dryRun(cwd, patch) {
  const absPath = await resolveTarget(cwd, patch.filePath);
  const buffer = await fs.readFile(absPath);
  const before = buffer.toString("utf8");
  if (!Buffer.from(before, "utf8").equals(buffer)) {
    reject2("binary or invalid UTF-8 files are not supported");
  }
  const {
    lines: originalLines,
    newline,
    hasFinalNewline
  } = splitFile(before);
  const { lines, summaries } = applyHunks(
    originalLines,
    patch
  );
  const after = lines.join(newline) + (hasFinalNewline ? newline : "");
  return {
    filePath: patch.filePath,
    before,
    after,
    originalHash: hash(buffer),
    hunkSummaries: summaries
  };
}

// src/tools/patch/commit.ts
import fs2 from "node:fs/promises";
import path2 from "node:path";
import { randomUUID } from "node:crypto";
function reject3(message) {
  throw new Error(`PATCH_REJECTED: ${message}`);
}
async function commit(cwd, result) {
  const absPath = await resolveTarget(cwd, result.filePath);
  const current = await fs2.readFile(absPath);
  if (hash(current) !== result.originalHash) {
    reject3("file changed since dry-run");
  }
  if (!current.equals(Buffer.from(result.before, "utf8"))) {
    reject3("original file content changed");
  }
  const originalStat = await fs2.stat(absPath);
  const directory = path2.dirname(absPath);
  const tempPath = path2.join(
    directory,
    `.${path2.basename(absPath)}.${randomUUID()}.tmp`
  );
  try {
    const handle = await fs2.open(tempPath, "wx");
    try {
      await handle.writeFile(result.after, "utf8");
      await handle.chmod(originalStat.mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const latest = await fs2.readFile(absPath);
    if (hash(latest) !== result.originalHash) {
      reject3("file changed before commit");
    }
    await fs2.rename(tempPath, absPath);
  } catch (error2) {
    await fs2.rm(tempPath, { force: true });
    throw error2;
  }
}

// src/tools/command-policy.ts
function badPath(p) {
  if (p === "") return "empty path";
  if (p.startsWith("/") || p.startsWith("~")) {
    return `absolute paths are not allowed: ${p}`;
  }
  if (p.split(/[\\/]/).includes("..")) {
    return `".." is not allowed in paths: ${p}`;
  }
  return null;
}
function simple(flags) {
  return (args) => {
    for (const a of args) {
      if (a.startsWith("-")) {
        if (!flags.test(a)) return `flag not allowed: ${a}`;
      } else {
        const reason = badPath(a);
        if (reason) return reason;
      }
    }
    return null;
  };
}
var noArgs = (args) => args.length === 0 ? null : "this command takes no arguments";
var gitRule = (args) => {
  let a = args;
  if (a[0] === "--version") return a.length === 1 ? null : "no extra arguments";
  if (a[0] === "--no-pager") a = a.slice(1);
  const [sub, ...rest] = a;
  if (sub === "branch") {
    return rest.length === 1 && rest[0] === "--show-current" ? null : "only `git branch --show-current` is allowed";
  }
  if (!sub || !["status", "diff", "log", "show"].includes(sub)) {
    return "only git status, diff, log, show and branch --show-current are allowed";
  }
  for (const x of rest) {
    if (x.startsWith("-")) {
      if (!/^(--short|--stat|--oneline|--no-ext-diff|--name-only|--cached|--staged|-n|-\d+)$/.test(
        x
      )) {
        return `git flag not allowed: ${x}`;
      }
    } else {
      const reason = badPath(x);
      if (reason) return reason;
    }
  }
  return null;
};
var findRule = (args) => {
  const flags = ["-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path"];
  for (const a of args) {
    if (a.startsWith("-")) {
      if (!flags.includes(a)) return `find flag not allowed: ${a}`;
    } else if (a.startsWith("/") || a.startsWith("~") || a.split(/[\\/]/).includes("..")) {
      return `unsafe path or pattern: ${a}`;
    }
  }
  return null;
};
var rmRule = (args) => {
  for (const a of args) {
    if (a.startsWith("-")) {
      if (!/^-[rf]+$/.test(a)) return `rm flag not allowed: ${a}`;
    } else {
      const reason = badPath(a);
      if (reason) return reason;
      if (a === "." || a === "./" || a.includes("*")) {
        return "refusing to delete the whole workspace or use wildcards";
      }
    }
  }
  return args.some((a) => !a.startsWith("-")) ? null : "rm needs at least one file path";
};
function scriptRunner(version, check, ext) {
  return (args) => {
    if (args.length === 0) return "missing script path";
    if (version.includes(args[0])) {
      return args.length === 1 ? null : "no extra arguments";
    }
    if (check && args[0] === check[0]) {
      return args.length === 2 && !badPath(args[1]) && ext.test(args[1]) ? null : `usage: ${check[0]} <file>`;
    }
    const script = args[0];
    if (script.startsWith("-")) return `flag not allowed: ${script}`;
    const reason = badPath(script);
    if (reason) return reason;
    if (!ext.test(script)) return `script must match ${ext}`;
    return null;
  };
}
var PKG_SCRIPTS = ["build", "test", "lint", "typecheck", "check"];
var pkgRule = (args) => {
  const [cmd, ...rest] = args;
  if (cmd === "--version") return rest.length === 0 ? null : "no extra arguments";
  if (cmd === "list" || cmd === "ls") {
    return rest.every((x) => /^(--depth|--depth=\d+|\d+)$/.test(x)) ? null : "only --depth is allowed with list";
  }
  if (cmd === "test") return rest.length === 0 ? null : "test takes no arguments";
  if (cmd !== void 0 && PKG_SCRIPTS.includes(cmd) && rest.length === 0) return null;
  if (cmd === "run") {
    return rest.length === 1 && PKG_SCRIPTS.includes(rest[0]) ? null : `only: run ${PKG_SCRIPTS.join(" | ")}`;
  }
  return `only: --version, list, test, run <${PKG_SCRIPTS.join("|")}>. Installing packages is not available (no internet).`;
};
var tscRule = (args) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--noEmit" || a === "--version" || a === "-p") continue;
    if (!a.startsWith("-") && args[i - 1] === "-p" && !badPath(a)) continue;
    return `tsc argument not allowed: ${a}`;
  }
  return null;
};
var RULES = {
  // info
  pwd: noArgs,
  whoami: noArgs,
  date: noArgs,
  uname: (a) => a.length === 0 || a.length === 1 && a[0] === "-a" ? null : "only uname or uname -a",
  // look around
  ls: simple(/^-[laAhRt1]+$/),
  tree: (args) => {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "-a") continue;
      if (a === "-L" && /^[1-4]$/.test(args[i + 1] ?? "")) {
        i++;
        continue;
      }
      if (!a.startsWith("-") && !badPath(a)) continue;
      return `tree argument not allowed: ${a}`;
    }
    return null;
  },
  cat: simple(/^-n$/),
  head: simple(/^-(n|c|\d+)$/),
  tail: simple(/^-(n|c|\d+)$/),
  wc: simple(/^-[lwc]+$/),
  find: findRule,
  grep: simple(/^-[a-zA-Z]+$/),
  rg: simple(/^-[a-zA-Z]+$|^--(files|hidden|no-ignore)$/),
  // change files (only touches the sandbox copy)
  mkdir: simple(/^-p$/),
  touch: simple(/^$/),
  cp: simple(/^-r$/),
  mv: simple(/^$/),
  rm: rmRule,
  // git (read-only)
  git: gitRule,
  // run code
  node: scriptRunner(["--version"], ["--check"], /\.(m|c)?js$/),
  python3: scriptRunner(["--version"], null, /\.py$/),
  // package managers (no installs)
  npm: pkgRule,
  pnpm: pkgRule,
  tsc: tscRule
};
function validateCommand(executable, args) {
  if (typeof executable !== "string" || executable.trim() === "") {
    throw new Error("Invalid executable");
  }
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) {
    throw new Error("Invalid command arguments");
  }
  const rule = Object.prototype.hasOwnProperty.call(RULES, executable) ? RULES[executable] : void 0;
  if (!rule) {
    throw new Error(
      `Command not permitted: "${executable}". Allowed programs: ${Object.keys(RULES).join(", ")}`
    );
  }
  const problem = rule(args);
  if (problem) {
    throw new Error(`Command not permitted: ${executable} ${args.join(" ")} (${problem})`);
  }
}
var ALLOWED_COMMANDS_HELP = "Programs: pwd, whoami, date, uname, ls, tree, cat, head, tail, wc, find, grep, rg, mkdir -p, touch, cp, mv, rm, git (read-only: status, diff, log, show), node <file.js>, node --check <file.js>, python3 <file.py>, npm/pnpm (list, test, run build|test|lint|typecheck|check), tsc --noEmit. Paths must be relative and cannot contain '..'. No shell features (pipes, &&, >, *) and no internet: installing packages, curl and wget do not work.";

// src/tools/executor.ts
var sandbox = null;
function useSandbox(sb) {
  sandbox = sb;
}
function root() {
  if (!sandbox) throw new Error("sandbox not started");
  return sandbox.workDir;
}
function safeResolve(p) {
  if (path3.isAbsolute(p)) {
    throw new Error("Absolute paths not allowed");
  }
  const base = root();
  const resolved = path3.resolve(base, p);
  const relative = path3.relative(base, resolved);
  if (relative === ".." || relative.startsWith(`..${path3.sep}`) || path3.isAbsolute(relative)) {
    throw new Error("Path escapes workspace");
  }
  return resolved;
}
async function applyPatchTool(diff) {
  const parsed = parsePatch(diff);
  const result = await dryRun(root(), parsed);
  await commit(root(), result);
  const summary = result.hunkSummaries.map((hunk) => `${hunk.header}: +${hunk.added} -${hunk.removed}`).join("\n");
  return [
    `Successfully patched ${result.filePath}.`,
    `${result.hunkSummaries.length} hunk(s) applied.`,
    summary
  ].join("\n");
}
async function runTool(name, input4) {
  try {
    if (name === "read_file") {
      const p = safeResolve(String(input4.path));
      const content = await fs3.readFile(p, "utf-8");
      return content.length > 2e4 ? content.slice(0, 2e4) + "\n\u2026[truncated]" : content;
    }
    if (name === "list_dir") {
      const p = safeResolve(String(input4.path ?? "."));
      const entries = await fs3.readdir(p, { withFileTypes: true });
      return entries.map((entry) => entry.isDirectory() ? entry.name + "/" : entry.name).join("\n");
    }
    if (name === "write_file") {
      const p = safeResolve(String(input4.path));
      const content = String(input4.content ?? "");
      const overwrite = input4.overwrite === true;
      let exists = false;
      try {
        await fs3.access(p);
        exists = true;
      } catch {
      }
      if (exists && !overwrite) {
        return "TOOL_ERROR: file already exists. Use apply_patch to edit it, or call write_file again with overwrite=true to replace it.";
      }
      await fs3.mkdir(path3.dirname(p), { recursive: true });
      await fs3.writeFile(p, content, "utf-8");
      return `${exists ? "Overwrote" : "Created"} ${String(input4.path)} (${content.length} chars).`;
    }
    if (name === "run_command") {
      const executable = String(input4.executable ?? "");
      const args = input4.args;
      if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) {
        return "TOOL_ERROR: Invalid arguments";
      }
      validateCommand(executable, args);
      if (!sandbox) return "TOOL_ERROR: sandbox not started";
      const r = await sandbox.execArgs(executable, args, 15);
      if (r.timedOut) return "TOOL_ERROR: command timed out";
      return (r.stdout + (r.stderr ? "\n[stderr]\n" + r.stderr : "")).slice(
        0,
        2e4
      ) || `(empty, exit code ${r.exitCode})`;
    }
    if (name === "install_packages") {
      if (!sandbox) return "TOOL_ERROR: sandbox not started";
      const pkgs = input4.packages;
      const validName = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._^~*-]+)?$/i;
      if (pkgs !== void 0 && (!Array.isArray(pkgs) || !pkgs.every((p) => typeof p === "string" && validName.test(p)))) {
        return "TOOL_ERROR: invalid package name";
      }
      const list = pkgs ?? [];
      const args = list.length > 0 ? ["add", ...list] : ["install"];
      const r = await sandbox.execWithNetwork("pnpm", args);
      if (r.timedOut) return "TOOL_ERROR: install timed out";
      return (r.stdout + (r.stderr ? "\n[stderr]\n" + r.stderr : "")).slice(
        -5e3
      );
    }
    if (name === "apply_patch") {
      const diff = String(input4.diff ?? "");
      if (!diff) {
        return "TOOL_ERROR: missing diff argument";
      }
      try {
        return await applyPatchTool(diff);
      } catch (error2) {
        const msg = error2 instanceof Error ? error2.message : String(error2);
        return msg + "\nHINT: apply_patch only accepts unified diffs starting with '--- a/PATH' and '+++ b/PATH'. Do NOT use the '*** Begin Patch' format. Easiest fix: read_file, then call write_file with overwrite=true and the full updated content.";
      }
    }
    return `Unknown tool: ${name}`;
  } catch (error2) {
    const message = error2 instanceof Error ? error2.message : String(error2);
    return `TOOL_ERROR: ${message}`;
  }
}

// src/tools/definitions.ts
var TOOLS = [
  {
    name: "list_dir",
    description: "List the files and folders inside a directory of the project. Folders end with '/'. Use it first to see what already exists. Use path '.' for the project root.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative directory path, e.g. '.' or 'src/css'"
        }
      }
    }
  },
  {
    name: "read_file",
    description: "Read a text file from the project. Always read a file before editing it so your changes match its current content. Output is cut after 20,000 characters.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative file path, e.g. 'index.html'"
        }
      },
      required: ["path"]
    }
  },
  {
    name: "write_file",
    description: "Create a file with the full content you provide. Missing folders are created automatically. By default it fails if the file already exists. Set overwrite=true to replace an existing file completely. Prefer this for new files and for rewriting small files (like an HTML page or a stylesheet). For small edits to a large file, use apply_patch instead.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative path, e.g. 'index.html' or 'css/style.css'"
        },
        content: {
          type: "STRING",
          description: "The complete content of the file"
        },
        overwrite: {
          type: "BOOLEAN",
          description: "Set true to replace a file that already exists. Default false."
        }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "apply_patch",
    description: "Edit ONE EXISTING file with a unified diff. It cannot create files (use write_file). Format:\n--- a/PATH\n+++ b/PATH\n@@ -START,COUNT +START,COUNT @@\n context line\n-removed line\n+added line\nRules: every hunk header needs line numbers like '@@ -3,2 +3,2 @@'; lines start with ' ' (unchanged), '-' (remove) or '+' (add); context lines must match the file exactly, so read_file first. If a patch is rejected, re-read the file and retry, or use write_file with overwrite=true.",
    parameters: {
      type: "OBJECT",
      properties: {
        diff: {
          type: "STRING",
          description: "A unified diff for exactly one file"
        }
      },
      required: ["diff"]
    }
  },
  {
    name: "run_command",
    description: "Run one command inside an isolated sandbox (copy of the project, no internet). Pass the program and its arguments separately, e.g. executable 'ls', args ['-la']. Use it to inspect files, check syntax, or run scripts and tests. Do not use it to create or edit files (use write_file). " + ALLOWED_COMMANDS_HELP,
    parameters: {
      type: "OBJECT",
      properties: {
        executable: {
          type: "STRING",
          description: "Program name only, e.g. 'node' or 'ls'"
        },
        args: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Arguments, one per item, e.g. ['--check', 'script.js']"
        }
      },
      required: ["executable", "args"]
    }
  },
  {
    name: "install_packages",
    description: "Install npm packages into the project. This is the ONLY tool with internet access, and it is only online while installing. Pass package names like ['vite', 'react@18'], or leave packages empty to install everything listed in package.json. After installing, use run_command to run scripts (e.g. pnpm run build).",
    parameters: {
      type: "OBJECT",
      properties: {
        packages: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Package names, optionally with a version, e.g. 'react@18'"
        }
      }
    }
  }
];

// src/agent/context/observation-compaction.ts
var DEFAULT_KEEP_RECENT = 4;
var PLACEHOLDER_PREFIX = "[observation masked \u2014";
function createPlaceholder(content) {
  const lineCount = content.split("\n").length;
  return `${PLACEHOLDER_PREFIX} ${lineCount} lines omitted]`;
}
function maskOldObservations(history, keep = DEFAULT_KEEP_RECENT) {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new Error("keep must be a non-negative integer");
  }
  const toolIndices = [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "tool") {
      toolIndices.push(i);
    }
  }
  const indicesToMask = toolIndices.slice(keep);
  if (indicesToMask.length === 0) {
    return history;
  }
  const next = [...history];
  for (const index of indicesToMask) {
    const message = history[index];
    if (message.role !== "tool") continue;
    next[index] = {
      ...message,
      content: createPlaceholder(message.content)
    };
  }
  return next;
}

// src/agent/context/token-estimation.ts
function approxTokens(history) {
  let chars = 0;
  for (const message of history) {
    chars += message.content.length;
    chars += 4;
    if (message.role === "assistant" && message.toolCalls) {
      for (const call of message.toolCalls) {
        chars += call.name.length;
        chars += JSON.stringify(call.input).length;
        chars += (call.id?.length ?? 0) + 20;
        if (call.providerMetadata) {
          chars += JSON.stringify(call.providerMetadata).length;
        }
      }
    }
    if (message.role === "tool") {
      chars += message.toolName.length;
      chars += message.toolCallId?.length ?? 0;
    }
  }
  return Math.ceil(chars / 4);
}

// src/agent/context/compact-context.ts
function compactContext(history, options) {
  const {
    maxTokens,
    keepRecentObservations = 4
  } = options;
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new Error("maxTokens must be greater than zero");
  }
  const originalTokens = approxTokens(history);
  if (originalTokens <= maxTokens) {
    return {
      messages: history,
      originalTokens,
      compactedTokens: originalTokens,
      observationsMasked: 0,
      wasCompacted: false
    };
  }
  const messages = maskOldObservations(
    history,
    keepRecentObservations
  );
  const compactedTokens = approxTokens(messages);
  const observationsMasked = messages.filter(
    (message, index) => message.role === "tool" && history[index].role === "tool" && history[index].content !== message.content
  ).length;
  return {
    messages,
    originalTokens,
    compactedTokens,
    observationsMasked,
    wasCompacted: observationsMasked > 0
  };
}

// src/ui.ts
var useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
var wrap = (open, close) => (s) => useColor ? `\x1B[${open}m${s}\x1B[${close}m` : s;
var c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39)
};
var FRAMES = ["\u280B", "\u2819", "\u2839", "\u2838", "\u283C", "\u2834", "\u2826", "\u2827", "\u2807", "\u280F"];
var timer = null;
function startSpinner(label = "Thinking") {
  if (!process.stdout.isTTY || timer) return;
  let i = 0;
  const started = Date.now();
  process.stdout.write("\x1B[?25l");
  timer = setInterval(() => {
    const secs = Math.floor((Date.now() - started) / 1e3);
    process.stdout.write(
      `\r${c.cyan(FRAMES[i++ % FRAMES.length])} ${c.dim(`${label}\u2026 ${secs}s`)}\x1B[K`
    );
  }, 80);
}
function stopSpinner() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  process.stdout.write("\r\x1B[K\x1B[?25h");
}
process.on("exit", () => {
  if (process.stdout.isTTY) process.stdout.write("\x1B[?25h");
});
function banner(info2) {
  console.log(`
${c.bold(c.cyan("BroCodeX"))} ${c.dim("\xB7 sandboxed AI coding agent")}`);
  console.log(c.dim(`  ${info2.provider} / ${info2.model}`));
  console.log(c.dim(`  ${info2.cwd}`));
  console.log(c.dim("  Type /help for commands\n"));
}
function help() {
  const rows = [
    ["/chat", "talk only, no file access"],
    ["/agent", "let BroCodeX read, write and run commands in the sandbox"],
    ["/preview", "serve the sandbox copy on http://localhost"],
    ["/setup", "change provider, API key or model id"],
    ["/help", "show this list"],
    ["/exit", "review the changes, then apply or discard them"]
  ];
  console.log("");
  for (const [cmd, text] of rows) {
    console.log(`  ${c.cyan(cmd.padEnd(10))} ${c.dim(text)}`);
  }
  console.log("");
}
function prompt(mode) {
  const label = mode === "agent" ? c.magenta("agent") : c.cyan("chat");
  return `${label} ${c.dim("\u276F")} `;
}
var info = (msg) => console.log(c.dim(msg));
var success = (msg) => console.log(`${c.green("\u2713")} ${msg}`);
var warn = (msg) => console.log(`${c.yellow("!")} ${msg}`);
var error = (msg) => console.error(`${c.red("\u2717")} ${c.red(msg)}`);
function summarize(name, input4) {
  const s = (v) => String(v ?? "");
  switch (name) {
    case "read_file":
    case "list_dir":
      return s(input4.path || ".");
    case "write_file": {
      const len = s(input4.content).length;
      return `${s(input4.path)} ${c.gray(`(${len} chars${input4.overwrite ? ", overwrite" : ""})`)}`;
    }
    case "run_command": {
      const args = Array.isArray(input4.args) ? input4.args.map(s) : [];
      return [s(input4.executable), ...args].join(" ");
    }
    case "install_packages": {
      const pk = Array.isArray(input4.packages) ? input4.packages.map(s) : [];
      return pk.length ? pk.join(" ") : "(from package.json)";
    }
    case "apply_patch": {
      const m = s(input4.diff).match(/^\+\+\+ b\/(.+)$/m);
      return m?.[1] ?? "patch";
    }
    default:
      return "";
  }
}
function toolCall(name, input4) {
  console.log(`
${c.blue("\u25CF")} ${c.bold(name)} ${c.dim(summarize(name, input4))}`);
}
function toolResult(result) {
  const failed = /^(TOOL_ERROR|PATCH_REJECTED|Command not permitted)/.test(result.trim());
  const lines = result.trim().split("\n");
  let first = lines[0] ?? "";
  if (first.length > 100) first = first.slice(0, 100) + "\u2026";
  const more = lines.length > 1 ? c.gray(` (+${lines.length - 1} more lines)`) : "";
  console.log(
    failed ? `  ${c.red("\u2717")} ${c.red(first)}${more}` : `  ${c.green("\u2713")} ${c.dim(first)}${more}`
  );
}
function summarizeDiff(diff) {
  let files = 0, added = 0, removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) files++;
    else if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { files, added, removed };
}
function printDiff(diff) {
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) console.log(c.bold(c.yellow(line)));
    else if (line.startsWith("+++") || line.startsWith("---")) console.log(c.bold(line));
    else if (line.startsWith("@@")) console.log(c.cyan(line));
    else if (line.startsWith("+")) console.log(c.green(line));
    else if (line.startsWith("-")) console.log(c.red(line));
    else console.log(c.dim(line));
  }
}

// src/agent/agent.ts
var SYSTEM = `You are BroCodeX, an AI coding agent working inside a sandboxed copy of the user's project.
For general questions, answer directly without tools. For tasks that change the project, use tools.

Working method:
1. Call list_dir to see what exists. Read a file before you edit it.
2. For a new project, decide the file structure in one sentence, then create the files with write_file.
3. After writing, verify your work: list_dir to confirm the files exist, node --check on any .js file, and grep to confirm every file you link (css, js, images) actually exists.
4. Finish with a short summary: what you built and which file to open.
5. To change an existing file, the most reliable way is: read_file, then write_file with overwrite=true containing the complete updated file. Use apply_patch only for tiny edits to very large files, and never use the '*** Begin Patch' format.
Do not ask unnecessary questions; make sensible choices and mention them.

When building websites:
- Make plain static sites: index.html as the entry point, plus css/style.css and js/main.js when useful. For apps that need a framework, use install_packages first, then run_command with pnpm run build.
- Use semantic HTML, a viewport meta tag, responsive CSS (flexbox or grid, a mobile breakpoint), good contrast, alt text on images and labels on form fields.
- Use relative links only. Write complete, working files with real content, not placeholders.`;
var MAX_TOOL_ROUNDS = 40;
var Agent = class {
  constructor(provider, tools = TOOLS, systemPrompt = SYSTEM, approveTool = async () => false) {
    this.provider = provider;
    this.tools = tools;
    this.systemPrompt = systemPrompt;
    this.approveTool = approveTool;
    this.history.push({
      role: "system",
      content: this.systemPrompt
    });
  }
  provider;
  tools;
  systemPrompt;
  approveTool;
  history = [];
  async run(userText, mode = "chat") {
    this.history.push({
      role: "user",
      content: userText
    });
    for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {
      const context = compactContext(this.history, {
        maxTokens: 16e3,
        keepRecentObservations: 4
      });
      if (context.wasCompacted) {
        console.log(
          `
[context] ${context.originalTokens} \u2192 ${context.compactedTokens} tokens | ${context.observationsMasked} observations masked
`
        );
      }
      const availableTools = mode === "agent" ? this.tools : [];
      startSpinner(mode === "agent" ? "Working" : "Thinking");
      let response;
      let spinnerActive = true;
      try {
        for await (const event of this.provider.stream(
          context.messages,
          availableTools
        )) {
          if (event.type === "text_delta") {
            if (spinnerActive) {
              stopSpinner();
              spinnerActive = false;
            }
            process.stdout.write(event.delta);
          }
          if (event.type === "done") {
            response = event.response;
          }
        }
      } finally {
        if (spinnerActive) {
          stopSpinner();
        }
      }
      if (!response) {
        throw new Error("Provider stream ended without a response");
      }
      if (response.content && response.toolCalls.length > 0) {
        process.stdout.write("\n");
      }
      this.history.push({
        role: "assistant",
        content: response.content ?? "",
        toolCalls: mode === "agent" ? response.toolCalls : []
      });
      if (response.toolCalls.length === 0) {
        process.stdout.write("\n");
        return;
      }
      for (const call of response.toolCalls) {
        toolCall(call.name, call.input);
        const requiresApproval = call.name === "run_command" || call.name === "apply_patch";
        let result;
        if (requiresApproval) {
          const approved = await this.approveTool(call.name, call.input);
          if (!approved) {
            result = "TOOL_ERROR: User denied this tool call.";
          } else {
            result = await runTool(call.name, call.input);
          }
        } else {
          result = await runTool(call.name, call.input);
        }
        toolResult(result);
        this.history.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: result
        });
      }
    }
    throw new Error("Maximum tool-calling rounds exceeded");
  }
  clearHistory() {
    this.history = [
      {
        role: "system",
        content: this.systemPrompt
      }
    ];
  }
};

// src/providers/gemini.ts
import { GoogleGenAI, Type } from "@google/genai";
function normalizeFinishReason(reason) {
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "content_filter";
    default:
      return "unknown";
  }
}
function mergeArgs(target, incoming) {
  for (const [key, value] of Object.entries(incoming)) {
    const existing = target[key];
    if (existing && typeof existing === "object" && !Array.isArray(existing) && value && typeof value === "object" && !Array.isArray(value)) {
      target[key] = mergeArgs(
        existing,
        value
      );
    } else {
      target[key] = value;
    }
  }
  return target;
}
function toGeminiSchema(schema) {
  const typeMap = {
    OBJECT: Type.OBJECT,
    STRING: Type.STRING,
    NUMBER: Type.NUMBER,
    INTEGER: Type.INTEGER,
    BOOLEAN: Type.BOOLEAN,
    ARRAY: Type.ARRAY
  };
  const type = String(schema.type ?? "OBJECT");
  const properties = schema.properties;
  const items = schema.items;
  return {
    type: typeMap[type] ?? Type.OBJECT,
    ...typeof schema.description === "string" ? { description: schema.description } : {},
    ...properties ? {
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [
          key,
          toGeminiSchema(value)
        ])
      )
    } : {},
    ...Array.isArray(schema.required) ? { required: schema.required } : {},
    ...items ? { items: toGeminiSchema(items) } : {},
    ...Array.isArray(schema.enum) ? { enum: schema.enum } : {}
  };
}
function toGeminiTools(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: toGeminiSchema(tool.parameters)
  }));
}
function toGeminiMessages(messages) {
  const contents = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "system") {
      continue;
    }
    if (message.role === "user") {
      contents.push({
        role: "user",
        parts: [{ text: message.content }]
      });
      continue;
    }
    if (message.role === "assistant") {
      const parts2 = [];
      if (message.content) {
        parts2.push({ text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        const geminiMetadata = call.providerMetadata?.gemini;
        parts2.push({
          functionCall: {
            ...call.id ? { id: call.id } : {},
            name: call.name,
            args: call.input
          },
          ...geminiMetadata?.thoughtSignature ? { thoughtSignature: geminiMetadata.thoughtSignature } : {}
        });
      }
      contents.push({
        role: "model",
        parts: parts2
      });
      continue;
    }
    const parts = [];
    while (i < messages.length && messages[i].role === "tool") {
      const toolMessage = messages[i];
      if (toolMessage.role !== "tool") break;
      parts.push({
        functionResponse: {
          ...toolMessage.toolCallId ? { id: toolMessage.toolCallId } : {},
          name: toolMessage.toolName,
          response: {
            result: toolMessage.content
          }
        }
      });
      i++;
    }
    i--;
    contents.push({
      role: "user",
      parts
    });
  }
  return contents;
}
var GeminiProvider = class {
  client;
  model;
  constructor(apiKey, model) {
    this.client = new GoogleGenAI({ apiKey });
    this.model = model;
  }
  async *stream(messages, tools) {
    const systemInstruction = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
    const contents = toGeminiMessages(messages);
    const functionDeclarations = toGeminiTools(tools);
    const stream = await this.client.models.generateContentStream({
      model: this.model,
      contents,
      config: {
        systemInstruction: systemInstruction || void 0,
        maxOutputTokens: 2048,
        tools: functionDeclarations.length ? [{ functionDeclarations }] : void 0
      }
    });
    let content = "";
    let finishReason = "unknown";
    const toolCalls = /* @__PURE__ */ new Map();
    for await (const chunk of stream) {
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;
      const parts = candidate.content?.parts ?? [];
      for (const part of parts) {
        if (part.text) {
          content += part.text;
          yield {
            type: "text_delta",
            delta: part.text
          };
        }
      }
      const functionParts = parts.filter(
        (part) => part.functionCall?.name
      );
      for (let i = 0; i < functionParts.length; i++) {
        const part = functionParts[i];
        const call = part.functionCall;
        let existing = toolCalls.get(i);
        if (!existing) {
          existing = {
            name: call.name,
            args: {}
          };
          toolCalls.set(i, existing);
        }
        if (call.id) {
          existing.id = call.id;
        }
        if (call.args) {
          mergeArgs(
            existing.args,
            call.args
          );
        }
        if (part.thoughtSignature) {
          existing.thoughtSignature = part.thoughtSignature;
        }
      }
      if (candidate.finishReason) {
        finishReason = normalizeFinishReason(
          String(candidate.finishReason)
        );
      }
    }
    const completedToolCalls = Array.from(toolCalls.values()).map((call) => ({
      ...call.id ? { id: call.id } : {},
      name: call.name,
      input: call.args,
      providerMetadata: {
        gemini: {
          ...call.thoughtSignature ? {
            thoughtSignature: call.thoughtSignature
          } : {}
        }
      }
    }));
    yield {
      type: "done",
      response: {
        content: content || void 0,
        toolCalls: completedToolCalls,
        finishReason
      }
    };
  }
};

// src/providers/openai.ts
import OpenAI from "openai";
function normalizeSchema(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeSchema);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        key === "type" && typeof nested === "string" ? nested.toLowerCase() : normalizeSchema(nested)
      ])
    );
  }
  return value;
}
function toOpenAITools(tools) {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normalizeSchema(
        tool.parameters
      )
    }
  }));
}
function toOpenAIMessages(messages) {
  const result = [];
  const pendingIds = /* @__PURE__ */ new Map();
  let fallbackId = 0;
  for (const message of messages) {
    if (message.role === "system") {
      result.push({
        role: "system",
        content: message.content
      });
      continue;
    }
    if (message.role === "user") {
      result.push({
        role: "user",
        content: message.content
      });
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = (message.toolCalls ?? []).map((call) => {
        const id = call.id ?? `brocodex_call_${fallbackId++}`;
        if (!call.id) {
          const queue = pendingIds.get(call.name) ?? [];
          queue.push(id);
          pendingIds.set(call.name, queue);
        }
        return {
          id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.input)
          }
        };
      });
      result.push({
        role: "assistant",
        content: message.content || null,
        ...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
      });
      continue;
    }
    if (message.role === "tool") {
      const id = message.toolCallId ?? pendingIds.get(message.toolName)?.shift();
      if (!id) {
        throw new Error(
          `Missing tool call ID for ${message.toolName}`
        );
      }
      result.push({
        role: "tool",
        tool_call_id: id,
        content: message.content
      });
    }
  }
  return result;
}
function normalizeFinishReason2(reason) {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "unknown";
  }
}
function parseArguments(argumentsString) {
  const parsed = JSON.parse(argumentsString);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("OpenAI returned invalid tool arguments");
  }
  return parsed;
}
var OpenAIProvider = class {
  client;
  model;
  constructor(apiKey, model, baseURL) {
    this.client = new OpenAI({
      apiKey,
      ...baseURL ? { baseURL } : {}
    });
    this.model = model;
  }
  async *stream(messages, tools) {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages: toOpenAIMessages(messages),
      max_completion_tokens: 2048,
      stream: true,
      ...tools.length > 0 ? {
        tools: toOpenAITools(tools),
        tool_choice: "auto"
      } : {
        tool_choice: "none"
      }
    });
    let content = "";
    let finishReason = "unknown";
    const toolCalls = /* @__PURE__ */ new Map();
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (delta.content) {
        content += delta.content;
        yield {
          type: "text_delta",
          delta: delta.content
        };
      }
      for (const toolDelta of delta.tool_calls ?? []) {
        const index = toolDelta.index;
        let call = toolCalls.get(index);
        if (!call) {
          call = {
            name: "",
            arguments: ""
          };
          toolCalls.set(index, call);
        }
        if (toolDelta.id) {
          call.id = toolDelta.id;
        }
        if (toolDelta.function?.name) {
          call.name += toolDelta.function.name;
        }
        if (toolDelta.function?.arguments) {
          call.arguments += toolDelta.function.arguments;
        }
      }
      if (choice.finish_reason) {
        finishReason = normalizeFinishReason2(
          choice.finish_reason
        );
      }
    }
    const completedToolCalls = Array.from(toolCalls.values()).map((call) => ({
      id: call.id,
      name: call.name,
      input: parseArguments(call.arguments)
    }));
    yield {
      type: "done",
      response: {
        content: content || void 0,
        toolCalls: completedToolCalls,
        finishReason
      }
    };
  }
};

// src/providers/groq.ts
import Groq from "groq-sdk";
function normalizeSchema2(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeSchema2);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        key === "type" && typeof nested === "string" ? nested.toLowerCase() : normalizeSchema2(nested)
      ])
    );
  }
  return value;
}
function toGroqTools(tools) {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normalizeSchema2(
        tool.parameters
      )
    }
  }));
}
function toGroqMessages(messages) {
  const result = [];
  const pendingIds = /* @__PURE__ */ new Map();
  let fallbackId = 0;
  for (const message of messages) {
    if (message.role === "system") {
      result.push({
        role: "system",
        content: message.content
      });
      continue;
    }
    if (message.role === "user") {
      result.push({
        role: "user",
        content: message.content
      });
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = (message.toolCalls ?? []).map((call) => {
        const id = call.id ?? `brocodex_call_${fallbackId++}`;
        if (!call.id) {
          const queue = pendingIds.get(call.name) ?? [];
          queue.push(id);
          pendingIds.set(call.name, queue);
        }
        return {
          id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.input)
          }
        };
      });
      result.push({
        role: "assistant",
        content: message.content || null,
        ...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
      });
      continue;
    }
    if (message.role === "tool") {
      const id = message.toolCallId ?? pendingIds.get(message.toolName)?.shift();
      if (!id) {
        throw new Error(
          `Missing tool call ID for ${message.toolName}`
        );
      }
      result.push({
        role: "tool",
        tool_call_id: id,
        content: message.content
      });
    }
  }
  return result;
}
function normalizeFinishReason3(reason) {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "unknown";
  }
}
function parseArguments2(argumentsString) {
  const parsed = JSON.parse(argumentsString);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Groq returned invalid tool arguments");
  }
  return parsed;
}
var GroqProvider = class {
  client;
  model;
  constructor(apiKey, model) {
    this.client = new Groq({ apiKey });
    this.model = model;
  }
  async *stream(messages, tools) {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages: toGroqMessages(messages),
      max_completion_tokens: 2048,
      stream: true,
      ...tools.length > 0 ? {
        tools: toGroqTools(tools),
        tool_choice: "auto"
      } : {
        tool_choice: "none"
      }
    });
    let content = "";
    let finishReason = "unknown";
    const toolCalls = /* @__PURE__ */ new Map();
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (delta.content) {
        content += delta.content;
        yield {
          type: "text_delta",
          delta: delta.content
        };
      }
      for (const toolDelta of delta.tool_calls ?? []) {
        const index = toolDelta.index;
        let call = toolCalls.get(index);
        if (!call) {
          call = {
            name: "",
            arguments: ""
          };
          toolCalls.set(index, call);
        }
        if (toolDelta.id) {
          call.id = toolDelta.id;
        }
        if (toolDelta.function?.name) {
          call.name += toolDelta.function.name;
        }
        if (toolDelta.function?.arguments) {
          call.arguments += toolDelta.function.arguments;
        }
      }
      if (choice.finish_reason) {
        finishReason = normalizeFinishReason3(
          choice.finish_reason
        );
      }
    }
    const completedToolCalls = Array.from(toolCalls.values()).map((call) => ({
      id: call.id,
      name: call.name,
      input: parseArguments2(call.arguments)
    }));
    yield {
      type: "done",
      response: {
        content: content || void 0,
        toolCalls: completedToolCalls,
        finishReason
      }
    };
  }
};

// src/providers/openrouter.ts
var OpenRouterProvider = class extends OpenAIProvider {
  constructor(apiKey, model) {
    super(
      apiKey,
      model,
      "https://openrouter.ai/api/v1"
    );
  }
};

// src/providers/factory.ts
function createProvider(config) {
  switch (config.provider) {
    case "gemini":
      return new GeminiProvider(config.apiKey, config.model);
    case "openai":
      return new OpenAIProvider(config.apiKey, config.model);
    case "groq":
      return new GroqProvider(config.apiKey, config.model);
    case "openrouter":
      return new OpenRouterProvider(config.apiKey, config.model);
    default:
      throw new Error(`Unsupported provider: ${String(config.provider)}`);
  }
}

// src/config.ts
import fs4 from "node:fs";
import os from "node:os";
import path4 from "node:path";
var PROVIDERS = [
  {
    id: "gemini",
    label: "Google Gemini",
    keyUrl: "https://aistudio.google.com/apikey",
    modelExample: "gemini-2.5-flash"
  },
  {
    id: "openai",
    label: "OpenAI",
    keyUrl: "https://platform.openai.com/api-keys",
    modelExample: "gpt-4o-mini"
  },
  {
    id: "groq",
    label: "Groq",
    keyUrl: "https://console.groq.com/keys",
    modelExample: "llama-3.3-70b-versatile"
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyUrl: "https://openrouter.ai/keys",
    modelExample: "vendor/model-name (copy it from openrouter.ai/models)"
  }
];
var providerInfo = (id) => PROVIDERS.find((p) => p.id === id);
function configFilePath() {
  const dir = process.env.BROCODEX_CONFIG_DIR ?? path4.join(os.homedir(), ".brocodex");
  return path4.join(dir, "config.json");
}
function maskKey(key) {
  return key.length <= 8 ? "\u2022\u2022\u2022\u2022" : `\u2022\u2022\u2022\u2022${key.slice(-4)}`;
}
function loadSavedConfig() {
  try {
    const raw = JSON.parse(fs4.readFileSync(configFilePath(), "utf8"));
    if (raw && providerInfo(String(raw.provider)) && typeof raw.apiKey === "string" && raw.apiKey && typeof raw.model === "string" && raw.model) {
      return { provider: raw.provider, apiKey: raw.apiKey, model: raw.model };
    }
  } catch {
  }
  return null;
}
function loadConfig() {
  const saved = loadSavedConfig();
  return saved ? { config: saved, source: "saved" } : null;
}
function saveConfig(config) {
  const file = configFilePath();
  fs4.mkdirSync(path4.dirname(file), { recursive: true, mode: 448 });
  fs4.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 384 });
  try {
    fs4.chmodSync(file, 384);
  } catch {
  }
  return file;
}

// src/wizard.ts
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
var WizardCancelled = class extends Error {
};
var TEST_TIMEOUT_MS = 3e4;
async function ask(question) {
  const rl = readline.createInterface({ input, output });
  const abort = new AbortController();
  rl.once("SIGINT", () => abort.abort());
  try {
    return (await rl.question(question, { signal: abort.signal })).trim();
  } catch (err) {
    if (abort.signal.aborted) throw new WizardCancelled();
    throw err;
  } finally {
    rl.close();
  }
}
function askSecret(question) {
  return new Promise((resolve2, reject4) => {
    let buf = "";
    output.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.resume();
    const finish = (err) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (err) reject4(err);
      else resolve2(buf.trim());
    };
    const onData = (chunk) => {
      if (chunk.startsWith("\x1B")) return;
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "" || ch === "") return finish(new WizardCancelled());
        if (ch === "\x7F" || ch === "\b") {
          if (buf) {
            buf = buf.slice(0, -1);
            output.write("\b \b");
          }
          continue;
        }
        if (ch < " ") continue;
        buf += ch;
        output.write("\u2022");
      }
    };
    input.on("data", onData);
  });
}
async function chooseProvider(current) {
  console.log(c.bold("\n1) Provider"));
  PROVIDERS.forEach((p, i) => {
    const mark = p.id === current ? c.dim("  (current)") : "";
    console.log(`  ${c.cyan(String(i + 1))}  ${p.label}${mark}`);
  });
  const defaultIndex = PROVIDERS.findIndex((p) => p.id === current);
  const hint = defaultIndex >= 0 ? c.dim(` [${defaultIndex + 1}]`) : "";
  while (true) {
    const answer = (await ask(`Choose 1-${PROVIDERS.length}${hint}: `)).toLowerCase();
    if (!answer && defaultIndex >= 0) return PROVIDERS[defaultIndex];
    const byNumber = PROVIDERS[Number(answer) - 1];
    const byName = PROVIDERS.find(
      (p) => p.id === answer || p.label.toLowerCase() === answer
    );
    const picked = byNumber ?? byName;
    if (picked) return picked;
    warn(`Enter a number from 1 to ${PROVIDERS.length}.`);
  }
}
async function promptKey(provider, existing) {
  console.log(c.bold(`
2) ${provider.label} API key`));
  console.log(c.dim(`  Create one at ${provider.keyUrl}`));
  console.log(c.dim("  Your typing is hidden. Paste it and press Enter."));
  const keep = existing ? c.dim(` (Enter keeps ${maskKey(existing)})`) : "";
  while (true) {
    const key = (await askSecret(`API key${keep}: `)).replace(/^["']+|["']+$/g, "");
    if (!key && existing) return existing;
    if (!key) {
      warn("The API key can't be empty.");
      continue;
    }
    if (/\s/.test(key)) {
      warn("That contains spaces. Paste just the key.");
      continue;
    }
    success(`Key received ${c.dim(`(ends in ${key.slice(-4)})`)}`);
    return key;
  }
}
async function promptModel(provider, existing) {
  console.log(c.bold("\n3) Model ID"));
  console.log(c.dim("  Type the exact id your provider lists, character for character."));
  console.log(c.dim(`  Format example: ${provider.modelExample}`));
  const keep = existing ? c.dim(` [${existing}]`) : "";
  while (true) {
    const model = (await ask(`Model ID${keep}: `)).replace(/^["']+|["']+$/g, "");
    if (!model && existing) return existing;
    if (!model) {
      warn("The model id can't be empty.");
      continue;
    }
    if (/\s/.test(model)) {
      warn("Model ids don't contain spaces. Check what you typed.");
      continue;
    }
    return model;
  }
}
async function testConnection(config) {
  startSpinner("Testing connection");
  let timer2;
  try {
    const provider = createProvider(config);
    const request = (async () => {
      for await (const event of provider.stream(
        [{ role: "user", content: "Reply with the single word: ok" }],
        []
      )) {
        if (event.type === "text_delta" || event.type === "done") break;
      }
    })();
    request.catch(() => {
    });
    const timeout = new Promise((_, reject4) => {
      timer2 = setTimeout(
        () => reject4(new Error(`No response after ${TEST_TIMEOUT_MS / 1e3}s`)),
        TEST_TIMEOUT_MS
      );
    });
    await Promise.race([request, timeout]);
    return { ok: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    return { ok: false, message: raw.split(config.apiKey).join("\u2022\u2022\u2022\u2022") };
  } finally {
    clearTimeout(timer2);
    stopSpinner();
  }
}
function save(config) {
  const file = saveConfig(config);
  const label = providerInfo(config.provider)?.label ?? config.provider;
  success(`Saved ${label} / ${config.model}`);
  info(`  ${file}`);
}
async function runSetupWizard(existing) {
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      "Setup needs an interactive terminal. Run `brocodex --setup` in a normal terminal."
    );
  }
  console.log(`
${c.bold(c.cyan("BroCodeX setup"))}`);
  console.log(c.dim("  Pick a provider, paste your API key and enter the model id. Ctrl+C cancels."));
  let draft = existing ? { ...existing } : {};
  try {
    while (true) {
      const provider = await chooseProvider(draft.provider);
      const same = draft.provider === provider.id;
      const apiKey = await promptKey(provider, same ? draft.apiKey : void 0);
      const model = await promptModel(provider, same ? draft.model : void 0);
      const config = { provider: provider.id, apiKey, model };
      draft = config;
      const result = await testConnection(config);
      if (result.ok) {
        success("Connection works.");
        save(config);
        console.log("");
        return config;
      }
      error(`Test failed: ${result.message}`);
      while (true) {
        const choice = (await ask("[r]etry, [s]ave anyway, or [c]ancel? ")).toLowerCase();
        if (choice.startsWith("s")) {
          save(config);
          console.log("");
          return config;
        }
        if (choice.startsWith("c")) throw new WizardCancelled();
        if (choice.startsWith("r")) break;
      }
    }
  } catch (err) {
    if (err instanceof WizardCancelled) {
      console.log("");
      info("Setup cancelled. Nothing was changed.\n");
      return null;
    }
    throw err;
  }
}

// src/docker-setup.ts
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import readline2 from "node:readline/promises";
import { stdin as input2, stdout as output2 } from "node:process";

// src/sandbox/docker-client.ts
import { execFile } from "node:child_process";
function docker(args, timeoutMs = 12e4) {
  return new Promise((resolve2) => {
    execFile(
      "docker",
      args,
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const e = err;
        resolve2({
          exitCode: e ? typeof e.code === "number" ? e.code : 1 : 0,
          stdout,
          stderr,
          timedOut: !!e?.killed
        });
      }
    );
  });
}

// src/docker-setup.ts
var SANDBOX_IMAGE = "agent-sandbox";
var DOCKERFILE = fileURLToPath(new URL("../Dockerfile", import.meta.url));
async function confirm(question) {
  const rl = readline2.createInterface({ input: input2, output: output2 });
  const abort = new AbortController();
  rl.once("SIGINT", () => abort.abort());
  try {
    const answer = (await rl.question(question, { signal: abort.signal })).trim().toLowerCase();
    return answer === "" || answer.startsWith("y");
  } catch {
    return false;
  } finally {
    rl.close();
  }
}
function buildImage() {
  if (!existsSync(DOCKERFILE)) {
    throw new Error(`Dockerfile not found at ${DOCKERFILE}`);
  }
  const context = mkdtempSync(join(tmpdir(), "brocodex-image-"));
  try {
    copyFileSync(DOCKERFILE, join(context, "Dockerfile"));
    const result = spawnSync("docker", ["build", "-t", SANDBOX_IMAGE, context], {
      stdio: "inherit"
    });
    if (result.status !== 0) {
      throw new Error("Building the sandbox image failed (see the Docker output above).");
    }
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}
async function prepareSandbox(opts = {}) {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    throw new Error(
      "git is required (BroCodeX uses it to work out what the agent changed). Install git and try again."
    );
  }
  const info2 = await docker(["info", "--format", "{{.ServerVersion}}"], 15e3);
  if (info2.exitCode !== 0) {
    if (info2.exitCode !== 0) {
      const reason = info2.stderr.trim();
      const hint = /permission denied/i.test(reason) ? "Your user isn't allowed to use Docker. Run `sudo usermod -aG docker $USER`, then log out and back in (or run `newgrp docker`)." : "Install Docker and make sure it is running (on macOS/Windows, start Docker Desktop).";
      throw new Error(
        `Docker isn't available. ${hint}${reason ? `

Docker said: ${reason}` : ""}`
      );
    }
  }
  const present = (await docker(["image", "inspect", SANDBOX_IMAGE], 15e3)).exitCode === 0;
  if (present && !opts.rebuild) return;
  if (!opts.rebuild) {
    if (!input2.isTTY) {
      throw new Error(
        `Sandbox image "${SANDBOX_IMAGE}" not found. Run \`brocodex --rebuild-image\` once to create it.`
      );
    }
    info(`
First run: the sandbox image "${SANDBOX_IMAGE}" doesn't exist yet.`);
    info("Building it takes a minute or two and only happens once.");
    if (!await confirm(`${c.bold("Build it now?")} ${c.dim("[Y/n]")} `)) {
      throw new Error("Can't continue without the sandbox image.");
    }
  }
  info(`Building ${SANDBOX_IMAGE}\u2026
`);
  buildImage();
  success("Sandbox image ready.\n");
}

// src/sandbox/sandbox-manager.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import { cpSync, mkdtempSync as mkdtempSync2, rmSync as rmSync2, appendFileSync } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { basename, join as join2, resolve } from "node:path";
import { randomUUID as randomUUID2 } from "node:crypto";
var git = (args, cwd, input4) => execFileSync2(
  "git",
  ["-c", "user.name=agent", "-c", "user.email=agent@local", ...args],
  { cwd, input: input4, maxBuffer: 50 * 1024 * 1024, stdio: "pipe" }
  // pipe stderr so git's hints don't leak into the terminal
).toString();
var SKIP = [".git", "node_modules", ".env", ".env.local", ".env.production", ".env.development", ".env.test"];
var SandboxManager = class {
  projectPath;
  image;
  network;
  tempDir = "";
  container = `agent-${randomUUID2().slice(0, 8)}`;
  constructor(opts) {
    this.projectPath = resolve(opts.projectPath);
    this.image = opts.image ?? "agent-sandbox";
    this.network = opts.network ?? false;
  }
  /** Folder on your computer that holds the agent's temporary copy */
  get workDir() {
    return this.tempDir;
  }
  /** 1. Copy project to a temp folder and start the container on it */
  async start() {
    this.tempDir = mkdtempSync2(join2(tmpdir2(), "agent-"));
    cpSync(this.projectPath, this.tempDir, {
      recursive: true,
      filter: (src) => !SKIP.includes(basename(src))
    });
    git(["init"], this.tempDir);
    appendFileSync(join2(this.tempDir, ".git", "info", "exclude"), "node_modules\n");
    git(["add", "-A"], this.tempDir);
    git(["commit", "-m", "baseline", "--allow-empty"], this.tempDir);
    const args = [
      "run",
      "-d",
      "--rm",
      "--name",
      this.container,
      "--memory=2g",
      "--cpus=2",
      "--pids-limit=256",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "-e",
      "HOME=/tmp",
      "-v",
      `${this.tempDir}:/workspace`
    ];
    if (process.platform === "linux" && process.getuid) {
      args.push("--user", `${process.getuid()}:${process.getgid()}`);
    }
    args.push(this.image, "sleep", "infinity");
    const r = await docker(args);
    if (r.exitCode !== 0) {
      rmSync2(this.tempDir, { recursive: true, force: true });
      throw new Error(
        `Failed to start container (is Docker running? try "brocodex --rebuild-image")
${r.stderr}`
      );
    }
    if (!this.network) {
      await docker(["network", "disconnect", "bridge", this.container]);
    }
  }
  /** 2a. Run a shell command inside the box */
  async exec(command, timeoutSec = 60) {
    return docker(
      [
        "exec",
        "-w",
        "/workspace",
        this.container,
        "timeout",
        "-s",
        "KILL",
        String(timeoutSec),
        "bash",
        "-lc",
        command
      ],
      (timeoutSec + 10) * 1e3
    );
  }
  /** 2b. Run a program with arguments directly (no shell) */
  async execArgs(executable, args, timeoutSec = 60) {
    return docker(
      [
        "exec",
        "-w",
        "/workspace",
        this.container,
        "timeout",
        "-s",
        "KILL",
        String(timeoutSec),
        executable,
        ...args
      ],
      (timeoutSec + 10) * 1e3
    );
  }
  /** 3. Get everything the agent changed, as a patch */
  getDiff() {
    git(["add", "-A"], this.tempDir);
    return git(["diff", "--cached", "--binary"], this.tempDir);
  }
  /** 4. Apply the agent's changes to the REAL project */
  applyToOriginal() {
    const patch = this.getDiff();
    if (!patch.trim()) return;
    git(["apply", "-"], this.projectPath, patch);
  }
  /** 5. Delete the container and the temp folder */
  async destroy() {
    await docker(["rm", "-f", this.container]);
    if (this.tempDir) rmSync2(this.tempDir, { recursive: true, force: true });
  }
  /** 6. Run a command with internet, then cut the internet again */
  async execWithNetwork(executable, args, timeoutSec = 180) {
    const c2 = await docker(["network", "connect", "bridge", this.container]);
    if (c2.exitCode !== 0) return c2;
    try {
      return await this.execArgs(executable, args, timeoutSec);
    } finally {
      await docker(["network", "disconnect", "bridge", this.container]);
    }
  }
};

// src/index.ts
var VERSION = true ? "0.1.0" : "dev";
function usage() {
  console.log(`
${c.bold("brocodex")} ${c.dim(`v${VERSION}`)} ${c.dim("\xB7 sandboxed AI coding agent")}

${c.bold("Usage")}
  brocodex                 start in the current folder
  brocodex --setup         choose provider, API key and model id
  brocodex --rebuild-image rebuild the Docker sandbox image, then exit
  brocodex --version       print the version
  brocodex --help          show this help
`);
}
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2"
};
function startPreview(root2) {
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      let file = path5.join(root2, urlPath);
      if (file !== root2 && !file.startsWith(root2 + path5.sep)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (fs5.existsSync(file) && fs5.statSync(file).isDirectory()) {
        file = path5.join(file, "index.html");
      }
      fs5.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": MIME[path5.extname(file).toLowerCase()] ?? "application/octet-stream"
        });
        res.end(data);
      });
    } catch {
      res.writeHead(400).end("Bad request");
    }
  });
  server.listen(0, "127.0.0.1");
  return server;
}
async function main() {
  const flags = process.argv.slice(2);
  if (flags.includes("--version") || flags.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (flags.includes("--help") || flags.includes("-h")) {
    usage();
    return;
  }
  if (flags.includes("--rebuild-image")) {
    await prepareSandbox({ rebuild: true });
    return;
  }
  let config;
  if (flags.includes("--setup")) {
    const result = await runSetupWizard(loadSavedConfig() ?? loadConfig()?.config);
    if (!result) return;
    config = result;
  } else {
    const found = loadConfig();
    if (found) {
      config = found.config;
    } else if (process.stdin.isTTY) {
      info("No API key configured yet. Let's set one up.");
      const result = await runSetupWizard();
      if (!result) return;
      config = result;
    } else {
      throw new Error(
        "No API key configured. Run `brocodex --setup`."
      );
    }
  }
  const providerLabel = () => providerInfo(config.provider)?.label ?? config.provider;
  const makeAgent = () => new Agent(createProvider(config), void 0, void 0, async () => true);
  await prepareSandbox();
  const sandbox2 = new SandboxManager({ projectPath: process.cwd() });
  await sandbox2.start();
  useSandbox(sandbox2);
  let rl = readline3.createInterface({ input: input3, output: output3 });
  let agent = makeAgent();
  let mode = "chat";
  let preview = null;
  banner({ provider: config.provider, model: config.model, cwd: process.cwd() });
  try {
    while (true) {
      const line = (await rl.question(prompt(mode))).trim();
      if (line === "/exit") break;
      if (!line) continue;
      if (line === "/chat") {
        mode = "chat";
        console.log("Switched to chat mode.\n");
        continue;
      }
      if (line === "/setup") {
        rl.close();
        let updated = null;
        try {
          updated = await runSetupWizard(config);
        } catch (error2) {
          error(error2 instanceof Error ? error2.message : String(error2));
        }
        rl = readline3.createInterface({ input: input3, output: output3 });
        if (updated) {
          config = updated;
          agent = makeAgent();
          success(`Now using ${providerLabel()} / ${config.model}`);
          info("Conversation history was reset.\n");
        }
        continue;
      }
      if (line === "/help") {
        help();
        continue;
      }
      if (line === "/agent") {
        mode = "agent";
        console.log("Switched to agent mode.\n");
        continue;
      }
      if (line === "/preview") {
        if (!preview) {
          preview = startPreview(sandbox2.workDir);
          await new Promise((r) => preview.once("listening", () => r()));
        }
        const { port } = preview.address();
        console.log(`Open in your browser: http://localhost:${port}
`);
        continue;
      }
      try {
        await agent.run(line, mode);
      } catch (error2) {
        error(error2 instanceof Error ? error2.message : String(error2));
      }
    }
  } finally {
    try {
      const diff = sandbox2.getDiff();
      if (diff.trim()) {
        const s = summarizeDiff(diff);
        console.log("");
        printDiff(diff);
        console.log(
          `
${c.bold(`${s.files} file(s) changed`)} ${c.green(`+${s.added}`)} ${c.red(`-${s.removed}`)}`
        );
        const answer = await rl.question(
          `${c.bold("Apply to your real project?")} ${c.dim("[y/N]")} `
        );
        if (answer.trim().toLowerCase() === "y") {
          sandbox2.applyToOriginal();
          success("Applied to your project.");
        } else {
          info("Discarded. Nothing was changed.");
        }
      } else {
        info("No changes.");
      }
    } catch (error2) {
      console.error(
        "\n[could not apply changes]",
        error2 instanceof Error ? error2.message : error2
      );
    }
    preview?.closeAllConnections();
    preview?.close();
    await sandbox2.destroy();
    rl.close();
  }
}
main().catch((error2) => {
  if (process.env.BROCODEX_DEBUG) console.error(error2);
  else error(error2 instanceof Error ? error2.message : String(error2));
  process.exitCode = 1;
});
