import type { ToolDefinition } from "../agent/types";
import { ALLOWED_COMMANDS_HELP } from "./command-policy";

export const TOOLS: ToolDefinition[] = [
  {
    name: "list_dir",
    description:
      "List the files and folders inside a directory of the project. " +
      "Folders end with '/'. Use it first to see what already exists. " +
      "Use path '.' for the project root.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative directory path, e.g. '.' or 'src/css'",
        },
      },
    },
  },
  {
    name: "read_file",
    description:
      "Read a text file from the project. Always read a file before editing it " +
      "so your changes match its current content. Output is cut after 20,000 characters.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative file path, e.g. 'index.html'",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description:
      "Create a file with the full content you provide. Missing folders are created " +
      "automatically. By default it fails if the file already exists. " +
      "Set overwrite=true to replace an existing file completely. " +
      "Prefer this for new files and for rewriting small files (like an HTML page or a " +
      "stylesheet). For small edits to a large file, use apply_patch instead.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description: "Relative path, e.g. 'index.html' or 'css/style.css'",
        },
        content: {
          type: "STRING",
          description: "The complete content of the file",
        },
        overwrite: {
          type: "BOOLEAN",
          description:
            "Set true to replace a file that already exists. Default false.",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "apply_patch",
    description:
      "Edit ONE EXISTING file with a unified diff. It cannot create files (use write_file). " +
      "Format:\n" +
      "--- a/PATH\n+++ b/PATH\n@@ -START,COUNT +START,COUNT @@\n context line\n-removed line\n+added line\n" +
      "Rules: every hunk header needs line numbers like '@@ -3,2 +3,2 @@'; " +
      "lines start with ' ' (unchanged), '-' (remove) or '+' (add); " +
      "context lines must match the file exactly, so read_file first. " +
      "If a patch is rejected, re-read the file and retry, or use write_file with overwrite=true.",
    parameters: {
      type: "OBJECT",
      properties: {
        diff: {
          type: "STRING",
          description: "A unified diff for exactly one file",
        },
      },
      required: ["diff"],
    },
  },
  {
    name: "run_command",
    description:
      "Run one command inside an isolated sandbox (copy of the project, no internet). " +
      "Pass the program and its arguments separately, e.g. executable 'ls', args ['-la']. " +
      "Use it to inspect files, check syntax, or run scripts and tests. " +
      "Do not use it to create or edit files (use write_file). " +
      ALLOWED_COMMANDS_HELP,
    parameters: {
      type: "OBJECT",
      properties: {
        executable: {
          type: "STRING",
          description: "Program name only, e.g. 'node' or 'ls'",
        },
        args: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Arguments, one per item, e.g. ['--check', 'script.js']",
        },
      },
      required: ["executable", "args"],
    },
  },
  {
    name: "install_packages",
    description:
      "Install npm packages into the project. This is the ONLY tool with internet access, " +
      "and it is only online while installing. Pass package names like ['vite', 'react@18'], " +
      "or leave packages empty to install everything listed in package.json. " +
      "After installing, use run_command to run scripts (e.g. pnpm run build).",
    parameters: {
      type: "OBJECT",
      properties: {
        packages: {
          type: "ARRAY",
          items: { type: "STRING" },
          description:
            "Package names, optionally with a version, e.g. 'react@18'",
        },
      },
    },
  },
];
