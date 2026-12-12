import { PluginCommandAccess } from "./plugin-command-access";
import { PluginProcessAcceptance } from "./plugin-process-gates";
import {
  RiArrowRightSLine as ChevronRight,
  RiCpuLine as Cpu,
  RiErrorWarningLine as Warning,
  RiGlobalLine as Globe,
  RiKey2Line as Key,
  RiPuzzleLine as Puzzle,
  RiRobot2Line as Robot,
} from "@remixicon/react";
import type { ComponentProps } from "react";
import type { PluginOverviewGroup } from "@ajour/shared";
import { AppPanel, MessagePanel } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  describeAccess,
  describeBlockedAttempts,
  describeAccessIntro,
  describeRefusedRequests,
  FIRST_LIMITED_PLUGIN_API,
  hasListedAccess,
  type AccessItem,
  type AccessItemKind,
  type AccessLabels,
} from "@/domain/plugins/plugin-access-model";
import { describeLastUse } from "@/domain/plugins/secret-state";

const KIND_ICON: Record<AccessItemKind, typeof Globe> = {
  capability: Puzzle,
  network: Globe,
  credential: Key,
  agent: Robot,
  runtime: Cpu,
};

function labelsOf(group: PluginOverviewGroup): AccessLabels {
  return {
    fields: group.plugin.connectionFields,
    tasks: group.plugin.capabilities.agentTask?.tasks ?? [],
    tools: group.plugin.capabilities.handoff?.tools ?? [],
  };
}

