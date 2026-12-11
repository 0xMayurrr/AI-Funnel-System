export function computeRetryBackoffMinutes(attempts: number, maxAttempts: number): { willRetry: boolean; delayMinutes: number } {
  const willRetry = attempts < maxAttempts
  const delayMinutes = Math.min(60, 2 ** Math.min(Math.max(1, attempts), 6))
  return { willRetry, delayMinutes }
}
