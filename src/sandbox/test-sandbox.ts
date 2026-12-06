import { createInterface } from "node:readline/promises";
import { SandboxManager } from "./sandbox-manager.js";

async function main() {
  const sb = new SandboxManager({ projectPath: process.cwd() });
  await sb.start();

  try {
    console.log(await sb.exec("echo hello > sandbox-test.txt && ls"));

    const diff = sb.getDiff();
    if (!diff.trim()) return console.log("No changes.");
    console.log(diff);

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Apply to real project? (y/n) ");
    rl.close();

    if (answer.toLowerCase() === "y") {
      sb.applyToOriginal();
      console.log("Applied.");
    } else {
      console.log("Discarded.");
    }
  } finally {
    await sb.destroy();
  }
}

main();