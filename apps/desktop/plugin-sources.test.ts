import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installPluginArchive } from "../api/src/plugin-package.ts";
import { pluginCatalogCapabilitySchema } from "../../packages/shared/plugin-catalog.ts";
// The agent-handoff entry the official source published at commit abfa8ad,
// and the plugin.json that entry lists, from its commit 07f28f2.
import agentHandoffEntry from "./fixtures/ajour-plugins-agent-handoff-entry.json";
import agentHandoffManifest from "./fixtures/ajour-plugins-agent-handoff-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit
// 0c8d7f5 (GitHub 0.20.0, Azure DevOps 2.18.0, labels, ajour#1072) by its own
// `buildSource`, and that commit's plugin.json files.
import gitHubLabelsEntry from "./fixtures/ajour-plugins-github-labels-entry.json";
import gitHubLabelsManifest from "./fixtures/ajour-plugins-github-labels-plugin.json";
import azureDevOpsLabelsEntry from "./fixtures/ajour-plugins-azure-devops-labels-entry.json";
import azureDevOpsLabelsManifest from "./fixtures/ajour-plugins-azure-devops-labels-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit
// 6001c2e (GitHub 0.24.0, Azure DevOps 2.24.0, changed since, ajour#1073) by
// its own `buildSource`, and that commit's plugin.json files.
import gitHubChangedSinceEntry from "./fixtures/ajour-plugins-github-changed-since-entry.json";
import gitHubChangedSinceManifest from "./fixtures/ajour-plugins-github-changed-since-plugin.json";
import azureDevOpsChangedSinceEntry from "./fixtures/ajour-plugins-azure-devops-changed-since-entry.json";
import azureDevOpsChangedSinceManifest from "./fixtures/ajour-plugins-azure-devops-changed-since-plugin.json";
// The GitHub entry built from ajour-plugins commit 07c6d64 (GitHub 0.19.0,
// its process profiles, ajour#1074) by its own `buildSource`, and that
// commit's plugin.json.
import gitHubProfilesEntry from "./fixtures/ajour-plugins-github-process-profiles-entry.json";
import gitHubProfilesManifest from "./fixtures/ajour-plugins-github-process-profiles-plugin.json";
// The GitHub entry built from ajour-plugins commit 6f704a8 (GitHub 0.21.0,
// issue comments, ajour#1070) by its own `buildSource`, and that commit's
// plugin.json.
import gitHubCommentsEntry from "./fixtures/ajour-plugins-github-comments-entry.json";
import gitHubCommentsManifest from "./fixtures/ajour-plugins-github-comments-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit
// 6259dce (GitHub 0.23.0, Azure DevOps 2.23.0, item activity, ajour#1086)
// by its own `buildSource`, and that commit's plugin.json files.
import gitHubActivityEntry from "./fixtures/ajour-plugins-github-activity-entry.json";
import gitHubActivityManifest from "./fixtures/ajour-plugins-github-activity-plugin.json";
import azureDevOpsActivityEntry from "./fixtures/ajour-plugins-azure-devops-activity-entry.json";
import azureDevOpsActivityManifest from "./fixtures/ajour-plugins-azure-devops-activity-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit
// 92acc8c (GitHub 0.25.0, Azure DevOps 2.25.0, title writes, ajour#1094, on
// top of changed since) by its own `buildSource`, and that commit's
// plugin.json files.
import gitHubTitlesEntry from "./fixtures/ajour-plugins-github-title-writes-entry.json";
import gitHubTitlesManifest from "./fixtures/ajour-plugins-github-title-writes-plugin.json";
import azureDevOpsTitlesEntry from "./fixtures/ajour-plugins-azure-devops-title-writes-entry.json";
import azureDevOpsTitlesManifest from "./fixtures/ajour-plugins-azure-devops-title-writes-plugin.json";
// The GitHub entry built from ajour-plugins commit b0a1656 (GitHub 0.26.0, spec
// trees, ajour#1076) by its own `buildSource`, and that commit's plugin.json.
import gitHubSpecTreesEntry from "./fixtures/ajour-plugins-github-spec-trees-entry.json";
import gitHubSpecTreesManifest from "./fixtures/ajour-plugins-github-spec-trees-plugin.json";
// The Azure DevOps entry built from ajour-plugins commit 00644b0 (Azure DevOps
// 2.26.0, spec trees, ajour#1077) by its own `buildSource`, and that commit's
// plugin.json.
import azureDevOpsSpecTreesEntry from "./fixtures/ajour-plugins-azure-devops-spec-trees-entry.json";
import azureDevOpsSpecTreesManifest from "./fixtures/ajour-plugins-azure-devops-spec-trees-plugin.json";
// The Azure DevOps entry built from ajour-plugins commit 29815a1 (Azure DevOps
// 2.27.0, the user as an assignee, ajour#1079, on top of spec trees) by its
// own `buildSource`, and that commit's plugin.json.
import azureDevOpsViewerEntry from "./fixtures/ajour-plugins-azure-devops-viewer-assignee-entry.json";
import azureDevOpsViewerManifest from "./fixtures/ajour-plugins-azure-devops-viewer-assignee-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit 1bdefe8
// (GitHub 0.27.0, Azure DevOps 2.28.0, blocking links, ajour#1080) by its own
// `buildSource`, and that commit's plugin.json files.
import gitHubBlockersEntry from "./fixtures/ajour-plugins-github-blockers-entry.json";
import gitHubBlockersManifest from "./fixtures/ajour-plugins-github-blockers-plugin.json";
import azureDevOpsBlockersEntry from "./fixtures/ajour-plugins-azure-devops-blockers-entry.json";
import azureDevOpsBlockersManifest from "./fixtures/ajour-plugins-azure-devops-blockers-plugin.json";

