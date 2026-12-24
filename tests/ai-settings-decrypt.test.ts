import { afterEach, describe, expect, it, vi } from "vitest";

const selectLimit = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: selectLimit }),
      }),
    }),
  },
}));

import {
  getAiSummarySettings,
  getAiTranslateSettings,
} from "@/lib/integration-settings";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AI settings decryption failures", () => {
  it("treats undecryptable keys as not configured instead of throwing", async () => {
    selectLimit.mockResolvedValue([
      {
        aiSummaryApiKeyEncrypted: "corrupt-summary-key",
        aiSummaryBaseUrl: "https://ai.example.test/v1",
        aiSummaryModel: "summary-model",
        aiTranslateApiKeyEncrypted: "corrupt-translate-key",
        aiTranslateBaseUrl: "https://ai.example.test/v1",
        aiTranslateModel: "translate-model",
      },
    ]);
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await expect(getAiSummarySettings()).resolves.toBeNull();
    await expect(getAiTranslateSettings()).resolves.toBeNull();

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("AI summary API key"),
      expect.anything()
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("AI translation API key"),
      expect.anything()
    );
  });
});
