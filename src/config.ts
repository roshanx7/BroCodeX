// Saved settings (provider, API key, model id) + the list of providers the
// setup wizard offers.
//
// Settings live in ~/.brocodex/config.json (owner-only permissions), NOT in
// your project folder, so the key never ends up in the sandbox copy or in
// the diff you review at exit.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ProviderId = "gemini" | "openai" | "groq" | "openrouter";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  keyUrl: string; // where the user can create a key
  modelExample: string; // shows the *format* of a model id
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    keyUrl: "https://aistudio.google.com/apikey",
    modelExample: "gemini-2.5-flash",
  },
  {
    id: "openai",
    label: "OpenAI",
    keyUrl: "https://platform.openai.com/api-keys",
    modelExample: "gpt-4o-mini",
  },
  {
    id: "groq",
    label: "Groq",
    keyUrl: "https://console.groq.com/keys",
    modelExample: "llama-3.3-70b-versatile",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyUrl: "https://openrouter.ai/keys",
    modelExample: "vendor/model-name (copy it from openrouter.ai/models)",
  },
];

export interface Config {
  provider: ProviderId;
  model: string;
  apiKey: string;
}

export type ConfigSource = "saved" | "env";

export const providerInfo = (id: string): ProviderInfo | undefined =>
  PROVIDERS.find((p) => p.id === id);

export function configFilePath(): string {
  const dir = process.env.BROCODEX_CONFIG_DIR ?? path.join(os.homedir(), ".brocodex");
  return path.join(dir, "config.json");
}

export function maskKey(key: string): string {
  return key.length <= 8 ? "••••" : `••••${key.slice(-4)}`;
}

export function loadSavedConfig(): Config | null {
  try {
    const raw = JSON.parse(fs.readFileSync(configFilePath(), "utf8")) as Partial<Config>;
    if (
      raw &&
      providerInfo(String(raw.provider)) &&
      typeof raw.apiKey === "string" && raw.apiKey &&
      typeof raw.model === "string" && raw.model
    ) {
      return { provider: raw.provider as ProviderId, apiKey: raw.apiKey, model: raw.model };
    }
  } catch {
    // missing or unreadable file: treat as "not configured"
  }
  return null;
}


// Settings come only from the wizard-saved file; environment variables and
// .env files are deliberately ignored.
export function loadConfig(): { config: Config; source: ConfigSource } | null {
  const saved = loadSavedConfig();
  return saved ? { config: saved, source: "saved" } : null;
}

export function saveConfig(config: Config): string {
  const file = configFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600); // in case the file already existed
  } catch {
    // not supported on every platform (e.g. Windows)
  }
  return file;
}