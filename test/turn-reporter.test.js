import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnReporter } from '../src/turn-reporter.js'

test('composeTurnText 使用传入的轮次起点生成耗时并写入文档', async () => {
  const docs = []
  const reporter = createTurnReporter({
    labelOf: async () => 'TASK · s1',
    reader: { readTurn: async () => ({ body: '完成了。', tools: 2, files: 1 }) },
    docPublisher: { ensureSessionDoc: async (id, label, summary, body, metrics) => { docs.push(metrics); return { url: 'https://x/doc' } } },
    settings: { summaryMode: 'off' },
    logger: {},
    summarizeLlm: undefined,
  })
  const text = await reporter('s1', undefined, { startedAt: Date.now() - 1000 })
  assert.ok(text.includes('详情：https://x/doc'), text)
  assert.ok(docs[0].durationMs >= 900, String(docs[0].durationMs))
})
