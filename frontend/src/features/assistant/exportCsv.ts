import type { ChartPayload } from './api'

/** `<slugified title>-<local YYYY-MM-DD>.<ext>`, shared by the PDF and CSV exports. */
export function exportFileName(title: string, ext: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'chart'
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${slug}-${day}.${ext}`
}

/** One CSV field: raw values, RFC 4180 quoting, and text that a spreadsheet would run as a formula made literal. */
function field(v: unknown) {
  if (v === null || v === undefined) return ''
  let s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v)
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** Downloads the card's data table (the chart's x column and series) as a CSV file. */
export function downloadChartCsv(chart: ChartPayload) {
  const cols = [chart.spec.x, ...chart.y_keys]
  const lines = [cols, ...chart.data.map(r => cols.map(c => r[c]))].map(row => row.map(field).join(','))
  // The BOM makes Excel read the file as UTF-8.
  const blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = exportFileName(chart.spec.title, 'csv')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
