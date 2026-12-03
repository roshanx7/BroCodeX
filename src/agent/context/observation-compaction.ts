
import type { Message } from "../types";

const DEFAULT_KEEP_RECENT = 4;
const PLACEHOLDER_PREFIX = "[observation masked —";

function createPlaceholder(content: string): string {
  const lineCount = content.split("\n").length;

  return `${PLACEHOLDER_PREFIX} ${lineCount} lines omitted]`;
}

export function maskOldObservations(
  history: Message[],
  keep = DEFAULT_KEEP_RECENT,
): Message[] {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new Error("keep must be a non-negative integer");
  }

  // Find tool message indices, newest first.
  const toolIndices: number[] = [];

  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "tool") {
      toolIndices.push(i);
    }
  }

  // Preserve the newest `keep` observations.
  const indicesToMask = toolIndices.slice(keep);

  if (indicesToMask.length === 0) {
    return history;
  }

  // Create a shallow copy. Never mutate original history.
  const next = [...history];

  for (const index of indicesToMask) {
    const message = history[index];

    if (message.role !== "tool") continue;

    next[index] = {
      ...message,
      content: createPlaceholder(message.content),
    };
  }

  return next;
}
