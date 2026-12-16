import { useEffect, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  autoChart, datasetLabel, deleteConversation, downloadCsv, getConversation, getConversations, streamChat,
  type AssistantTurn, type ConversationSummary, type Info,
} from './api'
import ChartCard, { DataTable } from './ChartCard'

interface UserMsg { role: 'user'; text: string }
interface AssistantMsg extends AssistantTurn {
  pending: boolean
  status: string
}
type Msg = UserMsg | AssistantMsg


// Model text never loads a URL: an injected image or link could send data from the answer to another site
const SAFE_MARKDOWN: Components = {
  img: ({ alt }) => <>{alt}</>,
  a: ({ children }) => <>{children}</>,
}
const EXPLORE_PROMPT = "I'm not sure where to start. Help me explore the data and find something useful."

export default function Chat({ info }: { info: Info | null }) {
  const [messages, setMessages] = useState<Msg[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<ConversationSummary[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  const refreshHistory = () => getConversations().then(h => { setHistory(h); setHistoryError('') },
    e => setHistoryError(e.message))
  useEffect(() => { refreshHistory() }, [])

  const updateLast = (fn: (m: AssistantMsg) => AssistantMsg) =>
    setMessages(ms => [...ms.slice(0, -1), fn(ms[ms.length - 1] as AssistantMsg)])

  const send = async (text: string) => {
    if (!text.trim() || busy || opening) return
    const isNew = !conversationId
    setInput('')
    setBusy(true)
    setMessages(ms => [...ms, { role: 'user', text },
      { role: 'assistant', pending: true, status: 'Thinking...', queries: [], charts: [], notes: [], text: '' }])
    try {
      await streamChat(text, conversationId, (event, data) => {
        switch (event) {
          case 'session':
            setConversationId(data.conversation_id)
            if (isNew) refreshHistory()  // the new chat is saved (and titled) before the reply starts
            break
          case 'status': updateLast(m => ({ ...m, status: data.text })); break
          case 'sql': updateLast(m => ({ ...m, queries: [...m.queries, data] })); break
          case 'table':
          case 'tool_error':
            updateLast(m => {
              const queries = [...m.queries]
              const q = queries[queries.length - 1]
              if (q && !q.table && !q.error && (event === 'table' || data.tool === 'run_sql')) {
                queries[queries.length - 1] = event === 'table' ? { ...q, table: data } : { ...q, error: data.error }
              }
              return { ...m, queries }
            })
            break
          case 'chart': updateLast(m => ({ ...m, charts: [...m.charts, data] })); break
          case 'note': updateLast(m => ({ ...m, notes: [...m.notes, data.text] })); break
          case 'text': updateLast(m => ({ ...m, text: data.text })); break
          case 'ask': updateLast(m => ({ ...m, question: data })); break
          case 'followups': updateLast(m => ({ ...m, followups: data.questions })); break
          case 'error': updateLast(m => ({ ...m, error: data.text })); break
          case 'done': updateLast(m => ({ ...m, pending: false })); break
        }
      })
    } catch (e) {
      updateLast(m => ({ ...m, error: `Could not reach the server: ${(e as Error).message}` }))
    } finally {
      updateLast(m => ({ ...m, pending: false }))
      setBusy(false)
    }
  }

  const reset = () => {
    setMessages([])
    setConversationId(null)
  }

  /** Show a past conversation; sending a message then continues it. */
  const open = async (id: string) => {
    if (busy || opening || id === conversationId) return
    setOpening(id)
    try {
      const t = await getConversation(id)
      setMessages(t.turns.map(turn => turn.role === 'user' ? turn : { ...turn, pending: false, status: '' }))
      setConversationId(t.id)
      setHistoryError('')
    } catch (e) {
      setHistoryError(`Could not open that chat: ${(e as Error).message}`)
    } finally {
      setOpening(null)
    }
  }

  const remove = async (c: ConversationSummary) => {
    if (!confirm(`Delete "${c.title || 'Untitled chat'}"? This can't be undone.`)) return
    try {
      await deleteConversation(c.id)
      setHistory(h => h?.filter(x => x.id !== c.id) ?? null)
      if (c.id === conversationId) reset()
    } catch (e) {
      setHistoryError((e as Error).message)
    }
  }

  return (
    <div className="chat-layout">
      <HistorySidebar history={history} error={historyError} activeId={conversationId} opening={opening}
                      disabled={busy} onNew={reset} onOpen={open} onDelete={remove} />
      <div className="chat">
        <div className="messages">
          {messages.length === 0 && <Welcome info={info} onPick={send} />}
          {messages.map((m, i) =>
            m.role === 'user'
              ? <div key={i} className="msg user"><div className="bubble">{m.text}</div></div>
              : <AssistantMessage key={i} msg={m} conversationId={conversationId} question={askedBefore(messages, i)}
                                  onPick={i === messages.length - 1 && !busy ? send : undefined} />,
          )}
          <div ref={bottom} />
        </div>
        <form className="composer" onSubmit={e => { e.preventDefault(); send(input) }}>
          <input value={input} onChange={e => setInput(e.target.value)} disabled={busy} autoFocus
                 placeholder={info?.app?.input_placeholder ?? 'Ask a question about your data…'} />
          <button type="submit" className="primary" disabled={busy || !!opening || !input.trim()}>{busy ? '…' : 'Send'}</button>
        </form>
      </div>
    </div>
  )
}

const shortDate = (iso: string) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''

function HistorySidebar({ history, error, activeId, opening, disabled, onNew, onOpen, onDelete }: {
  history: ConversationSummary[] | null
  error: string
  activeId: string | null
  opening: string | null
  disabled: boolean
  onNew: () => void
  onOpen: (id: string) => void
  onDelete: (c: ConversationSummary) => void
}) {
  return (
    <aside className="history">
      <button className="new-chat" onClick={onNew} disabled={disabled || !activeId}>＋ New chat</button>
      <div className="small muted history-label">Your chats</div>
      {error && <div className="error small">{error}</div>}
      {history === null ? !error && <p className="muted small">Loading…</p>
        : history.length === 0 ? <p className="muted small">No chats yet. Your conversations will appear here.</p>
        : (
          <ul>
            {history.map(c => (
              <li key={c.id} className={`history-item${c.id === activeId ? ' active' : ''}`}>
                <button className="history-open" onClick={() => onOpen(c.id)} disabled={disabled || !!opening}
                        title={c.title || 'Untitled chat'}>
                  <span className="history-title">{opening === c.id ? 'Opening…' : c.title || 'Untitled chat'}</span>
                  <span className="small muted">{shortDate(c.created_at)}</span>
                </button>
                <button className="ghost history-delete" onClick={() => onDelete(c)} disabled={disabled}
                        title="Delete chat" aria-label="Delete chat">✕</button>
              </li>
            ))}
          </ul>
        )}
    </aside>
  )
}

function Welcome({ info, onPick }: { info: Info | null; onPick: (q: string) => void }) {
  return (
    <div className="welcome">
      <h2>{info?.app?.welcome_title ?? 'Ask your data'}</h2>
      <p className="muted">
        {info?.app?.welcome_text ?? 'Ask questions in plain English, then see the data, a chart and an explanation.'}
      </p>
      <div className="chips">
        <button className="chip primary" onClick={() => onPick(EXPLORE_PROMPT)}>
          🧭 Not sure where to start? Help me explore the data
        </button>
      </div>
      {info && info.datasets.map(d => (
        <div key={d.name} className="examples">
          <div className="small muted">{d.description}</div>
          <div className="chips">
            {info.examples[d.name]?.map(q => <button key={q} className="chip" onClick={() => onPick(q)}>{q}</button>)}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Clickable answers; only the latest message gets an onPick, so older choices can't be re-sent. */
function Choices({ options, onPick }: { options: string[]; onPick?: (q: string) => void }) {
  return (
    <div className="chips">
      {options.map(o => <button key={o} className="chip" disabled={!onPick} onClick={() => onPick?.(o)}>{o}</button>)}
    </div>
  )
}

/** The user's message that the assistant reply at index i answers (saved with pins from that reply). */
function askedBefore(messages: Msg[], i: number) {
  for (let j = i - 1; j >= 0; j--) {
    const m = messages[j]
    if (m.role === 'user') return m.text
  }
  return undefined
}

function AssistantMessage({ msg, conversationId, question, onPick }: {
  msg: AssistantMsg
  conversationId: string | null
  question?: string
  onPick?: (q: string) => void
}) {
  // If the model ran queries but drew no chart, offer the auto chart for the first chartable result
  // (usually the query that answers the question; later ones tend to be supporting detail).
  const fallback = !msg.pending && !msg.charts.length
    ? msg.queries.map(q => q.table && autoChart(q.table)).find(Boolean) ?? null
    : null

  return (
    <div className="msg assistant">
      {msg.pending && <div className="status"><span className="spinner" /> {msg.status}</div>}
      {msg.charts.map((c, i) => <ChartCard key={i} chart={c} question={question} subtitle={datasetLabel(c.dataset)} />)}
      {fallback && <ChartCard chart={fallback} question={question} subtitle={`${datasetLabel(fallback.dataset)} · auto chart`} />}
      {msg.text && <div className="answer"><Markdown remarkPlugins={[remarkGfm]} components={SAFE_MARKDOWN}>{msg.text}</Markdown></div>}
      {msg.question && (
        <div className="card clarify">
          <h3>{msg.question.question}</h3>
          <Choices options={msg.question.options} onPick={onPick} />
          {onPick && <div className="small muted">…or type your own answer below.</div>}
        </div>
      )}
      {msg.followups && msg.followups.length > 0 && (
        <div className="followups">
          <div className="small muted">Try next</div>
          <Choices options={msg.followups} onPick={onPick} />
        </div>
      )}
      {msg.error && <div className="error"><Markdown components={SAFE_MARKDOWN}>{msg.error}</Markdown></div>}
      {msg.queries.length > 0 && (
        <details className="work">
          <summary>
            How I got this: {msg.queries.length} quer{msg.queries.length === 1 ? 'y' : 'ies'}
            {msg.queries.some(q => q.error) && ' (with retries)'}
          </summary>
          {msg.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
          {msg.queries.map((q, i) => (
            <div key={i} className="query">
              <div className="small">
                <span className="tag">{datasetLabel(q.dataset)}</span> {q.purpose}
              </div>
              <pre>{q.sql}</pre>
              {q.error && <div className="error small">Failed: {q.error}</div>}
              {q.table && (
                <>
                  <div className="small muted">
                    {q.table.row_count.toLocaleString()} rows{q.table.truncated && ' (capped at 5,000)'}
                    {q.table.row_count > q.table.rows.length && `, showing first ${q.table.rows.length}`}
                    {conversationId && <> · <a href="#" onClick={e => { e.preventDefault(); downloadCsv(conversationId, q.table!.result_id).catch(err => alert(err.message)) }}>Download CSV</a></>}
                  </div>
                  <DataTable columns={q.table.columns} rows={q.table.rows} />
                </>
              )}
            </div>
          ))}
        </details>
      )}
    </div>
  )
}
