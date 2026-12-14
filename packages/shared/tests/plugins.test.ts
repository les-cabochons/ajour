import { describe, expect, it } from "vitest";
import {
  PLUGIN_API_VERSION,
  pluginManifestSchema,
  backlogSettleWriteRequestSchema,
  backlogSettleWriteResultSchema,
  isCapabilityActive,
  pluginHasAgentTasks,
  pluginHasSwitchableCapabilities,
  syncsPullRequestsAutomatically,
  pluginHasProjectProperties,
  pluginHasTaskProperties,
  pluginHasCalendar,
  pluginHasCodeHost,
  pluginHasBacklog,
  pluginRunsCode,
  pluginConnectionFormFields,
  pluginOverviewGroupSchema,
  connectionAgentAccess,
  connectionSendsNotes,
  backlogImportCandidateInputSchema,
  backlogContextItemSchema,
  backlogSearchAssigneesRequestSchema,
  backlogSearchAssigneesResultSchema,
  backlogItemTypesRequestSchema,
  backlogItemTypesResultSchema,
} from "../plugins";
import { pluginApi4ManifestSchema } from "../plugin-api-4";
import { backlogCreateItemRequestSchema } from "../backlog-create";
import {
  azureDevOpsManifest,
  timeSyncManifest,
} from "./fixtures/api-4-manifests";

const validManifest = {
  id: "example_connector",
  version: "1.2.3",
  apiVersion: PLUGIN_API_VERSION,
  displayName: "Example connector",
  iconSvg: "<svg viewBox='0 0 16 16' />",
  entrypoint: "dist/plugin.js",
  capabilities: { connector: {} },
  connectionFields: [
    {
      id: "endpoint",
      label: "Endpoint",
      type: "url",
      required: true,
    },
  ],
};

