import type { StorybookConfig } from "@storybook/react-vite";
import type { PluginOption } from "vite";

const appOnlyPluginPrefixes = [
  "tanstack-react-start:",
  "tanstack-start-core:",
  "tanstack-start:",
  "tanstack:router-",
  "tanstack-router:",
];

function getPluginName(plugin: PluginOption): string | undefined {
  if (!plugin || typeof plugin !== "object" || Array.isArray(plugin)) {
    return undefined;
  }
  const name = "name" in plugin ? plugin.name : undefined;
  return typeof name === "string" ? name : undefined;
}

function withoutAppOnlyPlugins(plugins: PluginOption[]): PluginOption[] {
  return plugins.flatMap((plugin) => {
    if (Array.isArray(plugin)) return withoutAppOnlyPlugins(plugin);
    const name = getPluginName(plugin);
    if (name && appOnlyPluginPrefixes.some((prefix) => name.startsWith(prefix))) {
      return [];
    }
    return [plugin];
  });
}

const config: StorybookConfig = {
  framework: { name: "@storybook/react-vite", options: {} },

  // Co-located stories — glob walks the components tree only (Pillar 1).
  stories: ["../app/components/**/*.stories.@(ts|tsx)"],

  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],

  async viteFinal(viteConfig) {
    // The Vite builder has already loaded vite.config.ts. Keep its shared
    // Tailwind and tsconfig-path plugins exactly once, but remove the app-only
    // TanStack Start family before Storybook adds its own preview entry.
    return {
      ...viteConfig,
      plugins: withoutAppOnlyPlugins(viteConfig.plugins ?? []),
    };
  },
};

export default config;
