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

const DOC_URL = 'https://example.test/docx_test'

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = predicate()
    if (hit) return hit
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return undefined
}

test('提问先写在线文档，卡片附带详情链接', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-question-doc-'))
  const spawned = []
  const effects = []
  const listeners = new Map()
  const subprocess = {
    spawn: ({ argv }) => {
      const child = new FakeChild(argv)
      spawned.push(child)
      if (argv.includes('auth')) {
        queueMicrotask(() => { child.emitOut(AUTH_STATUS); child.finish(0) })
      } else if (argv.includes('docs') && argv.includes('+search')) {
        queueMicrotask(() => { child.emitOut(JSON.stringify({ ok: true, data: { results: [] } })); child.finish(0) })
      } else if (argv.includes('docs') && argv.includes('+create')) {
        queueMicrotask(() => {
          child.emitOut(JSON.stringify({
            ok: true,
            data: { document: { document_id: 'docx_test' }, url: DOC_URL },
          }))
          child.finish(0)
        })
      } else if (argv.includes('docs') && argv.includes('+fetch')) {
        queueMicrotask(() => child.finish(1))
      } else if (argv.includes('im') && argv.includes('+messages-send')) {
        queueMicrotask(() => {
          child.emitOut(JSON.stringify({ ok: true, data: { message_id: 'om_q', chat_id: 'oc_test' } }))
          child.finish(0)
        })
      }
      return child
    },
  }
  const ctx = {
    logger: { info() {}, warn() {} },
    subprocess,
    sessionController: { list: async () => ({ items: [] }) },
    get: () => undefined,
    effect: (fn) => { effects.push(fn()) },
    inject: () => {},
    on: (event, handler) => { listeners.set(event, handler) },
  }
  try {
    apply(ctx, {
      larkCli: process.execPath,
      stateDir: dir,
      cwd: dir,
      watchedSessions: ['s1'],
      interactiveCards: false,
    })
    const started = await waitFor(() => spawned.some(child => child.argv.includes('event')))
    assert.ok(started, 'plugin event consumer did not start')
    const responder = listeners.get('user-questions/request')
    assert.equal(typeof responder, 'function')

    const controller = new AbortController()
    const answered = responder({
      agent: { session: { id: 's1' } },
      questions: [{
        id: 'q1',
        header: '页面级 AI 内容',
        question: '页面内容与数据源说明要合并还是保留两份？',
        options: [
          { label: '合并为一份（推荐）', description: '沿用现有设计，每页只有一份内容' },
          { label: '保留两份', description: '页面内容与数据源内容分别保存' },
        ],
      }],
      signal: controller.signal,
    }, async () => { throw new Error('should not delegate') }).then(
      () => ({ kind: 'resolved' }),
      error => ({ kind: 'rejected', error }),
    )

    const send = await waitFor(() => spawned.find(child => child.argv.includes('+messages-send')))
    assert.ok(send !== undefined, 'question message was not sent')
    const at = send.argv.indexOf('--text')
    const text = at >= 0 ? send.argv[at + 1] : ''
    assert.ok(text.includes(`详情：${DOC_URL}`), text)
    assert.equal(spawned.some(child => child.argv.includes('docs') && child.argv.includes('+create')), true)

    controller.abort()
    await answered
  } finally {
    for (const cleanup of effects) {
      if (typeof cleanup === 'function') await cleanup()
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