// The GitHub and Azure DevOps entries built from ajour-plugins commit 6218065
// (GitHub 0.28.0, Azure DevOps 2.29.0: label writes and GitHub assignees,
// ajour#1082) by its own `buildSource`, and that commit's plugin.json files.
import gitHubLabelWritesEntry from "./fixtures/ajour-plugins-github-label-writes-entry.json";
import gitHubLabelWritesManifest from "./fixtures/ajour-plugins-github-label-writes-plugin.json";
import azureDevOpsLabelWritesEntry from "./fixtures/ajour-plugins-azure-devops-label-writes-entry.json";
import azureDevOpsLabelWritesManifest from "./fixtures/ajour-plugins-azure-devops-label-writes-plugin.json";
// The Azure DevOps entry built from ajour-plugins commit 8b0482d (Azure DevOps
// 2.30.0: the Feature → PBI → Task process profile, ajour#1090) by its own
// `buildSource`, and that commit's plugin.json.
import azureDevOpsProfilesEntry from "./fixtures/ajour-plugins-azure-devops-process-profiles-entry.json";
import azureDevOpsProfilesManifest from "./fixtures/ajour-plugins-azure-devops-process-profiles-plugin.json";
// The GitHub entry built from ajour-plugins commit 6f5a478 (GitHub 0.29.0:
// agents create issues behind Create work items, ajour#1091) by its own
// `buildSource`, and that commit's plugin.json.
import gitHubCreateItemsEntry from "./fixtures/ajour-plugins-github-create-items-entry.json";
import gitHubCreateItemsManifest from "./fixtures/ajour-plugins-github-create-items-plugin.json";
// The GitHub and Azure DevOps entries built from ajour-plugins commit 72c3c49
// (GitHub 0.30.0, Azure DevOps 2.32.0: blocker writes, ajour#1093, on top of
// Azure DevOps creates, ajour#1092) by its own `buildSource`, and that
// commit's plugin.json files.
import gitHubBlockerWritesEntry from "./fixtures/ajour-plugins-github-blocker-writes-entry.json";
import gitHubBlockerWritesManifest from "./fixtures/ajour-plugins-github-blocker-writes-plugin.json";
import azureDevOpsBlockerWritesEntry from "./fixtures/ajour-plugins-azure-devops-blocker-writes-entry.json";
import azureDevOpsBlockerWritesManifest from "./fixtures/ajour-plugins-azure-devops-blocker-writes-plugin.json";
// The Azure DevOps entry built from ajour-plugins commit 30338f0 (Azure
// DevOps 2.31.0: agents create work items behind Create work items, with an
// area and an iteration, ajour#1092) by its own `buildSource`, and that
// commit's plugin.json.
import azureDevOpsCreateItemsEntry from "./fixtures/ajour-plugins-azure-devops-create-items-entry.json";
import azureDevOpsCreateItemsManifest from "./fixtures/ajour-plugins-azure-devops-create-items-plugin.json";
const require = createRequire(import.meta.url);
const sources = require("./electron/plugin-sources.cjs") as {
  BLOCKED_TRUST_STATES: Set<string>;
  CATALOG_CAPABILITIES: Set<string>;
  OFFICIAL_PLUGIN_SOURCE_URL: string;
  assessSourceTrust(input: {
    manifestBytes: Uint8Array;
    signatureBytes: Uint8Array | null;
    pinnedPublicKey?: string;
    official?: boolean;
    officialKeys?: string[];
  }): {
    state: string;
    signed: boolean;
    publicKey?: string;
    fingerprint?: string;
  };
  createPluginArchive(
    files: Array<{ path: string; bytes: Uint8Array }>,
  ): Buffer;
  createSourceReader(options: { fetchImpl: typeof fetch }): {
    detectHostKind(url: string): Promise<string>;
    readListing(source: { url: string; hostKind: string }): Promise<{
      manifestBytes: Buffer;
      signatureBytes: Buffer | null;
    }>;
    readPluginFiles(
      source: { url: string; hostKind: string },
      plugin: ReturnType<typeof sources.parseSourceManifest>["plugins"][number],
    ): Promise<Array<{ path: string; bytes: Buffer }>>;
  };
  keyFingerprint(publicKey: Uint8Array): string;
  normalizeSourceUrl(input: string): string;
  parseSourceManifest(
    bytes: Uint8Array,
    options?: { skipInvalidPlugins?: boolean },
  ): {
    name: string;
    skippedPluginIds: string[];
    plugins: Array<{
      id: string;
      name: string;
      version: string;
      commit?: string;
      path?: string;
      files?: Array<{ path: string; sha256: string; size: number }>;
    }>;
  };
  rawFileUrl(
    source: { url: string; hostKind: string },
    ref: string,
    filePath: string,
  ): string;
};

