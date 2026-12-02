window.__ModuleLoader__.load({
  id: 'dsh-message-clock',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const two = (value) => String(value).padStart(2, '0')
    const clock = (date) =>
      `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
    const stamp = (date) =>
      `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${clock(date)}`

    const chip = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '4px',
      fontVariantNumeric: 'tabular-nums',
      fontFamily: 'inherit',
      fontSize: '11px',
      lineHeight: '16px',
      color: 'var(--dsw-alias-label-secondary)',
      userSelect: 'none',
      whiteSpace: 'nowrap',
    }

    const glyph = { opacity: 0.65 }

    /** Accepts epoch (s or ms), Date, or an ISO string; returns a valid Date. */
    function toDate(value) {
      if (value === null || value === undefined) return undefined
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value
      if (typeof value === 'number' && Number.isFinite(value)) {
        const date = new Date(value > 1e12 ? value : value * 1000)
        return Number.isNaN(date.getTime()) ? undefined : date
      }
      if (typeof value === 'string') {
        const parsed = Date.parse(value)
        return Number.isNaN(parsed) ? undefined : new Date(parsed)
      }
      return undefined
    }

    const START_KEYS = [
      'startedAt', 'startAt', 'started_at', 'started', 'start', 'begin', 'beganAt',
      'createdAt', 'created_at', 'at', 'time', 'ts', 'timestamp',
    ]
    const END_KEYS = [
      'endedAt', 'endAt', 'ended_at', 'ended', 'end', 'finishedAt', 'finished_at',
      'completedAt', 'completed_at', 'closedAt', 'updatedAt', 'timestamp',
    ]

    /** Reads recorded Turn times when the owner exposes them; never invents one. */
    function readTurnTimes(turn) {
      if (!turn || typeof turn !== 'object') return {}
      const sources = [turn]
      for (const key of ['timestamps', 'times', 'time', 'range', 'lifecycle', 'record']) {
        const nested = turn[key]
        if (nested && typeof nested === 'object') sources.push(nested)
      }
      let start
      let end
      for (const source of sources) {
        if (!start) {
          for (const key of START_KEYS) {
            const date = toDate(source[key])
            if (date) { start = date; break }
          }
        }
        if (!end) {
          for (const key of END_KEYS) {
            const date = toDate(source[key])
            if (date) { end = date; break }
          }
        }
      }
      return { start, end }
    }

    /** Live clock beneath the composer: the "now" the reader sees on the page. */
    function LiveClock() {
      const [now, setNow] = useState(() => new Date())
      useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 1000)
        return () => clearInterval(timer)
      }, [])
      return h(
        'span',
        { style: chip, title: stamp(now), 'data-message-clock': 'live' },
        h('span', { style: glyph, 'aria-hidden': true }, '⏱'),
        clock(now),
      )
    }

    /** Timestamp row for a completed Turn, from the Turn's own recorded times. */
    function TurnStamp(props) {
      const { start, end } = readTurnTimes(props && props.turn)
      if (!start && !end) return null
      const from = start || end
      const to = end || start
      const sameDay =
        from.getFullYear() === to.getFullYear() &&
        from.getMonth() === to.getMonth() &&
        from.getDate() === to.getDate()
      const text = from === to
        ? stamp(to)
        : sameDay
          ? `${clock(from)} → ${clock(to)}`
          : `${stamp(from)} → ${stamp(to)}`
      return h(
        'div',
        {
          style: { ...chip, marginTop: '6px' },
          title: `${stamp(from)} → ${stamp(to)}`,
          'data-message-clock': 'turn',
        },
        h('span', { style: glyph, 'aria-hidden': true }, '🕒'),
        text,
      )
    }

    const card = {
      position: 'fixed',
      right: '16px',
      bottom: '96px',
      zIndex: 60,
      width: '268px',
      padding: '10px 12px',
      borderRadius: '10px',
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-overlay)',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
      fontVariantNumeric: 'tabular-nums',
      color: 'var(--dsw-alias-label-primary)',
    }

    const action = {
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      borderRadius: '6px',
      padding: '2px 8px',
      fontSize: '11px',
      lineHeight: '18px',
      cursor: 'pointer',
      fontFamily: 'inherit',
    }

    function pad(value) {
      return String(Math.max(0, value)).padStart(2, '0')
    }

    /** "09:58" or "1:02:03" — the reader's own countdown, no external pulls. */
    function countdown(seconds) {
      const total = Math.max(0, Math.round(seconds))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const rest = total % 60
      return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`
    }

    /**
     * Floating countdown panel. Listing and actions go through the same-origin
     * routes the Host half registers; the countdown itself ticks locally so the
     * display never waits on the network.
     */
    function FloatingTimers(props) {
      const sessionId = props && props.sessionId
      const [entries, setEntries] = useState([])
      const [watches, setWatches] = useState([])
      const [reload, setReload] = useState(0)
      const [busy, setBusy] = useState('')
      const [now, setNow] = useState(() => Date.now())

      useEffect(() => {
        if (!sessionId) return undefined
        let alive = true
        const load = async () => {
          try {
            const response = await fetch(
              `/mc-panel-v3/timers?sessionId=${encodeURIComponent(sessionId)}`,
              { cache: 'no-store' },
            )
            if (!response.ok) return
            const data = await response.json()
            if (!alive) return
            const base = Number(data.now) || Date.now()
            setEntries(
              (Array.isArray(data.timers) ? data.timers : []).map((entry) => ({
                ...entry,
                deadline: base + Number(entry.remainingSeconds || 0) * 1000,
              })),
            )
            setWatches(
              (Array.isArray(data.stopwatches) ? data.stopwatches : []).map((watch) => ({
                ...watch,
                syncAt: base,
              })),
            )
          } catch {
            // The panel is decoration; a failed poll keeps the last known state.
          }
        }
        load()
        const poll = setInterval(load, 5000)
        return () => {
          alive = false
          clearInterval(poll)
        }
      }, [sessionId, reload])

      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 500)
        return () => clearInterval(timer)
      }, [])

      if (!sessionId || (entries.length === 0 && watches.length === 0)) return null

      const act = async (entry, kind) => {
        setBusy(`${entry.id}:${kind}`)
        try {
          await fetch('/mc-panel-v3/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, id: entry.id, action: kind }),
          })
        } catch {
          // Fall through to the refresh below.
        }
        setBusy('')
        setReload((value) => value + 1)
      }

      const heading = (icon, text) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '11px',
              color: 'var(--dsw-alias-label-secondary)',
              marginBottom: '6px',
            },
          },
          h('span', { 'aria-hidden': true }, icon),
          text,
        )

      return h(
        'div',
        { style: card, 'data-message-clock': 'panel' },
        watches.length ? heading('⏱', `计时中（${watches.length}）`) : null,
        ...watches.map((watch) => {
          const elapsed =
            Number(watch.elapsedSeconds || 0) + Math.max(0, Math.round((now - watch.syncAt) / 1000))
          return h(
            'div',
            {
              key: watch.id,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '3px 0',
              },
            },
            h(
              'div',
              { style: { flex: '1 1 auto', minWidth: 0 } },
              h(
                'div',
                {
                  style: {
                    fontSize: '12px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                  title: watch.label,
                },
                watch.label,
              ),
              h(
                'div',
                {
                  style: {
                    fontSize: '18px',
                    lineHeight: '22px',
                    color: 'var(--dsw-alias-brand-primary)',
                    fontVariantNumeric: 'tabular-nums',
                  },
                },
                countdown(elapsed),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                style: action,
                disabled: busy === `${watch.id}:finish_watch`,
                onClick: () => act(watch, 'finish_watch'),
              },
              '完成',
            ),
            h(
              'button',
              {
                type: 'button',
                style: action,
                disabled: busy === `${watch.id}:discard_watch`,
                onClick: () => act(watch, 'discard_watch'),
              },
              '丢弃',
            ),
          )
        }),
        entries.length ? heading('⏰', `定时器（${entries.length}）`) : null,
        ...entries.map((entry) => {
          const left = Math.max(0, Math.round((entry.deadline - now) / 1000))
          return h(
            'div',
            {
              key: entry.id,
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '3px 0',
                opacity: entry.paused ? 0.85 : 1,
              },
            },
            h(
              'div',
              { style: { flex: '1 1 auto', minWidth: 0 } },
              h(
                'div',
                {
                  style: {
                    fontSize: '12px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                  title: entry.label,
                },
                entry.label,
                entry.paused
                  ? h('span', { style: { ...glyph, marginLeft: '6px' } }, '已暂停')
                  : null,
              ),
              h(
                'div',
                {
                  style: {
                    fontSize: '18px',
                    lineHeight: '22px',
                    color: left <= 10 && !entry.paused
                      ? 'var(--dsw-alias-state-warn-primary)'
                      : 'var(--dsw-alias-label-primary)',
                  },
                },
                countdown(left),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                style: action,
                disabled: busy === `${entry.id}:pause` || busy === `${entry.id}:resume`,
                onClick: () => act(entry, entry.paused ? 'resume' : 'pause'),
              },
              entry.paused ? '继续' : '暂停',
            ),
            h(
              'button',
              {
                type: 'button',
                style: action,
                disabled: busy === `${entry.id}:cancel`,
                onClick: () => act(entry, 'cancel'),
              },
              '取消',
            ),
          )
        }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'message-clock-live', order: 5 },
            LiveClock,
          ),
        )
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'message-clock-timers', order: 6 },
            FloatingTimers,
          ),
        )
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            { name: 'conversation.chat.turnTail', id: 'message-clock-turn', order: 30 },
            TurnStamp,
          ),
        )
      },
    }
  },
})
