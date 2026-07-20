import * as z from "zod";

import {
  AvatarIdSchema,
  CatalogVersionSchema,
  PromptIdSchema,
  ResolvedTimestampSchema,
  StageIdSchema,
} from "./primitives";

export const ContentHashSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .brand<"ContentHash">();
export type ContentHash = z.infer<typeof ContentHashSchema>;

export const AssetReferenceSchema = z
  .object({
    path: z.string().min(1).max(512),
    contentHash: ContentHashSchema,
  })
  .strict();
export type AssetReference = z.infer<typeof AssetReferenceSchema>;

export const AvatarSchema = z
  .object({
    id: AvatarIdSchema,
    version: z.int().min(1),
    displayName: z.string().min(1).max(64),
    description: z.string().min(1).max(280),
    portraitAsset: AssetReferenceSchema,
    fullBodyAsset: AssetReferenceSchema,
    staticAsset: AssetReferenceSchema,
    enabled: z.boolean(),
    sortOrder: z.int().min(0),
    accessibilityLabel: z.string().min(1).max(160),
    animationMetadata: z
      .object({ manifestPath: z.string().min(1).max(512) })
      .strict()
      .nullable(),
    voiceMetadata: z
      .object({ voiceStyle: z.string().min(1).max(80) })
      .strict()
      .nullable(),
  })
  .strict();
export type Avatar = z.infer<typeof AvatarSchema>;

export const StageSchema = z
  .object({
    id: StageIdSchema,
    version: z.int().min(1),
    displayName: z.string().min(1).max(64),
    description: z.string().min(1).max(280),
    sceneAsset: AssetReferenceSchema,
    backgroundAsset: AssetReferenceSchema,
    enabled: z.boolean(),
    accessibilityLabel: z.string().min(1).max(160),
  })
  .strict();
export type Stage = z.infer<typeof StageSchema>;

export const PromptSchema = z
  .object({
    id: PromptIdSchema,
    version: z.int().min(1),
    locale: z.literal("en-US"),
    text: z.string().min(1).max(280),
    category: z.literal("playful-roast"),
    target: z.literal("opponent"),
    safetyTier: z.enum(["all-ages", "teen"]),
    enabled: z.boolean(),
    moderationNotes: z.string().max(500),
    moderationTags: z.array(z.string().min(1).max(48)).max(16),
    createdAt: ResolvedTimestampSchema,
    publishedAt: ResolvedTimestampSchema,
  })
  .strict();
export type Prompt = z.infer<typeof PromptSchema>;

export const AvatarSnapshotSchema = AvatarSchema.pick({
  id: true,
  version: true,
  displayName: true,
  description: true,
  portraitAsset: true,
  fullBodyAsset: true,
  staticAsset: true,
  accessibilityLabel: true,
});
export type AvatarSnapshot = z.infer<typeof AvatarSnapshotSchema>;

export const StageSnapshotSchema = StageSchema.pick({
  id: true,
  version: true,
  displayName: true,
  description: true,
  sceneAsset: true,
  backgroundAsset: true,
  accessibilityLabel: true,
});
export type StageSnapshot = z.infer<typeof StageSnapshotSchema>;

export const PromptSnapshotSchema = PromptSchema.pick({
  id: true,
  version: true,
  locale: true,
  text: true,
  category: true,
  target: true,
  safetyTier: true,
  moderationTags: true,
});
export type PromptSnapshot = z.infer<typeof PromptSnapshotSchema>;