describe("plugin manifest", () => {
  it("accepts a versioned installable backlog plugin contract", () => {
    expect(pluginManifestSchema.parse(validManifest)).toMatchObject({
      id: "example_connector",
      version: "1.2.3",
      apiVersion: PLUGIN_API_VERSION,
    });
  });

  it("rejects identifiers that could create nested install paths", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        id: "../outside",
      }),
    ).toThrow();
  });

  it("rejects manifests without a semantic version", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        version: "latest",
      }),
    ).toThrow();
  });

  it("rejects manifests that declare no capability", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        capabilities: {},
      }),
    ).toThrow("at least one capability");
  });

  it("accepts a plugin that is both a backlog plugin and a code host", () => {
    const manifest = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { connector: { settle: true }, codeHost: {} },
    });
    expect(pluginHasBacklog(manifest)).toBe(true);
    expect(pluginHasCodeHost(manifest)).toBe(true);
  });

  it("keeps the comment features a backlog plugin declares", () => {
    const manifest = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: {
        connector: {
          comments: {
            edit: true,
            delete: true,
            reactions: ["like", "heart"],
            mentions: true,
            maxLength: 32_767,
          },
        },
      },
    });
    expect(manifest.capabilities.connector?.comments).toEqual({
      edit: true,
      delete: true,
      reactions: ["like", "heart"],
      mentions: true,
      maxLength: 32_767,
    });
  });

  it("rejects a reaction outside Ajour's names", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        capabilities: { connector: { comments: { reactions: ["fire"] } } },
      }),
    ).toThrow();
  });

  it("keeps the capability a connection field configures", () => {
    const manifest = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { connector: {}, codeHost: {} },
      connectionFields: [
        ...validManifest.connectionFields,
        {
          id: "hideDrafts",
          label: "Hide drafts",
          type: "checkbox",
          capability: "codeHost",
        },
      ],
    });
    expect(manifest.connectionFields.at(-1)?.capability).toBe("codeHost");
    expect(pluginHasSwitchableCapabilities(manifest)).toBe(true);
  });

  it("gives a plugin with backlog items and a calendar a switch for each", () => {
    const both = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { connector: {}, calendar: {} },
    });
    const calendarOnly = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { calendar: {} },
    });
    expect(pluginHasSwitchableCapabilities(both)).toBe(true);
    expect(pluginHasSwitchableCapabilities(calendarOnly)).toBe(false);
  });

  it("reads a capability as active only while the plugin is on and the capability is not off", () => {
    const plugin = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { connector: {}, codeHost: {} },
    });
    expect(isCapabilityActive({ plugin, enabled: true }, "codeHost")).toBe(
      true,
    );
    expect(
      isCapabilityActive(
        { plugin, enabled: true, inactiveCapabilities: ["codeHost"] },
        "codeHost",
      ),
    ).toBe(false);
    expect(
      isCapabilityActive(
        { plugin, enabled: true, inactiveCapabilities: ["codeHost"] },
        "connector",
      ),
    ).toBe(true);
    expect(isCapabilityActive({ plugin, enabled: false }, "connector")).toBe(
      false,
    );
    expect(
      isCapabilityActive(
        {
          plugin: { ...plugin, capabilities: { codeHost: {} } },
          enabled: true,
        },
        "connector",
      ),
    ).toBe(false);
  });

  it("lets pull requests follow auto sync until the connection saves their own setting", () => {
    expect(syncsPullRequestsAutomatically({ autoSync: false })).toBe(false);
    expect(syncsPullRequestsAutomatically({ autoSync: true })).toBe(true);
    expect(
      syncsPullRequestsAutomatically({
        autoSync: true,
        pullRequestAutoSync: false,
      }),
    ).toBe(false);
    expect(
      syncsPullRequestsAutomatically({
        autoSync: false,
        pullRequestAutoSync: true,
      }),
    ).toBe(true);
  });

  it("accepts a code host without the backlog capability", () => {
    const manifest = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { codeHost: {} },
    });
    expect(pluginHasBacklog(manifest)).toBe(false);
    expect(pluginHasCodeHost(manifest)).toBe(true);
  });

  it("accepts a calendar without the backlog capability", () => {
    const manifest = pluginManifestSchema.parse({
      ...validManifest,
      capabilities: { calendar: {} },
    });
    expect(pluginHasBacklog(manifest)).toBe(false);
    expect(pluginHasCalendar(manifest)).toBe(true);
    expect(pluginRunsCode(manifest)).toBe(true);
  });

  it("requires an entrypoint and connection fields for a calendar", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        entrypoint: undefined,
        capabilities: { calendar: {} },
      }),
    ).toThrow(/entrypoint/);
    expect(() =>
      pluginManifestSchema.parse({
        ...validManifest,
        connectionFields: [],
        capabilities: { calendar: {} },
      }),
    ).toThrow(/connection fields/);
  });

  it("carries priority as an Ajour level, never a source value", () => {
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        priority: "high",
      }).priority,
    ).toBe("high");
    expect(() =>
      backlogSettleWriteRequestSchema.parse({ sourceId: "42", priority: 2 }),
    ).toThrow();
    expect(() =>
      backlogSettleWriteResultSchema.parse({ priority: 25 }),
    ).toThrow();
  });
});

describe("title writes (#1094)", () => {
  it("takes a title alone on the settle write, up to the 240 characters a sync sends", () => {
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        title: "  Login works on mobile ",
      }),
    ).toEqual({ sourceId: "42", title: "Login works on mobile" });
    for (const title of ["", "   ", "x".repeat(241)]) {
      expect(() =>
        backlogSettleWriteRequestSchema.parse({ sourceId: "42", title }),
      ).toThrow();
    }
  });
});

describe("label writes (#1082)", () => {
  it("lets a backlog plugin declare that it writes labels, beside reading them", () => {
    expect(
      pluginManifestSchema.parse({
        ...validManifest,
        capabilities: { connector: { settle: true, labels: { write: true } } },
      }).capabilities.connector?.labels,
    ).toEqual({ write: true });
  });

  it("adds and removes labels by name on the settle write, alone", () => {
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        addLabels: [" ready-for-agent "],
        removeLabels: ["ready-for-human", "needs-info"],
      }),
    ).toEqual({
      sourceId: "42",
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human", "needs-info"],
    });
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        removeLabels: ["needs-info"],
      }),
    ).toEqual({ sourceId: "42", removeLabels: ["needs-info"] });
  });

  it("refuses an empty label list, a blank name and a label both added and removed", () => {
    for (const request of [
      { sourceId: "42", addLabels: [] },
      { sourceId: "42", addLabels: ["  "] },
      { sourceId: "42", addLabels: ["x"], removeLabels: ["x"] },
      // Labels are names compared without case, as trackers match them.
      { sourceId: "42", addLabels: ["Bug"], removeLabels: ["bug"] },
    ]) {
      expect(() => backlogSettleWriteRequestSchema.parse(request)).toThrow();
    }
  });
});