/** A warning-colored line of the broker's records, such as blocked attempts. */
function ActivityWarning({ children, ...props }: ComponentProps<"p">) {
  return (
    <p
      className="flex items-start gap-2 text-sm text-[var(--warning)]"
      {...props}
    >
      <Warning aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function ProcessWarning({ hasSchemes }: { hasSchemes: boolean }) {
  return (
    <ActivityWarning>
      These {hasSchemes ? "commands and links" : "commands"} run as you, outside
      the sandbox. A plugin that starts processes is outside G1, Ajour's
      guarantee that plugins which start no process cannot obtain any
      credential, their own or another plugin's. These processes can do whatever
      you can, including reading your files and accessing every plugin's
      credentials, not only its own.
    </ActivityWarning>
  );
}

function EndpointDisclosure({ item }: { item: AccessItem }) {
  const endpoints = item.endpoints ?? [];
  if (endpoints.length === 0) return null;
  return (
    <details className="group mt-1 text-xs text-[var(--text-tertiary)]">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-[var(--control-radius)] outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 group-open:rotate-90"
        />
        {endpoints.length} endpoint{endpoints.length === 1 ? "" : "s"}
      </summary>
      <ul className="mt-1 flex flex-col gap-0.5 pl-4 font-mono">
        {endpoints.map((endpoint) => (
          <li
            key={`${endpoint.text}|${endpoint.gate ?? ""}`}
            className="flex flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]"
          >
            <span>{endpoint.text}</span>
            {endpoint.gate ? (
              <span className="font-sans">· {endpoint.gate}</span>
            ) : null}
            {endpoint.isNew ? (
              <Chip tone="accent" className="font-sans">
                New
              </Chip>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * A program's declared commands behind a disclosure (#821), as a host's
 * endpoints are: each argv shape, what it does and how it runs. It starts
 * open when the program has a new or changed command, so an update shows
 * what it asks for.
 */
function CommandDisclosure({ item }: { item: AccessItem }) {
  const commands = item.commands ?? [];
  if (commands.length === 0) return null;
  return (
    <details
      className="group mt-1 text-xs text-[var(--text-tertiary)]"
      open={item.isNew || item.hasNewCommands}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-[var(--control-radius)] outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 group-open:rotate-90"
        />
        {commands.length} command{commands.length === 1 ? "" : "s"}
      </summary>
      <ul className="mt-1 flex flex-col gap-2 pl-4">
        {commands.map((command) => (
          <li key={command.text} className="[overflow-wrap:anywhere]">
            <p className="flex flex-wrap items-center gap-x-2 font-mono">
              <span>{command.text}</span>
              {command.isNew ? (
                <Chip tone="accent" className="font-sans">
                  New
                </Chip>
              ) : null}
            </p>
            <p>{command.detail}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The access list, as the prototype's variant A drew it (#222): an icon, a
 * plain title and detail, and the endpoints of a host or the commands of a
 * program behind a disclosure.
 * `label` names the list for assistive technology.
 */
function AccessList({
  items,
  label,
  card = false,
}: {
  items: AccessItem[];
  label: string;
  /** A card of one cell per item, as on the plugin's page. */
  card?: boolean;
}) {
  const List = card ? AppPanel : "ul";
  return (
    <List
      as={card ? "ul" : undefined}
      aria-label={label}
      className={card ? undefined : "flex flex-col gap-3"}
    >
      {items.map((item) => {
        const Icon = KIND_ICON[item.kind];
        return (
          <li
            key={item.id}
            data-access-item={item.id}
            className="flex items-start gap-3"
          >
            <Icon
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium [overflow-wrap:anywhere] text-foreground">
                {item.title}
                {item.isNew ? <Chip tone="accent">New</Chip> : null}
                {item.hasNewEndpoints ? (
                  <Chip tone="accent">New endpoints</Chip>
                ) : null}
                {item.hasNewCommands ? (
                  <Chip tone="accent">New commands</Chip>
                ) : null}
              </p>
              <p className="text-sm text-[var(--text-secondary)]">
                {item.detail}
              </p>
              <EndpointDisclosure item={item} />
              <CommandDisclosure item={item} />
            </div>
          </li>
        );
      })}
    </List>
  );
}

/**
 * The Access section of an installed plugin's page, before Features: what it
 * reaches, its credential, its agent tasks and its start mode, then the
 * broker's last request and any attempt to connect directly. A plugin built
 * for plugin API 3 never runs, so it lists nothing and says it needs an
 * update. An update waiting for consent marks what is new.
 */
export function PluginAccessSection({
  group,
  now,
  processDisabled = true,
  onProcessAcceptanceChange = () => {},
}: {
  group: PluginOverviewGroup;
  now: number;
  processDisabled?: boolean;
  onProcessAcceptanceChange?: (accepted: boolean) => void;
}) {
  const labels = labelsOf(group);
  const listed = hasListedAccess(group);
  const items =
    listed && group.access
      ? describeAccess(group.access, labels, {
          difference: group.pendingAccess?.difference,
        })
      : [];
  const refused = describeRefusedRequests(group.accessActivity, now);
  const blocked = describeBlockedAttempts(group.accessActivity, now);

  return (
    <section className="settings-section" aria-labelledby="plugin-access">
      <h2 id="plugin-access" className="settings-section-title">
        Access
      </h2>
      <p className="settings-section-desc">
        {describeAccessIntro({
          listed,
          hasAgentTasks: labels.tasks.length > 0,
        })}
      </p>
      {listed &&
      (group.access?.summary.undeclaredCommands ||
        (group.access?.summary.commands?.length ?? 0) > 0 ||
        (group.access?.summary.openSchemes?.length ?? 0) > 0) ? (
        <ProcessWarning
          hasSchemes={(group.access?.summary.openSchemes?.length ?? 0) > 0}
        />
      ) : null}
      {group.processGate ? (
        <PluginProcessAcceptance
          gate={group.processGate}
          disabled={processDisabled}
          onChange={onProcessAcceptanceChange}
        />
      ) : null}
      {group.processGate && group.access?.summary.undeclaredCommands ? (
        <PluginCommandAccess
          key={`${group.plugin.id}:${group.plugin.version}:${group.processGate.packageKey}:${group.processGate.required}`}
          pluginId={group.plugin.id}
        />
      ) : null}
      {listed ? (
        <>
          <p className="text-sm text-muted-foreground" data-access-activity>
            {describeLastUse(group.accessActivity?.lastRequestAt, now)}.
          </p>
          <AccessList items={items} label="Access" card />
        </>
      ) : null}
      {refused ? (
        <ActivityWarning data-access-refused>{refused}</ActivityWarning>
      ) : null}
      {blocked ? (
        <ActivityWarning data-access-blocked>{blocked}</ActivityWarning>
      ) : null}
    </section>
  );
}

/**
 * The warning an update that reaches more shows on the plugin's page: the
 * version, only the new items marked New, and the one action that allows
 * them and turns the plugin on.
 */
export function PluginAccessUpdatePanel({
  group,
  disabled,
  onAllow,
}: {
  group: PluginOverviewGroup;
  disabled: boolean;
  onAllow: () => void;
}) {
  const { pendingAccess, access } = group;
  if (!pendingAccess || !access) return null;
  const items = describeAccess(access, labelsOf(group), {
    difference: pendingAccess.difference,
    onlyNew: true,
  });
  return (
    <MessagePanel tone="warning" data-access-update>
      <p className="font-medium">
        Version {pendingAccess.version} needs more access
      </p>
      <p>
        It stays inactive until you allow it. Your connections and settings are
        kept.
      </p>
      {pendingAccess.difference.undeclaredCommands ||
      (pendingAccess.difference.commands?.length ?? 0) > 0 ||
      (pendingAccess.difference.openSchemes?.length ?? 0) > 0 ? (
        <ProcessWarning
          hasSchemes={(access.summary.openSchemes?.length ?? 0) > 0}
        />
      ) : null}
      <div className="mt-3">
        <AccessList items={items} label="New access" />
      </div>
      <div className="mt-3 flex gap-2">
        <Button disabled={disabled} onClick={onAllow}>
          Allow and activate
        </Button>
      </div>
    </MessagePanel>
  );
}

/**
 * What a catalog plugin's page says about access before it is downloaded.
 * The catalog doesn't carry a plugin's hosts, so the page says where they
 * will be and that turning the plugin on is the consent.
 */
export function CatalogAccessSection({
  pluginApiVersion,
  canDownload,
}: {
  pluginApiVersion: number;
  canDownload: boolean;
}) {
  return (
    <section className="settings-section" aria-labelledby="plugin-access">
      <h2 id="plugin-access" className="settings-section-title">
        Access
      </h2>
      <p className="settings-section-desc">
        {pluginApiVersion >= FIRST_LIMITED_PLUGIN_API
          ? "The addresses it reaches, the credential it uses, its agent tasks and how it starts are listed here once you download it."
          : "This plugin is built for an older plugin API, which this version of Ajour doesn't run. Its entry lists no addresses."}
      </p>
      {canDownload ? (
        <p className="text-sm text-muted-foreground">
          After the download the plugin stays inactive. Turning it on allows the
          access listed on its page.
        </p>
      ) : null}
    </section>
  );
}
