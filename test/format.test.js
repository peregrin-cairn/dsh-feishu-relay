import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PREFIX,
  RECEIPT_ACTIONS,
  RECEIPT_ECHO_MAX,
  QUESTION_CONTEXT_MAX,
  lineCount,
  renderApproval,
  renderFailure,
  renderQuestion,
  renderReceipt,
  renderTurnEnd,
  sessionLabel,
  stripMarkdown,
  truncate,
} from '../src/format.js'

const LONG_URL = 'https://my.feishu.cn/docx/VwTqdCci7o8pwNxaVlCcloglnzf?from=relay&turn=2026-12-06T14%3A21%3A58Z'

test('八种消息前缀固定，回执动作词表固定', () => {
  assert.equal(PREFIX.watch, '【值守】')
  assert.equal(PREFIX.question, '【提问】')
  assert.equal(PREFIX.approval, '【审批】')
  assert.equal(PREFIX.done, '【完成】')
  assert.equal(PREFIX.failed, '【失败】')
  assert.equal(PREFIX.receipt, '【回执】')
  assert.equal(PREFIX.overview, '【总览】')
  assert.equal(PREFIX.progress, '【进度】')
  assert.deepEqual([...RECEIPT_ACTIONS], ['已答复', '已投递', '需重答', '未生效', '已处理', '已失效', '失败'])
})

test('会话标识是「标题 · 后8位」，缺标题时退回短号', () => {
  assert.equal(sessionLabel({ title: 'start-mate@0.4', sessionId: '917e369a' }), 'start-mate@0.4 · 917e369a')
  assert.equal(sessionLabel({ title: '  ', sessionId: 'abcdefgh12345678' }), '会话 12345678')
  const long = sessionLabel({ title: 'x'.repeat(80), sessionId: 'abcdefgh' })
  assert.ok(long.endsWith(' · abcdefgh'), long)
  assert.ok(long.length <= 40 + ' · abcdefgh'.length, long)
})

test('去 Markdown：代码块丢弃、表格丢弃、附件占位符丢弃、强调与链接还原为文字', () => {
  const src = [
    '## 标题',
    '',
    '正文 **加粗** 与 `行内代码`，见 [文档](https://example.com)。',
    '',
    '```js',
    'const a = 1',
    '```',
    '',
    '| 列 | 值 |',
    '| --- | --- |',
    '| a | 1 |',
    '',
    '<file key="file_v3_001" name="README.md"/>',
  ].join('\n')
  const text = stripMarkdown(src)
  assert.ok(text.includes('标题'), text)
  assert.ok(text.includes('正文 加粗 与 行内代码，见 文档。'), text)
  assert.ok(!text.includes('```'), text)
  assert.ok(!text.includes('const a = 1'), text)
  assert.ok(!text.includes('| --- |'), text)
  assert.ok(!text.includes('<file'), text)
  assert.ok(!/\n{3,}/.test(text), '连续空行应折叠')
})

test('去 Markdown 不吃掉标识符里的下划线与星号', () => {
  const text = stripMarkdown('调用 `plugin_manager` 的 set_plugin 动作，参数 **必填**。')
  assert.ok(text.includes('plugin_manager'), text)
  assert.ok(text.includes('set_plugin'), text)
  assert.ok(text.includes('必填'), text)
  assert.ok(!text.includes('**'), text)
})

test('回执三段式：动作在标题里，字段用统一标签', () => {
  const text = renderReceipt({
    action: '已答复',
    label: 'start-mate@0.4 · 917e369a',
    echo: '选项 3「C 混合（规则为主 + LLM 升级）」',
    next: '任务继续执行，结束后推【完成】',
  })
  assert.ok(text.startsWith('【回执 · 已答复】start-mate@0.4 · 917e369a'), text)
  assert.ok(text.includes('收到：选项 3「C 混合（规则为主 + LLM 升级）」'), text)
  assert.ok(text.includes('下一步：任务继续执行，结束后推【完成】'), text)
  assert.ok(lineCount(text) <= 4, text)
})

test('回执把「未生效」写成原因段，而不是收到段', () => {
  const text = renderReceipt({
    action: '未生效',
    label: 'k · 12345678',
    reason: '该请求已于 21:05 超时',
    next: '直接发消息，或引用最新通知',
  })
  assert.ok(text.startsWith('【回执 · 未生效】'), text)
  assert.ok(text.includes('原因：该请求已于 21:05 超时'), text)
  assert.ok(!text.includes('收到：'), text)
})

