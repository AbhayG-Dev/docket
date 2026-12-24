"use client";

import {
  ArrowsClockwiseIcon,
  CaretDownIcon,
  CaretUpIcon,
  PencilSimpleIcon,
  SparkleIcon,
} from "@phosphor-icons/react";
import { formatDistanceToNow } from "date-fns";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TicketSummaryView } from "@/lib/tickets/summaries";
import { cn } from "@/lib/utils";

interface Props {
  aiConfigured: boolean;
  currentMessageCount: number;
  initialSummary: TicketSummaryView | null;
  isAdmin: boolean;
  ticketId: string;
}

function timeAgo(iso: string | null): string {
  if (!iso) {
    return "";
  }
  return formatDistanceToNow(new Date(iso), { addSuffix: true });
}

const PILL_BASE =
  "inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium";

export function TicketSummaryCard({
  ticketId,
  initialSummary,
  currentMessageCount,
  aiConfigured,
  isAdmin,
}: Props) {
  const router = useRouter();
  const [summary, setSummary] = useState<TicketSummaryView | null>(
    initialSummary
  );
  const [requesting, setRequesting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  useEffect(() => {
    setSummary(initialSummary);
  }, [initialSummary]);

  const collapseKey = `docket-summary-collapsed-${ticketId}`;
  useEffect(() => {
    try {
      setCollapsed(windows()?.localStorage.getItem(collapseKey) === "1");
    } catch {
      // localStorage unavailable — stays expanded
    }
  }, [collapseKey]);

  function toggleCollapse() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        windows()?.localStorage.setItem(collapseKey, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }

  // Poll while the worker is generating — covers installs without Pusher
  // Channels (where router.refresh() from realtime isn't available).
  useEffect(() => {
    if (summary?.status !== "generating") {
      return;
    }
    let cancelled = false;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/tickets/${ticketId}/summary`, {
          cache: "no-store",
        });
        if (!res.ok || cancelled) {
          return;
        }
        const data = (await res.json()) as {
          summary: TicketSummaryView | null;
        };
        if (cancelled) {
          return;
        }
        if (data.summary && data.summary.status !== "generating") {
          setSummary(data.summary);
          if (data.summary.status === "failed") {
            toast.error(data.summary.error ?? "Failed to generate summary.");
          }
          router.refresh();
        }
      } catch {
        // transient network error — keep polling
      }
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [summary, ticketId, router]);

  async function startGenerate(options?: { replaceEdited?: boolean }) {
    setRequesting(true);
    try {
      const res = await fetch(
        `/api/tickets/${ticketId}/summary`,
        options?.replaceEdited
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ replaceEdited: true }),
            }
          : { method: "POST" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        status?: string;
      };
      if (!res.ok) {
        toast.error(data.error ?? "Failed to start summary.");
        return;
      }
      setSummary((prev) => ({
        content: prev?.content ?? "",
        coveredMessageCount: prev?.coveredMessageCount ?? 0,
        editedAt: prev?.editedAt ?? null,
        editedByName: prev?.editedByName ?? null,
        error: null,
        generatedAt: prev?.generatedAt ?? new Date().toISOString(),
        isEdited: prev?.isEdited ?? false,
        status: "generating",
      }));
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setRequesting(false);
    }
  }

  function regenerate() {
    if (summary?.isEdited) {
      setConfirmRegenerate(true);
      return;
    }
    void startGenerate();
  }

  function startEdit() {
    if (!summary) {
      return;
    }
    setEditText(summary.content);
    setEditing(true);
  }

  async function saveEdit() {
    if (!editText.trim()) {
      toast.error("Write a summary to save.");
      return;
    }
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/summary`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editText }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        summary?: TicketSummaryView;
      };
      if (!res.ok || !data.summary) {
        toast.error(data.error ?? "Failed to save summary.");
        return;
      }
      setSummary(data.summary);
      setEditing(false);
      toast.success("Summary updated.");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setSavingEdit(false);
    }
  }

  // AI not configured and no saved summary yet: agents see nothing, admins
  // get a pointer to the integration settings.
  if (!summary && !aiConfigured) {
    if (!isAdmin) {
      return null;
    }
    return (
      <p className="text-xs text-base-content-muted">
        Summaries are off.{" "}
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

  // No summary yet — slim call-to-action row.
  if (!summary) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          disabled={requesting}
          onClick={() => void startGenerate()}
          size="sm"
          type="button"
        >
          <SparkleIcon className="size-3.5" />
          {requesting ? "Starting…" : "Summarize ticket"}
        </Button>
        {currentMessageCount > 6 && (
          <span className="text-xs text-base-content-muted">
            Long conversation — get a summary
          </span>
        )}
      </div>
    );
  }

  const generating = summary.status === "generating";
  const failed = summary.status === "failed";
  const staleCount =
    summary.status === "ready"
      ? Math.max(0, currentMessageCount - summary.coveredMessageCount)
      : 0;

  return (
    <div className="rounded-xl border border-primary/25 bg-base-100 p-5 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SparkleIcon className="size-4 text-primary" />
          <span className="text-sm font-medium text-base-content">
            Ticket summary
          </span>
          {generating && (
            <span className={cn(PILL_BASE, "bg-primary/10 text-primary")}>
              Summarizing…
            </span>
          )}
          {failed && (
            <span className={cn(PILL_BASE, "bg-error/10 text-error")}>
              Failed
            </span>
          )}
          {summary.status === "ready" &&
            (staleCount > 0 ? (
              <span className={cn(PILL_BASE, "bg-warning/10 text-warning")}>
                {staleCount} new message{staleCount === 1 ? "" : "s"}
              </span>
            ) : (
              <span className={cn(PILL_BASE, "bg-success/10 text-success")}>
                Up to date
              </span>
            ))}
        </div>

        {!generating && !failed && !editing && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              disabled={requesting}
              onClick={regenerate}
              size="xs"
              type="button"
              variant={staleCount > 0 ? "outline" : "ghost"}
            >
              <ArrowsClockwiseIcon className="size-3" />
              Regenerate
            </Button>
            <Button onClick={startEdit} size="xs" type="button" variant="ghost">
              <PencilSimpleIcon className="size-3" />
              Edit
            </Button>
            <Button
              onClick={toggleCollapse}
              size="xs"
              type="button"
              variant="ghost"
            >
              {collapsed ? (
                <CaretDownIcon className="size-3" />
              ) : (
                <CaretUpIcon className="size-3" />
              )}
              {collapsed ? "Expand" : "Collapse"}
            </Button>
          </div>
        )}
      </div>

      {generating && (
        <div aria-hidden="true" className="mt-4 space-y-2.5">
          <div className="h-2.5 w-[90%] animate-pulse rounded bg-base-300" />
          <div className="h-2.5 w-[75%] animate-pulse rounded bg-base-300" />
          <div className="h-2.5 w-[90%] animate-pulse rounded bg-base-300" />
          <div className="h-2.5 w-[60%] animate-pulse rounded bg-base-300" />
          <p className="pt-1 text-xs text-base-content-muted">
            This can take a few seconds — you can keep reading the ticket.
          </p>
        </div>
      )}

      {failed && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-error/30 bg-error/5 px-3 py-2 text-xs text-error">
          <span>
            Couldn't generate summary —{" "}
            {summary.error ?? "the AI provider failed."}
          </span>
          <Button
            disabled={requesting}
            onClick={regenerate}
            size="xs"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      )}

      {summary.status === "ready" && !collapsed && (
        <>
          {editing ? (
            <>
              <textarea
                className="mt-3 w-full rounded-lg border border-base-300 bg-base-100 p-3 text-sm leading-relaxed text-base-content focus:outline-none focus:ring-1 focus:ring-primary"
                onChange={(e) => setEditText(e.target.value)}
                rows={8}
                value={editText}
              />
              <div className="mt-2 flex justify-end gap-2">
                <Button
                  disabled={savingEdit}
                  onClick={() => setEditing(false)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
                <Button
                  disabled={savingEdit}
                  onClick={() => void saveEdit()}
                  size="xs"
                  type="button"
                >
                  {savingEdit ? "Saving…" : "Save"}
                </Button>
              </div>
            </>
          ) : (
            <div className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-base-content">
              {summary.content}
            </div>
          )}

          {!editing && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-dashed border-base-300 pt-3 text-xs text-base-content-muted">
              <span>
                {summary.isEdited
                  ? `Edited by ${summary.editedByName ?? "an agent"} ${timeAgo(summary.editedAt)} · originally generated ${timeAgo(summary.generatedAt)} from ${summary.coveredMessageCount} messages`
                  : `Generated ${timeAgo(summary.generatedAt)} · from ${summary.coveredMessageCount} messages`}
              </span>
              <span>
                Includes internal notes (agent-only) · AI-generated — verify
                details
              </span>
            </div>
          )}
        </>
      )}

      <Dialog onOpenChange={setConfirmRegenerate} open={confirmRegenerate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Regenerate summary?</DialogTitle>
            <DialogDescription>
              This will replace the manually edited summary with a fresh
              AI-generated one.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter showCloseButton>
            <Button
              onClick={() => {
                setConfirmRegenerate(false);
                void startGenerate({ replaceEdited: true });
              }}
              size="sm"
              type="button"
              variant="destructive"
            >
              Regenerate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Guarded localStorage access (SSR has no window). */
function windows(): Window | null {
  return typeof window === "undefined" ? null : window;
}
