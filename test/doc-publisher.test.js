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

test('写入失败且搜索返回同一 token 时重试一次，仍失败则不递增 sections', async () => {
  const calls = []
  const saved = []
  const state = {
    getDoc: async () => ({ token: 'doc_1', url: 'https://feishu.cn/docx/doc_1', sections: 3 }),
    setDoc: async (_key, value) => { saved.push(value) },
  }
  const title = 'DSH 值守 · T · s1'
  const bridge = {
    runCli: async (args) => {
      calls.push(args)
      if (args[1] === '+update') throw new Error('rate limited')
      if (args[1] === '+search') {
        return { data: { results: [{ title_highlighted: title, result_meta: { token: 'doc_1', url: 'https://feishu.cn/docx/doc_1' } }] } }
      }
      return { ok: true }
    },
  }
  const publisher = createDocPublisher({ state, bridge, config: { docRollAfterSections: 200 }, logger: {} })
  assert.equal(await publisher.ensureSessionDoc('s1', 'T', { points: [], todo: undefined }, 'body', {}), undefined)
  assert.equal(calls.filter(args => args[1] === '+update').length, 2)
  assert.equal(calls.filter(args => args[1] === '+search').length, 1)
  assert.deepEqual(saved, [])
})

test('首次按标题搜索失败时不再创建重复文档', async () => {
  const calls = []
  const state = {
    getDoc: async () => undefined,
    setDoc: async () => {},
  }
  const bridge = {
    runCli: async (args) => {
      calls.push(args)
      if (args[1] === '+search') throw new Error('search down')
      return { ok: true }
    },
  }
  const publisher = createDocPublisher({ state, bridge, config: { docRollAfterSections: 200 }, logger: {} })
  assert.equal(await publisher.ensureSessionDoc('s1', 'T', { points: [], todo: undefined }, 'body', {}), undefined)
  assert.equal(calls.some(args => args[1] === '+create'), false)
})
