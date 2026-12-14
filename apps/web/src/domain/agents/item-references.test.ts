import { describe, expect, it } from "vitest";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  resolveItemReference,
  type KnownConnection,
} from "@/domain/agents/item-references";

function synced(
  values: Pick<
    LocalWorkItem,
    "source" | "sourceConnectionId" | "sourceExternalId" | "sourceUrl"
  > &
    Partial<LocalWorkItem>,
): LocalWorkItem {
  return {
    _id: `${values.sourceConnectionId}:${values.sourceExternalId}`,
    title: values.sourceExternalId,
    status: "active",
    sourceId: values.sourceUrl,
    ...values,
  } as LocalWorkItem;
}

const azure = (
  connectionId: string,
  label: string,
  organizationUrl: string,
  project: string,
  number: number,
) =>
  synced({
    source: "azure_devops",
    sourceConnectionId: connectionId,
    sourceConnectionLabel: label,
    sourceExternalId: String(number),
    sourceUrl: `${organizationUrl}/${project}/_workitems/edit/${number}`,
  });

const github = (
  connectionId: string,
  label: string,
  host: string,
  repository: string,
  number: number,
) =>
  synced({
    source: "github",
    sourceConnectionId: connectionId,
    sourceConnectionLabel: label,
    sourceExternalId: `${repository}#${number}`,
    sourceUrl: `https://${host}/${repository}/issues/${number}`,
  });

const jira = (key: string, sourceId: string) =>
  synced({
    source: "jira",
    sourceConnectionId: "jira",
    sourceConnectionLabel: "Jira",
    sourceExternalId: key,
    sourceUrl: `https://acme.atlassian.net/browse/${key}`,
    sourceId,
  });

const CONTOSO = "https://dev.azure.com/contoso";
const TFS = "https://tfs.example.com/tfs/DefaultCollection";

/** The connections each case runs against, by name. */
const worlds = {
  /** One Azure DevOps organization, one GitHub host with one repository, one Jira site. */
  one: [
    azure("contoso", "Contoso boards", CONTOSO, "Mercury", 4123),
    github("gh", "GitHub", "github.com", "acme/api", 12),
    github("gh", "GitHub", "github.com", "acme/api", 7),
    jira("PAY-12", "10023"),
  ],
  /** Two Azure DevOps organizations: Contoso has 4123 synced, Fabrikam 77. */
  twoOrganizations: [
    azure("contoso", "Contoso boards", CONTOSO, "Mercury", 4123),
    azure("fabrikam", "Fabrikam", "https://dev.azure.com/fabrikam", "Ops", 77),
  ],
  /** Public GitHub and GitHub Enterprise Server. */
  twoHosts: [
    github("gh", "GitHub", "github.com", "acme/api", 12),
    github("ghes", "GHES", "ghe.example.com", "corp/x", 5),
  ],
  /** One GitHub connection with issue 12 in two repositories. */
  twoRepositories: [
    github("gh", "GitHub", "github.com", "acme/api", 12),
    github("gh", "GitHub", "github.com", "acme/web", 12),
  ],
  /** Azure DevOps Server on premises. */
  onPremises: [azure("tfs", "Factory TFS", TFS, "Plant", 900)],
  /** GitHub repositories named like routes: `acme/issues` and `acme/discussions`. */
  repositoriesNamedLikeRoutes: [
    github("gh", "GitHub", "github.com", "acme/issues", 7),
    github("gh", "GitHub", "github.com", "acme/discussions", 12),
  ],
  /** A GitHub issue whose owner is `pull` and repository `12`. */
  ownerNamedPull: [github("gh", "GitHub", "github.com", "pull/12", 7)],
  /** An Azure DevOps item saved before items kept their external id. */
  olderAzure: [
    {
      ...azure("contoso", "Contoso boards", CONTOSO, "Mercury", 4123),
      sourceExternalId: undefined,
    } as LocalWorkItem,
  ],
  /** A plugin Ajour has no parser for, whose addresses name the item in their query. */
  queryAddresses: [
    synced({
      source: "bugzilla",
      sourceConnectionId: "bugs",
      sourceConnectionLabel: "Bugs",
      sourceExternalId: "12",
      sourceUrl: "https://bugs.example.com/show_bug.cgi?id=12",
    }),
  ],
  /** No synced item yet. */
  empty: [],
} satisfies Record<string, LocalWorkItem[]>;

