
import type { Hunk, ParsedPatch } from "./types";

const HUNK_RE =
  /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;

function reject(message: string): never {
  throw new Error(`PATCH_REJECTED: ${message}`);
}

export function parsePatch(diff: string): ParsedPatch {
  if (!diff.trim()) {
    reject("empty patch");
  }

  const normalized = diff.replace(/\r\n/g, "\n");

  if (normalized.includes("\r")) {
    reject("unsupported patch line endings");
  }

  const lines = normalized.split("\n");

  // Remove only the final empty element caused by a trailing newline.
  if (lines.at(-1) === "") {
    lines.pop();
  }

  if (lines.length < 3) {
    reject("incomplete patch");
  }

  // Exactly one header pair.
  const oldHeader = lines[0].match(/^--- a\/(.+)$/);
  const newHeader = lines[1].match(/^\+\+\+ b\/(.+)$/);

  if (!oldHeader || !newHeader) {
    reject("invalid file header pair");
  }

  const filePath = oldHeader[1];

  if (filePath !== newHeader[1]) {
    reject("patch must target exactly one file");
  }

  if (
    filePath.includes("\\") ||
    filePath.includes("\0") ||
    filePath.startsWith("/") ||
    filePath.split("/").some(
      (part) => part === "." || part === ".." || part === ""
    )
  ) {
    reject("invalid or unsafe file path");
  }

  const hunks: Hunk[] = [];

  let current: Hunk | null = null;
  let oldCount = 0;
  let newCount = 0;

  function finishHunk() {
    if (!current) return;

    if (
      oldCount !== current.oldCount ||
      newCount !== current.newCount
    ) {
      reject(
        `hunk count mismatch: expected -${current.oldCount}/+${current.newCount}, got -${oldCount}/+${newCount}`
      );
    }

    hunks.push(current);
    current = null;
    oldCount = 0;
    newCount = 0;
  }

  for (let i = 2; i < lines.length; i++) {
    const line = lines[i];

    const match = line.match(HUNK_RE);

    if (match) {
      finishHunk();

      current = {
        oldStart: Number(match[1]),
        oldCount:
          match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newCount:
          match[4] === undefined ? 1 : Number(match[4]),
        lines: [],
      };

      continue;
    }

    if (line.startsWith("@@")) {
      reject(`invalid hunk header at patch line ${i + 1}`);
    }

    if (!current) {
      reject(`unexpected content at patch line ${i + 1}`);
    }

    if (line.startsWith("\\ No newline at end of file")) {
      reject("no-newline markers are not supported");
    }

    const prefix = line[0];
    const content = line.slice(1);

    if (prefix === " ") {
      current.lines.push({ type: "context", content });
      oldCount++;
      newCount++;
    } else if (prefix === "-") {
      current.lines.push({ type: "remove", content });
      oldCount++;
    } else if (prefix === "+") {
      current.lines.push({ type: "add", content });
      newCount++;
    } else {
      reject(`invalid hunk line at patch line ${i + 1}`);
    }
  }

  finishHunk();

  if (hunks.length === 0) {
    reject("no hunks in patch");
  }

  return { filePath, hunks };
}
