import { useEffect, useRef, useState } from 'react'
import { datasetLabel, deletePin, getOverview, getPinData, getPins, type ChartPayload, type Info, type Overview, type Pin } from './api'
import ChartCard, { CardInfo } from './ChartCard'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const UNDO_MS = 6000

type PendingRemoval = { pin: Pin; index: number; timer: ReturnType<typeof setTimeout> }

export default function Dashboard({ info, infoFailed }: { info: Info | null; infoFailed: boolean }) {
  const [picked, setDataset] = useState('')
  const dataset = picked || info?.datasets?.[0]?.name || ''  // first dataset until one is picked
  const [overview, setOverview] = useState<Overview | null>(null)
  const [pins, setPins] = useState<Pin[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setOverview(null)
    if (!dataset) return
    getOverview(dataset).then(setOverview, e => setError(e.message))
  }, [dataset])

  useEffect(() => { getPins().then(setPins, e => setError(e.message)) }, [])

  // Removing a pin hides it right away and deletes it after UNDO_MS, so it can be undone until then. Only one removal
  // is pending at a time: a new one (or leaving the dashboard) sends the previous deletion straight away.
  const [pending, setPending] = useState<PendingRemoval | null>(null)
  const pendingRef = useRef<PendingRemoval | null>(null)

  const commit = (p: PendingRemoval) => {
    clearTimeout(p.timer)
    if (pendingRef.current === p) {
      pendingRef.current = null
      setPending(null)
    }
    deletePin(p.pin.id).catch(e => {
      // Put it back where it was so the user can see it was not removed.
      setPins(ps => {
        if (!ps || ps.some(x => x.id === p.pin.id)) return ps
        const next = [...ps]
        next.splice(Math.min(p.index, next.length), 0, p.pin)
        return next
      })
      setError(`Could not remove “${p.pin.title}”: ${(e as Error).message}`)
    })
  }

  const remove = (pin: Pin) => {
    if (pendingRef.current) commit(pendingRef.current)
    const index = pins?.findIndex(p => p.id === pin.id) ?? -1
    if (index < 0) return
    setPins(ps => ps?.filter(p => p.id !== pin.id) ?? null)
    const p: PendingRemoval = { pin, index, timer: setTimeout(() => commit(p), UNDO_MS) }
    pendingRef.current = p
    setPending(p)
  }

  const undo = () => {
    const p = pendingRef.current
    if (!p) return
    clearTimeout(p.timer)
    pendingRef.current = null
    setPending(null)
    setPins(ps => {
      if (!ps) return ps
      const next = [...ps]
      next.splice(Math.min(p.index, next.length), 0, p.pin)
      return next
    })
  }

  // Leaving the dashboard sends a pending deletion now instead of dropping it.
  useEffect(() => () => {
    const p = pendingRef.current
    if (p) {
      clearTimeout(p.timer)
      deletePin(p.pin.id).catch(() => {})
    }
  }, [])

  return (
    <div className="dashboard">
      {error && <div className="error">{error}</div>}

      <section>
        <h2>Your pinned charts</h2>
        {pins === null ? <p className="muted">Loading…</p>
          : pins.length === 0 ? <p className="muted">Nothing pinned yet. Ask a question in Chat and press 📌 Pin on a chart. Only you see your pins.</p>
          : <div className="grid">{pins.map(p => <PinnedChart key={p.id} pin={p} onRemove={() => remove(p)} />)}</div>}
      </section>

      <section>
        <div className="section-head">
          <h2>Dataset overview</h2>
          <div className="segmented">
            {(info?.datasets ?? []).map(d => (
              <button key={d.name} className={d.name === dataset ? 'active' : ''} onClick={() => setDataset(d.name)}>
                {d.label}
              </button>
            ))}
          </div>
        </div>
        {!dataset ? (
          infoFailed ? <div className="error">Could not reach the backend, so the datasets could not be loaded. Try reloading the page.</div>
            : info ? <p className="muted">No datasets are set up yet.</p>
            : <p className="muted">Loading…</p>
        ) : !overview ? <p className="muted">Loading…</p> : (
          <>
            <div className="kpis">
              {overview.kpis.map(k => (
                <div key={k.label} className="card kpi">
                  <div className="muted small">{k.label}</div>
                  <div className="kpi-value">{typeof k.value === 'number' ? (k.value >= 10_000 ? compact.format(k.value) : k.value.toLocaleString()) : k.value}</div>
                </div>
              ))}
            </div>
            <div className="grid">
              {overview.charts.map(c => <ChartCard key={c.spec.title} chart={c} switchable={false} />)}
            </div>
          </>
        )}
      </section>

      {pending && (
        <div className="toast" role="status">
          <span>Removed “{pending.pin.title}”</span>
          <button className="link" onClick={undo}>Undo</button>
        </div>
      )}
    </div>
  )
}

/** "2:14 PM" today, "Nov 9, 2:14 PM" on an earlier day. */
function asOf(d: Date) {
  const sameDay = d.toDateString() === new Date().toDateString()
  return d.toLocaleString('en-US', sameDay ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function PinnedChart({ pin, onRemove }: { pin: Pin; onRemove: () => void }) {
  const [chart, setChart] = useState<ChartPayload | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showInfo, setShowInfo] = useState(false)

  const load = () => {
    setError('')
    setLoading(true)
    getPinData(pin.id).then(
      d => {
        setChart({ spec: pin.spec, y_keys: d.y_keys, data: d.data, dataset: pin.dataset, sql: pin.sql })
        setLoadedAt(new Date())
      },
      e => setError(e.message),
    ).finally(() => setLoading(false))
  }
  useEffect(load, [pin.id])

  const refresh = (
    <button className="ghost" onClick={load} disabled={loading} title="Re-run the query">{loading ? '…' : '↻'}</button>
  )
  const remove = <button className="ghost" onClick={onRemove} title="Remove from dashboard">✕</button>
  const dataset = datasetLabel(pin.dataset)

  if (!chart) {
    // Not loaded (yet). If the query failed, the info side still shows the question and SQL, to see what broke.
    return (
      <div className="card chart-card">
        <div className="card-head">
          <div>
            <h3>{pin.title}</h3>
            <div className="muted small">{dataset}</div>
          </div>
          <div className="card-actions">
            {error && (
              <button className="ghost" onClick={() => setShowInfo(v => !v)} aria-pressed={showInfo}
                      title={showInfo ? 'Hide details' : 'Question, description and SQL'}>
                {showInfo ? 'Hide info' : 'ⓘ Info'}
              </button>
            )}
            {refresh}
            {remove}
          </div>
        </div>
        {error ? <div className="error small">{error}</div> : <p className="muted">Loading…</p>}
        {error && showInfo && (
          <div className="card-face" style={{ marginTop: 12 }}>
            <CardInfo chart={{ spec: pin.spec, dataset: pin.dataset, sql: pin.sql, data: [], y_keys: [] }}
                      question={pin.question} />
          </div>
        )}
      </div>
    )
  }

  const subtitle = error
    ? <span className="error-text" title={error}>{dataset} · Refresh failed, showing data from {asOf(loadedAt!)}</span>
    : `${dataset} · Data as of ${asOf(loadedAt!)}`
  return (
    <ChartCard chart={chart} pinnable={false} switchable={false} details question={pin.question}
               loadedAt={loadedAt ?? undefined} actions={<>{refresh}{remove}</>} subtitle={subtitle} />
  )
}
