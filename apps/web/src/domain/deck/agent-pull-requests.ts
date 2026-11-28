import {
  deckPullRequestKey,
  type DeckListedPullRequest,
  type DeckListPullRequestsInput,
} from "@ajour/shared/deck";
import {
  isPullRequestSnoozed,
  PULL_REQUEST_REASON_LABELS,
  type LocalPullRequest,
} from "@/domain/pull-requests/pull-request-lifecycle";

/*
 * The pull requests a client the user created lists (#981): Deck's list, as
 * the window shows it, each named by the id Deck's reads take, with the head
 * the last sync saw. Sync facts hold no description and no comment bodies,
 * so neither does this.
 */

type Group = DeckListedPullRequest["group"];
const GROUP_ORDER: Record<Group, number> = {
  active: 0,
  snoozed: 1,
  settled: 2,
  closed: 3,
};

function groupOf(item: LocalPullRequest, now: number): Group {
  if (item.facts.state !== "open") return "closed";
  if (item.status === "settled") return "settled";
  return isPullRequestSnoozed(item, now) ? "snoozed" : "active";
}

/**
 * `items` are the pull requests Deck shows. On the plate first, longest
 * waiting first, then the snoozed, the settled and the closed ones.
 */
export function listPullRequestsForAgent(
  items: readonly LocalPullRequest[],
  now: number,
  input: DeckListPullRequestsInput,
): DeckListedPullRequest[] {
  const repository = input.repository?.toLowerCase();
  const connection = input.connection?.toLowerCase();
  return items
    .map((item) => ({ item, group: groupOf(item, now) }))
    .filter(
      ({ item, group }) =>
        (!input.needsMe || group === "active") &&
        (repository === undefined ||
          item.facts.repository.toLowerCase() === repository) &&
        (connection === undefined ||
          item.connectionLabel.toLowerCase() === connection ||
          item.connectionId === input.connection),
    )
    .sort(
      (a, b) =>
        GROUP_ORDER[a.group] - GROUP_ORDER[b.group] ||
        a.item.activeAt - b.item.activeAt ||
        a.item._id.localeCompare(b.item._id),
    )
    .map(({ item, group }) => {
      const { facts } = item;
      return {
        id: deckPullRequestKey({
          pluginId: item.pluginId,
          connectionId: item.connectionId,
          repository: facts.repository,
          number: facts.number,
        }),
        repository: facts.repository,
        number: facts.number,
        title: facts.title,
        url: facts.url,
        author: facts.author.displayName ?? facts.author.login,
        authoredByYou: facts.viewerIsAuthor,
        state: facts.state,
        isDraft: facts.draft,
        head: facts.headSha,
        ...(facts.baseRef ? { baseBranch: facts.baseRef } : {}),
        ...(facts.headRef ? { headBranch: facts.headRef } : {}),
        group,
        ...(group === "active" && item.reason
          ? { reason: PULL_REQUEST_REASON_LABELS[item.reason] }
          : {}),
      };
    });
}
