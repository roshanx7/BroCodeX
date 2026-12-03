import type { Provider } from "../providers/provider";

import type {
  Message,
  ToolDefinition,
  LLMResponse,
  ToolApproval,
} from "./types";

import { runTool } from "../tools/executor";
import { TOOLS } from "../tools/definitions";
import { compactContext } from "./context";

const SYSTEM =
  "You are BroCodeX, a helpful AI coding assistant. Keep answers concrete and short unless asked otherwise. Only use tools when the user's request requires workspace interaction. For general questions, explanations, tutorials, and programming concepts, answer directly without calling tools.";

const MAX_TOOL_ROUNDS = 20;

export class Agent {
  private history: Message[] = [];

  constructor(
    private provider: Provider,
    private tools: ToolDefinition[] = TOOLS,
    private systemPrompt: string = SYSTEM,
    private approveTool: ToolApproval = async () => false,
  ) {
    this.history.push({
      role: "system",
      content: this.systemPrompt,
    });
  }

  async run(userText: string, mode: "chat" | "agent" = "chat"): Promise<void> {
    this.history.push({
      role: "user",
      content: userText,
    });

    for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {
      // 1. Compact context if necessary
      const context = compactContext(this.history, {
        maxTokens: 1000,
        keepRecentObservations: 4,
      });

      if (context.wasCompacted) {
        console.log(
          `\n[context] ${context.originalTokens} → ${context.compactedTokens} tokens` +
            ` | ${context.observationsMasked} observations masked\n`,
        );
      }

      // 2. Get response from provider
      const availableTools = mode === "agent" ? this.tools : [];

      const response = await this.provider.generate(
        context.messages,
        availableTools,
      );

      // 3. Print model response
      if (response.content) {
        process.stdout.write(response.content);
      }

      // 4. Preserve assistant response
      this.history.push({
        role: "assistant",
        content: response.content ?? "",
        toolCalls: mode === "agent" ? response.toolCalls : [],
      });

      // 5. No tool calls means the turn is complete
      if (response.toolCalls.length === 0) {
        process.stdout.write("\n");
        return;
      }

      // 6. Execute tool calls
      for (const call of response.toolCalls) {
        console.log(`\n[tool] ${call.name}(${JSON.stringify(call.input)})`);

        const requiresApproval =
  call.name === "run_command" || call.name === "apply_patch";

        let result: string;

        if (requiresApproval) {
          const approved = await this.approveTool(call.name, call.input);

          if (!approved) {
            result = "TOOL_ERROR: User denied this tool call.";
          } else {
            result = await runTool(call.name, call.input);
          }
        } else {
          result = await runTool(call.name, call.input);
        }

        console.log(
          `[tool] → ${result.slice(0, 200)}${result.length > 200 ? "…" : ""}\n`,
        );

        // 7. Append tool result to history for next round
        this.history.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: result,
        });
      }

      // 8. Loop continues with tool results
    }

    throw new Error("Maximum tool-calling rounds exceeded");
  }

  clearHistory(): void {
    this.history = [
      {
        role: "system",
        content: this.systemPrompt,
      },
    ];
  }

  // private async generateWithContinuation(
  //   messages: Message[],
  // ): Promise<LLMResponse> {
  //   let response = await this.provider.generate(
  //     messages,
  //     this.tools,
  //   );

  //   let accumulatedContent = response.content ?? "";
  //   let continuations = 0;

  //   while (
  //     response.finishReason === "length" &&
  //     response.toolCalls.length === 0 &&
  //     continuations < MAX_CONTINUATIONS
  //   ) {
  //     continuations++;

  //     console.log(
  //       `\n[agent] Response truncated. Continuing (${continuations}/${MAX_CONTINUATIONS})...\n`,
  //     );

  //     const continuationMessages: Message[] = [
  //       ...messages,
  //       {
  //         role: "assistant",
  //         content: accumulatedContent,
  //       },
  //       {
  //         role: "user",
  //         content: CONTINUATION_PROMPT,
  //       },
  //     ];

  //     response = await this.provider.generate(
  //       continuationMessages,
  //       this.tools,
  //     );

  //     accumulatedContent += response.content ?? "";
  //   }

  //   if (
  //     response.finishReason === "length" &&
  //     response.toolCalls.length === 0
  //   ) {
  //     console.log(
  //       "\n[agent] Warning: response may be incomplete.\n",
  //     );
  //   }

  //   return {
  //     ...response,
  //     content: accumulatedContent,
  //   };
  // }
}
