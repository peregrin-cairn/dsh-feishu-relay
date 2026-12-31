/**
 * Timeout policy read from the plugin's live settings.
 *
 * Every function reads `settings` on each call so a volatile field saved from
 * the Plugins page takes effect without rebuilding the relay.
 */
export function relayTiming(settings) {
  const fallbackDelayMs = () => Math.max(0, Number(settings.fallbackDelayMs) || 0)
  const nativeHardCapMs = () => Math.max(fallbackDelayMs(), Number(settings.nativeTimeoutMs) || 1_800_000)
  const approvalTimeoutMs = () => Number(settings.approvalTimeoutMs) || 600_000
  const sweepAgeMs = () => Math.max(Number(settings.maxPendingAgeMs) || 900_000, approvalTimeoutMs() + 60_000)
  return { fallbackDelayMs, nativeHardCapMs, approvalTimeoutMs, sweepAgeMs }
}
