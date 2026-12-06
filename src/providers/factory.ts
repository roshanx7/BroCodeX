import type { Config } from "../config";
import type { Provider } from "./provider";

import { GeminiProvider } from "./gemini";
import { OpenAIProvider } from "./openai";
import { GroqProvider } from "./groq";
import { OpenRouterProvider } from "./openrouter";

export function createProvider(config: Config): Provider {
  switch (config.provider) {
    case "gemini":
      return new GeminiProvider(config.apiKey, config.model);
    case "openai":
      return new OpenAIProvider(config.apiKey, config.model);
    case "groq":
      return new GroqProvider(config.apiKey, config.model);
    case "openrouter":
      return new OpenRouterProvider(config.apiKey, config.model);
    default:
      throw new Error(`Unsupported provider: ${String(config.provider)}`);
  }
}