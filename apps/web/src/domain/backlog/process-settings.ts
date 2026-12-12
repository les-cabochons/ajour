import type { BacklogPerson, ProcessProfile } from "@ajour/shared";

/**
 * The stored shape of the process settings (ADR 0035). It lives apart from
 * `process-profiles.ts`, which reads the stored items, so the stored state
 * (`local-state.ts`) can name it without a dependency cycle. Everything that
 * reads or changes the settings is in `process-profiles.ts`.
 */

/**
 * The profiles a connection turns on, by id, in order: the first whose spec
 * rule matches an item makes it a spec. A source project can override the
 * list, the same scope as the workflow-state mappings; an empty override
 * turns every profile off there.
 */
export interface ProcessSettings {
  profileIds: string[];
  /**
   * Source project name → its own ordered list. A project can be named
   * like an object's member (`constructor`, `__proto__`): read it with
   * `projectOverride`, and build it with the functions in
   * `process-profiles.ts`, which keep the record free of a prototype.
   */
  projects?: Record<string, string[]>;
  /**
   * The user's copies of the plugin's profiles, kept on this computer.
   * The lists name a copy by its id, `copy:…`, which no plugin profile id
   * can be.
   */
  copies?: ProcessProfileCopy[];
  /**
   * The tracker accounts that are agents (ADR 0033), picked from the
   * tracker's people: an item assigned to one matches a With rule's
   * `assignee: agent`. Ids are the plugin's assignee ids (ADR 0017).
   */
  agentAccounts?: BacklogPerson[];
}

/**
 * A copy of a plugin's profile (#1089): marked Customized, with Reset. It
 * keeps the plugin's version it started from, so Settings can say when
 * the plugin's version changes.
 */
export interface ProcessProfileCopy {
  /** The copied profile's id in the plugin. */
  from: string;
  /** The plugin's version when the user copied it, reset it or kept the copy. */
  base: ProcessProfile;
  /** The user's profile; its id is the copy's, `copy:…`. */
  profile: ProcessProfile;
}
