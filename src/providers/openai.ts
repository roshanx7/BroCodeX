import OpenAI from "openai";

import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

import type { Provider, ProviderStreamEvent, } from "./provider";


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

  constructor(
  apiKey: string,
  model: string,
  baseURL?: string,
) {
  this.client = new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });

  this.model = model;
}

  async *stream(
    messages: Message[],
    tools: ToolDefinition[],
  ): AsyncGenerator<ProviderStreamEvent> {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages: toOpenAIMessages(messages),
      max_completion_tokens: 2048,
      stream: true,

      ...(tools.length > 0
        ? {
            tools: toOpenAITools(tools),
            tool_choice: "auto" as const,
          }
        : {
            tool_choice: "none" as const,
          }),
    });

    let content = "";
    let finishReason: FinishReason = "unknown";

    // Tool calls arrive in fragments.
    const toolCalls = new Map<
      number,
      {
        id?: string;
        name: string;
        arguments: string;
      }
    >();

    for await (const chunk of stream) {
      const choice = chunk.choices[0];

      if (!choice) continue;

      const delta = choice.delta;

      // 1. Stream text immediately.
      if (delta.content) {
        content += delta.content;

        yield {
          type: "text_delta",
          delta: delta.content,
        };
      }

      // 2. Reconstruct tool calls.
      for (const toolDelta of delta.tool_calls ?? []) {
        const index = toolDelta.index;

        let call = toolCalls.get(index);

        if (!call) {
          call = {
            name: "",
            arguments: "",
          };

          toolCalls.set(index, call);
        }

        if (toolDelta.id) {
          call.id = toolDelta.id;
        }

        if (toolDelta.function?.name) {
          call.name += toolDelta.function.name;
        }

        if (toolDelta.function?.arguments) {
          call.arguments += toolDelta.function.arguments;
        }
      }

      // 3. Capture finish reason.
      if (choice.finish_reason) {
        finishReason = normalizeFinishReason(
          choice.finish_reason,
        );
      }
    }

    // 4. Parse completed tool calls.
    const completedToolCalls: LLMResponse["toolCalls"] =
      Array.from(toolCalls.values()).map((call) => ({
        id: call.id,
        name: call.name,
        input: parseArguments(call.arguments),
      }));

    // 5. Deliver final normalized response.
    yield {
      type: "done",
      response: {
        content: content || undefined,
        toolCalls: completedToolCalls,
        finishReason,
      },
    };
  }
}

