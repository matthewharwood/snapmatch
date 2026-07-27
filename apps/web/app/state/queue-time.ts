export function elapsedQueueSeconds(
  createdAtEpochMilliseconds: number | null,
  nowEpochMilliseconds: number | null,
): number {
  if (createdAtEpochMilliseconds === null || nowEpochMilliseconds === null) return 0;
  return Math.max(0, Math.floor((nowEpochMilliseconds - createdAtEpochMilliseconds) / 1_000));
}
