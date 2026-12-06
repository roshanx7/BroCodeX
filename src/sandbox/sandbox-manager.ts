import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { docker } from "./docker-client.js";
import type { ExecResult, SandboxOptions } from "./types.js";

const git = (args: string[], cwd: string, input?: string) =>
  execFileSync(
    "git",
    ["-c", "user.name=agent", "-c", "user.email=agent@local", ...args],
    { cwd, input, maxBuffer: 50 * 1024 * 1024, stdio: "pipe" }, // pipe stderr so git's hints don't leak into the terminal
  ).toString();

// Never copy these into the sandbox
const SKIP = [".git", "node_modules", ".env", ".env.local", ".env.production", ".env.development", ".env.test"];

export class SandboxManager {
  private projectPath: string;
  private image: string;
  private network: boolean;
  private tempDir = "";
  private container = `agent-${randomUUID().slice(0, 8)}`;

  constructor(opts: SandboxOptions) {
    this.projectPath = resolve(opts.projectPath);
    this.image = opts.image ?? "agent-sandbox";
    this.network = opts.network ?? false;
  }

  /** Folder on your computer that holds the agent's temporary copy */
  get workDir(): string {
    return this.tempDir;
  }

  /** 1. Copy project to a temp folder and start the container on it */
  async start(): Promise<void> {
  this.tempDir = mkdtempSync(join(tmpdir(), "agent-"));

  cpSync(this.projectPath, this.tempDir, {
    recursive: true,
    filter: (src) => !SKIP.includes(basename(src)),
  });

  // Fresh git repo in the temp copy, so "diff" shows ONLY what the agent changed
  git(["init"], this.tempDir);
  appendFileSync(join(this.tempDir, ".git", "info", "exclude"), "node_modules\n");
  git(["add", "-A"], this.tempDir);
  git(["commit", "-m", "baseline", "--allow-empty"], this.tempDir);

  const args = [
    "run", "-d", "--rm",
    "--name", this.container,
    "--memory=2g", "--cpus=2", "--pids-limit=256",
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "-e", "HOME=/tmp",
    "-v", `${this.tempDir}:/workspace`,
  ];

  if (process.platform === "linux" && process.getuid) {
    args.push("--user", `${process.getuid()}:${process.getgid!()}`);
  }

  // The image name and command must come LAST
  args.push(this.image, "sleep", "infinity");

  const r = await docker(args);
  if (r.exitCode !== 0) {
    rmSync(this.tempDir, { recursive: true, force: true });
    throw new Error(
      `Failed to start container (is Docker running? try \"brocodex --rebuild-image\")\n${r.stderr}`
    );
  }

  // Go offline right away (install_packages turns the internet on only while installing)
  if (!this.network) {
    await docker(["network", "disconnect", "bridge", this.container]);
  }
}

  /** 2a. Run a shell command inside the box */
  async exec(command: string, timeoutSec = 60): Promise<ExecResult> {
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
        command,
      ],
      (timeoutSec + 10) * 1000,
    );
  }

  /** 2b. Run a program with arguments directly (no shell) */
  async execArgs(
    executable: string,
    args: string[],
    timeoutSec = 60,
  ): Promise<ExecResult> {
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
        ...args,
      ],
      (timeoutSec + 10) * 1000,
    );
  }

  /** 3. Get everything the agent changed, as a patch */
  getDiff(): string {
    git(["add", "-A"], this.tempDir);
    return git(["diff", "--cached", "--binary"], this.tempDir);
  }

  /** 4. Apply the agent's changes to the REAL project */
  applyToOriginal(): void {
    const patch = this.getDiff();
    if (!patch.trim()) return;
    git(["apply", "-"], this.projectPath, patch);
  }

  /** 5. Delete the container and the temp folder */
  async destroy(): Promise<void> {
    await docker(["rm", "-f", this.container]);
    if (this.tempDir) rmSync(this.tempDir, { recursive: true, force: true });
  }

  /** 6. Run a command with internet, then cut the internet again */
  async execWithNetwork(
    executable: string,
    args: string[],
    timeoutSec = 180,
  ): Promise<ExecResult> {
    const c = await docker(["network", "connect", "bridge", this.container]);
    if (c.exitCode !== 0) return c;
    try {
      return await this.execArgs(executable, args, timeoutSec);
    } finally {
      await docker(["network", "disconnect", "bridge", this.container]);
    }
  }
}
