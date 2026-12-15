/**
 * The identity the relay acts as.
 *
 * The person should not have to look up and paste two Feishu identifiers: signing in
 * through the `@deepseek-ai/dsh-feishu` plugin already establishes exactly one user,
 * and `lark-cli auth status --json` reports it. These tests pin the parsing rules, so
 * a change in the CLI's output shape fails here instead of making the relay silently
 * refuse every message.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createIdentityGate, createSignInWatcher, describeIdentity, evaluateIdentity, parseAuthStatus } from '../src/identity.js'

const STATUS = {
  appId: 'cli_x',
  brand: 'feishu',
  identities: {
    bot: { status: 'ready', available: true },
    user: { status: 'ready', available: true, openId: 'ou_example', userName: '示例用户', tokenStatus: 'valid' },
  },
  identity: 'user',
}

test('a signed-in user with a ready bot resolves to the owner', () => {
  assert.deepEqual(parseAuthStatus(STATUS), { openId: 'ou_example', userName: '示例用户', appId: 'cli_x' })
})

test('a missing user reports sign-in as the next step', () => {
  const out = parseAuthStatus({ identities: { bot: { status: 'ready' }, user: { status: 'signed-out' } } })
  assert.equal(out.openId, undefined)
  assert.match(out.reason, /sign|登录/)
})

test('an unconfigured app reports the app link as the next step', () => {
  const out = parseAuthStatus({ identities: { bot: { status: 'unconfigured' }, user: { status: 'unconfigured' } } })
  assert.equal(out.openId, undefined)
  assert.match(out.reason, /app|应用/)
})

test('a bot that is not ready is refused even when the user signed in', () => {
  // Without the bot identity the relay cannot send anything, so it must not claim to
  // be ready just because the person is signed in.
  const out = parseAuthStatus({ ...STATUS, identities: { ...STATUS.identities, bot: { status: 'signed-out' } } })
  assert.equal(out.openId, undefined)
  assert.match(out.reason, /bot|机器人/)
})

test('an open id that is not an open id is refused', () => {
  const out = parseAuthStatus({ ...STATUS, identities: { ...STATUS.identities, user: { status: 'ready', openId: 'oc_wrong' } } })
  assert.equal(out.openId, undefined)
  assert.match(out.reason, /open id|open_id/i)
})

test('unparseable output is a reason, not a throw', () => {
  assert.equal(parseAuthStatus(undefined).openId, undefined)
  assert.equal(parseAuthStatus('nonsense').openId, undefined)
})

test('describeIdentity names who may operate, for the log', () => {
  // Placeholder values only: a real account's name and open id must not be shipped.
  assert.equal(describeIdentity({ openId: 'ou_example', userName: '示例用户' }), '示例用户 (ou_exam…)')
  assert.equal(describeIdentity({ openId: 'ou_example' }), 'ou_exam…')
})

const signedIn = (openId, appId = 'cli_x') => ({ openId, userName: 'name', appId })

test('the same sign-in is kept, including a token refresh that changes nothing else', () => {
  assert.equal(evaluateIdentity({ previous: signedIn('ou_a'), next: signedIn('ou_a') }), undefined)
})

test('a different user replaces the owner and names the change', () => {
  // The relay acts for whoever is signed in; a stale owner would drop every message
  // from the new user and keep sending to the old one.
  const change = evaluateIdentity({ previous: signedIn('ou_a'), next: signedIn('ou_b') })
  assert.equal(change.kind, 'account')
  assert.equal(change.owner.openId, 'ou_b')
  assert.equal(change.from.openId, 'ou_a')
})

test('a different app replaces the owner and restarts the channel', () => {
  // Re-linking the app runs `config init --new`, so the running consumer holds the
  // previous app's credentials.
  const change = evaluateIdentity({ previous: signedIn('ou_a', 'cli_x'), next: signedIn('ou_a', 'cli_y') })
  assert.equal(change.kind, 'app')
  assert.equal(change.owner.appId, 'cli_y')
})

test('a new app with a new user reports both, so the log names each', () => {
  const change = evaluateIdentity({ previous: signedIn('ou_a', 'cli_x'), next: signedIn('ou_b', 'cli_y') })
  assert.equal(change.kind, 'app-and-account')
})

test('losing the sign-in is an event, not a silent no-op', () => {
  const change = evaluateIdentity({ previous: signedIn('ou_a'), next: { reason: '还没有登录飞书（signed-out）：…' } })
  assert.equal(change.kind, 'signed-out')
  assert.match(change.reason, /登录/)
})

test('staying signed out reports nothing new, so the log is not repeated', () => {
  assert.equal(evaluateIdentity({ previous: undefined, next: { reason: '还没有登录飞书（signed-out）：…' } }), undefined)
})

test('signing back in after a loss is reported as a change', () => {
  const change = evaluateIdentity({ previous: undefined, next: signedIn('ou_a') })
  assert.equal(change.kind, 'account')
})

function watcherWith(readings) {
  let index = 0
  const changes = []
  const losses = []
  const watcher = createSignInWatcher({
    readOwner: async () => readings[Math.min(index++, readings.length - 1)],
    onChange: (change) => changes.push(change),
    onLost: (change) => losses.push(change),
    timers: { set: () => 1, clear: () => {} },
  })
  return { watcher, changes, losses, next: () => { index = Math.min(index, readings.length - 1) } }
}

test('the watcher seeds from startup and stays quiet while nothing changes', async () => {
  const { watcher, changes, losses } = watcherWith([signedIn('ou_a')])
  watcher.seed(signedIn('ou_a'))
  assert.equal(await watcher.tick(), undefined)
  assert.deepEqual(changes, [])
  assert.deepEqual(losses, [])
})

test('the watcher reports a new user once, then adopts it', async () => {
  const readings = [signedIn('ou_b'), signedIn('ou_b')]
  let index = 0
  const changes = []
  const watcher = createSignInWatcher({
    readOwner: async () => readings[Math.min(index++, readings.length - 1)],
    onChange: (change) => changes.push(change),
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  await watcher.tick()
  await watcher.tick()
  assert.equal(changes.length, 1)
  assert.equal(watcher.current.openId, 'ou_b')
})

test('the watcher reports a lost sign-in once and keeps the state', async () => {
  const lost = { reason: '还没有登录飞书（signed-out）：…' }
  let index = 0
  const readings = [lost, lost]
  const losses = []
  const watcher = createSignInWatcher({
    readOwner: async () => readings[Math.min(index++, readings.length - 1)],
    onLost: (change) => losses.push(change),
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  await watcher.tick()
  await watcher.tick()
  assert.equal(losses.length, 1)
  assert.equal(watcher.current, undefined)
})

test('a read failure is treated as lost sign-in, so the channel stops rather than acts for nobody', async () => {
  const losses = []
  const watcher = createSignInWatcher({
    readOwner: async () => { throw new Error('lark-cli exited 1') },
    onLost: (change) => losses.push(change),
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  const change = await watcher.tick()
  assert.equal(change.kind, 'signed-out')
  assert.equal(losses.length, 1)
})

test('start is idempotent and stop clears the timer', () => {
  let set = 0
  let cleared = 0
  const watcher = createSignInWatcher({
    readOwner: async () => signedIn('ou_a'),
    timers: { set: () => { set += 1; return 7 }, clear: () => { cleared += 1 } },
  })
  watcher.start()
  watcher.start()
  assert.equal(set, 1)
  watcher.stop()
  watcher.stop()
  assert.equal(cleared, 1)
})

test('gate 初始等待、设置 owner 后 resolve，登出后立即 reject，重新登录后恢复', async () => {
  const gate = createIdentityGate()
  let settled
  const pending = gate.wait().then((owner) => { settled = owner })
  gate.setOwner(signedIn('ou_a'))
  await pending
  assert.equal(settled.openId, 'ou_a')
  gate.setUnavailable('signed out')
  await assert.rejects(() => gate.wait(), /signed out/)
  gate.setOwner(signedIn('ou_b'))
  assert.equal((await gate.wait()).openId, 'ou_b')
})

test('watcher 的 onChange 抛错不会让 tick reject', async () => {
  const watcher = createSignInWatcher({
    readOwner: async () => signedIn('ou_b'),
    onChange: () => { throw new Error('boom') },
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  const out = await watcher.tick()
  assert.equal(out.kind, 'error')
})

test('watcher 回调抛错后回滚状态，下一次 tick 会重试同一变更', async () => {
  const readings = [signedIn('ou_b'), signedIn('ou_b')]
  let index = 0
  let calls = 0
  const watcher = createSignInWatcher({
    readOwner: async () => readings[Math.min(index++, readings.length - 1)],
    onChange: () => {
      calls += 1
      if (calls === 1) throw new Error('boom')
    },
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  assert.equal((await watcher.tick()).kind, 'error')
  const second = await watcher.tick()
  assert.equal(second.kind, 'account')
  assert.equal(calls, 2)
  assert.equal(watcher.current.openId, 'ou_b')
})
