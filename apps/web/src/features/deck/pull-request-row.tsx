import { memo, useId } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  RiGitPullRequestLine as PullRequestIcon,
  RiCheckboxCircleLine as Check,
  RiArrowGoBackLine as Return,
  RiGitMergeLine as MergeIcon,
  RiUserLine as ReviewersIcon,
  RiEyeLine as ReviewIcon,
  RiPlayCircleLine as ChecksIcon,
} from "@remixicon/react";
import { Avatar } from "@/components/avatar";
import {
  ObjectActionsButton,
  ObjectContextMenu,
} from "@/components/object-actions-menu";
import { Chip } from "@/components/ui/chip";
import type { ObjectAction } from "@/domain/actions/object-actions";
import {
  mergeStatusOf,
  plateActorOf,
  reviewersOf,
  rowReviewOf,
  type MergeStatus,
  type Reviewer,
  type RowReview,
} from "@/domain/deck/pull-request-status";
import { personName } from "@/domain/deck/review-status";
import type { DeckStackRow } from "@/domain/deck/stacks";
import {
  isPullRequestReturned,
  isPullRequestSnoozed,
  PULL_REQUEST_REASON_LABELS,
  type LocalPullRequest,
  type PullRequestReason,
} from "@/domain/pull-requests/pull-request-lifecycle";
import { requestPullRequestSnooze } from "@/features/backlog/snooze-picker";
import { formatSnoozeTime } from "@/features/backlog/snooze-presets";
import { handleItemKeyDown, type ActionKeys } from "@/lib/item-keys";
import { localStore } from "@/lib/local-store";
import { withEventAttribution } from "@/lib/wide-events";
import {
  openModifiedSourceClick,
  openSourceUrl,
} from "@/lib/source-navigation";
import { getShortcutPlatform } from "@/lib/shortcuts";
import { useHoverOrFocusWithin } from "@/lib/use-hover-or-focus-within";
import { cn } from "@/lib/utils";

export const reasonLabels = PULL_REQUEST_REASON_LABELS;

/** The sidebar's one-line reasons. "On your plate" needs no label there. */
const shortReasonLabels: Record<PullRequestReason, string | undefined> = {
  "review-requested": "Review",
  "changes-requested": "New commits",
  "new-reply": "Reply",
  mentioned: "Mention",
  "new-review": "New review",
  "new-comment": "Comment",
  manual: undefined,
};

type PullRequestAction =
  "open" | "open-in-source" | "settle" | "unsettle" | "snooze" | "unsnooze";
const keys: ActionKeys<PullRequestAction> = {
  open: "item.edit",
  settle: "item.settle",
  unsettle: "item.settle",
  snooze: "item.snooze",
};

export function pullRequestActions(
  item: LocalPullRequest,
  now: number,
): ObjectAction<PullRequestAction>[] {
  return [
    {
      id: "open-in-source",
      label: `Open in ${item.pluginName}`,
      group: "source",
      hint: getShortcutPlatform() === "mac" ? "Cmd-click" : "Ctrl-click",
    },
    ...(item.facts.state !== "open"
      ? []
      : [
          item.status === "settled"
            ? { id: "unsettle" as const, label: "Unsettle", group: "triage" }
            : { id: "settle" as const, label: "Settle", group: "triage" },
          ...(item.status !== "active"
            ? []
            : [
                isPullRequestSnoozed(item, now)
                  ? {
                      id: "unsnooze" as const,
                      label: "Unsnooze",
                      group: "triage",
                    }
                  : {
                      id: "snooze" as const,
                      label: "Snooze…",
                      group: "triage",
                    },
              ]),
        ]),
  ];
}

export function runPullRequestAction(
  item: LocalPullRequest,
  action: Exclude<PullRequestAction, "open">,
) {
  return withEventAttribution({ surface: "button" }, () => {
    if (action === "open-in-source") openSourceUrl(item.facts.url);
    else if (action === "snooze") requestPullRequestSnooze(item._id);
    else localStore.changePullRequest(item._id, { type: action });
  });
}

