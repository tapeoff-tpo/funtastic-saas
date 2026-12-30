const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * Returns the exact UTC Date corresponding to 00:00:00.000 Asia/Seoul (KST)
 * for the KST calendar day of `now`, regardless of server/process timezone.
 */
export function getKstStartOfDay(now: Date = new Date()): Date {
  const kstMillis = now.getTime() + KST_OFFSET_MS
  const kstDate = new Date(kstMillis)
  const startOfKstDayUtcMs =
    Date.UTC(kstDate.getUTCFullYear(), kstDate.getUTCMonth(), kstDate.getUTCDate()) - KST_OFFSET_MS
  return new Date(startOfKstDayUtcMs)
}
