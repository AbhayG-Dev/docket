import { createHash } from "node:crypto";
import { AiProviderError, chatComplete } from "@/lib/ai/client";
import { buildTranslationMessages } from "@/lib/ai/prompts";
import { getAiTranslateSettings } from "@/lib/integration-settings";

export interface TranslationResult {
  language: string;
  translatedContent: string;
}

/** Cache key component: a stored translation only applies while the source
 * message's text is unchanged. */
export function hashTranslationSource(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function parseTranslationJson(
  raw: string
): { language: string; translation: string } | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const candidates = [cleaned];
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first !== -1 && last > first) {
    candidates.push(cleaned.slice(first, last + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        language?: unknown;
        translation?: unknown;
      };
      if (
        typeof parsed.language === "string" &&
        parsed.language.trim() &&
        typeof parsed.translation === "string" &&
        parsed.translation.trim()
      ) {
        return {
          language: parsed.language.trim(),
          translation: parsed.translation.trim(),
        };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

/** Translates plain text into English via the configured translator provider.
 * Throws AiProviderError with a user-safe message on any failure. */
export async function translateTextToEnglish(
  text: string
): Promise<TranslationResult & { model: string }> {
  const settings = await getAiTranslateSettings();
  if (!settings) {
    throw new AiProviderError("AI translation is not configured.");
  }

  const raw = await chatComplete(settings, buildTranslationMessages(text));
  const parsed = parseTranslationJson(raw);
  if (!parsed) {
    throw new AiProviderError(
      "The AI provider returned an invalid translation."
    );
  }
  return {
    language: parsed.language,
    translatedContent: parsed.translation,
    model: settings.model,
  };
}
