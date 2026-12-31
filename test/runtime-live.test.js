import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.js'
import { NOTICE_ROUTE } from '../src/notice-center.js'

const owner = { principal: { kind: 'owner' } }

test('apply 把实时审批超时接入通知路由', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-live-'))
  const effects = []
  const routes = []
  let approvalTimeoutMs = 600_000
  const ctx = {
    logger: { info() {}, warn() {} },
    subprocess: {
      spawn: () => ({
        stdout: { on() {} },
        stderr: { on() {} },
        terminate() {},
        done: new Promise(() => {}),
      }),
    },
    sessionController: { list: async () => ({ items: [] }) },
    get: () => undefined,
    effect: (fn) => { effects.push(fn()) },
    inject: (names, callback) => {
      if (!Array.isArray(names) || !names.includes('webServer')) return
      callback({
        effect: (fn) => { effects.push(fn()) },
        webServer: {
          register(definition) {
            routes.push(definition)
            return () => {}
          },
        },
      })
    },
    on: () => {},
  }
  try {
    apply(ctx, {
      larkCli: process.execPath,
      stateDir: dir,
      cwd: dir,
      approvalTimeoutMs: { get: () => approvalTimeoutMs },
    })
    const read = routes.find(route => route.path === NOTICE_ROUTE)
    assert.ok(read !== undefined, 'notice route was not registered')
    const first = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), owner)
    assert.equal((await first.json()).approvalTimeoutMs, 600_000)
    approvalTimeoutMs = 123_000
    const second = await read.resource(new Request(`http://localhost${NOTICE_ROUTE}`), owner)
    assert.equal((await second.json()).approvalTimeoutMs, 123_000)
  } finally {
    for (const cleanup of effects) {
      if (typeof cleanup === 'function') await cleanup()
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
