import { getAiBaseUrlError } from "@/lib/ai/url";

export interface AiChatMessage {
  content: string;
  role: "system" | "user" | "assistant";
}

export interface AiProviderConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** Error with a message safe to show in the UI (provider rejections are
 * mapped to readable text rather than leaking raw response bodies). */
export class AiProviderError extends Error {}

const CHAT_TIMEOUT_MS = 30_000;

/** Calls an OpenAI-compatible `/chat/completions` endpoint with fetch — no SDK
 * dependency, so any compatible provider (OpenAI, OpenRouter, Ollama, …) works.
 * Returns the trimmed assistant text. */
export async function chatComplete(
  config: AiProviderConfig,
  messages: AiChatMessage[],
  options?: { maxTokens?: number }
): Promise<string> {
  const baseUrlError = getAiBaseUrlError(config.baseUrl);
  if (baseUrlError) {
    throw new AiProviderError(baseUrlError);
  }
  const url = `${config.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.2,
        ...(options?.maxTokens ? { max_tokens: options.maxTokens } : {}),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new AiProviderError("The AI provider timed out.");
    }
    throw new AiProviderError("Could not reach the AI provider.");
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new AiProviderError("The AI provider rejected the API key.");
    }
    if (res.status === 429) {
      throw new AiProviderError(
        "The AI provider is rate limiting requests — try again shortly."
      );
    }
    throw new AiProviderError(
      `The AI provider returned an error (${res.status}).`
    );
  }

  let data: { choices?: { message?: { content?: unknown } }[] };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new AiProviderError("The AI provider returned an invalid response.");
  }

  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiProviderError("The AI provider returned an empty response.");
  }
  return content.trim();
}
