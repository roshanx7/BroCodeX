import "dotenv/config";
import { GoogleGenAI } from "@google/genai";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type } from "@google/genai";
import type { Content, Part,FunctionDeclaration } from "@google/genai";



const execFileP = promisify(execFile);
const CWD = process.cwd();

const TOOLS: FunctionDeclaration[] = [
  {
    name: "read_file",
    description:
      "Read a UTF-8 text file from the workspace. Path is relative to the workspace root.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative path of the file to read",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "list_dir",
    description:
      "List entries in a directory relative to the workspace root.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative directory path. Defaults to current directory.",
        },
      },
    },
  },
  {
    name: "run_bash",
    description:
      "Run a short shell command in the workspace.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: {
          type: Type.STRING,
          description: "Shell command to execute",
        },
      },
      required: ["command"],
    },
  },
];

function safeResolve(p: string): string {
  if (path.isAbsolute(p)) {
    throw new Error("absolute paths not allowed");
  }

  const resolved = path.resolve(CWD, p);
  const relative = path.relative(CWD, resolved);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("path escapes workspace");
  }

  return resolved;
}

async function runTool(name: string, input: Record<string, unknown>): Promise<string> {
  try {
    if (name === "read_file") {
      const p = await safeResolve(String(input.path));
      const buf = await fs.readFile(p, "utf-8");
      return buf.length > 20_000 ? buf.slice(0, 20_000) + "\n…[truncated]" : buf;
    }

    if (name === "list_dir") {
      const p = await safeResolve(String(input.path ?? "."));
      const entries = await fs.readdir(p, { withFileTypes: true });
      return entries.map((entry) => (entry.isDirectory() ? entry.name + "/" : entry.name)).join("\n");
    }

    if (name === "run_bash") {
      const cmd = String(input.command);
      const { stdout, stderr } = await execFileP(
        "bash", 
        ["-c", cmd], 
        { cwd: CWD, 
        timeout: 15_000, 
        maxBuffer: 200_000 }
      );
      return (stdout + (stderr ? "\n[stderr]\n" + stderr : "")).slice(0, 20_000) || "(empty)";
    }
    return `Unknown tool: ${name}`;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return `TOOL_ERROR: ${msg}`;
  }
}


const apiKey = process.env.GEMINI_API_KEY;
if(!apiKey) {
  throw new Error("GEMINI_API_KEY is not defined in the environment variables.");
}

const ai = new GoogleGenAI({ apiKey });
const MODEL = "gemini-3.5-flash";
const SYSTEM =
  "You are Mini Gemini Code, a helpful engineering assistant. Keep answers concrete and short unless asked otherwise.";

// type Turn = {
//   role: "user" | "model";
//   parts: { text: string }[];
// };

const history: Content[] = [];
const rl = readline.createInterface({ input, output });


const MAX_TOOL_ROUNDS = 20;

async function turn(userText: string) {
  history.push({
    role: "user",
    parts: [{ text: userText }],
  });

  for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {

    // 1. Send conversation history to Gemini
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: history,
      config: {
        systemInstruction: SYSTEM,
        maxOutputTokens: 2048,
        tools: [
          {
            functionDeclarations: TOOLS,
          },
        ],
      },
    });

    // 2. Extract Gemini's response
    const candidate = response.candidates?.[0];
    const modelContent = candidate?.content;

    if (!modelContent) {
      throw new Error("Gemini returned no response content");
    }

    // 3. Preserve the complete model response

    const parts = modelContent.parts ?? [];

    // 4. Print any text blocks
    for (const part of parts) {
      if (part.text) {
        process.stdout.write(part.text);
      }
    }

    // 5. Find function calls
    const functionCalls = parts.filter(
      (part) => part.functionCall
    );

    // 6. No function calls means the model is done
    if (functionCalls.length === 0) {
      process.stdout.write("\n");
      return;
    }

    // 7. Execute requested tools
    const functionResponses: Part[] = [];

    for (const part of functionCalls) {
      const call = part.functionCall!;

      console.log(
        `\n[tool] ${call.name}(${JSON.stringify(call.args)})`
      );

      const result = await runTool(
        call.name!,
        (call.args ?? {}) as Record<string, unknown>
      );

      console.log(
        `[tool] → ${result.slice(0, 200)}${result.length > 200 ? "…" : ""}\n`
      );

      // 8. Prepare tool result for Gemini
      functionResponses.push({
        functionResponse: {
          name: call.name!,
          ...(call.id ? { id: call.id } : {}),
          response: {
            result,
          },
        },
      });
    }

    // 9. Send tool results back as a user message
    history.push({
      role: "user",
      parts: functionResponses,
    });

    // 10. Loop continues. Gemini gets another chance to respond.
  }

  throw new Error("Maximum tool-calling rounds exceeded");
}


async function main() {
  console.log("BroCodeX · Ep.01 REPL. Type /exit to quit.\n");

  while (true) {
    const line = (await rl.question("you > ")).trim();

    if (line === "/exit") break;
    if (!line) continue;

    process.stdout.write("gemini > ");
    await turn(line);
  }

  rl.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});