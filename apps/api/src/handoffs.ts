import {
  handoffTemplateDefaults,
  handoffPromptFits,
  handoffTitle,
  isValidHandoffBranch,
  resolveHandoff,
} from "../../../packages/shared/handoff-templates.ts";
import {
  DECK_REVIEW_PROJECT_ID,
  startHandoffRequestSchema,
} from "../../../packages/shared/handoffs.ts";
import { createHash, randomUUID } from "node:crypto";
import type {
  DetectToolsResult,
  Handoff,
  HandoffFolderSettings,
  HandoffStartAnswer,
  HandoffStartRefusal,
  HandoffStartRoute,
  StartHandoffRequest,
  StartHandoffResult,
  ReadHandoffStatesRequest,
  ReadHandoffStatesResult,
  ListThreadsRequest,
  ListThreadsResult,
  CloseThreadRequest,
  CloseThreadResult,
  HandoffCloseKind,
} from "../../../packages/shared/handoffs.ts";
import {
  sameThread,
  selectThreadOffers,
  type HandoffAdoptRoute,
  type HandoffThreadDismissal,
  type HandoffThreadOffer,
  type ListedHandoffThread,
  type ThreadIdentity,
} from "../../../packages/shared/handoff-threads.ts";
import {
  startInOf,
  worktreeBaseName,
  type Worktree,
  type WorktreeStartIn,
} from "../../../packages/shared/worktrees.ts";
import type { AppApiStorage } from "./storage.ts";
import type { ApiEvents } from "./events.ts";
import {
  adoptHandoff,
  handoffWorkFolder,
  shouldRefresh,
  startHandoff,
} from "./handoff-state.ts";
import {
  WorktreeRefused,
  type CreatedWorktree,
  type Worktrees,
} from "./worktrees.ts";
import { createHookToken } from "./handoff-hooks.ts";
import {
  PluginOperationCancelled,
  PluginOperationFailure,
} from "./plugin-operation-lifetime.ts";
import { InvalidPluginResultError } from "./event-errors.ts";

/** A saved connection as a handoff operation receives it: no secrets. */
export interface HandoffConnection {
  id: string;
  pluginId: string;
  label: string;
  tenantLabel: string;
  autoSync: boolean;
  autoSyncIntervalMinutes: number;
  connectedAt: number;
  lastSyncAt?: number;
  lastError?: string;
  config: Record<string, string | number | boolean>;
  access?: string[];
}

interface HandoffTool {
  id: string;
  label?: string;
  /** The tool's own settings, as its manifest declares them. */
  settings?: readonly {
    id: string;
    label: string;
    type: string;
    helpText?: string;
  }[];
  connection?: "required" | "none";
  listsThreads?: boolean;
  /** False for a tool that can only start a thread; true when absent. */
  followsState?: boolean;
  /** How the tool closes a thread (#850). Absent, it can't. */
  closesThreads?: HandoffCloseKind;
  /** The tool makes its own git worktree (#859): Ajour makes none for it. */
  ownWorktree?: boolean;
}

interface Options {
  storage: AppApiStorage;
  plugins: {
    listPlugins(): Promise<
      Array<{
        id: string;
        capabilities: {
          handoff?: {
            promptTemplate?: string;
            reviewPromptTemplate?: string;
            tools: HandoffTool[];
          };
        };
      }>
    >;
    detectTools?(
      pluginId: string,
      projectId: string,
      connection?: HandoffConnection,
    ): Promise<DetectToolsResult>;
    startHandoff(
      pluginId: string,
      request: StartHandoffRequest,
      projectId: string,
      connection?: HandoffConnection,
    ): Promise<StartHandoffResult>;
    /**
     * Never called for a tool with `followsState: false`, so a plugin whose
     * tools all have it may leave the export out.
     */
    readHandoffStates(
      pluginId: string,
      request: ReadHandoffStatesRequest,
      projectId: string,
      connection?: HandoffConnection,
    ): Promise<ReadHandoffStatesResult>;
    listThreads?(
      pluginId: string,
      request: ListThreadsRequest,
      projectId: string,
      connection?: HandoffConnection,
    ): Promise<ListThreadsResult>;
    /** Never called for a tool without `closesThreads`. */
    closeThread?(
      pluginId: string,
      request: CloseThreadRequest,
      projectId: string,
      connection?: HandoffConnection,
    ): Promise<CloseThreadResult>;
  };
  /**
   * The plugin's saved connection, for an operation, or undefined when it
   * no longer exists. Throws when it can't be used now, such as while its
   * secrets can't be read.
   */
  connection?(
    pluginId: string,
    connectionId: string,
  ): Promise<HandoffConnection | undefined>;
  /**
   * Why the plugin's handoffs can't run now, such as the plugin being off,
   * in words that end "before <action>", by default "refreshing it".
   */
  unavailableReason?(
    pluginId: string,
    toolId: string,
    action?: string,
  ): Promise<string | undefined>;
  onChange(records: Handoff[]): void;
  /**
   * The loopback URL a handoff's hooks post to, with its token (#726).
   * Without it, starts carry no hook.
   */
  hookUrl?(id: string, token: string): string;
  /** Runs when a handoff is removed, so its hook state goes with it. */
  onRemove?(id: string): void;
  /**
   * Hand-off worktrees (#860). Without them every start runs in the
   * repository folder.
   */
  worktrees?: Pick<
    Worktrees,
    "create" | "newestLive" | "liveOf" | "sourceFor" | "hold"
  >;
  events?: ApiEvents;
  now?: () => number;
  /** Handoffs per `readHandoffStates` call. Tests make it small. */
  refreshBatchSize?: number;
}

/**
 * 100 handoffs, each with at most a 4 KB native result plus title, branch and
 * pull requests, keep a refresh answer far below the runtime's 8 MiB result
 * limit (`MAX_PLUGIN_RESULT_BYTES`).
 */
export const REFRESH_BATCH_SIZE = 100;

/**
 * How long a tool's thread listing in a folder answers every item page
 * before the tool is asked again, failed or not.
 */
export const THREAD_LISTING_INTERVAL_MS = 5 * 60_000;
/** Threads asked of a tool per folder, changed within the last 30 days. */
const THREAD_LISTING_LIMIT = 50;
const THREAD_LISTING_WINDOW_MS = 30 * 86_400_000;
/**
 * Link takes a thread from a listing at most this old. An item page left
 * open longer reopens the item, which lists again.
 */
export const THREAD_LINK_MAX_AGE_MS = 30 * 60_000;

interface ThreadListing {
  at: number;
  threads: ListedHandoffThread[];
  failed: boolean;
}

/**
 * A review handoff's item id (#984), made from the pull request's Deck
 * key: the same pull request always has the same one, and no backlog item
 * has it.
 */
export function reviewWorkItemId(pullRequest: string): string {
  return `review-${createHash("sha256").update(pullRequest).digest("hex").slice(0, 32)}`;
}

export class HandoffRefused extends Error {
  /** What the window can do about it beside the reason (#819). */
  readonly refusal?: Omit<HandoffStartRefusal, "error">;
  constructor(message: string, refusal?: Omit<HandoffStartRefusal, "error">) {
    super(message);
    if (refusal && Object.keys(refusal).length) this.refusal = refusal;
  }
}
export class HandoffTemplateRefused extends HandoffRefused {}
/**
 * A start whose outcome is unknown (#857): the tool may run in the worktree
 * this start made, so Ajour kept it and recorded no handoff.
 */
export class HandoffMayHaveStarted extends HandoffRefused {}
/** A start or link with a tool switched off (#760): `tool_off`. */
export class HandoffToolOff extends HandoffRefused {}

/** The settings among `settings` that the tool declares. */
function declaredSettings(
  settings: HandoffFolderSettings,
  declared: ReadonlySet<string>,
): HandoffFolderSettings {
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => declared.has(key)),
  );
}

