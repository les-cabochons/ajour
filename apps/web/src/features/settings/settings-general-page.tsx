import { ApplicationUpdatesSettings } from "@/features/settings/application-updates-settings";
import { CliCommandSetting } from "@/features/settings/cli-command-setting";
import { KeepRunningSetting } from "@/features/settings/keep-running-setting";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Switch } from "@/components/ui/switch";
import { useUserPreferences } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";

/**
 * Settings > General: how the app itself behaves. Appearance and Time have
 * their own pages.
 */
export function SettingsGeneralPage() {
  const preferences = useUserPreferences();

  return (
    <div className="settings-sections settings-measure">
      <section className="settings-section">
        <h2 className="settings-section-title">Snoozing</h2>
        <p className="settings-section-desc">
          When snoozed items come back on this device.
        </p>

        <AppPanel>
          <SettingRow
            label="Changes end a snooze early"
            labelFor="changes-end-snooze"
            description="Return pull requests when someone asks you to act, and backlog items when their source state or priority changes."
          >
            <Switch
              id="changes-end-snooze"
              checked={preferences.changesEndSnoozeEarly === true}
              onCheckedChange={(checked) =>
                localStore.setUserPreferences({
                  changesEndSnoozeEarly: checked,
                })
              }
            />
          </SettingRow>
        </AppPanel>
      </section>

      <KeepRunningSetting />

      <CliCommandSetting />

      <ApplicationUpdatesSettings />
    </div>
  );
}
