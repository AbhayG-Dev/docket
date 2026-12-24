import { afterEach, describe, expect, it, vi } from "vitest";
import { AiProviderError, chatComplete } from "@/lib/ai/client";
import { getAiBaseUrlError } from "@/lib/ai/url";
import { testAiConnection } from "@/lib/integration-test";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI base URL validation", () => {
  it.each([
    "https://api.openai.com/v1",
    "https://localhost:11434/v1",
    "http://localhost:11434/v1",
    "https://[2606:4700:4700::1111]/v1",
  ])("allows %s", (url) => {
    expect(getAiBaseUrlError(url)).toBeNull();
  });

  it.each([
    "http://api.openai.com/v1",
    "http://169.254.169.254/latest/meta-data",
    "https://169.254.169.254/v1",
    "https://10.0.0.5/v1",
    "https://172.16.0.1/v1",
    "https://192.168.1.1/v1",
    "https://127.0.0.1/v1",
    "https://[::1]/v1",
    "https://[::127.0.0.1]/v1",
    "https://[fe80::1]/v1",
    "https://[fc00::1]/v1",
    "https://[fec0::1]/v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://[64:ff9b::169.254.169.254]/v1",
    "https://[2002:a9fe:a9fe::]/v1",
    "https://2130706433/v1",
    "https://metadata.google.internal/v1",
    "https://localhost.localdomain/v1",
    "https://router.home.arpa/v1",
    "https://provider.local/v1",
    "ftp://localhost/v1",
    "http://user:pass@localhost/v1",
    "https://user:pass@localhost/v1",
    "not a url",
  ])("rejects %s", (url) => {
    expect(getAiBaseUrlError(url)).not.toBeNull();
  });
});

describe("AI fetch security", () => {
  it("does not call the provider for a private base URL", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await testAiConnection({
      apiKey: "secret",
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });

    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      chatComplete(
        {
          apiKey: "secret",
          baseUrl: "https://10.0.0.5/v1",
          model: "test-model",
        },
        [{ role: "user", content: "hello" }]
      )
    ).rejects.toBeInstanceOf(AiProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows local Ollama over http://localhost with a request signal", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await testAiConnection({
      apiKey: "k",
      baseUrl: "http://localhost:11434/v1/",
    });

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:11434/v1/models",
      expect.objectContaining({
        redirect: "error",
        signal: expect.any(AbortSignal),
      })
    );
  });

  it("reports a timed-out connection test", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(timeout));

    await expect(
      testAiConnection({
        apiKey: "k",
        baseUrl: "https://ai.example.test/v1",
      })
    ).resolves.toEqual({
      ok: false,
      message: "The AI provider timed out.",
    });
  });
});
