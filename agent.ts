import "dotenv/config";
import { GoogleGenAI } from "@google/genai";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const CWD = process.cwd();

const TOOLS = [
  {
    name: "read_file",
    description: "Read a UTF-8 text file from the workspace. Path is relative to the workspace root.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "list_dir",
    description: "List entries in a directory relative to the workspace root. Returns one entry per line, directories suffixed with '/'.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", default: "." } },
      required: [],
    },
  },
  {
    name: "run_bash",
    description: "Run a short shell command in the workspace. Use for grep, find, git status, npm test, etc. Do NOT use for long-running processes.",
    input_schema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
] as const;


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

type Turn = {
  role: "user" | "model";
  parts: { text: string }[];
};

const history: Turn[] = [];

const rl = readline.createInterface({ input, output });

async function turn(userText: string) {
    history.push({
        role: "user",
        parts: [{ text: userText }],
    });

    const stream = await ai.models.generateContentStream({
        model: MODEL,
        contents: history,
        config: {
        systemInstruction: SYSTEM,
        maxOutputTokens: 1024,
        },
    });

    let assistantText = "";

    for await (const chunk of stream) {
        const text = chunk.text ?? "";

        process.stdout.write(text);
        assistantText += text;
    }

    process.stdout.write("\n");

    history.push({
        role: "model",
        parts: [{ text: assistantText }],
    });    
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