test('回执不复述整句：超过上限截断并加省略号', () => {
  const echo = '后面都按照你推荐或者你建议的去做，不要再提问题，直接按照推荐建议的一路执行'
  const text = renderReceipt({ action: '已投递', label: 'k · 12345678', echo, next: '本轮结束后执行' })
  const line = text.split('\n').find((item) => item.startsWith('收到：'))
  assert.ok(line !== undefined, text)
  assert.ok(line.length <= '收到：'.length + RECEIPT_ECHO_MAX + 1, line)
  assert.ok(line.endsWith('…'), line)
})

test('回执遇到词表外的动作不编造，退回「已处理」', () => {
  const text = renderReceipt({ action: '随便', label: 'k · 12345678', echo: 'x', next: 'y' })
  assert.ok(text.startsWith('【回执 · 已处理】'), text)
})

test('提问卡：标签在标题里，背景压到上限，选项可见', () => {
  const text = renderQuestion({
    label: 'start-mate@0.4 · 917e369a',
    header: '摘要方式',
    question: '结束通知的摘要先按哪种做？',
    context: `${'很长的背景。'.repeat(200)}\n\`\`\`js\nconst x = 1\n\`\`\``,
    options: [
      { label: '规则摘要', description: '零成本' },
      { label: 'LLM 摘要' },
      { label: '混合', description: '默认规则，长文本升级' },
    ],
  })
  assert.ok(text.startsWith('【提问 · 需你回复】start-mate@0.4 · 917e369a'), text)
  assert.ok(text.includes('问题：[摘要方式] 结束通知的摘要先按哪种做？'), text)
  const contextLine = text.split('\n').find((line) => line.startsWith('背景：'))
  assert.ok(contextLine !== undefined, text)
  assert.ok(contextLine.length <= '背景：'.length + QUESTION_CONTEXT_MAX + 1, contextLine)
  assert.ok(!contextLine.includes('```'), contextLine)
  assert.ok(text.includes('1) 规则摘要 — 零成本'), text)
  assert.ok(text.includes('3) 混合 — 默认规则，长文本升级'), text)
  assert.ok(text.trimEnd().endsWith('回复序号，也可直接回复文字。'), text)
  assert.ok(lineCount(text) <= 8, text)
})

test('提问卡选项过多时截断并给出剩余数量', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '选一个',
    options: Array.from({ length: 9 }, (_, index) => ({ label: `选项${index + 1}` })),
  })
  assert.ok(lineCount(text) <= 8, text)
  assert.ok(text.includes('…另有'), text)
})

test('提问卡背景丢掉纯标题行，不出现「背景：结论 …」', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '选哪个？',
    context: '## 结论\n修掉了越权问题。\n\n## 验证\n门禁七项全绿。',
    options: [{ label: 'A' }],
  })
  const line = text.split('\n').find((item) => item.startsWith('背景：'))
  assert.ok(line !== undefined, text)
  assert.ok(!line.startsWith('背景：结论'), line)
  assert.ok(line.includes('修掉了越权问题'), line)
  assert.ok(!line.includes('验证 门禁'), line)
})

test('审批卡：标签在标题里，命令一行，固定回复提示', () => {
  const text = renderApproval({
    label: 'start-mate@0.4 · 917e369a',
    command: 'bash "npm run db:migrate"\n第二行不该出现',
    risk: '会改共享开发库**结构**',
  })
  assert.ok(text.startsWith('【审批 · 需你确认】start-mate@0.4 · 917e369a'), text)
  assert.ok(text.includes('命令：bash "npm run db:migrate" 第二行不该出现'), text)
  assert.ok(!text.includes('**'), text)
  assert.ok(text.trimEnd().endsWith('回复 1 批准 / 2 拒绝'), text)
  assert.ok(lineCount(text) <= 8, text)
})

