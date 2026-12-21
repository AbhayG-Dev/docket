import { PgDialect } from "drizzle-orm/pg-core";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Reply drafts are private to their author: the markers query must filter by
// the caller in SQL, and the drafts API must expose nothing about anyone
// else's draft.

const getSession = vi.fn();
const where = vi.fn();

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (...args: unknown[]) => where(...args),
      }),
    }),
  },
}));

import { GET } from "@/app/api/tickets/drafts/route";
import { getDraftMarkers } from "@/lib/tickets/reply-drafts";

describe("private reply drafts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("getDraftMarkers filters on the caller's user id in SQL", async () => {
    where.mockResolvedValue([{ ticketId: "t1" }]);
    const result = await getDraftMarkers(["t1", "t2"], "agent-me");

    expect(result).toEqual({ mine: new Set(["t1"]) });
    const { sql, params } = new PgDialect().sqlToQuery(where.mock.calls[0][0]);
    expect(sql).toContain('"user_id" = $');
    expect(params).toContain("agent-me");
  });

  it("getDraftMarkers skips the query for an empty id list", async () => {
    expect(await getDraftMarkers([], "agent-me")).toEqual({ mine: new Set() });
    expect(where).not.toHaveBeenCalled();
  });

  it("GET /api/tickets/drafts returns only the caller's ticket ids", async () => {
    getSession.mockResolvedValue({
      user: { id: "agent-me", role: "agent", banned: false },
    });
    where.mockResolvedValue([{ ticketId: "t1" }]);

    const res = await GET(
      new NextRequest("http://localhost/api/tickets/drafts?ids=t1,t2")
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ticketIds: ["t1"] });
  });
});