/**
 * What the window can do about a refused start, from the plugin's hint
 * (#819). A branch that exists counts only when the start asked for one. A
 * setting counts only when it is one of the tool's text settings: the
 * window asks for it with its label, and a value the start sent is the one
 * refused.
 */
function startRefusal(
  error: unknown,
  tool: HandoffTool,
  request: StartHandoffRequest,
): Omit<HandoffStartRefusal, "error"> | undefined {
  const hint =
    error instanceof PluginOperationFailure ? error.handoffRefusal : undefined;
  if (!hint || "mayHaveStarted" in hint) return undefined;
  if ("branchExists" in hint)
    return request.branch ? { branchExists: true } : undefined;
  const field = tool.settings?.find(
    (candidate) => candidate.id === hint.setting && candidate.type === "text",
  );
  if (!field) return undefined;
  const value = request.settings[field.id];
  return {
    setting: {
      id: field.id,
      label: field.label,
      ...(field.helpText ? { helpText: field.helpText } : {}),
      ...(typeof value === "string" && value.length <= 500 ? { value } : {}),
    },
  };
}

/**
 * How a plugin operation can fail after the tool may have started its
 * thread (#857): it ran past its time, its process ended under it, or its
 * answer was too large to read. An answer that fails validation
 * (`InvalidPluginResultError`) counts too: the tool did answer. So does a
 * cancelled operation (`PluginOperationCancelled`), as when the user turns
 * the plugin off while the tool reads back what it launched. A thrown
 * error says so itself with `mayHaveStarted`.
 */
const UNKNOWN_OUTCOMES: ReadonlySet<string> = new Set([
  "timeout",
  "crashed",
  "exited_early",
  "result_too_large",
]);

/** Whether a failed start may have left the tool running (see `UNKNOWN_OUTCOMES`). */
const mayHaveStarted = (error: unknown) =>
  error instanceof InvalidPluginResultError ||
  error instanceof PluginOperationCancelled ||
  (error instanceof PluginOperationFailure &&
    (UNKNOWN_OUTCOMES.has(error.reason) ||
      (error.handoffRefusal !== undefined &&
        "mayHaveStarted" in error.handoffRefusal)));

/** Whether a filled branch is a name git takes, and fits a start request. */
const isUsableBranch = (branch: string) =>
  branch.length <= 500 && isValidHandoffBranch(branch);

/**
 * Refuses a branch a start is about to create that git wouldn't take: the
 * branch template's, since the route's schema already checked a typed one.
 * An empty branch is none, and passes.
 */
function checkBranch(branch: string) {
  if (branch && !isUsableBranch(branch))
    throw new HandoffTemplateRefused(
      "The branch template produces an invalid git branch. Edit the branch template.",
    );
}

/**
 * Answers what the worktrees module refused, in the start's words. The
 * module checks the branch only once it knows the folder takes a worktree
 * (`Worktrees.create`, `Worktrees.sourceFor`), and before it makes
 * anything. So the branch is judged here, after that answer, and never
 * before: a folder that is no git checkout, or a computer without git,
 * starts in the main folder whatever the branch template fills to. A name
 * the template made is refused with the template named.
 */
function refusePlace(error: unknown, branch: string): never {
  if (!(error instanceof WorktreeRefused)) throw error;
  if (error.reason === "invalid_branch") checkBranch(branch);
  throw new HandoffRefused(error.message);
}

/**
 * Where one start runs, and what the tool is told of it. With no worktree
 * it is the main folder, which is the repository folder itself.
 */
interface StartPlace {
  /** The worktree the tool starts in: a new one, or one the item has. */
  worktree?: Worktree;
  /** The worktree this start made, to keep once the tool answered, or take back. */
  created?: CreatedWorktree;
  /**
   * The branch the tool is told, which the handoff records. Absent, the
   * start names none and the record has none.
   */
  branch?: string;
  /**
   * The tool makes the worktree itself (#863), on `branch`, from this
   * source, such as `origin/main`. Ajour made nothing.
   */
  ownSource?: string;
  /** The fetch of `ownSource` failed: the tool starts from the last fetched copy. */
  ownSourceStale?: boolean;
}

/** Why a tool that uses a connection has none to run with. */
const pickConnection = (tool: HandoffTool) =>
  `Pick a connection for ${tool.label ?? tool.id} in its settings on the plugin's page.`;
const DELETED_CONNECTION =
  "The connection this handoff ran through was deleted.";
/**
 * Why a tool that is off can't do something new: only the plugin's page
 * turns it on (#760). Its handoffs keep refreshing and opening.
 */
const toolIsOff = (tool: HandoffTool, action: string) =>
  `${tool.label ?? tool.id} is off. Turn it on in the plugin's Handoff tools to ${action}.`;
/** A handoff started before its tool used a connection can't go on. */
export const HANDOFF_NEEDS_CONNECTION =
  "This tool now hands off through a connection. Start a new handoff.";

