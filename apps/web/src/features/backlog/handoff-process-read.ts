import { useEffect, useState } from "react";
import type { ProcessHandoff } from "@/domain/backlog/process-profiles";
import { readAgentProcess } from "@/features/agents/agent-process";
import { pageProcessReading } from "@/features/backlog/use-process-reading";

/** What a hand off says when it can't tell whether its item is a spec. */
export const PROCESS_UNREAD = "Couldn't read this spec's process. Try again.";

/**
 * What a hand off of an item took from its process (#1088): its reading
 * (`handoff`, undefined outside every spec), or none when the process
 * couldn't be read, which never quietly hands a spec off as an item.
 */
export type HandoffProcessRead =
  { read: true; handoff?: ProcessHandoff } | { read: false };

/**
 * Reads the item's process as Backlog reads it. A read that fails, or that
 * couldn't read the plugins' profiles the settings turn on, gives way to
 * the reading a page holds; with none, the process is unread.
 */
export async function readHandoffProcess(
  itemId: string,
): Promise<HandoffProcessRead> {
  try {
    const { state, process } = await readAgentProcess("withSettings");
    if (!process.pluginsUnread) {
      const item = state.workItems.find(
        (candidate) => candidate._id === itemId,
      );
      return { read: true, handoff: item && process.reading.handoffOf(item) };
    }
  } catch {
    // The page's reading, if any, answers instead.
  }
  const page = pageProcessReading();
  if (!page) return { read: false };
  const item = page.items.find((candidate) => candidate._id === itemId);
  return { read: true, handoff: item && page.reading.handoffOf(item) };
}

/** The item's process for a dialog, read once it opens; undefined meanwhile. */
export function useHandoffProcess(
  itemId: string,
): HandoffProcessRead | undefined {
  const [read, setRead] = useState<{
    itemId: string;
    read: HandoffProcessRead;
  }>();
  useEffect(() => {
    let live = true;
    void readHandoffProcess(itemId).then((result) => {
      if (live) setRead({ itemId, read: result });
    });
    return () => {
      live = false;
    };
  }, [itemId]);
  return read?.itemId === itemId ? read.read : undefined;
}