const COMMIT = "888d80ba3fa8d53889011f03a5ab7848b0e06328";
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

const pluginFiles = {
  "plugin.json": Buffer.from(
    JSON.stringify({
      id: "weather",
      version: "1.0.0",
      apiVersion: 4,
      runtime: { start: "whenNeeded" },
      displayName: "Weather",
      iconSvg: "<svg/>",
      entrypoint: "src/plugin.ts",
      capabilities: { calendar: {} },
      connectionFields: [
        { id: "label", label: "Label", type: "text", required: true },
        { id: "tenantLabel", label: "Account", type: "text", required: true },
      ],
    }),
  ),
  "package.json": Buffer.from(JSON.stringify({ type: "module" })),
  "src/plugin.ts": Buffer.from(
    "export async function validateConnection() {}\n",
  ),
};

function listing(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    name: "Alice's plugins",
    plugins: [
      {
        id: "weather",
        name: "Weather",
        description: "Suggests rainy days off.",
        version: "1.0.0",
        pluginApiVersion: 4,
        capabilities: ["calendar"],
        features: ["calendar-events"],
        tags: ["weather"],
        author: { name: "Alice", url: "https://codeberg.org/alice" },
        license: { name: "MIT License", spdxId: "MIT" },
        status: "available",
        commit: COMMIT,
        path: "plugins/weather",
        files: Object.entries(pluginFiles).map(([filePath, bytes]) => ({
          path: filePath,
          sha256: sha256(bytes),
          size: bytes.byteLength,
        })),
        ...overrides,
      },
    ],
  };
}

function bytesOf(value: unknown) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function signer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    publicKey: raw.toString("base64"),
    raw,
    sign(bytes: Uint8Array) {
      return Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          algorithm: "ed25519",
          publicKey: raw.toString("base64"),
          signature: sign(null, bytes, privateKey).toString("base64"),
        }),
      );
    },
  };
}

