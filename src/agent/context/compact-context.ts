
import type { Message } from "../types";
import { approxTokens } from "./token-estimation";
import { maskOldObservations } from "./observation-compaction";

export interface CompactContextOptions {
  maxTokens: number;
  keepRecentObservations?: number;
}

export interface CompactContextResult {
  messages: Message[];
  originalTokens: number;
  compactedTokens: number;
  observationsMasked: number;
  wasCompacted: boolean;
}

export function compactContext(
  history: Message[],
  options: CompactContextOptions,
): CompactContextResult {
  const {
    maxTokens,
    keepRecentObservations = 4,
  } = options;

  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new Error("maxTokens must be greater than zero");
  }

  // 1. Estimate original context size.
  const originalTokens = approxTokens(history);

  // 2. No compaction needed.
  if (originalTokens <= maxTokens) {
    return {
      messages: history,
      originalTokens,
      compactedTokens: originalTokens,
      observationsMasked: 0,
      wasCompacted: false,
    };
  }

  // 3. Mask older tool observations.
  const messages = maskOldObservations(
    history,
    keepRecentObservations,
  );

  // 4. Estimate compacted context size.
  const compactedTokens = approxTokens(messages);

  // 5. Count masked observations.
  const observationsMasked = messages.filter(
    (message, index) =>
      message.role === "tool" &&
      history[index].role === "tool" &&
      history[index].content !== message.content,
  ).length;

  return {
    messages,
    originalTokens,
    compactedTokens,
    observationsMasked,
    wasCompacted: observationsMasked > 0,
  };
}
