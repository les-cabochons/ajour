import {
  deckClientWriteToolInputSchemas,
  deckPullRequestLabel,
  parseDeckPullRequestKey,
  type DeckClientWriteToolName,
  type DeckClientWriteToolResult,
} from "@ajour/shared/deck";
import {
  getPullRequestActions,
  type PullRequestActionId,
} from "@/domain/actions/object-actions";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import { listPullRequestsForAgent } from "@/domain/deck/agent-pull-requests";
import {
  draftReviewOf,
  sameReviewRef,
  type DeckReviewRef,
} from "@/domain/deck/draft-review";
import type {
  LocalPullRequest,
  PullRequestCommand,
} from "@/domain/pull-requests/pull-request-lifecycle";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import { localStore } from "@/lib/local-store";

/**
 * Deck's writes that stay in Ajour (#1172), for a client the user created
 * and the agent panel's chat: Edit and Remove on a draft comment, as the
 * review page has them, and Settle, Unsettle, Snooze and Unsnooze, as a
 * pull request's row has them. Each runs the page's store command, checks
 * what the page offers, and comes back as one action with Undo. Nothing
 * reaches the code host (ADR 0027).
 */

export const DECK_WRITE_TOOLS = [
  "edit_draft_comment",
  "remove_draft_comment",
  "settle_pull_request",
  "unsettle_pull_request",
  "snooze_pull_request",
  "unsnooze_pull_request",
] as const satisfies readonly DeckClientWriteToolName[];
export type DeckWriteTool = (typeof DECK_WRITE_TOOLS)[number];

export function isDeckWriteTool(tool: string): tool is DeckWriteTool {
  return (DECK_WRITE_TOOLS as readonly string[]).includes(tool);
}

/** The pull request a tool names, by the id list_pull_requests gives. */
function refOf(pullRequest: string): DeckReviewRef {
  const ref = parseDeckPullRequestKey(pullRequest);
  if (!ref) {
    throw new AgentToolRefusal(
      "That isn't a pull request id Ajour gave. Call list_pull_requests for the id of a pull request it lists.",
    );
  }
  return ref;
}

function findPullRequest(ref: DeckReviewRef): LocalPullRequest | undefined {
  return (localStore.snapshot().pullRequests ?? []).find((item) =>
    sameReviewRef(
      {
        pluginId: item.pluginId,
        connectionId: item.connectionId,
        repository: item.facts.repository,
        number: item.facts.number,
      },
      ref,
    ),
  );
}

/** The draft comment the tool names, as the review page shows it. */
function findDraftComment(pullRequest: string, draftId: string) {
  const ref = refOf(pullRequest);
  const label = deckPullRequestLabel(pullRequest);
  const comment = draftReviewOf(
    localStore.snapshot().deckDraftReviews ?? [],
    ref,
  )?.comments.find(({ id }) => id === draftId);
  if (!comment) {
    throw new AgentToolRefusal(
      `${label}'s draft review has no comment ${draftId}, so Ajour changed nothing. add_draft_comment gives each comment's draftId.`,
    );
  }
  return { ref, label, comment };
}

function draftOutcome(
  draftId: string,
  label: string,
  undoToken: string | null,
  action: string,
): AgentWriteOutcome {
  return {
    output: { draftId },
    undoToken,
    action,
    objectId: draftId,
    objectTitle: label,
    undoSubject: "draft review",
  };
}

/** Why the row doesn't offer `action` on the pull request now. */
function rowRefusal(item: LocalPullRequest, action: PullRequestActionId) {
  const label = `${item.facts.repository}#${item.facts.number}`;
  if (item.facts.state !== "open") {
    return `${label} is ${item.facts.state}: Deck settles and snoozes open pull requests only.`;
  }
  if (action === "settle") return `${label} is settled already.`;
  if (action === "unsettle") return `${label} isn't settled.`;
  if (action === "unsnooze") return `${label} isn't snoozed.`;
  if (item.status === "settled")
    return `${label} is settled: unsettle it first.`;
  return `${label} is snoozed already: unsnooze it first to snooze it to another time.`;
}