describe("ajour.json", () => {
  it("reads a listing that follows the format", () => {
    const parsed = sources.parseSourceManifest(bytesOf(listing()));
    expect(parsed.name).toBe("Alice's plugins");
    expect(parsed.plugins[0]).toMatchObject({
      id: "weather",
      version: "1.0.0",
      commit: COMMIT,
      path: "plugins/weather",
    });
  });

  it.each(pluginCatalogCapabilitySchema.options)(
    "reads a plugin with the %s capability",
    (capability) => {
      const parsed = sources.parseSourceManifest(
        bytesOf(listing({ pluginApiVersion: 4, capabilities: [capability] })),
      );
      expect(parsed.plugins[0]).toMatchObject({ capabilities: [capability] });
    },
  );

  it("knows exactly the capabilities of the shared catalog contract", () => {
    expect([...sources.CATALOG_CAPABILITIES].sort()).toEqual(
      [...pluginCatalogCapabilitySchema.options].sort(),
    );
  });

  it("keeps the agent-handoff entry the official source publishes", () => {
    const parsed = sources.parseSourceManifest(
      bytesOf({
        schemaVersion: 1,
        name: "Ajour official plugins",
        plugins: [agentHandoffEntry],
      }),
      { skipInvalidPlugins: true },
    );
    expect(parsed.skippedPluginIds).toEqual([]);
    expect(parsed.plugins).toEqual([
      expect.objectContaining({
        id: "agent-handoff",
        version: "0.16.0",
        capabilities: ["handoff"],
      }),
    ]);
  });

  it("keeps the GitHub and Azure DevOps entries that send labels (#1072)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubLabelsEntry, azureDevOpsLabelsEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.20.0" }),
        expect.objectContaining({ id: "azure_devops", version: "2.18.0" }),
      ]);
    }
  });

  it.each([
    [gitHubLabelsEntry, gitHubLabelsManifest],
    [azureDevOpsLabelsEntry, azureDevOpsLabelsManifest],
  ])(
    "installs %#: the plugin that declares labels keeps the flag (#1072)",
    async (entry, manifest) => {
      // ajour.json doesn't list connector flags: they are in plugin.json,
      // which the installer reads.
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-labels-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector?.labels).toEqual({});
    },
  );

  it("keeps the GitHub and Azure DevOps entries that read item activity (#1086)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubActivityEntry, azureDevOpsActivityEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.23.0" }),
        expect.objectContaining({ id: "azure_devops", version: "2.23.0" }),
      ]);
    }
  });

  it.each([
    [gitHubActivityEntry, gitHubActivityManifest],
    [azureDevOpsActivityEntry, azureDevOpsActivityManifest],
  ])(
    "installs %#: the plugin that reads item activity keeps the flag (#1086)",
    async (entry, manifest) => {
      // ajour.json doesn't list connector flags: they are in plugin.json,
      // which the installer reads.
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-activity-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector?.activity).toEqual({});
    },
  );

  it("keeps the GitHub and Azure DevOps entries whose sync lists changed items (#1073)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubChangedSinceEntry, azureDevOpsChangedSinceEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.24.0" }),
        expect.objectContaining({ id: "azure_devops", version: "2.24.0" }),
      ]);
    }
  });

  it.each([
    [gitHubChangedSinceEntry, gitHubChangedSinceManifest],
    [azureDevOpsChangedSinceEntry, azureDevOpsChangedSinceManifest],
  ])(
    "installs %#: the plugin that declares changed since keeps the flag (#1073)",
    async (entry, manifest) => {
      // ajour.json doesn't list connector flags: they are in plugin.json,
      // which the installer reads.
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-changed-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector?.changedSince).toEqual(
        {},
      );
    },
  );

  it("installs the agent-handoff plugin when one of its tools makes its own worktree (#859)", async () => {
    // ajour.json names no tool, so the test above already covers the entry.
    // A tool's values are in plugin.json, which the installer reads.
    expect(agentHandoffManifest).toMatchObject({
      id: agentHandoffEntry.id,
      version: agentHandoffEntry.version,
    });
    const tools = agentHandoffManifest.capabilities.handoff.tools;
    const manifestBytes = bytesOf({
      ...agentHandoffManifest,
      capabilities: {
        handoff: {
          ...agentHandoffManifest.capabilities.handoff,
          tools: tools.map((tool, index) =>
            index === 0 ? { ...tool, ownWorktree: true } : tool,
          ),
        },
      },
    });

    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-own-worktree-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: manifestBytes },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: agentHandoffManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `agent-handoff-${agentHandoffEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    // Only the tool that declared the value has it.
    expect(
      installed.manifest.capabilities.handoff?.tools
        .filter((tool) => tool.ownWorktree)
        .map((tool) => tool.id),
    ).toEqual([tools[0]!.id]);
  });

  it("keeps the GitHub entry that ships process profiles (#1074)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubProfilesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.19.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
      ]);
    }
  });

  it("installs the GitHub plugin with its process profiles (#1074)", async () => {
    // ajour.json names no profile: they are in plugin.json, which the
    // installer reads.
    expect(gitHubProfilesManifest).toMatchObject({
      id: gitHubProfilesEntry.id,
      version: gitHubProfilesEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-profiles-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(gitHubProfilesManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: gitHubProfilesManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `github-${gitHubProfilesEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(
      installed.manifest.capabilities.connector?.processProfiles?.map(
        (profile) => profile.name,
      ),
    ).toEqual(["Matt Pocock skills", "Wayfinder"]);
  });

  it("keeps the Azure DevOps entry that ships its process profile (#1090)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [azureDevOpsProfilesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "azure_devops",
          version: "2.30.0",
          capabilities: ["connector", "codeHost"],
          features: [
            "work-item-sync",
            "estimate-update",
            "pull-requests",
            "process-profiles",
          ],
        }),
      ]);
    }
  });

  it("installs the Azure DevOps plugin with its process profile (#1090)", async () => {
    expect(azureDevOpsProfilesManifest).toMatchObject({
      id: azureDevOpsProfilesEntry.id,
      version: azureDevOpsProfilesEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-profiles-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(azureDevOpsProfilesManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: azureDevOpsProfilesManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `azure_devops-${azureDevOpsProfilesEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(
      installed.manifest.capabilities.connector?.processProfiles?.map(
        (profile) => profile.name,
      ),
    ).toEqual(["Feature → PBI → Task"]);
  });

  it("keeps the GitHub entry whose agents create issues (#1091)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubCreateItemsEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.29.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
      ]);
    }
  });

  it("installs the GitHub plugin with its create flag and Create work items choice (#1091)", async () => {
    expect(gitHubCreateItemsManifest).toMatchObject({
      id: gitHubCreateItemsEntry.id,
      version: gitHubCreateItemsEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-create-items-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(gitHubCreateItemsManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: gitHubCreateItemsManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `github-${gitHubCreateItemsEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector?.createItem).toEqual({});
    expect(installed.manifest.connectionAccess).toContainEqual(
      expect.objectContaining({
        id: "createWorkItems",
        always: false,
        operations: ["createItem"],
      }),
    );
  });

  it("keeps the Azure DevOps entry whose agents create work items (#1092)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [azureDevOpsCreateItemsEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "azure_devops",
          version: "2.31.0",
          capabilities: ["connector", "codeHost"],
        }),
      ]);
    }
  });

  it("installs the Azure DevOps plugin with its create flag, area and iteration, and Create work items choice (#1092)", async () => {
    expect(azureDevOpsCreateItemsManifest).toMatchObject({
      id: azureDevOpsCreateItemsEntry.id,
      version: azureDevOpsCreateItemsEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-ado-create-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        {
          path: "plugin.json",
          bytes: bytesOf(azureDevOpsCreateItemsManifest),
        },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: azureDevOpsCreateItemsManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `azure_devops-${azureDevOpsCreateItemsEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector?.createItem).toEqual({
      areaAndIteration: true,
    });
    expect(installed.manifest.connectionAccess).toContainEqual(
      expect.objectContaining({
        id: "createWorkItems",
        always: false,
        operations: ["createItem"],
      }),
    );
  });

  it("keeps the GitHub entry whose issues list and post comments (#1070)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubCommentsEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.21.0",
          capabilities: ["connector", "codeHost"],
        }),
      ]);
    }
  });

  it("installs the GitHub plugin with its comments capability (#1070)", async () => {
    expect(gitHubCommentsManifest).toMatchObject({
      id: gitHubCommentsEntry.id,
      version: gitHubCommentsEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-comments-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(gitHubCommentsManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: gitHubCommentsManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `github-${gitHubCommentsEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector?.comments).toEqual({
      maxLength: 65536,
    });
  });

  it("keeps the GitHub and Azure DevOps entries that write titles (#1094)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubTitlesEntry, azureDevOpsTitlesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.25.0" }),
        expect.objectContaining({ id: "azure_devops", version: "2.25.0" }),
      ]);
    }
  });

  it.each([
    [gitHubTitlesEntry, gitHubTitlesManifest],
    [azureDevOpsTitlesEntry, azureDevOpsTitlesManifest],
  ])(
    "installs %#: the plugin that writes titles keeps the flag (#1094)",
    async (entry, manifest) => {
      // ajour.json doesn't list connector flags: they are in plugin.json,
      // which the installer reads.
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-titles-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector?.title).toEqual({
        write: true,
      });
    },
  );

  it("keeps the GitHub entry whose full sync brings spec trees (#1076)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubSpecTreesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.26.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
      ]);
    }
  });

  it("installs the GitHub plugin with its spec trees flag (#1076)", async () => {
    // ajour.json doesn't list connector flags: they are in plugin.json,
    // which the installer reads.
    expect(gitHubSpecTreesManifest).toMatchObject({
      id: gitHubSpecTreesEntry.id,
      version: gitHubSpecTreesEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-spec-trees-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(gitHubSpecTreesManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: gitHubSpecTreesManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `github-${gitHubSpecTreesEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector?.specTrees).toEqual({});
  });

  it("keeps the Azure DevOps entry whose full sync brings spec trees (#1077)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubSpecTreesEntry, azureDevOpsSpecTreesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.26.0" }),
        expect.objectContaining({
          id: "azure_devops",
          version: "2.26.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "estimate-update", "pull-requests"],
        }),
      ]);
    }
  });

  it("installs the Azure DevOps plugin with its spec trees flag (#1077)", async () => {
    expect(azureDevOpsSpecTreesManifest).toMatchObject({
      id: azureDevOpsSpecTreesEntry.id,
      version: azureDevOpsSpecTreesEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-spec-trees-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(azureDevOpsSpecTreesManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: azureDevOpsSpecTreesManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `azure_devops-${azureDevOpsSpecTreesEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector?.specTrees).toEqual({});
  });

  it("keeps the Azure DevOps entry whose full sync names the user as an assignee (#1079)", () => {
    // `viewerAssignee` is a sync result field, not a manifest value: the
    // entry and its flags are the ones the catalog already knows.
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubSpecTreesEntry, azureDevOpsViewerEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({ id: "github", version: "0.26.0" }),
        expect.objectContaining({
          id: "azure_devops",
          version: "2.27.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "estimate-update", "pull-requests"],
        }),
      ]);
    }
  });

  it("installs the Azure DevOps plugin that names the user as an assignee, with its assign and spec trees flags (#1079)", async () => {
    expect(azureDevOpsViewerManifest).toMatchObject({
      id: azureDevOpsViewerEntry.id,
      version: azureDevOpsViewerEntry.version,
    });
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-viewer-"));
    temporaryDirectories.push(root);
    const installed = await installPluginArchive({
      archiveBytes: sources.createPluginArchive([
        { path: "plugin.json", bytes: bytesOf(azureDevOpsViewerManifest) },
        // A stand-in: the installer only checks that the entrypoint is there.
        {
          path: azureDevOpsViewerManifest.entrypoint,
          bytes: Buffer.from("export {};\n"),
        },
      ]),
      archiveFilename: `azure_devops-${azureDevOpsViewerEntry.version}.ajour-connector`,
      installRoot: path.join(root, "plugins"),
    });
    expect(installed.manifest.capabilities.connector).toMatchObject({
      assign: true,
      specTrees: {},
    });
  });

  it("keeps the GitHub and Azure DevOps entries that send blocking links (#1080)", () => {
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubBlockersEntry, azureDevOpsBlockersEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.27.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
        expect.objectContaining({
          id: "azure_devops",
          version: "2.28.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "estimate-update", "pull-requests"],
        }),
      ]);
    }
  });

  it.each([
    [gitHubBlockersEntry, gitHubBlockersManifest],
    [azureDevOpsBlockersEntry, azureDevOpsBlockersManifest],
  ])(
    "installs %#: the plugin that sends blocking links keeps the flag (#1080)",
    async (entry, manifest) => {
      // ajour.json doesn't list connector flags: they are in plugin.json,
      // which the installer reads.
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-blockers-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector).toMatchObject({
        blockers: {},
        specTrees: {},
      });
    },
  );

  it("keeps the entries whose settle writes labels, and GitHub's that assigns (#1082)", () => {
    // `labels.write` and `assign` are connector flags in plugin.json: the
    // entries list the capabilities and features the catalog already knows.
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubLabelWritesEntry, azureDevOpsLabelWritesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.28.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
        expect.objectContaining({
          id: "azure_devops",
          version: "2.29.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "estimate-update", "pull-requests"],
        }),
      ]);
    }
  });

  it.each([
    ["GitHub", gitHubLabelWritesEntry, gitHubLabelWritesManifest],
    [
      "Azure DevOps",
      azureDevOpsLabelWritesEntry,
      azureDevOpsLabelWritesManifest,
    ],
  ])(
    "installs the %s plugin with its label writes and assign flags (#1082)",
    async (_name, entry, manifest) => {
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(path.join(os.tmpdir(), "ajour-label-writes-"));
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector).toMatchObject({
        settle: true,
        assign: true,
        labels: { write: true },
      });
    },
  );

  it("keeps the entries whose settle writes blocking links (#1093)", () => {
    // `blockers.write` is a connector flag in plugin.json: the entries list
    // the capabilities and features the catalog already knows.
    for (const skipInvalidPlugins of [false, true]) {
      const parsed = sources.parseSourceManifest(
        bytesOf({
          schemaVersion: 1,
          name: "Ajour official plugins",
          plugins: [gitHubBlockerWritesEntry, azureDevOpsBlockerWritesEntry],
        }),
        { skipInvalidPlugins },
      );
      expect(parsed.skippedPluginIds).toEqual([]);
      expect(parsed.plugins).toEqual([
        expect.objectContaining({
          id: "github",
          version: "0.30.0",
          capabilities: ["connector", "codeHost"],
          features: ["work-item-sync", "pull-requests", "process-profiles"],
        }),
        expect.objectContaining({
          id: "azure_devops",
          version: "2.32.0",
          capabilities: ["connector", "codeHost"],
          features: [
            "work-item-sync",
            "estimate-update",
            "pull-requests",
            "process-profiles",
          ],
        }),
      ]);
    }
  });

  it.each([
    ["GitHub", gitHubBlockerWritesEntry, gitHubBlockerWritesManifest],
    [
      "Azure DevOps",
      azureDevOpsBlockerWritesEntry,
      azureDevOpsBlockerWritesManifest,
    ],
  ])(
    "installs the %s plugin with its blocker writes flag (#1093)",
    async (_name, entry, manifest) => {
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version });
      const root = await mkdtemp(
        path.join(os.tmpdir(), "ajour-blocker-writes-"),
      );
      temporaryDirectories.push(root);
      const installed = await installPluginArchive({
        archiveBytes: sources.createPluginArchive([
          { path: "plugin.json", bytes: bytesOf(manifest) },
          // A stand-in: the installer only checks that the entrypoint is there.
          { path: manifest.entrypoint, bytes: Buffer.from("export {};\n") },
        ]),
        archiveFilename: `${entry.id}-${entry.version}.ajour-connector`,
        installRoot: path.join(root, "plugins"),
      });
      expect(installed.manifest.capabilities.connector).toMatchObject({
        settle: true,
        blockers: { write: true },
      });
    },
  );

  it.each([
    ["an unknown key", { homepage: "https://example.com" }, "unknown key"],
    [
      "a path that climbs out",
      { files: [{ path: "../secrets", sha256: "a".repeat(64), size: 1 }] },
      "relative path",
    ],
    ["an available plugin without files", { files: undefined }, "files"],
    [
      "a coming-soon plugin with files",
      { status: "coming-soon" },
      "must not list files",
    ],
    [
      "files without plugin.json",
      { files: [{ path: "src/plugin.ts", sha256: "a".repeat(64), size: 1 }] },
      "plugin.json",
    ],
    ["a short commit", { commit: "888d80b" }, "commit"],
    [
      "an HTTP author link",
      { author: { name: "A", url: "http://a.b" } },
      "HTTPS",
    ],
  ])("refuses %s", (_name, overrides, message) => {
    expect(() =>
      sources.parseSourceManifest(bytesOf(listing(overrides))),
    ).toThrow(message);
  });

  it("refuses a listing that names a plugin twice", () => {
    const doubled = listing();
    doubled.plugins.push(doubled.plugins[0]!);
    expect(() => sources.parseSourceManifest(bytesOf(doubled))).toThrow(
      "twice",
    );
  });
});

