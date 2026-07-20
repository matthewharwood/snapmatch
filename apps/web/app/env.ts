import { createEnv } from "@t3-oss/env-core";
import * as z from "zod";

export const FirebaseEnvironmentSchema = z
  .discriminatedUnion("enabled", [
    z.object({
      enabled: z.literal(false),
      useEmulators: z.boolean(),
      domainSyncEnabled: z.literal(false),
    }),
    z.object({
      enabled: z.literal(true),
      useEmulators: z.boolean(),
      domainSyncEnabled: z.boolean(),
      apiKey: z.string().startsWith("AIza"),
      authDomain: z.string().min(1),
      projectId: z.string().regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/),
      storageBucket: z.string().min(1),
      messagingSenderId: z.string().regex(/^\d+$/),
      appId: z.string().min(1),
      measurementId: z
        .string()
        .regex(/^G-[A-Z0-9]+$/)
        .optional(),
    }),
  ])
  .superRefine((value, context) => {
    if (value.enabled && value.useEmulators && !value.projectId.startsWith("demo-")) {
      context.addIssue({
        code: "custom",
        message: "Firebase emulators require a demo-* project ID to prevent production fallback",
        path: ["projectId"],
      });
    }
  });

const runtimeEnv: Record<string, string | undefined> = {
  ...(typeof process !== "undefined" ? process.env : {}),
  ...(typeof import.meta !== "undefined" ? import.meta.env : {}),
};

export const env = createEnv({
  clientPrefix: "VITE_",
  client: {
    VITE_GAME_TITLE: z.string().min(1),
    VITE_API_BASE: z.url().optional(),

    VITE_SITE_URL: z
      .url()
      .refine((u) => u.endsWith("/"), { message: "VITE_SITE_URL must end with '/'" }),
    VITE_SITE_DESCRIPTION: z.string().min(40).max(300),
    VITE_OG_IMAGE: z.string().min(1).default("/og-card.svg"),
    VITE_AUTHOR_NAME: z.string().min(1).optional(),
    VITE_AUTHOR_URL: z.url().optional(),
    VITE_TWITTER_HANDLE: z
      .string()
      .regex(/^@\w{1,15}$/, "VITE_TWITTER_HANDLE must look like @handle")
      .optional(),
    VITE_FIREBASE_ENABLED: z.stringbool().default(false),
    VITE_FIREBASE_USE_EMULATORS: z.stringbool().default(false),
    VITE_FIREBASE_DOMAIN_SYNC_ENABLED: z.stringbool().default(false),
    VITE_FIREBASE_API_KEY: z.string().min(1).optional(),
    VITE_FIREBASE_AUTH_DOMAIN: z.string().min(1).optional(),
    VITE_FIREBASE_PROJECT_ID: z.string().min(1).optional(),
    VITE_FIREBASE_STORAGE_BUCKET: z.string().min(1).optional(),
    VITE_FIREBASE_MESSAGING_SENDER_ID: z.string().min(1).optional(),
    VITE_FIREBASE_APP_ID: z.string().min(1).optional(),
    VITE_FIREBASE_MEASUREMENT_ID: z.string().min(1).optional(),
  },
  server: {},
  runtimeEnv,
  emptyStringAsUndefined: true,
});

export const firebaseEnv = FirebaseEnvironmentSchema.parse({
  enabled: env.VITE_FIREBASE_ENABLED,
  useEmulators: env.VITE_FIREBASE_USE_EMULATORS,
  domainSyncEnabled: env.VITE_FIREBASE_DOMAIN_SYNC_ENABLED,
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID,
});
