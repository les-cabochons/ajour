import { describe, expect, it } from "vitest";
import type { LocalWorkItem } from "@/domain/local-state";
import { resolveItemReference } from "@/domain/agents/item-references";

function synced(
  _id: string,
  values: Pick<
    LocalWorkItem,
    "source" | "sourceConnectionId" | "sourceExternalId" | "sourceUrl"
  > &
    Partial<LocalWorkItem>,
): LocalWorkItem {
  return {
    _id,
    title: _id,
    status: "active",
    sourceId: values.sourceUrl,
    sourceConnectionLabel: values.sourceConnectionId,
    ...values,
  } as LocalWorkItem;
}

const github = (id: string, repository: string, number: number) =>
  synced(id, {
    source: "github",
    sourceConnectionId: "gh",
    sourceExternalId: `${repository}#${number}`,
    sourceUrl: `https://github.com/${repository}/issues/${number}`,
  });

describe("an agent's item reference", () => {
  it("prefers Ajour's id to a reference with the same text", () => {
    const items = [
      github("12", "acme/api", 3),
      synced("other", {
        source: "azure_devops",
        sourceConnectionId: "ado",
        sourceExternalId: "12",
        sourceUrl: "https://dev.azure.com/o/p/_workitems/edit/12",
      }),
    ];

    expect(resolveItemReference(items, { item: "12" })).toMatchObject({
      kind: "found",
      item: { _id: "12" },
    });
  });

  it("guesses an unknown issue's address from its repository's issues, encoding its parts", () => {
    const items = [github("a", "acme/api", 7), github("b", "acme/web", 1)];

    expect(resolveItemReference(items, { item: "acme/web#40" })).toEqual({
      kind: "refresh",
      refresh: {
        pluginId: "github",
        connectionId: "gh",
        label: "gh",
        sourceId: "https://github.com/acme/web/issues/40",
        externalId: "acme/web#40",
      },
    });
  });

  it("falls back to the reference itself when no item's source id is an address", () => {
    const items = [
      synced("a", {
        source: "jira",
        sourceConnectionId: "jira",
        sourceExternalId: "PAY-12",
        sourceUrl: "https://acme.atlassian.net/browse/PAY-12",
        sourceId: "10023",
      }),
    ];

    expect(resolveItemReference(items, { item: "PAY-13" })).toMatchObject({
      kind: "refresh",
      refresh: { sourceId: "PAY-13", externalId: "PAY-13" },
    });
  });

  it("reads no reference out of a URL on another host", () => {
    const items = [github("a", "acme/api", 7)];

    expect(
      resolveItemReference(items, {
        item: "https://github.example.com/acme/api/issues/9",
      }),
    ).toMatchObject({ kind: "refused" });
  });

  it("asks which connection when two hold items as close to the reference", () => {
    const items = [
      github("a", "acme/api", 7),
      { ...github("b", "acme/api", 8), sourceConnectionId: "gh-2" },
    ];

    expect(resolveItemReference(items, { item: "acme/api#9" })).toEqual({
      kind: "refused",
      reason: expect.stringMatching(/several connections could hold it/),
    });
  });

  it("refuses text that is neither an id nor a reference", () => {
    expect(
      resolveItemReference([github("a", "acme/api", 7)], {
        item: "http://%zz",
      }),
    ).toMatchObject({ kind: "refused" });
  });
});
