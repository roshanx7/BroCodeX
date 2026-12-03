
import type { Message } from "../types";

export function approxTokens(history: Message[]): number {
  let chars = 0;

  for (const message of history) {
    // Text content
    chars += message.content.length;

    // Account for message structure
    chars += 4;

    // Assistant tool calls
    if (message.role === "assistant" && message.toolCalls) {
      for (const call of message.toolCalls) {
        chars += call.name.length;
        chars += JSON.stringify(call.input).length;
        chars += (call.id?.length ?? 0) + 20;

        // Include provider metadata if present
        if (call.providerMetadata) {
          chars += JSON.stringify(call.providerMetadata).length;
        }
      }
    }

    // Tool result metadata
    if (message.role === "tool") {
      chars += message.toolName.length;
      chars += (message.toolCallId?.length ?? 0);
    }
  }

  return Math.ceil(chars / 4);
}
