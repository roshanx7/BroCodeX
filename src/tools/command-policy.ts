// Rule-based command policy.
//
// Instead of listing every exact command, each allowed program has a rule
// that checks its arguments. A rule returns null if OK, or a reason if not.
//
// The real safety boundary is the Docker sandbox (temp copy, no network,
// no .env). This policy is a second layer that also stops the agent from
// doing silly or destructive things.

type Rule = (args: string[]) => string | null;

// ---------- helpers ----------

function badPath(p: string): string | null {
  if (p === "") return "empty path";
  if (p.startsWith("/") || p.startsWith("~")) {
    return `absolute paths are not allowed: ${p}`;
  }
  if (p.split(/[\\/]/).includes("..")) {
    return `".." is not allowed in paths: ${p}`;
  }
  return null;
}

// Flags must match `flags`; every non-flag argument must be a safe relative path.
function simple(flags: RegExp): Rule {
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

const noArgs: Rule = (args) =>
  args.length === 0 ? null : "this command takes no arguments";

// ---------- rules ----------

const gitRule: Rule = (args) => {
  let a = args;
  if (a[0] === "--version") return a.length === 1 ? null : "no extra arguments";
  if (a[0] === "--no-pager") a = a.slice(1);

  const [sub, ...rest] = a;

  if (sub === "branch") {
    return rest.length === 1 && rest[0] === "--show-current"
      ? null
      : "only `git branch --show-current` is allowed";
  }

  // Read-only on purpose: the sandbox uses this repo to compute your diff,
  // so the agent must never commit, add, reset or checkout.
  if (!sub || !["status", "diff", "log", "show"].includes(sub)) {
    return "only git status, diff, log, show and branch --show-current are allowed";
  }

  for (const x of rest) {
    if (x.startsWith("-")) {
      if (
        !/^(--short|--stat|--oneline|--no-ext-diff|--name-only|--cached|--staged|-n|-\d+)$/.test(
          x,
        )
      ) {
        return `git flag not allowed: ${x}`;
      }
    } else {
      const reason = badPath(x);
      if (reason) return reason;
    }
  }
  return null;
};

const findRule: Rule = (args) => {
  const flags = ["-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path"];
  for (const a of args) {
    if (a.startsWith("-")) {
      if (!flags.includes(a)) return `find flag not allowed: ${a}`;
    } else if (
      a.startsWith("/") ||
      a.startsWith("~") ||
      a.split(/[\\/]/).includes("..")
    ) {
      return `unsafe path or pattern: ${a}`;
    }
  }
  return null;
};

const rmRule: Rule = (args) => {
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
  return args.some((a) => !a.startsWith("-"))
    ? null
    : "rm needs at least one file path";
};

function scriptRunner(version: string[], check: string[] | null, ext: RegExp): Rule {
  return (args) => {
    if (args.length === 0) return "missing script path";
    if (version.includes(args[0])) {
      return args.length === 1 ? null : "no extra arguments";
    }
    if (check && args[0] === check[0]) {
      return args.length === 2 && !badPath(args[1]) && ext.test(args[1])
        ? null
        : `usage: ${check[0]} <file>`;
    }
    const script = args[0];
    if (script.startsWith("-")) return `flag not allowed: ${script}`;
    const reason = badPath(script);
    if (reason) return reason;
    if (!ext.test(script)) return `script must match ${ext}`;
    return null; // extra script arguments are fine
  };
}

const PKG_SCRIPTS = ["build", "test", "lint", "typecheck", "check"];

const pkgRule: Rule = (args) => {
  const [cmd, ...rest] = args;
  if (cmd === "--version") return rest.length === 0 ? null : "no extra arguments";
  if (cmd === "list" || cmd === "ls") {
    return rest.every((x) => /^(--depth|--depth=\d+|\d+)$/.test(x))
      ? null
      : "only --depth is allowed with list";
  }
  if (cmd === "test") return rest.length === 0 ? null : "test takes no arguments";
  if (cmd !== undefined && PKG_SCRIPTS.includes(cmd) && rest.length === 0) return null;
  if (cmd === "run") {
    return rest.length === 1 && PKG_SCRIPTS.includes(rest[0])
      ? null
      : `only: run ${PKG_SCRIPTS.join(" | ")}`;
  }
  return `only: --version, list, test, run <${PKG_SCRIPTS.join("|")}>. Installing packages is not available (no internet).`;
};

const tscRule: Rule = (args) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--noEmit" || a === "--version" || a === "-p") continue;
    if (!a.startsWith("-") && args[i - 1] === "-p" && !badPath(a)) continue;
    return `tsc argument not allowed: ${a}`;
  }
  return null;
};

// ---------- allowlist ----------

const RULES: Record<string, Rule> = {
  // info
  pwd: noArgs,
  whoami: noArgs,
  date: noArgs,
  uname: (a) => (a.length === 0 || (a.length === 1 && a[0] === "-a") ? null : "only uname or uname -a"),

  // look around
  ls: simple(/^-[laAhRt1]+$/),
  tree: (args) => {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "-a") continue;
      if (a === "-L" && /^[1-4]$/.test(args[i + 1] ?? "")) { i++; continue; }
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
  tsc: tscRule,
};

export function validateCommand(executable: string, args: string[]): void {
  if (typeof executable !== "string" || executable.trim() === "") {
    throw new Error("Invalid executable");
  }
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) {
    throw new Error("Invalid command arguments");
  }

  const rule = Object.prototype.hasOwnProperty.call(RULES, executable)
    ? RULES[executable]
    : undefined;

  if (!rule) {
    throw new Error(
      `Command not permitted: "${executable}". Allowed programs: ${Object.keys(RULES).join(", ")}`,
    );
  }

  const problem = rule(args);
  if (problem) {
    throw new Error(`Command not permitted: ${executable} ${args.join(" ")} (${problem})`);
  }
}

// Shown to the model in the run_command tool description.
export const ALLOWED_COMMANDS_HELP =
  "Programs: pwd, whoami, date, uname, ls, tree, cat, head, tail, wc, find, grep, rg, " +
  "mkdir -p, touch, cp, mv, rm, git (read-only: status, diff, log, show), " +
  "node <file.js>, node --check <file.js>, python3 <file.py>, " +
  "npm/pnpm (list, test, run build|test|lint|typecheck|check), tsc --noEmit. " +
  "Paths must be relative and cannot contain '..'. No shell features (pipes, &&, >, *) " +
  "and no internet: installing packages, curl and wget do not work.";