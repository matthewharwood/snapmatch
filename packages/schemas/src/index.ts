import * as z from "zod";

export * from "./catalog";
export * from "./domain";
export * from "./primitives";
export * from "./protocol";
export * from "./reducer";

// Snapmatch's shared boundary schemas live in focused modules above. Keep
// device-only defaults beside the fully defaultable local shapes below.
export const SettingsSchema = z.object({
  id: z.literal("settings").default("settings"),
  theme: z.enum(["light", "dark", "system"]).default("system"),
  reducedMotion: z.boolean().default(false),
  soundEnabled: z.boolean().default(true),
});
export type Settings = z.infer<typeof SettingsSchema>;
export const SETTINGS_DEFAULT: Settings = SettingsSchema.parse({});

export const GameProgressSchema = z.object({
  id: z.string().min(1),
  score: z.int().min(0).default(0),
  round: z.int().min(1).default(1),
  completed: z.boolean().default(false),
});
export type GameProgress = z.infer<typeof GameProgressSchema>;
