// Pre-flight checks before the sandbox starts: git, Docker, and the
// "agent-sandbox" image (built from the Dockerfile that ships with the package).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { docker } from "./sandbox/docker-client";
import * as ui from "./ui";

export const SANDBOX_IMAGE = "agent-sandbox";

// src/docker-setup.ts and dist/index.js both sit one level below the package
// root, so "../Dockerfile" is right in dev and when installed from npm.
const DOCKERFILE = fileURLToPath(new URL("../Dockerfile", import.meta.url));

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input, output });
  const abort = new AbortController();
  rl.once("SIGINT", () => abort.abort());
  try {
    const answer = (await rl.question(question, { signal: abort.signal })).trim().toLowerCase();
    return answer === "" || answer.startsWith("y");
  } catch {
    return false; // Ctrl+C
  } finally {
    rl.close();
  }
}

function buildImage(): void {
  if (!existsSync(DOCKERFILE)) {
    throw new Error(`Dockerfile not found at ${DOCKERFILE}`);
  }

  // The Dockerfile copies nothing, so build from a folder that holds only it.
  // (Otherwise Docker would upload the whole package folder as build context.)
  const context = mkdtempSync(join(tmpdir(), "brocodex-image-"));
  try {
    copyFileSync(DOCKERFILE, join(context, "Dockerfile"));
    const result = spawnSync("docker", ["build", "-t", SANDBOX_IMAGE, context], {
      stdio: "inherit",
    });
    if (result.status !== 0) {
      throw new Error("Building the sandbox image failed (see the Docker output above).");
    }
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

export async function prepareSandbox(opts: { rebuild?: boolean } = {}): Promise<void> {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    throw new Error(
      "git is required (BroCodeX uses it to work out what the agent changed). Install git and try again.",
    );
  }

  const info = await docker(["info", "--format", "{{.ServerVersion}}"], 15_000);
  if (info.exitCode !== 0) {
      if (info.exitCode !== 0) {
    const reason = info.stderr.trim();
    const hint = /permission denied/i.test(reason)
      ? "Your user isn't allowed to use Docker. Run `sudo usermod -aG docker $USER`, then log out and back in (or run `newgrp docker`)."
      : "Install Docker and make sure it is running (on macOS/Windows, start Docker Desktop).";
    throw new Error(
      `Docker isn't available. ${hint}${reason ? `\n\nDocker said: ${reason}` : ""}`,
    );
  }
  }

  const present = (await docker(["image", "inspect", SANDBOX_IMAGE], 15_000)).exitCode === 0;
  if (present && !opts.rebuild) return;

  if (!opts.rebuild) {
    if (!input.isTTY) {
      throw new Error(
        `Sandbox image "${SANDBOX_IMAGE}" not found. Run \`brocodex --rebuild-image\` once to create it.`,
      );
    }
    ui.info(`\nFirst run: the sandbox image "${SANDBOX_IMAGE}" doesn't exist yet.`);
    ui.info("Building it takes a minute or two and only happens once.");
    if (!(await confirm(`${ui.c.bold("Build it now?")} ${ui.c.dim("[Y/n]")} `))) {
      throw new Error("Can't continue without the sandbox image.");
    }
  }

  ui.info(`Building ${SANDBOX_IMAGE}…\n`);
  buildImage();
  ui.success("Sandbox image ready.\n");
}