describe("blocker writes (#1093)", () => {
  it("lets a backlog plugin declare that it writes blocking links, beside reading them", () => {
    expect(
      pluginManifestSchema.parse({
        ...validManifest,
        capabilities: {
          connector: { settle: true, blockers: { write: true } },
        },
      }).capabilities.connector?.blockers,
    ).toEqual({ write: true });
  });

  it("adds and removes blockers by source id on the settle write, alone", () => {
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        addBlockedBy: [" 41 "],
        removeBlockedBy: ["40"],
      }),
    ).toEqual({
      sourceId: "42",
      addBlockedBy: ["41"],
      removeBlockedBy: ["40"],
    });
  });

  it("refuses an empty blocker list, an item blocking itself and a blocker both added and removed", () => {
    for (const request of [
      { sourceId: "42", addBlockedBy: [] },
      { sourceId: "42", addBlockedBy: ["42"] },
      { sourceId: "42", addBlockedBy: ["41"], removeBlockedBy: ["41"] },
    ]) {
      expect(() => backlogSettleWriteRequestSchema.parse(request)).toThrow();
    }
  });

  it("links blockers in the same create", () => {
    expect(
      backlogCreateItemRequestSchema.parse({
        sourceProject: "acme/api",
        title: "Parse dates",
        blockedBy: ["https://github.com/acme/api/issues/1"],
      }).blockedBy,
    ).toEqual(["https://github.com/acme/api/issues/1"]);
    expect(() =>
      backlogCreateItemRequestSchema.parse({
        sourceProject: "acme/api",
        title: "Parse dates",
        blockedBy: [],
      }),
    ).toThrow();
  });
});

describe("assignees", () => {
  const ana = {
    id: "ana.silva@contoso.com",
    displayName: "Ana Silva",
    email: "ana.silva@contoso.com",
  };

  it("lets a backlog plugin declare that it writes assignees on plugin API 3 and 4", () => {
    expect(
      pluginManifestSchema.parse({
        ...validManifest,
        capabilities: { connector: { settle: true, assign: true } },
      }).capabilities.connector,
    ).toEqual({ settle: true, assign: true });

    const api4 = azureDevOpsManifest();
    expect(
      pluginApi4ManifestSchema.parse({
        ...api4,
        capabilities: {
          ...api4.capabilities,
          connector: { settle: true, assign: true },
        },
      }).capabilities.connector?.assign,
    ).toBe(true);
  });

  it("carries a synced item's assignee as a person with the plugin's own id", () => {
    expect(
      backlogImportCandidateInputSchema.parse({
        source: "azure_devops",
        connectionId: "contoso",
        connectionLabel: "Contoso",
        tenantLabel: "Contoso Entra",
        sourceId: "contoso:platform:4821",
        externalId: "4821",
        title: "Fix login redirect",
        workItemType: "Task",
        depth: 0,
        assignedTo: "Ana Silva",
        assignee: ana,
      }).assignee,
    ).toEqual(ana);
  });

  it("writes an assignee alone, or clears it with null", () => {
    expect(
      backlogSettleWriteRequestSchema.parse({
        sourceId: "42",
        assignee: "ana.silva@contoso.com",
      }),
    ).toEqual({ sourceId: "42", assignee: "ana.silva@contoso.com" });
    expect(
      backlogSettleWriteRequestSchema.parse({ sourceId: "42", assignee: null }),
    ).toEqual({ sourceId: "42", assignee: null });
    expect(() =>
      backlogSettleWriteRequestSchema.parse({ sourceId: "42" }),
    ).toThrow(/state, a priority, an assignee, a title, labels or blockers/);
  });

  it("searches assignees with an optional query and returns at most 20 people", () => {
    expect(
      backlogSearchAssigneesRequestSchema.parse({
        sourceId: "42",
        query: "  ana ",
        limit: 20,
      }).query,
    ).toBe("ana");
    expect(
      backlogSearchAssigneesResultSchema.parse({ people: [ana] }).people,
    ).toEqual([ana]);
    expect(() =>
      backlogSearchAssigneesResultSchema.parse({
        people: Array.from({ length: 21 }, (_, index) => ({
          id: `person-${index}`,
          displayName: `Person ${index}`,
        })),
      }),
    ).toThrow();
  });
});

