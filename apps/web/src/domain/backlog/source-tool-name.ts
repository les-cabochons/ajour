import type { LocalWorkItem } from "@/domain/local-state";

/** A plugin as the tool name needs it: an entry of the plugins overview. */
export interface SourceToolPlugin {
  id: string;
  displayName: string;
}

/**
 * The name of the tool a synced item opens in, as "Open in <tool>" says it:
 * the display name of the plugin it came from, so core never names a product.
 * Before the plugins are known, or for a plugin that is gone, "source". The
 * connection's label is the user's name for an account, such as "Work",
 * which doesn't read as a tool.
 */
export function getSourceToolName(
  item: Pick<LocalWorkItem, "source">,
  plugins: readonly SourceToolPlugin[] | undefined,
): string {
  return (
    plugins?.find((plugin) => plugin.id === item.source)?.displayName ??
    "source"
  );
}
