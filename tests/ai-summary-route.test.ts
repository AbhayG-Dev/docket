import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const getTicketSummary = vi.fn();
const publishTicketSummaryUpdated = vi.fn();
const updateReturning = vi.fn();
const updateWhere = vi.fn((_where: SQL<unknown>) => ({
  returning: updateReturning,
}));
const updateSet = vi.fn((..._args: unknown[]) => ({ where: updateWhere }));
const update = vi.fn((..._args: unknown[]) => ({ set: updateSet }));

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: vi.fn().mockResolvedValue([]) }),
      }),
    }),
    update: (...args: unknown[]) => update(...args),
  },
}));
vi.mock("@/lib/integration-settings", () => ({
  getAiSummarySettings: vi.fn(),
}));
vi.mock("@/lib/realtime", () => ({
  publishTicketSummaryUpdated: (...args: unknown[]) =>
    publishTicketSummaryUpdated(...args),
}));
vi.mock("@/lib/tickets/merge", () => ({
  resolveMergedTicketId: (id: string) => Promise.resolve(id),
}));
vi.mock("@/lib/tickets/summaries", () => ({
  getTicketMessageCount: vi.fn(),
  getTicketSummary: (...args: unknown[]) => getTicketSummary(...args),
}));
vi.mock("@/lib/worker/enqueue", () => ({
  enqueueJob: vi.fn(),
}));

import { PATCH } from "@/app/api/tickets/[id]/summary/route";

function historySummary(overrides: Record<string, unknown> = {}) {
  return {
    content: "old summary",
    coveredMessageCount: 3,
    editedAt: null,
    editedByName: null,
    error: null,
    generatedAt: "2026-12-23T10:00:00.000Z",
    isEdited: false,
    status: "ready",
    ...overrides,
  };
}

function patchSummary(body: unknown) {
  return PATCH(
    new NextRequest("http://localhost/api/tickets/t1/summary", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "PATCH",
    }),
    { params: Promise.resolve({ id: "t1" }) }
  );
}

describe("PATCH /api/tickets/[id]/summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateReturning.mockReset();
    getSession.mockResolvedValue({
      user: {
        banned: false,
        id: "agent-1",
        name: "Ava",
        role: "agent",
      },
    });
    publishTicketSummaryUpdated.mockResolvedValue(undefined);
  });

  it("rejects an edit while the summary is generating", async () => {
    getTicketSummary.mockResolvedValueOnce(
      historySummary({ status: "generating" })
    );

    const res = await patchSummary({ content: "edited" });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Summary is still generating. Try again when it finishes.",
    });
    expect(update).not.toHaveBeenCalled();
    expect(publishTicketSummaryUpdated).not.toHaveBeenCalled();
  });

  it("saves a ready edit with a non-generating guard", async () => {
    getTicketSummary
      .mockResolvedValueOnce(historySummary())
      .mockResolvedValueOnce(
        historySummary({
          content: "edited",
          editedAt: "2026-12-23T11:00:00.000Z",
          editedByName: "Ava",
          isEdited: true,
        })
      );
    updateReturning.mockResolvedValueOnce([{ ticketId: "t1" }]);

    const res = await patchSummary({ content: "  edited  " });

    expect(res.status).toBe(200);
    expect((await res.json()).summary).toMatchObject({
      content: "edited",
      isEdited: true,
    });
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "edited",
        editedById: "agent-1",
        editedByName: "Ava",
        isEdited: true,
        status: "ready",
      })
    );
    const { sql, params } = new PgDialect().sqlToQuery(
      updateWhere.mock.calls[0][0]
    );
    expect(sql).toContain("<>");
    expect(params).toContain("generating");
    expect(publishTicketSummaryUpdated).toHaveBeenCalledWith("t1");
  });

  it("returns 409 when the conditional edit loses a race with generation", async () => {
    getTicketSummary.mockResolvedValueOnce(historySummary());
    updateReturning.mockResolvedValueOnce([]);

    const res = await patchSummary({ content: "edited" });

    expect(res.status).toBe(409);
    expect(publishTicketSummaryUpdated).not.toHaveBeenCalled();
  });
});
