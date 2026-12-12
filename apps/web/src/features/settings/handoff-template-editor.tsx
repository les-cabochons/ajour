import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getWorkItemLookupKeys,
  getWorkItemParentKey,
} from "@/domain/backlog/work-item-hierarchy";
import {
  HANDOFF_SLOTS,
  REVIEW_SLOTS,
  isValidHandoffBranch,
  handoffTitle,
  fillHandoffTemplates,
  fillReviewPrompt,
  handoffTemplatesSchema,
  withReviewPrompt,
  type HandoffTemplates,
  type HandoffTemplateContext,
  type ReviewTemplateContext,
} from "@ajour/shared/handoff-templates";
import { deckPullRequestKey } from "@ajour/shared/deck";
import {
  evaluateReviewPolicy,
  reviewPolicyFactsOf,
  reviewPolicyInstructions,
  type ReviewPolicyRule,
} from "@/domain/deck/review-policy";
import { AppPanel } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Input } from "@/components/ui/input";
import { useLocalState } from "@/lib/local-hooks";
import {
  getHandoffTemplates,
  saveHandoffTemplates,
  listRepositoryFolders,
} from "@/lib/app-api";
interface PreviewItem {
  id: string;
  label: string;
  context: HandoffTemplateContext;
}
/** A pull request of Deck's list, for the Review prompt's preview (#983). */
interface PreviewPullRequest {
  id: string;
  label: string;
  context: ReviewTemplateContext;
}
type TemplateKey = keyof Required<HandoffTemplates>;
const TEMPLATE_KEYS: TemplateKey[] = ["prompt", "title", "branch", "review"];
const LABELS: Record<TemplateKey, string> = {
  prompt: "Prompt",
  title: "Title",
  branch: "Branch",
  review: "Review prompt",
};
const PreviewItemPicker = memo(function PreviewItemPicker({
  items,
  selected,
  onChange,
  ariaLabel = "Preview item",
  placeholder = "Choose a preview item…",
}: {
  items: { id: string; label: string }[];
  selected: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
  placeholder?: string;
}) {
  const options = useMemo(
    () => items.map((item) => ({ value: item.id, label: item.label })),
    [items],
  );
  return (
    <SearchableSelect
      ariaLabel={ariaLabel}
      value={selected}
      options={options}
      onChange={onChange}
      placeholder={placeholder}
      emptyMessage="No matching items."
    />
  );
});
export function HandoffTemplateEditor({
  initial,
  items,
  pullRequests = [],
  onSave,
  onPreviewItemChange,
  repoName,
}: {
  initial: HandoffTemplates;
  items: PreviewItem[];
  pullRequests?: PreviewPullRequest[];
  onPreviewItemChange?: (id: string) => void;
  repoName?: string;
  onSave: (templates: HandoffTemplates) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(() => withReviewPrompt(initial));
  const [selected, setSelected] = useState("");
  const [selectedPullRequest, setSelectedPullRequest] = useState("");
  const selectItem = useCallback(
    (id: string) => {
      setSelected(id);
      onPreviewItemChange?.(id);
    },
    [onPreviewItemChange],
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [active, setActive] = useState<TemplateKey>("prompt");
  const fields = useRef<
    Partial<Record<TemplateKey, HTMLTextAreaElement | HTMLInputElement>>
  >({});
  const parsed = handoffTemplatesSchema.safeParse(draft);
  const item = items.find((item) => item.id === selected);
  const preview =
    parsed.success && item
      ? fillHandoffTemplates(parsed.data, {
          ...item.context,
          repoName: repoName ?? item.context.repoName,
        })
      : undefined;
  const pullRequest = pullRequests.find(
    (candidate) => candidate.id === selectedPullRequest,
  );
  const reviewPreview =
    parsed.success && pullRequest
      ? fillReviewPrompt(draft.review, pullRequest.context)
      : undefined;
  const invalidBranch =
    preview?.branch &&
    (preview.branch.length > 500 || !isValidHandoffBranch(preview.branch));
  const slots = active === "review" ? REVIEW_SLOTS : HANDOFF_SLOTS;
  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Handoff templates</h2>
      <p className="settings-section-desc">
        Saved on this computer for this plugin. Choose a field, then insert a
        slot. Add |slug inside a slot for a branch segment. The Review prompt
        starts a review of a pull request from Deck, with its own slots.
      </p>
      <AppPanel>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!parsed.success) return;
            setSaving(true);
            setError("");
            setSaved(false);
            try {
              await onSave(parsed.data);
              setSaved(true);
            } catch (error) {
              setError(
                error instanceof Error
                  ? error.message
                  : "Could not save templates.",
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          {TEMPLATE_KEYS.map((key) => {
            const multiline = key === "prompt" || key === "review";
            const Field = multiline ? Textarea : Input;
            return (
              <label key={key} className="flex flex-col gap-1 text-sm">
                {LABELS[key]} template
                <Field
                  disabled={saving}
                  aria-label={`${LABELS[key]} template`}
                  ref={(
                    node: HTMLTextAreaElement | HTMLInputElement | null,
                  ) => {
                    if (node) fields.current[key] = node;
                  }}
                  {...(multiline ? { rows: 7 } : {})}
                  className="font-mono"
                  value={draft[key]}
                  onFocus={() => {
                    setActive(key);
                  }}
                  onChange={(event) => {
                    setDraft({ ...draft, [key]: event.target.value });
                    setSaved(false);
                  }}
                />
              </label>
            );
          })}
          <div
            className="flex flex-wrap gap-1"
            aria-label={`${LABELS[active]} template slots`}
          >
            {slots.map((slot) => (
              <Button
                key={slot}
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                aria-label={`Insert ${slot}`}
                onClick={() => {
                  const key = active;
                  const field = fields.current[key];
                  const start = field?.selectionStart ?? draft[key].length;
                  const end = field?.selectionEnd ?? start;
                  const text = `{{${slot}}}`;
                  setDraft({
                    ...draft,
                    [key]:
                      draft[key].slice(0, start) + text + draft[key].slice(end),
                  });
                  setSaved(false);
                  requestAnimationFrame(() => {
                    field?.focus();
                    field?.setSelectionRange(
                      start + text.length,
                      start + text.length,
                    );
                  });
                }}
              >{`{{${slot}}}`}</Button>
            ))}
          </div>
          {!parsed.success ? (
            <p role="alert" className="text-destructive">
              {parsed.error.issues[0]?.message}
            </p>
          ) : null}
          <Button
            className="self-start"
            disabled={saving || !parsed.success}
            type="submit"
          >
            Save templates
          </Button>
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
          {saved ? <p role="status">Templates saved.</p> : null}
        </form>
        {/* The previews: a second cell of the card. */}
        <div>
          <div>
            <p className="text-sm">Preview item</p>
            <PreviewItemPicker
              items={items}
              selected={selected}
              onChange={selectItem}
            />
          </div>
          {invalidBranch ? (
            <p role="alert" className="text-destructive">
              The branch template produces an invalid git branch. Leave it empty
              to name a new worktree's branch after its folder, such as aj-4821.
            </p>
          ) : null}
          {!items.length ? (
            <p className="text-muted-foreground">
              Add a backlog item to preview these templates.
            </p>
          ) : null}
          {preview ? (
            <div className="mt-4 flex flex-col gap-3">
              {(["prompt", "title", "branch"] as const).map((key) => (
                <div key={key}>
                  <h3 className="text-sm">{LABELS[key]} preview</h3>
                  <pre
                    aria-label={`${LABELS[key]} preview`}
                    className="text-sm break-words whitespace-pre-wrap"
                  >
                    {key === "title"
                      ? handoffTitle(preview.title)
                      : preview[key]}
                  </pre>
                </div>
              ))}
            </div>
          ) : null}
          <div className="mt-4">
            <p className="text-sm">Preview pull request</p>
            <PreviewItemPicker
              items={pullRequests}
              selected={selectedPullRequest}
              onChange={setSelectedPullRequest}
              ariaLabel="Preview pull request"
              placeholder="Choose a pull request…"
            />
          </div>
          {!pullRequests.length ? (
            <p className="text-muted-foreground">
              Deck lists no open pull request to preview the Review prompt with.
            </p>
          ) : null}
          {reviewPreview !== undefined ? (
            <div className="mt-4">
              <h3 className="text-sm">Review prompt preview</h3>
              <pre
                aria-label="Review prompt preview"
                className="text-sm break-words whitespace-pre-wrap"
              >
                {reviewPreview}
              </pre>
            </div>
          ) : null}
        </div>
      </AppPanel>
    </section>
  );
}
export function PluginHandoffTemplates({ pluginId }: { pluginId: string }) {
  const state = useLocalState();
  const [initial, setInitial] = useState<HandoffTemplates>();
  const [selected, setSelected] = useState("");
  const projectId = state.workItems.find(
    (item) => item._id === selected,
  )?.projectId;
  const [folder, setFolder] = useState<{ projectId: string; name: string }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setInitial(undefined);
    setError("");
    void getHandoffTemplates(pluginId)
      .then((value) => {
        if (live) setInitial(value);
      })
      .catch((error) => {
        if (live) setError(error.message);
      });
    return () => {
      live = false;
    };
  }, [pluginId]);
  useEffect(() => {
    let live = true;
    if (projectId)
      void listRepositoryFolders(projectId)
        .then((folders) => {
          const name =
            folders.sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0]
              ?.name ?? "";
          if (live) setFolder({ projectId, name });
        })
        .catch(() => {
          if (live) setFolder({ projectId, name: "" });
        });
    return () => {
      live = false;
    };
  }, [projectId]);
  const items = useMemo(() => {
    // A synced subitem names its parent by source id, a local one by its id.
    const parents = new Map(
      state.workItems.flatMap((item) =>
        getWorkItemLookupKeys(item).map((key) => [key, item] as const),
      ),
    );
    const projects = new Map(
      state.projects.map((project) => [project._id, project]),
    );
    return state.workItems.map((item) => {
      const parentKey = getWorkItemParentKey(item);
      const parent = parentKey ? parents.get(parentKey) : undefined;
      return {
        id: item._id,
        label: `${item.sourceExternalId ?? ""} ${item.title}`.trim(),
        context: {
          item: {
            key: item.sourceExternalId ?? "",
            title: item.title,
            description: item.description,
            url: item.sourceUrl ?? "",
            type: item.sourceWorkItemType ?? "",
            parent: parent
              ? { key: parent.sourceExternalId ?? "", title: parent.title }
              : undefined,
          },
          projectName: projects.get(item.projectId ?? "")?.name ?? "",
          repoName: "",
        },
      };
    });
  }, [state.workItems, state.projects]);
  const pullRequests = useMemo(
    () =>
      (state.pullRequests ?? []).flatMap((item) =>
        reviewPreviewOf(item, state.deckReviewPolicy ?? []),
      ),
    [state.pullRequests, state.deckReviewPolicy],
  );
  if (error) return <p role="alert">{error}</p>;
  return initial ? (
    <HandoffTemplateEditor
      key={pluginId}
      initial={initial}
      items={items}
      pullRequests={pullRequests}
      onPreviewItemChange={setSelected}
      repoName={folder?.projectId === projectId ? folder?.name : ""}
      onSave={(value) => saveHandoffTemplates(pluginId, value)}
    />
  ) : null;
}

/** An open pull request of Deck's list, as the Review prompt's preview fills it. */
function reviewPreviewOf(
  item: NonNullable<ReturnType<typeof useLocalState>["pullRequests"]>[number],
  policy: readonly ReviewPolicyRule[],
): PreviewPullRequest[] {
  const { facts } = item;
  if (facts.state !== "open") return [];
  const name = facts.repository.split("/").at(-1) ?? facts.repository;
  return [
    {
      id: item._id,
      label: `${name}#${facts.number} ${facts.title}`,
      context: {
        pullRequest: {
          id: deckPullRequestKey({
            pluginId: item.pluginId,
            connectionId: item.connectionId,
            repository: facts.repository,
            number: facts.number,
          }),
          ref: `${name}#${facts.number}`,
          number: facts.number,
          title: facts.title,
          url: facts.url,
          author: facts.author.displayName ?? facts.author.login,
          branch: facts.headRef,
          base: facts.baseRef,
          head: facts.headSha,
        },
        repoName: name,
        // The rules whose checks the sync's facts meet: the code's facts
        // are read only when a review starts.
        reviewPolicy: reviewPolicyInstructions(
          evaluateReviewPolicy(policy, reviewPolicyFactsOf(item, undefined)),
        ),
      },
    },
  ];
}
