import { getIdToken } from '../../config/cognito'

export type Row = Record<string, unknown>

// Short dataset names from config/assistant.yaml, filled in when /info loads; unknown names show as they are
const datasetLabels: Record<string, string> = {}
export const datasetLabel = (name: string) => datasetLabels[name] ?? name
export const NOT_SAVED = 'Not saved for charts pinned before this update.'

export interface ChartSpec {
  chart_type: 'bar' | 'line' | 'pie' | 'scatter'
  x: string
  y: string[]
  series?: string
  title: string
  x_label?: string
  y_label?: string
  /** The model's short explanation of the chart (charts made before this field existed have none) */
  description?: string
}

export interface ChartPayload {
  spec: ChartSpec
  y_keys: string[]
  data: Row[]
  dataset: string
  sql: string
  result_id?: string
}

export interface TablePayload {
  result_id: string
  dataset: string
  sql: string
  columns: string[]
  rows: unknown[][]
  row_count: number
  truncated: boolean
}

export interface Info {
  model: string
  region: string
  /** Missing when the website is newer than the API, so read it with ?. and a fallback */
  app?: { name: string; welcome_title: string; welcome_text: string; input_placeholder: string }
  /** label: short name for tags and buttons; description: one line about the data */
  datasets: { name: string; label: string; description: string }[]
  examples: Record<string, string[]>
}

export interface Overview {
  kpis: { label: string; value: string | number }[]
  charts: ChartPayload[]
}

export interface Pin {
  id: string
  title: string
  dataset: string
  sql: string
  spec: ChartSpec
  /** The chat question the chart answered (not saved on older pins) */
  question?: string
  created_at: string
}

export interface ConversationSummary {
  id: string
  title: string
  created_at: string
}

export interface QueryStep {
  dataset: string
  sql: string
  purpose: string
  table?: TablePayload
  error?: string
}

/** One assistant reply as the chat shows it (live, or rebuilt from history). */
export interface AssistantTurn {
  role: 'assistant'
  queries: QueryStep[]
  charts: ChartPayload[]
  notes: string[]
  text: string
  error?: string
  question?: { question: string; options: string[] }
  followups?: string[]
}

export interface Transcript extends ConversationSummary {
  turns: ({ role: 'user'; text: string } | AssistantTurn)[]
}

const API_URL = import.meta.env.VITE_API_URL.replace(/\/$/, '')
const WS_URL = import.meta.env.VITE_WS_URL

/** fetch against the REST API with the signed-in user's Cognito ID token. */
async function authFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('Authorization', await getIdToken())
  return fetch(`${API_URL}${path}`, { ...init, headers })
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.detail ?? body.message ?? `${res.status} ${res.statusText}`)
  }
  return res.json()
}

export const getInfo = () => authFetch('/info').then(json<Info>).then(info => {
  for (const d of info.datasets) datasetLabels[d.name] = d.label
  return info
})
export const getOverview = (dataset: string) => authFetch(`/overview/${dataset}`).then(json<Overview>)
export const getPins = () => authFetch('/pins').then(json<Pin[]>)
export const getPinData = (id: string) =>
  authFetch(`/pins/${id}/data`).then(json<{ data: Row[]; y_keys: string[] }>)
export const deletePin = (id: string) => authFetch(`/pins/${id}`, { method: 'DELETE' }).then(json)
export const getConversations = () => authFetch('/conversations').then(json<ConversationSummary[]>)
export const getConversation = (id: string) => authFetch(`/conversations/${id}`).then(json<Transcript>)
export const deleteConversation = (id: string) =>
  authFetch(`/conversations/${id}`, { method: 'DELETE' }).then(json)
export const addPin = (chart: ChartPayload, question?: string) =>
  authFetch('/pins', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: chart.spec.title, dataset: chart.dataset, sql: chart.sql, spec: chart.spec, question }),
  }).then(json<Pin>)

/** Download a chat result as CSV (fetched with auth, so a plain link won't do). */
export async function downloadCsv(conversationId: string, resultId: string) {
  const res = await authFetch(`/results/${conversationId}/${resultId}`)
  if (!res.ok) await json(res)
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: `${resultId}.csv` })
  a.click()
  URL.revokeObjectURL(url)
}

