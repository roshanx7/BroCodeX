
type AllowedCommand = {
  executable: string;
  args: string[];
};

const ALLOWED_COMMANDS: AllowedCommand[] = [
  // Basic system information
  { executable: "pwd", args: [] },
  { executable: "whoami", args: [] },
  { executable: "uname", args: ["-a"] },
  { executable: "date", args: [] },

  // Runtime versions
  { executable: "node", args: ["--version"] },
  { executable: "npm", args: ["--version"] },
  { executable: "pnpm", args: ["--version"] },
  { executable: "npx", args: ["--version"] },
  { executable: "git", args: ["--version"] },
  { executable: "tsc", args: ["--version"] },

  // Git inspection
  { executable: "git", args: ["status", "--short"] },
  { executable: "git", args: ["status"] },
  { executable: "git", args: ["diff", "--no-ext-diff"] },
  { executable: "git", args: ["diff", "--stat"] },
  { executable: "git", args: ["branch", "--show-current"] },
  { executable: "git", args: ["branch", "--list"] },
  { executable: "git", args: ["--no-pager", "log", "-5", "--oneline"] },
  { executable: "git", args: ["--no-pager", "log", "-10", "--oneline"] },

  // Directory inspection
  { executable: "ls", args: [] },
  { executable: "ls", args: ["-la"] },
  { executable: "ls", args: ["-lah"] },
  { executable: "tree", args: [] },
  { executable: "tree", args: ["-L", "2"] },
  { executable: "tree", args: ["-L", "3"] },

  // Package inspection
  { executable: "pnpm", args: ["list"] },
  { executable: "pnpm", args: ["list", "--depth", "0"] },
  { executable: "npm", args: ["list", "--depth=0"] },

  // TypeScript checks
  { executable: "tsc", args: ["--noEmit"] },
];

export function validateCommand(
  executable: string,
  args: string[],
): void {
  if (
    typeof executable !== "string" ||
    executable.trim() === ""
  ) {
    throw new Error("Invalid executable");
  }

  if (
    !Array.isArray(args) ||
    !args.every((arg) => typeof arg === "string")
  ) {
    throw new Error("Invalid command arguments");
  }

  const allowed = ALLOWED_COMMANDS.some(
    (command) =>
      command.executable === executable &&
      command.args.length === args.length &&
      command.args.every((arg, index) => arg === args[index]),
  );

  if (!allowed) {
    throw new Error(
      `Command not permitted: ${executable} ${args.join(" ")}`,
    );
  }
}
