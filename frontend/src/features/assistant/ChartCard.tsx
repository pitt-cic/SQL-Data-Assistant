import { useEffect, useRef, useState, type ReactNode } from 'react'
import { addPin, chartTypeOptions, datasetLabel, NOT_SAVED, type ChartPayload, type ChartSpec } from './api'
import ChartView from './ChartView'
import { downloadChartCsv } from './exportCsv'
import { exportChartPdf } from './exportPdf'

const EXPORT_WIDTH = 900
type ExportState = 'idle' | 'exporting' | 'error'

const TYPE_LABELS: Record<ChartSpec['chart_type'], string> = { bar: 'Bar', line: 'Line', pie: 'Pie', scatter: 'Scatter' }

/** A titled chart with a pin button (or custom actions), a data-table toggle, a chart-type picker and, with
 * `details`, an info side showing the question, the chart's description and its SQL. */
export default function ChartCard({ chart, actions, subtitle, question, loadedAt, details = false, pinnable = true,
                                    switchable = true }: {
  chart: ChartPayload
  actions?: ReactNode
  subtitle?: ReactNode
  /** When the data was fetched, printed in the PDF (pinned charts re-run live) */
  loadedAt?: Date
  /** The chat question the chart answered: saved when pinning, shown on the info side */
  question?: string
  details?: boolean
  pinnable?: boolean
  switchable?: boolean
}) {
  const [pinState, setPinState] = useState<'idle' | 'saving' | 'pinned' | 'error'>('idle')
  const [view, setView] = useState<'chart' | 'table' | 'info'>('chart')
  const toggle = (v: 'table' | 'info') => setView(cur => (cur === v ? 'chart' : v))
  const [kind, setKind] = useState(chart.spec.chart_type)
  const shown = { ...chart, spec: { ...chart.spec, chart_type: kind } }

  // PDF export: mount a light-themed chart off screen, wait for Recharts to draw it, then capture and build the PDF.
  const [exportState, setExportState] = useState<ExportState>('idle')
  const exportRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (exportState !== 'exporting') return
    let cancelled = false
    ;(async () => {
      try {
        const node = exportRef.current
        if (!node) throw new Error('Export container missing')
        const deadline = Date.now() + 2000
        while (!node.querySelector('svg.recharts-surface') && !node.querySelector('.muted') && Date.now() < deadline) {
          await new Promise(r => requestAnimationFrame(r))
        }
        await new Promise(r => requestAnimationFrame(r)) // one more frame so the legend is laid out
        if (cancelled) return
        await exportChartPdf({ chart: shown, question, loadedAt, chartNode: node })
        if (!cancelled) setExportState('idle')
      } catch (e) {
        console.error('PDF export failed', e)
        if (!cancelled) setExportState('error')
      }
    })()
    return () => { cancelled = true }
    // Only re-run when a new export is requested
  }, [exportState])

  const pin = async () => {
    setPinState('saving')
    try {
      await addPin(shown, question)
      setPinState('pinned')
    } catch {
      setPinState('error')
    }
  }

  const cols = [chart.spec.x, ...chart.y_keys]
  return (
    <div className="card chart-card">
      <div className="card-head">
        <div>
          <h3>{chart.spec.title}</h3>
          {subtitle && <div className="muted small">{subtitle}</div>}
        </div>
        <div className="card-actions">
          {details && (
            <button className="ghost" onClick={() => toggle('info')} aria-pressed={view === 'info'}
                    title={view === 'info' ? 'Back to the chart' : 'Question, description and SQL'}>
              {view === 'info' ? 'Chart' : 'ⓘ Info'}
            </button>
          )}
          <button className="ghost" onClick={() => toggle('table')}>{view === 'table' ? 'Chart' : 'Table'}</button>
          {pinnable && (
            <button className="ghost" onClick={pin} disabled={pinState === 'saving' || pinState === 'pinned'}>
              {pinState === 'pinned' ? '✓ Pinned' : pinState === 'error' ? 'Retry pin' : '📌 Pin'}
            </button>
          )}
          {actions}
        </div>
      </div>
      <div key={view} className={details ? 'card-face' : undefined}>
        {view === 'info' ? <CardInfo chart={chart} question={question} exportState={exportState}
                                     onExport={() => setExportState('exporting')} onCsv={() => downloadChartCsv(shown)} />
          : view === 'table' ? <DataTable columns={cols} rows={chart.data.map(r => cols.map(c => r[c]))} />
          : <ChartView chart={shown} />}
      </div>
      {switchable && view === 'chart' && (
        <div className="chart-picker">
          <span className="small muted">Chart type</span>
          <div className="segmented">
            {chartTypeOptions(chart).map(o => (
              <button key={o.type} className={kind === o.type ? 'active' : ''} disabled={!o.ok}
                      title={o.ok ? undefined : o.why} onClick={() => { setKind(o.type); setPinState('idle') }}>
                {TYPE_LABELS[o.type]}
                {o.type === chart.spec.chart_type && <span className="small muted"> (recommended)</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      {exportState === 'exporting' && (
        <div className="pdf-export" ref={exportRef} style={{ width: EXPORT_WIDTH }} aria-hidden>
          <ChartView chart={shown} width={EXPORT_WIDTH} height={420} />
        </div>
      )}
    </div>
  )
}

/** The back of a pinned card. Model text is shown as plain text, never as markup. Without `onExport`/`onCsv` (a pin
 * whose data failed to load) there is nothing to export, so the export row is left out. */
export function CardInfo({ chart, question, exportState = 'idle', onExport, onCsv }: {
  chart: ChartPayload
  question?: string
  exportState?: ExportState
  onExport?: () => void
  onCsv?: () => void
}) {
  return (
    <div className="card-info">
      <section>
        <div className="small muted">Question</div>
        {question ? <p>{question}</p> : <p className="small muted">{NOT_SAVED}</p>}
      </section>
      <section>
        <div className="small muted">About this chart</div>
        {chart.spec.description ? <p>{chart.spec.description}</p> : <p className="small muted">{NOT_SAVED}</p>}
      </section>
      <section>
        <div className="small muted">Dataset</div>
        <p>{datasetLabel(chart.dataset)}</p>
      </section>
      <details className="work">
        <summary>SQL</summary>
        <pre>{chart.sql}</pre>
      </details>
      {(onExport || onCsv) && (
        <div className="export-row">
          {exportState === 'error' && <span className="small error-text">Export failed. Try again.</span>}
          {onCsv && (
            <button onClick={onCsv} title="Download the data table as a CSV file (opens in Excel)">⬇ CSV</button>
          )}
          {onExport && (
            <button onClick={onExport} disabled={exportState === 'exporting'}
                    title="Download the chart, data table, question, description and SQL as a PDF">
              {exportState === 'exporting' ? 'Exporting…' : '⬇ Export PDF'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function DataTable({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{columns.map(c => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} className={typeof v === 'number' ? 'num' : undefined}>
                  {v === null || v === undefined ? <span className="muted">null</span>
                    : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
