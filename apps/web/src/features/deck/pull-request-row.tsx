import { useId } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  RiGitPullRequestLine as PullRequestIcon,
  RiGitMergeLine as Merged,
  RiGitClosePullRequestLine as ClosedIcon,
  RiCheckboxCircleLine as Check,
  RiArrowGoBackLine as Return,
} from "@remixicon/react";
import {
  ObjectActionsButton,
  ObjectContextMenu,
} from "@/components/object-actions-menu";
import { Chip } from "@/components/ui/chip";
import type { ObjectAction } from "@/domain/actions/object-actions";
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
import { cn } from "@/lib/utils";
import { CheckMark } from "./status-view";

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
 * the menu keys open the same menu.
 */
export function PullRequestRow({
  item,
  now,
  compact = false,
  showConnection = false,
  selected = false,
  stack,
  botReviewed = false,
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
}) {
  const navigate = useNavigate();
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
        />
      )}
    </ObjectContextMenu>
  );
}

/** The list's reasons, short enough for its Why column; the row's title says the rest. */
const listReasonLabels: Record<PullRequestReason, string> = {
  ...reasonLabels,
  "changes-requested": "New commits",
};

/** Why the pull request is listed: its state, or the reason it's on the plate. */
function whyListed(item: LocalPullRequest, now: number) {
  if (item.facts.state !== "open")
    return { short: item.facts.state === "merged" ? "Merged" : "Closed" };
  if (isPullRequestSnoozed(item, now)) {
    // The column can cut a long time short; the title keeps it whole.
    const until = `Snoozed until ${formatSnoozeTime(item.snoozedUntil!, now)}`;
    return { short: until, full: until };
  }
  if (item.status === "settled") return { short: "Settled" };
  const reason = item.reason ?? "manual";
  return { short: listReasonLabels[reason], full: reasonLabels[reason] };
}

const checkLabels = {
  pending: "Checks pending",
  success: "Checks passed",
  failure: "Checks failed",
} as const;

/** The most labels a row shows; "+n" counts the rest. */
const SHOWN_LABELS = 2;

/**
 * A list row's columns, under the list's header: the pull request, its
 * labels, why it's listed, its checks, its size and how long it waited.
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
  const age = waitingAge(
    facts.state === "open" ? item.activeAt : (item.closedAt ?? facts.updatedAt),
    now,
  );
  const StateIcon =
    facts.state === "merged"
      ? Merged
      : facts.state === "closed"
        ? ClosedIcon
        : PullRequestIcon;
  return (
    <>
      <span className="deck-list-pr">
        <StateIcon
          aria-hidden="true"
          className="deck-list-state"
          data-state={
            facts.draft && facts.state === "open" ? "draft" : facts.state
          }
        />
        <span className="deck-list-title">{facts.title}</span>
        {returned ? (
          <span className="deck-list-returned">
            <Return className="size-3" aria-hidden="true" />
            Returned
          </span>
        ) : null}
        {facts.draft ? <Chip>Draft</Chip> : null}
        {botReviewed ? <Chip>Bot reviewed</Chip> : null}
        <span className="deck-list-ref">
          {facts.repository} #{facts.number}
          {stack ? ` · Stack ${stack.index}/${stack.size}` : ""}
          {showConnection ? ` · ${item.connectionLabel}` : ""}
        </span>
      </span>
      <span
        className="deck-list-labels"
        title={
          labels.length > SHOWN_LABELS
            ? labels.map((l) => l.name).join(", ")
            : undefined
        }
      >
        {labels.slice(0, SHOWN_LABELS).map((label, index) => (
          <Chip
            // Two labels can share a name once trimmed.
            key={`${index}:${label.name}`}
            color={label.color ? `#${label.color}` : undefined}
            className="min-w-0"
          >
            <span className="truncate">{label.name}</span>
          </Chip>
        ))}
        {labels.length > SHOWN_LABELS ? (
          <span className="deck-list-more">
            +{labels.length - SHOWN_LABELS}
          </span>
        ) : null}
      </span>
      <span className="deck-list-why" title={why.full}>
        {why.short}
      </span>
      <span className="deck-list-checks">
        {facts.checks !== "none" ? <CheckMark state={facts.checks} /> : null}
      </span>
      <span className="deck-list-size">
        {facts.additions !== undefined && facts.deletions !== undefined ? (
          <>
            <span className="deck-list-added">+{facts.additions}</span>
            <span className="deck-list-deleted">−{facts.deletions}</span>
          </>
        ) : null}
      </span>
      <span className="deck-list-age">{age}</span>
      <span id={descriptionId} className="sr-only">
        {[
          `${facts.repository} #${facts.number}`,
          stack ? `Stack ${stack.index} of ${stack.size}` : "",
          returned ? "Returned" : "",
          facts.draft ? "Draft" : "",
          botReviewed ? "Bot reviewed" : "",
          labels.length
            ? `Labels: ${labels.map((label) => label.name).join(", ")}`
            : "",
          why.full ?? why.short,
          facts.checks !== "none" ? checkLabels[facts.checks] : "",
          facts.additions !== undefined && facts.deletions !== undefined
            ? `${facts.additions} lines added, ${facts.deletions} removed`
            : "",
          `Waited ${age}`,
        ]
          .filter(Boolean)
          .join(". ")}
      </span>
    </>
  );
}
