export type DepositPeriod = { from: string; to: string }

const dateString = (date: Date) => date.toISOString().slice(0, 10)

export function defaultDepositPeriod(now = new Date()): DepositPeriod {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  const to = dateString(kst)
  kst.setUTCDate(kst.getUTCDate() - 6)
  return { from: dateString(kst), to }
}

export function isDepositPeriod(value: unknown): value is DepositPeriod {
  if (!value || typeof value !== 'object' || !('from' in value) || !('to' in value)) return false
  const validDay = (day: unknown) => {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
    const date = new Date(day + 'T00:00:00Z')
    return Number.isFinite(date.getTime()) && dateString(date) === day
  }
  return validDay(value.from) && validDay(value.to) && String(value.from) <= String(value.to)
}
