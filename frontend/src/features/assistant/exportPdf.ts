import { datasetLabel, NOT_SAVED, type ChartPayload } from './api'
import { exportFileName } from './exportCsv'

const MARGIN = 40
const INK = '#1a1a19'
const MUTED = '#6b6a64'
const LABEL_SIZE = 9
const BODY_SIZE = 11

/** Renders a pinned card to a PDF (title, question, description, chart image, data table, SQL) and downloads it.
 * `chartNode` is the off-screen, light-themed chart container to capture. The PDF libraries load on first use. */
export async function exportChartPdf({ chart, question, loadedAt, chartNode }: {
  chart: ChartPayload
  question?: string
  /** When the card's data was fetched (pins re-run live) */
  loadedAt?: Date
  chartNode: HTMLElement
}) {
  const [{ jsPDF }, { autoTable }, { toPng }] = await Promise.all([
    import('jspdf'), import('jspdf-autotable'), import('html-to-image'),
  ])

  // The clone keeps the node's off-screen position unless it is reset here, which would capture a blank image.
  const chartImage = await toPng(chartNode, {
    pixelRatio: 2, backgroundColor: '#ffffff', style: { position: 'static', left: '0', top: '0' },
  })
  const imgW = chartNode.offsetWidth
  const imgH = chartNode.offsetHeight

  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const contentW = pageW - MARGIN * 2
  const bottom = pageH - MARGIN - 14 // leave room for the page-number footer
  let y = MARGIN

  const ensure = (h: number) => {
    if (y + h > bottom) {
      doc.addPage()
      y = MARGIN
    }
  }
  const text = (s: string, { size = BODY_SIZE, color = INK, font = 'helvetica', style = 'normal', gap = 4 } = {}) => {
    doc.setFont(font, style).setFontSize(size).setTextColor(color)
    const lineH = size * 1.3
    for (const line of doc.splitTextToSize(s, contentW) as string[]) {
      ensure(lineH)
      doc.text(line, MARGIN, y, { baseline: 'top' })
      y += lineH
    }
    y += gap
  }
  const label = (s: string) => {
    ensure(LABEL_SIZE * 1.3 + BODY_SIZE * 1.3) // keep a label with its first line
    text(s.toUpperCase(), { size: LABEL_SIZE, color: MUTED, style: 'bold', gap: 2 })
  }
  const section = (title: string, body: string | undefined) => {
    label(title)
    if (body) text(body, { gap: 10 })
    else text(NOT_SAVED, { color: MUTED, style: 'italic', gap: 10 })
  }

  // Header
  text(chart.spec.title, { size: 16, style: 'bold', gap: 2 })
  const day = { year: 'numeric', month: 'short', day: 'numeric' } as const
  const meta = [datasetLabel(chart.dataset)]
  if (loadedAt) meta.push(`Data as of ${loadedAt.toLocaleString('en-US', { ...day, hour: 'numeric', minute: '2-digit' })}`)
  meta.push(`Exported ${new Date().toLocaleDateString('en-US', day)}`)
  text(meta.join(' · '), { size: 9, color: MUTED, gap: 14 })

  section('Question', question)
  section('About this chart', chart.spec.description)

  // Chart: full content width, scaled down to fit one page if it is taller than that.
  const labelH = LABEL_SIZE * 1.3 + 2
  let w = contentW
  let h = (imgH / imgW) * w
  const maxH = bottom - MARGIN - labelH
  if (h > maxH) {
    w *= maxH / h
    h = maxH
  }
  ensure(labelH + h) // keep the label on the same page as the image
  label('Chart')
  doc.addImage(chartImage, 'PNG', MARGIN, y, w, h, undefined, 'FAST')
  y += h + 16

  // Data table
  const cols = [chart.spec.x, ...chart.y_keys]
  const numeric = cols.map(c => chart.data.some(r => typeof r[c] === 'number'))
  label('Data')
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: pageH - bottom },
    head: [cols],
    body: chart.data.map(r => cols.map(c => {
      const v = r[c]
      return v === null || v === undefined ? 'null'
        : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v)
    })),
    // Numeric columns are right-aligned, header included.
    didParseCell: ({ cell, column }) => { if (numeric[column.index]) cell.styles.halign = 'right' },
    styles: { fontSize: 8.5, textColor: INK, cellPadding: 3 },
    headStyles: { fillColor: '#ecebe6', textColor: INK, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: '#f7f7f4' },
    showHead: 'everyPage',
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 18

  // SQL
  label('SQL')
  text(chart.sql, { font: 'courier', size: 9 })

  // Page numbers
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(MUTED)
    doc.text(`Page ${i} of ${pages}`, pageW - MARGIN, pageH - MARGIN / 2, { align: 'right' })
  }

  doc.save(exportFileName(chart.spec.title, 'pdf'))
}
