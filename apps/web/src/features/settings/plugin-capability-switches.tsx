import {
  isCapabilitySwitchedOn,
  pluginHasCapability,
  pluginHasSwitchableCapabilities,
  pluginSwitchableCapabilities,
  pluginSyncsNotes,
  switchableCapabilityLabels,
  type PluginOverviewGroup,
  type SwitchableCapability,
} from "@ajour/shared";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Switch } from "@/components/ui/switch";

const capabilityDescriptions: Record<SwitchableCapability, string> = {
  handoff: "Start coding threads for items and keep their state.",
  connector: "Sync items into your backlog and write settles back.",
  codeHost: "List the pull requests you wrote or were asked to review.",
  calendar: "Suggest your calendar's meetings as time entries.",
  team: "Keep shared projects and tasks in step with your team.",
  projectSource:
    "Bring your projects, tasks and budgets from the system that holds them.",
  timeSync:
    "Keep a live copy of your time entries there, both ways. Notes stay in Ajour.",
};

/**
 * What a capability's switch says. A time sync that syncs notes sends them
 * only from a connection whose Send notes is on (#1101).
 */
function capabilityDescription(
  group: PluginOverviewGroup,
  capability: SwitchableCapability,
) {
  return capability === "timeSync" && pluginSyncsNotes(group.plugin)
    ? "Keep a live copy of your time entries there, both ways. Notes follow each connection's Send notes switch."
    : capabilityDescriptions[capability];
}

/**
 * The Capabilities section of a plugin that declares more than one of a
 * backlog capability, a code host, a calendar, a team, a project source and
 * a time sync: one switch each, under the plugin's own switch. Turning one
 * off pauses it and keeps its connections and data. Time entries starts off,
 * and the API checks each connection before it turns on.
 */
export function PluginCapabilitySwitches({
  group,
  title,
  disabled,
  onChange,
}: {
  group: PluginOverviewGroup;
  title: string;
  disabled: boolean;
  onChange: (capability: SwitchableCapability, enabled: boolean) => void;
}) {
  if (!pluginHasSwitchableCapabilities(group.plugin)) {
    return null;
  }

  return (
    <section className="settings-section">
      <div>
        <h2 className="settings-section-title">Capabilities</h2>
        <p className="settings-section-desc mt-1">
          Turn each part on or off. Its connections and imported data stay.
        </p>
      </div>
      <AppPanel>
        {pluginSwitchableCapabilities(group.plugin).map((capability) => {
          const on = isCapabilitySwitchedOn(group, capability);
          const label = switchableCapabilityLabels[capability];
          return (
            <SettingRow
              key={capability}
              label={label}
              description={capabilityDescription(group, capability)}
            >
              <Switch
                checked={on}
                disabled={disabled || !group.enabled}
                aria-label={`${on ? "Deactivate" : "Activate"} ${label.toLowerCase()} for ${title}`}
                onCheckedChange={(enabled) => onChange(capability, enabled)}
              />
            </SettingRow>
          );
        })}
      </AppPanel>
    </section>
  );
}
