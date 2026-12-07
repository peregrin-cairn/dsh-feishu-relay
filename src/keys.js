import { createHash } from 'node:crypto'

/** Feishu rejects idempotency keys longer than 50 characters. */
export const MAX_IDEMPOTENCY_KEY = 50

export function relayKey(prefix, value) {
  const digest = createHash('sha1').update(String(value)).digest('hex').slice(0, 24)
  return `${prefix}:${digest}`.slice(0, MAX_IDEMPOTENCY_KEY)
}