test('完成通知：一句话结论 + 分行要点，耗并在标题行，链接整行原样', () => {
  const text = renderTurnEnd({
    label: 'start-mate@0.4 · 917e369a',
    durationMs: 754_000,
    headline: '文档时间慢了 8 小时，已改成北京时间',
    points: ['3 条历史记录的时间已修正', '凌晨日文档翻篇错位一并修掉', '195 项测试通过'],
    todo: '是否把 p3-kb 合入 main',
    docUrl: LONG_URL,
  })
  const lines = text.split('\n')
  assert.equal(lines[0], '【完成 · 需你决定】start-mate@0.4 · 917e369a · 12m34s', text)
  assert.equal(lines[1], '一句话：文档时间慢了 8 小时，已改成北京时间', text)
  // 每条要点各占一行，不再挤成一个 ； 连接的长句
  assert.equal(lines[2], '· 3 条历史记录的时间已修正', text)
  assert.equal(lines[3], '· 凌晨日文档翻篇错位一并修掉', text)
  assert.equal(lines[4], '· 195 项测试通过', text)
  assert.ok(!text.includes('做了什么：'), text)
  assert.ok(!text.includes('；'), text)
  assert.ok(text.includes('要你决定：是否把 p3-kb 合入 main'), text)
  assert.equal(lines[lines.length - 1], `详情：${LONG_URL}`, text)
  assert.ok(lineCount(text) <= 7, text)
})

test('完成通知：没有结论时不留空行，没有耗时就不加分隔符', () => {
  const text = renderTurnEnd({ label: 'k · 12345678', points: ['只有一条要点在'] })
  const lines = text.split('\n')
  assert.equal(lines[0], '【完成】k · 12345678', text)
  assert.ok(!text.includes('一句话：'), text)
  assert.equal(lines[1], '· 只有一条要点在', text)
})

test('超过 5 条时只显示 5 条并提示去详情', () => {
  // Five is the card's budget: it fits a phone screen and still lets a turn be
  // described in complete sentences rather than three fragments.
  const text = renderTurnEnd({ label: 'k · 12345678', points: ['一', '二', '三', '四', '五', '六', '七'] })
  const bullets = text.split('\n').filter((line) => line.startsWith('· '))
  assert.equal(bullets.length, 6, text)
  assert.equal(bullets[5], '· 另有 2 项见详情', text)
})

test('要点的双重标点仍然不会出现', () => {
  const text = renderTurnEnd({
    label: 'k · 12345678',
    points: ['修掉了越权问题。', '门禁七项全绿。'],
  })
  assert.ok(!text.includes('。；'), text)
  assert.ok(!text.includes('。。'), text)
})

test('完成通知没有待办时不说「需你决定」，没有数据时不留空字段', () => {
  const text = renderTurnEnd({ label: 'k · 12345678', points: [] })
  assert.ok(text.startsWith('【完成】k · 12345678'), text)
  assert.ok(!text.includes('需你决定'), text)
  assert.ok(!text.includes('时间 '), text)
  assert.ok(!text.includes('做了什么：'), text)
  assert.ok(!text.includes('详情：'), text)
})

test('详情链接永不截断：再长也整行原样输出', () => {
  const text = renderTurnEnd({
    label: 'k · 12345678',
    docUrl: LONG_URL,
    points: ['只有一条要点'],
  })
  const line = text.split('\n').find((item) => item.startsWith('详情：'))
  assert.equal(line, `详情：${LONG_URL}`)
  assert.ok(!line.includes('…'), line)
})

test('失败通知：标签在标题里，原因一行，链接整行', () => {
  const text = renderFailure({
    label: 'k · 12345678',
    reason: '```\ncheck:p3 第 4 步 409\n```',
    todo: '回复「重试」或说明怎么改',
    docUrl: LONG_URL,
  })
  assert.ok(text.startsWith('【失败】k · 12345678'), text)
  assert.ok(!text.includes('```'), text)
  assert.ok(text.includes('原因：check:p3 第 4 步 409'), text)
  assert.ok(text.includes('下一步：回复「重试」或说明怎么改'), text)
  assert.ok(text.includes(`详情：${LONG_URL}`), text)
  assert.ok(lineCount(text) <= 15, text)
})

test('截断不会留下半个英文单词', () => {
  const source = 'alpha beta gamma delta'
  const cut = truncate(source, 15)
  assert.ok(cut.endsWith('…'), cut)
  const body = cut.slice(0, -1)
  const next = source[body.length]
  assert.ok(next === undefined || !/[A-Za-z0-9]/.test(next), `${body} | next=${String(next)}`)
})

