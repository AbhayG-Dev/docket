import { createHash } from "node:crypto";
import { AiProviderError, chatComplete } from "@/lib/ai/client";
import {
  buildBatchTranslationMessages,
  buildTranslationMessages,
} from "@/lib/ai/prompts";
import { getAiTranslateSettings } from "@/lib/integration-settings";

export const TRANSLATION_BATCH_MAX_MESSAGES = 15;
export const TRANSLATION_BATCH_MAX_CHARS = 12_000;

export interface TranslationResult {
  language: string;
  translatedContent: string;
}

export interface TranslationInput {
  key: string;
  text: string;
}

/** Cache key component: a stored translation only applies while the source
 * message's text is unchanged. */
export function hashTranslationSource(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function jsonCandidates(raw: string): string[] {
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
  return candidates;
}

function parseTranslationJson(
  raw: string
): { language: string; translation: string } | null {
  for (const candidate of jsonCandidates(raw)) {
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

function parseBatchTranslationJson(
  raw: string,
  expectedIds: number[]
): Map<number, { language: string; translation: string }> | null {
  const expected = new Set(expectedIds);
  for (const candidate of jsonCandidates(raw)) {
    try {
      const parsed = JSON.parse(candidate) as { translations?: unknown };
      if (!Array.isArray(parsed.translations)) {
        continue;
      }
      const results = new Map<
        number,
        { language: string; translation: string }
      >();
      for (const item of parsed.translations) {
        if (!item || typeof item !== "object") {
          continue;
        }
        const entry = item as {
          id?: unknown;
          language?: unknown;
          translation?: unknown;
        };
        if (
          typeof entry.id !== "number" ||
          !expected.has(entry.id) ||
          results.has(entry.id) ||
          typeof entry.language !== "string" ||
          !entry.language.trim() ||
          typeof entry.translation !== "string" ||
          !entry.translation.trim()
        ) {
          continue;
        }
        results.set(entry.id, {
          language: entry.language.trim(),
          translation: entry.translation.trim(),
        });
      }
      if (results.size === expected.size) {
        return results;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function chunkTranslationInputs(
  inputs: TranslationInput[]
): TranslationInput[][] {
  const chunks: TranslationInput[][] = [];
  let current: TranslationInput[] = [];
  let chars = 0;
  for (const input of inputs) {
    if (
      current.length > 0 &&
      (current.length >= TRANSLATION_BATCH_MAX_MESSAGES ||
        chars + input.text.length > TRANSLATION_BATCH_MAX_CHARS)
    ) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(input);
    chars += input.text.length;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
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

/** Translates one already-chunked batch of messages with a single provider call. */
export async function translateTextBatchToEnglish(
  inputs: TranslationInput[]
): Promise<Map<string, TranslationResult & { model: string }>> {
  const settings = await getAiTranslateSettings();
  if (!settings) {
    throw new AiProviderError("AI translation is not configured.");
  }

  const items = inputs.map((input, id) => ({ id, text: input.text }));
  const raw = await chatComplete(
    settings,
    buildBatchTranslationMessages(items)
  );
  const parsed = parseBatchTranslationJson(
    raw,
    items.map((item) => item.id)
  );
  if (!parsed) {
    throw new AiProviderError(
      "The AI provider returned an invalid translation."
    );
  }

  const results = new Map<string, TranslationResult & { model: string }>();
  inputs.forEach((input, id) => {
    const translated = parsed.get(id);
    if (translated) {
      results.set(input.key, {
        language: translated.language,
        translatedContent: translated.translation,
        model: settings.model,
      });
    }
  });
  return results;
}
