window.__ModuleLoader__.load({
  id: 'dsh-feishu-relay',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'feishuRelay'
    const ROUTE = '/dsh-feishu-relay/notices'
    const WATCH_ROUTE = '/dsh-feishu-relay/watch'
    const POLL_MS = 2000
    const TOAST_MS = 10000
    const MAX_TOASTS = 3
    const OFFLINE_AFTER = 3
    /** Rows the traffic panel renders; the panel scrolls, so this is a paint budget. */
    const PANEL_ROWS = 200
    const PACKAGE = 'dsh-feishu-relay'
    const ROW_ID = 'dsh-feishu-relay'
    const SETTINGS_SLOT = { name: 'plugins.bundle.config', key: PACKAGE }

    /** Fill follows the state; the ring stays neutral so only the fill changes. */
    const DOT_FILL = {
      // Idle reads as an empty ring: no fill, so only the ring shows and the
      // dot keeps working on any surface colour in either theme.
      idle: 'transparent',
      watching: 'var(--dsw-alias-state-success-primary, #22c55e)',
      waiting: 'var(--dsw-alias-state-warn-primary, #f59e0b)',
      offline: 'var(--dsw-alias-state-error-primary, #ec1313)',
    }
    const DOT_RING = 'var(--dsw-alias-label-tertiary, #81858c)'

    const zh = {
      idle: '未值守',
      bridge: '飞书值守',
      waitingApproval: '审批待回复',
      waitingQuestion: '提问待回复',
      waitingApprovalHint: '在飞书引用回复 1 批准 / 2 拒绝',
      waitingQuestionHint: '在飞书引用回复选项序号',
      enableHint: '发送 /relay on 开启值守',
      toggleOn: '点击开启值守',
      toggleOff: '点击关闭值守',
      channelDown: '飞书通道断开（{time}）',
      othersWaiting: '{count} 个会话也在等回复',
      remaining: '剩余 {time}',
      panelTitle: '最近飞书往来',
      panelEmpty: '这个会话还没有往来记录',
      statePending: '待回复',
      stateDone: '已处理',
      stateExpired: '已超时',
      stateFailed: '发送失败',
      lastSent: '最近发送 {time} · {kind}',
      offline: '飞书状态失联（{time}）',
      kindQuestion: '提问',
      kindApproval: '审批',
      kindNotify: '通知',
      toastIntro: '已发到飞书',
      toastBody: '{kind}：{preview}',
      toastHintApproval: '在手机飞书引用该消息：1 批准 / 2 拒绝',
      toastHintQuestion: '在手机飞书引用该消息：回复选项序号',
      toastCopied: '已复制 1，去飞书粘贴即可',
      toastCopyFailed: '复制失败，请手动输入 1',
      toastCopy: '点击复制 1',
      close: '关闭',
      loading: '正在加载飞书状态…',
      actionFailed: '操作失败：{error}',
      settingsSummary: '常用设置',
      settingsIntro: '以下设置保存后立即生效。其余高级项仍在插件配置文件中修改。',
      settingsLoading: '正在加载配置…',
      settingsUnavailable: '当前无法读取插件配置。请确认插件已启用且设置服务可用。',
      settingsReadOnly: '当前配置为只读，无法保存修改。',
      settingsSave: '保存',
      settingsSaving: '正在保存…',
      settingsSaved: '已保存并立即生效。',
      settingsNoChanges: '没有需要保存的修改。',
      settingsSaveFailed: '保存失败：Host 拒绝了这些修改，请检查数值范围或稍后重试。',
      settingsSaveError: '保存失败：{error}',
      settingsInvalid: '请先修正标红的设置项。',
      settingsErrorNumber: '{field} 需要填写数字。',
      settingsErrorRange: '{field} 必须在 {min}–{max} 之间。',
      settingsErrorEnum: '{field} 的取值无效。',
      settingsGroupRelay: '值守与通知',
      settingsGroupApproval: '审批与超时',
      settingsGroupSummary: '消息与摘要',
      settingsGroupDocs: '飞书文档',
      setBridgeUnwatched: '接管未值守会话',
      setBridgeUnwatchedDesc: '在没有网页客户端连接时，也接管未通过 /relay on 值守的会话。保守用法可关闭。',
      setNotifyOnTurnEnd: '轮次结束通知',
      setNotifyOnTurnEndDesc: '每轮结束时推送摘要。',
      setNotifyOnError: '错误通知',
      setNotifyOnErrorDesc: '出现错误时推送。',
      setApprovalTimeoutMs: '审批超时（毫秒）',
      setApprovalTimeoutMsDesc: '等待审批回复的超时；到点后按超时策略处理。',
      setApprovalTimeoutAction: '审批超时策略',
      setApprovalTimeoutActionDesc: '超时后拒绝（fail-closed）还是继续等待。',
      setApprovalTimeoutActionReject: '拒绝',
      setApprovalTimeoutActionWait: '继续等待',
      setQuestionTimeoutMs: '提问超时（毫秒）',
      setQuestionTimeoutMsDesc: '等待回答的超时；0 表示不限时。',
      setFallbackDelayMs: '原生卡片回退延迟（毫秒）',
      setFallbackDelayMsDesc: '原生卡片弹出后多久再推飞书；0 表示立即双推。',
      setNativeTimeoutMs: '原生卡片等待上限（毫秒）',
      setNativeTimeoutMsDesc: '原生卡片最多等待多久，之后回退到飞书。',
      setBackgroundChars: '提问背景字符上限',
      setBackgroundCharsDesc: '提问卡里背景信息的最大字符数（先去 Markdown）。',
      setApprovalArgsChars: '审批参数展示字符数',
      setApprovalArgsCharsDesc: '审批卡片里展示的命令参数字符数。',
      setSummaryMode: '摘要方式',
      setSummaryModeDesc: '规则摘要、优先宿主 LLM 或关闭摘要。',
      setSummaryModeDigest: '仅规则摘要',
      setSummaryModeAuto: '智能摘要',
      setSummaryModeOff: '关闭摘要',
      setSummaryMaxPoints: '摘要要点数',
      setSummaryMaxPointsDesc: '结束通知与文档中最多保留几条要点。',
      setSummaryPointChars: '每条要点字符数',
      setSummaryPointCharsDesc: '每条要点的最大字符数。',
      setDocMode: '飞书文档模式',
      setDocModeDesc: '完整内容的归档方式：关闭、每会话一份或每会话每天一份。',
      setDocModeOff: '关闭',
      setDocModeSession: '每个会话一份',
      setDocModeDaily: '每个会话每天一份',
      setQuestionDoc: '提问写入文档',
      setQuestionDocDesc: '提问也写进在线文档，并在卡片上附直达链接。',
      setDocSectionChars: '文档正文最大字符数',
      setDocSectionCharsDesc: '写入飞书文档的正文最大字符数。',
    }
    const en = {
      idle: 'Not watched',
      bridge: 'Feishu relay',
      waitingApproval: 'Approval awaiting reply',
      waitingQuestion: 'Question awaiting reply',
      waitingApprovalHint: 'Quote it in Feishu: 1 approve / 2 reject',
      waitingQuestionHint: 'Quote it in Feishu and reply with an option number',
      enableHint: 'Send /relay on to start',
      toggleOn: 'Click to start watching',
      toggleOff: 'Click to stop watching',
      channelDown: 'Feishu channel down ({time})',
      othersWaiting: '{count} more session(s) waiting',
      remaining: '{time} left',
      panelTitle: 'Recent Feishu traffic',
      panelEmpty: 'Nothing sent from this session yet',
      statePending: 'Waiting',
      stateDone: 'Handled',
      stateExpired: 'Timed out',
      stateFailed: 'Send failed',
      lastSent: 'Last sent {time} · {kind}',
      offline: 'Feishu status unreachable ({time})',
      kindQuestion: 'Question',
      kindApproval: 'Approval',
      kindNotify: 'Notice',
      toastIntro: 'Sent to Feishu',
      toastBody: '{kind}: {preview}',
      toastHintApproval: 'Quote that message in Feishu: 1 approve / 2 reject',
      toastHintQuestion: 'Quote that message in Feishu and reply with an option number',
      toastCopied: 'Copied 1 — paste it in Feishu',
      toastCopyFailed: 'Copy failed — type 1 yourself',
      toastCopy: 'Click to copy 1',
      close: 'Close',
      loading: 'Loading Feishu status…',
      actionFailed: 'Action failed: {error}',
      settingsSummary: 'Common settings',
      settingsIntro: 'Changes below apply immediately after saving. Advanced options remain in the plugin config file.',
      settingsLoading: 'Loading settings…',
      settingsUnavailable: 'Plugin settings are unavailable. Check that the plugin is enabled and the settings service is running.',
      settingsReadOnly: 'Settings are read-only in this profile.',
      settingsSave: 'Save',
      settingsSaving: 'Saving…',
      settingsSaved: 'Saved and applied immediately.',
      settingsNoChanges: 'No changes to save.',
      settingsSaveFailed: 'Save failed: the Host rejected these changes. Check the ranges and try again.',
      settingsSaveError: 'Save failed: {error}',
      settingsInvalid: 'Fix the highlighted fields first.',
      settingsErrorNumber: '{field} must be a number.',
      settingsErrorRange: '{field} must be between {min} and {max}.',
      settingsErrorEnum: '{field} has an invalid value.',
      settingsGroupRelay: 'Watch & notifications',
      settingsGroupApproval: 'Approvals & timeouts',
      settingsGroupSummary: 'Messages & summaries',
      settingsGroupDocs: 'Feishu documents',
      setBridgeUnwatched: 'Bridge unwatched sessions',
      setBridgeUnwatchedDesc: 'Also handle sessions not watched with /relay on while no web client is connected. Turn off for conservative use.',
      setNotifyOnTurnEnd: 'Turn-end notification',
      setNotifyOnTurnEndDesc: 'Send a summary when a turn ends.',
      setNotifyOnError: 'Error notification',
      setNotifyOnErrorDesc: 'Send an alert when an error occurs.',
      setApprovalTimeoutMs: 'Approval timeout (ms)',
      setApprovalTimeoutMsDesc: 'How long to wait for an approval reply before applying the timeout action.',
      setApprovalTimeoutAction: 'Approval timeout action',
      setApprovalTimeoutActionDesc: 'Whether to reject (fail closed) or keep waiting after the timeout.',
      setApprovalTimeoutActionReject: 'Reject',
      setApprovalTimeoutActionWait: 'Keep waiting',
      setQuestionTimeoutMs: 'Question timeout (ms)',
      setQuestionTimeoutMsDesc: 'How long to wait for an answer; 0 means no limit.',
      setFallbackDelayMs: 'Native-card fallback delay (ms)',
      setFallbackDelayMsDesc: 'How long to wait after the native card before also sending to Feishu; 0 sends both immediately.',
      setNativeTimeoutMs: 'Native-card wait cap (ms)',
      setNativeTimeoutMsDesc: 'Maximum time to wait for the native card before falling back to Feishu.',
      setBackgroundChars: 'Question background limit',
      setBackgroundCharsDesc: 'Maximum background characters in a question card after stripping Markdown.',
      setApprovalArgsChars: 'Approval argument excerpt',
      setApprovalArgsCharsDesc: 'Number of command argument characters shown on an approval card.',
      setSummaryMode: 'Summary mode',
      setSummaryModeDesc: 'Rule-based digest, host LLM first, or no summary.',
      setSummaryModeDigest: 'Digest only',
      setSummaryModeAuto: 'Smart summary',
      setSummaryModeOff: 'Off',
      setSummaryMaxPoints: 'Summary bullet count',
      setSummaryMaxPointsDesc: 'Maximum number of bullet points in notifications and documents.',
      setSummaryPointChars: 'Summary bullet length',
      setSummaryPointCharsDesc: 'Maximum characters per bullet point.',
      setDocMode: 'Feishu document mode',
      setDocModeDesc: 'How full content is archived: off, one per session, or one per session per day.',
      setDocModeOff: 'Off',
      setDocModeSession: 'One per session',
      setDocModeDaily: 'One per session per day',
      setQuestionDoc: 'Write questions to docs',
      setQuestionDocDesc: 'Also write questions to the online doc and link it from the card.',
      setDocSectionChars: 'Document body limit',
      setDocSectionCharsDesc: 'Maximum characters written to a Feishu document section.',
    }

    const cap = value => value[0].toUpperCase() + value.slice(1)
    const settingField = (key, kind, extra = {}) => ({
      key,
      kind,
      labelKey: `set${cap(key)}`,
      descriptionKey: `set${cap(key)}Desc`,
      ...extra,
    })
    const settingNumber = (key, min, max) => settingField(key, 'number', { min, max })
    const settingEnum = (key, values) => settingField(key, 'enum', {
      options: values.map(value => ({ value, labelKey: `set${cap(key)}${cap(value)}` })),
    })
    const SETTINGS_GROUPS = [
      {
        id: 'relay',
        titleKey: 'settingsGroupRelay',
        fields: [
          settingField('bridgeUnwatched', 'boolean'),
          settingField('notifyOnTurnEnd', 'boolean'),
          settingField('notifyOnError', 'boolean'),
        ],
      },
      {
        id: 'approval',
        titleKey: 'settingsGroupApproval',
        fields: [
          settingNumber('approvalTimeoutMs', 1_000, 86_400_000),
          settingEnum('approvalTimeoutAction', ['reject', 'wait']),
          settingNumber('questionTimeoutMs', 0, 86_400_000),
          settingNumber('fallbackDelayMs', 0, 600_000),
          settingNumber('nativeTimeoutMs', 1_000, 86_400_000),
        ],
      },
      {
        id: 'summary',
        titleKey: 'settingsGroupSummary',
        fields: [
          settingNumber('backgroundChars', 0, 100_000),
          settingNumber('approvalArgsChars', 80, 100_000),
          settingEnum('summaryMode', ['digest', 'auto', 'off']),
          settingNumber('summaryMaxPoints', 1, 8),
          settingNumber('summaryPointChars', 20, 200),
        ],
      },
      {
        id: 'docs',
        titleKey: 'settingsGroupDocs',
        fields: [
          settingEnum('docMode', ['off', 'session', 'daily']),
          settingField('questionDoc', 'boolean'),
          settingNumber('docSectionChars', 500, 50_000),
        ],
      },
    ]

    function settingsDraft(values) {
      const draft = {}
      for (const group of SETTINGS_GROUPS) {
        for (const field of group.fields) {
          const value = values?.[field.key]
          if (field.kind === 'boolean') draft[field.key] = value === true
          else if (value === undefined || value === null) draft[field.key] = ''
          else draft[field.key] = String(value)
        }
      }
      return draft
    }

    function collectSettingsOps(draft, accepted) {
      const ops = []
      const errors = {}
      for (const group of SETTINGS_GROUPS) {
        for (const field of group.fields) {
          const raw = draft?.[field.key]
          let value
          if (field.kind === 'boolean') {
            if (typeof raw !== 'boolean') { errors[field.key] = { code: 'boolean' }; continue }
            value = raw
          } else if (field.kind === 'number') {
            const text = typeof raw === 'string' ? raw.trim() : raw
            if (text === '' || text === null || text === undefined) { errors[field.key] = { code: 'number' }; continue }
            const parsed = Number(text)
            if (!Number.isFinite(parsed)) { errors[field.key] = { code: 'number' }; continue }
            if (parsed < field.min || parsed > field.max) {
              errors[field.key] = { code: 'range', min: field.min, max: field.max }
              continue
            }
            value = parsed
          } else {
            const candidate = raw
            if (!field.options.some(option => option.value === candidate)) { errors[field.key] = { code: 'enum' }; continue }
            value = candidate
          }
          const previous = accepted?.[field.key]
          const unchanged = field.kind === 'number'
            ? typeof previous === 'number' && previous === value
            : previous === value
          if (!unchanged) ops.push({ op: 'set', path: [field.key], value })
        }
      }
      const ok = Object.keys(errors).length === 0
      return { ok, ops: ok ? ops : [], errors }
    }

    async function submitSettings(form, draft, accepted) {
      const result = collectSettingsOps(draft, accepted)
      if (!result.ok) return { status: 'invalid', errors: result.errors }
      if (result.ops.length === 0) return { status: 'unchanged' }
      try {
        const acceptedWrite = await form.mutate(result.ops, form.state?.revision)
        return { status: acceptedWrite === true ? 'saved' : 'refused' }
      } catch (error) {
        return { status: 'failed', message: String(error instanceof Error ? error.message : error) }
      }
    }

    function withoutError(errors, key) {
      if (!(key in errors)) return errors
      const next = { ...errors }
      delete next[key]
      return next
    }

    function settingErrorMessage(t, field, error) {
      const name = t(field.labelKey)
      if (error.code === 'number') return t('settingsErrorNumber', { field: name })
      if (error.code === 'range') return t('settingsErrorRange', { field: name, min: error.min, max: error.max })
      return t('settingsErrorEnum', { field: name })
    }

    /** One poller for the whole page; both slot entries read this store. */
    function createStore() {
      let data = { rev: 0, notices: [], watching: [], loaded: false }
      // Rev watermark of the last poll this page has already accounted for, and
      // the ids it has already toasted. Both survive a dismissal, so closing a
      // toast (or its auto-dismiss) never makes the same request pop again.
      let lastSeenRev = -1
      let announced = new Set()
      let failures = 0
      let failingSince = 0
      let active = null
      let actionError = null
      let lastTrigger = null
      let disposed = false
      const toasts = []
      const listeners = new Set()
      // The panel is rendered by a frame-level overlay entry, because the
      // composer owns a compositing layer: a fixed child of the dock would be
      // positioned against the composer, not the viewport.
      let panel = { open: false, sessionId: '', anchor: { left: 12, bottom: 120 } }

      const emit = () => { for (const listener of [...listeners]) listener() }

      function get() {
        return { data, failures, failingSince, panel, actionError, toasts: toasts.map(item => ({ ...item })) }
      }

      function openPanel(sessionId, rect, trigger) {
        lastTrigger = trigger ?? null
        const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth
        const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight
        panel = {
          open: true,
          sessionId,
          anchor: {
            left: Math.max(12, Math.min(rect.left, viewportWidth - 456)),
            bottom: Math.max(12, viewportHeight - rect.top + 8),
          },
        }
        emit()
      }

      function closePanel() {
        if (!panel.open) return
        panel = { ...panel, open: false }
        const trigger = lastTrigger
        lastTrigger = null
        emit()
        if (trigger !== null && trigger !== undefined && typeof trigger.focus === 'function') trigger.focus()
      }

      /** Switch this session's relay on or off; the next poll reconciles state. */
      async function setWatched(sessionId, watched) {
        let failure
        try {
          const response = await fetch(WATCH_ROUTE, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, watched }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
        }
        actionError = failure ?? null
        await refresh({ force: true })
        emit()
      }

      function subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }

      async function refresh(options = {}) {
        if (disposed) return
        if (active !== null) {
          if (!options.force) return active
          try { await active } catch { /* previous request failed; start a fresh one */ }
          if (disposed) return
          if (active !== null) return active
        }
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 10000)
        const task = (async () => {
          try {
            const response = await fetch(ROUTE, {
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const body = await response.json()
            if (disposed) return
            const next = {
              rev: Number(body?.rev) || 0,
              notices: Array.isArray(body?.notices) ? body.notices : [],
              watching: Array.isArray(body?.watching) ? body.watching.map(String) : [],
              channel: body?.channel === 'ready' ? 'ready' : 'down',
              approvalTimeoutMs: Number(body?.approvalTimeoutMs) > 0 ? Number(body.approvalTimeoutMs) : 600000,
              webPollMs: Number(body?.webPollMs) > 0 ? Number(body.webPollMs) : POLL_MS,
              webToastMs: Number(body?.webToastMs) > 0 ? Number(body.webToastMs) : TOAST_MS,
              loaded: true,
            }
            failures = 0
            failingSince = 0
            // A plugin reload restarts the host revision counter at zero; without
            // this reset every later request would sit below the old watermark and
            // never raise a toast.
            if (lastSeenRev >= 0 && next.rev < lastSeenRev) {
              lastSeenRev = next.rev
              announced = new Set(next.notices.map(notice => notice.id))
            }
            if (lastSeenRev < 0) {
              // First frame: hydrate the status bar only, never replay old toasts.
              lastSeenRev = next.rev
              for (const notice of next.notices) announced.add(notice.id)
            } else {
              for (const notice of next.notices) {
                if (notice.rev <= lastSeenRev) continue
                if (notice.state !== 'pending') continue
                if (notice.kind !== 'question' && notice.kind !== 'approval') continue
                if (announced.has(notice.id)) continue
                announced.add(notice.id)
                toasts.push({ id: notice.id, kind: notice.kind, title: notice.title, preview: notice.preview })
                while (toasts.length > MAX_TOASTS) toasts.shift()
              }
              lastSeenRev = Math.max(lastSeenRev, next.rev)
            }
            data = next
            emit()
          } catch {
            if (disposed) return
            failures += 1
            if (failingSince === 0) failingSince = Date.now()
            emit()
          } finally {
            clearTimeout(timeout)
          }
        })()
        const tracked = task.finally(() => { if (active === tracked) active = null })
        active = tracked
        return tracked
      }

      function dismiss(id) {
        const index = toasts.findIndex(item => item.id === id)
        if (index >= 0) { toasts.splice(index, 1); emit() }
      }

      function dispose() { disposed = true; listeners.clear(); announced = new Set() }

      return { get, subscribe, refresh, dismiss, dispose, setWatched, openPanel, closePanel }
    }

    function useStore(store) {
      const [, bump] = React.useState(0)
      React.useEffect(() => store.subscribe(() => bump(value => value + 1)), [store])
      return store.get()
    }

    function clockOf(ms) {
      const date = new Date(Number(ms) || Date.now())
      return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    }

    function elapsedOf(ms) {
      const total = Math.max(0, Math.floor((Date.now() - (Number(ms) || 0)) / 1000))
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      return `${minutes}:${String(seconds).padStart(2, '0')}`
    }

    function kindLabel(t, kind) {
      if (kind === 'approval') return t('kindApproval')
      if (kind === 'question') return t('kindQuestion')
      return t('kindNotify')
    }

    function stateLabel(t, state) {
      if (state === 'pending') return t('statePending')
      if (state === 'expired') return t('stateExpired')
      if (state === 'failed') return t('stateFailed')
      return t('stateDone')
    }

    function durationOf(ms) {
      const total = Math.max(0, Math.floor(Number(ms) / 1000))
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
    }

    /** Recent Feishu traffic for the pill, opened by clicking its text. */
    function FeishuPanel({ items, t, anchor, onClose }) {
      const truncated = items.length > PANEL_ROWS
      const rows = items.slice(truncated ? -PANEL_ROWS : 0).reverse()
      // Newest first, and only the newest are dropped: reading older traffic must
      // not depend on how much of it arrived today.
      const scroller = React.useRef(null)
      const fromEnd = React.useRef(0)
      React.useEffect(() => {
        const node = scroller.current
        if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
      }, [])
      React.useLayoutEffect(() => {
        const node = scroller.current
        if (node === null || node === undefined) return
        // Rows are prepended, so an open panel would otherwise shift the history
        // under the reader every time one more notice went out.
        if (fromEnd.current > 0) node.scrollTop = node.scrollHeight - node.clientHeight - fromEnd.current
      })
      return h('div', {
        role: 'dialog',
        'aria-label': t('panelTitle'),
        id: 'dsh-feishu-relay-panel',
        tabIndex: -1,
        className: 'dfr-panel',
        ref: scroller,
        onScroll: (event) => {
          const node = event.currentTarget
          fromEnd.current = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop)
        },
        style: { left: anchor.left, bottom: anchor.bottom },
      },
        h('div', { className: 'dfr-title' },
          h('span', null, t('panelTitle')),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
            h('span', { className: 'dfr-value' }, truncated ? `${rows.length}/${items.length}` : String(rows.length)),
            h('button', { type: 'button', className: 'dfr-close', 'aria-label': t('close'), onClick: onClose }, '×'),
          ),
        ),
        h('div', { className: 'dfr-rule' }),
        rows.length === 0
          ? h('div', { className: 'dfr-note' }, t('panelEmpty'))
          : h('div', { className: 'dfr-values' }, rows.map(item => h('div', { key: item.id, className: 'dfr-item' },
            h('span', { className: 'dfr-when' }, `${clockOf(item.at)} · ${kindLabel(t, item.kind)}`),
            h('span', { className: 'dfr-state' }, stateLabel(t, item.state)),
            h('span', { className: 'dfr-note', title: item.preview || item.title || '' }, item.preview || item.title || ''),
          ))),
      )
    }

    /**
     * The frame-level host of that panel. It lives in `shell.overlay` so its
     * `position: fixed` resolves against the viewport instead of the composer.
     */
    function PanelOverlay({ store, t }) {
      const { data, panel } = useStore(store)
      React.useEffect(() => {
        if (!panel.open || typeof document === 'undefined') return undefined
        const onPointerDown = (event) => {
          const node = event.target instanceof Element
            ? event.target.closest('[data-dfr-panel], [data-dfr-trigger]')
            : null
          if (node !== null) return
          store.closePanel()
        }
        const onKeyDown = (event) => { if (event.key === 'Escape') store.closePanel() }
        const onViewport = () => store.closePanel()
        const onScroll = (event) => {
          const node = event.target instanceof Element
            ? event.target.closest('[data-dfr-panel]')
            : null
          if (node !== null) return
          store.closePanel()
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        window.addEventListener('resize', onViewport)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('resize', onViewport)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [panel.open, store])

      if (!panel.open) return null
      const items = data.notices.filter(item => item.sessionId === panel.sessionId)
      return h('div', { 'data-dfr-panel': '', style: { pointerEvents: 'auto' } },
        h(FeishuPanel, { items, t, anchor: panel.anchor, onClose: store.closePanel }))
    }

    function StatusPill({ sessionId, store, t }) {
      const { data, failures, failingSince, panel, actionError } = useStore(store)
      const triggerRef = React.useRef(null)
      const [, tick] = React.useState(0)
      const open = panel.open && panel.sessionId === sessionId

      const watched = data.watching.indexOf(sessionId) >= 0
      const mine = data.notices.filter(item => item.sessionId === sessionId)
      const waiting = mine.filter(item =>
        item.state === 'pending' && (item.kind === 'question' || item.kind === 'approval'))
      React.useEffect(() => {
        if (waiting.length === 0) return undefined
        const timer = setInterval(() => tick(value => value + 1), 1000)
        return () => clearInterval(timer)
      }, [waiting.length > 0])
      const elsewhere = data.notices.filter(item =>
        item.sessionId !== sessionId
        && item.state === 'pending'
        && (item.kind === 'question' || item.kind === 'approval'))
      const last = mine.length === 0 ? undefined : mine[mine.length - 1]
      const channelDown = data.channel === 'down'

      let tone = 'idle'
      let main
      let elapsed
      let secondary
      if (failures >= OFFLINE_AFTER) {
        tone = 'offline'
        main = t('offline', { time: clockOf(failingSince || Date.now()) })
      } else if (data.loaded !== true) {
        tone = 'idle'
        main = t('loading')
      } else if (channelDown) {
        tone = 'offline'
        main = t('channelDown', { time: clockOf(Date.now()) })
      } else if (!watched) {
        tone = 'idle'
        main = t('idle')
        secondary = t('enableHint')
      } else if (waiting.length > 0) {
        tone = 'waiting'
        const head = waiting[0]
        main = head.kind === 'approval' ? t('waitingApproval') : t('waitingQuestion')
        elapsed = head.kind === 'approval'
          ? t('remaining', {
            time: durationOf(Number(head.at) + (Number(data.approvalTimeoutMs) || 600000) - Date.now()),
          })
          : elapsedOf(head.at)
        secondary = head.kind === 'approval' ? t('waitingApprovalHint') : t('waitingQuestionHint')
      } else {
        tone = 'watching'
        main = t('bridge')
        if (last !== undefined) secondary = t('lastSent', { time: clockOf(last.at), kind: kindLabel(t, last.kind) })
      }
      if (actionError !== null && actionError !== undefined) {
        secondary = t('actionFailed', { error: actionError })
      } else if (elsewhere.length > 0) {
        secondary = `${t('othersWaiting', { count: elsewhere.length })}${secondary === undefined ? '' : ` · ${secondary}`}`
      }

      const togglePanel = () => {
        if (open) { store.closePanel(); return }
        const rect = triggerRef.current?.getBoundingClientRect()
        if (rect !== undefined) store.openPanel(sessionId, rect, triggerRef.current)
      }

      return h('div', {
        role: 'status',
        'aria-live': 'polite',
        'data-relay-tone': tone,
        className: 'dfr-row',
      },
        h('button', {
          type: 'button',
          className: 'dfr-pill dfr-ring',
          title: watched ? t('toggleOff') : t('toggleOn'),
          'aria-pressed': watched,
          onClick: () => { void store.setWatched(sessionId, !watched) },
        },
          h('span', {
            'aria-hidden': true,
            style: {
              flex: '0 0 auto',
              boxSizing: 'border-box',
              width: 12,
              height: 12,
              borderRadius: '50%',
              // The host theme smooths every element to superellipse(1.5); a full
              // round shape has to opt back into circular corners explicitly.
              cornerShape: 'round',
              border: `1.5px solid ${DOT_RING}`,
              background: DOT_FILL[tone],
              boxShadow: tone === 'waiting' ? `0 0 0 3px color-mix(in srgb, ${DOT_FILL[tone]} 18%, transparent)` : 'none',
            },
          }),
        ),
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'dfr-pill',
          'data-dfr-trigger': '',
          title: t('panelTitle'),
          'aria-label': t('panelTitle'),
          'aria-expanded': open,
          'aria-controls': 'dsh-feishu-relay-panel',
          onClick: togglePanel,
        },
          // The label is the live text; the ticking clock stays out of the live
          // region so a screen reader does not re-announce the row every second.
          h('span', { style: { flex: '0 0 auto' } }, main),
          elapsed === undefined
            ? null
            : h('span', { 'aria-hidden': true, style: { flex: '0 0 auto' } }, `（${elapsed}）`),
          secondary === undefined
            ? null
            : h('span', {
              style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
            }, `· ${secondary}`),
        ),
      )
    }

    function Toast({ item, store, t, durationMs = TOAST_MS }) {
      const [copyState, setCopyState] = React.useState('idle')
      const [paused, setPaused] = React.useState(false)
      React.useEffect(() => {
        if (paused) return undefined
        const timer = setTimeout(() => store.dismiss(item.id), durationMs)
        return () => clearTimeout(timer)
      }, [item.id, store, paused, copyState, durationMs])

      const body = item.preview === undefined || item.preview === ''
        ? String(item.title ?? '')
        : String(item.preview)

      // Only an approval has an unambiguous "1" (approve). A question's numbers
      // depend on its own options, so that toast stays read-only.
      const canCopy = item.kind === 'approval'
      const hint = copyState === 'copied'
        ? t('toastCopied')
        : copyState === 'failed'
          ? t('toastCopyFailed')
          : item.kind === 'approval' ? t('toastHintApproval') : t('toastHintQuestion')

      const copy = async () => {
        if (!canCopy) return
        try {
          await navigator.clipboard.writeText('1')
          setCopyState('copied')
        } catch {
          setCopyState('failed')
        }
      }

      return h('div', {
        role: 'alert',
        onMouseEnter: () => setPaused(true),
        onMouseLeave: () => setPaused(false),
        onFocus: () => setPaused(true),
        onBlur: () => setPaused(false),
        style: {
          pointerEvents: 'auto',
          maxWidth: 'min(340px, calc(100vw - 48px))',
          padding: '10px 12px',
          borderRadius: 10,
          display: 'flex',
          gap: 8,
          alignItems: 'flex-start',
          fontSize: 13,
          lineHeight: 1.45,
          background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
          color: 'var(--dsw-alias-label-primary, #0f1115)',
          boxShadow: '0 8px 24px var(--dsw-alias-bg-mask-2, rgba(0, 0, 0, 0.12))',
          border: '1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08))',
        },
      },
        h('div', {
          ...(canCopy ? { role: 'button', tabIndex: 0 } : {}),
          title: canCopy ? t('toastCopy') : undefined,
          onClick: copy,
          onKeyDown: (event) => {
            if (!canCopy) return
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void copy() }
          },
          style: { flex: 1, minWidth: 0, cursor: canCopy ? 'pointer' : 'default' },
        },
          h('div', { style: { fontWeight: 600, marginBottom: 2 } }, t('toastIntro')),
          h('div', { style: { opacity: 0.9, wordBreak: 'break-word' } },
            t('toastBody', { kind: kindLabel(t, item.kind), preview: body })),
          h('div', { style: { opacity: 0.6, marginTop: 4 } }, hint),
        ),
        h('button', {
          type: 'button',
          className: 'dfr-close',
          'aria-label': t('close'),
          onClick: () => store.dismiss(item.id),
        }, '×'),
      )
    }

    function ToastHost({ store, t }) {
      const { toasts, data } = useStore(store)
      if (toasts.length === 0) return null
      const durationMs = Number(data.webToastMs) > 0 ? Number(data.webToastMs) : TOAST_MS
      return h('div', {
        style: {
          position: 'fixed',
          right: 'calc(24px + env(safe-area-inset-right, 0px))',
          bottom: 'calc(96px + env(safe-area-inset-bottom, 0px))',
          zIndex: 60,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          pointerEvents: 'none',
        },
      }, toasts.map(item => h(Toast, { key: item.id, item, store, t, durationMs })))
    }

    function useConfigFormSnapshot(form) {
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
      React.useEffect(() => {
        let current = true
        setSnapshot(form.getSnapshot())
        const unsubscribe = form.subscribe(() => {
          if (current) setSnapshot(form.getSnapshot())
        })
        return () => { current = false; unsubscribe() }
      }, [form])
      return snapshot
    }

    function RelaySettings({ form, t }) {
      const state = useConfigFormSnapshot(form)
      const accepted = state?.status === 'ready' ? state.value : undefined
      const revision = state?.revision
      const writable = state?.writable === true
      const [draft, setDraft] = React.useState(() => accepted !== undefined ? settingsDraft(accepted) : null)
      const [errors, setErrors] = React.useState({})
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState(null)

      React.useEffect(() => {
        if (accepted === undefined) return
        setDraft(settingsDraft(accepted))
        setErrors({})
      }, [revision])

      if (accepted === undefined || draft === null) {
        const key = state?.status === 'loading' || state === undefined ? 'settingsLoading' : 'settingsUnavailable'
        return h('div', { className: 'dfr-settings' },
          h('p', { className: 'dfr-settings-note', role: 'status' }, t(key)))
      }

      const updateField = (key, value) => {
        setDraft(current => current === null ? current : { ...current, [key]: value })
        setErrors(current => withoutError(current, key))
        setNotice(null)
      }

      const save = async () => {
        if (form === undefined || accepted === undefined || draft === null || saving || !writable) return
        setSaving(true)
        setNotice(null)
        const pageForm = {
          state: { revision },
          mutate: (ops, expectedRevision) => form.mutate(ops, expectedRevision),
        }
        const result = await submitSettings(pageForm, draft, accepted)
        setSaving(false)
        if (result.status === 'invalid') {
          setErrors(result.errors)
          setNotice({ kind: 'error', text: t('settingsInvalid') })
        } else if (result.status === 'unchanged') {
          setErrors({})
          setNotice({ kind: 'info', text: t('settingsNoChanges') })
        } else if (result.status === 'saved') {
          setErrors({})
          setNotice({ kind: 'success', text: t('settingsSaved') })
        } else if (result.status === 'refused') {
          setErrors({})
          setNotice({ kind: 'error', text: t('settingsSaveFailed') })
        } else {
          setErrors({})
          setNotice({ kind: 'error', text: t('settingsSaveError', { error: result.message ?? '' }) })
        }
      }

      const disabled = !writable || saving
      const groups = SETTINGS_GROUPS.map(group => h('section', {
        key: group.id,
        className: 'dfr-settings-group',
      },
        h('h4', { className: 'dfr-settings-group-title' }, t(group.titleKey)),
        h('div', { className: 'dfr-settings-fields' }, group.fields.map(field => {
          const id = `dfr-setting-${field.key}`
          const error = errors[field.key]
          const message = error === undefined ? null : settingErrorMessage(t, field, error)
          if (field.kind === 'boolean') {
            return h('label', { key: field.key, className: 'dfr-setting-check', htmlFor: id },
              h('input', {
                id,
                type: 'checkbox',
                checked: draft[field.key] === true,
                disabled,
                onChange: event => updateField(field.key, event?.target?.checked === true),
              }),
              h('span', { className: 'dfr-setting-checktext' },
                h('span', { className: 'dfr-setting-label' }, t(field.labelKey)),
                h('span', { className: 'dfr-setting-desc' }, t(field.descriptionKey)),
                message === null ? null : h('span', { className: 'dfr-setting-error', role: 'alert' }, message)))
          }
          const control = field.kind === 'number'
            ? h('input', {
                id,
                className: 'dfr-setting-input',
                type: 'number',
                inputMode: 'numeric',
                min: field.min,
                max: field.max,
                step: 'any',
                value: draft[field.key] ?? '',
                disabled,
                'aria-invalid': error === undefined ? undefined : 'true',
                onChange: event => updateField(field.key, event?.target?.value ?? ''),
              })
            : h('select', {
                id,
                className: 'dfr-setting-input',
                value: draft[field.key] ?? '',
                disabled,
                'aria-invalid': error === undefined ? undefined : 'true',
                onChange: event => updateField(field.key, event?.target?.value ?? ''),
              }, field.options.map(option => h('option', { key: option.value, value: option.value }, t(option.labelKey))))
          return h('div', { key: field.key, className: 'dfr-setting' },
            h('label', { className: 'dfr-setting-label', htmlFor: id }, t(field.labelKey)),
            control,
            h('p', { className: 'dfr-setting-desc' }, t(field.descriptionKey)),
            message === null ? null : h('p', { className: 'dfr-setting-error', role: 'alert' }, message))
        }))
      ))

      return h('div', { className: 'dfr-settings', 'data-dfr-settings': '' },
        h('p', { className: 'dfr-settings-intro' }, t('settingsIntro')),
        writable ? null : h('p', { className: 'dfr-settings-note', role: 'status' }, t('settingsReadOnly')),
        ...groups,
        h('div', { className: 'dfr-settings-actions' },
          h('button', {
            type: 'button',
            className: 'dfr-settings-save',
            disabled: disabled,
            onClick: () => { void save() },
          }, saving ? t('settingsSaving') : t('settingsSave')),
          notice === null ? null : h('span', {
            className: `dfr-settings-notice dfr-settings-notice-${notice.kind}`,
            role: notice.kind === 'error' ? 'alert' : 'status',
          }, notice.text)))
    }

    function registerSettingsPage(ctx, t, form) {
      return ctx.configForms.whileServed([ROW_ID], () => ctx.slots.inject(SETTINGS_SLOT.name, () => ctx.slots.register({
        ...SETTINGS_SLOT,
        locale: NS,
      }, (props) => {
        if (props?.view === 'summary') return t('settingsSummary')
        return h(RelaySettings, { form, t })
      })))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-feishu-relay: locale')
        const t = ctx.locale.bind(NS)
        const store = createStore()
        const settingsForm = ctx.configForms.get(ROW_ID)
        ctx.effect(() => registerSettingsPage(ctx, t, settingsForm), 'dsh-feishu-relay: settings tab')

        // Plugin-owned stylesheet: hover and expanded states cannot be expressed
        // as inline styles. Class names are namespaced so they cannot collide
        // with host rules, and the element leaves with this plugin.
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {}
          const sheet = document.createElement('style')
          sheet.setAttribute('data-dsh-feishu-relay', '')
          sheet.textContent = `
            .dfr-row { display: inline-flex; align-items: center; max-width: 100%; min-width: 0; }
            .dfr-pill {
              display: inline-flex; align-items: center; gap: 6px; box-sizing: border-box;
              max-width: 100%; min-width: 0; padding: 1px 8px; border: none;
              border-radius: var(--dsw-radius-sm); background: transparent;
              color: var(--dsw-alias-label-tertiary);
              font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
              line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
              font-variant-numeric: tabular-nums; white-space: nowrap;
              text-align: left; cursor: default;
            }
            .dfr-ring { padding: 1px 2px; }
            button.dfr-pill { cursor: pointer; }
            button.dfr-pill[aria-expanded='true'] {
              background: var(--dsw-alias-interactive-bg-hover);
              color: var(--dsw-alias-label-secondary);
            }
            @media (hover: hover) {
              button.dfr-pill:hover {
                background: var(--dsw-alias-interactive-bg-hover);
                color: var(--dsw-alias-label-secondary);
              }
            }
            .dfr-panel {
              position: fixed; z-index: 1100; box-sizing: border-box;
              width: max-content;
              min-width: min(300px, calc(100vw - 24px));
              max-width: min(440px, calc(100vw - 24px));
              padding: 16px; border: 0; border-radius: var(--dsw-radius-lg);
              background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));
              backdrop-filter: var(--dsw-menu-backdrop-filter, none);
              --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
              box-shadow: var(--dsw-elevation-prominent, 0 8px 24px var(--dsw-alias-bg-mask-2));
              font-size: 12px; line-height: 18px;
              color: var(--dsw-alias-label-secondary); cursor: default;
              max-height: calc(100dvh - 24px);
              overflow-x: hidden; overflow-y: auto;
            }
            .dfr-title {
              display: flex; justify-content: space-between; align-items: center; gap: 16px;
              margin-bottom: 8px; color: var(--dsw-alias-label-primary); font-weight: 500;
            }
            .dfr-panel:focus { outline: none; }
            .dfr-close {
              display: inline-flex; align-items: center; justify-content: center;
              min-width: 32px; min-height: 32px; padding: 4px; border: 0;
              border-radius: var(--dsw-radius-sm); background: transparent;
              color: inherit; opacity: 0.6; cursor: pointer; font-size: 18px; line-height: 1;
            }
            .dfr-close:hover { opacity: 1; background: var(--dsw-alias-interactive-bg-hover); }
            @media (pointer: coarse) {
              .dfr-pill { min-height: 44px; }
              .dfr-ring { min-width: 44px; min-height: 44px; justify-content: center; }
              .dfr-close { min-width: 44px; min-height: 44px; }
            }
            .dfr-value { font-variant-numeric: tabular-nums; }
            .dfr-rule { margin-bottom: 10px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
            .dfr-values { display: flex; flex-direction: column; gap: 6px; }
            .dfr-item { display: grid; grid-template-columns: minmax(76px, auto) minmax(0, 1fr); gap: 2px 16px; }
            .dfr-when { color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
            .dfr-state { color: var(--dsw-alias-label-secondary); text-align: right; font-variant-numeric: tabular-nums; }
            .dfr-note {
              grid-column: 1 / -1; overflow: hidden; text-overflow: ellipsis;
              white-space: nowrap; color: var(--dsw-alias-label-tertiary);
            }
            .dfr-settings { display: flex; flex-direction: column; gap: 16px; max-width: 720px; padding: 4px 0 8px; }
            .dfr-settings-intro, .dfr-settings-note {
              margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px;
            }
            .dfr-settings-group { display: flex; flex-direction: column; gap: 8px; }
            .dfr-settings-group-title {
              margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 20px;
            }
            .dfr-settings-fields { display: flex; flex-direction: column; }
            .dfr-setting { display: flex; flex-direction: column; gap: 5px; padding: 12px 0; }
            .dfr-setting + .dfr-setting { border-top: 0.5px solid var(--dsw-alias-border-l2); }
            .dfr-setting-label { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 18px; }
            .dfr-setting-desc { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
            .dfr-setting-input {
              box-sizing: border-box; width: 100%; height: 34px; padding: 0 12px;
              border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md);
              background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary);
              font: inherit; font-size: 13px; line-height: 1.5;
            }
            .dfr-setting-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
            .dfr-setting-input:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
            .dfr-setting-input[aria-invalid='true'] { border-color: var(--dsw-alias-state-error-primary); }
            .dfr-setting-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }
            .dfr-setting-check { display: flex; align-items: flex-start; gap: 10px; padding: 12px 0; cursor: pointer; }
            .dfr-setting-check + .dfr-setting-check,
            .dfr-setting-check + .dfr-setting,
            .dfr-setting + .dfr-setting-check { border-top: 0.5px solid var(--dsw-alias-border-l2); }
            .dfr-setting-check input {
              box-sizing: border-box; flex: none; width: 16px; height: 16px; margin: 2px 0 0;
              accent-color: var(--dsw-alias-state-business-primary, #4f6ef7); cursor: pointer;
            }
            .dfr-setting-check input:disabled { cursor: default; }
            .dfr-setting-checktext { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
            .dfr-setting-check input:disabled ~ .dfr-setting-checktext { color: var(--dsw-alias-label-tertiary); }
            .dfr-settings-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding-top: 4px; }
            .dfr-settings-save {
              box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
              height: 36px; padding: 0 16px; border: none; border-radius: var(--dsw-radius-md);
              background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground);
              font: inherit; font-size: 14px; line-height: 22px; cursor: pointer;
            }
            .dfr-settings-save:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
            .dfr-settings-save:disabled { cursor: not-allowed; opacity: 0.4; }
            .dfr-settings-notice { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
            .dfr-settings-notice-error { color: var(--dsw-alias-state-error-primary); }
            .dfr-settings-notice-success { color: var(--dsw-alias-state-success-primary); }
            @media (pointer: coarse) {
              .dfr-settings-save { min-height: 44px; }
            }
          `
          document.head.appendChild(sheet)
          return () => { sheet.remove() }
        }, 'dsh-feishu-relay: styles')

        ctx.effect(() => {
          // Self-scheduling loop: the interval comes from the host payload, so a
          // configured cadence applies without a rebuild.
          let stopped = false
          let timer
          const schedule = () => {
            if (stopped) return
            const configured = Number(store.get().data.webPollMs)
            const delay = configured > 0 ? configured : POLL_MS
            timer = setTimeout(() => {
              if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void store.refresh()
              schedule()
            }, delay)
            if (typeof timer.unref === 'function') timer.unref()
          }
          const onVisibility = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'hidden') void store.refresh()
          }
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
          void store.refresh()
          schedule()
          return () => {
            stopped = true
            clearTimeout(timer)
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
            store.dispose()
          }
        }, 'dsh-feishu-relay: notice polling')

        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-feishu-relay.status',
          order: 5,
          locale: NS,
        }, (props) => h(StatusPill, { sessionId: String(props?.sessionId ?? ''), store, t }))), 'dsh-feishu-relay: status pill')

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-feishu-relay.toast',
          locale: NS,
        }, () => h(ToastHost, { store, t }))), 'dsh-feishu-relay: toasts')

        // The panel rides the frame-level overlay so `position: fixed` resolves
        // against the viewport; the dock's composer layer would offset it.
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-feishu-relay.panel',
          locale: NS,
        }, () => h(PanelOverlay, { store, t }))), 'dsh-feishu-relay: panel')

        ctx.logger?.info?.('[dsh-feishu-relay] web half mounted')
      },
      __testing: {
        PACKAGE,
        ROW_ID,
        SETTINGS_SLOT,
        SETTINGS_GROUPS,
        settingsDraft,
        collectSettingsOps,
        submitSettings,
        registerSettingsPage,
        dictionaries: { zh, en },
      },
    }
  },
})
