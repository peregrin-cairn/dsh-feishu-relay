import {
  OPTION_MAX,
  PREFIX,
  QUESTION_BRIEF_MAX,
  QUESTION_CONTEXT_MAX,
  condense,
  oneLine,
  stripMarkdown,
  truncate,
} from './format.js'

export const CARD_KIND = 'dsh-feishu-relay'
export const MAX_QUESTION_OPTIONS = 6
export const APPROVAL_HINT = '若按钮无反应，引用本条回复 1 批准 / 2 拒绝。'
export const QUESTION_HINT = '点击选项即可作答；也可引用本条回复序号或直接回复文字。'
export const MULTI_QUESTION_HINT = '勾选一项或多项后点击「提交选择」；也可引用本条回复序号或直接回复文字。'

/**
 * A question with a short option list fits on a card (single-select buttons or
 * multi-select checkbox form). Free-form and very long option lists stay on text.
 */
export function canUseQuestionCard(question) {
  return Array.isArray(question?.options)
    && question.options.length > 0
    && question.options.length <= MAX_QUESTION_OPTIONS
}

export function buildActionValue({ action, requestId, questionId, optionIndex, decision }) {
  const value = { kind: CARD_KIND, action, requestId }
  if (questionId !== undefined) value.questionId = questionId
  if (optionIndex !== undefined) value.optionIndex = optionIndex
  if (decision !== undefined) value.decision = decision
  return value
}

export function parseActionValue(raw) {
  let value
  try {
    value = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || value.kind !== CARD_KIND) return undefined
  if (value.action !== 'approval' && value.action !== 'question') return undefined
  if (typeof value.requestId !== 'string' || value.requestId === '') return undefined
  if (value.action === 'approval') {
    if (value.decision !== 'approve' && value.decision !== 'reject') return undefined
    return { kind: CARD_KIND, action: 'approval', requestId: value.requestId, decision: value.decision }
  }
  if (typeof value.questionId !== 'string' || value.questionId === '') return undefined
  if (!Number.isInteger(value.optionIndex) || value.optionIndex < 0) return undefined
  return {
    kind: CARD_KIND,
    action: 'question',
    requestId: value.requestId,
    questionId: value.questionId,
    optionIndex: value.optionIndex,
  }
}

export function acceptCardAction(event, { ownerOpenId } = {}) {
  if (event === null || typeof event !== 'object') return false
  const owner = String(ownerOpenId ?? '')
  if (owner === '') return false
  if (event.type !== 'card.action.trigger') return false
  if (event.operator_id !== owner) return false
  if (typeof event.message_id !== 'string' || event.message_id === '') return false
  const hasAction = typeof event.action_value === 'string' && event.action_value !== ''
  const hasForm = typeof event.form_value === 'string' && event.form_value !== ''
  if (!hasAction && !hasForm) return false
  return true
}

/** Extracts checked option indexes (`opt_<n>`) from a card form submission. */
export function parseFormSelection(raw) {
  let value
  try {
    value = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const selected = []
  for (const [key, held] of Object.entries(value)) {
    const match = /^opt_(\d+)$/.exec(key)
    if (match === null) continue
    const on = held === true || held === 'true' || held === 1 || held === '1'
    if (on) selected.push(Number(match[1]))
  }
  return [...new Set(selected)].sort((a, b) => a - b)
}

function headerOf(title, template) {
  return {
    title: { tag: 'plain_text', content: oneLine(title) },
    template,
  }
}

function button(text, type, value) {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: text },
    type,
    behaviors: [{ type: 'callback', value }],
  }
}

export function buildApprovalCard({ label, command, risk, argsChars = 800, actionBase } = {}) {
  const title = `${PREFIX.approval.replace('】', ' · 需你确认】')}${oneLine(label)}`
  const commandLine = truncate(
    oneLine(stripMarkdown(command, { keepCode: true })),
    Math.max(40, Number(argsChars) || 800),
  )
  const lines = [`命令：${commandLine}`]
  const riskText = truncate(oneLine(stripMarkdown(risk)), 80)
  if (riskText !== '') lines.push(`风险：${riskText}`)
  const base = { ...actionBase, action: 'approval' }
  return {
    schema: '2.0',
    header: headerOf(title, 'orange'),
    body: {
      elements: [
        { tag: 'markdown', content: lines.join('\n') },
        {
          tag: 'markdown',
          element_id: 'relayHint',
          content: APPROVAL_HINT,
        },
        button('批准本次（仅这一次）', 'primary_filled', buildActionValue({ ...base, decision: 'approve' })),
        button('拒绝', 'danger', buildActionValue({ ...base, decision: 'reject' })),
      ],
    },
  }
}

export function buildQuestionCard({
  label,
  header,
  question,
  detail,
  context,
  options = [],
  multiSelect = false,
  docUrl,
  actionBase,
} = {}) {
  const title = `${PREFIX.question.replace('】', ' · 需你回复】')}${oneLine(label)}`
  const link = oneLine(docUrl)
  const lines = []
  const head = oneLine(header)
  lines.push(oneLine(head === '' ? `问题：${oneLine(question)}` : `问题：[${head}] ${oneLine(question)}`))
  const detailText = link === '' ? oneLine(stripMarkdown(detail)) : ''
  if (detailText !== '') lines.push(detailText)
  const background = condense(context, link === '' ? QUESTION_CONTEXT_MAX : QUESTION_BRIEF_MAX, { question })
  if (background !== '') lines.push(`背景：${background}`)
  if (link !== '') lines.push(`详情：${link}`)

  const base = { ...actionBase, action: 'question' }
  const elements = [
    { tag: 'markdown', content: lines.join('\n') },
    { tag: 'markdown', element_id: 'relayHint', content: multiSelect ? MULTI_QUESTION_HINT : QUESTION_HINT },
  ]
  const optionText = (option) => {
    const labelText = truncate(oneLine(option?.label), OPTION_MAX)
    const description = oneLine(option?.description)
    return description === '' ? labelText : truncate(`${labelText} — ${description}`, OPTION_MAX + 20)
  }
  if (multiSelect) {
    elements.push({
      tag: 'form',
      name: 'relayForm',
      elements: [
        ...options.map((option, index) => ({
          tag: 'checker',
          name: `opt_${index}`,
          checked: false,
          text: { tag: 'plain_text', content: optionText(option) },
        })),
        {
          tag: 'button',
          name: 'relaySubmit',
          text: { tag: 'plain_text', content: '提交选择' },
          type: 'primary_filled',
          form_action_type: 'submit',
        },
      ],
    })
  } else {
    options.forEach((option, index) => {
      elements.push(button(optionText(option), index === 0 ? 'primary_filled' : 'default', buildActionValue({
        ...base,
        optionIndex: index,
      })))
    })
  }
  return {
    schema: '2.0',
    header: headerOf(title, 'blue'),
    body: { elements },
  }
}

/** Removes the action buttons/hint and appends the settled result. */
export function buildResolvedCard(card, resultText) {
  const copy = JSON.parse(JSON.stringify(card ?? {}))
  const elements = Array.isArray(copy.body?.elements) ? copy.body.elements : []
  copy.body = {
    ...copy.body,
    elements: [
      ...elements.filter(element =>
        element?.tag !== 'button'
        && element?.tag !== 'form'
        && element?.tag !== 'checker'
        && element?.element_id !== 'relayHint'),
      { tag: 'markdown', content: `**${oneLine(resultText)}**` },
    ],
  }
  return copy
}
