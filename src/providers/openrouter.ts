
import { OpenAIProvider } from "./openai";

export class OpenRouterProvider extends OpenAIProvider {
  constructor(apiKey: string, model: string) {
    super(
      apiKey,
      model,
      "https://openrouter.ai/api/v1",
    );
  }
}
