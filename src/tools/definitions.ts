
import type { ToolDefinition } from "../agent/types";

export const TOOLS: ToolDefinition[] = [
  {
    name: "read_file",
    description:
      "Read a UTF-8 text file from the workspace. Path is relative to the workspace root.",
    parameters: {
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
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
      type: "OBJECT",
      properties: {
        path: {
          type: "STRING",
          description:
            "Relative directory path. Defaults to current directory.",
        },
      },
    },
  },
  {
  name: "run_command",
  description:
    "Execute an explicitly permitted command in the workspace. " +
    "Only supported executable and argument combinations are allowed.",
  parameters: {
    type: "OBJECT",
    properties: {
      executable: {
        type: "STRING",
        description: "Executable name, such as git or node",
      },
      args: {
        type: "ARRAY",
        items: {
          type: "STRING",
        },
        description: "Command arguments",
      },
    },
    required: ["executable", "args"],
  },
},

{
  name: "apply_patch",
  description:
    "Apply a unified diff to a single file in the workspace. " +
    "The diff must include --- a/PATH / +++ b/PATH headers " +
    "and one or more @@ hunks. Context lines must match " +
    "the current file exactly.",
  parameters: {
    type: "OBJECT",
    properties: {
      diff: {
        type: "STRING",
        description: "A unified diff, exactly one file.",
      },
    },
    required: ["diff"],
  },
},

];
