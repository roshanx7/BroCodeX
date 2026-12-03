
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";

import type { DryRunResult } from "./types";
import { hash, resolveTarget } from "./engine";

function reject(message: string): never {
  throw new Error(`PATCH_REJECTED: ${message}`);
}

export async function commit(
  cwd: string,
  result: DryRunResult
): Promise<void> {
  const absPath = await resolveTarget(cwd, result.filePath);

  // Verify that the file hasn't changed since dry-run.
  const current = await fs.readFile(absPath);

  if (hash(current) !== result.originalHash) {
    reject("file changed since dry-run");
  }

  if (!current.equals(Buffer.from(result.before, "utf8"))) {
    reject("original file content changed");
  }

  // Preserve original file permissions.
  const originalStat = await fs.stat(absPath);

  const directory = path.dirname(absPath);
  const backupPath = `${absPath}.bak`;

  const tempPath = path.join(
    directory,
    `.${path.basename(absPath)}.${randomUUID()}.tmp`
  );

  try {
    // Create backup without overwriting an existing backup.
    await fs.copyFile(
      absPath,
      backupPath,
      constants.COPYFILE_EXCL
    );

    // Create temporary file exclusively.
    const handle = await fs.open(tempPath, "wx");

    try {
      await handle.writeFile(result.after, "utf8");

      // Preserve original permissions.
      await handle.chmod(originalStat.mode);

      // Flush file contents to disk.
      await handle.sync();
    } finally {
      await handle.close();
    }

    // Recheck immediately before replacement.
    const latest = await fs.readFile(absPath);

    if (hash(latest) !== result.originalHash) {
      reject("file changed before commit");
    }

    // Atomic replacement on the same filesystem.
    await fs.rename(tempPath, absPath);

  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}