describe("long references (#1091)", () => {
  // GitHub's longest repository name: a 39-character owner and a 100-character name.
  const repository = `${"o".repeat(39)}/${"r".repeat(100)}`;

  it("keeps a long repository's whole name and owner/repo#n reference on candidates and context items", () => {
    const candidate = backlogImportCandidateInputSchema.parse({
      source: "github",
      connectionId: "work",
      connectionLabel: "Work",
      tenantLabel: "Acme",
      sourceId: `https://github.com/${repository}/issues/12345`,
      externalId: `${repository}#12345`,
      title: "Export as PDF",
      projectName: repository,
      workItemType: "Issue",
      depth: 0,
    });
    expect([candidate.externalId, candidate.projectName]).toEqual([
      `${repository}#12345`,
      repository,
    ]);
    expect(
      backlogContextItemSchema.parse({
        sourceId: `https://github.com/${repository}/issues/12000`,
        externalId: `${repository}#12000`,
        title: "Exports",
        workItemType: "Issue",
      }).externalId,
    ).toBe(`${repository}#12000`);
  });
});

describe("item types", () => {
  it("lets a backlog plugin declare that it describes item types on plugin API 4", () => {
    const api4 = azureDevOpsManifest();
    expect(
      pluginApi4ManifestSchema.parse({
        ...api4,
        capabilities: {
          ...api4.capabilities,
          connector: { ...api4.capabilities.connector, itemTypes: true },
        },
      }).capabilities.connector?.itemTypes,
    ).toBe(true);
  });

  it("asks about each type with one synced item, and reads an icon, fields and proposals", () => {
    expect(
      backlogItemTypesRequestSchema.parse({
        types: [{ name: " Task ", sourceId: "42" }, { name: "Defect" }],
      }),
    ).toEqual({
      types: [{ name: "Task", sourceId: "42" }, { name: "Defect" }],
    });
    const task = {
      name: "Task",
      iconSvg: "<svg viewBox='0 0 16 16'/>",
      fields: [
        { name: "Original Estimate", id: "Scheduling.OriginalEstimate" },
        { name: "Remaining Work" },
      ],
      suggestions: { originalEstimateFieldName: ["Original Estimate"] },
    };
    expect(
      backlogItemTypesResultSchema.parse({ types: [task, { name: "Epic" }] }),
    ).toEqual({ types: [task, { name: "Epic" }] });
  });

  it("refuses an icon over 20,000 characters, as the manifest's", () => {
    expect(() =>
      backlogItemTypesResultSchema.parse({
        types: [{ name: "Task", iconSvg: `<svg>${"x".repeat(20_000)}</svg>` }],
      }),
    ).toThrow();
  });
});

const agentTaskBase = {
  id: "ajp-workday",
  version: "1.0.0",
  apiVersion: PLUGIN_API_VERSION,
  displayName: "Workday",
  iconSvg: "<svg/>",
};
const agentTask = {
  id: "enter-week",
  label: "Enter in Workday",
  placement: "commit-week",
  prompt: "prompts/enter-week.md",
  estimateMinutes: 10,
  weekLink: "{{settings.timesheetUrl}}?date={{weekOf}}",
  settings: [
    {
      id: "timesheetUrl",
      label: "Workday timesheet URL",
      type: "url",
      required: true,
    },
  ],
};

