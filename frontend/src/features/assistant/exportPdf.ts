import type { jsPDF as JsPDF } from 'jspdf'
import { datasetLabel, NOT_SAVED, type ChartPayload, type QueryStep } from './api'
import { exportFileName } from './exportCsv'

const MARGIN = 40
const INK = '#1a1a19'
const MUTED = '#6b6a64'
const RULE = '#d8d7d0'
const LABEL_SIZE = 9
const BODY_SIZE = 11
/** Rows of chart data printed per chart in a chat export (the single-chart export prints them all) */
const CHAT_TABLE_ROWS = 25
const DAY = { year: 'numeric', month: 'short', day: 'numeric' } as const

export interface CapturedChart { image: string; w: number; h: number }

const frame = () => new Promise(r => requestAnimationFrame(r))

/** Waits for Recharts to draw into an off-screen, light-themed chart container, then captures it as a PNG. */
export async function captureChart(node: HTMLElement): Promise<CapturedChart> {
  const { toPng } = await import('html-to-image')
  const deadline = Date.now() + 2000
  while (!node.querySelector('svg.recharts-surface') && !node.querySelector('.muted') && Date.now() < deadline) {
    await frame()
  }
  await frame() // one more frame so the legend is laid out
  // The clone keeps the node's off-screen position unless it is reset here, which would capture a blank image.
  const image = await toPng(node, {
    pixelRatio: 2, backgroundColor: '#ffffff', style: { position: 'static', left: '0', top: '0' },
  })
  return { image, w: node.offsetWidth, h: node.offsetHeight }
}

/** The standard PDF fonts only cover Latin-1, so common typographic characters from model text are made plain. */
function pdfSafe(s: string) {
  return s
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•●▪]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/→/g, '->')
    .replace(/≈/g, '~')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
}

