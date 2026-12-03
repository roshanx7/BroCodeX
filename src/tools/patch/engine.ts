
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import type {
  ParsedPatch,
  DryRunResult,
  HunkSummary,
} from "./types";

function reject(message: string): never {
  throw new Error(`PATCH_REJECTED: ${message}`);
}

function hash(content: Buffer): string {
  return createHash("sha256")
    .update(content)
    .digest("hex");
}

async function resolveTarget(
  cwd: string,
  filePath: string
): Promise<string> {
  const root = await fs.realpath(cwd);
  const target = path.resolve(root, filePath);

  const relative = path.relative(root, target);

  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    reject("path escapes workspace");
  }

  let realTarget: string;

  try {
    realTarget = await fs.realpath(target);
  } catch {
    reject("target file does not exist");
  }

  const realRelative = path.relative(root, realTarget);

  if (
    realRelative === ".." ||
    realRelative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(realRelative)
  ) {
    reject("symlink escapes workspace");
  }

  const stat = await fs.stat(realTarget);

  if (!stat.isFile()) {
    reject("target is not a regular file");
  }

  return realTarget;
}

function splitFile(content: string) {
  const hasCRLF = content.includes("\r\n");
  const withoutCRLF = content.replace(/\r\n/g, "");

  if (hasCRLF && withoutCRLF.includes("\n")) {
    reject("mixed line endings are not supported");
  }

  const newline = hasCRLF ? "\r\n" : "\n";
  const hasFinalNewline = content.endsWith(newline);

  if (content.length === 0) {
    return {
      lines: [] as string[],
      newline,
      hasFinalNewline: false,
    };
  }

  const lines = content.split(newline);

  if (hasFinalNewline) {
    lines.pop();
  }

  return {
    lines,
    newline,
    hasFinalNewline,
  };
}

function applyHunks(
  original: string[],
  patch: ParsedPatch
): {
  lines: string[];
  summaries: HunkSummary[];
} {
  const result: string[] = [];

  const summaries: HunkSummary[] = [];

  let sourceCursor = 0;

  for (const hunk of patch.hunks) {
    const oldIndex =
      hunk.oldCount === 0
        ? hunk.oldStart
        : hunk.oldStart - 1;

    const newIndex =
      hunk.newCount === 0
        ? hunk.newStart
        : hunk.newStart - 1;

    if (
      oldIndex < 0 ||
      oldIndex < sourceCursor ||
      oldIndex > original.length
    ) {
      reject("invalid or overlapping hunk positions");
    }

    // Validate new coordinates against output position.
    const expectedNewIndex =
      result.length + (oldIndex - sourceCursor);

    if (newIndex !== expectedNewIndex) {
      reject("old/new hunk positions are inconsistent");
    }

    // Copy unchanged lines before the hunk.
    result.push(
      ...original.slice(sourceCursor, oldIndex)
    );

    sourceCursor = oldIndex;

    let added = 0;
    let removed = 0;

    for (const line of hunk.lines) {
      if (line.type === "add") {
        result.push(line.content);
        added++;
        continue;
      }

      const actual = original[sourceCursor];

      if (actual === undefined) {
        reject("hunk references lines beyond end of file");
      }

      if (actual !== line.content) {
        reject(
          `${line.type} mismatch at line ${sourceCursor + 1}: expected ${JSON.stringify(line.content)}, got ${JSON.stringify(actual)}`
        );
      }

      if (line.type === "context") {
        result.push(actual);
      } else {
        removed++;
      }

      sourceCursor++;
    }

    summaries.push({
      header:
        `@@ -${hunk.oldStart},${hunk.oldCount} ` +
        `+${hunk.newStart},${hunk.newCount} @@`,
      added,
      removed,
    });
  }

  // Copy remaining original content.
  result.push(...original.slice(sourceCursor));

  return {
    lines: result,
    summaries,
  };
}

export async function dryRun(
  cwd: string,
  patch: ParsedPatch
): Promise<DryRunResult> {
  // Resolve and validate target.
  const absPath = await resolveTarget(cwd, patch.filePath);

  // Read original bytes.
  const buffer = await fs.readFile(absPath);

  const before = buffer.toString("utf8");

  // Reject binary and invalid UTF-8.
  if (!Buffer.from(before, "utf8").equals(buffer)) {
    reject("binary or invalid UTF-8 files are not supported");
  }

  const {
    lines: originalLines,
    newline,
    hasFinalNewline,
  } = splitFile(before);

  // Apply all hunks in memory.
  const { lines, summaries } = applyHunks(
    originalLines,
    patch
  );

  // Reconstruct while preserving newline convention.
  const after =
    lines.join(newline) +
    (hasFinalNewline ? newline : "");

  return {
    filePath: patch.filePath,
    before,
    after,
    originalHash: hash(buffer),
    hunkSummaries: summaries,
  };
}

// Export for commit.ts
export { hash, resolveTarget };
