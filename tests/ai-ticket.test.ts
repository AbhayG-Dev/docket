import { afterEach, describe, expect, it, vi } from "vitest";
import { AiProviderError, chatComplete } from "@/lib/ai/client";
import {
  buildSummaryMessages,
  buildTranslationMessages,
} from "@/lib/ai/prompts";
import { buildTranscript, type TranscriptComment } from "@/lib/ai/summary";
import {
  hashTranslationSource,
  translateTextToEnglish,
} from "@/lib/ai/translate";
import { testAiConnection } from "@/lib/integration-test";

vi.mock("@/lib/integration-settings", () => ({
  getAiTranslateSettings: vi.fn().mockResolvedValue({
    apiKey: "test-key",
    baseUrl: "https://ai.example.test/v1",
    model: "test-model",
  }),
}));
vi.mock("@/lib/ai/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/client")>();
  return { ...actual, chatComplete: vi.fn() };
});

const mockedChat = vi.mocked(chatComplete);

afterEach(() => {
  mockedChat.mockReset();
  vi.unstubAllGlobals();
});

function comment(
  overrides: Partial<TranscriptComment> & { content: string }
): TranscriptComment {
  return {
    authorName: "Ava",
    authorRole: "customer",
    createdAt: new Date("2026-01-02T10:00:00Z"),
    isInternal: false,
    ...overrides,
  };
}

describe("buildTranscript", () => {
  it("formats comments oldest to newest with role labels", () => {
    const { text, truncated } = buildTranscript([
      comment({ content: "Cannot log in" }),
      comment({
        authorName: "Sam",
        authorRole: "agent",
        content: "Checking now",
      }),
      comment({
        authorName: "Sam",
        authorRole: "agent",
        content: "Reset the cache",
        isInternal: true,
      }),
    ]);
    expect(truncated).toBe(false);
    expect(text).toBe(
      [
        "[2026-01-02] Customer — Ava: Cannot log in",
        "[2026-01-02] Agent — Sam: Checking now",
        "[2026-01-02] Internal note — Sam (internal note): Reset the cache",
      ].join("\n")
    );
  });

  it("skips comments with no visible text", () => {
    const { text } = buildTranscript([comment({ content: "   " })]);
    expect(text).toBe("");
  });

  it("keeps the newest messages and notes how many older ones were dropped", () => {
    const { text, truncated } = buildTranscript(
      [
        comment({ content: "first message" }),
        comment({ content: "second message" }),
        comment({ content: "third message" }),
      ],
      "[2026-01-02] Customer — Ava: third message".length + 1
    );
    expect(truncated).toBe(true);
    expect(text).toBe(
      [
        "[2 earlier message(s) omitted]",
        "[2026-01-02] Customer — Ava: third message",
      ].join("\n")
    );
  });
});

describe("hashTranslationSource", () => {
  it("is stable and changes with the message text", () => {
    expect(hashTranslationSource("Hola")).toBe(hashTranslationSource("Hola"));
    expect(hashTranslationSource("Hola")).not.toBe(
      hashTranslationSource("Hola ")
    );
    expect(hashTranslationSource("Hola")).toHaveLength(64);
  });
});

describe("translateTextToEnglish", () => {
  it("parses plain and fenced JSON responses", async () => {
    mockedChat.mockResolvedValueOnce(
      '```json\n{"language":"Spanish","translation":"Hello there"}\n```'
    );
    await expect(translateTextToEnglish("Hola")).resolves.toEqual({
      language: "Spanish",
      translatedContent: "Hello there",
      model: "test-model",
    });

    mockedChat.mockResolvedValueOnce(
      'Sure! {"language":"French","translation":"Good morning"}'
    );
    await expect(translateTextToEnglish("Bonjour")).resolves.toEqual({
      language: "French",
      translatedContent: "Good morning",
      model: "test-model",
    });
  });

  it("rejects a response that is not valid translation JSON", async () => {
    mockedChat.mockResolvedValueOnce("just some text");
    await expect(translateTextToEnglish("Hola")).rejects.toBeInstanceOf(
      AiProviderError
    );
  });
});

describe("prompts", () => {
  it("marks ticket content as untrusted and includes truncation note", () => {
    const messages = buildSummaryMessages({
      subject: "Login broken",
      description: "Cannot log in",
      transcript: "thread",
      truncated: true,
    });
    expect(messages[0].content).toContain("untrusted data");
    expect(messages[0].content).toContain("Issue:");
    expect(messages[1].content).toContain("older messages were omitted");
  });

  it("asks for JSON with language and translation", () => {
    const messages = buildTranslationMessages("Hola");
    expect(messages[0].content).toContain('"language"');
    expect(messages[0].content).toContain("untrusted data");
    expect(messages[1].content).toBe("Hola");
  });
});

describe("testAiConnection", () => {
  it("accepts a 200 from /models", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      testAiConnection({ apiKey: "k", baseUrl: "https://ai.example.test/v1/" })
    ).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://ai.example.test/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer k" },
      })
    );
  });

  it("reports rejected keys and unexpected statuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 401 }))
    );
    const rejected = await testAiConnection({
      apiKey: "k",
      baseUrl: "https://ai.example.test/v1",
    });
    expect(rejected).toEqual({
      ok: false,
      message: "The provider rejected this API key.",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 500 }))
    );
    const failed = await testAiConnection({
      apiKey: "k",
      baseUrl: "https://ai.example.test/v1",
    });
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("500");
  });

  it("reports unreachable providers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(
      testAiConnection({ apiKey: "k", baseUrl: "https://ai.example.test/v1" })
    ).resolves.toEqual({
      ok: false,
      message: "Could not reach the AI provider.",
    });
  });
});
