import type { ChatPermission } from "@ajour/shared/agent-runs";

/*
 * A chat's permission mode (#1039), as the composer's picker and Settings ›
 * Agents name it: what the chat's agent may do with Ajour's own tools.
 */

export interface PermissionMode {
  label: string;
  /** What the agent may do in it, under its name. */
  line: string;
}

export const PERMISSION_MODES: Readonly<
  Record<ChatPermission, PermissionMode>
> = {
  read: { label: "Read only", line: "Reads and answers. Changes nothing." },
  ask: { label: "Ask", line: "Asks you before each change or task start." },
  full: {
    label: "Full access",
    line: "Changes with Undo and starts tasks without asking.",
  },
};

/** The modes the picker and Settings offer, in their order. */
export const OFFERED_PERMISSIONS: readonly ChatPermission[] = [
  "read",
  "ask",
  "full",
];