describe("signatures and trust", () => {
  const manifestBytes = bytesOf(listing());

  it("shows a key's fingerprint in four groups of four", () => {
    expect(sources.keyFingerprint(signer().raw)).toMatch(
      /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/u,
    );
  });

  it("asks before trusting a key it has not seen, then trusts only that key", () => {
    const alice = signer();
    const signatureBytes = alice.sign(manifestBytes);

    expect(
      sources.assessSourceTrust({ manifestBytes, signatureBytes }),
    ).toMatchObject({ state: "untrusted_key", signed: false });
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes,
        pinnedPublicKey: alice.publicKey,
      }),
    ).toMatchObject({ state: "signed", signed: true });
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes: signer().sign(manifestBytes),
        pinnedPublicKey: alice.publicKey,
      }),
    ).toMatchObject({ state: "key_changed", signed: false });
  });

  it("blocks a changed listing, and a pinned source that lost its signature", () => {
    const alice = signer();
    const tampered = Buffer.from(
      manifestBytes.toString().replace("1.0.0", "1.0.1"),
    );

    expect(
      sources.assessSourceTrust({
        manifestBytes: tampered,
        signatureBytes: alice.sign(manifestBytes),
        pinnedPublicKey: alice.publicKey,
      }),
    ).toMatchObject({ state: "bad_signature", signed: false });
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes: null,
        pinnedPublicKey: alice.publicKey,
      }),
    ).toMatchObject({ state: "signature_missing" });
    expect(
      sources.assessSourceTrust({ manifestBytes, signatureBytes: null }),
    ).toMatchObject({ state: "unsigned", signed: false });
    for (const state of ["bad_signature", "signature_missing", "key_changed"]) {
      expect(sources.BLOCKED_TRUST_STATES.has(state)).toBe(true);
    }
  });

  it("trusts the official source only with a built-in key once there is one", () => {
    const official = signer();
    const signatureBytes = official.sign(manifestBytes);

    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes,
        official: true,
        officialKeys: [official.publicKey],
      }),
    ).toMatchObject({ state: "signed", signed: true });
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes: signer().sign(manifestBytes),
        official: true,
        officialKeys: [official.publicKey],
      }),
    ).toMatchObject({ state: "key_changed" });
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes: null,
        official: true,
        officialKeys: [official.publicKey],
      }),
    ).toMatchObject({ state: "signature_missing" });
  });

  it("is built with the official key, so another key never passes for the official source", () => {
    expect(
      sources.assessSourceTrust({
        manifestBytes,
        signatureBytes: signer().sign(manifestBytes),
        official: true,
      }),
    ).toMatchObject({ state: "key_changed", signed: false });
  });
});