test('中文没有空格时照常硬截断，长度不超上限', () => {
  const cut = truncate('一'.repeat(50), 20)
  assert.equal(cut.length, 20)
  assert.ok(cut.endsWith('…'), cut)
})

test('一条要点一行，句末标点保留，不会出现「。；」', () => {
  const text = renderTurnEnd({ label: 'k · 12345678', points: ['修掉了越权问题。', '门禁七项全绿。'] })
  const bullets = text.split('\n').filter((line) => line.startsWith('· '))
  assert.deepEqual(bullets, ['· 修掉了越权问题。', '· 门禁七项全绿。'], text)
  assert.ok(!text.includes('。；'), text)
  assert.ok(!text.includes('；'), text)
})
test('任何卡片都不出现工具调用次数与文件数', () => {
  const cards = [
    renderReceipt({ action: '已答复', label: 'k · 12345678', echo: '好的', next: '继续' }),
    renderQuestion({ label: 'k · 12345678', question: '选哪个？', options: [{ label: 'A' }] }),
    renderApproval({ label: 'k · 12345678', command: 'bash ls' }),
    renderTurnEnd({
      label: 'k · 12345678',
      durationMs: 61_000,
      tools: 47,
      files: 9,
      headline: '改好了',
      points: ['要点一'],
      todo: '要不要合',
      docUrl: 'https://x/docx/y',
    }),
    renderFailure({
      label: 'k · 12345678',
      durationMs: 61_000,
      tools: 47,
      files: 9,
      reason: '门禁红了',
      todo: '重试',
      docUrl: 'https://x/docx/y',
    }),
  ]
  for (const card of cards) {
    assert.ok(!/工具 \d+ 次/.test(card), card)
    assert.ok(!/文件 \d+/.test(card), card)
  }
})
test('提问背景去掉助手的过程叙述，只留读者需要的结论', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '完成通知用哪种结构？',
    context: [
      '［助手］先看你实际收到的几条消息，再决定怎么改。',
      '',
      '［助手］问题看清楚了，是「做了什么」挤成一行、而且没有一句话结论。',
      '',
      '［助手］你收到的实际长这样（16:12 那条）',
    ].join('\n'),
    options: [{ label: 'A' }],
  })
  const line = text.split('\n').find((item) => item.startsWith('背景：'))
  assert.ok(line !== undefined, text)
  assert.ok(!line.includes('先看你实际收到'), line)
  assert.ok(!line.includes('你收到的实际长这样'), line)
  assert.ok(!line.includes('问题看清楚了'), line)
  // 真正有用的那半句要留下
  assert.ok(line.includes('挤成一行'), line)
})

test('背景里复述问题本身的句子被删掉，问题已在上一行', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '用 A 还是 B？',
    context: '［助手］用 A 还是 B？ 这取决于你要速度还是要准。',
    options: [{ label: 'A' }],
  })
  const line = text.split('\n').find((item) => item.startsWith('背景：'))
  assert.ok(line !== undefined, text)
  assert.equal((line.match(/用 A 还是 B/g) ?? []).length, 0, line)
  assert.ok(line.includes('取决于你要速度'), line)
})

test('背景全是叙述时整行省略，不留一个空的「背景：」', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '选哪个？',
    context: '［助手］我先看一下现在的实现。 让我确认下细节。',
    options: [{ label: 'A' }],
  })
  assert.ok(!text.includes('背景：'), text)
})
test('删掉叙述句时不能把后面的「工具输出」段一起吞掉', () => {
  const text = renderQuestion({
    label: 'k · 12345678',
    question: '选哪个？',
    context: [
      '［助手］你收到的实际长这样',
      '［工具输出］4 件事挤成一行 150 字',
      '［你的上一条］消息没有重点',
    ].join('\n\n'),
    options: [{ label: 'A' }],
  })
  const line = text.split('\n').find((item) => item.startsWith('背景：'))
  assert.ok(line !== undefined, text)
  assert.ok(!line.includes('你收到的实际长这样'), line)
  // 叙述句没有句末标点，也不能连带删掉下一段
  assert.ok(line.includes('4 件事挤成一行'), line)
  assert.ok(line.includes('消息没有重点'), line)
})
