import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.js'

class FakeChild {
  constructor(argv) {
    this.argv = argv
    this.handlers = { stdout: [], stderr: [] }
    this.terminated = 0
    this.stdout = { on: (_event, handler) => this.handlers.stdout.push(handler) }
    this.stderr = { on: (_event, handler) => this.handlers.stderr.push(handler) }
    this.done = new Promise((resolve) => { this.resolve = resolve })
  }

  emitOut(text) {
    for (const handler of this.handlers.stdout) handler(text)
  }

  finish(exitCode = 0) {
    this.resolve({ exitCode })
  }

  terminate() { this.terminated += 1 }
}

const AUTH_STATUS = JSON.stringify({
  appId: 'cli_x',
  identities: {
    bot: { status: 'ready' },
    user: { status: 'ready', openId: 'ou_owner', userName: '示例用户' },
  },
  identity: 'user',
})

const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)) }

test('卸载发生在登录态查询期间时，不再启动事件消费者', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-lifecycle-'))
  const spawned = []
  const effects = []
  const subprocess = {
    spawn: ({ argv }) => {
      const child = new FakeChild(argv)
      spawned.push(child)
      if (argv.includes('auth')) {
        queueMicrotask(() => child.emitOut(AUTH_STATUS))
      }
      return child
    },
  }
  const ctx = {
    logger: { info() {}, warn() {} },
    subprocess,
    sessionController: { list: async () => ({ items: [] }) },
    get: () => undefined,
    effect: (fn, label) => { effects.push({ label, cleanup: fn() }) },
    inject: () => {},
    on: () => {},
  }
  try {
    apply(ctx, { larkCli: process.execPath, stateDir: dir, cwd: dir })
    await flush()
    const auth = spawned.find(child => child.argv.includes('auth'))
    assert.ok(auth !== undefined, 'identity lookup was not started')
    const startup = effects.find(item => String(item.label).includes('event channel'))
    await startup.cleanup()
    auth.finish(0)
    await flush()
    assert.equal(spawned.some(child => child.argv.includes('event')), false)
  } finally {
    for (const item of effects) {
      if (typeof item.cleanup === 'function' && item !== effects.find(entry => String(entry.label).includes('event channel'))) {
        await item.cleanup()
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
