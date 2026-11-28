import { useMemo, useState } from "react";
import { repositoryName } from "@ajour/shared/deck";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import type { ReviewBotRepository } from "@/domain/deck/review-bot";
import { useHandoffTools } from "@/lib/handoff-tools";
import { useLocalState } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";

/*
 * Settings › Agents › Review bot (#987): the repositories where Ajour
 * hands pull requests to a handoff tool by itself, with the tool, when it
 * runs and what it does with the result. Only the desktop app hands off.
 */

const WHEN_LABELS: Record<ReviewBotRepository["when"], string> = {
  requests: "Review requests",
  "requests-and-commits": "Review requests and new commits",
};
export const THEN_LABELS: Record<ReviewBotRepository["then"], string> = {
  draft: "Keep as draft",
  comment: "Send as Comment",
  verdict: "Send with the bot's verdict",
};
const THEN_CHOICES: readonly ReviewBotRepository["then"][] = [
  "draft",
  "comment",
  "verdict",
];

const keyOf = (repository: {
  pluginId: string;
  connectionId: string;
  repository: string;
}) =>
  JSON.stringify([
    repository.pluginId,
    repository.connectionId,
    repository.repository.toLowerCase(),
  ]);

export function ReviewBotSetting() {
  const state = useLocalState();
  // The bot sends once its thread ends, which only a tool that reports its
  // state ever says.
  const tools = useHandoffTools().filter((tool) => tool.followsState);
  const bots = state.deckReviewBots ?? [];
  const [adding, setAdding] = useState("");
  /** The repository whose Then waits for the user to confirm the verdict. */
  const [confirming, setConfirming] = useState<string>();
  const repositories = useMemo(() => {
    const seen = new Map<
      string,
      { pluginId: string; connectionId: string; repository: string }
    >();
    for (const item of state.pullRequests ?? []) {
      const repository = {
        pluginId: item.pluginId,
        connectionId: item.connectionId,
        repository: item.facts.repository,
      };
      seen.set(keyOf(repository), repository);
    }
    return [...seen.entries()]
      .filter(([key]) => !bots.some((bot) => keyOf(bot) === key))
      .sort(([, a], [, b]) => a.repository.localeCompare(b.repository));
  }, [state.pullRequests, bots]);
  if (!tools.length && !bots.length) return null;
  const save = (next: ReviewBotRepository[]) => localStore.setReviewBots(next);
  const toolKey = (tool: { pluginId: string; toolId: string }) =>
    `${tool.pluginId}:${tool.toolId}`;
  const toolOptions = tools.map((tool) => ({
    value: tool.key,
    label: tool.label,
  }));
  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Review bot</h2>
      <p className="settings-section-desc">
        In these repositories, when a pull request asks for your review, Ajour
        hands it to the tool by itself, with the Review prompt and your review
        policy. It runs while Ajour runs, one review per repository at a time,
        and never on your own pull requests or one holding your own draft.
      </p>
      <AppPanel>
        {bots.length === 0 ? (
          <SettingRow
            label="No repository yet"
            description="Add one of the repositories Deck lists."
          />
        ) : (
          bots.map((bot, index) => {
            const update = (patch: Partial<ReviewBotRepository>) =>
              save(
                bots.map((old, at) =>
                  at === index ? { ...old, ...patch } : old,
                ),
              );
            const name = repositoryName(bot.repository);
            return (
              <SettingRow key={keyOf(bot)} label={bot.repository}>
                <div className="flex flex-wrap items-center gap-2">
                  <OptionSelect
                    label={`Review bot tool for ${name}`}
                    value={toolKey(bot.tool)}
                    onChange={(value) => {
                      const tool = tools.find((t) => t.key === value);
                      if (tool)
                        update({
                          tool: {
                            pluginId: tool.pluginId,
                            toolId: tool.toolId,
                          },
                        });
                    }}
                    options={
                      toolOptions.some(
                        (option) => option.value === toolKey(bot.tool),
                      )
                        ? toolOptions
                        : [
                            ...toolOptions,
                            {
                              value: toolKey(bot.tool),
                              label: bot.tool.toolId,
                            },
                          ]
                    }
                  />
                  <OptionSelect
                    label={`When the review bot runs for ${name}`}
                    value={bot.when}
                    onChange={(when) => update({ when })}
                    options={(
                      Object.keys(WHEN_LABELS) as ReviewBotRepository["when"][]
                    ).map((value) => ({ value, label: WHEN_LABELS[value] }))}
                  />
                  <OptionSelect
                    label={`What the review bot does for ${name}`}
                    value={bot.then}
                    onChange={(then) => {
                      if (then === "verdict") setConfirming(keyOf(bot));
                      else update({ then });
                    }}
                    options={THEN_CHOICES.map((value) => ({
                      value,
                      label: THEN_LABELS[value],
                    }))}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Turn the review bot off for ${name}`}
                    onClick={() => save(bots.filter((_, at) => at !== index))}
                  >
                    Remove
                  </Button>
                </div>
                {confirming === keyOf(bot) ? (
                  <div
                    role="alertdialog"
                    aria-label={`Send with the bot's verdict for ${name}`}
                    className="flex flex-col gap-2 pt-2"
                  >
                    <p className="text-sm">
                      The bot will approve or request changes in your name when
                      your review policy allows it. Without a MAY approve rule
                      that matches, it sends comments only.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          setConfirming(undefined);
                          update({ then: "verdict" });
                        }}
                      >
                        Send with the verdict
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirming(undefined)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}
              </SettingRow>
            );
          })
        )}
      </AppPanel>
      {repositories.length && tools.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <OptionSelect
            label="Repository to add"
            value={adding || repositories[0]![0]}
            onChange={setAdding}
            options={repositories.map(([value, repository]) => ({
              value,
              label: repository.repository,
            }))}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const chosen =
                repositories.find(([key]) => key === adding) ?? repositories[0];
              if (!chosen) return;
              setAdding("");
              save([
                ...bots,
                {
                  ...chosen[1],
                  tool: {
                    pluginId: tools[0]!.pluginId,
                    toolId: tools[0]!.toolId,
                  },
                  when: "requests",
                  then: "draft",
                },
              ]);
            }}
          >
            Add repository
          </Button>
        </div>
      ) : null}
    </section>
  );
}