describe("plugin manifest capabilities", () => {
  it("places a task next to Mark as committed or in place of Submit week", () => {
    const parse = (placement: string) =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: { agentTask: { tasks: [{ ...agentTask, placement }] } },
      });

    for (const placement of ["commit-week", "submit-week"]) {
      expect(parse(placement).capabilities.agentTask?.tasks[0]?.placement).toBe(
        placement,
      );
    }
    expect(() => parse("reset-sync")).toThrow(/placement/);
  });

  it("accepts a plugin with only agent tasks, without entrypoint or connection fields", () => {
    const manifest = pluginManifestSchema.parse({
      ...agentTaskBase,
      capabilities: { agentTask: { tasks: [agentTask] } },
    });
    expect(manifest.entrypoint).toBeUndefined();
    expect(manifest.connectionFields).toEqual([]);
    expect(pluginHasAgentTasks(manifest)).toBe(true);
  });

  it("still requires an entrypoint and connection fields for a backlog plugin", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: { connector: {} },
      }),
    ).toThrow(/entrypoint/);
  });

  it("refuses a week link slot that is not known", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {
          agentTask: {
            tasks: [{ ...agentTask, weekLink: "{{settings.nope}}" }],
          },
        },
      }),
    ).toThrow(/settings.nope/);
  });

  it("refuses a plugin with no capability", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {},
      }),
    ).toThrow();
  });

  const projectProperties = {
    section: "Workday",
    fields: [
      { id: "name", label: "Workday name", defaultFrom: "fullName" },
      { id: "code", label: "Workday code", defaultFrom: "code" },
    ],
  };

  it("accepts a plugin with only project properties", () => {
    const manifest = pluginManifestSchema.parse({
      ...agentTaskBase,
      capabilities: { projectProperties },
    });
    expect(pluginHasProjectProperties(manifest)).toBe(true);
    expect(manifest.entrypoint).toBeUndefined();
  });

  it("refuses two project property fields with the same id", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {
          projectProperties: {
            ...projectProperties,
            fields: [projectProperties.fields[0], projectProperties.fields[0]],
          },
        },
      }),
    ).toThrow(/name/);
  });

  it("refuses a default from an unknown project value", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {
          projectProperties: {
            ...projectProperties,
            fields: [
              { id: "name", label: "Workday name", defaultFrom: "color" },
            ],
          },
        },
      }),
    ).toThrow();
  });

  const taskProperties = {
    section: "Workday",
    fields: [
      {
        id: "task",
        label: "Workday task",
        defaultFrom: "name",
        helpText: "Leave empty when Workday has a task with this name.",
      },
    ],
  };

  it("accepts a plugin with only task properties", () => {
    const manifest = pluginManifestSchema.parse({
      ...agentTaskBase,
      capabilities: { taskProperties },
    });
    expect(pluginHasTaskProperties(manifest)).toBe(true);
    expect(manifest.capabilities.taskProperties).toEqual(taskProperties);
  });

  it("refuses two task property fields with the same id", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {
          taskProperties: {
            ...taskProperties,
            fields: [taskProperties.fields[0], taskProperties.fields[0]],
          },
        },
      }),
    ).toThrow(/task/);
  });

  it("refuses a task property default from a project value", () => {
    expect(() =>
      pluginManifestSchema.parse({
        ...agentTaskBase,
        capabilities: {
          taskProperties: {
            ...taskProperties,
            fields: [
              { id: "task", label: "Workday task", defaultFrom: "code" },
            ],
          },
        },
      }),
    ).toThrow();
  });
});

describe("agent access to comments", () => {
  const manifest = pluginManifestSchema.parse(validManifest);
  const declaringIt = {
    ...manifest,
    connectionFields: [
      ...manifest.connectionFields,
      {
        id: "agentAccess",
        label: "Agents",
        type: "select" as const,
        required: true,
        secret: false,
        defaultValue: "readWrite",
      },
    ],
  };

  it("is Ajour's field on a plugin with comments, None by default", () => {
    const withComments = {
      ...declaringIt,
      capabilities: { connector: { comments: {} } },
    };
    const fields = pluginConnectionFormFields(withComments);

    expect(fields.filter((field) => field.id === "agentAccess")).toEqual([
      expect.objectContaining({
        label: "Agent access",
        defaultValue: "none",
        capability: "connector",
      }),
    ]);
    expect(fields.at(-1)?.id).toBe("agentAccess");
  });

  it("is Ajour's field on a plugin that writes descriptions, and the last field there", () => {
    const fields = pluginConnectionFormFields({
      ...declaringIt,
      capabilities: { connector: { description: { write: true } } },
    });
    expect(fields.map((field) => field.id).slice(-2)).toEqual([
      "agentAccess",
      "allowLossyConversion",
    ]);
  });

  it.each([
    ["settles, so writes state and priority", { settle: true }],
    ["writes titles", { settle: true, title: { write: true } }],
  ])(
    "is Ajour's field on a plugin that %s, since agents' tracker writes need it (spec #1067)",
    (_, connector) => {
      const fields = pluginConnectionFormFields({
        ...declaringIt,
        capabilities: { connector },
      });
      expect(fields.filter((field) => field.id === "agentAccess")).toEqual([
        expect.objectContaining({
          label: "Agent access",
          defaultValue: "none",
        }),
      ]);
    },
  );

  it("is absent on a plugin that writes nothing and has no comments, even when the plugin declares the id", () => {
    expect(
      pluginConnectionFormFields(declaringIt).map((field) => field.id),
    ).not.toContain("agentAccess");
  });

  it("reads None from a connection saved before the setting", () => {
    expect(connectionAgentAccess({})).toBe("none");
    expect(connectionAgentAccess({ agentAccess: "read" })).toBe("read");
  });
});

