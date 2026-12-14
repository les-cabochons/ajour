import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getParentWorkItem } from "@/domain/backlog/work-item-hierarchy";
import {
  HANDOFF_SLOTS,
  REVIEW_SLOTS,
  isValidHandoffBranch,
  handoffTitle,
  fillReviewPrompt,
  handoffTemplatesSchema,
  resolveHandoff,
  withReviewPrompt,
  type HandoffLevel,
  type HandoffTemplates,
  type HandoffTemplateContext,
  type ReviewTemplateContext,
  type SpecHandoffTemplates,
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { handoffStartProcess } from "@/domain/handoffs/handoff-process";
import { useProcessReading } from "@/features/backlog/use-process-reading";
import { useLocalState } from "@/lib/local-hooks";
import { useHandoffMarks } from "@/lib/handoffs";
import { useAllHandoffTools } from "@/lib/handoff-tools";
import {
  getHandoffTemplates,
  saveHandoffTemplates,
  listRepositoryFolders,
} from "@/lib/app-api";
interface PreviewItem {
  id: string;
  label: string;
  context: HandoffTemplateContext;
  /** The item's level in its process (#1088); absent outside every spec. */
  level?: HandoffLevel;
  /** The process profile's prompt for that level, when it has one. */
  profilePrompt?: string;
}
/** A pull request of Deck's list, for the Review prompt's preview (#983). */
interface PreviewPullRequest {
  id: string;
  label: string;
  context: ReviewTemplateContext;
}
type TemplateKey = "prompt" | "title" | "branch" | "review";
type SpecKey = keyof SpecHandoffTemplates;
const TEMPLATE_KEYS: TemplateKey[] = ["prompt", "title", "branch", "review"];
const SPEC_KEYS: SpecKey[] = ["prompt", "title", "branch"];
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
/** The Spec set as saved: only the fields the user wrote, else none. */
function savedSpec(templates: HandoffTemplates): HandoffTemplates {
  const { spec, ...rest } = templates;
  const written = Object.fromEntries(
    Object.entries(spec ?? {}).filter(([, value]) => value?.trim()),
  ) as SpecHandoffTemplates;
  return Object.keys(written).length > 0 ? { ...rest, spec: written } : rest;
}

export function HandoffTemplateEditor({
  initial,
  items,
  pullRequests = [],
  onSave,
  onPreviewItemChange,
  repoName,
  defaultPrompt,
}: {
  initial: HandoffTemplates;
  items: PreviewItem[];
  pullRequests?: PreviewPullRequest[];
  onPreviewItemChange?: (id: string) => void;
  repoName?: string;
  /** The plugin's prompt template, else Ajour's (#1088). */
  defaultPrompt?: string;
  onSave: (templates: HandoffTemplates) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(() => withReviewPrompt(initial));
  /** Which set the fields edit: a backlog item's or a spec's (#1088). */
  const [level, setLevel] = useState<HandoffLevel>("item");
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
  // Each set previews with the items it applies to.
  const shownItems = useMemo(
    () =>
      items.filter((item) =>
        level === "spec" ? item.level === "spec" : item.level !== "spec",
      ),
    [items, level],
  );
  const item = shownItems.find((item) => item.id === selected);
  // As a hand off of the item would fill it, and what it would be told.
  const resolved =
    parsed.success && item
      ? resolveHandoff(parsed.data, {
          level,
          ...(item.level === level && item.profilePrompt
            ? { profilePrompt: item.profilePrompt }
            : {}),
          ...(defaultPrompt ? { defaultPrompt } : {}),
          context: {
            ...item.context,
            ...(level === "spec" ? {} : { spec: undefined }),
            repoName: repoName ?? item.context.repoName,
          },
        })
      : undefined;
  const preview = resolved?.filled;
  /** A field's text, in the set the switch shows. */
  const valueOf = (key: TemplateKey) =>
    level === "spec" && key !== "review"
      ? (draft.spec?.[key] ?? "")
      : draft[key];
  const withValue = (key: TemplateKey, value: string) =>
    level === "spec" && key !== "review"
      ? { ...draft, spec: { ...draft.spec, [key]: value } }
      : { ...draft, [key]: value };
  const fieldLabel = (key: TemplateKey) =>
    `${level === "spec" ? "Spec " + LABELS[key].toLowerCase() : LABELS[key]} template`;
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
        starts a review of a pull request from Deck, with its own slots. A
        process's prompt for backlog items and specs is used until you change
        the prompt.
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
              await onSave(savedSpec(parsed.data));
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
          {/* Item / Spec (#1088): which set the fields below edit. */}
          <ToggleGroup
            variant="outline"
            size="sm"
            value={[level]}
            onValueChange={(values) => {
              const next = values[0];
              if (next !== "item" && next !== "spec") return;
              setLevel(next);
              if (next === "spec" && active === "review") setActive("prompt");
            }}
            aria-label="Templates for"
          >
            <ToggleGroupItem value="item">Item</ToggleGroupItem>
            <ToggleGroupItem value="spec">Spec</ToggleGroupItem>
          </ToggleGroup>
          {level === "spec" ? (
            <p className="text-xs text-muted-foreground">
              Used when you hand off a spec. An empty field uses the process's
              spec prompt, else the Item template.
            </p>
          ) : null}
          {(level === "spec" ? SPEC_KEYS : TEMPLATE_KEYS).map((key) => {
            const multiline = key === "prompt" || key === "review";
            const Field = multiline ? Textarea : Input;
            const label = fieldLabel(key);
            const placeholder =
              level === "spec" && key !== "review"
                ? key === "prompt"
                  ? "The process's spec prompt, else the Item prompt"
                  : draft[key]
                : undefined;
            return (
              <label
                key={`${level}:${key}`}
                className="flex flex-col gap-1 text-sm"
              >
                {label}
                <Field
                  disabled={saving}
                  aria-label={label}
                  ref={(
                    node: HTMLTextAreaElement | HTMLInputElement | null,
                  ) => {
                    if (node) fields.current[key] = node;
                  }}
                  {...(multiline ? { rows: 7 } : {})}
                  className="font-mono"
                  value={valueOf(key)}
                  {...(placeholder !== undefined ? { placeholder } : {})}
                  onFocus={() => {
                    setActive(key);
                  }}
                  onChange={(event) => {
                    setDraft(withValue(key, event.target.value));
                    setSaved(false);
                  }}
                />
              </label>
            );
          })}
          <div
            className="flex flex-wrap gap-1"
            aria-label={`${fieldLabel(active)} slots`}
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
                  const value = valueOf(key);
                  const start = field?.selectionStart ?? value.length;
                  const end = field?.selectionEnd ?? start;
                  const text = `{{${slot}}}`;
                  setDraft(
                    withValue(
                      key,
                      value.slice(0, start) + text + value.slice(end),
                    ),
                  );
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
              items={shownItems}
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
          {!shownItems.length ? (
            <p className="text-muted-foreground">
              {level === "spec"
                ? "No spec to preview these templates with. A process says what a spec is."
                : "Add a backlog item to preview these templates."}
            </p>
          ) : null}
          {resolved?.refusal || resolved?.notice ? (
            <p
              role={resolved.refusal ? "alert" : undefined}
              className={
                resolved.refusal
                  ? "mt-2 text-xs text-destructive"
                  : "mt-2 text-xs text-muted-foreground"
              }
            >
              {resolved.refusal ?? resolved.notice}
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
  // Each item's level and its profile's prompt, so a set previews as a
  // hand off of that item would fill (#1088).
  const { process } = useProcessReading(state, useHandoffMarks());
  const defaultPrompt = useAllHandoffTools().find(
    (tool) => tool.pluginId === pluginId,
  )?.defaultPrompt;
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
    const projects = new Map(
      state.projects.map((project) => [project._id, project]),
    );
    return state.workItems.map((item) => {
      const parent = getParentWorkItem(item, state.workItems);
      const handoff = process.handoffOf(item);
      const { profilePrompt, spec } = handoffStartProcess(handoff);
      return {
        id: item._id,
        label: `${item.sourceExternalId ?? ""} ${item.title}`.trim(),
        ...(handoff ? { level: handoff.level } : {}),
        ...(profilePrompt ? { profilePrompt } : {}),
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
          ...(spec ? { spec } : {}),
        },
      };
    });
  }, [state.workItems, state.projects, process]);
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
      {...(defaultPrompt ? { defaultPrompt } : {})}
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
