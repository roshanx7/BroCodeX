// First-run / `/setup` wizard: provider → API key (hidden) → exact model id →
// live connection test → save.

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import {
  PROVIDERS,
  providerInfo,
  maskKey,
  saveConfig,
  type Config,
  type ProviderInfo,
} from "./config";
import { createProvider } from "./providers/factory";
import * as ui from "./ui";

class WizardCancelled extends Error {}

const TEST_TIMEOUT_MS = 30_000;

// ---------- prompts ----------

// Plain question. Uses a short-lived readline so it never fights with the
// main chat prompt for stdin.
async function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input, output });
  const abort = new AbortController();
  rl.once("SIGINT", () => abort.abort()); // Ctrl+C
  try {
    return (await rl.question(question, { signal: abort.signal })).trim();
  } catch (err) {
    if (abort.signal.aborted) throw new WizardCancelled();
    throw err;
  } finally {
    rl.close();
  }
}

// Hidden question: shows • for each character, supports paste + backspace.
function askSecret(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    output.write(question);

    input.setRawMode(true);
    input.setEncoding("utf8");
    input.resume();

    const finish = (err?: Error) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (err) reject(err);
      else resolve(buf.trim());
    };

    const onData = (chunk: string) => {
      if (chunk.startsWith("\x1b")) return; // arrow keys etc.
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\x03" || ch === "\x04") return finish(new WizardCancelled()); // Ctrl+C / Ctrl+D
        if (ch === "\x7f" || ch === "\b") {
          if (buf) {
            buf = buf.slice(0, -1);
            output.write("\b \b");
          }
          continue;
        }
        if (ch < " ") continue; // other control characters
        buf += ch;
        output.write("•");
      }
    };

    input.on("data", onData);
  });
}

// ---------- steps ----------

async function chooseProvider(current?: string): Promise<ProviderInfo> {
  console.log(ui.c.bold("\n1) Provider"));
  PROVIDERS.forEach((p, i) => {
    const mark = p.id === current ? ui.c.dim("  (current)") : "";
    console.log(`  ${ui.c.cyan(String(i + 1))}  ${p.label}${mark}`);
  });

  const defaultIndex = PROVIDERS.findIndex((p) => p.id === current);
  const hint = defaultIndex >= 0 ? ui.c.dim(` [${defaultIndex + 1}]`) : "";

  while (true) {
    const answer = (await ask(`Choose 1-${PROVIDERS.length}${hint}: `)).toLowerCase();

    if (!answer && defaultIndex >= 0) return PROVIDERS[defaultIndex];

    const byNumber = PROVIDERS[Number(answer) - 1];
    const byName = PROVIDERS.find(
      (p) => p.id === answer || p.label.toLowerCase() === answer,
    );
    const picked = byNumber ?? byName;
    if (picked) return picked;

    ui.warn(`Enter a number from 1 to ${PROVIDERS.length}.`);
  }
}

async function promptKey(provider: ProviderInfo, existing?: string): Promise<string> {
  console.log(ui.c.bold(`\n2) ${provider.label} API key`));
  console.log(ui.c.dim(`  Create one at ${provider.keyUrl}`));
  console.log(ui.c.dim("  Your typing is hidden. Paste it and press Enter."));

  const keep = existing ? ui.c.dim(` (Enter keeps ${maskKey(existing)})`) : "";

  while (true) {
    // Strip stray quotes people copy along with the key.
    const key = (await askSecret(`API key${keep}: `)).replace(/^["']+|["']+$/g, "");

    if (!key && existing) return existing;
    if (!key) {
      ui.warn("The API key can't be empty.");
      continue;
    }
    if (/\s/.test(key)) {
      ui.warn("That contains spaces. Paste just the key.");
      continue;
    }

    ui.success(`Key received ${ui.c.dim(`(ends in ${key.slice(-4)})`)}`);
    return key;
  }
}

async function promptModel(provider: ProviderInfo, existing?: string): Promise<string> {
  console.log(ui.c.bold("\n3) Model ID"));
  console.log(ui.c.dim("  Type the exact id your provider lists, character for character."));
  console.log(ui.c.dim(`  Format example: ${provider.modelExample}`));

  const keep = existing ? ui.c.dim(` [${existing}]`) : "";

  while (true) {
    const model = (await ask(`Model ID${keep}: `)).replace(/^["']+|["']+$/g, "");

    if (!model && existing) return existing;
    if (!model) {
      ui.warn("The model id can't be empty.");
      continue;
    }
    if (/\s/.test(model)) {
      ui.warn("Model ids don't contain spaces. Check what you typed.");
      continue;
    }
    return model;
  }
}

// Sends one tiny prompt so a wrong key or a mistyped model id is caught now,
// not on your first real message.
async function testConnection(
  config: Config,
): Promise<{ ok: true } | { ok: false; message: string }> {
  ui.startSpinner("Testing connection");
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const provider = createProvider(config);

    const request = (async () => {
      for await (const event of provider.stream(
        [{ role: "user", content: "Reply with the single word: ok" }],
        [],
      )) {
        if (event.type === "text_delta" || event.type === "done") break;
      }
    })();
    request.catch(() => {}); // avoid an unhandled rejection if the timeout wins

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`No response after ${TEST_TIMEOUT_MS / 1000}s`)),
        TEST_TIMEOUT_MS,
      );
    });

    await Promise.race([request, timeout]);
    return { ok: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    // Never echo the key back, even if a provider error contains it.
    return { ok: false, message: raw.split(config.apiKey).join("••••") };
  } finally {
    clearTimeout(timer);
    ui.stopSpinner();
  }
}

function save(config: Config): void {
  const file = saveConfig(config);
  const label = providerInfo(config.provider)?.label ?? config.provider;
  ui.success(`Saved ${label} / ${config.model}`);
  ui.info(`  ${file}`);
}

// ---------- entry point ----------

// Returns the new settings, or null if the user cancelled (nothing is saved).
export async function runSetupWizard(existing?: Config | null): Promise<Config | null> {
  if (!input.isTTY || !output.isTTY) {
    throw new Error(
      "Setup needs an interactive terminal. Run `brocodex --setup` in a normal terminal.",
    );
  }

  console.log(`\n${ui.c.bold(ui.c.cyan("BroCodeX setup"))}`);
  console.log(ui.c.dim("  Pick a provider, paste your API key and enter the model id. Ctrl+C cancels."));

  let draft: Partial<Config> = existing ? { ...existing } : {};

  try {
    while (true) {
      const provider = await chooseProvider(draft.provider);

      // Only offer to keep the old key/model when the provider didn't change.
      const same = draft.provider === provider.id;
      const apiKey = await promptKey(provider, same ? draft.apiKey : undefined);
      const model = await promptModel(provider, same ? draft.model : undefined);

      const config: Config = { provider: provider.id, apiKey, model };
      draft = config;

      const result = await testConnection(config);
      if (result.ok) {
        ui.success("Connection works.");
        save(config);
        console.log("");
        return config;
      }

      ui.error(`Test failed: ${result.message}`);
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
      ui.info("Setup cancelled. Nothing was changed.\n");
      return null;
    }
    throw err;
  }
}
