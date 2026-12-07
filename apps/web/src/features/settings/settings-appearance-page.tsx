import {
  RiComputerLine as Monitor,
  RiMoonLine as Moon,
  RiSunLine as Sun,
} from "@remixicon/react";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ThemeMode } from "@/domain/local-state";
import { useUserPreferences } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import {
  updateSidebarLayout,
  useSidebarLayout,
  type SidebarDensity,
  type SidebarGrouping,
} from "@/lib/sidebar-layout";
import { getThemeModeLabel, useResolvedTheme } from "@/lib/use-theme";

const THEME_OPTIONS: Array<{ value: ThemeMode; icon: typeof Sun }> = [
  { value: "system", icon: Monitor },
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
];

/** Settings > Appearance: how Ajour looks on this device. */
export function SettingsAppearancePage() {
  const sidebarLayout = useSidebarLayout();
  const preferences = useUserPreferences();
  const resolvedTheme = useResolvedTheme();

  return (
    <div className="settings-sections settings-measure">
      <section className="settings-section">
        {/* The heading and the control say it all: no introduction, and a
            description only where it adds the resolved mode (council round
            10). */}
        <h2 className="settings-section-title">Theme</h2>

        <AppPanel>
          <SettingRow
            label="Color mode"
            description={
              preferences.themeMode === "system"
                ? `Currently using ${resolvedTheme} mode based on system preference.`
                : undefined
            }
          >
            <ToggleGroup
              aria-label="Theme"
              variant="outline"
              value={[preferences.themeMode]}
              onValueChange={(next) => {
                const mode = next[0] as ThemeMode | undefined;
                if (mode) localStore.setUserPreferences({ themeMode: mode });
              }}
            >
              {THEME_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <ToggleGroupItem key={option.value} value={option.value}>
                    <Icon data-icon="inline-start" />
                    {getThemeModeLabel(option.value)}
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
          </SettingRow>
        </AppPanel>
      </section>

      {/* The narrow view has no sidebar to set up. */}
      <section className="settings-section narrow:hidden">
        <h2 className="settings-section-title">Sidebar</h2>
        <p className="settings-section-desc">
          How items in the sidebar look on this device.
        </p>

        <AppPanel>
          <SettingRow
            label="Density"
            description="Two lines, or one line in a narrower sidebar."
          >
            <ToggleGroup
              aria-label="Sidebar density"
              variant="outline"
              value={[sidebarLayout.density]}
              onValueChange={(next) => {
                const density = next[0] as SidebarDensity | undefined;
                if (density) updateSidebarLayout({ density });
              }}
            >
              <ToggleGroupItem value="comfortable">Comfortable</ToggleGroupItem>
              <ToggleGroupItem value="compact">Compact</ToggleGroupItem>
            </ToggleGroup>
          </SettingRow>
          {/* Here only, with no menu entry, shortcut or sidebar control: one
              list in the Backlog's order stays the way the sidebar reads. */}
          <SettingRow
            label="Grouping"
            description="One list in the Backlog's order, or a section per project."
          >
            <ToggleGroup
              aria-label="Sidebar grouping"
              variant="outline"
              value={[sidebarLayout.grouping]}
              onValueChange={(next) => {
                const grouping = next[0] as SidebarGrouping | undefined;
                if (grouping) updateSidebarLayout({ grouping });
              }}
            >
              <ToggleGroupItem value="list">One list</ToggleGroupItem>
              <ToggleGroupItem value="project">By project</ToggleGroupItem>
            </ToggleGroup>
          </SettingRow>
        </AppPanel>
      </section>
    </div>
  );
}
