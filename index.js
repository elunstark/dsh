/**
 * Host half of the message clock.
 *
 * 1. Publishes the current local time as runtime context, so every model step
 *    (every message the model answers) is stamped with "now".
 * 2. Adds timer tools (`set_timer` / `list_timers` / `cancel_timer`) that wrap
 *    the host `schedule` service: the reminder is durable, bound to the current
 *    session, and fires even after a restart.
 */

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function two(value) {
  return String(value).padStart(2, '0')
}

/** "2026-11-01 周日 09:33:11 UTC+08:00 [Asia/Shanghai] (epoch 1762…)" */
export function formatLocalTime(date = new Date()) {
  const minutes = -date.getTimezoneOffset()
  const sign = minutes >= 0 ? '+' : '-'
  const absolute = Math.abs(minutes)
  const zone = typeof Intl === 'object' && Intl.DateTimeFormat
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : 'local'
  const offset = `UTC${sign}${two(Math.floor(absolute / 60))}:${two(absolute % 60)}`
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
  return `${day} ${WEEKDAYS[date.getDay()]} ${clock} ${offset} [${zone}] (epoch ${Math.floor(date.getTime() / 1000)})`
}

/** "12:34:56" */
function clockOf(date) {
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

/** Plain text of one logged message, whatever block shape it uses. */
function textOfMessage(message) {
  if (!message) return ''
  if (typeof message.text === 'string') return message.text
  const blocks = Array.isArray(message.content) ? message.content : []
  const parts = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[图片]')
    else if (block.type === 'file') parts.push('[文件]')
    else if (block.type === 'tool-call') parts.push(`[调用 ${block.name ?? '工具'}]`)
  }
  return parts.join(' ')
}

/** One-line excerpt for tool output. */
function previewOf(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= 60) return flat
  return `${flat.slice(0, 60)}…`
}

/** Human readable duration, e.g. 3720 -> "1 小时 2 分钟". */
function humanDuration(seconds) {
  const total = Math.round(seconds)
  const parts = []
  const units = [
    ['天', 86400],
    ['小时', 3600],
    ['分钟', 60],
    ['秒', 1],
  ]
  let rest = total
  for (const [name, size] of units) {
    if (rest >= size) {
      const count = Math.floor(rest / size)
      rest -= count * size
      parts.push(`${count} ${name}`)
    }
  }
  return parts.join(' ') || '0 秒'
}

const UNIT_SECONDS = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  秒: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  分: 60,
  分钟: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  小时: 3600,
  时: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  天: 86400,
}

/**
 * Parse a delay written the way people type it: "10m", "90s", "1h30m",
 * "1.5小时", "25". A bare number means minutes. Returns seconds (integer >= 1).
 */
export function parseDelay(input) {
  const text = String(input ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!text) throw new Error('必须给出时间，例如 "10m"（10 分钟）、"90s"、"1h30m"、"2 小时"。')
  if (/^\d+(\.\d+)?$/.test(text)) {
    return Math.max(1, Math.round(Number(text) * 60))
  }
  const pattern = /(\d+(?:\.\d+)?)\s*([a-z\u4e00-\u9fa5]+)/g
  let total = 0
  let matched = 0
  let cursor = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (match.index !== cursor && text.slice(cursor, match.index).trim() !== '') {
      throw new Error(`看不懂 "${input}"，请用 "10m"、"90s"、"1h30m" 这样的写法。`)
    }
    cursor = match.index + match[0].length
    const unit = UNIT_SECONDS[match[2]]
    if (!unit) {
      throw new Error(`不认识单位 "${match[2]}"，可用 s/m/h/d（秒/分/时/天）。`)
    }
    total += Number(match[1]) * unit
    matched += 1
  }
  if (matched === 0 || text.slice(cursor).trim() !== '') {
    throw new Error(`看不懂 "${input}"，请用 "10m"、"90s"、"1h30m" 这样的写法。`)
  }
  return Math.max(1, Math.round(total))
}

/** Parse "HH:mm" / "HH:mm:ss" / "YYYY-MM-DD HH:mm" into a future Date. */
export function parseClock(input, now = new Date()) {
  const text = String(input ?? '').trim().replace(/\s+/g, ' ')
  let match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (match) {
    const target = new Date(now)
    target.setSeconds(match[3] ? Number(match[3]) : 0, 0)
    target.setHours(Number(match[1]), Number(match[2]))
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
    return target
  }
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ t](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text)
  if (match) {
    const target = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      match[6] ? Number(match[6]) : 0,
      0,
    )
    if (Number.isNaN(target.getTime())) throw new Error(`不存在的时刻 "${input}"。`)
    if (target.getTime() <= now.getTime()) {
      throw new Error(`"${input}" 已经过去了，请给一个未来的时刻。`)
    }
    return target
  }
  throw new Error(`看不懂时刻 "${input}"，请用 "15:30"（下一个 15:30）或 "2026-12-03 09:00"。`)
}

