import {
  ArrowLeftIcon,
  CaretLeftIcon,
  CaretRightIcon,
  GitMergeIcon,
  LinkSimpleIcon,
  LockSimpleIcon,
} from "@phosphor-icons/react/dist/ssr";
import { and, asc, desc, eq, gt, lt, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { TicketDetailRealtime } from "@/components/agent/ticket-detail-realtime";
import { DeletableTicketAttachments } from "@/components/common/deletable-ticket-attachments";
import { LocalDateTime } from "@/components/common/local-datetime";
import { RichTextContent } from "@/components/common/rich-text-content";
import { ScrollToBottomOnMount } from "@/components/common/scroll-to-bottom-on-mount";
import { ADMIN_ROLE } from "@/config/platform";
import {
  ticketActivity,
  ticketAttachments,
  ticketComments,
  tickets,
  ticketTranslations,
} from "@/db/schema";
import { user } from "@/db/schema/auth";
import { customers } from "@/db/schema/customers";
import { requireAgent } from "@/lib/authz";
import { getCannedResponses } from "@/lib/canned-responses";
import { getCustomFieldValues } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import {
  getAiSummarySettings,
  getAiTranslateSettings,
} from "@/lib/integration-settings";
import { isRichTextEmpty } from "@/lib/rich-text";
// import { getSlaPolicies, resolveSlaPolicy } from "@/lib/sla-policies";
import { getPlatformSettings, getTicketActionSettings } from "@/lib/settings";
import {
  computeSlaSnapshot,
  computeWaitingTimeSeconds,
  waitingTimeSecondsSql,
} from "@/lib/sla";
import { storage } from "@/lib/storage";
import { getTicketTags } from "@/lib/tags";
import {
  getTicketCategories,
  getTicketPriorities,
  getTicketStatuses,
} from "@/lib/ticket-config";
import { COLOR_BADGE } from "@/lib/tickets";
import { resolveAttachmentLimits } from "@/lib/tickets/attachment-limits";
import { canDeleteAttachment } from "@/lib/tickets/attachment-permissions";
import { ticketLinkLabel } from "@/lib/tickets/link-types";
import { getTicketLinks } from "@/lib/tickets/links";
import { getReplyDraft } from "@/lib/tickets/reply-drafts";
import { getTicketSummary } from "@/lib/tickets/summaries";
import {
  buildTicketsWhereClause,
  parseTicketListSort,
  type SortKey,
  type TicketListSearchParams,
  toQueryString,
} from "@/lib/tickets-list-query";
import {
  getSendReplyOnEnterPref,
  // getShowSlaAndOverduePref,
} from "@/lib/user-preferences";
import { getInitials } from "@/lib/utils";
import { AgentReplyForm } from "./_components/agent-reply-form";
import { CustomerProfilePopover } from "./_components/customer-profile-popover";
import { SplitCommentButton } from "./_components/split-comment-button";
import {
  MessageTranslateAction,
  MessageTranslation,
  ThreadTranslateToolbar,
  ThreadTranslationsProvider,
  type TranslationInfo,
} from "./_components/thread-translations";
import { TicketInfoSidebar } from "./_components/ticket-info-sidebar";
import { TicketSummaryCard } from "./_components/ticket-summary-card";

interface Props {
  params: Promise<{ ticketNumber: string }>;
  // `mergedFrom` is set only by the merged-ticket redirect below; it is kept
  // out of the list params so prev/next links don't carry it along.
  searchParams: Promise<TicketListSearchParams & { mergedFrom?: string }>;
}

// Self-join onto `user` for the assignee — `user` is already used unaliased
// for the active-agents query further down.
const assignedAgent = alias(user, "assigned_agent");

/** The neighbor strictly before/after `current` within the same filtered,
 * sorted result set the agent came from — a keyset ("seek") comparison
 * against (sortKey, ticketNumber) rather than loading the whole list, so
 * this stays cheap regardless of list size and works across page boundaries.
 * Returns the neighbor's ticketNumber (the URL segment), not its internal id. */
async function getAdjacentTicketNumber(
  direction: "prev" | "next",
  whereClause: ReturnType<typeof buildTicketsWhereClause>,
  sortKey: SortKey,
  sortOrder: "asc" | "desc",
  current: { ticketNumber: number; updatedAt: Date; waitingTimeSeconds: number }
): Promise<number | null> {
  const wantsGreater =
    direction === "next" ? sortOrder === "asc" : sortOrder === "desc";
  const resultOrder = wantsGreater ? asc : desc;

  if (sortKey === "id") {
    const seekCondition = wantsGreater
      ? gt(tickets.ticketNumber, current.ticketNumber)
      : lt(tickets.ticketNumber, current.ticketNumber);
    const where = whereClause ? and(whereClause, seekCondition) : seekCondition;
    const [row] = await db
      .select({ ticketNumber: tickets.ticketNumber })
      .from(tickets)
      .innerJoin(customers, eq(tickets.customerId, customers.id))
      .where(where)
      .orderBy(resultOrder(tickets.ticketNumber))
      .limit(1);
    return row?.ticketNumber ?? null;
  }

  // updatedAt / waitingTime — neither is unique, so tie-break on ticketNumber
  // to stay a strict total order across pages. Branched (rather than looked
  // up generically via SORT_COLUMNS[sortKey]) because each expression's value
  // type differs (Date vs number) and the union loses Drizzle's overload match.
  const tieBreak = wantsGreater
    ? gt(tickets.ticketNumber, current.ticketNumber)
    : lt(tickets.ticketNumber, current.ticketNumber);
  const seekCondition =
    sortKey === "waitingTime"
      ? or(
          wantsGreater
            ? gt(waitingTimeSecondsSql, current.waitingTimeSeconds)
            : lt(waitingTimeSecondsSql, current.waitingTimeSeconds),
          and(eq(waitingTimeSecondsSql, current.waitingTimeSeconds), tieBreak)
        )
      : or(
          wantsGreater
            ? gt(tickets.updatedAt, current.updatedAt)
            : lt(tickets.updatedAt, current.updatedAt),
          and(eq(tickets.updatedAt, current.updatedAt), tieBreak)
        );
  const where = whereClause ? and(whereClause, seekCondition) : seekCondition;
  const orderExprs =
    sortKey === "waitingTime"
      ? [resultOrder(waitingTimeSecondsSql), resultOrder(tickets.ticketNumber)]
      : [resultOrder(tickets.updatedAt), resultOrder(tickets.ticketNumber)];

  const [row] = await db
    .select({ ticketNumber: tickets.ticketNumber })
    .from(tickets)
    .innerJoin(customers, eq(tickets.customerId, customers.id))
    .where(where)
    .orderBy(...orderExprs)
    .limit(1);

  return row?.ticketNumber ?? null;
}

function TicketNavLink({
  ticketNumber,
  listQuery,
  direction,
}: {
  ticketNumber: number | null;
  listQuery: string;
  direction: "prev" | "next";
}) {
  const Icon = direction === "prev" ? CaretLeftIcon : CaretRightIcon;
  const label = direction === "prev" ? "Previous ticket" : "Next ticket";
  const className =
    "inline-flex size-7 items-center justify-center rounded-md border transition-colors";

  if (!ticketNumber) {
    return (
      <button
        aria-label={label}
        className={`${className} cursor-not-allowed border-base-300/50 text-base-content-muted/40`}
        disabled
        title={label}
        type="button"
      >
        <Icon className="size-4" />
      </button>
    );
  }

  return (
    <Link
      aria-label={label}
      className={`${className} border-base-300 text-base-content hover:bg-base-300`}
      href={`/tickets/${ticketNumber}${listQuery}`}
      title={label}
    >
      <Icon className="size-4" />
    </Link>
  );
}

export default async function AgentTicketDetailPage({
  params,
  searchParams,
}: Props) {
  const { ticketNumber: ticketNumberParam } = await params;
  const { mergedFrom, ...listParams } = await searchParams;
  const mergedFromNumber = Number.parseInt(mergedFrom ?? "", 10);
  const session = await requireAgent();

  // The URL segment is the ticket number (e.g. /tickets/929), not the
  // internal id — never expose the internal id in the URL. A malformed
  // segment can't match any row, so it 404s the same way an unknown number does.
  const ticketNumber = Number.parseInt(ticketNumberParam, 10);
  if (!Number.isInteger(ticketNumber) || ticketNumber <= 0) {
    notFound();
  }

  const [ticket] = await db
    .select({
      id: tickets.id,
      ticketNumber: tickets.ticketNumber,
      subject: tickets.subject,
      description: tickets.description,
      category: tickets.category,
      status: tickets.status,
      priority: tickets.priority,
      customerId: tickets.customerId,
      customerName: customers.name,
      customerEmail: customers.email,
      assignedAgentId: tickets.assignedAgentId,
      // Joined separately from the `agents` list below — that list is filtered
      // to active agents, so a deactivated assignee needs its own name source.
      assignedAgentName: assignedAgent.name,
      assignedAgentEmail: assignedAgent.email,
      closedAt: tickets.closedAt,
      createdAt: tickets.createdAt,
      updatedAt: tickets.updatedAt,
      awaitingReply: tickets.awaitingReply,
      waitingSince: tickets.waitingSince,
      firstRespondedAt: tickets.firstRespondedAt,
      slaActiveSeconds: tickets.slaActiveSeconds,
      mergedIntoTicketId: tickets.mergedIntoTicketId,
    })
    .from(tickets)
    .innerJoin(customers, eq(tickets.customerId, customers.id))
    .leftJoin(assignedAgent, eq(tickets.assignedAgentId, assignedAgent.id))
    .where(eq(tickets.ticketNumber, ticketNumber))
    .limit(1);

  if (!ticket) {
    notFound();
  }

  // A merged ticket is an empty, closed shell — its thread lives on the
  // ticket it was merged into, so open that one instead.
  if (ticket.mergedIntoTicketId) {
    const [target] = await db
      .select({ ticketNumber: tickets.ticketNumber })
      .from(tickets)
      .where(eq(tickets.id, ticket.mergedIntoTicketId))
      .limit(1);
    if (target) {
      redirect(
        `/tickets/${target.ticketNumber}?mergedFrom=${ticket.ticketNumber}`
      );
    }
  }

  // Reconstructs the same filtered/sorted result set the agent came from
  // (see lib/tickets-list-query.ts) so Previous/Next stay within that queue —
  // including the queue tab (view=awaiting|open), which needs the current
  // non-closed status set fetched up front rather than inside the Promise.all
  // below.
  const statuses = await getTicketStatuses();
  const openStatusSlugs = statuses
    .filter((s) => !s.isClosedState)
    .map((s) => s.slug);
  const listWhereClause = buildTicketsWhereClause(
    listParams,
    session.id,
    openStatusSlugs
  );
  const { sortKey, sortOrder } = parseTicketListSort(listParams);
  const listQuery = toQueryString(listParams);

  // Shared "now" for both the keyset lookup below and the SLA snapshot further
  // down, so a ticket's waiting-time value can't drift between the two.
  const now = new Date();
  const adjacentSeekTicket = {
    ...ticket,
    waitingTimeSeconds: computeWaitingTimeSeconds(ticket, now),
  };

  // SLA is hidden for now (see docs/tickets.md § SLA) — the policy fetch and
  // preference fetch below are commented out, not deleted, so the feature
  // can be restored by uncommenting.
  const showSlaAndOverdue = false;
  const [
    categories,
    priorities,
    // slaPolicies,
    cannedResponses,
    tags,
    customFields,
    prevTicketNumber,
    nextTicketNumber,
    sendReplyOnEnter,
    replyDraft,
    links,
    ticketActions,
    platformSettings,
    // showSlaAndOverdue,
  ] = await Promise.all([
    getTicketCategories(),
    getTicketPriorities(),
    // getSlaPolicies(),
    getCannedResponses(),
    getTicketTags(ticket.id),
    getCustomFieldValues(ticket.id),
    getAdjacentTicketNumber(
      "prev",
      listWhereClause,
      sortKey,
      sortOrder,
      adjacentSeekTicket
    ),
    getAdjacentTicketNumber(
      "next",
      listWhereClause,
      sortKey,
      sortOrder,
      adjacentSeekTicket
    ),
    getSendReplyOnEnterPref(session.id),
    getReplyDraft(ticket.id, session.id),
    getTicketLinks(ticket.id),
    getTicketActionSettings(),
    getPlatformSettings(),
    // getShowSlaAndOverduePref(session.id),
  ]);

  const statusMap = Object.fromEntries(statuses.map((s) => [s.slug, s]));
  const categoryMap = Object.fromEntries(categories.map((c) => [c.slug, c]));

  // All comments — agents see internal notes too
  const comments = await db
    .select()
    .from(ticketComments)
    .where(eq(ticketComments.ticketId, ticket.id))
    .orderBy(asc(ticketComments.createdAt));

  const attachments = await db
    .select()
    .from(ticketAttachments)
    .where(eq(ticketAttachments.ticketId, ticket.id));

  const ticketLevelAttachments = attachments.filter((a) => !a.commentId);
  const attachmentsByComment = new Map<string, typeof attachments>();
  for (const a of attachments) {
    if (a.commentId) {
      if (!attachmentsByComment.has(a.commentId)) {
        attachmentsByComment.set(a.commentId, []);
      }
      attachmentsByComment.get(a.commentId)!.push(a);
    }
  }

  const [aiSummarySettings, aiTranslateSettings, summary, translationRows] =
    await Promise.all([
      getAiSummarySettings(),
      getAiTranslateSettings(),
      getTicketSummary(ticket.id),
      db
        .select({
          messageKey: ticketTranslations.messageKey,
          sourceLanguage: ticketTranslations.sourceLanguage,
          translatedContent: ticketTranslations.translatedContent,
        })
        .from(ticketTranslations)
        .where(eq(ticketTranslations.ticketId, ticket.id)),
    ]);

  const translations: Record<string, TranslationInfo> = {};
  for (const row of translationRows) {
    translations[row.messageKey] = {
      language: row.sourceLanguage ?? "Unknown",
      translatedContent: row.translatedContent,
    };
  }
  const translatableKeys = [
    ...(isRichTextEmpty(ticket.description) ? [] : ["description"]),
    ...comments.filter((c) => !isRichTextEmpty(c.content)).map((c) => c.id),
  ];

  const activity = await db
    .select()
    .from(ticketActivity)
    .where(eq(ticketActivity.ticketId, ticket.id))
    .orderBy(desc(ticketActivity.createdAt));

  // Agents for assignment dropdown
  const agents = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.banned, false));

  const isOpen = !(statusMap[ticket.status]?.isClosedState ?? false);

  // Waiting Time still needs the base snapshot (waitState/waitingSince/"Open
  // for"); SLA is hidden, so `null` is passed instead of a resolved policy.
  const slaSnapshot = computeSlaSnapshot(
    ticket,
    // resolveSlaPolicy(slaPolicies, ticket.category, ticket.priority),
    null,
    now
  );

  return (
    <div className="lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <TicketDetailRealtime ticketId={ticket.id} />
      {/* Breadcrumb — stays pinned to the top of the scroll area, carrying the
          ticket's subject + status along so context stays visible while
          scrolled away from the ticket header card below. */}
      <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b border-base-300 bg-surface px-4 lg:px-8">
        <Link
          className="flex shrink-0 items-center gap-1.5 text-sm text-base-content-muted hover:text-base-content transition-colors"
          href={`/tickets${listQuery}`}
        >
          <ArrowLeftIcon className="size-3.5" />
          All Tickets
        </Link>
        <span className="shrink-0 text-base-content-muted text-sm">/</span>
        <span className="shrink-0 text-sm text-base-content font-medium">
          #{ticket.ticketNumber}
        </span>
        <span className="shrink-0 text-base-content-muted text-sm">·</span>
        <span className="min-w-0 truncate text-sm text-base-content">
          {ticket.subject}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-1">
            <TicketNavLink
              direction="prev"
              listQuery={listQuery}
              ticketNumber={prevTicketNumber}
            />
            <TicketNavLink
              direction="next"
              listQuery={listQuery}
              ticketNumber={nextTicketNumber}
            />
          </div>
          <span
            className={`inline-flex shrink-0 items-center rounded border px-2.5 py-1 text-xs font-medium ${COLOR_BADGE[statusMap[ticket.status]?.color ?? "slate"] ?? ""}`}
          >
            {statusMap[ticket.status]?.label ?? ticket.status}
          </span>
        </div>
      </div>

      {/* Explains the redirect from a merged ticket's number, which would
          otherwise look like landing on the wrong ticket. Outside the thread's
          scroll area on purpose: the thread auto-scrolls to the bottom on load,
          which would push a notice inside it up under the sticky breadcrumb. */}
      {Number.isInteger(mergedFromNumber) && mergedFromNumber > 0 && (
        <div
          // Below lg the whole page scrolls (and jumps to the newest message on
          // load), so the notice sticks under the breadcrumb to stay visible.
          className="flex shrink-0 items-center gap-2 border-b border-base-300 bg-base-100 px-4 py-2.5 text-sm text-base-content max-lg:sticky max-lg:top-12 max-lg:z-10 lg:px-8"
          role="status"
        >
          <GitMergeIcon className="size-4 shrink-0 text-base-content-muted" />
          Ticket #{mergedFromNumber} was merged into this ticket.
        </div>
      )}

      {/* Two-column row — no gap and no padding on the row itself:
          the divider is the sidebar's own border-l sitting flush
          against the main column, and all padding lives INSIDE each scroll
          container so scrollbars sit at the column edges, not floating in a
          gap. */}
      <div className="flex flex-col gap-6 lg:min-h-0 lg:flex-1 lg:flex-row lg:items-stretch lg:gap-0">
        {/* ── Main panel ── a full-height flex column: the message thread
            scrolls in the inner container, while the reply form below is pinned
            static at the bottom (Slack-style) and never scrolls. */}
        <div className="flex w-full min-w-0 flex-col lg:min-h-0 lg:flex-1">
          {/* Scrollable message thread — padding lives inside so the scrollbar
              sits at the column edge, flush to the sidebar divider. */}
          <div className="space-y-4 overflow-x-hidden px-4 py-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:px-8 lg:py-6">
            {/* Ticket header */}
            <div className="bg-base-100 rounded-xl border border-base-300 shadow-soft p-5">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="text-xs text-base-content-muted font-mono">
                      #{ticket.ticketNumber}
                    </span>
                    <span className="text-base-content-muted text-xs">·</span>
                    <span className="text-xs text-base-content-muted">
                      {categoryMap[ticket.category]?.label ?? ticket.category}
                    </span>
                    <span className="text-base-content-muted text-xs">·</span>
                    <span className="text-xs text-base-content-muted">
                      <LocalDateTime date={ticket.createdAt} />
                    </span>
                  </div>
                  <h1 className="text-lg font-semibold text-base-content wrap-break-word">
                    {ticket.subject}
                  </h1>
                  {/* Linked tickets up front, not only in the (collapsed)
                      sidebar section — so an agent opening this ticket sees
                      that a teammate tied it to other work. */}
                  {links.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-xs text-base-content-muted">
                        <LinkSimpleIcon className="size-3.5" />
                        Linked:
                      </span>
                      {links.map((link) => (
                        <Link
                          className="inline-flex max-w-full items-center gap-1 rounded-field border border-base-300 bg-base-300/30 px-2 py-0.5 text-xs text-base-content transition-colors hover:bg-base-300"
                          href={`/tickets/${link.ticket.ticketNumber}`}
                          key={link.id}
                          title={`${ticketLinkLabel(link.type, link.direction)} #${link.ticket.ticketNumber} — ${link.ticket.subject}${link.createdByName ? ` (linked by ${link.createdByName})` : ""}`}
                        >
                          <span className="shrink-0 text-base-content-muted">
                            {ticketLinkLabel(link.type, link.direction)}
                          </span>
                          <span className="shrink-0 font-mono font-medium">
                            #{link.ticket.ticketNumber}
                          </span>
                          <span className="truncate">
                            {link.ticket.subject}
                          </span>
                          <span
                            className={`ml-0.5 shrink-0 rounded border px-1 text-[10px] font-medium ${COLOR_BADGE[statusMap[link.ticket.status]?.color ?? "slate"] ?? ""}`}
                          >
                            {statusMap[link.ticket.status]?.label ??
                              link.ticket.status}
                          </span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
                <span
                  className={`inline-flex items-center rounded border px-2.5 py-1 text-xs font-medium shrink-0 ${COLOR_BADGE[statusMap[ticket.status]?.color ?? "slate"] ?? ""}`}
                >
                  {statusMap[ticket.status]?.label ?? ticket.status}
                </span>
              </div>
            </div>

            {/* AI handoff summary — always first so a new agent reads it
                before the raw thread. */}
            <TicketSummaryCard
              aiConfigured={aiSummarySettings !== null}
              currentMessageCount={comments.length + 1}
              initialSummary={summary}
              isAdmin={session.role === ADMIN_ROLE}
              ticketId={ticket.id}
            />

            <ThreadTranslationsProvider
              aiConfigured={aiTranslateSettings !== null}
              initialTranslations={translations}
              ticketId={ticket.id}
            >
              <ThreadTranslateToolbar
                isAdmin={session.role === ADMIN_ROLE}
                messageKeys={translatableKeys}
              />

              {/* Original description — customer's first message (left) */}
              <div className="flex justify-start gap-2">
                <CustomerProfilePopover
                  currentTicketId={ticket.id}
                  customerEmail={ticket.customerEmail}
                  customerId={ticket.customerId}
                  customerName={ticket.customerName}
                >
                  <button
                    className="size-7 rounded-full bg-primary text-primary-content flex items-center justify-center text-xs font-medium shrink-0"
                    type="button"
                  >
                    {getInitials(ticket.customerName)}
                  </button>
                </CustomerProfilePopover>
                <div className="min-w-0 max-w-[85%] wrap-break-word bg-base-300 rounded-xl border border-base-300 p-4">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-sm font-medium text-base-content">
                      {ticket.customerName}
                    </span>
                    <span className="text-xs text-base-content-muted">
                      Customer
                    </span>
                    <span className="text-xs text-base-content-muted ml-auto shrink-0">
                      <LocalDateTime date={ticket.createdAt} />
                    </span>
                    {!isRichTextEmpty(ticket.description) && (
                      <MessageTranslateAction messageKey="description" />
                    )}
                  </div>
                  {!isRichTextEmpty(ticket.description) && (
                    <RichTextContent content={ticket.description} />
                  )}
                  <MessageTranslation messageKey="description" />
                  {ticketLevelAttachments.length > 0 && (
                    <div
                      className={
                        isRichTextEmpty(ticket.description)
                          ? ""
                          : "mt-4 pt-4 border-t border-base-300"
                      }
                    >
                      <DeletableTicketAttachments
                        items={ticketLevelAttachments.map((a) => ({
                          id: a.id,
                          url: storage.url(a.storageKey),
                          filename: a.filename,
                          mimeType: a.mimeType,
                          fileSize: a.fileSize,
                          canDelete: canDeleteAttachment(a.uploadedByRole),
                        }))}
                        ticketId={ticket.id}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Comment thread */}
              {comments.map((comment) => {
                const isCustomer = comment.authorRole === "customer";
                const commentAttachments =
                  attachmentsByComment.get(comment.id) ?? [];
                const avatarClassName = `size-7 rounded-full flex items-center justify-center text-xs font-medium shrink-0 ${
                  isCustomer
                    ? "bg-primary text-primary-content"
                    : "bg-stone text-white"
                }`;
                const avatar = isCustomer ? (
                  <CustomerProfilePopover
                    currentTicketId={ticket.id}
                    customerEmail={ticket.customerEmail}
                    customerId={ticket.customerId}
                    customerName={ticket.customerName}
                  >
                    <button className={avatarClassName} type="button">
                      {getInitials(comment.authorName)}
                    </button>
                  </CustomerProfilePopover>
                ) : (
                  <div className={avatarClassName}>
                    {getInitials(comment.authorName)}
                  </div>
                );
                return (
                  <div
                    className={`flex gap-2 ${isCustomer ? "justify-start" : "justify-end"}`}
                    key={comment.id}
                  >
                    {isCustomer && avatar}
                    <div
                      className={`min-w-0 max-w-[85%] wrap-break-word rounded-xl border p-4 ${
                        comment.isInternal
                          ? "bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:border-amber-900/70"
                          : isCustomer
                            ? "bg-base-300 border-base-300"
                            : "bg-base-100 border-base-300"
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className="text-sm font-medium text-base-content">
                          {comment.authorName}
                        </span>
                        {comment.isInternal && (
                          <span className="flex items-center gap-1 text-xs text-amber-700 bg-amber-100 border border-amber-200 dark:text-amber-200 dark:bg-amber-900/60 dark:border-amber-800 rounded px-1.5 py-0.5">
                            <LockSimpleIcon className="size-3" />
                            Internal note
                          </span>
                        )}
                        <span className="text-xs text-base-content-muted ml-auto shrink-0">
                          <LocalDateTime date={comment.createdAt} />
                        </span>
                        {!isRichTextEmpty(comment.content) && (
                          <MessageTranslateAction messageKey={comment.id} />
                        )}
                        {ticketActions.ticketSplitEnabled &&
                          isCustomer &&
                          !comment.isInternal && (
                            <SplitCommentButton
                              commentId={comment.id}
                              ticketId={ticket.id}
                              ticketNumber={ticket.ticketNumber}
                              ticketSubject={ticket.subject}
                            />
                          )}
                      </div>
                      {!isRichTextEmpty(comment.content) && (
                        <RichTextContent content={comment.content} />
                      )}
                      <MessageTranslation messageKey={comment.id} />

                      {commentAttachments.length > 0 && (
                        <div
                          className={
                            isRichTextEmpty(comment.content)
                              ? ""
                              : "mt-3 pt-3 border-t border-base-300"
                          }
                        >
                          <DeletableTicketAttachments
                            items={commentAttachments.map((a) => ({
                              id: a.id,
                              url: storage.url(a.storageKey),
                              filename: a.filename,
                              mimeType: a.mimeType,
                              fileSize: a.fileSize,
                              canDelete: canDeleteAttachment(a.uploadedByRole),
                            }))}
                            ticketId={ticket.id}
                          />
                        </div>
                      )}
                    </div>
                    {!isCustomer && avatar}
                  </div>
                );
              })}
            </ThreadTranslationsProvider>

            <ScrollToBottomOnMount />
          </div>

          {/* Reply form — pinned static at the bottom of the panel (Slack-style):
              a shrink-0 sibling OUTSIDE the scroll area, so it never moves while
              the messages scroll above it. Same horizontal padding as the
              thread so it stays aligned. */}
          {isOpen && (
            <div className="shrink-0 px-4 pb-4 pt-2 lg:px-8 lg:pb-6">
              {/* Keyed by ticket so Previous/Next remounts the composer —
                  flushing this ticket's draft and loading the next one's. */}
              <AgentReplyForm
                attachmentLimits={resolveAttachmentLimits(platformSettings)}
                cannedResponses={cannedResponses}
                initialDraft={
                  replyDraft && {
                    content: replyDraft.content,
                    isInternal: replyDraft.isInternal,
                    updatedAt: replyDraft.updatedAt.toISOString(),
                  }
                }
                key={ticket.id}
                sendReplyOnEnter={sendReplyOnEnter}
                ticketId={ticket.id}
                ticketStorageUsedBytes={attachments.reduce(
                  (n, a) => n + a.fileSize,
                  0
                )}
              />
            </div>
          )}
        </div>

        {/* ── Right sidebar ── */}
        <div className="w-full shrink-0 px-4 pb-5 lg:w-72 lg:sticky lg:top-12 lg:min-h-0 lg:overflow-y-auto lg:border-l lg:border-base-300 lg:px-6 lg:py-6">
          <TicketInfoSidebar
            activity={activity}
            agents={agents}
            canLink={ticketActions.ticketLinkEnabled}
            canMerge={ticketActions.ticketMergeEnabled}
            categories={categories}
            currentUserId={session.id}
            customFields={customFields}
            isAdmin={session.role === ADMIN_ROLE}
            links={links}
            mergeEmailsCustomer={
              ticketActions.ticketMergeCustomerEmailEnabled &&
              platformSettings.ticketEmailNotificationsEnabled
            }
            priorities={priorities}
            showSlaAndOverdue={showSlaAndOverdue}
            slaSnapshot={slaSnapshot}
            statuses={statuses}
            tags={tags}
            ticket={ticket}
          />
        </div>
      </div>
    </div>
  );
}
