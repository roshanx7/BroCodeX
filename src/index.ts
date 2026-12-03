import "dotenv/config";

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { Agent } from "./agent/agent";
import { GeminiProvider } from "./providers/gemini";
import { OpenAIProvider } from "./providers/openai";
import { GroqProvider } from "./providers/groq";

// Provider configuration
const PROVIDER = process.env.PROVIDER ?? "gemini";
const MODEL = process.env.MODEL ?? "gemini-3.0-flash";

// Initialize provider
function createProvider() {
  switch (PROVIDER) {
    case "gemini": {
      const apiKey = process.env.GEMINI_API_KEY;

      if (!apiKey) {
        throw new Error("GEMINI_API_KEY is not defined");
      }

      return new GeminiProvider(apiKey, MODEL);
    }
    case "openai": {
      const apiKey = process.env.OPENAI_API_KEY;

      if (!apiKey) {
        throw new Error("OPENAI_API_KEY is not defined");
      }

      return new OpenAIProvider(apiKey, MODEL);
    }
    case "groq": {
      const apiKey = process.env.GROQ_API_KEY;

      if (!apiKey) {
        throw new Error("GROQ_API_KEY is not defined");
      }

      return new GroqProvider(apiKey, MODEL);
    }
    default:
      throw new Error(`Unsupported provider: ${PROVIDER}`);
  }
}

// Main CLI
async function main() {
  const provider = createProvider();

  const rl = readline.createInterface({
    input,
    output,
  });

  // const agent = new Agent(provider);
  const agent = new Agent(
    provider,
    undefined,
    undefined,
    async (name, toolInput) => {
      console.log("\n[approval required]");

      if (name === "run_command") {
        console.log(
          `Command: ${String(toolInput.executable)} ${Array.isArray(toolInput.args) ? toolInput.args.join(" ") : ""}`,
        );
      }

      if (name === "apply_patch") {
        console.log(`Diff:\n${String(toolInput.diff)}`);
      }

      const answer = await rl.question("Allow? [y/N] ");

      return ["y", "yes"].includes(answer.trim().toLowerCase());
    },
  );
  let mode: "chat" | "agent" = "chat";

  console.log(`BroCodeX · ${PROVIDER} · REPL`);
  console.log("Commands: /chat, /agent, /exit\n");

  try {
    while (true) {
      const line = (await rl.question(`${mode} > `)).trim();

      if (line === "/exit") break;
      if (!line) continue;

      if (line === "/chat") {
        mode = "chat";
        console.log("Switched to chat mode.\n");
        continue;
      }

      if (line === "/agent") {
        mode = "agent";
        console.log("Switched to agent mode.\n");
        continue;
      }

      try {
        await agent.run(line, mode);
      } catch (error) {
        console.error(
          "\n[error]",
          error instanceof Error ? error.message : error,
        );
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exitCode = 1;
});
