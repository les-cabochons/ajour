import { useEffect, useState } from "react";
import type {
  AgentBrowserMode,
  AgentCliId,
  ChatPermission,
} from "@ajour/shared/agent-runs";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { AgentInstructionsSetting } from "./agent-instructions-setting";
import { DeckClonesSetting } from "./deck-clones-setting";
import { DeckConsentsSetting } from "./deck-consents-setting";
import { ReviewBotSetting } from "./review-bot-setting";
import { ReviewPolicySetting } from "./review-policy-setting";
import { openAjourChrome, updateAgentRunnerSettings } from "@/lib/app-api";
import {
  OFFERED_PERMISSIONS,
  PERMISSION_MODES,
} from "@/domain/agents/chat-permission";
import {
  refreshAgentRunner,
  setAgentRunner,
  useAgentRunner,
} from "@/lib/agent-runner";

/**
 * Settings › Agents: which coding agent Ajour starts for plugin agent tasks
 * and Deck's questions, which browser it drives, the repositories Deck
 * may send to it, and the local clones its answers read. Each task's own settings sit on its plugin's
 * page, next to the connection settings of other plugins.
 */
export function SettingsAgentsPage() {
  return (
    <div className="settings-sections settings-measure">
      <AgentInstructionsSetting />
      <AgentRunnerSetting />
      <DeckConsentsSetting />
      <DeckClonesSetting />
      <ReviewBotSetting />
      <ReviewPolicySetting />
    </div>
  );
}

function AgentRunnerSetting() {
  const state = useAgentRunner();
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  // The overview loads once per page load, so a CLI or plugin installed since
  // then shows up when this page opens.
  useEffect(() => {
    void refreshAgentRunner();
  }, []);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unknown error");
    }
  };

  if (state.kind === "loading" || state.kind === "unavailable") return null;
  if (state.kind === "error")
    return <p className="text-sm text-destructive">{state.message}</p>;
  const { settings, clis } = state.overview;
  const cliOptions = clis
    .filter((cli) => cli.supported)
    .map((cli) => ({
      value: cli.id,
      label: cli.installed
        ? `${cli.label}${cli.version ? ` ${cli.version}` : ""}`
        : `${cli.label} (not installed)`,
      disabled: !cli.installed,
    }));

  const selectedCli = clis.find((cli) => cli.id === settings.cli);
  const noneInstalled = !cliOptions.some((option) => !option.disabled);
  const showInstallHint = noneInstalled || selectedCli?.installed === false;

  return (
    <>
      <section className="settings-section">
        <h2 className="settings-section-title">Agent</h2>
        <p className="settings-section-desc">
          Plugin tasks, such as entering your week in Workday, run in a coding
          agent you already have. Ajour starts it with its own instructions
          only, and gives it your Ajour data and a browser window.
        </p>
        <AppPanel>
          <SettingRow
            label="Agent"
            labelFor="agent-cli"
            description={
              selectedCli?.refusalReason ??
              (showInstallHint ? (
                <>
                  Install a supported agent such as{" "}
                  <a
                    href="https://claude.com/claude-code"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    Claude Code
                  </a>
                  {", "}
                  <a
                    href="https://developers.openai.com/codex/cli/"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    Codex
                  </a>
                  {" or "}
                  <a
                    href="https://opencode.ai"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    OpenCode
                  </a>
                  , then reopen this page.
                </>
              ) : undefined)
            }
            stacked
          >
            <OptionSelect<AgentCliId | "">
              id="agent-cli"
              value={settings.cli ?? ""}
              options={[{ value: "", label: "None" }, ...cliOptions]}
              onChange={(cli) =>
                void run(async () =>
                  setAgentRunner(
                    await updateAgentRunnerSettings({ cli: cli || null }),
                  ),
                )
              }
            />
          </SettingRow>
          <SettingRow
            label="Browser"
            labelFor="agent-browser"
            description={
              settings.browserMode === "my-chrome" ? (
                <>
                  The agent uses your whole Chrome profile, with every site you
                  are signed in to. It needs{" "}
                  <a
                    href="https://github.com/microsoft/playwright/tree/main/packages/extension#readme"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {"Playwright's Chrome extension"}
                  </a>
                  .
                </>
              ) : (
                "Ajour opens Chrome with its own profile and keeps the window open between answers, so you can sign in when the agent asks."
              )
            }
            stacked
          >
            <OptionSelect<AgentBrowserMode>
              id="agent-browser"
              value={settings.browserMode}
              options={[
                { value: "ajour-chrome", label: "Ajour's Chrome window" },
                { value: "my-chrome", label: "My Chrome" },
              ]}
              onChange={(browserMode) =>
                void run(async () =>
                  setAgentRunner(
                    await updateAgentRunnerSettings({ browserMode }),
                  ),
                )
              }
            />
          </SettingRow>
          {settings.browserMode === "ajour-chrome" ? (
            <SettingRow
              label="Sign in to your tools"
              description="Opens Ajour's Chrome window. Sign in to Outlook and the other tools your tasks read once: Ajour keeps those sign-ins in its own profile for later runs."
            >
              <Button
                size="sm"
                variant="outline"
                disabled={opening}
                onClick={() =>
                  void run(async () => {
                    setOpening(true);
                    try {
                      await openAjourChrome();
                    } finally {
                      setOpening(false);
                    }
                  })
                }
              >
                Open Ajour&apos;s Chrome
              </Button>
            </SettingRow>
          ) : null}
          <SettingRow
            label="Permissions"
            labelFor="agent-permission"
            description={`What a new chat's agent may do with Ajour's tools: ${PERMISSION_MODES[settings.permission].line} Each chat can change its own from the composer.`}
            stacked
          >
            <OptionSelect<ChatPermission>
              id="agent-permission"
              value={settings.permission}
              options={OFFERED_PERMISSIONS.map((value) => ({
                value,
                label: PERMISSION_MODES[value].label,
              }))}
              onChange={(permission) =>
                void run(async () =>
                  setAgentRunner(
                    await updateAgentRunnerSettings({ permission }),
                  ),
                )
              }
            />
          </SettingRow>
          <SettingRow
            label="Model"
            labelFor="agent-model"
            description="Leave empty to use the agent's default model."
          >
            <Input
              id="agent-model"
              defaultValue={settings.model}
              className="w-48"
              onBlur={(event) => {
                const model = event.target.value.trim();
                if (model !== settings.model) {
                  void run(async () =>
                    setAgentRunner(await updateAgentRunnerSettings({ model })),
                  );
                }
              }}
            />
          </SettingRow>
        </AppPanel>
      </section>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </>
  );
}