describe("on-premises", () => {
  /**
   * A plugin as the overview sends it to the web app, which parses it with
   * the overview schema before the connection form reads it.
   */
  function overviewPlugin(baseAddress?: {
    field: string;
    allowOnPremises?: boolean;
  }) {
    return pluginOverviewGroupSchema.parse({
      plugin: {
        ...validManifest,
        apiVersion: 4,
        connectionFields: [
          { id: "label", label: "Connection label", type: "text" },
          { id: "serverUrl", label: "Server address", type: "url" },
          { id: "token", label: "Token", type: "password", secret: true },
        ],
        ...(baseAddress
          ? {
              network: {
                baseAddress,
                endpoints: [{ method: "GET", path: "/global/health" }],
              },
            }
          : {}),
      },
      enabled: true,
      connections: [],
    }).plugin;
  }

  const fieldIds = (plugin: ReturnType<typeof overviewPlugin>) =>
    pluginConnectionFormFields(plugin).map((field) => field.id);

  it("is Ajour's checkbox right after the address, for a plugin whose manifest allows it", () => {
    const plugin = overviewPlugin({
      field: "serverUrl",
      allowOnPremises: true,
    });

    expect(fieldIds(plugin)).toEqual([
      "label",
      "serverUrl",
      "onPremises",
      "token",
    ]);
    expect(
      pluginConnectionFormFields(plugin).find(
        (field) => field.id === "onPremises",
      ),
    ).toMatchObject({
      label: "On-premises",
      type: "checkbox",
      defaultValue: false,
    });
  });

  it("is absent when the manifest doesn't allow it", () => {
    expect(fieldIds(overviewPlugin({ field: "serverUrl" }))).not.toContain(
      "onPremises",
    );
    expect(fieldIds(overviewPlugin())).not.toContain("onPremises");
  });
});

describe("send notes", () => {
  /** A time sync plugin as the overview sends it to the web app. */
  function overviewPlugin(timeSync: Record<string, unknown>) {
    return pluginOverviewGroupSchema.parse({
      plugin: {
        ...timeSyncManifest(),
        capabilities: { projectSource: {}, timeSync },
      },
      enabled: true,
      connections: [],
    }).plugin;
  }

  it("is Ajour's checkbox, off by default and hidden while Time entries is off, for a plugin that syncs notes", () => {
    const fields = pluginConnectionFormFields(overviewPlugin({ notes: true }));

    expect(fields.at(-1)).toMatchObject({
      id: "sendNotes",
      label: "Send notes",
      type: "checkbox",
      defaultValue: false,
      capability: "timeSync",
      helpText:
        "Send each entry's note there as its description, and take descriptions written there as notes.",
    });
  });

  it("is absent for a time sync plugin that doesn't sync notes, even when it declares the id", () => {
    const plugin = overviewPlugin({});
    const ids = pluginConnectionFormFields({
      ...plugin,
      connectionFields: [
        ...plugin.connectionFields,
        {
          id: "sendNotes",
          label: "Notes",
          type: "checkbox",
          required: false,
          secret: false,
        },
      ],
    }).map((field) => field.id);

    expect(ids).not.toContain("sendNotes");
  });

  it("reads off from a connection saved before the setting", () => {
    expect(connectionSendsNotes({})).toBe(false);
    expect(connectionSendsNotes({ sendNotes: true })).toBe(true);
  });
});
