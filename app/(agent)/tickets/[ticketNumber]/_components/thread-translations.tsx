"use client";

import { TranslateIcon } from "@phosphor-icons/react";
import Link from "next/link";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Button } from "@/components/ui/button";

export interface TranslationInfo {
  language: string;
  translatedContent: string;
}

interface TranslationsContextValue {
  aiConfigured: boolean;
  errors: Record<string, string>;
  hidden: Record<string, boolean>;
  hideAll: boolean;
  inFlight: Record<string, boolean>;
  setHidden: (messageKey: string, hidden: boolean) => void;
  setHideAll: (value: boolean) => void;
  translate: (messageKey: string) => Promise<void>;
  translateMany: (messageKeys: string[]) => Promise<boolean>;
  translations: Record<string, TranslationInfo>;
}

const TranslationsContext = createContext<TranslationsContextValue | null>(
  null
);

function useTranslations(): TranslationsContextValue {
  const ctx = useContext(TranslationsContext);
  if (!ctx) {
    throw new Error(
      "useTranslations must be used inside ThreadTranslationsProvider"
    );
  }
  return ctx;
}

interface ProviderProps {
  aiConfigured: boolean;
  children: ReactNode;
  initialTranslations: Record<string, TranslationInfo>;
  ticketId: string;
}

