import test from 'node:test'
import assert from 'node:assert/strict'
import {
  alignHeadings,
  buildAppendArgs,
  buildAnchorUrl,
  buildCreateArgs,
  buildInsertTopArgs,
  buildSearchArgs,
  clockOfSection,
  convergeBold,
  dailyDocTitle,
  dedupeParagraphs,
  demoteHeadings,
  extractDocRef,
  findHeadingBlockId,
  localClock,
  localDate,
  pickDocByTitle,
  searchQueryFor,
  trimLongFences,
  publishTurnSection,
  sectionMarkdown,
} from '../src/docs.js'

test('日文档标题带会话名与日期，过长标题被截断', () => {
  assert.equal(dailyDocTitle({ sessionTitle: 'start-mate@0.4', date: '2026-12-06' }), 'DSH 值守 · start-mate@0.4 · 2026-12-06')
  const long = dailyDocTitle({ sessionTitle: 'x'.repeat(120), date: '2026-12-06' })
  assert.ok(long.length <= 80, String(long.length))
  assert.ok(long.endsWith('· 2026-12-06'), long)
})

test('创建参数：user 身份、Markdown、标题、可选父目录', () => {
  const args = buildCreateArgs({ title: 't', content: 'body' })
  assert.deepEqual(args.slice(0, 2), ['docs', '+create'])
  assert.ok(args.includes('--as') && args[args.indexOf('--as') + 1] === 'user', args.join(' '))
  assert.ok(args.includes('--doc-format') && args[args.indexOf('--doc-format') + 1] === 'markdown', args.join(' '))
  assert.ok(args.includes('--title') && args[args.indexOf('--title') + 1] === 't', args.join(' '))
  assert.ok(args.includes('--content') && args[args.indexOf('--content') + 1] === 'body', args.join(' '))
  assert.ok(!args.includes('--parent-token'), args.join(' '))

  const withFolder = buildCreateArgs({ title: 't', content: 'body', folderToken: 'fldcn123' })
  assert.ok(withFolder.includes('--parent-token'), withFolder.join(' '))
  assert.equal(withFolder[withFolder.indexOf('--parent-token') + 1], 'fldcn123')
})

test('追加参数：append + 指定文档 + Markdown', () => {
  const args = buildAppendArgs({ docToken: 'doccnABC', content: 'sec' })
  assert.deepEqual(args.slice(0, 2), ['docs', '+update'])
  assert.equal(args[args.indexOf('--command') + 1], 'append')
  assert.equal(args[args.indexOf('--doc') + 1], 'doccnABC')
  assert.equal(args[args.indexOf('--doc-format') + 1], 'markdown')
  assert.equal(args[args.indexOf('--content') + 1], 'sec')
})

test('创建与追加都必须带 --json：没有它 stdout 不是 JSON，解析必然失败', () => {
  assert.ok(buildCreateArgs({ title: 't', content: 'c' }).includes('--json'), buildCreateArgs({ title: 't', content: 'c' }).join(' '))
  assert.ok(buildAppendArgs({ docToken: 'd', content: 'c' }).includes('--json'), buildAppendArgs({ docToken: 'd', content: 'c' }).join(' '))
})

test('从 CLI 响应里提取文档 token 与链接，认不出就返回 undefined', () => {
  assert.deepEqual(
    extractDocRef({ data: { document: { document_id: 'doccn1', url: 'https://x/docx/doccn1' } } }),
    { token: 'doccn1', url: 'https://x/docx/doccn1' },
  )
  assert.deepEqual(extractDocRef({ data: { url: 'https://x/docx/doccn2', token: 'doccn2' } }), {
    token: 'doccn2',
    url: 'https://x/docx/doccn2',
  })
  assert.deepEqual(extractDocRef({ data: { document_id: 'doccn3' } }), {
    token: 'doccn3',
    url: 'https://feishu.cn/docx/doccn3',
  })
  assert.equal(extractDocRef({}), undefined)
  assert.equal(extractDocRef(null), undefined)
  assert.equal(extractDocRef('nope'), undefined)
})

