import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const getAiTranslateSettings = vi.fn();
const checkRateLimit = vi.fn();
const publishTicketTranslationCreated = vi.fn();
const translateTextBatchToEnglish = vi.fn();
const select = vi.fn();
const onConflictDoUpdate = vi.fn();
const insertValues = vi.fn((..._args: unknown[]) => ({
  onConflictDoUpdate,
}));
const insert = vi.fn((..._args: unknown[]) => ({ values: insertValues }));

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));
vi.mock("@/lib/db", () => ({
  db: {
    insert: (...args: unknown[]) => insert(...args),
    select: (...args: unknown[]) => select(...args),
  },
}));
vi.mock("@/lib/integration-settings", () => ({
  getAiTranslateSettings: (...args: unknown[]) =>
    getAiTranslateSettings(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));
vi.mock("@/lib/realtime", () => ({
  publishTicketTranslationCreated: (...args: unknown[]) =>
    publishTicketTranslationCreated(...args),
}));
vi.mock("@/lib/tickets/merge", () => ({
  resolveMergedTicketId: (id: string) => Promise.resolve(id),
}));
vi.mock("@/lib/ai/translate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/translate")>();
  return {
    ...actual,
    translateTextBatchToEnglish: (...args: unknown[]) =>
      translateTextBatchToEnglish(...args),
  };
});

import { POST } from "@/app/api/tickets/[id]/translate/route";

function callBulkTranslate(messageKeys: string[]) {
  return POST(
    new NextRequest("http://localhost/api/tickets/t1/translate", {
      body: JSON.stringify({ messageKeys }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
    { params: Promise.resolve({ id: "t1" }) }
  );
}

function descriptionQuery() {
  return {
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve([{ description: "Hola" }]),
      }),
    }),
  };
}

function commentsQuery() {
  return {
    from: () => ({
      where: () => Promise.resolve([{ content: "Bonjour", id: "c1" }]),
    }),
  };
}

function cachedTranslationsQuery() {
  return {
    from: () => ({
      where: () => Promise.resolve([]),
    }),
  };
}

describe("bulk ticket translation route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { banned: false, id: "agent-1", name: "Ava", role: "agent" },
    });
    getAiTranslateSettings.mockResolvedValue({
      apiKey: "saved-key",
      baseUrl: "https://ai.example.test/v1",
      model: "test-model",
    });
    checkRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetInSeconds: 600,
    });
    publishTicketTranslationCreated.mockResolvedValue(undefined);
    onConflictDoUpdate.mockResolvedValue(undefined);
    translateTextBatchToEnglish.mockResolvedValue(
      new Map([
        [
          "description",
          {
            language: "Spanish",
            model: "test-model",
            translatedContent: "Hello",
          },
        ],
        [
          "c1",
          {
            language: "French",
            model: "test-model",
            translatedContent: "Good morning",
          },
        ],
      ])
    );
  });

  it("translates multiple uncached messages in one batch call", async () => {
    select
      .mockReturnValueOnce(descriptionQuery())
      .mockReturnValueOnce(commentsQuery())
      .mockReturnValueOnce(cachedTranslationsQuery());

    const res = await callBulkTranslate(["description", "c1"]);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.results).toEqual({
      c1: { language: "French", translatedContent: "Good morning" },
      description: { language: "Spanish", translatedContent: "Hello" },
    });
    expect(checkRateLimit).toHaveBeenCalledWith({
      action: "ticket_translate",
      count: 1,
      key: "agent-1",
      limit: 30,
      windowMinutes: 10,
    });
    expect(translateTextBatchToEnglish).toHaveBeenCalledWith([
      { key: "description", text: "Hola" },
      { key: "c1", text: "Bonjour" },
    ]);
    expect(insertValues).toHaveBeenCalledTimes(2);
    expect(publishTicketTranslationCreated).toHaveBeenCalledWith("t1");
  });

  it("returns 429 without calling the provider when the batch exceeds the limit", async () => {
    select
      .mockReturnValueOnce(descriptionQuery())
      .mockReturnValueOnce(commentsQuery())
      .mockReturnValueOnce(cachedTranslationsQuery());
    checkRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetInSeconds: 60,
    });

    const res = await callBulkTranslate(["description", "c1"]);

    expect(res.status).toBe(429);
    expect(translateTextBatchToEnglish).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});