/** Model-written markdown as plain text: the PDF prints the words, never markup, links or images. */
export function markdownToPlain(md: string) {
  return md.split(/\r?\n/)
    .filter(l => !/^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*(:?-{2,}:?)?\s*$/.test(l)) // markdown table separator rows
    .map(l => l
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^(\s*)[-*+]\s+/, '$1- ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .replace(/(^|[^*\w])\*(?=\S)([^*]+?)\*(?!\w)/g, '$1$2'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const cell = (v: unknown) => v === null || v === undefined ? 'null'
  : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v)

/** Page layout helpers over a jsPDF document; each one advances the cursor and starts a new page when needed. */
function createWriter(doc: JsPDF, autoTable: typeof import('jspdf-autotable').autoTable) {
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const contentW = pageW - MARGIN * 2
  const bottom = pageH - MARGIN - 14 // leave room for the page-number footer
  let y = MARGIN

  const newPage = () => {
    doc.addPage()
    y = MARGIN
  }
  const ensure = (h: number) => { if (y + h > bottom) newPage() }
  const text = (s: string, { size = BODY_SIZE, color = INK, font = 'helvetica', style = 'normal', gap = 4 } = {}) => {
    doc.setFont(font, style).setFontSize(size).setTextColor(color)
    const lineH = size * 1.3
    for (const line of doc.splitTextToSize(pdfSafe(s), contentW) as string[]) {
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
  const section = (title: string, body: string | undefined, missing = NOT_SAVED) => {
    label(title)
    if (body) text(body, { gap: 10 })
    else text(missing, { color: MUTED, style: 'italic', gap: 10 })
  }

  /** A labelled chart image at full content width, scaled down to fit one page if it is taller than that. */
  const image = (title: string, { image: png, w: imgW, h: imgH }: CapturedChart) => {
    const labelH = LABEL_SIZE * 1.3 + 2
    let w = contentW
    let h = (imgH / imgW) * w
    const maxH = bottom - MARGIN - labelH
    if (h > maxH) {
      w *= maxH / h
      h = maxH
    }
    ensure(labelH + h) // keep the label on the same page as the image
    label(title)
    doc.addImage(png, 'PNG', MARGIN, y, w, h, undefined, 'FAST')
    y += h + 16
  }

  /** The chart's x column and series as a table, optionally cut to the first `maxRows` rows with a note. */
  const table = (chart: ChartPayload, maxRows = Infinity) => {
    const cols = [chart.spec.x, ...chart.y_keys]
    const numeric = cols.map(c => chart.data.some(r => typeof r[c] === 'number'))
    const rows = chart.data.slice(0, maxRows)
    label('Data')
    autoTable(doc, {
      startY: y,
      margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: pageH - bottom },
      head: [cols.map(pdfSafe)],
      body: rows.map(r => cols.map(c => pdfSafe(cell(r[c])))),
      // Numeric columns are right-aligned, header included.
      didParseCell: ({ cell, column }) => { if (numeric[column.index]) cell.styles.halign = 'right' },
      styles: { fontSize: 8.5, textColor: INK, cellPadding: 3 },
      headStyles: { fillColor: '#ecebe6', textColor: INK, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: '#f7f7f4' },
      showHead: 'everyPage',
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6
    if (chart.data.length > rows.length) {
      text(`Showing the first ${rows.length} of ${chart.data.length.toLocaleString('en-US')} rows.`,
           { size: 8.5, color: MUTED, style: 'italic' })
    }
    y += 12
  }

  const rule = () => {
    ensure(12)
    doc.setDrawColor(RULE).setLineWidth(0.75).line(MARGIN, y, pageW - MARGIN, y)
    y += 12
  }

  /** Stamps "Page i of n" on every page and downloads the file. */
  const save = (fileName: string) => {
    const pages = doc.getNumberOfPages()
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i)
      doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(MUTED)
      doc.text(`Page ${i} of ${pages}`, pageW - MARGIN, pageH - MARGIN / 2, { align: 'right' })
    }
    doc.save(fileName)
  }

  return { text, label, section, image, table, rule, newPage, save, gap: (h: number) => { y += h } }
}

async function newDocument() {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  return createWriter(doc, autoTable)
}

/** Renders a pinned card to a PDF (title, question, description, chart image, data table, SQL) and downloads it.
 * `chartNode` is the off-screen, light-themed chart container to capture. The PDF libraries load on first use.
 * `isCancelled` is checked before downloading, so an export abandoned mid-way (unmount, effect re-run) saves nothing. */
export async function exportChartPdf({ chart, question, loadedAt, chartNode, isCancelled }: {
  chart: ChartPayload
  question?: string
  /** When the card's data was fetched (pins re-run live) */
  loadedAt?: Date
  chartNode: HTMLElement
  isCancelled?: () => boolean
}) {
  const [captured, pdf] = await Promise.all([captureChart(chartNode), newDocument()])
  if (isCancelled?.()) return

  // Header
  pdf.text(chart.spec.title, { size: 16, style: 'bold', gap: 2 })
  const meta = [datasetLabel(chart.dataset)]
  if (loadedAt) meta.push(`Data as of ${loadedAt.toLocaleString('en-US', { ...DAY, hour: 'numeric', minute: '2-digit' })}`)
  meta.push(`Exported ${new Date().toLocaleDateString('en-US', DAY)}`)
  pdf.text(meta.join(' · '), { size: 9, color: MUTED, gap: 14 })

  pdf.section('Question', question)
  pdf.section('About this chart', chart.spec.description)
  pdf.image('Chart', captured)
  pdf.table(chart)
  pdf.label('SQL')
  pdf.text(chart.sql, { font: 'courier', size: 9 })

  pdf.save(exportFileName(chart.spec.title, 'pdf'))
}

/** One question from a chat and everything the assistant produced to answer it. */
export interface ChatArtifact {
  question: string
  queries: QueryStep[]
  charts: { chart: ChartPayload; image: CapturedChart; auto?: boolean }[]
  /** The assistant's written answer (markdown) */
  text: string
  /** A clarifying question the assistant asked instead of answering */
  clarify?: { question: string; options: string[] }
  error?: string
}

/** Renders a whole conversation to one PDF, one artifact per question (each starting on its own page). */
export async function exportChatPdf({ title, createdAt, artifacts }: {
  title: string
  createdAt?: string
  artifacts: ChatArtifact[]
}) {
  const pdf = await newDocument()

  // Cover block
  pdf.text(title || 'Chat export', { size: 18, style: 'bold', gap: 2 })
  const meta = [`${artifacts.length} question${artifacts.length === 1 ? '' : 's'}`]
  if (createdAt) meta.push(`Chat started ${new Date(createdAt).toLocaleDateString('en-US', DAY)}`)
  meta.push(`Exported ${new Date().toLocaleDateString('en-US', DAY)}`)
  pdf.text(meta.join(' · '), { size: 9, color: MUTED, gap: 10 })
  pdf.rule()

  artifacts.forEach((a, i) => {
    if (i > 0) pdf.newPage()
    pdf.label(`Question ${i + 1}`)
    pdf.text(a.question, { size: 14, style: 'bold', gap: 12 })

    const queries = a.queries.filter(q => !q.error)
    pdf.label(queries.length === 1 ? 'SQL query' : 'SQL queries')
    if (!queries.length) pdf.text('No queries were run for this question.', { color: MUTED, style: 'italic', gap: 10 })
    queries.forEach(q => {
      pdf.text(`[${datasetLabel(q.dataset)}] ${q.purpose}`, { size: 9.5, style: 'bold', gap: 2 })
      pdf.text(q.sql, { font: 'courier', size: 8.5, gap: 10 })
    })

    a.charts.forEach(({ chart, image, auto }) => {
      pdf.gap(4)
      pdf.text(chart.spec.title + (auto ? ' (auto chart)' : ''), { size: 12, style: 'bold', gap: 2 })
      pdf.text(datasetLabel(chart.dataset), { size: 9, color: MUTED, gap: 6 })
      if (chart.spec.description) pdf.text(chart.spec.description, { size: 10, gap: 8 })
      pdf.image('Chart', image)
      pdf.table(chart, CHAT_TABLE_ROWS)
    })

    const answer = markdownToPlain(a.text)
    if (answer || !a.clarify) pdf.section('Response', answer, 'No written response.')
    if (a.clarify) {
      pdf.section('Assistant asked', [a.clarify.question, ...a.clarify.options.map(o => `- ${o}`)].join('\n'))
    }
    if (a.error) pdf.section('Error', markdownToPlain(a.error))
  })

  pdf.save(exportFileName(title || 'chat', 'pdf'))
}