const labelOf = (args) => (typeof args?.label === 'string' && args.label.trim() ? args.label.trim() : '计时提醒')

function sessionOf(exec) {
  const id = exec?.agent?.id
  if (!id) throw new Error('当前没有会话，无法绑定定时器。')
  return id
}

function textOutput(text) {
  return [{ type: 'text', text }]
}

function describeRecord(record, now) {
  const scheduled = Date.parse(record.scheduledAt)
  const left = Number.isFinite(scheduled) ? Math.max(0, Math.round((scheduled - now.getTime()) / 1000)) : 0
  return {
    id: record.id,
    title: record.title,
    scheduledAt: record.scheduledAt,
    localTime: Number.isFinite(scheduled) ? formatLocalTime(new Date(scheduled)) : record.scheduledAt,
    remainingSeconds: left,
  }
}

export const inject = ['systemPrompt', 'tools', 'schedule', 'webServer', 'sessionPersistence']

// State that must outlive a plugin reload: the process keeps this bundle
// mounted, so a fresh module instance reuses the same store.
const STATE_KEY = Symbol.for("dsh-message-clock.state")
const state = (globalThis[STATE_KEY] ??= {
  ctx: null,
  paused: new Map(),
  stopwatches: [],
  routesReady: false,
})
// An older load created this object before stopwatches existed; fill the gap.
if (!Array.isArray(state.stopwatches)) state.stopwatches = []
if (!(state.paused instanceof Map)) state.paused = new Map()
const liveCtx = () => state.ctx

