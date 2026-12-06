// Terminal UI helpers: colors, spinner, tool summaries, colored diffs.
// No dependencies. Colors turn off automatically when output is piped
// or when the NO_COLOR environment variable is set.

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const wrap = (open: number, close: number) => (s: string) =>
  useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s;

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};

// ---------- spinner ----------

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
let timer: ReturnType<typeof setInterval> | null = null;

export function startSpinner(label = "Thinking"): void {
  if (!process.stdout.isTTY || timer) return;
  let i = 0;
  const started = Date.now();
  process.stdout.write("\x1b[?25l"); // hide cursor
  timer = setInterval(() => {
    const secs = Math.floor((Date.now() - started) / 1000);
    process.stdout.write(
      `\r${c.cyan(FRAMES[i++ % FRAMES.length])} ${c.dim(`${label}… ${secs}s`)}\x1b[K`,
    );
  }, 80);
}

export function stopSpinner(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  process.stdout.write("\r\x1b[K\x1b[?25h"); // clear line, show cursor
}

// Never leave the cursor hidden if the program exits mid-spinner
process.on("exit", () => {
  if (process.stdout.isTTY) process.stdout.write("\x1b[?25h");
});

// ---------- screens ----------

export function banner(info: { provider: string; model: string; cwd: string }): void {
  console.log(`\n${c.bold(c.cyan("BroCodeX"))} ${c.dim("· sandboxed AI coding agent")}`);
  console.log(c.dim(`  ${info.provider} / ${info.model}`));
  console.log(c.dim(`  ${info.cwd}`));
  console.log(c.dim("  Type /help for commands\n"));
}

export function help(): void {
  const rows: [string, string][] = [
    ["/chat", "talk only, no file access"],
    ["/agent", "let BroCodeX read, write and run commands in the sandbox"],
    ["/preview", "serve the sandbox copy on http://localhost"],
    ["/setup", "change provider, API key or model id"],
    ["/help", "show this list"],
    ["/exit", "review the changes, then apply or discard them"],
  ];
  console.log("");
  for (const [cmd, text] of rows) {
    console.log(`  ${c.cyan(cmd.padEnd(10))} ${c.dim(text)}`);
  }
  console.log("");
}

export function prompt(mode: "chat" | "agent"): string {
  const label = mode === "agent" ? c.magenta("agent") : c.cyan("chat");
  return `${label} ${c.dim("❯")} `;
}

// ---------- messages ----------

export const info = (msg: string) => console.log(c.dim(msg));
export const success = (msg: string) => console.log(`${c.green("✓")} ${msg}`);
export const warn = (msg: string) => console.log(`${c.yellow("!")} ${msg}`);
export const error = (msg: string) => console.error(`${c.red("✗")} ${c.red(msg)}`);

// ---------- tool calls ----------

function summarize(name: string, input: Record<string, unknown>): string {
  const s = (v: unknown) => String(v ?? "");
  switch (name) {
    case "read_file":
    case "list_dir":
      return s(input.path || ".");
    case "write_file": {
      const len = s(input.content).length;
      return `${s(input.path)} ${c.gray(`(${len} chars${input.overwrite ? ", overwrite" : ""})`)}`;
    }
    case "run_command": {
      const args = Array.isArray(input.args) ? input.args.map(s) : [];
      return [s(input.executable), ...args].join(" ");
    }
    case "install_packages": {
      const pk = Array.isArray(input.packages) ? input.packages.map(s) : [];
      return pk.length ? pk.join(" ") : "(from package.json)";
    }
    case "apply_patch": {
      const m = s(input.diff).match(/^\+\+\+ b\/(.+)$/m);
      return m?.[1] ?? "patch";
    }
    default:
      return "";
  }
}

export function toolCall(name: string, input: Record<string, unknown>): void {
  console.log(`\n${c.blue("●")} ${c.bold(name)} ${c.dim(summarize(name, input))}`);
}

export function toolResult(result: string): void {
  const failed = /^(TOOL_ERROR|PATCH_REJECTED|Command not permitted)/.test(result.trim());
  const lines = result.trim().split("\n");
  let first = lines[0] ?? "";
  if (first.length > 100) first = first.slice(0, 100) + "…";
  const more = lines.length > 1 ? c.gray(` (+${lines.length - 1} more lines)`) : "";
  console.log(
    failed
      ? `  ${c.red("✗")} ${c.red(first)}${more}`
      : `  ${c.green("✓")} ${c.dim(first)}${more}`,
  );
}

// ---------- diffs ----------

export function summarizeDiff(diff: string): { files: number; added: number; removed: number } {
  let files = 0, added = 0, removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) files++;
    else if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { files, added, removed };
}

export function printDiff(diff: string): void {
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) console.log(c.bold(c.yellow(line)));
    else if (line.startsWith("+++") || line.startsWith("---")) console.log(c.bold(line));
    else if (line.startsWith("@@")) console.log(c.cyan(line));
    else if (line.startsWith("+")) console.log(c.green(line));
    else if (line.startsWith("-")) console.log(c.red(line));
    else console.log(c.dim(line));
  }
}