type Expected =
  | { found: string }
  | {
      refresh: {
        connectionId: string;
        sourceId: string;
        externalId?: string;
        guessed?: true;
      };
    }
  | { refused: RegExp };

interface Case {
  world: keyof typeof worlds;
  item: string;
  connection?: string;
  known?: KnownConnection[];
  expected: Expected;
}

const refresh = (
  connectionId: string,
  sourceId: string,
  externalId?: string,
): Expected => ({
  refresh: { connectionId, sourceId, ...(externalId ? { externalId } : {}) },
});

/** A refresh at another work item's address, whose project is a guess. */
const guessedRefresh = (
  connectionId: string,
  sourceId: string,
  externalId: string,
): Expected => ({
  refresh: { connectionId, sourceId, externalId, guessed: true },
});

const cases: Record<string, Case> = {
  // Ajour's id
  "Ajour's id": {
    world: "one",
    item: "contoso:4123",
    expected: { found: "contoso:4123" },
  },

  // AB#
  "AB# of a synced item": {
    world: "one",
    item: "AB#4123",
    expected: { found: "contoso:4123" },
  },
  "ab# in lower case": {
    world: "one",
    item: "ab#4123",
    expected: { found: "contoso:4123" },
  },
  "AB# of an unsynced item refreshes at a sibling's address": {
    world: "one",
    item: "AB#4200",
    expected: guessedRefresh(
      "contoso",
      `${CONTOSO}/Mercury/_workitems/edit/4200`,
      "4200",
    ),
  },
  "AB# that two organizations could hold, though only one has it synced": {
    world: "twoOrganizations",
    item: "AB#4123",
    expected: { refused: /several connections \(Contoso boards, Fabrikam\)/ },
  },
  "AB# that two organizations could hold, synced on neither": {
    world: "twoOrganizations",
    item: "AB#4200",
    expected: { refused: /Pass `connection`/ },
  },
  "AB# with the organization's connection": {
    world: "twoOrganizations",
    item: "AB#77",
    connection: "fabrikam",
    expected: { found: "fabrikam:77" },
  },
  "AB# with a known connection that has synced nothing yet": {
    world: "one",
    item: "AB#4123",
    known: [
      { pluginId: "azure_devops", connectionId: "new", label: "New boards" },
    ],
    expected: { refused: /several connections \(New boards, Contoso boards\)/ },
  },
  "AB# with a GitHub connection holding an issue of that number": {
    world: "one",
    item: "AB#12",
    connection: "GitHub",
    expected: {
      refused:
        /AB#12 names an Azure DevOps work item, and GitHub names its items like acme\/api#12/,
    },
  },
  "AB# with a Jira connection": {
    world: "one",
    item: "AB#12",
    connection: "Jira",
    expected: { refused: /AB#12 names an Azure DevOps work item/ },
  },
  "#number with a GitHub connection holding one repository": {
    world: "one",
    item: "#12",
    connection: "GitHub",
    expected: { found: "gh:acme/api#12" },
  },
  "AB# beside a connection of a plugin with no synced item": {
    world: "one",
    item: "AB#4123",
    known: [{ pluginId: "deck-only", connectionId: "d", label: "Deck only" }],
    expected: { found: "contoso:4123" },
  },

  // A number alone
  "a number alone, with one organization": {
    world: "one",
    item: "4123",
    expected: { found: "contoso:4123" },
  },
  "#number with the connection's name": {
    world: "one",
    item: "#4123",
    connection: "contoso boards",
    expected: { found: "contoso:4123" },
  },
  "a number alone where no connection numbers its items alone": {
    world: "twoHosts",
    item: "12",
    expected: { refused: /owner\/repo#12/ },
  },
  "a number with a GitHub connection holding one repository": {
    world: "one",
    item: "12",
    connection: "GitHub",
    expected: { found: "gh:acme/api#12" },
  },
  "an unsynced number with a GitHub connection holding one repository": {
    world: "one",
    item: "40",
    connection: "gh",
    expected: refresh(
      "gh",
      "https://github.com/acme/api/issues/40",
      "acme/api#40",
    ),
  },
  "a number with a GitHub connection where two repositories have it": {
    world: "twoRepositories",
    item: "12",
    connection: "GitHub",
    expected: { refused: /acme\/api#12, acme\/web#12/ },
  },
  "an unsynced number with a GitHub connection holding two repositories": {
    world: "twoRepositories",
    item: "40",
    connection: "GitHub",
    expected: { refused: /several repositories or projects/ },
  },
  "a number with a Jira connection": {
    world: "one",
    item: "12",
    connection: "Jira",
    expected: { found: "jira:PAY-12" },
  },
  "a connection Ajour doesn't know": {
    world: "one",
    item: "4123",
    connection: "Nowhere",
    expected: { refused: /no connection named Nowhere/ },
  },

  // owner/repo#n
  "owner/repo#n of a synced issue": {
    world: "one",
    item: "acme/api#12",
    expected: { found: "gh:acme/api#12" },
  },
  "owner/repo#n in another case": {
    world: "one",
    item: "Acme/API#12",
    expected: { found: "gh:acme/api#12" },
  },
  "owner/repo#n of an unsynced issue": {
    world: "one",
    item: "acme/api#99",
    expected: refresh(
      "gh",
      "https://github.com/acme/api/issues/99",
      "acme/api#99",
    ),
  },
  "owner/repo#n that public GitHub and GHES could hold": {
    world: "twoHosts",
    item: "acme/api#12",
    expected: { refused: /several connections \(GitHub, GHES\)/ },
  },
  "owner/repo#n with the GHES connection": {
    world: "twoHosts",
    item: "acme/api#12",
    connection: "GHES",
    expected: refresh(
      "ghes",
      "https://ghe.example.com/acme/api/issues/12",
      "acme/api#12",
    ),
  },
  "owner/repo#n with a connection whose items are numbers": {
    world: "one",
    item: "acme/api#12",
    connection: "Contoso boards",
    expected: { refused: /Contoso boards names its items like 4123/ },
  },
  "owner/repo#n with dot segments": {
    world: "one",
    item: "acme/..#3",
    expected: { refused: /No backlog item has the id or reference/ },
  },

  // PROJ-n
  "PROJ-n of a synced issue": {
    world: "one",
    item: "PAY-12",
    expected: { found: "jira:PAY-12" },
  },
  "PROJ-n in lower case": {
    world: "one",
    item: "pay-12",
    expected: { found: "jira:PAY-12" },
  },
  "PROJ-n of an unsynced issue, where source ids aren't addresses": {
    world: "one",
    item: "PAY-99",
    expected: refresh("jira", "PAY-99", "PAY-99"),
  },

  // Azure DevOps on dev.azure.com
  "a dev.azure.com URL of a synced item": {
    world: "one",
    item: `${CONTOSO}/Mercury/_workitems/edit/4123`,
    expected: { found: "contoso:4123" },
  },
  "a dev.azure.com URL without its project": {
    world: "one",
    item: `${CONTOSO}/_workitems/edit/4123`,
    expected: { found: "contoso:4123" },
  },
  "a dev.azure.com URL in another project of the organization": {
    world: "one",
    item: `${CONTOSO}/Venus/_workitems/edit/4123`,
    expected: { found: "contoso:4123" },
  },
  "an unsynced dev.azure.com URL without its project, with a query": {
    world: "one",
    item: `${CONTOSO}/_workitems/edit/4200/?fullScreen=true#comments`,
    expected: guessedRefresh(
      "contoso",
      `${CONTOSO}/Mercury/_workitems/edit/4200`,
      "4200",
    ),
  },
  "a dev.azure.com URL in an organization no connection syncs": {
    world: "one",
    item: "https://dev.azure.com/fabrikam/_workitems/edit/4123",
    expected: { refused: /fabrikam/ },
  },
  "a dev.azure.com URL of the other organization": {
    world: "twoOrganizations",
    item: "https://dev.azure.com/fabrikam/Ops/_workitems/edit/4123",
    expected: refresh(
      "fabrikam",
      "https://dev.azure.com/fabrikam/Ops/_workitems/edit/4123",
      "4123",
    ),
  },
  "a dev.azure.com URL with a connection in another organization": {
    world: "twoOrganizations",
    item: `${CONTOSO}/_workitems/edit/77`,
    connection: "Fabrikam",
    expected: { refused: /another Azure DevOps organization/ },
  },
  "an Azure DevOps API address": {
    world: "one",
    item: `${CONTOSO}/Mercury/_apis/wit/workItems/4123`,
    expected: { refused: /isn't a backlog item's address/ },
  },

  // Azure DevOps on visualstudio.com
  "a visualstudio.com URL of an item stored at dev.azure.com": {
    world: "one",
    item: "https://contoso.visualstudio.com/Mercury/_workitems/edit/4123",
    expected: { found: "contoso:4123" },
  },
  "a visualstudio.com URL with DefaultCollection, in another case": {
    world: "one",
    item: "https://Contoso.VisualStudio.com/DefaultCollection/Mercury/_workitems/edit/4123",
    expected: { found: "contoso:4123" },
  },
  "an unsynced visualstudio.com URL without its project": {
    world: "one",
    item: "https://contoso.visualstudio.com/_workitems/edit/4200",
    expected: guessedRefresh(
      "contoso",
      `${CONTOSO}/Mercury/_workitems/edit/4200`,
      "4200",
    ),
  },

  // Azure DevOps Server on premises
  "an on-premises URL of a synced item": {
    world: "onPremises",
    item: `${TFS}/Plant/_workitems/edit/900`,
    expected: { found: "tfs:900" },
  },
  "an on-premises URL without its project": {
    world: "onPremises",
    item: `${TFS}/_workitems/edit/900`,
    expected: { found: "tfs:900" },
  },
  "an unsynced on-premises URL in another project of the collection": {
    world: "onPremises",
    item: `${TFS}/Other/_workitems/edit/901`,
    expected: guessedRefresh("tfs", `${TFS}/Plant/_workitems/edit/901`, "901"),
  },
  "an on-premises URL in another collection": {
    world: "onPremises",
    item: "https://tfs.example.com/tfs/OtherCollection/_workitems/edit/900",
    expected: { refused: /othercollection/i },
  },

  // GitHub
  "a GitHub issue URL of a synced issue": {
    world: "one",
    item: "https://github.com/acme/api/issues/12",
    expected: { found: "gh:acme/api#12" },
  },
  "a GitHub issue URL of an unsynced issue": {
    world: "one",
    item: "https://github.com/acme/api/issues/40",
    expected: refresh(
      "gh",
      "https://github.com/acme/api/issues/40",
      "acme/api#40",
    ),
  },
  "a GitHub pull request URL": {
    world: "one",
    item: "https://github.com/acme/api/pull/12",
    expected: { refused: /pull request/ },
  },
  "a GitHub pull request's files URL": {
    world: "one",
    item: "https://github.com/acme/api/pull/12/files",
    expected: { refused: /pull request/ },
  },
  "a GitHub discussion URL": {
    world: "one",
    item: "https://github.com/acme/api/discussions/12",
    expected: {
      refused:
        /isn't a backlog item's address on GitHub, such as https:\/\/github\.com\/acme\/api\/issues\/12/,
    },
  },
  "a GHES issue URL of a synced issue": {
    world: "twoHosts",
    item: "https://ghe.example.com/corp/x/issues/5",
    expected: { found: "ghes:corp/x#5" },
  },
  "a GHES issue URL of an unsynced issue": {
    world: "twoHosts",
    item: "https://ghe.example.com/corp/x/issues/6",
    expected: refresh(
      "ghes",
      "https://ghe.example.com/corp/x/issues/6",
      "corp/x#6",
    ),
  },

  // Jira
  "a Jira URL of a synced issue": {
    world: "one",
    item: "https://acme.atlassian.net/browse/PAY-12",
    expected: { found: "jira:PAY-12" },
  },
  "a Jira URL of an unsynced issue, where source ids aren't addresses": {
    world: "one",
    item: "https://acme.atlassian.net/browse/PAY-99",
    expected: refresh(
      "jira",
      "https://acme.atlassian.net/browse/PAY-99",
      "PAY-99",
    ),
  },

  // Addresses read by position (round 3)
  "a GitHub discussion URL in a repository named issues": {
    world: "repositoriesNamedLikeRoutes",
    item: "https://github.com/acme/issues/discussions/12",
    expected: { refused: /isn't a backlog item's address on GitHub/ },
  },
  "a GitHub issue URL in a repository named issues": {
    world: "repositoriesNamedLikeRoutes",
    item: "https://github.com/acme/issues/issues/8",
    expected: refresh(
      "gh",
      "https://github.com/acme/issues/issues/8",
      "acme/issues#8",
    ),
  },
  "owner/repo#n refreshed beside a repository named issues": {
    world: "repositoriesNamedLikeRoutes",
    item: "acme/web#40",
    expected: refresh(
      "gh",
      "https://github.com/acme/web/issues/40",
      "acme/web#40",
    ),
  },
  "a synced GitHub issue whose owner is named pull": {
    world: "ownerNamedPull",
    item: "https://github.com/pull/12/issues/7",
    expected: { found: "gh:pull/12#7" },
  },
  "an unsynced GitHub issue whose owner is named pull": {
    world: "ownerNamedPull",
    item: "https://github.com/pull/12/issues/8",
    expected: refresh("gh", "https://github.com/pull/12/issues/8", "pull/12#8"),
  },
  "an Azure DevOps pull request URL": {
    world: "one",
    item: `${CONTOSO}/Mercury/_git/api/pullrequest/12`,
    expected: { refused: /pull request/ },
  },
  "another plugin's stored address that names its item in the query": {
    world: "queryAddresses",
    item: "https://bugs.example.com/show_bug.cgi?id=12#c3",
    expected: { found: "bugs:12" },
  },
  "another item's address on a plugin that names its item in the query": {
    world: "queryAddresses",
    item: "https://bugs.example.com/show_bug.cgi?id=13",
    expected: { refused: /show_bug\.cgi\?id=13/ },
  },
  "another item's address in the query, with that connection named": {
    world: "queryAddresses",
    item: "https://bugs.example.com/show_bug.cgi?id=13",
    connection: "bugs",
    expected: { refused: /show_bug\.cgi\?id=13/ },
  },
  "the stored URL of an older Azure DevOps item, in another form": {
    world: "olderAzure",
    item: "https://DEV.azure.com/contoso/Mercury/_workitems/edit/4123/?view=1#top",
    expected: { found: "contoso:4123" },
  },
  "an older Azure DevOps item's URL without its project": {
    world: "olderAzure",
    item: `${CONTOSO}/_workitems/edit/4123`,
    expected: { found: "contoso:4123" },
  },
  "AB# of an older Azure DevOps item": {
    world: "olderAzure",
    item: "AB#4123",
    expected: { found: "contoso:4123" },
  },
  // With no item to copy the address from, the bare id is a guess too.
  "AB# with one Azure DevOps connection that has synced nothing": {
    world: "empty",
    item: "AB#4200",
    known: [
      { pluginId: "azure_devops", connectionId: "new", label: "New boards" },
    ],
    expected: guessedRefresh("new", "4200", "4200"),
  },
  "AB# beside a GitHub connection used only for Deck": {
    world: "empty",
    item: "AB#4123",
    known: [
      { pluginId: "azure_devops", connectionId: "new", label: "New boards" },
      { pluginId: "github", connectionId: "deck", label: "Deck GitHub" },
    ],
    expected: guessedRefresh("new", "4123", "4123"),
  },
  "owner/repo#n with one GitHub connection that has synced nothing": {
    world: "empty",
    item: "acme/api#3",
    known: [{ pluginId: "github", connectionId: "gh", label: "GitHub" }],
    expected: guessedRefresh("gh", "acme/api#3", "acme/api#3"),
  },
  "a number alone with a GitHub connection that has synced nothing": {
    world: "empty",
    item: "3",
    connection: "GitHub",
    known: [{ pluginId: "github", connectionId: "gh", label: "GitHub" }],
    expected: { refused: /owner\/repo#3/ },
  },
  "a dev.azure.com URL with one Azure DevOps connection that has synced nothing":
    {
      world: "empty",
      item: `${CONTOSO}/Mercury/_workitems/edit/4123`,
      known: [
        { pluginId: "azure_devops", connectionId: "new", label: "New boards" },
      ],
      expected: guessedRefresh(
        "new",
        `${CONTOSO}/Mercury/_workitems/edit/4123`,
        "4123",
      ),
    },

  // Junk
  "text that is no reference": {
    world: "one",
    item: "not-an-item",
    expected: { refused: /No backlog item has the id or reference/ },
  },
  "a malformed URL": {
    world: "one",
    item: "http://%zz",
    expected: { refused: /No backlog item has the id or reference/ },
  },
  "a URL on a host no connection syncs": {
    world: "one",
    item: "https://unknown.example.com/acme/api/issues/9",
    expected: { refused: /unknown\.example\.com/ },
  },
};

describe("an agent's item reference", () => {
  it.each(Object.entries(cases))("%s", (_, testCase) => {
    const result = resolveItemReference(
      worlds[testCase.world],
      {
        item: testCase.item,
        ...(testCase.connection ? { connection: testCase.connection } : {}),
      },
      testCase.known,
    );

    const { expected } = testCase;
    if ("found" in expected)
      expect(result).toMatchObject({
        kind: "found",
        item: { _id: expected.found },
      });
    else if ("refresh" in expected)
      expect(result).toEqual({
        kind: "refresh",
        refresh: {
          pluginId: expect.any(String),
          label: expect.any(String),
          ...expected.refresh,
        },
      });
    else
      expect(result).toEqual({
        kind: "refused",
        reason: expect.stringMatching(expected.refused),
      });
  });

  it("prefers Ajour's id to a reference with the same text", () => {
    const items = [
      { ...github("gh", "GitHub", "github.com", "acme/api", 3), _id: "12" },
      azure("contoso", "Contoso boards", CONTOSO, "Mercury", 12),
    ];

    expect(resolveItemReference(items, { item: "12" })).toMatchObject({
      kind: "found",
      item: { _id: "12", sourceConnectionId: "gh" },
    });
  });

  it("asks which connection when two on the same host hold items as close to it", () => {
    const items = [
      github("gh", "GitHub", "github.com", "acme/api", 7),
      github("gh-2", "Work GitHub", "github.com", "acme/api", 8),
    ];

    expect(resolveItemReference(items, { item: "acme/api#9" })).toEqual({
      kind: "refused",
      reason: expect.stringMatching(/several connections could hold it/),
    });
  });
});
