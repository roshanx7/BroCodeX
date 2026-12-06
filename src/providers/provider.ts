import type {
  Message,
  ToolDefinition,
  LLMResponse,
} from "../agent/types";

export type ProviderStreamEvent =
  | {
      type: "text_delta";
      delta: string;
    }
  | {
      type: "done";
      response: LLMResponse;
    };

export interface Provider {
  stream(
    messages: Message[],
    tools: ToolDefinition[],
  ): AsyncGenerator<ProviderStreamEvent>;
}