test('小节结构：时间标题 + 元信息 + 要点 + 待办 + 正文，层级分明', () => {
  const section = sectionMarkdown({
    at: '2026-12-06 06:42:30',
    durationMs: 754_000,
    tools: 47,
    files: 9,
    points: ['修掉了越权问题', '门禁全绿'],
    todo: '是否合入 main',
    body: '普通段落。',
  })
  const lines = section.split('\n')
  assert.equal(lines[0], '## 2026-12-06 06:42:30')
  assert.ok(section.includes('耗时 12m34s ｜ 工具 47 次 ｜ 文件 9'), section)
  assert.ok(section.includes('**要点**'), section)
  assert.ok(/^1\. 修掉了越权问题$/m.test(section), section)
  assert.ok(/^2\. 门禁全绿$/m.test(section), section)
  assert.ok(section.includes('**待你决定**'), section)
  assert.ok(section.includes('是否合入 main'), section)
  assert.ok(section.includes('**细节**'), section)
  assert.ok(section.trimEnd().endsWith('普通段落。'), section)
})

test('正文里的标题整体降两级，不再与轮次标题同级', () => {
  const body = ['# 一级标题', '', '## 二级标题', '', '### 三级标题', '', '正文。'].join('\n')
  const section = sectionMarkdown({ at: '06:42', round: 1, body })
  assert.ok(section.includes('### 一级标题'), section)
  assert.ok(section.includes('#### 二级标题'), section)
  assert.ok(section.includes('##### 三级标题'), section)
  // 只允许轮次标题占 ##，正文不得留下同级标题
  const h2 = section.split('\n').filter((line) => /^## /.test(line))
  assert.equal(h2.length, 1, h2.join(' | '))
})

test('正文代码块原样保留，不被压平', () => {
  const body = ['```js', 'const a = 1', 'const b = 2', '```'].join('\n')
  const section = sectionMarkdown({ at: '06:42', round: 1, body })
  assert.ok(section.includes('```js'), section)
  assert.ok(section.includes('const a = 1'), section)
  assert.ok(section.includes('const b = 2'), section)
})

test('没有要点或待办时不输出空块', () => {
  const section = sectionMarkdown({ at: '06:42', round: 2, body: '只有正文。' })
  assert.ok(!section.includes('**要点**'), section)
  assert.ok(!section.includes('**待你决定**'), section)
  assert.ok(section.includes('**细节**'), section)
})

test('正文超长时截断并说明，且保留提示', () => {
  const section = sectionMarkdown({ at: '06:42', round: 1, body: '正文'.repeat(5000), maxChars: 200 })
  assert.ok(section.includes('…（正文已截断）'), section.slice(-120))
  assert.ok(section.length < 700, String(section.length))
})

test('没有文档时创建并返回链接；创建失败返回 undefined 而不抛错', async () => {
  const calls = []
  const created = await publishTurnSection({
    runCli: async (args) => {
      calls.push(args)
      return { data: { document: { document_id: 'doccn9', url: 'https://x/docx/doccn9' } } }
    },
    title: 'DSH 值守 · t · 2026-12-06',
    section: '## 06:42\n- ok',
  })
  assert.deepEqual(created, { token: 'doccn9', url: 'https://x/docx/doccn9', appended: false })
  // create + one best-effort fetch for the section anchor
  assert.equal(calls.length, 2)

  const failed = await publishTurnSection({
    runCli: async () => { throw new Error('quota') },
    title: 't',
    section: 's',
  })
  assert.equal(failed, undefined)
})

test('已有文档时写入不重复创建；写入失败仍返回原链接但标记未写入', async () => {
  const calls = []
  const appended = await publishTurnSection({
    runCli: async (args) => { calls.push(args); return { ok: true } },
    docToken: 'doccn1',
    docUrl: 'https://x/docx/doccn1',
    section: '## later',
  })
  assert.deepEqual(appended, { token: 'doccn1', url: 'https://x/docx/doccn1', appended: true })
  assert.equal(calls.length, 1)
  // Default position is the top of the body, not the end.
  assert.equal(calls[0][calls[0].indexOf('--command') + 1], 'block_insert_after')
  assert.equal(calls[0][calls[0].indexOf('--block-id') + 1], '0')

  const degraded = await publishTurnSection({
    runCli: async () => { throw new Error('rate limited') },
    docToken: 'doccn1',
    docUrl: 'https://x/docx/doccn1',
    section: 's',
  })
  assert.deepEqual(degraded, { token: 'doccn1', url: 'https://x/docx/doccn1', appended: false })
})

test('创建失败时把真实原因交给调用方，而不是只留一句「不可用」', async () => {
  const reasons = []
  const result = await publishTurnSection({
    runCli: async () => { throw new Error('lark-cli docs +create failed (1): unexpected output') },
    title: 't',
    section: 's',
    onError: (reason) => reasons.push(reason),
  })
  assert.equal(result, undefined)
  assert.equal(reasons.length, 1)
  assert.ok(reasons[0].includes('unexpected output'), reasons[0])
})
test('按标题找回当天已有的文档，避免每次重载再建一份', () => {
  const title = 'DSH 值守 · 会话A · 2026-12-06'
  const results = [
    { title_highlighted: '<h>DSH</h> 值守 · 会话A · 2026-12-06', result_meta: { token: 'newer', url: 'https://x/docx/newer', create_time_iso: '2026-12-06T14:46:25+08:00' } },
    { title_highlighted: 'DSH 值守 · 会话B · 2026-12-06', result_meta: { token: 'other', url: 'https://x/docx/other', create_time_iso: '2026-12-06T14:00:00+08:00' } },
    { title_highlighted: '<h>DSH</h> <h>值守</h> · 会话A · 2026-12-06', result_meta: { token: 'canonical', url: 'https://x/docx/canonical', create_time_iso: '2026-12-06T14:42:20+08:00' } },
    { title_highlighted: 'DSH 值守 · 会话A · 2026-12-05', result_meta: { token: 'yesterday', url: 'https://x/docx/yesterday', create_time_iso: '2026-12-05T14:42:20+08:00' } },
  ]
  const picked = pickDocByTitle(results, title)
  assert.equal(picked?.token, 'canonical', JSON.stringify(picked))
  assert.equal(picked?.url, 'https://x/docx/canonical')
})

test('没有同名文档时返回 undefined，让调用方去创建', () => {
  const results = [
    { title_highlighted: '别的文档', result_meta: { token: 'x', url: 'https://x/docx/x', create_time_iso: '2026-12-06T10:00:00+08:00' } },
  ]
  assert.equal(pickDocByTitle(results, 'DSH 值守 · 会话A · 2026-12-06'), undefined)
  assert.equal(pickDocByTitle([], '任意'), undefined)
  assert.equal(pickDocByTitle(null, '任意'), undefined)
})

test('搜索参数：长标题缩短成「前缀 + 日期」，user 身份、JSON', () => {
  // A full title as the query matches nothing in Feishu search, so the query is
  // the stable prefix plus the date; the exact-title filter runs locally.
  const args = buildSearchArgs({ title: 'DSH 值守 · 会话A · 2026-12-06' })
  assert.deepEqual(args.slice(0, 2), ['docs', '+search'])
  assert.equal(args[args.indexOf('--query') + 1], 'DSH 值守 2026-12-06')
  assert.equal(args[args.indexOf('--as') + 1], 'user')
  assert.ok(args.includes('--json'), args.join(' '))

  // A short title is used as-is: there is nothing to shorten.
  const short = buildSearchArgs({ title: 'DSH 值守' })
  assert.equal(short[short.indexOf('--query') + 1], 'DSH 值守')
})

test('搜索查询取首段与前缀日期，标题仍按完整文本比对', () => {
  assert.equal(searchQueryFor('DSH 值守 · 会话A · 2026-12-06'), 'DSH 值守 2026-12-06')
  assert.equal(searchQueryFor('DSH 值守 · 链路自检 · 2026-12-06'), 'DSH 值守 2026-12-06')
  assert.equal(searchQueryFor('只有一个词'), '只有一个词')
})

test('标题里的高亮标签不影响匹配', () => {
  const results = [
    { title_highlighted: '<h>DSH</h> <h>值守</h> · 会话A · 2026-12-06', result_meta: { token: 't1', url: 'u1', create_time_iso: '2026-12-06T14:42:20+08:00' } },
  ]
  assert.equal(pickDocByTitle(results, 'DSH 值守 · 会话A · 2026-12-06')?.token, 't1')
})

test('降级标题时跳过代码块，代码里的 # 必须原样保留', () => {
  const body = [
    '## 真标题',
    '',
    '```' + 'text',
    '# 这是代码里的井号标题',
    '## 也是代码',
    '```',
    '',
    '## 又一个真标题',
  ].join('\n')
  const out = demoteHeadings(body)
  assert.ok(out.includes('#### 真标题'), out)
  assert.ok(out.includes('#### 又一个真标题'), out)
  assert.ok(out.includes('# 这是代码里的井号标题'), out)
  assert.ok(out.includes('## 也是代码'), out)
  assert.ok(!out.includes('### 这是代码里的井号标题'), out)
})

test('波浪线围栏同样被识别', () => {
  const body = ['~~~js', '## code', '~~~', '## real'].join('\n')
  const out = demoteHeadings(body)
  assert.ok(out.includes('## code'), out)
  assert.ok(out.includes('#### real'), out)
})

test('未闭合围栏保守处理：之后内容不再降级，避免破坏代码', () => {
  const body = ['```', '## code-ish', '没有闭合'].join('\n')
  const out = demoteHeadings(body)
  assert.ok(out.includes('## code-ish'), out)
})

test('标题对齐：正文最浅的标题落在 ###，相对层级保留', () => {
  // 一级标题也要落到 ###，否则会和轮次标题（##）撞级
  assert.equal(alignHeadings('# 一\n## 二\n### 三'), '### 一\n#### 二\n##### 三')
  // 本来就在 ### 就不动
  assert.equal(alignHeadings('### 一\n#### 二'), '### 一\n#### 二')
  // 太深的往回提
  assert.equal(alignHeadings('#### 一\n##### 二'), '### 一\n#### 二')
  // 没有标题原样返回
  assert.equal(alignHeadings('只有正文。'), '只有正文。')
})

test('标题对齐不动代码块里的井号', () => {
  const body = ['# 真标题', '', '```', '# 代码里的', '```'].join('\n')
  const out = alignHeadings(body)
  assert.ok(out.includes('### 真标题'), out)
  assert.ok(out.includes('# 代码里的'), out)
})

test('session 小节标题保留完整日期时间，传进来的轮次号不再出现', () => {
  const section = sectionMarkdown({ at: '2026-12-06 15:30:42', round: 7, body: '正文。' })
  assert.equal(section.split('\n')[0], '## 2026-12-06 15:30:42')
  assert.ok(!section.includes('第 7 轮'), section)
  assert.ok(!section.includes('轮'), section.split('\n')[0])
})

test('没有秒时只输出到分钟，不补零虚构秒数', () => {
  assert.equal(sectionMarkdown({ at: '06:42', body: 'x' }).split('\n')[0], '## 06:42')
})

test('文档里的日期与时间用本地时区，不是 UTC', () => {
  // Built from local components, so this assertion holds in any timezone.
  const moment = new Date(2026, 11, 6, 7, 5, 9)
  assert.equal(localDate(moment), '2026-12-06')
  assert.equal(localClock(moment), '07:05:09')
  // UTC would shift these by the zone offset and disagree with the wall clock.
  assert.equal(localClock(moment, { seconds: false }), '07:05')
})

test('本地时间补零到两位，午夜与单数字都要正确', () => {
  assert.equal(localClock(new Date(2026, 0, 1, 0, 0, 0)), '00:00:00')
  assert.equal(localDate(new Date(2026, 0, 1, 0, 0, 0)), '2026-01-01')
  assert.equal(localClock(new Date(2026, 8, 9, 9, 9, 9)), '09:09:09')
})

test('新小节插到文档顶部：block_insert_after --block-id 0', () => {
  const args = buildInsertTopArgs({ docToken: 'doccnABC', content: '## 15:30:42' })
  assert.deepEqual(args.slice(0, 2), ['docs', '+update'])
  assert.equal(args[args.indexOf('--command') + 1], 'block_insert_after')
  assert.equal(args[args.indexOf('--block-id') + 1], '0')
  assert.equal(args[args.indexOf('--doc') + 1], 'doccnABC')
  assert.equal(args[args.indexOf('--doc-format') + 1], 'markdown')
  assert.ok(args.includes('--json'), args.join(' '))
})

test('直达链接把 block id 拼在文档 URL 后面', () => {
  assert.equal(buildAnchorUrl('https://x.feishu.cn/docx/abc', 'doxcn1'), 'https://x.feishu.cn/docx/abc#doxcn1')
  // 缺少任一段时退回原链接，不能拼出以 # 结尾的死链
  assert.equal(buildAnchorUrl('https://x/docx/abc', ''), 'https://x/docx/abc')
  assert.equal(buildAnchorUrl('', 'doxcn1'), '')
  assert.equal(buildAnchorUrl('https://x/docx/abc#old', 'doxcn1'), 'https://x/docx/abc#doxcn1')
})

test('从 xml 里找出指定时间标题的 block id', () => {
  const xml = [
    '<title id="t1">标题</title>',
    '<h2 id="h2-new">15:30:42</h2>',
    '<pre id="p1"><code>## 15:30:42</code></pre>',
    '<h2 id="h2-old">15:20:01</h2>',
  ].join('')
  assert.equal(findHeadingBlockId(xml, '15:30:42'), 'h2-new')
  assert.equal(findHeadingBlockId(xml, '15:20:01'), 'h2-old')
  assert.equal(findHeadingBlockId(xml, '09:09:09'), undefined)
  assert.equal(findHeadingBlockId('', '15:30:42'), undefined)
  assert.equal(findHeadingBlockId(null, '15:30:42'), undefined)
})

test('小节开头那行就是它的时间戳', () => {
  assert.equal(clockOfSection('## 15:30:42\n\n正文'), '15:30:42')
  assert.equal(clockOfSection('## 15:30\n\n正文'), '15:30')
  assert.equal(clockOfSection('没有标题'), '')
  assert.equal(clockOfSection(undefined), '')
})

test('插入成功后返回直达最新小节的链接', async () => {
  const xml = '<title id="t">x</title><h2 id="h2-1">15:30:42</h2><h2 id="h2-2">15:20:01</h2>'
  const calls = []
  const result = await publishTurnSection({
    runCli: async (args) => {
      calls.push(args)
      if (args[1] === '+fetch') return { data: { document: { content: xml } } }
      return { ok: true }
    },
    docToken: 'doccn1',
    docUrl: 'https://x/docx/doccn1',
    section: '## 15:30:42\n\n**细节**\n\n正文',
  })
  assert.equal(result.anchorUrl, 'https://x/docx/doccn1#h2-1')
  assert.equal(result.url, 'https://x/docx/doccn1')
  assert.equal(calls.length, 2, calls.map((c) => c[1]).join(','))
})

test('拿不到标题 block id 时仍返回普通链接，不影响通知', async () => {
  const result = await publishTurnSection({
    runCli: async (args) => {
      if (args[1] === '+fetch') throw new Error('rate limited')
      return { ok: true }
    },
    docToken: 'doccn1',
    docUrl: 'https://x/docx/doccn1',
    section: '## 15:30:42\n\n正文',
  })
  assert.equal(result.url, 'https://x/docx/doccn1')
  assert.equal(result.anchorUrl, undefined)
  assert.equal(result.appended, true)
})

test('已有文档时默认插到顶部，不再追加到末尾', async () => {
  const calls = []
  const result = await publishTurnSection({
    runCli: async (args) => { calls.push(args); return { ok: true } },
    docToken: 'doccn1',
    docUrl: 'https://x/docx/doccn1',
    section: '## 15:30:42',
  })
  assert.deepEqual(result, { token: 'doccn1', url: 'https://x/docx/doccn1', appended: true })
  assert.equal(calls[0][calls[0].indexOf('--command') + 1], 'block_insert_after')
  assert.equal(calls[0][calls[0].indexOf('--block-id') + 1], '0')
})

test('显式要求追加到末尾时仍用 append', async () => {
  const calls = []
  await publishTurnSection({
    runCli: async (args) => { calls.push(args); return { ok: true } },
    docToken: 'doccn1',
    section: '## 15:30:42',
    position: 'end',
  })
  assert.equal(calls[0][calls[0].indexOf('--command') + 1], 'append')
})

test('去重不把代码块内容当段落：块内空行不会让围栏失配', () => {
  const FENCE = '`'.repeat(3)
  const body = [
    '我先看一下。',
    '',
    FENCE,
    '# 这是代码里的井号',
    '',
    '## 也是代码（块内空行）',
    FENCE,
    '',
    '后面这段是真正文，应该留下。',
  ].join('\n')
  const out = dedupeParagraphs(body, [])
  // 过程话短段被丢掉
  assert.ok(!out.includes('我先看一下'), out)
  // 代码块整体保留，且围栏成对
  assert.ok(out.includes('# 这是代码里的井号'), out)
  assert.ok(out.includes('## 也是代码（块内空行）'), out)
  assert.equal((out.match(/^```$/gm) ?? []).length, 2, out)
  assert.ok(out.includes('后面这段是真正文'), out)
})

test('加粗收敛不穿过代码块边界：块内多行加粗全部保留', () => {
  const FENCE = '`'.repeat(3)
  const body = [
    '**第一处** 与 **第二处**',
    '',
    FENCE,
    'a **b** c **d**',
    '',
    'e **f** g',
    FENCE,
  ].join('\n')
  const out = convergeBold(body)
  assert.ok(out.startsWith('**第一处** 与 第二处'), out)
  assert.ok(out.includes('a **b** c **d**'), out)
  assert.ok(out.includes('e **f** g'), out)
})

test('正文去重：与要点开头相同的段落不再重复出现', () => {
  const points = ['同名日文档有两份（14:42 和 14:46），已合并']
  const body = [
    '同名日文档有两份（14:42 和 14:46），已合并。',
    '',
    '把映射落盘到 state.json 之后，同一会话同一天只有一份。',
  ].join('\n')
  const out = dedupeParagraphs(body, points)
  assert.ok(!out.includes('已合并。'), out)
  assert.ok(out.includes('把映射落盘到 state.json'), out)
})

test('正文去重：要点只是正文段落的截短摘要时保留完整段落', () => {
  const full = '可按「纯小修 + 补测试」和「需口径/跨文件影响」两批处理：上述第 1–29 条绝大多数是局部小修（其中权限缓存刷新、改名原子性、`gh-pages`+lockfile 清理需单独评估）；5 条待确认口径项建议维持原记录，由你决定是否调整原型口径。'
  const point = '可按「纯小修 + 补测试」和「需口径/跨文件影响」两批处理：上述第 1–29 条绝大多数是局部小修（其中权限缓存刷新、…'
  const body = ['### 建议', '', full].join('\n')
  const out = dedupeParagraphs(body, [point])
  assert.ok(out.includes('### 建议'), out)
  assert.ok(out.includes(full), out)
})

test('正文去重：纯过程话短段落被丢弃，长段保留', () => {
  const out = dedupeParagraphs('确认了，这是个真 bug。\n\n我先看一下日志再说。', [])
  assert.equal(out, '')
  const kept = dedupeParagraphs('这是一段足够长的正文，用来验证长段落不会因为规则被误删，内容超过八十个字符才对。后面继续补充说明，确保长度真的超过阈值，不会再被当成过程话丢掉。', [])
  assert.ok(kept.includes('足够长的正文'), kept)
})

test('加粗收敛：每段只留第一处加粗', () => {
  const body = '**一** 二 **三** 四 **五**'
  assert.equal(convergeBold(body), '**一** 二 三 四 五')
  // 不同段落各自保留一处
  const two = ['**甲** 乙', '', '**丙** 丁 **戊**'].join('\n')
  assert.equal(convergeBold(two), ['**甲** 乙', '', '**丙** 丁 戊'].join('\n'))
})

test('加粗收敛不动代码块与标题行', () => {
  const body = ['## **标题**', '', '```', 'a **b** c **d**', '```'].join('\n')
  const out = convergeBold(body)
  assert.ok(out.includes('## **标题**'), out)
  assert.ok(out.includes('a **b** c **d**'), out)
})

test('超长代码块截断并注明剩余行数', () => {
  const fence = '`'.repeat(3)
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`)
  const body = [fence, ...lines, fence].join('\n')
  const out = trimLongFences(body, 15)
  assert.ok(out.includes('line 15'), out)
  assert.ok(!out.includes('line 16'), out)
  assert.ok(out.includes('…（另有 5 行输出）'), out)
  // 短代码块原样保留
  const short = [fence, 'a', 'b', fence].join('\n')
  assert.equal(trimLongFences(short, 15), short)
})

test('小节结构：要点为空时省略要点段，用「细节」而不是「正文」', () => {
  const none = sectionMarkdown({ at: '06:42', round: 2, body: '只有正文。' })
  assert.ok(!none.includes('**要点**'), none)
  assert.ok(none.includes('**细节**'), none)
  assert.ok(!none.includes('**正文**'), none)

  const withPoints = sectionMarkdown({ at: '06:42', round: 2, points: ['甲', '乙'], body: '正文。' })
  assert.ok(withPoints.includes('**要点**'), withPoints)
  assert.ok(/^1\. 甲$/m.test(withPoints), withPoints)
  assert.ok(/^2\. 乙$/m.test(withPoints), withPoints)
})

test('小节整体渲染：标题对齐、含加粗收敛与去重后的正文', () => {
  const section = sectionMarkdown({
    at: '06:42',
    round: 3,
    durationMs: 60_000,
    tools: 4,
    points: ['同一会话同一天只有一份文档'],
    todo: '是否重载',
    body: [
      '同一会话同一天只有一份文档。',
      '',
      '# 原因',
      '',
      '**旧代码**把 **映射** 放在 **内存**。',
    ].join('\n'),
  })
  // 正文里那段与要点重复，已被删除
  assert.ok(!section.split('**细节**')[1].includes('只有一份文档。'), section)
  // 标题落到 ###，不再是 #
  assert.ok(section.includes('### 原因'), section)
  assert.ok(!/\n# 原因/.test(section), section)
  // 加粗只留第一处
  assert.ok(section.includes('**旧代码**把 映射 放在 内存'), section)
  // 只有轮次标题占 ##
  assert.equal(section.split('\n').filter((line) => /^## /.test(line)).length, 1, section)
})
