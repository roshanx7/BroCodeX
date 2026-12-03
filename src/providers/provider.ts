
import type {
  Message,
  ToolDefinition,
  LLMResponse,
} from "../agent/types";

export interface Provider {
  generate(
    messages: Message[],
    tools: ToolDefinition[]
  ): Promise<LLMResponse>;
}
