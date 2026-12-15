import { SUMMARY_SYSTEM_PROMPT, buildSummaryPrompt } from './summarize.js'

/** Optional LLM upgrade for turn summaries, owned by the host services. */
export function createLlmSummary({ ctx, settings }) {
  return async function summarizeWithLlm(text, options = {}) {
    const llm = (() => { try { return ctx.get('llm') } catch { return undefined } })()
    const selection = (() => { try { return ctx.get('agentDefaultModel')?.currentSelection?.() } catch { return undefined } })()
    if (llm === undefined || selection?.provider === undefined || selection?.model === undefined) return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(500, Number(settings.summaryLlmTimeoutMs) || 8000))
    if (typeof timer.unref === 'function') timer.unref()
    try {
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        system: SUMMARY_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: buildSummaryPrompt(text, { maxPoints: options.maxPoints }) }] }],
        maxTokens: 600,
        signal: controller.signal,
      })
      let out = ''
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') out += chunk.text
        if (chunk?.type === 'finish') break
      }
      const start = out.indexOf('{')
      const end = out.lastIndexOf('}')
      if (start < 0 || end <= start) return undefined
      return JSON.parse(out.slice(start, end + 1))
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }
}
