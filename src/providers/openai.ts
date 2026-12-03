import OpenAI from "openai";

import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

import type { Provider } from "./provider";


import type {
  Message,
  ToolDefinition,
  LLMResponse,
  FinishReason,
} from "../agent/types";

// Normalize our internal JSON schema to standard JSON Schema.
// Your existing tool definitions use uppercase types for Gemini.
function normalizeSchema(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeSchema);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        key === "type" && typeof nested === "string"
          ? nested.toLowerCase()
          : normalizeSchema(nested),
      ]),
    );
  }

  return value;
}

// Convert generic tools to OpenAI function tools.
function toOpenAITools(
  tools: ToolDefinition[],
): ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normalizeSchema(
        tool.parameters,
      ) as Record<string, unknown>,
    },
  }));
}

// Convert internal messages to OpenAI messages.
function toOpenAIMessages(
  messages: Message[],
): ChatCompletionMessageParam[] {
  const result: ChatCompletionMessageParam[] = [];

  // Fallback IDs for providers that don't supply tool call IDs.
  const pendingIds = new Map<string, string[]>();
  let fallbackId = 0;

  for (const message of messages) {
    if (message.role === "system") {
      result.push({
        role: "system",
        content: message.content,
      });

      continue;
    }

    if (message.role === "user") {
      result.push({
        role: "user",
        content: message.content,
      });

      continue;
    }

    if (message.role === "assistant") {
      const toolCalls = (message.toolCalls ?? []).map((call) => {
        const id = call.id ?? `brocodex_call_${fallbackId++}`;

        if (!call.id) {
          const queue = pendingIds.get(call.name) ?? [];
          queue.push(id);
          pendingIds.set(call.name, queue);
        }

        return {
          id,
          type: "function" as const,
          function: {
            name: call.name,
            arguments: JSON.stringify(call.input),
          },
        };
      });

      result.push({
        role: "assistant",
        content: message.content || null,
        ...(toolCalls.length > 0
          ? { tool_calls: toolCalls }
          : {}),
      });

      continue;
    }

    if (message.role === "tool") {
      const id =
        message.toolCallId ??
        pendingIds.get(message.toolName)?.shift();

      if (!id) {
        throw new Error(
          `Missing tool call ID for ${message.toolName}`,
        );
      }

      result.push({
        role: "tool",
        tool_call_id: id,
        content: message.content,
      });
    }
  }

  return result;
}

// Normalize OpenAI finish reasons.
function normalizeFinishReason(
  reason: string | null,
): FinishReason {
  switch (reason) {
    case "stop":
      return "stop";

    case "length":
      return "length";

    case "tool_calls":
    case "function_call":
      return "tool_calls";

    case "content_filter":
      return "content_filter";

    default:
      return "unknown";
  }
}

// Parse function arguments safely.
function parseArguments(
  argumentsString: string,
): Record<string, unknown> {
  const parsed: unknown = JSON.parse(argumentsString);

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new Error("OpenAI returned invalid tool arguments");
  }

  return parsed as Record<string, unknown>;
}

export class OpenAIProvider implements Provider {
  private client: OpenAI;
  private model: string;

  constructor(apiKey: string, model: string) {
    this.client = new OpenAI({ apiKey });
    this.model = model;
  }

  async generate(
    messages: Message[],
    tools: ToolDefinition[],
  ): Promise<LLMResponse> {
    // 1. Convert messages.
    const openAIMessages = toOpenAIMessages(messages);

    // 2. Convert tools.
    const openAITools = toOpenAITools(tools);

    // 3. Call OpenAI.
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: openAIMessages,
      max_completion_tokens: 2048,

      ...(openAITools.length > 0
  ? {
      tools: openAITools,
      tool_choice: "auto" as const,
    }
  : {
      tool_choice: "none" as const,
    }),
    });

    // 4. Extract response.
    const choice = response.choices[0];

    if (!choice) {
      throw new Error("OpenAI returned no response");
    }

    const message = choice.message;

    // 5. Extract tool calls.
    const toolCalls: LLMResponse["toolCalls"] = (
      message.tool_calls ?? []
    )
      .filter((call) => call.type === "function")
      .map((call) => ({
        id: call.id,
        name: call.function.name,
        input: parseArguments(call.function.arguments),
      }));

    // 6. Return normalized response.
    return {
      content: message.content ?? undefined,
      toolCalls,
      finishReason: normalizeFinishReason(
        choice.finish_reason,
      ),
    };
  }
}
