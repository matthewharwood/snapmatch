import { expect, test } from "bun:test";

import { GameProgressSchema, SETTINGS_DEFAULT } from "./index";

test("settings have safe local defaults", () => {
  expect(SETTINGS_DEFAULT).toEqual({
    id: "settings",
    theme: "system",
    reducedMotion: false,
    soundEnabled: true,
  });
});

test("game progress validates identifiers and fills defaults", () => {
  expect(GameProgressSchema.parse({ id: "primary" })).toEqual({
    id: "primary",
    score: 0,
    round: 1,
    completed: false,
  });
  expect(GameProgressSchema.safeParse({ id: "", score: -1 }).success).toBe(false);
});