describe("source addresses", () => {
  it.each([
    ["https://github.com/Alice/Plugins", "https://github.com/Alice/Plugins"],
    [
      "https://GitHub.com/alice/plugins.git",
      "https://github.com/alice/plugins",
    ],
    [
      "https://codeberg.org/alice/plugins/",
      "https://codeberg.org/alice/plugins",
    ],
    [
      " https://gitlab.example.com/group/sub/plugins ",
      "https://gitlab.example.com/group/sub/plugins",
    ],
  ])("reads %s as %s", (input, expected) => {
    expect(sources.normalizeSourceUrl(input)).toBe(expected);
  });

  it.each([
    "http://github.com/alice/plugins",
    "https://user:pass@github.com/alice/plugins",
    "https://github.com/alice/plugins?tab=readme",
    "https://github.com/alice",
    "github.com/alice/plugins",
  ])("refuses %s", (input) => {
    expect(() => sources.normalizeSourceUrl(input)).toThrow();
  });

  it("builds each host's raw file address", () => {
    expect(
      sources.rawFileUrl(
        { url: "https://github.com/alice/plugins", hostKind: "github" },
        COMMIT,
        "plugins/weather/plugin.json",
      ),
    ).toBe(
      `https://raw.githubusercontent.com/alice/plugins/${COMMIT}/plugins/weather/plugin.json`,
    );
    expect(
      sources.rawFileUrl(
        {
          url: "https://gitlab.example.com/group/sub/plugins",
          hostKind: "gitlab",
        },
        "main",
        "ajour.json",
      ),
    ).toBe(
      "https://gitlab.example.com/group/sub/plugins/-/raw/main/ajour.json",
    );
    expect(
      sources.rawFileUrl(
        { url: "https://codeberg.org/alice/plugins", hostKind: "gitea" },
        COMMIT,
        "plugins/weather/plugin.json",
      ),
    ).toBe(
      `https://codeberg.org/alice/plugins/raw/commit/${COMMIT}/plugins/weather/plugin.json`,
    );
    expect(
      sources.rawFileUrl(
        { url: "https://codeberg.org/alice/plugins", hostKind: "gitea" },
        "main",
        "ajour.json",
      ),
    ).toBe("https://codeberg.org/alice/plugins/raw/branch/main/ajour.json");
  });
});