const PULL_REQUEST_WRITES = {
  settle_pull_request: { action: "settle", label: "Settled a pull request" },
  unsettle_pull_request: {
    action: "unsettle",
    label: "Unsettled a pull request",
  },
  snooze_pull_request: { action: "snooze", label: "Snoozed a pull request" },
  unsnooze_pull_request: { action: "unsnooze", label: "Ended a snooze" },
} as const satisfies Record<
  Exclude<DeckWriteTool, "edit_draft_comment" | "remove_draft_comment">,
  { action: PullRequestActionId; label: string }
>;

/**
 * Settles, unsettles, snoozes or unsnoozes a pull request Deck lists, as
 * its row does (`changePullRequest`), when its row offers that action.
 */
function changePullRequestForAgent(
  tool: keyof typeof PULL_REQUEST_WRITES,
  pullRequest: string,
  until?: string,
): AgentWriteOutcome {
  const now = Date.now();
  const item = findPullRequest(refOf(pullRequest));
  if (!item) {
    throw new AgentToolRefusal(
      `Deck doesn't list ${deckPullRequestLabel(pullRequest)}. Call list_pull_requests for the id of a pull request it lists.`,
    );
  }
  const { action, label } = PULL_REQUEST_WRITES[tool];
  if (!getPullRequestActions(item, now, "").some(({ id }) => id === action)) {
    throw new AgentToolRefusal(rowRefusal(item, action));
  }
  let command: PullRequestCommand;
  if (action === "snooze") {
    const at = Date.parse(until!);
    if (at <= now) throw new AgentToolRefusal("Pick a time in the future.");
    command = { type: "snooze", until: at };
  } else {
    command = { type: action };
  }
  // The row's command keeps no undo of its own.
  const { undoToken } = localStore.runWithUndo(() =>
    localStore.changePullRequest(item._id, command),
  );
  const changed = (localStore.snapshot().pullRequests ?? []).find(
    (candidate) => candidate._id === item._id,
  )!;
  // The answer is the pull request as list_pull_requests now gives it.
  const output: DeckClientWriteToolResult<typeof tool> =
    listPullRequestsForAgent([changed], Date.now(), {})[0]!;
  return {
    output,
    undoToken,
    action: label,
    objectId: item._id,
    objectTitle: `${output.repository}#${output.number}`,
    undoSubject: "pull request",
  };
}

/** Runs one of Deck's writes and returns what it did, with its Undo. */
export function runDeckWriteTool(
  tool: DeckWriteTool,
  rawInput: unknown,
): AgentWriteOutcome {
  switch (tool) {
    case "edit_draft_comment": {
      const input =
        deckClientWriteToolInputSchemas.edit_draft_comment.parse(rawInput);
      const { ref, label, comment } = findDraftComment(
        input.pullRequest,
        input.draftId,
      );
      // The review page offers Edit on an open pull request's current comments.
      const state = findPullRequest(ref)?.facts.state ?? "closed";
      if (state !== "open") {
        throw new AgentToolRefusal(
          `${label} is ${state}, so its draft comments can be removed but not edited.`,
        );
      }
      if (comment.outdated) {
        throw new AgentToolRefusal(
          "That draft comment is outdated: a push changed its lines, so Ajour changed nothing. Remove it, and add a new one on the lines read_hunks shows.",
        );
      }
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.editDraftComment(ref, comment.id, input.body),
      );
      return draftOutcome(
        comment.id,
        label,
        undoToken,
        "Edited a draft comment",
      );
    }
    case "remove_draft_comment": {
      const input =
        deckClientWriteToolInputSchemas.remove_draft_comment.parse(rawInput);
      const { ref, label, comment } = findDraftComment(
        input.pullRequest,
        input.draftId,
      );
      const { undoToken } = localStore.runWithUndo(() =>
        localStore.removeDraftComment(ref, comment.id),
      );
      return draftOutcome(
        comment.id,
        label,
        undoToken,
        "Removed a draft comment",
      );
    }
    case "snooze_pull_request": {
      const input =
        deckClientWriteToolInputSchemas.snooze_pull_request.parse(rawInput);
      return changePullRequestForAgent(tool, input.pullRequest, input.until);
    }
    default: {
      const input = deckClientWriteToolInputSchemas[tool].parse(rawInput);
      return changePullRequestForAgent(tool, input.pullRequest);
    }
  }
}
