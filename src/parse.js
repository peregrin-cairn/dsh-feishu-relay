/** Map one Feishu reply text onto a DSH question's option labels. */
export function parseReply(text, question) {
  const reply = String(text ?? '').trim()
  if (reply === '') return null
  const options = question.options ?? []
  if (options.length === 0) return { id: question.id, selected: [], custom: reply }

  const normalized = reply.replace(/[，、;；\s]+/g, ',')
  if (/^\d+(,\d+)*$/.test(normalized)) {
    const labels = []
    for (const raw of normalized.split(',')) {
      const option = options[Number(raw) - 1]
      if (option === undefined) return null
      labels.push(option.label)
    }
    const unique = [...new Set(labels)]
    // A single-select question that receives several numbers is ambiguous: ask
    // again instead of silently keeping only the first choice.
    if (question.multiSelect !== true && unique.length > 1) return null
    return { id: question.id, selected: question.multiSelect === true ? unique : unique.slice(0, 1) }
  }
  const exact = options.find(option => option.label.trim() === reply)
  if (exact !== undefined) return { id: question.id, selected: [exact.label] }
  return { id: question.id, selected: [], custom: reply }
}
