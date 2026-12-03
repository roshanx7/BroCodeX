
export type Message =
  | {
      role: "system";
      content: string;
    }
  | {
      role: "user";
      content: string;
    }
  | {
      role: "assistant";
      content: string;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId?: string;
      toolName: string;
      content: string;
    };

export interface ToolCall {
  id?: string;
  name: string;
  input: Record<string, unknown>;

  // Provider-specific metadata required for conversation continuity
  providerMetadata?: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMResponse {
  content?: string;
  toolCalls: ToolCall[];
  finishReason?: FinishReason;
}

export interface ProviderConfig {
  apiKey: string;
  model: string;
}

export type FinishReason =
  | "stop"
  | "length"
  | "tool_calls"
  | "content_filter"
  | "unknown";

export type ToolApproval = (
  name: string,
  input: Record<string, unknown>,
) => Promise<boolean>;