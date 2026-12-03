import { GoogleGenAI, Type } from "@google/genai";

import type { Content, Part, FunctionDeclaration, Schema } from "@google/genai";

import type { Provider } from "./provider";

import type { Message, ToolDefinition, LLMResponse } from "../agent/types";

import type { FinishReason } from "../agent/types";

function normalizeFinishReason(reason?: string): FinishReason {
  switch (reason) {
    case "STOP":
      return "stop";

    case "MAX_TOKENS":
      return "length";

    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "content_filter";

    default:
      return "unknown";
  }
}

// Convert our generic JSON schema to Gemini Schema
function toGeminiSchema(schema: Record<string, unknown>): Schema {
  const typeMap: Record<string, Type> = {
    OBJECT: Type.OBJECT,
    STRING: Type.STRING,
    NUMBER: Type.NUMBER,
    INTEGER: Type.INTEGER,
    BOOLEAN: Type.BOOLEAN,
    ARRAY: Type.ARRAY,
  };

  const type = String(schema.type ?? "OBJECT");

  const properties = schema.properties as
    | Record<string, Record<string, unknown>>
    | undefined;

  const items = schema.items as Record<string, unknown> | undefined;

  return {
    type: typeMap[type] ?? Type.OBJECT,

    ...(typeof schema.description === "string"
      ? { description: schema.description }
      : {}),

    ...(properties
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([key, value]) => [
              key,
              toGeminiSchema(value),
            ]),
          ),
        }
      : {}),

    ...(Array.isArray(schema.required)
      ? { required: schema.required as string[] }
      : {}),

    ...(items ? { items: toGeminiSchema(items) } : {}),

    ...(Array.isArray(schema.enum) ? { enum: schema.enum as string[] } : {}),
  };
}

// Convert generic tool definitions to Gemini declarations
function toGeminiTools(tools: ToolDefinition[]): FunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: toGeminiSchema(tool.parameters),
  }));
}

// Convert internal conversation to Gemini Content[]
function toGeminiMessages(messages: Message[]): Content[] {
  const contents: Content[] = [];

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];

    if (message.role === "system") {
      continue;
    }

    if (message.role === "user") {
      contents.push({
        role: "user",
        parts: [{ text: message.content }],
      });

      continue;
    }

    if (message.role === "assistant") {
      const parts: Part[] = [];

      if (message.content) {
        parts.push({ text: message.content });
      }

      for (const call of message.toolCalls ?? []) {
        const geminiMetadata = call.providerMetadata?.gemini as
          | { thoughtSignature?: string }
          | undefined;

        parts.push({
          functionCall: {
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            args: call.input,
          },

          ...(geminiMetadata?.thoughtSignature
            ? { thoughtSignature: geminiMetadata.thoughtSignature }
            : {}),
        });
      }

      contents.push({
        role: "model",
        parts,
      });

      continue;
    }

    // Group consecutive tool responses into one user message.
    const parts: Part[] = [];

    while (i < messages.length && messages[i].role === "tool") {
      const toolMessage = messages[i];

      if (toolMessage.role !== "tool") break;

      parts.push({
        functionResponse: {
          ...(toolMessage.toolCallId ? { id: toolMessage.toolCallId } : {}),
          name: toolMessage.toolName,
          response: {
            result: toolMessage.content,
          },
        },
      });

      i++;
    }

    i--;

    contents.push({
      role: "user",
      parts,
    });
  }

  return contents;
}

export class GeminiProvider implements Provider {
  private client: GoogleGenAI;
  private model: string;

  constructor(apiKey: string, model: string) {
    this.client = new GoogleGenAI({ apiKey });
    this.model = model;
  }

  async generate(
    messages: Message[],
    tools: ToolDefinition[],
  ): Promise<LLMResponse> {
    // 1. Extract system instructions
    const systemInstruction = messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");

    // 2. Convert messages
    const contents = toGeminiMessages(messages);

    // 3. Convert tools
    const functionDeclarations = toGeminiTools(tools);

    // 4. Call Gemini
    const response = await this.client.models.generateContent({
      model: this.model,
      contents,
      config: {
        systemInstruction: systemInstruction || undefined,
        maxOutputTokens: 2048,

        tools: functionDeclarations.length
          ? [{ functionDeclarations }]
          : undefined,
      },
    });

    // 5. Extract candidate
    const candidate = response.candidates?.[0];

    if (!candidate?.content) {
      throw new Error("Gemini returned no response content");
    }

    const parts = candidate.content.parts ?? [];

    // 6. Extract text
    const content = parts
      .filter((part) => part.text)
      .map((part) => part.text!)
      .join("");

    // 7. Extract function calls
    const toolCalls: LLMResponse["toolCalls"] = parts
      .filter((part) => part.functionCall?.name)
      .map((part) => {
        const call = part.functionCall!;

        return {
          ...(call.id ? { id: call.id } : {}),
          name: call.name!,
          input: (call.args ?? {}) as Record<string, unknown>,

          providerMetadata: {
            gemini: {
              ...(part.thoughtSignature
                ? { thoughtSignature: part.thoughtSignature }
                : {}),
            },
          },
        };
      });

    // 8. Return normalized response
    return {
      content,
      toolCalls,
      finishReason: normalizeFinishReason(
        candidate.finishReason ? String(candidate.finishReason) : undefined,
      ),
    };
  }
}
