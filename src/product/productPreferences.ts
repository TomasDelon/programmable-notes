import type {
  CorePluginSettings,
  PreviewPreferences,
} from '../plugins/coreRegistry';
import type { DesktopDisplay } from '../documents/context';
export interface ProductPreferences {
  mode: 'source' | 'preview';
  theme: 'light' | 'dark';
  corePlugins?: CorePluginSettings;
  previewPreferences?: PreviewPreferences;
}
export interface ProductPreferenceServices {
  initialPreferences?: ProductPreferences;
  writePreferences?(preferences: ProductPreferences): Promise<void>;
}
export const preferencesFromDisplay = (
  display: DesktopDisplay,
): ProductPreferences => ({
  mode: display.mode,
  theme: display.theme,
  corePlugins: {
    mathematics: display.corePlugins.math,
    react: display.corePlugins.react,
  },
  previewPreferences: { showComponentSource: display.showComponentSource },
});
export const displayFromPreferences = (
  preferences: ProductPreferences,
): DesktopDisplay => ({
  mode: preferences.mode,
  theme: preferences.theme,
  showComponentSource:
    preferences.previewPreferences?.showComponentSource === true,
  corePlugins: {
    math: preferences.corePlugins?.mathematics !== false,
    react: preferences.corePlugins?.react !== false,
  },
});
