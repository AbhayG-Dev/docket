import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const selectLimit = vi.fn();
const updateReturning = vi.fn();
const updateWhere = vi.fn((_where: SQL<unknown>) => ({
  returning: updateReturning,
}));
const updateSet = vi.fn((..._args: unknown[]) => ({ where: updateWhere }));
const update = vi.fn((..._args: unknown[]) => ({ set: updateSet }));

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

import {
  getTicketSummary,
  isSummaryGenerationStale,
  SUMMARY_GENERATING_TIMEOUT_MS,
  SUMMARY_TIMEOUT_ERROR,
} from "@/lib/tickets/summaries";

function summaryRow(overrides: Record<string, unknown> = {}) {
  const date = new Date("2026-12-23T10:00:00Z");
  return {
    coveredMessageCount: 3,
    content: "old summary",
    editedAt: null,
    editedById: null,
    editedByName: null,
    error: null,
    generatedAt: date,
    isEdited: false,
    model: "test-model",
    status: "generating",
    ticketId: "t1",
    updatedAt: date,
    ...overrides,
  };
}

describe("ticket summary lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateReturning.mockReset();
  });

  it("treats a generating row older than the timeout as stale", () => {
    const now = Date.now();
    expect(
      isSummaryGenerationStale(
        new Date(now - SUMMARY_GENERATING_TIMEOUT_MS - 1),
        now
      )
    ).toBe(true);
    expect(
      isSummaryGenerationStale(
        new Date(now - SUMMARY_GENERATING_TIMEOUT_MS),
        now
      )
    ).toBe(false);
    expect(isSummaryGenerationStale(new Date(now - 60_000), now)).toBe(false);
  });

  it("turns a stale generating row into a failed summary", async () => {
    const stale = summaryRow({
      editedAt: new Date("2026-12-23T10:00:00Z"),
      editedByName: "Agent",
      isEdited: true,
      updatedAt: new Date(Date.now() - SUMMARY_GENERATING_TIMEOUT_MS - 1000),
    });
    const expired = summaryRow({
      error: SUMMARY_TIMEOUT_ERROR,
      status: "failed",
      updatedAt: new Date(),
    });
    selectLimit.mockResolvedValueOnce([stale]);
    updateReturning.mockResolvedValueOnce([expired]);

    const result = await getTicketSummary("t1");

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        error: SUMMARY_TIMEOUT_ERROR,
        status: "failed",
      })
    );
    const { sql, params } = new PgDialect().sqlToQuery(
      updateWhere.mock.calls[0][0]
    );
    expect(sql).toContain('"status" = $');
    expect(sql).toContain('"updated_at" < $');
    expect(params).toContain("generating");
    expect(result?.status).toBe("failed");
    expect(result?.error).toBe(SUMMARY_TIMEOUT_ERROR);
  });

  it("leaves a fresh generating summary alone", async () => {
    const fresh = summaryRow({ updatedAt: new Date() });
    selectLimit.mockResolvedValueOnce([fresh]);

    const result = await getTicketSummary("t1");

    expect(update).not.toHaveBeenCalled();
    expect(result?.status).toBe("generating");
  });

  it("does not touch non-generating summaries", async () => {
    const ready = summaryRow({ status: "ready" });
    selectLimit.mockResolvedValueOnce([ready]);

    const result = await getTicketSummary("t1");

    expect(update).not.toHaveBeenCalled();
    expect(result?.status).toBe("ready");
  });
});