export function apply(ctx) {
  state.ctx = ctx
  ctx.systemPrompt.context({
    name: 'message-clock',
    order: 60,
    text: () => [
      `当前时间：${formatLocalTime()}`,
      '这是本条消息（本次模型请求）发起时的本地时间，每一步都会重新采样；用户消息与助手消息在会话日志中的时间戳也以此为准。',
      '定时器：需要提醒用户「X 分钟后」「到某个时刻」做什么，就调用 set_timer（duration 例如 "10m"、"90s"、"1h30m"、或绝对时刻 "15:30"），它在到点时自动把提醒投递到本会话；用 list_timers 查看、cancel_timer 取消。',
      '计时器（秒表）：用户说「我去做某事，帮我记多久」「计时看我花多少时间」时，调用 start_stopwatch（label 写清在做什么）；用户回来后会在悬浮面板点「完成」，届时你会收到一条通知，里面有用时；用 stop_stopwatch 可以自己停表。',
      '历史消息时间：用户问「我们刚才几点说的」「这事做了多久」这类需要具体时刻的问题时，调用 message_times 取本会话最近几条消息的真实时间戳，不要凭空猜测。',
    ].join('\n'),
  })

  ctx.tools.register({
    name: 'set_timer',
    description:
      '设定一个到点自动提醒的定时器（绑定当前会话，持久化，重启后仍然有效）。' +
      'duration 支持 "10m"、"90s"、"1h30m"、"2 小时"、"25"（纯数字=分钟），也支持绝对时刻 "15:30" 或 "2026-12-03 09:00"。' +
      '到点时系统会把 reminder 作为消息投递到本会话，从而自动叫醒你提醒用户。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['duration'],
      properties: {
        duration: { type: 'string', description: '多久之后 / 什么时刻，例如 "10m"、"90s"、"1h30m"、"15:30"。' },
        label: { type: 'string', description: '这个定时器的用途，例如 "泡面"、"开会"。' },
        reminder: { type: 'string', description: '到点时希望我说的话；省略则使用默认提醒文案。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'scheduledAt', 'localTime', 'remainingSeconds', 'label'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          scheduledAt: { type: 'string' },
          localTime: { type: 'string' },
          remainingSeconds: { type: 'number' },
        },
      },
      render(_args, value) {
        return textOutput(
          `⏰ 定时器已启动：${value.label}\n到点时间：${value.localTime}\n还剩 ${humanDuration(value.remainingSeconds)}（id ${value.id}）`,
        )
      },
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const now = new Date()
      const raw = String(args?.duration ?? '').trim()
      const label = labelOf(args)
      let afterSeconds
      let at
      try {
        afterSeconds = parseDelay(raw)
      } catch {
        at = parseClock(raw, now)
      }
      const fireAt = at ?? new Date(now.getTime() + afterSeconds * 1000)
      const seconds = Math.max(1, Math.round((fireAt.getTime() - now.getTime()) / 1000))
      const reminder =
        typeof args?.reminder === 'string' && args.reminder.trim()
          ? args.reminder.trim()
          : `定时器到点：${label}。请立刻提醒用户。`
      const prompt = [
        '⏰ 定时器到点',
        `设定：${label}（${humanDuration(seconds)}，设定于 ${formatLocalTime(now)}）`,
        `要求：${reminder}`,
        '请用醒目、简短的方式提醒用户这件事已经到时间了；如果用户还需要继续计时，就再调用 set_timer。',
      ].join('\n')

      const record = await liveCtx().schedule.create(sessionId, {
        title: `⏰ ${label}`.slice(0, 120),
        prompt,
        after_seconds: seconds,
      })
      const scheduled = Date.parse(record.scheduledAt)
      const value = {
        id: record.id,
        label,
        scheduledAt: record.scheduledAt,
        localTime: Number.isFinite(scheduled) ? formatLocalTime(new Date(scheduled)) : record.scheduledAt,
        remainingSeconds: seconds,
      }
      return value
    },
  })

  ctx.tools.register({
    name: 'list_timers',
    description: '列出当前会话里所有待触发的提醒/定时器（含本插件设定的与其他方式设定的），按到点时间排序。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['timers'],
        properties: {
          timers: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                scheduledAt: { type: 'string' },
                localTime: { type: 'string' },
                remainingSeconds: { type: 'number' },
              },
            },
          },
        },
      },
      render(_args, value) {
        if (!value.timers.length) return textOutput('当前会话没有待触发的定时器。')
        return textOutput(
          value.timers
            .map((item) => `• ${item.title} — ${item.localTime}（还剩 ${humanDuration(item.remainingSeconds)}，id ${item.id}）`)
            .join('\n'),
        )
      },
    },
    async execute(_args, exec) {
      const sessionId = sessionOf(exec)
      const records = await liveCtx().schedule.list({ sessionId })
      const now = new Date()
      const timers = records
        .map((record) => describeRecord(record, now))
        .sort((left, right) => left.remainingSeconds - right.remainingSeconds)
      return { timers }
    },
  })

  ctx.tools.register({
    name: 'cancel_timer',
    description: '取消一个定时器。不传 id 时取消当前会话里所有提醒，否则只取消匹配的那一个（可传 id 或标题/标签片段）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'list_timers 返回的 id。' },
        title: { type: 'string', description: '按标题/标签片段匹配。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['cancelled', 'ids'],
        properties: {
          cancelled: { type: 'number' },
          ids: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        if (!value.cancelled) return textOutput('没有找到匹配的定时器。')
        return textOutput(`已取消 ${value.cancelled} 个定时器：${value.ids.join(', ')}`)
      },
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const records = await liveCtx().schedule.list({ sessionId })
      const wantedId = typeof args?.id === 'string' ? args.id.trim() : ''
      const wantedTitle = typeof args?.title === 'string' ? args.title.trim() : ''
      const targets = records.filter((record) => {
        if (!wantedId && !wantedTitle) return true
        if (wantedId && record.id === wantedId) return true
        return Boolean(wantedTitle) && String(record.title ?? '').includes(wantedTitle)
      })
      for (const target of targets) {
        await liveCtx().schedule.delete({ sessionId, id: target.id })
      }
      return { cancelled: targets.length, ids: targets.map((target) => target.id) }
    },
  })

  // ---- stopwatch (records how long something took) ---
  const watchesOf = (sessionId) => state.stopwatches.filter((watch) => watch.sessionId === sessionId)

  const elapsedOf = (watch, now = new Date()) =>
    Math.max(0, Math.round((now.getTime() - Date.parse(watch.startedAt)) / 1000))

  ctx.tools.register({
    name: 'start_stopwatch',
    description:
      '开始为一件"不知道会花多久"的事计时（秒表）：用户说「我去上厕所/吃饭/打电话，帮我记一下用了多久」时调用。' +
      '它不会在到点时提醒，而是等用户回到悬浮面板点「完成」，届时你会收到一条带用时的通知。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['label'],
      properties: {
        label: { type: 'string', description: '在做什么，例如 "上厕所"、"打电话"、"下楼取快递"。' },
        note: { type: 'string', description: '可选补充，例如和谁、做什么。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'startedAt', 'localTime'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          startedAt: { type: 'string' },
          localTime: { type: 'string' },
        },
      },
      render(_args, value) {
        return textOutput(
          `⏱ 开始计时：${value.label}\n开始于 ${value.localTime}\n用户回来时在悬浮面板点「完成」即可（id ${value.id}）`,
        )
      },
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const label = labelOf(args)
      const note = typeof args?.note === 'string' ? args.note.trim() : ''
      const startedAt = new Date().toISOString()
      const watch = {
        id: `watch-${startedAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`,
        sessionId,
        label,
        note,
        startedAt,
      }
      state.stopwatches.push(watch)
      return { id: watch.id, label, startedAt, localTime: formatLocalTime(new Date(startedAt)) }
    },
  })

  ctx.tools.register({
    name: 'stop_stopwatch',
    description: '停表并返回用时。不给 id 时停止本会话最近开始的那一个。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'start_stopwatch 返回的 id；省略则取最近的。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'elapsedSeconds', 'startLocal', 'endLocal'],
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          elapsedSeconds: { type: 'number' },
          startLocal: { type: 'string' },
          endLocal: { type: 'string' },
        },
      },
      render(_args, value) {
        return textOutput(`⏱ ${value.label}：用时 ${humanDuration(value.elapsedSeconds)}`)
      },
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const wanted = typeof args?.id === 'string' ? args.id.trim() : ''
      const watches = watchesOf(sessionId)
      const watch = wanted ? watches.find((entry) => entry.id === wanted) : watches[watches.length - 1]
      if (!watch) throw new Error('没有正在计时的秒表。')
      const now = new Date()
      state.stopwatches = state.stopwatches.filter((entry) => entry.id !== watch.id)
      return {
        id: watch.id,
        label: watch.label,
        elapsedSeconds: elapsedOf(watch, now),
        startLocal: formatLocalTime(new Date(watch.startedAt)),
        endLocal: formatLocalTime(now),
      }
    },
  })

  ctx.tools.register({
    name: 'message_times',
    description:
      '查看本会话最近若干条消息各自的时间戳（用户消息与我的回复），来自会话日志的真实记录。' +
      '用于回答「我们刚才几点说的」「这件事你什么时候开始做的」「上次对话隔了多久」这类需要精确时刻的问题。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'number', description: '返回最近多少条消息，1-50，默认 12。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['messages', 'nowLocal'],
        properties: {
          nowLocal: { type: 'string' },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['seq', 'role', 'epochMs', 'localTime', 'preview'],
              properties: {
                seq: { type: 'number' },
                role: { type: 'string' },
                epochMs: { type: 'number' },
                localTime: { type: 'string' },
                preview: { type: 'string' },
              },
            },
          },
        },
      },
      render(_args, value) {
        const lines = value.messages.map(
          (row) => `${row.localTime}  ${row.role === 'user' ? '用户' : '我  '}  ${row.preview}`,
        )
        return textOutput(
          `🕒 最近 ${value.messages.length} 条消息（现在 ${value.nowLocal}）\n${lines.join('\n')}`,
        )
      },
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const raw = Number(args?.limit)
      const limit = Number.isFinite(raw) ? Math.min(50, Math.max(1, Math.round(raw))) : 12
      const persistence = liveCtx().sessionPersistence

      let events = []
      const handle = await persistence.open(sessionId, 'read')
      try {
        const snapshot = await persistence.stat(sessionId).catch(() => undefined)
        const total = Number(snapshot?.eventCount)
        // Only the tail matters, so avoid walking a long log from zero.
        const offset = Number.isFinite(total) && total > 3000 ? total - 3000 : 0
        const result = await handle.read(offset)
        events = result?.events ?? []
      } finally {
        await handle.close().catch(() => undefined)
      }

      const rows = []
      for (const event of events) {
        if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
        // A user message is stored straight in `data`; an assistant message sits under `data.message`.
        const isUser = event.type === 'user/message'
        const payload = isUser ? event.data : event.data?.message
        // Harness injections (runtime context, reminders) share the user role; they are not talk.
        const sourceKind = isUser ? event.data?.source?.kind : 'assistant'
        if (sourceKind === 'runtime-context') continue
        rows.push({
          seq: Number(event.seq),
          role: isUser ? 'user' : 'assistant',
          epochMs: Number(event.time),
          localTime: formatLocalTime(new Date(Number(event.time))),
          preview: previewOf(textOfMessage(payload)),
        })
      }

      return { nowLocal: formatLocalTime(), messages: rows.slice(-limit) }
    },
  })

  // ---- floating panel bridge ---
  // The browser half cannot call host services, so it talks to these same-origin
  // routes: one read (countdown) and one action (pause / resume / cancel). Each
  // action is echoed back to the model as a one-second schedule, which wakes the
  // session so the model can ask the user why.
  const paused = state.paused

  const pausedOf = (sessionId) => paused.get(sessionId) ?? []

  const isTimer = (record) => String(record?.title ?? '').startsWith('⏰')

  const remainingOf = (record, now = new Date()) => {
    const at = Date.parse(record.scheduledAt)
    if (!Number.isFinite(at)) return 0
    return Math.max(0, Math.round((at - now.getTime()) / 1000))
  }

  const labelOfTitle = (title) => String(title ?? '').replace(/^⏰\s*/, '') || '计时'

  async function notifyModel(sessionId, prompt) {
    try {
      await liveCtx().schedule.create(sessionId, { title: '面板操作通知', prompt, after_seconds: 1 })
    } catch (error) {
      // A failed echo must not break the click that triggered it.
      console.warn(`message-clock: notify failed: ${error?.message ?? error}`)
    }
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let data = ''
      req.on('data', (chunk) => {
        data += chunk
        if (data.length > 1000000) {
          reject(new Error('body too large'))
          req.destroy()
        }
      })
      req.on('end', () => resolve(data))
      req.on('error', reject)
    })
  }

  function sendJson(res, status, data) {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify(data))
  }

  const panelHandler = async (req, res) => {
    try {
      const url = new URL(String(req.url ?? '/'), 'http://localhost')
      const now = new Date()


      if (url.pathname === '/mc-panel-v3/timers' && req.method === 'GET') {
        const sessionId = url.searchParams.get('sessionId') ?? ''
        if (!sessionId) return sendJson(res, 400, { error: 'missing sessionId' })
        const records = await liveCtx().schedule.list({ sessionId })
        const running = records
          .filter(isTimer)
          .map((record) => ({
            id: record.id,
            label: labelOfTitle(record.title),
            scheduledAt: record.scheduledAt,
            remainingSeconds: remainingOf(record, now),
            paused: false,
          }))
          .sort((left, right) => left.remainingSeconds - right.remainingSeconds)
        const frozen = pausedOf(sessionId).map((entry) => ({
          id: entry.id,
          label: entry.label,
          scheduledAt: entry.scheduledAt,
          remainingSeconds: entry.remainingSeconds,
          paused: true,
        }))
        const watches = watchesOf(sessionId).map((watch) => ({
          id: watch.id,
          label: watch.label,
          startedAt: watch.startedAt,
          elapsedSeconds: elapsedOf(watch, now),
        }))
        return sendJson(res, 200, { timers: [...frozen, ...running], stopwatches: watches, now: now.getTime() })
      }

      if (url.pathname === '/mc-panel-v3/action' && req.method === 'POST') {
        let body
        try {
          body = JSON.parse(await readJson(req))
        } catch {
          return sendJson(res, 400, { error: 'invalid json' })
        }
        const sessionId = String(body?.sessionId ?? '')
        const id = String(body?.id ?? '')
        const action = String(body?.action ?? '')
        if (!sessionId || !id || !action) {
          return sendJson(res, 400, { error: 'sessionId, id and action are required' })
        }

        if (action === 'finish_watch' || action === 'discard_watch') {
          const watch = state.stopwatches.find((entry) => entry.id === id && entry.sessionId === sessionId)
          if (!watch) return sendJson(res, 404, { error: 'stopwatch not found' })
          const endedAt = new Date()
          const seconds = elapsedOf(watch, endedAt)
          state.stopwatches = state.stopwatches.filter((entry) => entry.id !== watch.id)
          if (action === 'finish_watch') {
            await notifyModel(
              sessionId,
              [
                '⏱ 用户在悬浮面板上点了「完成」',
                `事项：${watch.label}${watch.note ? `（${watch.note}）` : ''}`,
                `用时：${humanDuration(seconds)}（开始 ${formatLocalTime(new Date(watch.startedAt))}，结束 ${formatLocalTime(endedAt)}）`,
                '请简短确认这次用时并记住它；如果用户之前问过"一般花多久"，可以顺带比较。',
              ].join('\n'),
            )
          } else {
            await notifyModel(
              sessionId,
              [
                '⏱ 用户放弃了这次计时记录',
                `事项：${watch.label}，已计时 ${humanDuration(seconds)}，记录已丢弃。`,
                '简短回应一句即可，不必追问。',
              ].join('\n'),
            )
          }
          return sendJson(res, 200, { ok: true, action, id, elapsedSeconds: seconds })
        }
        const records = await liveCtx().schedule.list({ sessionId })
        const running = records.filter(isTimer).find((record) => record.id === id)
        const frozen = pausedOf(sessionId)
        const pausedEntry = frozen.find((entry) => entry.id === id)

        if (action === 'pause') {
          if (!running) return sendJson(res, 404, { error: 'timer not found' })
          const remainingSeconds = remainingOf(running)
          const label = labelOfTitle(running.title)
          await liveCtx().schedule.delete({ sessionId, id: running.id })
          frozen.push({
            id: running.id,
            label,
            scheduledAt: running.scheduledAt,
            prompt: running.prompt,
            remainingSeconds,
          })
          paused.set(sessionId, frozen)
          await notifyModel(
            sessionId,
            [
              '⏰ 用户在悬浮面板上按了「暂停」',
              `定时器：${label}，暂停时还剩 ${humanDuration(remainingSeconds)}（原定 ${formatLocalTime(new Date(running.scheduledAt))}）。`,
              '请立刻问用户为什么暂停：是这件事需要稍后再继续，还是临时有事、暂时不想做了？',
              '如果用户说要继续，就按剩余时间重建定时器；如果说不做了，就确认取消。',
            ].join('\n'),
          )
          return sendJson(res, 200, { ok: true, action, id, remainingSeconds })
        }

        if (action === 'resume') {
          if (!pausedEntry) return sendJson(res, 404, { error: 'paused timer not found' })
          const seconds = Math.max(1, pausedEntry.remainingSeconds)
          const record = await liveCtx().schedule.create(sessionId, {
            title: `⏰ ${pausedEntry.label}`.slice(0, 120),
            prompt: pausedEntry.prompt || `定时器到点：${pausedEntry.label}。请立刻提醒用户。`,
            after_seconds: seconds,
          })
          paused.set(sessionId, frozen.filter((entry) => entry.id !== id))
          await notifyModel(
            sessionId,
            [
              '⏰ 用户在悬浮面板上按了「继续」',
              `定时器：${pausedEntry.label}，剩余 ${humanDuration(seconds)}，新到点时间 ${formatLocalTime(new Date(record.scheduledAt))}。`,
            ].join('\n'),
          )
          return sendJson(res, 200, { ok: true, action, id: record.id, remainingSeconds: seconds })
        }

        if (action === 'cancel') {
          if (!running && !pausedEntry) return sendJson(res, 404, { error: 'timer not found' })
          const label = running ? labelOfTitle(running.title) : pausedEntry.label
          const remaining = running ? remainingOf(running) : pausedEntry.remainingSeconds
          if (running) await liveCtx().schedule.delete({ sessionId, id: running.id })
          if (pausedEntry) paused.set(sessionId, frozen.filter((entry) => entry.id !== id))
          await notifyModel(
            sessionId,
            [
              '⏰ 用户在悬浮面板上按了「取消」',
              `定时器：${label}，取消时还剩 ${humanDuration(remaining)}。`,
              '请立刻问用户为什么取消：是这件事已经做完了（那就当作完成），还是临时有事、暂时不做了？',
              '问清楚后简短记录一句结论即可，不要重新设定定时器，除非用户明确要求。',
            ].join('\n'),
          )
          return sendJson(res, 200, { ok: true, action, id })
        }

        return sendJson(res, 400, { error: `unknown action ${action}` })
      }

      return sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      return sendJson(res, 500, { error: String(error?.message ?? error) })
    }
  }

  // webServer routes belong to the whole process: register them once and route
  // through the freshest handler, so a plugin reload changes behaviour without
  // needing a brand-new path.
  state.panelHandler = panelHandler
  const dispatch = (req, res) =>
    state.panelHandler ? state.panelHandler(req, res) : sendJson(res, 503, { error: 'loading' })
  state.routes ??= new Set()
  for (const path of ['/mc-panel-v3/timers', '/mc-panel-v3/action']) {
    if (state.routes.has(path)) continue
    try {
      ctx.webServer.register({ kind: 'exact', path, handler: dispatch })
      state.routes.add(path)
    } catch {
      // an earlier load already owns this path; its handler uses liveCtx()
    }
  }

}
