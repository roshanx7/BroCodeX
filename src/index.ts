import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";

import { Agent } from "./agent/agent";
import { createProvider } from "./providers/factory";
import { loadConfig, loadSavedConfig, providerInfo, type Config } from "./config";
import { runSetupWizard } from "./wizard";
import { prepareSandbox } from "./docker-setup";

import { SandboxManager } from "./sandbox/sandbox-manager";
import { useSandbox } from "./tools/executor";

import * as ui from "./ui";

// Injected by scripts/build.mjs; undefined when running from source (pnpm dev)
declare const __VERSION__: string | undefined;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

function usage(): void {
  console.log(`
${ui.c.bold("brocodex")} ${ui.c.dim(`v${VERSION}`)} ${ui.c.dim("· sandboxed AI coding agent")}

${ui.c.bold("Usage")}
  brocodex                 start in the current folder
  brocodex --setup         choose provider, API key and model id
  brocodex --rebuild-image rebuild the Docker sandbox image, then exit
  brocodex --version       print the version
  brocodex --help          show this help
`);
}

const MIME: Record<string, string> = {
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
  ".woff2": "font/woff2",
};

// Tiny static file server for previewing the sandbox copy
function startPreview(root: string): http.Server {
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      let file = path.join(root, urlPath);

      // Stay inside the sandbox folder
      if (file !== root && !file.startsWith(root + path.sep)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        file = path.join(file, "index.html");
      }

      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type":
            MIME[path.extname(file).toLowerCase()] ??
            "application/octet-stream",
        });
        res.end(data);
      });
    } catch {
      res.writeHead(400).end("Bad request");
    }
  });

  server.listen(0, "127.0.0.1"); // 0 = pick any free port
  return server;
}

// Main CLI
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

  // Settings saved by the setup wizard (~/.brocodex/config.json)
  let config: Config;

  if (flags.includes("--setup")) {
    const result = await runSetupWizard(loadSavedConfig() ?? loadConfig()?.config);
    if (!result) return; // cancelled
    config = result;
  } else {
    const found = loadConfig();
    if (found) {
      config = found.config;
    } else if (process.stdin.isTTY) {
      ui.info("No API key configured yet. Let's set one up.");
      const result = await runSetupWizard();
      if (!result) return; // cancelled
      config = result;
    } else {
      throw new Error(
        "No API key configured. Run `brocodex --setup`.",
      );
    }
  }

  const providerLabel = () => providerInfo(config.provider)?.label ?? config.provider;
  const makeAgent = () =>
    new Agent(createProvider(config), undefined, undefined, async () => true);

  // Make sure git + Docker + the sandbox image are ready (offers to build the image)
  await prepareSandbox();

  // Start the sandbox: a temp copy of your project + a Docker container
  const sandbox = new SandboxManager({ projectPath: process.cwd() });
  await sandbox.start();
  useSandbox(sandbox);

  let rl = readline.createInterface({ input, output });

  // Tools only touch the temp copy, so no per-tool approval is needed.
  // You review everything once, at exit.
  let agent = makeAgent();

  let mode: "chat" | "agent" = "chat";
  let preview: http.Server | null = null;

  ui.banner({ provider: config.provider, model: config.model, cwd: process.cwd() });

  try {
    while (true) {
      const line = (await rl.question(ui.prompt(mode))).trim();

      if (line === "/exit") break;
      if (!line) continue;

      if (line === "/chat") {
        mode = "chat";
        console.log("Switched to chat mode.\n");
        continue;
      }

      if (line === "/setup") {
        // The wizard reads stdin itself, so hand it over and take it back after.
        rl.close();
        let updated: Config | null = null;
        try {
          updated = await runSetupWizard(config);
        } catch (error) {
          ui.error(error instanceof Error ? error.message : String(error));
        }
        rl = readline.createInterface({ input, output });

        if (updated) {
          config = updated;
          agent = makeAgent(); // new provider = fresh conversation
          ui.success(`Now using ${providerLabel()} / ${config.model}`);
          ui.info("Conversation history was reset.\n");
        }
        continue;
      }

      if (line === "/help") {
        ui.help();
        continue;
      }

      if (line === "/agent") {
        mode = "agent";
        console.log("Switched to agent mode.\n");
        continue;
      }

      if (line === "/preview") {
        if (!preview) {
          preview = startPreview(sandbox.workDir);
          await new Promise<void>((r) => preview!.once("listening", () => r()));
        }
        const { port } = preview.address() as AddressInfo;
        console.log(`Open in your browser: http://localhost:${port}\n`);
        continue;
      }

      try {
        await agent.run(line, mode);
      } catch (error) {
        ui.error(error instanceof Error ? error.message : String(error));
      }
    }
  } finally {
    // Review the agent's changes, then apply or discard
    try {
      const diff = sandbox.getDiff();

      if (diff.trim()) {
        const s = ui.summarizeDiff(diff);
        console.log("");
        ui.printDiff(diff);
        console.log(
          `\n${ui.c.bold(`${s.files} file(s) changed`)} ${ui.c.green(`+${s.added}`)} ${ui.c.red(`-${s.removed}`)}`,
        );
        const answer = await rl.question(
          `${ui.c.bold("Apply to your real project?")} ${ui.c.dim("[y/N]")} `,
        );

        if (answer.trim().toLowerCase() === "y") {
          sandbox.applyToOriginal();
          ui.success("Applied to your project.");
        } else {
          ui.info("Discarded. Nothing was changed.");
        }
      } else {
        ui.info("No changes.");
      }
    } catch (error) {
      console.error(
        "\n[could not apply changes]",
        error instanceof Error ? error.message : error,
      );
    }
    preview?.closeAllConnections();
    preview?.close();
    await sandbox.destroy();
    rl.close();
  }
}

main().catch((error) => {
  // Friendly message for users; full stack with BROCODEX_DEBUG=1
  if (process.env.BROCODEX_DEBUG) console.error(error);
  else ui.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
