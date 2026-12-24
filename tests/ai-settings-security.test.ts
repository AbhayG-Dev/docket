import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const testAiConnection = vi.fn();
const getAiSummarySettings = vi.fn();
const getAiTranslateSettings = vi.fn();
const selectLimit = vi.fn();
const onConflictDoUpdate = vi.fn();
const insertValues = vi.fn((..._args: unknown[]) => ({ onConflictDoUpdate }));
const insert = vi.fn((..._args: unknown[]) => ({ values: insertValues }));

vi.mock("@/lib/authz", () => ({
  requireAdminFromRequest: () => ({
    email: "admin@example.com",
    id: "admin-1",
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    insert: (...args: unknown[]) => insert(...args),
    select: () => ({
      from: () => ({
        where: () => ({ limit: selectLimit }),
      }),
    }),
  },
}));
vi.mock("@/lib/integration-test", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/integration-test")>();
  return {
    ...actual,
    testAiConnection: (...args: unknown[]) => testAiConnection(...args),
  };
});
vi.mock("@/lib/integration-settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/integration-settings")>();
  return {
    ...actual,
    getAiSummarySettings: (...args: unknown[]) => getAiSummarySettings(...args),
    getAiTranslateSettings: (...args: unknown[]) =>
      getAiTranslateSettings(...args),
  };
});
vi.mock("@/lib/web-push", () => ({
  clearAllWebPushSubscriptions: vi.fn(),
  testWebPushKeys: vi.fn(),
}));

import { POST as testAiProvider } from "@/app/api/admin/integration-settings/ai/[kind]/test/route";
import { PATCH as patchIntegrationSettings } from "@/app/api/admin/integration-settings/route";
import { decryptSecret, encryptSecret } from "@/lib/crypto";

function callTestAi(kind: "summary" | "translator", body: unknown) {
  return testAiProvider(
    new NextRequest(
      `http://localhost/api/admin/integration-settings/ai/${kind}/test`,
      {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      }
    ),
    { params: Promise.resolve({ kind }) }
  );
}

function callPatch(body: unknown) {
  return patchIntegrationSettings(
    new NextRequest("http://localhost/api/admin/integration-settings", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    })
  );
}

function savedSettings() {
  return {
    aiSummaryApiKeyEncrypted: encryptSecret("saved-key"),
    aiSummaryBaseUrl: "https://saved.example/v1",
    aiSummaryModel: "saved-model",
  };
}

describe("AI provider settings security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAiSummarySettings.mockResolvedValue({
      apiKey: "saved-key",
      baseUrl: "https://saved.example/v1",
      model: "saved-model",
    });
    getAiTranslateSettings.mockResolvedValue({
      apiKey: "saved-key",
      baseUrl: "https://saved.example/v1",
      model: "saved-model",
    });
    testAiConnection.mockResolvedValue({
      message: "Connected and authenticated successfully.",
      ok: true,
    });
    selectLimit.mockResolvedValue([savedSettings()]);
    onConflictDoUpdate.mockResolvedValue(undefined);
  });

  it.each(["summary", "translator"] as const)(
    "rejects reusing the saved %s key for a different base URL",
    async (kind) => {
      const res = await callTestAi(kind, {
        baseUrl: "https://attacker.example/v1",
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        message: "Re-enter the API key to test a different base URL.",
        ok: false,
      });
      expect(testAiConnection).not.toHaveBeenCalled();
    }
  );

  it("reuses the saved key when the base URL only differs by trailing slash", async () => {
    const res = await callTestAi("summary", {
      baseUrl: "https://saved.example/v1/",
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).toHaveBeenCalledWith({
      apiKey: "saved-key",
      baseUrl: "https://saved.example/v1/",
    });
  });

  it("allows a newly entered key for a different test URL", async () => {
    const res = await callTestAi("summary", {
      apiKey: "new-key",
      baseUrl: "https://new.example/v1",
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).toHaveBeenCalledWith({
      apiKey: "new-key",
      baseUrl: "https://new.example/v1",
    });
  });

  it("rejects a PATCH that changes the base URL without re-entering the key", async () => {
    const res = await callPatch({
      aiSummary: {
        baseUrl: "https://attacker.example/v1",
        model: "saved-model",
      },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Re-enter the API key when changing the base URL.",
    });
    expect(testAiConnection).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("allows a base URL change when a new key is entered", async () => {
    const res = await callPatch({
      aiSummary: {
        apiKey: "new-key",
        baseUrl: "https://new.example/v1",
      },
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).toHaveBeenCalledWith({
      apiKey: "new-key",
      baseUrl: "https://new.example/v1",
    });
    expect(insert).toHaveBeenCalled();
  });

  it("still allows model changes that reuse the saved key on the same URL", async () => {
    const res = await callPatch({
      aiSummary: { model: "new-model" },
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).toHaveBeenCalledWith({
      apiKey: "saved-key",
      baseUrl: "https://saved.example/v1",
    });
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ aiSummaryModel: "new-model" })
    );
  });

  it("allows clearing the section while removing its saved key", async () => {
    const res = await callPatch({
      aiSummary: { apiKey: "", baseUrl: "", model: "" },
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).not.toHaveBeenCalled();
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        aiSummaryApiKeyEncrypted: null,
        aiSummaryBaseUrl: null,
        aiSummaryModel: null,
      })
    );
  });

  it("rejects a private base URL on the test route", async () => {
    const res = await callTestAi("summary", {
      apiKey: "key",
      baseUrl: "http://169.254.169.254/latest/meta-data",
    });

    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
    expect(testAiConnection).not.toHaveBeenCalled();
  });

  it("rejects saving a private base URL", async () => {
    const res = await callPatch({
      aiSummary: {
        apiKey: "new-key",
        baseUrl: "https://10.0.0.5/v1",
      },
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("private or link-local");
    expect(testAiConnection).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("rejects saving a plain HTTP base URL", async () => {
    const res = await callPatch({
      aiSummary: {
        apiKey: "new-key",
        baseUrl: "http://api.openai.com/v1",
      },
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Use an HTTPS base URL");
    expect(testAiConnection).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("does not crash when the saved API key cannot be decrypted", async () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    selectLimit.mockResolvedValueOnce([
      {
        aiSummaryApiKeyEncrypted: "corrupt-key",
        aiSummaryBaseUrl: "https://saved.example/v1",
        aiSummaryModel: "saved-model",
      },
    ]);

    const res = await callPatch({ aiSummary: { model: "new-model" } });

    expect(res.status).toBe(200);
    expect(testAiConnection).not.toHaveBeenCalled();
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        aiSummaryLastTestError: "Could not decrypt the saved API key.",
        aiSummaryLastTestOk: false,
        aiSummaryModel: "new-model",
      })
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("AI summary API key"),
      expect.anything()
    );
    errorSpy.mockRestore();
  });

  it("trims the API key before encrypting and testing it", async () => {
    const res = await callPatch({
      aiSummary: { apiKey: "  new-key\n" },
    });

    expect(res.status).toBe(200);
    expect(testAiConnection).toHaveBeenCalledWith({
      apiKey: "new-key",
      baseUrl: "https://saved.example/v1",
    });
    const values = insertValues.mock.calls[0][0] as {
      aiSummaryApiKeyEncrypted: string;
    };
    expect(decryptSecret(values.aiSummaryApiKeyEncrypted)).toBe("new-key");
  });
});
