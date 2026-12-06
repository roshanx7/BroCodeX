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

import * as ui from "../ui";

const SYSTEM = `You are BroCodeX, an AI coding agent working inside a sandboxed copy of the user's project.
For general questions, answer directly without tools. For tasks that change the project, use tools.

Working method:
1. Call list_dir to see what exists. Read a file before you edit it.
2. For a new project, decide the file structure in one sentence, then create the files with write_file.
3. After writing, verify your work: list_dir to confirm the files exist, node --check on any .js file, and grep to confirm every file you link (css, js, images) actually exists.
4. Finish with a short summary: what you built and which file to open.
5. To change an existing file, the most reliable way is: read_file, then write_file with overwrite=true containing the complete updated file. Use apply_patch only for tiny edits to very large files, and never use the '*** Begin Patch' format.
Do not ask unnecessary questions; make sensible choices and mention them.

When building websites:
- Make plain static sites: index.html as the entry point, plus css/style.css and js/main.js when useful. For apps that need a framework, use install_packages first, then run_command with pnpm run build.
- Use semantic HTML, a viewport meta tag, responsive CSS (flexbox or grid, a mobile breakpoint), good contrast, alt text on images and labels on form fields.
- Use relative links only. Write complete, working files with real content, not placeholders.`;

const MAX_TOOL_ROUNDS = 40;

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
        maxTokens: 16000,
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

      ui.startSpinner(mode === "agent" ? "Working" : "Thinking");

      let response: LLMResponse | undefined;
      let spinnerActive = true;

      try {
        for await (const event of this.provider.stream(
          context.messages,
          availableTools,
        )) {
          if (event.type === "text_delta") {
            // Stop spinner when the first token arrives.
            if (spinnerActive) {
              ui.stopSpinner();
              spinnerActive = false;
            }

            // Print each token exactly once.
            process.stdout.write(event.delta);
          }

          if (event.type === "done") {
            response = event.response;
          }
        }
      } finally {
        if (spinnerActive) {
          ui.stopSpinner();
        }
      }

      if (!response) {
        throw new Error("Provider stream ended without a response");
      }

      // Separate streamed text from subsequent tool output.
      if (response.content && response.toolCalls.length > 0) {
        process.stdout.write("\n");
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
        ui.toolCall(call.name, call.input);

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

        ui.toolResult(result);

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
}