/** Local handoffs and refresh scheduling. The host owns project scope. */
export class Handoffs {
  private readonly options: Options;
  private readonly now: () => number;
  private visible = false;
  private ticking = false;
  private refreshing?: Promise<unknown>;
  /** The last start of each item in each repository folder (`inTurn`). */
  private readonly startTurns = new Map<string, Promise<unknown>>();
  private lastPublished?: string;
  /**
   * Each tool's last listing per folder and connection, by `listingKey`,
   * kept in memory: the offers on item pages come from it, and Link takes
   * the thread from it, never from the window.
   */
  private readonly listings = new Map<
    string,
    ThreadListing | Promise<ThreadListing>
  >();
  /**
   * When each thread was closed in its tool (#850), by `closedThreadKey`, so
   * a listing taken before the close, cached or under way, never offers it
   * again. Kept as long as Link accepts a listing.
   */
  private readonly closedThreads = new Map<string, number>();
  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
  }
  setVisible(visible: boolean) {
    this.visible = visible;
  }
  async publish(force = false) {
    const records = await this.options.storage.listHandoffs();
    const visible = JSON.stringify(
      records.map(({ checkedAt: _checkedAt, ...record }) => record),
    );
    if (force || visible !== this.lastPublished) {
      this.lastPublished = visible;
      this.options.onChange(records);
    }
  }
  /**
   * Starts a thread for an item. The answer is the new handoff, with the
   * worktree it runs in when Ajour started it in one (`startPlace`).
   */
  async start(input: HandoffStartRoute): Promise<HandoffStartAnswer> {
    const folder = (
      await this.options.storage.listRepositoryFolders(input.projectId)
    ).find((f) => f.id === input.folderId);
    if (!folder)
      throw new HandoffRefused(
        "This repository folder is no longer available.",
      );
    const plugin = (await this.options.plugins.listPlugins()).find(
      (p) => p.id === input.pluginId,
    );
    const tool = plugin?.capabilities.handoff?.tools.find(
      (t) => t.id === input.toolId,
    );
    if (!plugin?.capabilities.handoff || !tool)
      throw new HandoffRefused("This handoff tool is not available.");
    if (!(await this.enabledTools(input.pluginId)).has(tool.id))
      throw new HandoffToolOff(toolIsOff(tool, "hand off to it"));
    const connection = await this.startConnection(input, tool);
    const templates =
      (await this.options.storage.getHandoffTemplates(input.pluginId)) ??
      handoffTemplateDefaults(plugin.capabilities.handoff.promptTemplate);
    // A spec fills the Spec set; the profile's prompt stands in for the
    // one the user didn't write (#1088), as Review prompt shows it.
    const toolRef = { pluginId: input.pluginId, toolId: tool.id };
    const { filled, refusal, notice, sendsSpecItems } = resolveHandoff(
      templates,
      {
        level: input.spec ? "spec" : "item",
        ...(input.profilePrompt ? { profilePrompt: input.profilePrompt } : {}),
        defaultPrompt: handoffTemplateDefaults(
          plugin.capabilities.handoff.promptTemplate,
        ).prompt,
        context: { ...input, repoName: folder.name },
        tool: toolRef,
      },
    );
    // Review prompt's own text replaces the filled prompt; the tool's
    // limit holds for it too.
    if (input.promptOverride === undefined) {
      if (refusal) throw new HandoffTemplateRefused(refusal);
    } else if (!handoffPromptFits(input.promptOverride, toolRef))
      throw new HandoffTemplateRefused(
        "The prompt is longer than Ajour can send, which is 1 MB. Shorten the prompt.",
      );
    // A spec's open items go to the tool only once the user agreed (#1088),
    // decided from what this start fills. Review prompt's text began as the
    // filled prompt, so it counts as the prompt does, and it keeps the need
    // of the templates it began from, which may have sent them.
    const overrideSendsSpecItems =
      input.promptOverride !== undefined &&
      input.promptOverrideSendsSpecItems === true;
    if ((sendsSpecItems || overrideSendsSpecItems) && !input.specItemsConsent)
      throw new HandoffRefused(
        `Hand off sends this spec's open items to ${tool.label ?? "the tool"}. Agree to send them first.`,
        { specItemsConsent: true },
      );
    // The branch a new worktree gets, and the one a tool is told where
    // Ajour makes none: the name the start gave, else the template's. An
    // empty one is no longer a choice of place (#861): a new worktree then
    // gets its folder's name as its branch.
    // It is checked where the start creates it, once the folder is known
    // to take a worktree (`refusePlace`): a start in a worktree the item
    // has works on that worktree's branch instead, a start in the main
    // folder creates none, and a tool that makes its own worktree gets
    // none in the main folder (#863).
    const branch =
      (input.startIn?.kind === "new" ? input.startIn.branch : undefined) ??
      filled.branch;
    // An empty title (an empty template, or a slot the item doesn't have)
    // falls back to the item's own title; an empty prompt can't be sent.
    const title =
      handoffTitle(filled.title).trim() ||
      handoffTitle(input.item.title).trim() ||
      input.item.key;
    const prompt = input.promptOverride ?? filled.prompt;
    if (!prompt.trim())
      throw new HandoffTemplateRefused(
        "The prompt template produces an empty prompt for this item. Edit the prompt template.",
      );
    // The id and hook token exist before the start, so the tool can be
    // given the URL; only a start that succeeds keeps them. A tool that
    // doesn't follow state gets none: a hook only makes Ajour read state.
    const id = randomUUID();
    const follows = tool.followsState !== false;
    const hook =
      this.options.hookUrl && follows ? createHookToken() : undefined;
    // The folder's remembered settings, then the route's own (#819). Only
    // settings the tool still declares count. They are kept per repository
    // folder, so its worktrees share them.
    const declared = new Set((tool.settings ?? []).map((field) => field.id));
    const named = declaredSettings(input.settings, declared);
    const settings = {
      ...declaredSettings(
        await this.options.storage.getHandoffFolderSettings(
          input.pluginId,
          tool.id,
          folder.id,
        ),
        declared,
      ),
      ...named,
    };
    // Last before the tool is asked: a new worktree is made only for a
    // start nothing above refused. One start of an item in a repository
    // folder picks its place and runs at a time, until its worktree is kept
    // or taken back. So a second start sees how the first ended: it never
    // joins a worktree the first is about to remove, and two never make two.
    // A worktree the item already has is held from here until its handoff
    // is kept: automatic clean up must not remove a worktree whose tool is
    // being started, and Ajour holds no thread for it yet (#864). A new
    // worktree needs no hold: git keeps it locked until its tool answered.
    const held: { release?: () => void } = {};
    const { place, record } = await this.inTurn(
      JSON.stringify([input.projectId, input.folderId, input.workItemId]),
      async () => {
        const place = await this.startPlace(input, tool, branch);
        if (place.worktree && !place.created) {
          // Taken under the repository's lock: a removal under way ends
          // first, and its worktree is then gone.
          const hold = await this.options.worktrees
            ?.hold(place.worktree.id)
            .catch((error: unknown) => {
              if (error instanceof WorktreeRefused)
                throw new HandoffRefused(
                  "This worktree is no longer available. Choose another place to start.",
                );
              throw error;
            });
          held.release = hold?.release;
          // The tool works on what is checked out there now, which a tool
          // may have switched (#857): it is told that branch, or none when
          // the worktree is detached, and the handoff records it.
          if (hold) {
            if (hold.branch) place.branch = hold.branch;
            else delete place.branch;
          }
        }
        let record: Handoff;
        try {
          const request = startHandoffRequestSchema.parse({
            tool: input.toolId,
            // In a worktree the tool gets the worktree's own folder id, and the
            // branch Ajour checked out there.
            folder: place.worktree
              ? { id: place.worktree.id, name: place.worktree.name }
              : { id: folder.id, name: folder.name },
            // A worktree made for this start goes when the tool refuses it.
            // The repository folder stays, so the tool can send the user
            // there for a step that must last, such as trusting the folder.
            ...(place.worktree
              ? { repositoryFolder: { id: folder.id, name: folder.name } }
              : {}),
            title,
            ...(place.branch ? { branch: place.branch } : {}),
            // Only a tool that makes its own worktree gets a source, with
            // the branch to create from it (#863).
            ...(place.ownSource ? { source: place.ownSource } : {}),
            prompt,
            item: { key: input.item.key, url: input.item.url },
            settings,
            ...(hook
              ? { hook: { url: this.options.hookUrl!(id, hook.token) } }
              : {}),
          });
          let result: StartHandoffResult;
          try {
            result = await this.options.plugins.startHandoff(
              input.pluginId,
              request,
              input.projectId,
              ...(connection ? [connection] : []),
            );
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "The tool refused the handoff.";
            // The tool may run in the worktree this start made: it stays,
            // and so does its branch, for the user to look at (#857).
            if (place.created && mayHaveStarted(error))
              throw new HandoffMayHaveStarted(
                `${message} Ajour kept the worktree ${place.created.worktree.name} because the tool may have started there.`,
              );
            throw new HandoffRefused(
              message,
              startRefusal(error, tool, request),
            );
          }
          const { pluginId, toolId, workItemId, projectId, folderId } = input;
          record = startHandoff(
            {
              id,
              pluginId,
              toolId,
              workItemId,
              projectId,
              folderId,
              ...(place.worktree ? { worktreeId: place.worktree.id } : {}),
              ...(place.ownSource ? { ownWorktree: true as const } : {}),
              ...(connection ? { connectionId: connection.id } : {}),
              title: request.title,
              // What the tool was told, also in the main folder, as before
              // worktrees. A state read replaces it with the tool's own.
              branch: request.branch,
            },
            result,
            this.now(),
            follows,
          );
        } catch (error) {
          if (error instanceof HandoffMayHaveStarted) {
            await place.created?.keep();
            throw error;
          }
          // Nothing started: a worktree made for this start goes, with its branch.
          await place.created?.discard();
          throw error;
        }
        // The tool works in the worktree from here on, so it stays whatever
        // happens next.
        await place.created?.keep();
        return { place, record };
      },
    ).catch((error: unknown) => {
      held.release?.();
      throw error;
    });
    // Once kept, the handoff itself says the worktree was just used.
    await this.options.storage
      .addHandoff(record, hook?.tokenHash)
      .finally(() => held.release?.());
    await this.options.storage
      .useRepositoryFolder(input.projectId, input.folderId)
      .catch(() => undefined);
    // The source the user picked made this worktree: the folder's next new
    // worktree starts from it too, until they pick another (#861). So does
    // the source they picked for a tool that made its own (#863).
    const pickedSource =
      input.startIn?.kind === "new" && input.startIn.source
        ? (place.created?.worktree.source ?? place.ownSource)
        : undefined;
    if (pickedSource)
      await this.options.storage
        .rememberWorktreeSource(input.projectId, input.folderId, pickedSource)
        .catch(() => undefined);
    // The tool took the settings the route named, such as the base branch
    // the user gave when it refused another: later starts here use them.
    if (Object.keys(named).length)
      await this.options.storage
        .rememberHandoffFolderSettings(
          input.pluginId,
          tool.id,
          folder.id,
          named,
        )
        .catch(() => undefined);
    await this.publish();
    return {
      ...record,
      ...(place.worktree ? { worktree: place.worktree } : {}),
      // A tool that made its own worktree has none to name its source.
      ...(place.ownSource ? { source: place.ownSource } : {}),
      ...(place.created?.sourceStale || place.ownSourceStale
        ? { sourceStale: true as const }
        : {}),
      // Review prompt's own text sent no template, so nothing to say.
      ...(notice && input.promptOverride === undefined ? { notice } : {}),
    };
  }
  /**
   * Starts a review handoff (#984): a pull request's review, in the Deck
   * worktree at its head that `folder` names. The caller filled the
   * prompt and made the folder. A tool that makes its own worktree gets
   * no branch and no source, as under Main folder, so it starts there too.
   */
  async startReview(input: {
    /** The handoff's id, when the prompt had to name it, as a bot's does. */
    id?: string;
    pluginId: string;
    toolId: string;
    connectionId?: string;
    /** The pull request, its head, and the Deck worktree's folder there. */
    pullRequest: { key: string; head: string; root: string; bot?: true };
    /** The Deck worktree at the head, by the id the broker resolves. */
    folder: { id: string; name: string };
    /** The pull request's ref (`billing-api#482`) and link, as the tool's item. */
    item: { key: string; url: string };
    title: string;
    prompt: string;
  }): Promise<Handoff> {
    const plugin = (await this.options.plugins.listPlugins()).find(
      (p) => p.id === input.pluginId,
    );
    const tool = plugin?.capabilities.handoff?.tools.find(
      (t) => t.id === input.toolId,
    );
    if (!plugin?.capabilities.handoff || !tool)
      throw new HandoffRefused("This handoff tool is not available.");
    if (!(await this.enabledTools(input.pluginId)).has(tool.id))
      throw new HandoffToolOff(toolIsOff(tool, "review with it"));
    // A tool that makes its own worktree gets no branch and no source here,
    // as under Main folder (#863): it starts in Deck's worktree as it is.
    if (!input.prompt.trim())
      throw new HandoffTemplateRefused(
        "The Review prompt is empty for this pull request. Edit the Review prompt template.",
      );
    const connection = await this.startConnection(input, tool);
    const id = input.id ?? randomUUID();
    const follows = tool.followsState !== false;
    const hook =
      this.options.hookUrl && follows ? createHookToken() : undefined;
    const request = startHandoffRequestSchema.parse({
      tool: tool.id,
      folder: input.folder,
      title: handoffTitle(input.title).trim() || input.item.key,
      prompt: input.prompt,
      item: input.item,
      settings: {},
      ...(hook ? { hook: { url: this.options.hookUrl!(id, hook.token) } } : {}),
    });
    let result: StartHandoffResult;
    try {
      result = await this.options.plugins.startHandoff(
        input.pluginId,
        request,
        DECK_REVIEW_PROJECT_ID,
        ...(connection ? [connection] : []),
      );
    } catch (error) {
      throw new HandoffRefused(
        error instanceof Error ? error.message : "The tool refused the review.",
        startRefusal(error, tool, request),
      );
    }
    const record: Handoff = {
      ...startHandoff(
        {
          id,
          pluginId: input.pluginId,
          toolId: tool.id,
          workItemId: reviewWorkItemId(input.pullRequest.key),
          projectId: DECK_REVIEW_PROJECT_ID,
          folderId: input.folder.id,
          ...(connection ? { connectionId: connection.id } : {}),
          title: request.title,
        },
        result,
        this.now(),
        follows,
      ),
      pullRequest: input.pullRequest,
    };
    await this.options.storage.addHandoff(record, hook?.tokenHash);
    await this.publish();
    return record;
  }

  /** Runs the work of one key one at a time, in the order asked. */
  private async inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.startTurns.get(key);
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.startTurns.set(key, turn);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (this.startTurns.get(key) === turn) this.startTurns.delete(key);
    }
  }
  /**
   * Where a start runs. The request's Start in says it (#861): the main
   * folder, a new worktree, or a worktree the item already has in the
   * repository folder. Without one (#860) it is the item's newest worktree
   * there that is still on disk, else what the project chose for itself
   * (#864), else what Settings › Worktrees says. Under
   * Ask each time the window always names the place, so a start that
   * doesn't gets a new worktree, as a fresh install does. The main folder
   * is the repository folder itself, so its place names no worktree. The
   * tool is still told the branch there, and the handoff records it, as
   * before worktrees (`mainFolder`). A folder Ajour
   * can't make a worktree in (no git, or not a git checkout) always starts
   * there, whatever the branch template fills to. A worktree Ajour can't
   * make, or one that is gone, refuses the start, in words the user reads.
   * So does a branch that is no valid git branch, but only where the start
   * creates it, in a new worktree, and so only once the folder is known to
   * take one (`refusePlace`). A tool that makes its own worktree never
   * gets one of Ajour's (`ownWorktreePlace`).
   */
  private async startPlace(
    input: HandoffStartRoute,
    tool: HandoffTool,
    branch: string,
  ): Promise<StartPlace> {
    /**
     * The main folder. A tool that doesn't make its own worktree is told
     * the branch, and the handoff records it, as before worktrees: a
     * plugin released before `ownWorktree` may make its worktree from it,
     * and refuse a start without one. A tool that ignores it works on what
     * is checked out, and its card then shows a branch it isn't on until a
     * state read says another: that is how it was before worktrees, left
     * for a follow-up. Ajour creates no branch here, so a name git
     * wouldn't take refuses nothing: it is left out, never sent, and so
     * never recorded.
     */
    const mainFolder = (): StartPlace =>
      branch && isUsableBranch(branch) ? { branch } : {};
    const worktrees = this.options.worktrees;
    if (tool.ownWorktree)
      return worktrees ? this.ownWorktreePlace(input, branch, worktrees) : {};
    if (!worktrees) return mainFolder();
    const choice = input.startIn;
    if (choice?.kind === "main") return mainFolder();
    if (choice?.kind === "worktree") {
      const named = (
        await worktrees.liveOf(input.projectId, input.workItemId)
      ).find(
        (worktree) =>
          worktree.id === choice.worktreeId &&
          worktree.repositoryFolderId === input.folderId,
      );
      if (!named)
        throw new HandoffRefused(
          "This worktree is no longer available. Choose another place to start.",
        );
      return { worktree: named, branch: named.branch };
    }
    if (!choice) {
      const earlier = await worktrees.newestLive(
        input.projectId,
        input.folderId,
        input.workItemId,
      );
      if (earlier) return { worktree: earlier, branch: earlier.branch };
      if ((await this.defaultStartIn(input.projectId)) === "main")
        return mainFolder();
    }
    try {
      const created = await worktrees.create({
        projectId: input.projectId,
        repositoryFolderId: input.folderId,
        workItemId: input.workItemId,
        itemKey: input.item.key,
        ...(branch ? { branch } : {}),
        ...(choice?.source ? { source: choice.source } : {}),
      });
      // Where Ajour can make no worktree, the start runs in the main folder.
      if (created.kind !== "created") return mainFolder();
      return {
        worktree: created.worktree,
        created,
        branch: created.worktree.branch,
      };
    } catch (error) {
      return refusePlace(error, branch);
    }
  }
  /**
   * Where a project's hand offs start when a start names no place: the
   * project's own choice on this computer (#864), else what Settings ›
   * Worktrees says.
   */
  private async defaultStartIn(projectId: string): Promise<WorktreeStartIn> {
    return startInOf(await this.options.storage.getProjectStartIn(projectId));
  }
  /**
   * Where a tool that makes its own worktree starts (#863): always in the
   * repository folder, and Ajour makes nothing. Start in still decides
   * what the tool does there, by what its request carries.
   *
   * - Main folder, chosen for this hand off, by the project or in Settings: no branch and
   *   no source, so the tool works on what is checked out.
   * - New worktree: the branch to create and the source it starts from,
   *   the one the user chose, else the folder's default one, as for a
   *   worktree Ajour makes. A remote's branch is fetched first, as for
   *   such a worktree, and a fetch that fails is said in the answer. An
   *   empty branch template gives the name such a worktree's folder would
   *   get, `aj-<item key>`, or `aj-<start of the item's id>` for an item
   *   without a key: an empty branch never means the main folder. A name
   *   the repository has, typed or the template's, gets `-2`, then `-3`,
   *   as a worktree of Ajour's would.
   * - A worktree the item has, chosen or its newest by default: the tool
   *   can't join a worktree of Ajour's, so this is New worktree. The
   *   template's name is then that worktree's branch, so the free name
   *   matters most here: the tool gets `<name>-2`.
   *
   * A folder that gets no worktree (no git, or not a git checkout) is the
   * main folder, whatever the branch: it is judged only once the folder is
   * known to take a worktree (`refusePlace`). A source the repository
   * doesn't have refuses the start, and so does a branch git can't create.
   */
  private async ownWorktreePlace(
    input: HandoffStartRoute,
    branch: string,
    worktrees: NonNullable<Options["worktrees"]>,
  ): Promise<StartPlace> {
    const choice = input.startIn;
    if (choice?.kind === "main") return {};
    if (!choice) {
      const earlier = await worktrees.newestLive(
        input.projectId,
        input.folderId,
        input.workItemId,
      );
      // The default counts only for an item without a worktree, as for any tool.
      if (!earlier && (await this.defaultStartIn(input.projectId)) === "main")
        return {};
    }
    let source: Awaited<ReturnType<typeof worktrees.sourceFor>>;
    try {
      source = await worktrees.sourceFor({
        projectId: input.projectId,
        repositoryFolderId: input.folderId,
        branch: branch || worktreeBaseName(input.item.key, input.workItemId),
        ...(choice?.kind === "new" && choice.source
          ? { source: choice.source }
          : {}),
      });
    } catch (error) {
      return refusePlace(error, branch);
    }
    if (source.kind === "unavailable") return {};
    return {
      branch: source.branch,
      ownSource: source.name,
      ownSourceStale: source.stale,
    };
  }
  /**
   * The connection a start runs through: the one the route names, else the
   * one the tool's settings picked, else the plugin's only connection. A
   * tool that uses none gets none.
   */
  private async startConnection(
    input: Pick<HandoffStartRoute, "pluginId" | "connectionId">,
    tool: HandoffTool,
  ): Promise<HandoffConnection | undefined> {
    if (tool.connection !== "required") {
      if (input.connectionId)
        throw new HandoffRefused(
          `${tool.label ?? tool.id} uses no connection.`,
        );
      return undefined;
    }
    const connectionId =
      input.connectionId ??
      (await this.pickedConnection(input.pluginId, tool.id));
    if (!connectionId) throw new HandoffRefused(pickConnection(tool));
    let connection: HandoffConnection | undefined;
    try {
      connection = await this.options.connection?.(
        input.pluginId,
        connectionId,
      );
    } catch (error) {
      throw new HandoffRefused(
        error instanceof Error
          ? error.message
          : "This connection can't be used now.",
      );
    }
    if (!connection)
      throw new HandoffRefused("This connection no longer exists.");
    return connection;
  }
  /** The ids of the plugin's tools the user turned on on this device. */
  private async enabledTools(pluginId: string): Promise<ReadonlySet<string>> {
    return new Set(await this.options.storage.getEnabledHandoffTools(pluginId));
  }
  /** The connection the tool's settings picked, else the plugin's only one. */
  private async pickedConnection(pluginId: string, toolId: string) {
    const picked = (
      await this.options.storage.getHandoffToolConnections(pluginId)
    )[toolId];
    if (picked) return picked;
    const connections = await this.options.storage.listConnections(pluginId);
    return connections.length === 1 ? connections[0]!.id : undefined;
  }
  /**
   * Which of the plugin's tools that are on this computer has. A tool that
   * is off isn't detected or listed, and with none on the plugin isn't
   * asked. Tools without a connection are detected together, as before;
   * each connection the tools' settings picked is detected for its own
   * tools. A connection that fails marks only its tools missing, with why.
   */
  async detect(
    pluginId: string,
    projectId: string,
  ): Promise<DetectToolsResult> {
    const detectTools = this.options.plugins.detectTools?.bind(
      this.options.plugins,
    );
    if (!detectTools) throw new HandoffRefused("Detection is unavailable.");
    const plugin = (await this.options.plugins.listPlugins()).find(
      (p) => p.id === pluginId,
    );
    const enabled = await this.enabledTools(pluginId);
    const tools = (plugin?.capabilities.handoff?.tools ?? []).filter((tool) =>
      enabled.has(tool.id),
    );
    if (!tools.length) return { tools: [] };
    const connected = tools.filter((tool) => tool.connection === "required");
    if (!connected.length) {
      const answer = await detectTools(pluginId, projectId);
      return {
        tools: answer.tools.filter((tool) => enabled.has(tool.id)),
      };
    }
    const plain = new Set(
      tools.filter((tool) => tool.connection !== "required").map((t) => t.id),
    );
    const found: DetectToolsResult["tools"] = [];
    if (plain.size)
      found.push(
        ...(await detectTools(pluginId, projectId)).tools.filter((tool) =>
          plain.has(tool.id),
        ),
      );
    const groups = new Map<string, HandoffTool[]>();
    const unpicked: HandoffTool[] = [];
    for (const tool of connected) {
      const connectionId = await this.pickedConnection(pluginId, tool.id);
      if (!connectionId) unpicked.push(tool);
      else
        groups.set(connectionId, [...(groups.get(connectionId) ?? []), tool]);
    }
    for (const [connectionId, group] of groups) {
      const ids = new Set(group.map((tool) => tool.id));
      try {
        const connection = await this.options.connection?.(
          pluginId,
          connectionId,
        );
        if (!connection) throw new Error("This connection no longer exists.");
        const answer = await detectTools(pluginId, projectId, connection);
        found.push(...answer.tools.filter((tool) => ids.has(tool.id)));
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : "Detection failed.";
        found.push(
          ...group.map((tool) => ({ id: tool.id, available: false, reason })),
        );
      }
    }
    found.push(
      ...unpicked.map((tool) => ({
        id: tool.id,
        available: false,
        reason: pickConnection(tool),
      })),
    );
    return { tools: found };
  }
  /**
   * The threads of the project's repository folders, and of the item's
   * worktrees still on disk (#862), whose title names one of the item's
   * keys, from each tool that is on and lists its threads. A tool is asked
   * once per folder and once per worktree, because some tools list threads
   * by exact folder. The worktrees come first: a thread a tool lists in a
   * worktree and in its repository folder is offered in the worktree, the
   * more exact of the two.
   * Tools that run each other, such as T3 Code running Codex threads, may
   * each offer the same work: no tool's threads are filtered out. A tool lists
   * a folder at most once every `THREAD_LISTING_INTERVAL_MS`, so opening
   * items reads the last listing. Threads linked to any handoff, and those
   * dismissed for this item, aren't offered. Refuses an item whose handoffs
   * are all in another project (`checkItemProject`).
   */
  async findThreads(
    projectId: string,
    workItemId: string,
    keys: readonly string[],
  ): Promise<{ offers: HandoffThreadOffer[]; listed: number; failed: number }> {
    await this.checkItemProject(workItemId, projectId);
    if (!keys.some(Boolean) || !this.options.plugins.listThreads)
      return { offers: [], listed: 0, failed: 0 };
    const folders = await this.options.storage.listRepositoryFolders(projectId);
    if (!folders.length) return { offers: [], listed: 0, failed: 0 };
    // A worktree's id is a folder id: the tool lists it like any folder.
    const places = [
      ...(
        (await this.options.worktrees?.liveOf(projectId, workItemId)) ?? []
      ).map((worktree) => worktree.id),
      ...folders.map((folder) => folder.id),
    ];
    const threads: ListedHandoffThread[] = [];
    let listed = 0;
    let failed = 0;
    for (const plugin of await this.options.plugins.listPlugins()) {
      const tools = plugin.capabilities.handoff?.tools ?? [];
      const enabled = tools.length
        ? await this.enabledTools(plugin.id)
        : new Set<string>();
      for (const tool of tools) {
        if (!tool.listsThreads || !enabled.has(tool.id)) continue;
        if (await this.options.unavailableReason?.(plugin.id, tool.id))
          continue;
        let connection: HandoffConnection | undefined;
        if (tool.connection === "required") {
          const connectionId = await this.pickedConnection(plugin.id, tool.id);
          if (!connectionId) continue;
          connection = await this.options
            .connection?.(plugin.id, connectionId)
            .catch(() => undefined);
          if (!connection) continue;
        }
        // One folder at a time: a plugin runs few commands at once.
        for (const folderId of places) {
          const listing = await this.listing(
            plugin.id,
            tool.id,
            folderId,
            projectId,
            connection,
          );
          if (listing.fresh) {
            listed++;
            if (listing.failed) failed++;
          }
          threads.push(...listing.threads);
        }
      }
    }
    return {
      offers: selectThreadOffers({
        keys,
        workItemId,
        threads,
        handoffs: await this.options.storage.listHandoffs(),
        dismissals: await this.options.storage.listHandoffThreadDismissals(),
      }),
      listed,
      failed,
    };
  }
  /**
   * Whether a thread no handoff links still works in each of these
   * worktrees, for clean up (#857): one the user took off its item with
   * Remove from item, or one started by hand in the worktree. Each tool
   * that is on and lists its threads is asked now, past the listing cache,
   * for the threads in each worktree, by the worktree's id, a folder id as
   * `findThreads` sends it. The threads a handoff links are left out, since
   * `refresh` reads those. The others' state is the one the listing gives:
   * `readHandoffStates` is never asked, since a tool's read may act on the
   * thread, as Claude Code's stops a finished background job. A tool that
   * doesn't follow state is left out (#873). Answers the worktrees where
   * such a thread is `working` or `needs-you` (`running`), those where a
   * listing failed, gave such a thread no state or Unknown, or returned as
   * many threads as its limit, so it may have cut one (`unconfirmed`), and
   * how many listings it asked for.
   */
  async unlinkedThreadsIn(
    worktrees: readonly Pick<Worktree, "id" | "projectId">[],
  ): Promise<{ running: string[]; unconfirmed: string[]; listings: number }> {
    const running = new Set<string>();
    const unconfirmed = new Set<string>();
    let listings = 0;
    if (!worktrees.length || !this.options.plugins.listThreads)
      return { running: [], unconfirmed: [], listings };
    const handoffs = await this.options.storage.listHandoffs();
    const now = this.now();
    for (const plugin of await this.options.plugins.listPlugins()) {
      const tools = plugin.capabilities.handoff?.tools ?? [];
      const enabled = tools.length
        ? await this.enabledTools(plugin.id)
        : new Set<string>();
      for (const tool of tools) {
        // The guards of `findThreads`: a tool it wouldn't ask is not asked.
        if (!tool.listsThreads || tool.followsState === false) continue;
        if (!enabled.has(tool.id)) continue;
        if (await this.options.unavailableReason?.(plugin.id, tool.id))
          continue;
        let connection: HandoffConnection | undefined;
        if (tool.connection === "required") {
          const connectionId = await this.pickedConnection(plugin.id, tool.id);
          if (!connectionId) continue;
          connection = await this.options
            .connection?.(plugin.id, connectionId)
            .catch(() => undefined);
          if (!connection) continue;
        }
        const through = connection ? [connection] : [];
        // One worktree at a time: a plugin runs few commands at once.
        for (const worktree of worktrees) {
          if (running.has(worktree.id)) continue;
          listings++;
          try {
            const { threads } = await this.options.plugins.listThreads(
              plugin.id,
              {
                tool: tool.id,
                folder: { id: worktree.id },
                since: now - THREAD_LISTING_WINDOW_MS,
                limit: THREAD_LISTING_LIMIT,
              },
              worktree.projectId,
              ...through,
            );
            const unlinked = threads.filter(
              (thread) =>
                !handoffs.some((handoff) =>
                  sameThread(handoff, {
                    pluginId: plugin.id,
                    toolId: tool.id,
                    threadId: thread.threadId,
                    ...(connection ? { connectionId: connection.id } : {}),
                  }),
                ),
            );
            if (
              unlinked.some(
                (thread) =>
                  thread.state === "working" || thread.state === "needs-you",
              )
            )
              running.add(worktree.id);
            else if (
              // A full listing may have left out an older thread that works.
              threads.length >= THREAD_LISTING_LIMIT ||
              unlinked.some(
                (thread) => !thread.state || thread.state === "unknown",
              )
            )
              unconfirmed.add(worktree.id);
          } catch {
            // The plugin operation's event holds why. Nothing says the
            // threads there are idle.
            unconfirmed.add(worktree.id);
          }
        }
      }
    }
    return {
      running: [...running],
      unconfirmed: [...unconfirmed].filter((id) => !running.has(id)),
      listings,
    };
  }
  /** The tool's listing of one folder: the last one while recent, else a new one. */
  private async listing(
    pluginId: string,
    toolId: string,
    folderId: string,
    projectId: string,
    connection: HandoffConnection | undefined,
  ): Promise<ThreadListing & { fresh: boolean }> {
    const key = listingKey(pluginId, toolId, folderId, connection?.id);
    const cached = this.listings.get(key);
    if (cached instanceof Promise) return { ...(await cached), fresh: false };
    const now = this.now();
    if (cached && now - cached.at < THREAD_LISTING_INTERVAL_MS)
      return { ...cached, fresh: false };
    const pending = this.options.plugins.listThreads!(
      pluginId,
      {
        tool: toolId,
        folder: { id: folderId },
        since: now - THREAD_LISTING_WINDOW_MS,
        limit: THREAD_LISTING_LIMIT,
      },
      projectId,
      ...(connection ? [connection] : []),
    ).then(
      (result): ThreadListing => ({
        at: now,
        failed: false,
        threads: result.threads
          .map((thread) => ({
            ...thread,
            pluginId,
            toolId,
            folderId,
            ...(connection ? { connectionId: connection.id } : {}),
          }))
          // A thread closed while the tool listed may still be in its answer.
          .filter((thread) => !this.closedSince(thread, now)),
      }),
      // The plugin operation's event holds why; the item page offers none.
      (): ThreadListing => ({ at: now, failed: true, threads: [] }),
    );
    this.listings.set(key, pending);
    const listing = await pending;
    this.listings.set(key, listing);
    return { ...listing, fresh: true };
  }
  /**
   * Links a listed thread to an item, as a handoff whose state is unknown
   * until it is refreshed, right away. The thread comes from the tool's
   * last listing of that folder, so the window names only a thread a tool
   * listed, and only while the tool can still list threads and the listing
   * is at most `THREAD_LINK_MAX_AGE_MS` old, and never into a project other
   * than the item's handoffs' (`checkItemProject`). A thread found in one
   * of the item's worktrees (#862) links like any other: its handoff keeps
   * the repository folder and names the worktree, so it sits under it.
   */
  async adopt(input: HandoffAdoptRoute): Promise<Handoff> {
    await this.checkItemProject(input.workItemId, input.projectId);
    const folder = (
      await this.options.storage.listRepositoryFolders(input.projectId)
    ).find((f) => f.id === input.folderId);
    // Else the folder is one of the item's worktrees still on disk.
    const worktree = folder
      ? undefined
      : (
          await this.options.worktrees?.liveOf(
            input.projectId,
            input.workItemId,
          )
        )?.find((candidate) => candidate.id === input.folderId);
    if (!folder && !worktree)
      throw new HandoffRefused(
        "This repository folder is no longer available.",
      );
    const tool = (await this.options.plugins.listPlugins())
      .find((p) => p.id === input.pluginId)
      ?.capabilities.handoff?.tools.find((t) => t.id === input.toolId);
    if (!tool?.listsThreads)
      throw new HandoffRefused("This handoff tool is not available.");
    if (!(await this.enabledTools(input.pluginId)).has(tool.id))
      throw new HandoffToolOff(toolIsOff(tool, "link its threads"));
    const unavailable = await this.options.unavailableReason?.(
      input.pluginId,
      input.toolId,
      "linking its threads",
    );
    if (unavailable) throw new HandoffRefused(unavailable);
    const cached = this.listings.get(
      listingKey(
        input.pluginId,
        input.toolId,
        input.folderId,
        input.connectionId,
      ),
    );
    const listing = cached instanceof Promise ? undefined : cached;
    const thread = listing?.threads.find((t) => t.threadId === input.threadId);
    if (!listing || !thread)
      throw new HandoffRefused(
        "This thread is no longer listed. Open the item again to look for it.",
      );
    if (this.now() - listing.at > THREAD_LINK_MAX_AGE_MS)
      throw new HandoffRefused(
        "The threads were found too long ago. Open the item again to look for them.",
      );
    const linked = (await this.options.storage.listHandoffs()).some((h) =>
      sameThread(h, thread),
    );
    if (linked)
      throw new HandoffRefused("This thread is already linked to an item.");
    const follows = tool.followsState !== false;
    const record = adoptHandoff(
      {
        id: randomUUID(),
        workItemId: input.workItemId,
        projectId: input.projectId,
      },
      thread,
      this.now(),
      follows,
      worktree,
    );
    await this.options.storage.addHandoff(record);
    await this.publish();
    if (follows) await this.refresh(record.id);
    return (
      (await this.options.storage.listHandoffs()).find(
        (h) => h.id === record.id,
      ) ?? record
    );
  }
  /**
   * Items live only in the window, so the API takes an item's project from
   * the window. What it can check is the item's own handoffs: when the
   * item has some and none is in `projectId`, the window named the item
   * with another project's, and its keys would be matched against that
   * project's threads. An item moved to another project after its handoffs
   * started finds threads there once one handoff is there.
   */
  private async checkItemProject(workItemId: string, projectId: string) {
    const projects = new Set(
      (await this.options.storage.listHandoffs())
        .filter((handoff) => handoff.workItemId === workItemId)
        .map((handoff) => handoff.projectId),
    );
    if (projects.size && !projects.has(projectId))
      throw new HandoffRefused("This item's threads are in another project.");
  }
  /**
   * A thread closed in its tool leaves the listings taken before the close,
   * so the item page offers it no more and Link refuses it: those listings
   * are kept for minutes. A listing under way drops it when it lands
   * (`closedSince`). A listing taken after the close shows what the tool
   * lists then.
   */
  private forgetListedThread(thread: ThreadIdentity) {
    const at = this.now();
    for (const [key, closedAt] of this.closedThreads)
      if (at - closedAt > THREAD_LINK_MAX_AGE_MS)
        this.closedThreads.delete(key);
    this.closedThreads.set(closedThreadKey(thread), at);
    for (const [key, cached] of this.listings)
      if (!(cached instanceof Promise))
        this.listings.set(key, {
          ...cached,
          threads: cached.threads.filter(
            (listed) => !sameThread(listed, thread),
          ),
        });
  }
  /** Whether the thread was closed in its tool at or after `since`. */
  private closedSince(thread: ThreadIdentity, since: number) {
    const closedAt = this.closedThreads.get(closedThreadKey(thread));
    return closedAt !== undefined && closedAt >= since;
  }
  /** "Not this one": the thread is offered to that item no more. */
  async dismissThread(dismissal: HandoffThreadDismissal) {
    await this.options.storage.dismissHandoffThread(dismissal);
  }
  async remove(id: string) {
    await this.options.storage.removeHandoff(id);
    this.options.onRemove?.(id);
    await this.publish();
  }
  /**
   * Closes a handoff's thread in its tool, then forgets the handoff as
   * `remove` does (#850). Only a tool that declares `closesThreads` is
   * asked; the plugin stops the thread's work first when it runs. Any
   * refusal, Ajour's or the tool's, keeps the handoff. It runs as a batch,
   * so no refresh reads the thread while the tool closes it.
   */
  async close(id: string): Promise<{
    pluginId: string;
    toolId: string;
    closesThreads: HandoffCloseKind;
  }> {
    return this.runBatch(async () => {
      const record = (await this.options.storage.listHandoffs()).find(
        (h) => h.id === id,
      );
      if (!record) throw new HandoffRefused("This handoff no longer exists.");
      const plugin = (await this.options.plugins.listPlugins()).find(
        (p) => p.id === record.pluginId,
      );
      const tool = plugin?.capabilities.handoff?.tools.find(
        (t) => t.id === record.toolId,
      );
      if (!plugin)
        throw new HandoffRefused("The handoff plugin is unavailable.");
      if (!tool) throw new HandoffRefused("The handoff tool was removed.");
      if (!tool.closesThreads || !this.options.plugins.closeThread)
        throw new HandoffRefused(
          `${tool.label ?? tool.id} can't close its threads. Remove it from the item instead.`,
        );
      const unavailable = await this.options.unavailableReason?.(
        record.pluginId,
        record.toolId,
        "closing its thread",
      );
      if (unavailable) throw new HandoffRefused(unavailable);
      let connection: HandoffConnection | undefined;
      if (tool.connection === "required") {
        if (!record.connectionId)
          throw new HandoffRefused(HANDOFF_NEEDS_CONNECTION);
        connection = await this.options.connection?.(
          record.pluginId,
          record.connectionId,
        );
        if (!connection) throw new HandoffRefused(DELETED_CONNECTION);
      }
      const { threadId, native } = record;
      // The tool gets the folder the thread works in: its worktree's id.
      const folderId = handoffWorkFolder(record);
      try {
        await this.options.plugins.closeThread(
          record.pluginId,
          { tool: record.toolId, handoff: { id, threadId, folderId, native } },
          record.projectId,
          ...(connection ? [connection] : []),
        );
      } catch (error) {
        throw new HandoffRefused(
          error instanceof Error
            ? error.message
            : "The tool refused to close the thread.",
        );
      }
      this.forgetListedThread(record);
      await this.remove(id);
      return {
        pluginId: record.pluginId,
        toolId: record.toolId,
        closesThreads: tool.closesThreads,
      };
    });
  }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.refresh(undefined, true);
    } finally {
      this.ticking = false;
    }
  }
  /**
   * Why the user can't refresh this handoff, if so: its tool doesn't report
   * state now, whatever the record's state, so the card offers no Refresh.
   */
  async refreshRefusal(id: string): Promise<string | undefined> {
    const record = (await this.options.storage.listHandoffs()).find(
      (h) => h.id === id,
    );
    if (!record) return undefined;
    const tool = (await this.options.plugins.listPlugins())
      .find((p) => p.id === record.pluginId)
      ?.capabilities.handoff?.tools.find((t) => t.id === record.toolId);
    if (tool?.followsState !== false) return undefined;
    return `${tool.label ?? record.toolId} doesn't report progress here; open it there to follow it.`;
  }
  async refresh(id?: string, automatic = false) {
    return this.refreshRecords(
      (h) => id === undefined || h.id === id,
      automatic,
    );
  }
  /**
   * Refreshes one handoff because its tool's hook posted (#726): at once,
   * whatever the cadence, as a system job.
   */
  async refreshFromHook(id: string) {
    return this.refreshRecords((h) => h.id === id, false, "system");
  }
  /**
   * Refreshes the handoffs that ran through one connection, as when it was
   * deleted: they pause as unknown, with why.
   */
  async refreshConnection(pluginId: string, connectionId: string) {
    return this.refreshRecords(
      (h) => h.pluginId === pluginId && h.connectionId === connectionId,
      false,
    );
  }
  // Only one batch owns plugin state at a time. Manual work queues behind the
  // current batch, before the tick can enqueue its next batch.
  private async runBatch<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.refreshing;
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.refreshing = turn;
    await previous?.catch(() => undefined);
    try {
      return await run();
    } finally {
      release();
      if (this.refreshing === turn) this.refreshing = undefined;
    }
  }
  private async refreshRecords(
    selected: (record: Handoff) => boolean,
    automatic: boolean,
    trigger: "system" | "user" = automatic ? "system" : "user",
  ) {
    const now = this.now();
    // Started handoffs are checked too: their tool may follow state again,
    // and they pause like any other when the plugin or tool goes.
    const records = (await this.options.storage.listHandoffs()).filter(
      (h) =>
        selected(h) &&
        (!automatic ||
          (shouldRefresh(h, now) &&
            now - h.checkedAt >= (this.visible ? 30_000 : 120_000))),
    );
    const groups = new Map<string, Handoff[]>();
    for (const record of records) {
      // A session id is only meaningful on its own server, so each
      // connection reads its own handoffs.
      const key = JSON.stringify([
        record.pluginId,
        record.toolId,
        record.projectId,
        record.connectionId ?? null,
      ]);
      const group = groups.get(key) ?? [];
      group.push(record);
      groups.set(key, group);
    }
    const batches = [...groups.values()].flatMap((group) => {
      const batches: Handoff[][] = [];
      const size = this.options.refreshBatchSize ?? REFRESH_BATCH_SIZE;
      for (let i = 0; i < group.length; i += size)
        batches.push(group.slice(i, i + size));
      return batches;
    });
    const failures: Array<{
      pluginId: string;
      toolId: string;
      projectId: string;
      connectionId?: string;
      reason: string;
    }> = [];
    let succeeded = 0;
    for (const pending of batches) {
      await this.runBatch(async () => {
        const ids = new Set(pending.map((h) => h.id));
        const batch = (await this.options.storage.listHandoffs()).filter((h) =>
          ids.has(h.id),
        );
        if (!batch.length) return;
        const now = this.now();
        const first = batch[0]!;
        const openUnit = () => {
          const unit = this.options.events?.start("handoff.refresh", {
            kind: "job",
            trigger,
          });
          unit?.set({
            plugin: { id: first.pluginId },
            handoff: { tool: first.toolId, count: batch.length },
          });
          return unit;
        };
        let unit: ReturnType<typeof openUnit>;
        const failure = (reason: string) => ({
          pluginId: first.pluginId,
          toolId: first.toolId,
          projectId: first.projectId,
          ...(first.connectionId ? { connectionId: first.connectionId } : {}),
          reason,
        });
        try {
          const plugins = await this.options.plugins.listPlugins();
          const plugin = plugins.find((p) => p.id === first.pluginId);
          const tool = plugin?.capabilities.handoff?.tools.find(
            (t) => t.id === first.toolId,
          );
          let connection: HandoffConnection | undefined;
          const reason = !plugin
            ? "The handoff plugin is unavailable."
            : !tool
              ? "The handoff tool was removed."
              : ((await this.options.unavailableReason?.(
                  first.pluginId,
                  first.toolId,
                )) ??
                (tool.connection !== "required"
                  ? undefined
                  : !first.connectionId
                    ? HANDOFF_NEEDS_CONNECTION
                    : (connection = await this.options.connection?.(
                          first.pluginId,
                          first.connectionId,
                        ))
                      ? undefined
                      : DELETED_CONNECTION));
          if (
            automatic &&
            reason &&
            batch.every((h) => h.paused?.reason === reason)
          )
            return;
          if (!reason && tool?.followsState === false) {
            // The tool doesn't follow state now, whatever it did when these
            // started: nothing is read, and they show Started from now on.
            // One already Started has nothing to do.
            const updates = batch
              .filter((h) => h.state !== "started" || h.paused)
              .map((h) => ({
                id: h.id,
                state: "started" as const,
                native: h.native,
                paused: undefined,
              }));
            if (!updates.length) return;
            unit = openUnit();
            await this.options.storage.updateHandoffs(updates, now, this.now());
            await this.publish();
            return;
          }
          unit = openUnit();
          if (reason) {
            const updates = batch
              .filter((h) => h.paused?.reason !== reason)
              .map((h) => ({
                id: h.id,
                state: "unknown" as const,
                native: h.native,
                paused: { reason, since: h.paused?.since ?? now },
              }));
            if (updates.length) {
              await this.options.storage.updateHandoffs(
                updates,
                now,
                this.now(),
              );
              await this.publish();
            }
            failures.push(failure(reason));
            unit?.refuse("refresh_failed");
            return;
          }
          const updates = await this.options.plugins.readHandoffStates(
            first.pluginId,
            {
              tool: first.toolId,
              // Each with the folder its thread works in: its worktree's id.
              handoffs: batch.map((handoff) => ({
                id: handoff.id,
                threadId: handoff.threadId,
                folderId: handoffWorkFolder(handoff),
                native: handoff.native,
              })),
            },
            first.projectId,
            ...(connection ? [connection] : []),
          );
          // A started handoff whose tool follows state again shows Unknown
          // until the tool answers for it.
          const answered = new Set(updates.map((update) => update.id));
          await this.options.storage.updateHandoffs(
            [
              ...updates,
              ...batch
                .filter((h) => h.state === "started" && !answered.has(h.id))
                .map((h) => ({
                  id: h.id,
                  state: "unknown" as const,
                  native: h.native,
                  paused: h.paused,
                })),
            ],
            now,
            this.now(),
          );
          succeeded++;
          await this.publish();
        } catch (error) {
          // A transport failure is not a native state change. Retry at the normal cadence.
          await this.options.storage.updateHandoffs(
            batch.map((h) => ({
              id: h.id,
              // A started handoff was asked because its tool follows state
              // again: Unknown until the tool answers.
              state: h.state === "started" ? ("unknown" as const) : h.state,
              native: h.native,
              paused: h.paused,
            })),
            now,
            this.now(),
          );
          await this.publish();
          unit?.refuse("refresh_failed");
          failures.push(
            failure(
              error instanceof Error
                ? error.message
                : "The tool refused the refresh.",
            ),
          );
        } finally {
          unit?.end();
        }
      });
    }
    return { succeeded, failures };
  }
}

/** One thread's key in `closedThreads`, as `sameThread` tells threads apart. */
function closedThreadKey(thread: ThreadIdentity) {
  return JSON.stringify([
    thread.pluginId,
    thread.toolId,
    thread.connectionId ?? null,
    thread.threadId,
  ]);
}

/** A listing is one tool's, in one folder, through one connection or none. */
function listingKey(
  pluginId: string,
  toolId: string,
  folderId: string,
  connectionId: string | undefined,
) {
  return JSON.stringify([pluginId, toolId, folderId, connectionId ?? null]);
}
