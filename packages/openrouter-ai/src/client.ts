import OpenAI from "openai";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

let client: OpenAI | null = null;

export function isOpenRouterConfigured(): boolean {
  return Boolean(process.env.OPENROUTER_API_KEY?.trim());
}

export function getOpenRouterClient(): OpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "Model interpretation unavailable: OPENROUTER_API_KEY is not configured.",
    );
  }

  if (client === null) {
    client = new OpenAI({
      baseURL: process.env.OPENROUTER_BASE_URL?.trim() || DEFAULT_BASE_URL,
      apiKey,
    });
  }

  return client;
}

/**
 * Compatibility surface for the public Intelligence modules.
 *
 * The SDK client is created lazily on first provider use. Importing this
 * package therefore remains safe during keyless install, typecheck, build and
 * deterministic tests. The key is read only in a trusted Node process.
 */
export const openrouter = new Proxy({} as OpenAI, {
  get(_target, property) {
    const configured = getOpenRouterClient();
    return Reflect.get(configured, property, configured);
  },
});