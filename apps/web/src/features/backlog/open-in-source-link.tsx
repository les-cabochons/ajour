import { useSyncExternalStore, type ComponentProps } from "react";
import { RiExternalLinkLine } from "@remixicon/react";
import { getSourceToolName } from "@/domain/backlog/source-tool-name";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  getCachedPluginsOverview,
  subscribePluginsOverview,
} from "@/lib/app-api";
import { safeSourceUrl } from "@/lib/source-navigation";

/**
 * The plugins Ajour knows of, kept current as the plugins overview changes,
 * for a surface that names an item's tool. Undefined until they are known.
 */
export function useSourceToolPlugins() {
  return useSyncExternalStore(
    subscribePluginsOverview,
    getCachedPluginsOverview,
    getCachedPluginsOverview,
  )?.plugins;
}

/** The tool a synced item opens in, kept current: `getSourceToolName`. */
export function useSourceToolName(item: Pick<LocalWorkItem, "source">) {
  return getSourceToolName(item, useSourceToolPlugins());
}

/**
 * "Open in <tool>": the link that opens a synced item in its source tool, in
 * a new window, on the item page, in the peek and in the editor. It shows
 * nothing without a URL a browser can open safely. Without children it reads
 * "Open in <tool>" with the external-link icon; with them, such as the
 * item's number, it is named "Open in <tool>" unless `aria-label` says more.
 * Other props, such as those a tooltip trigger passes, go on the link.
 */
export function OpenInSourceLink({
  url,
  toolName,
  children,
  ...props
}: Omit<ComponentProps<"a">, "href"> & {
  url: string | undefined;
  /** From `useSourceToolName`. */
  toolName: string;
}) {
  const href = safeSourceUrl(url);
  if (!href) return null;
  const label = `Open in ${toolName}`;
  return (
    <a
      aria-label={children ? label : undefined}
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {children ?? (
        <>
          {label}
          <RiExternalLinkLine className="size-3" />
        </>
      )}
    </a>
  );
}