/** Send a chat message over a WebSocket and call onEvent for every event until the turn is done. */
export async function streamChat(
  message: string,
  conversationId: string | null,
  onEvent: (event: string, data: any) => void,
) {
  const token = await getIdToken()
  const ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`)
  await new Promise<void>((resolve, reject) => {
    let finished = false
    ws.onopen = () => ws.send(JSON.stringify({ action: 'sendMessage', message, conversation_id: conversationId }))
    ws.onmessage = e => {
      const { event, data } = JSON.parse(e.data)
      onEvent(event, data)
      if (event === 'done') {
        finished = true
        ws.close()
        resolve()
      }
    }
    ws.onclose = e => { if (!finished) reject(new Error(`Connection closed (${e.code || 'unauthorized or unreachable'})`)) }
  })
}

export const CHART_TYPES: ChartSpec['chart_type'][] = ['bar', 'line', 'pie', 'scatter']

/** Which chart types can draw this data. `why` explains a disabled one. */
export function chartTypeOptions(chart: ChartPayload) {
  const { spec, data, y_keys } = chart
  const pieOk = y_keys.length === 1 && data.every(r => r[y_keys[0]] === null || Number(r[y_keys[0]]) >= 0)
  const scatterOk = data.every(r => typeof r[spec.x] === 'number')
  return CHART_TYPES.map(type => ({
    type,
    ok: type === 'pie' ? pieOk : type === 'scatter' ? scatterOk : true,
    why: type === 'pie' ? 'Pie charts need one measure with no negative values'
      : type === 'scatter' ? 'Scatter plots need a numeric x axis' : '',
  }))
}

/** Fallback chart for a result the model didn't chart: first text column vs numeric columns (ported from app.py). */
export function autoChart(table: TablePayload): ChartPayload | null {
  const { columns, rows } = table
  if (columns.length < 2 || rows.length === 0 || rows.length > 200) return null
  const col = (c: string) => rows.map(r => r[columns.indexOf(c)])
  // Numeric = only numbers or nulls, and at least one number (an all-null column would chart as empty bars)
  const isNum = (c: string) => col(c).every(v => v === null || typeof v === 'number') && col(c).some(v => typeof v === 'number')
  const numeric = columns.filter(isNum)
  const labels = columns.filter(c => !isNum(c) && col(c).some(v => v !== null))
  if (!numeric.length || !labels.length) return null
  const measure = numeric[0]  // one measure only, so counts and dollars never share an axis
  const distinct = (c: string) => new Set(col(c).map(String)).size
  const str = (v: unknown) => (v === null ? '(none)' : String(v))

  const named = labels.filter(c => !/(^|_)id$/i.test(c))
  const candidates = named.length ? named : labels
  // Long format (group, category, value): the label with few distinct values becomes the series. Only when each
  // (category, group) pair is a single row, so pivoting never overwrites values.
  const [a, b] = candidates
  const pairsUnique = !!b && new Set(rows.map((_, i) => `${col(a)[i]}\u0000${col(b)[i]}`)).size === rows.length
  const few = b ? Math.min(distinct(a), distinct(b)) : 0
  const series = pairsUnique && few > 1 && few <= 8 && Math.max(distinct(a), distinct(b)) > 1
    ? (distinct(a) <= distinct(b) ? a : b) : undefined
  const x = series ? (series === a ? b! : a) : candidates.find(c => distinct(c) === rows.length) ?? a
  if (!series && distinct(x) === rows.length && rows.length > 25) return null  // a listing, not a chart

  let data: Row[]
  let yKeys: string[]
  if (series) {
    const byX = new Map<string, Row>()
    rows.forEach((r, i) => {
      const k = str(col(x)[i])
      const o = byX.get(k) ?? { [x]: k }
      o[str(col(series)[i])] = r[columns.indexOf(measure)]
      byX.set(k, o)
    })
    data = [...byX.values()]
    yKeys = [...new Set(col(series).map(str))]
  } else {
    data = rows.map((_, i) => ({ [x]: str(col(x)[i]), [measure]: col(measure)[i] }))
    yKeys = [measure]
  }
  const kind = /year|month|date|_at$/i.test(x) ? 'line' : 'bar'
  const nice = (c: string) => c.replace(/_/g, ' ')
  return {
    spec: { chart_type: kind, x, y: [measure], ...(series && { series }), title: `${nice(measure)} by ${nice(x)}`
      .replace(/^\w/, s => s.toUpperCase()) + (series ? ` and ${nice(series)}` : '') },
    y_keys: yKeys, data, dataset: table.dataset, sql: table.sql, result_id: table.result_id,
  }
}
