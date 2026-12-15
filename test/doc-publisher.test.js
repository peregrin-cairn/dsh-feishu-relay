import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocPublisher } from '../src/doc-publisher.js'

test('有可用 token 时不再调用 docs +search', async () => {
  const calls = []
  const state = {
    getDoc: async () => ({ token: 'doc_1', url: 'https://feishu.cn/docx/doc_1', sections: 1 }),
    setDoc: async () => {},
  }
  const bridge = {
    runCli: async (args) => {
      calls.push(args)
      if (args[1] === '+fetch') return { data: { document: { content: '<h2 id="h1">x</h2>' } } }
      return { ok: true }
    },
  }
  const publisher = createDocPublisher({ state, bridge, config: { docRollAfterSections: 200 }, logger: {} })
  await publisher.ensureSessionDoc('s1', 'T', { points: [], todo: undefined }, 'body', {})
  assert.equal(calls.some(args => args[1] === '+search'), false)
  assert.equal(calls.some(args => args[1] === '+update'), true)
})

test('没有 token 时按标题找回已有文档并复用', async () => {
  const calls = []
  const docs = []
  const state = {
    getDoc: async () => undefined,
    setDoc: async (key, value) => { docs.push({ key, value }) },
  }
  const title = 'DSH 值守 · T · s1'
  const bridge = {
    runCli: async (args) => {
      calls.push(args)
      if (args[1] === '+search') {
        return { data: { results: [{ title_highlighted: title, result_meta: { token: 'doc_found', url: 'https://feishu.cn/docx/doc_found', create_time_iso: '2026-12-15T00:00:00Z' } }] } }
      }
      return { ok: true }
    },
  }
  const publisher = createDocPublisher({ state, bridge, config: { docRollAfterSections: 200 }, logger: {} })
  await publisher.ensureSessionDoc('s1', 'T', { points: [], todo: undefined }, 'body', {})
  assert.equal(calls.some(args => args[1] === '+search'), true)
  assert.equal(calls.some(args => args[1] === '+update' && args.includes('doc_found')), true)
  assert.equal(docs.at(-1).value.token, 'doc_found')
})
