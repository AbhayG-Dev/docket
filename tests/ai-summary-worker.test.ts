import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const selectLimit = vi.fn();
const updateReturning = vi.fn();
const updateWhere = vi.fn((_where: SQL<unknown>) => ({
  returning: updateReturning,
}));
const updateSet = vi.fn((..._args: unknown[]) => ({ where: updateWhere }));
const update = vi.fn((..._args: unknown[]) => ({ set: updateSet }));
const generateTicketSummary = vi.fn();
const publishTicketSummaryUpdated = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: selectLimit }),
      }),
    }),
    update: (...args: unknown[]) => update(...args),
  },
}));
vi.mock("@/lib/ai/summary", () => ({
  generateTicketSummary: (...args: unknown[]) => generateTicketSummary(...args),
}));
vi.mock("@/lib/realtime", () => ({
  publishTicketSummaryUpdated: (...args: unknown[]) =>
    publishTicketSummaryUpdated(...args),
}));

import { AiProviderError } from "@/lib/ai/client";
import { handleTicketSummaryGenerate } from "@/lib/worker/handlers/ticket-summary-generate";

function runJob() {
  return handleTicketSummaryGenerate([
    { data: { ticketId: "t1" } },
  ] as unknown as Parameters<typeof handleTicketSummaryGenerate>[0]);
}

describe("ticket summary worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateReturning.mockReset();
    selectLimit.mockResolvedValue([{ status: "generating" }]);
    publishTicketSummaryUpdated.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("clears edit metadata and only writes while still generating", async () => {
    generateTicketSummary.mockResolvedValue({
      content: "fresh summary",
      coveredMessageCount: 4,
      model: "test-model",
    });
    updateReturning.mockResolvedValueOnce([{ ticketId: "t1" }]);

    await runJob();

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "fresh summary",
        editedAt: null,
        editedById: null,
        editedByName: null,
        isEdited: false,
        status: "ready",
      })
    );
    const { sql, params } = new PgDialect().sqlToQuery(
      updateWhere.mock.calls[0][0]
    );
    expect(sql).toContain('"status" = $');
    expect(params).toContain("generating");
    expect(publishTicketSummaryUpdated).toHaveBeenCalledWith("t1");
  });

  it("does not overwrite an edit when the row is no longer generating", async () => {
    generateTicketSummary.mockResolvedValue({
      content: "stale worker output",
      coveredMessageCount: 4,
      model: "test-model",
    });
    updateReturning.mockResolvedValueOnce([]);

    await runJob();

    expect(publishTicketSummaryUpdated).not.toHaveBeenCalled();
  });

  it("marks a failed run only while the row is still generating", async () => {
    generateTicketSummary.mockRejectedValue(new Error("provider down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runJob();

    spy.mockRestore();
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "Failed to generate summary.",
        status: "failed",
      })
    );
    const { sql } = new PgDialect().sqlToQuery(updateWhere.mock.calls[0][0]);
    expect(sql).toContain('"status" = $');
  });

  it("keeps a safe AI provider error message for agents", async () => {
    generateTicketSummary.mockRejectedValue(
      new AiProviderError("The AI provider rejected the API key.")
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runJob();

    spy.mockRestore();
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "The AI provider rejected the API key.",
        status: "failed",
      })
    );
  });
});