export const CatalogFixtureSchema = z
  .object({
    version: CatalogVersionSchema,
    avatars: z.array(AvatarSchema).length(2),
    stages: z.array(StageSchema).length(1),
    prompts: z.array(PromptSchema).length(1),
  })
  .strict()
  .superRefine((catalog, context) => {
    if (!catalog.avatars.every((avatar) => avatar.enabled)) {
      context.addIssue({
        code: "custom",
        message: "Both MVP avatars must be enabled",
        path: ["avatars"],
      });
    }
    if (catalog.avatars[0]?.id === catalog.avatars[1]?.id) {
      context.addIssue({
        code: "custom",
        message: "MVP avatars must have distinct IDs",
        path: ["avatars"],
      });
    }
    if (!catalog.stages[0]?.enabled) {
      context.addIssue({
        code: "custom",
        message: "The MVP stage must be enabled",
        path: ["stages", 0, "enabled"],
      });
    }
    if (!catalog.prompts[0]?.enabled) {
      context.addIssue({
        code: "custom",
        message: "The MVP prompt must be enabled",
        path: ["prompts", 0, "enabled"],
      });
    }
  });
export type CatalogFixture = z.infer<typeof CatalogFixtureSchema>;

const FIRST_ASSET_HASH = "1111111111111111111111111111111111111111111111111111111111111111";
const SECOND_ASSET_HASH = "2222222222222222222222222222222222222222222222222222222222222222";
const THIRD_ASSET_HASH = "3333333333333333333333333333333333333333333333333333333333333333";

const SEED_TIME = { state: "resolved", epochMilliseconds: 0 } as const;

export const MVP_CATALOG_FIXTURE: CatalogFixture = CatalogFixtureSchema.parse({
  version: 1,
  avatars: [
    {
      id: "snap-king",
      version: 1,
      displayName: "Snap King",
      description: "A confident first-slice performer with a regal silhouette.",
      portraitAsset: {
        path: "/catalog/avatars/snap-king/portrait.webp",
        contentHash: FIRST_ASSET_HASH,
      },
      fullBodyAsset: {
        path: "/catalog/avatars/snap-king/full-body.webp",
        contentHash: SECOND_ASSET_HASH,
      },
      staticAsset: {
        path: "/catalog/avatars/snap-king/static.webp",
        contentHash: THIRD_ASSET_HASH,
      },
      enabled: true,
      sortOrder: 0,
      accessibilityLabel: "Snap King standing in a confident pose",
      animationMetadata: null,
      voiceMetadata: null,
    },
    {
      id: "comeback-queen",
      version: 1,
      displayName: "Comeback Queen",
      description: "A sharp first-slice performer built for the return shot.",
      portraitAsset: {
        path: "/catalog/avatars/comeback-queen/portrait.webp",
        contentHash: SECOND_ASSET_HASH,
      },
      fullBodyAsset: {
        path: "/catalog/avatars/comeback-queen/full-body.webp",
        contentHash: THIRD_ASSET_HASH,
      },
      staticAsset: {
        path: "/catalog/avatars/comeback-queen/static.webp",
        contentHash: FIRST_ASSET_HASH,
      },
      enabled: true,
      sortOrder: 1,
      accessibilityLabel: "Comeback Queen ready to answer a challenge",
      animationMetadata: null,
      voiceMetadata: null,
    },
  ],
  stages: [
    {
      id: "barbershop",
      version: 1,
      displayName: "The Barbershop",
      description: "A close crowd surrounds the center performance lane.",
      sceneAsset: {
        path: "/catalog/stages/barbershop/scene.webp",
        contentHash: THIRD_ASSET_HASH,
      },
      backgroundAsset: {
        path: "/catalog/stages/barbershop/background.webp",
        contentHash: FIRST_ASSET_HASH,
      },
      enabled: true,
      accessibilityLabel: "A lively neighborhood barbershop stage",
    },
  ],
  prompts: [
    {
      id: "zombie-apocalypse",
      version: 1,
      locale: "en-US",
      text: "What would this player be hilariously useless at during a zombie apocalypse?",
      category: "playful-roast",
      target: "opponent",
      safetyTier: "teen",
      enabled: true,
      moderationNotes: "Keep responses playful and about fictional incompetence.",
      moderationTags: ["fictional", "zombies", "playful-roast"],
      createdAt: SEED_TIME,
      publishedAt: SEED_TIME,
    },
  ],
});