function windows(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** Owns the per-ticket translation cache in client state, seeded from the
 * server and kept in sync on refreshes (realtime `translation.created`). */
export function ThreadTranslationsProvider({
  ticketId,
  aiConfigured,
  initialTranslations,
  children,
}: ProviderProps) {
  const [translations, setTranslations] =
    useState<Record<string, TranslationInfo>>(initialTranslations);
  const [inFlight, setInFlight] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hideAll, setHideAllState] = useState(false);
  const [hidden, setHiddenState] = useState<Record<string, boolean>>({});

  const hideAllKey = `docket-translations-hidden-${ticketId}`;
  const hiddenMapKey = `docket-translations-message-hidden-${ticketId}`;

  useEffect(() => {
    setTranslations(initialTranslations);
  }, [initialTranslations]);

  useEffect(() => {
    const w = windows();
    if (!w) {
      return;
    }
    try {
      setHideAllState(w.localStorage.getItem(hideAllKey) === "1");
      const raw = w.localStorage.getItem(hiddenMapKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          setHiddenState(parsed as Record<string, boolean>);
        }
      }
    } catch {
      // localStorage unavailable — defaults apply
    }
  }, [hideAllKey, hiddenMapKey]);

  const setHideAll = useCallback(
    (value: boolean) => {
      setHideAllState(value);
      try {
        windows()?.localStorage.setItem(hideAllKey, value ? "1" : "0");
      } catch {
        // ignore
      }
    },
    [hideAllKey]
  );

  const setHidden = useCallback(
    (messageKey: string, value: boolean) => {
      setHiddenState((prev) => {
        const next = { ...prev };
        if (value) {
          next[messageKey] = true;
        } else {
          delete next[messageKey];
        }
        try {
          windows()?.localStorage.setItem(hiddenMapKey, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [hiddenMapKey]
  );

  const translate = useCallback(
    async (messageKey: string) => {
      if (!messageKey) {
        return;
      }
      setErrors((prev) => {
        if (!(messageKey in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[messageKey];
        return next;
      });
      setInFlight((prev) => ({ ...prev, [messageKey]: true }));
      try {
        const res = await fetch(`/api/tickets/${ticketId}/translate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messageKey }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          language?: string;
          translatedContent?: string;
        };
        if (!res.ok || !data.language || !data.translatedContent) {
          setErrors((prev) => ({
            ...prev,
            [messageKey]: data.error ?? "Translation failed.",
          }));
          return;
        }
        setTranslations((prev) => ({
          ...prev,
          [messageKey]: {
            language: data.language as string,
            translatedContent: data.translatedContent as string,
          },
        }));
      } catch {
        setErrors((prev) => ({
          ...prev,
          [messageKey]: "Network error. Please try again.",
        }));
      } finally {
        setInFlight((prev) => {
          if (!prev[messageKey]) {
            return prev;
          }
          const next = { ...prev };
          delete next[messageKey];
          return next;
        });
      }
    },
    [ticketId]
  );

  const translateMany = useCallback(
    async (messageKeys: string[]): Promise<boolean> => {
      const keys = Array.from(new Set(messageKeys.filter(Boolean)));
      if (keys.length === 0) {
        return true;
      }
      setErrors((prev) => {
        const next = { ...prev };
        for (const key of keys) {
          delete next[key];
        }
        return next;
      });
      setInFlight((prev) => {
        const next = { ...prev };
        for (const key of keys) {
          next[key] = true;
        }
        return next;
      });
      try {
        const res = await fetch(`/api/tickets/${ticketId}/translate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messageKeys: keys }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          results?: Record<
            string,
            {
              error?: string;
              language?: string;
              translatedContent?: string;
            }
          >;
        };
        if (!res.ok) {
          const message = data.error ?? "Translation failed.";
          setErrors((prev) => {
            const next = { ...prev };
            for (const key of keys) {
              next[key] = message;
            }
            return next;
          });
          return false;
        }
        const results = data.results ?? {};
        setTranslations((prev) => {
          const next = { ...prev };
          for (const key of keys) {
            const item = results[key];
            if (item?.language && item.translatedContent) {
              next[key] = {
                language: item.language,
                translatedContent: item.translatedContent,
              };
            }
          }
          return next;
        });
        setErrors((prev) => {
          const next = { ...prev };
          for (const key of keys) {
            const item = results[key];
            if (item?.language && item.translatedContent) {
              delete next[key];
            } else if (item?.error) {
              next[key] = item.error;
            }
          }
          return next;
        });
        return true;
      } catch {
        setErrors((prev) => {
          const next = { ...prev };
          for (const key of keys) {
            next[key] = "Network error. Please try again.";
          }
          return next;
        });
        return false;
      } finally {
        setInFlight((prev) => {
          const next = { ...prev };
          for (const key of keys) {
            delete next[key];
          }
          return next;
        });
      }
    },
    [ticketId]
  );

  const value = useMemo<TranslationsContextValue>(
    () => ({
      aiConfigured,
      errors,
      hidden,
      hideAll,
      inFlight,
      setHidden,
      setHideAll,
      translate,
      translateMany,
      translations,
    }),
    [
      aiConfigured,
      errors,
      hidden,
      hideAll,
      inFlight,
      setHidden,
      setHideAll,
      translate,
      translateMany,
      translations,
    ]
  );

  return (
    <TranslationsContext.Provider value={value}>
      {children}
    </TranslationsContext.Provider>
  );
}

/** Thread-level controls above the messages: "Translate all to English" and a
 * master Show/Hide toggle once at least one message has a translation. */
export function ThreadTranslateToolbar({
  isAdmin,
  messageKeys,
}: {
  isAdmin: boolean;
  messageKeys: string[];
}) {
  const ctx = useTranslations();
  const [busy, setBusy] = useState(false);

  if (messageKeys.length === 0) {
    return null;
  }

  if (!ctx.aiConfigured) {
    if (!isAdmin) {
      return null;
    }
    return (
      <p className="text-xs text-base-content-muted">
        Translations are off.{" "}
        <Link
          className="text-primary hover:underline"
          href="/admin/integrations"
        >
          Configure AI in Admin → Integrations
        </Link>
        .
      </p>
    );
  }

  const untranslated = messageKeys.filter((key) => !ctx.translations[key]);
  const anyTranslated = Object.keys(ctx.translations).length > 0;

  async function translateAll() {
    const queue = [...untranslated];
    if (queue.length === 0) {
      return;
    }
    setBusy(true);
    try {
      for (let i = 0; i < queue.length; i += 100) {
        const ok = await ctx.translateMany(queue.slice(i, i + 100));
        if (!ok) {
          break;
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-base-content-muted">
      <span>
        {messageKeys.length} message{messageKeys.length === 1 ? "" : "s"}
      </span>
      <div className="flex items-center gap-2">
        {anyTranslated && (
          <Button
            onClick={() => ctx.setHideAll(!ctx.hideAll)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {ctx.hideAll ? "Show translations" : "Hide translations"}
          </Button>
        )}
        {untranslated.length > 0 && (
          <Button
            disabled={busy}
            onClick={() => void translateAll()}
            size="xs"
            type="button"
            variant="outline"
          >
            <TranslateIcon className="size-3.5" />
            {busy ? "Translating…" : "Translate all to English"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Small action in a message's meta row: Translate button → spinner →
 * "Translated ✓" (or "In English" when the model says it's already English). */
export function MessageTranslateAction({ messageKey }: { messageKey: string }) {
  const ctx = useTranslations();
  if (!ctx.aiConfigured) {
    return null;
  }

  const translation = ctx.translations[messageKey];
  if (translation) {
    if (translation.language.toLowerCase() === "english") {
      return (
        <span className="shrink-0 text-xs text-base-content-muted">
          In English
        </span>
      );
    }
    return (
      <span className="shrink-0 text-xs font-medium text-success">
        Translated ✓
      </span>
    );
  }

  if (ctx.inFlight[messageKey]) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-base-content-muted">
        <span className="inline-block size-3 animate-spin rounded-full border-2 border-base-300 border-t-primary" />
        Translating…
      </span>
    );
  }

  return (
    <button
      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-base-content-muted transition-colors hover:bg-base-200 hover:text-base-content"
      onClick={() => void ctx.translate(messageKey)}
      title="Translate to English"
      type="button"
    >
      <TranslateIcon className="size-3.5" />
      Translate
    </button>
  );
}

/** Rendered inside the message bubble: the English translation block below the
 * original text, with its source-language label and a Hide/Show toggle. */
export function MessageTranslation({ messageKey }: { messageKey: string }) {
  const ctx = useTranslations();
  const hidden = Boolean(ctx.hidden[messageKey]);

  const translation = ctx.translations[messageKey];
  const error = ctx.errors[messageKey];

  if (!translation) {
    if (!error) {
      return null;
    }
    return (
      <div className="mt-2 text-xs text-error">
        Couldn't translate — {error}{" "}
        <button
          className="underline hover:no-underline"
          onClick={() => void ctx.translate(messageKey)}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }

  if (translation.language.toLowerCase() === "english" || ctx.hideAll) {
    return null;
  }

  return (
    <div className="mt-3 border-t border-dashed border-base-300 pt-2.5">
      <div className="mb-1 flex items-center gap-1.5 text-2xs font-medium text-primary">
        <TranslateIcon className="size-3" />
        Translated from {translation.language} · Auto
        <button
          className="ml-auto text-base-content-muted hover:text-base-content"
          onClick={() => ctx.setHidden(messageKey, !hidden)}
          type="button"
        >
          {hidden ? "Show translation" : "Hide translation"}
        </button>
      </div>
      {!hidden && (
        <div className="whitespace-pre-wrap text-sm text-base-content">
          {translation.translatedContent}
        </div>
      )}
    </div>
  );
}