function waitingAge(time: number, now: number) {
  const hours = Math.max(0, Math.floor((now - time) / 3_600_000));
  return hours >= 24
    ? `${Math.floor(hours / 24)}d`
    : hours > 0
      ? `${hours}h`
      : "Just now";
}

/**
 * The list and sidebar share the action set, modified click, keys, and
 * Returned mark. The `compact` sidebar row has no "…" button: right-click and
 * the menu keys open the same menu. A list row mounts its "…" menu and its
 * tooltip only while it is hovered or focused, as Backlog's rows do, unless
 * `alwaysLive`. Memoized: opening a section or a store write that leaves a
 * row's pull request alone doesn't render it again.
 */
export const PullRequestRow = memo(function PullRequestRow({
  item,
  now,
  compact = false,
  showConnection = false,
  selected = false,
  stack,
  botReviewed = false,
  alwaysLive = false,
}: {
  item: LocalPullRequest;
  now: number;
  compact?: boolean;
  showConnection?: boolean;
  selected?: boolean;
  /** Its place in its stack, which Deck's list shows as "Stack 2/3" (#788). */
  stack?: DeckStackRow;
  /** The review bot reviewed it (#987). */
  botReviewed?: boolean;
  /**
   * Mounts the "…" menu at once instead of while the row is hovered or
   * focused. The narrow view passes it: a touch has no hover.
   */
  alwaysLive?: boolean;
}) {
  const navigate = useNavigate();
  const reveal = useHoverOrFocusWithin();
  // The list row's name is its title; its columns read as its description.
  const descriptionId = useId();
  const actions = pullRequestActions(item, now);
  function open() {
    void navigate({
      to: "/deck/$itemId",
      params: { itemId: item._id },
    });
  }
  const returned = isPullRequestReturned(item, now);
  return (
    <ObjectContextMenu
      actions={actions}
      keys={keys}
      onAction={(action) =>
        runPullRequestAction(item, action as Exclude<PullRequestAction, "open">)
      }
      render={
        <div
          {...(compact ? undefined : reveal.props)}
          role="link"
          tabIndex={0}
          aria-label={`Open ${item.facts.title}`}
          aria-describedby={compact ? undefined : descriptionId}
          data-pull-request-id={item._id}
          data-focus-column="0"
          className={cn(
            "group",
            compact
              ? "flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring"
              : "deck-list-row",
            selected && "bg-foreground/[0.07]",
          )}
          onClick={(event) => {
            if (!openModifiedSourceClick(event, item.facts.url)) open();
          }}
          onKeyDown={(event) =>
            handleItemKeyDown(event, {
              actions: [...actions, { id: "open", label: "Open" }],
              keys,
              onAction: (action) =>
                action === "open" ? open() : runPullRequestAction(item, action),
            })
          }
        />
      }
    >
      {compact ? (
        <>
          {item.facts.state === "open" ? (
            <PullRequestIcon
              className="size-4 shrink-0 text-[var(--success)]"
              aria-hidden="true"
            />
          ) : (
            <Check
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              returned && "font-semibold",
            )}
            title={`${item.facts.repository} #${item.facts.number}${showConnection ? ` · ${item.connectionLabel}` : ""}`}
          >
            {item.facts.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {/* A settled one, such as an approved pull request of the
                user's, keeps the reason it once had: it shows its age
                since its last update instead. */}
            {(item.status === "active"
              ? [
                  returned
                    ? "Returned"
                    : shortReasonLabels[item.reason ?? "manual"],
                  waitingAge(item.activeAt, now),
                ]
              : [waitingAge(item.facts.updatedAt, now)]
            )
              .filter(Boolean)
              .join(" · ")}
          </span>
        </>
      ) : (
        <ListCells
          botReviewed={botReviewed}
          descriptionId={descriptionId}
          item={item}
          now={now}
          returned={returned}
          showConnection={showConnection}
          stack={stack}
        />
      )}
      {compact ? null : (
        <ObjectActionsButton
          actions={actions}
          keys={keys}
          onAction={(action) =>
            runPullRequestAction(
              item,
              action as Exclude<PullRequestAction, "open">,
            )
          }
          label={`Actions for ${item.facts.title}`}
          className="deck-list-actions"
          live={alwaysLive || reveal.active}
        />
      )}
    </ObjectContextMenu>
  );
});

/** Why it's on the plate, with who put it there: "Review requested by bob". */
const reasonWithActor: Record<PullRequestReason, (name?: string) => string> = {
  "review-requested": (name) =>
    name ? `Review requested by ${name}` : "Review requested",
  "changes-requested": (name) =>
    name ? `New commits by ${name}` : "New commits",
  "new-reply": (name) => (name ? `Reply from ${name}` : "New reply"),
  mentioned: (name) => (name ? `Mentioned by ${name}` : "You were mentioned"),
  "new-review": (name) => (name ? `Review from ${name}` : "New review"),
  "new-comment": (name) => (name ? `Comment from ${name}` : "New comment"),
  manual: () => reasonLabels.manual,
};

/**
 * Why the pull request is listed: Merged or Closed, Snoozed until a time,
 * or why it's on the plate and who put it there. Nothing for one the user
 * settled, or their own waiting on its reviewers: its section says so.
 */
function whyListed(item: LocalPullRequest, now: number) {
  if (item.facts.state !== "open")
    return item.facts.state === "merged" ? "Merged" : "Closed";
  if (isPullRequestSnoozed(item, now))
    return `Snoozed until ${formatSnoozeTime(item.snoozedUntil!, now)}`;
  if (item.status === "settled") return undefined;
  const actor = plateActorOf(item);
  return reasonWithActor[item.reason ?? "manual"](
    actor ? personName(actor) : undefined,
  );
}

/**
 * A row's status marks: each is one element, its icon (`data-icon`) drawn
 * by `deck-list-icon` in `styles/deck.css`, as a list of 200 rows can't
 * afford an SVG tree per icon. The icons are the Status view's and
 * Remix Icon's: a tick, a cross and a ring for checks.
 */
interface Mark {
  label: string;
  icon: string;
  tone?: "success" | "failure";
}

const checkMarks: Record<"pending" | "success" | "failure", Mark> = {
  pending: { label: "Checks pending", icon: "pending" },
  success: { label: "Checks passed", icon: "check", tone: "success" },
  failure: { label: "Checks failed", icon: "close", tone: "failure" },
};

const reviewMarks: Record<RowReview, Mark> = {
  approved: { label: "Approved", icon: "approved", tone: "success" },
  "changes-requested": {
    label: "Changes requested",
    icon: "changes",
    tone: "failure",
  },
  "review-requested": { label: "Waiting for review", icon: "time" },
};

/**
 * Merge status marks. Merging is set to merge on its own, so like the other
 * states that need no one it has no color.
 */
const mergeMarks: Record<MergeStatus, Mark> = {
  "can-merge": { label: "Can merge", icon: "merge", tone: "success" },
  conflicts: { label: "Has conflicts", icon: "warning", tone: "failure" },
  merging: { label: "Merging", icon: "merging" },
  unknown: { label: "Merge status unknown", icon: "question" },
};

const voteWords: Record<
  Reviewer["vote"],
  { tooltip: string; description: string }
> = {
  approved: { tooltip: "Approved", description: "approved" },
  changes_requested: {
    tooltip: "Requested changes",
    description: "requested changes",
  },
  rejected: { tooltip: "Rejected", description: "rejected" },
  none: { tooltip: "Waiting", description: "waiting" },
};

const reviewerName = ({ reviewer, team }: Reviewer) =>
  `${personName(reviewer)}${team ? " team" : ""}`;

/** The most labels and reviewers a row shows; "+n" counts the rest. */
const SHOWN_LABELS = 2;
const SHOWN_REVIEWERS = 3;

/** A status icon: its tooltip comes from the list's one `ListTooltip`. */
function StatusMark({ mark, column }: { mark: Mark; column: string }) {
  return (
    <span
      className={`deck-list-icon ${column}`}
      data-icon={mark.icon}
      data-tone={mark.tone}
      data-tooltip={mark.label}
    />
  );
}

/**
 * A list row's cells, after Graphite's inbox (#1031): the author's avatar,
 * the title over who, where and why, then the reviewers and their votes, the
 * review, CI and merge status, the changes and when it was updated. The
 * cells are the row's grid areas, so the narrow view moves them to its
 * second line without another tree.
 */
function ListCells({
  botReviewed,
  descriptionId,
  item,
  now,
  returned,
  showConnection,
  stack,
}: {
  botReviewed: boolean;
  descriptionId: string;
  item: LocalPullRequest;
  now: number;
  returned: boolean;
  showConnection: boolean;
  stack?: DeckStackRow;
}) {
  const { facts } = item;
  const labels = facts.labels ?? [];
  const why = whyListed(item, now);
  const author = personName(facts.author);
  const reviewers = reviewersOf(item);
  const open = facts.state === "open";
  const review = rowReviewOf(item);
  const reviewMark = review ? reviewMarks[review] : undefined;
  const checkMark =
    open && facts.checks !== "none" ? checkMarks[facts.checks] : undefined;
  const mergeMark = open ? mergeMarks[mergeStatusOf(item)] : undefined;
  const updated = waitingAge(
    open ? facts.updatedAt : (item.closedAt ?? facts.updatedAt),
    now,
  );
  return (
    <>
      <Avatar
        person={facts.author}
        className="deck-list-avatar"
        tooltip={author}
      />
      <span className="deck-list-pr">
        <span className="deck-list-title">{facts.title}</span>
        {returned ? (
          <span className="deck-list-returned">
            <Return className="size-3" aria-hidden="true" />
            Returned
          </span>
        ) : null}
        {facts.draft ? <Chip>Draft</Chip> : null}
        {botReviewed ? <Chip>Bot reviewed</Chip> : null}
        {labels.length ? (
          <span className="deck-list-labels">
            {labels.slice(0, SHOWN_LABELS).map((label, index) => (
              <Chip
                // Two labels can share a name once trimmed.
                key={`${index}:${label.name}`}
                color={label.color ? `#${label.color}` : undefined}
                className="deck-list-label"
              >
                <span className="truncate">{label.name}</span>
              </Chip>
            ))}
            {labels.length > SHOWN_LABELS ? (
              <span
                className="deck-list-more"
                data-tooltip={labels
                  .slice(SHOWN_LABELS)
                  .map((label) => label.name)
                  .join(", ")}
              >
                +{labels.length - SHOWN_LABELS}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {/* The dots are text, not elements: a list of 200 rows counts them. */}
      <span className="deck-list-meta">
        <span className="deck-list-author">{author}</span>
        <span className="deck-list-ref">
          {facts.repository} #{facts.number}
        </span>
        {stack ? `· Stack ${stack.index}/${stack.size}` : null}
        {showConnection ? `· ${item.connectionLabel}` : null}
        {why ? "·" : null}
        {why ? <span className="deck-list-why">{why}</span> : null}
      </span>
      <span className="deck-list-reviewers">
        {reviewers.slice(0, SHOWN_REVIEWERS).map((entry, index) =>
          // A plugin's reviewers are unique by login; the index keeps a
          // repeated one from breaking the list.
          entry.team ? (
            <span
              key={`${index}:${entry.reviewer.login}`}
              className="deck-list-reviewer deck-list-team"
              data-reviewer="team"
              data-vote={entry.vote}
              data-tooltip={`${reviewerName(entry)} · ${voteWords[entry.vote].tooltip}`}
            />
          ) : (
            <Avatar
              key={`${index}:${entry.reviewer.login}`}
              person={entry.reviewer}
              size={20}
              className="deck-list-reviewer"
              tooltip={`${reviewerName(entry)} · ${voteWords[entry.vote].tooltip}`}
              data-reviewer="person"
              data-vote={entry.vote}
            />
          ),
        )}
        {reviewers.length > SHOWN_REVIEWERS ? (
          <span
            className="deck-list-more"
            data-tooltip={reviewers
              .slice(SHOWN_REVIEWERS)
              .map(
                (entry) =>
                  `${reviewerName(entry)} · ${voteWords[entry.vote].tooltip}`,
              )
              .join(", ")}
          >
            +{reviewers.length - SHOWN_REVIEWERS}
          </span>
        ) : null}
      </span>
      {reviewMark ? (
        <StatusMark mark={reviewMark} column="deck-list-review" />
      ) : null}
      {checkMark ? (
        <StatusMark mark={checkMark} column="deck-list-checks" />
      ) : null}
      {mergeMark ? (
        <StatusMark mark={mergeMark} column="deck-list-merge" />
      ) : null}
      <span className="deck-list-size">
        {facts.additions !== undefined && facts.deletions !== undefined ? (
          <>
            <span className="deck-list-added">+{facts.additions}</span>
            <span className="deck-list-deleted">−{facts.deletions}</span>
          </>
        ) : null}
      </span>
      <span className="deck-list-age">{updated}</span>
      <span id={descriptionId} className="sr-only">
        {[
          `${facts.repository} #${facts.number}`,
          stack ? `Stack ${stack.index} of ${stack.size}` : "",
          showConnection ? item.connectionLabel : "",
          `By ${author}`,
          returned ? "Returned" : "",
          facts.draft ? "Draft" : "",
          botReviewed ? "Bot reviewed" : "",
          labels.length
            ? `Labels: ${labels.map((label) => label.name).join(", ")}`
            : "",
          why ?? "",
          reviewers.length
            ? `Reviewers: ${reviewers
                .map(
                  (entry) =>
                    `${reviewerName(entry)} ${voteWords[entry.vote].description}`,
                )
                .join(", ")}`
            : "",
          reviewMark?.label ?? "",
          checkMark?.label ?? "",
          mergeMark?.label ?? "",
          facts.additions !== undefined && facts.deletions !== undefined
            ? `${facts.additions} lines added, ${facts.deletions} removed`
            : "",
          `Updated ${updated === "Just now" ? "just now" : `${updated} ago`}`,
        ]
          .filter(Boolean)
          .join(". ")}
      </span>
    </>
  );
}

/**
 * The list's header row, over `ListCells`' columns. Its status columns are
 * icons with tooltips from the list's `ListTooltip`. Hidden from assistive
 * technology: each row's description says what every column holds.
 */
export function PullRequestListHeader() {
  return (
    <div className="deck-list-head" aria-hidden="true">
      <span className="deck-list-pr">Pull request</span>
      <span className="deck-list-reviewers" data-tooltip="Reviewers">
        <ReviewersIcon className="deck-check-mark" />
      </span>
      <span className="deck-list-review" data-tooltip="Review">
        <ReviewIcon className="deck-check-mark" />
      </span>
      <span className="deck-list-checks" data-tooltip="Checks">
        <ChecksIcon className="deck-check-mark" />
      </span>
      <span className="deck-list-merge" data-tooltip="Merge status">
        <MergeIcon className="deck-check-mark" />
      </span>
      <span className="deck-list-size">Changes</span>
      <span className="deck-list-age">Updated</span>
    </div>
  );
}