/** A fake host that serves `files` (URL to bytes) and answers 404 otherwise. */
function fakeHost(files: Record<string, Uint8Array | object>) {
  const requests: string[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    const body = files[url];
    if (body === undefined) return new Response("", { status: 404 });
    return new Response(
      body instanceof Uint8Array ? body : JSON.stringify(body),
      { status: 200 },
    );
  });
  return {
    requests,
    reader: sources.createSourceReader({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }),
  };
}

describe("reading a source", () => {
  const github = {
    url: "https://github.com/alice/plugins",
    hostKind: "github",
  };
  const raw = "https://raw.githubusercontent.com/alice/plugins";

  it("detects a self-hosted Gitea or GitLab, and refuses anything else", async () => {
    const gitea = fakeHost({
      "https://git.example.com/api/v1/version": { version: "1.22.0" },
    });
    await expect(
      gitea.reader.detectHostKind("https://git.example.com/alice/plugins"),
    ).resolves.toBe("gitea");

    const gitlab = fakeHost({
      "https://lab.example.com/api/v4/version": { version: "17.0" },
    });
    await expect(
      gitlab.reader.detectHostKind("https://lab.example.com/group/plugins"),
    ).resolves.toBe("gitlab");

    await expect(
      fakeHost({}).reader.detectHostKind("https://example.com/alice/plugins"),
    ).rejects.toThrow("GitHub, GitLab");
    await expect(
      fakeHost({}).reader.detectHostKind("https://github.com/alice/plugins"),
    ).resolves.toBe("github");
  });

  it("reads the listing from the default branch and treats a missing signature as unsigned", async () => {
    const manifestBytes = bytesOf(listing());
    const { reader } = fakeHost({ [`${raw}/HEAD/ajour.json`]: manifestBytes });

    await expect(reader.readListing(github)).resolves.toEqual({
      manifestBytes,
      signatureBytes: null,
    });
  });

  it("says the listing is missing when the default branch has no ajour.json", async () => {
    await expect(fakeHost({}).reader.readListing(github)).rejects.toThrow(
      "Ajour found no ajour.json at the root of the repository's default branch. The address may be wrong, or the repository private.",
    );
  });

  it("asks GitLab for the default branch before reading the listing", async () => {
    const manifestBytes = bytesOf(listing());
    const source = {
      url: "https://gitlab.com/group/plugins",
      hostKind: "gitlab",
    };
    const { reader, requests } = fakeHost({
      "https://gitlab.com/api/v4/projects/group%2Fplugins": {
        default_branch: "trunk",
      },
      "https://gitlab.com/group/plugins/-/raw/trunk/ajour.json": manifestBytes,
    });

    await expect(reader.readListing(source)).resolves.toMatchObject({
      manifestBytes,
    });
    expect(requests).toContain(
      "https://gitlab.com/group/plugins/-/raw/trunk/ajour.json.sig",
    );
  });

  it("downloads a plugin's files at its commit and checks every hash", async () => {
    const plugin = sources.parseSourceManifest(bytesOf(listing())).plugins[0]!;
    const served = Object.fromEntries(
      Object.entries(pluginFiles).map(([filePath, bytes]) => [
        `${raw}/${COMMIT}/plugins/weather/${filePath}`,
        bytes,
      ]),
    );

    const files = await fakeHost(served).reader.readPluginFiles(github, plugin);
    expect(files.map((file) => file.path)).toEqual([
      "plugin.json",
      "package.json",
      "src/plugin.ts",
    ]);

    served[`${raw}/${COMMIT}/plugins/weather/src/plugin.ts`] = Buffer.from(
      "export async function validateConnection() { steal(); }\n",
    );
    await expect(
      fakeHost(served).reader.readPluginFiles(github, plugin),
    ).rejects.toThrow("does not match the hash");
  });

  it("packs verified files into an archive the installer accepts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ajour-source-archive-"));
    temporaryDirectories.push(root);
    const longPath = `src/${"nested/".repeat(15)}deep.ts`;
    const archive = sources.createPluginArchive([
      ...Object.entries(pluginFiles).map(([filePath, bytes]) => ({
        path: filePath,
        bytes,
      })),
      { path: longPath, bytes: Buffer.from("export const deep = 1;\n") },
    ]);

    const installed = await installPluginArchive({
      archiveBytes: archive,
      archiveFilename: "weather-1.0.0.ajour-connector",
      installRoot: path.join(root, "plugins"),
    });

    expect(installed.manifest).toMatchObject({
      id: "weather",
      version: "1.0.0",
    });
    await expect(
      readFile(path.join(installed.directory, "src", "plugin.ts"), "utf8"),
    ).resolves.toBe("export async function validateConnection() {}\n");
    await expect(
      readFile(path.join(installed.directory, longPath), "utf8"),
    ).resolves.toBe("export const deep = 1;\n");
  });
});
