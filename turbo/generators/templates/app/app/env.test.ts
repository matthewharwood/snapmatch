import { describe, expect, test } from "bun:test";

import { FirebaseEnvironmentSchema } from "./env";

const enabledEnvironment = {
  enabled: true,
  useEmulators: false,
  domainSyncEnabled: false,
  apiKey: "AIza-test-key",
  authDomain: "snapmatch.example.test",
  projectId: "snapmatch-test",
  storageBucket: "snapmatch-test.firebasestorage.app",
  messagingSenderId: "123456789",
  appId: "1:123456789:web:test",
};

describe("FirebaseEnvironmentSchema", () => {
  test("keeps domain synchronization off when Firebase is disabled", () => {
    expect(
      FirebaseEnvironmentSchema.safeParse({
        enabled: false,
        useEmulators: false,
        domainSyncEnabled: false,
      }).success,
    ).toBe(true);
    expect(
      FirebaseEnvironmentSchema.safeParse({
        enabled: false,
        useEmulators: false,
        domainSyncEnabled: true,
      }).success,
    ).toBe(false);
  });

  test("accepts a complete production client configuration", () => {
    expect(FirebaseEnvironmentSchema.safeParse(enabledEnvironment).success).toBe(true);
  });

  test("requires every enabled Firebase identifier", () => {
    for (const field of [
      "apiKey",
      "authDomain",
      "projectId",
      "storageBucket",
      "messagingSenderId",
      "appId",
    ]) {
      const candidate = { ...enabledEnvironment, [field]: undefined };
      expect(FirebaseEnvironmentSchema.safeParse(candidate).success).toBe(false);
    }
  });

  test("refuses emulator routing through a production project ID", () => {
    expect(
      FirebaseEnvironmentSchema.safeParse({ ...enabledEnvironment, useEmulators: true }).success,
    ).toBe(false);
    expect(
      FirebaseEnvironmentSchema.safeParse({
        ...enabledEnvironment,
        useEmulators: true,
        domainSyncEnabled: true,
        projectId: "demo-snapmatch",
      }).success,
    ).toBe(true);
  });

  test("rejects malformed public identifiers", () => {
    expect(
      FirebaseEnvironmentSchema.safeParse({ ...enabledEnvironment, apiKey: "not-a-key" }).success,
    ).toBe(false);
    expect(
      FirebaseEnvironmentSchema.safeParse({ ...enabledEnvironment, projectId: "Bad_Project" })
        .success,
    ).toBe(false);
    expect(
      FirebaseEnvironmentSchema.safeParse({
        ...enabledEnvironment,
        messagingSenderId: "not-numeric",
      }).success,
    ).toBe(false);
  });
});
