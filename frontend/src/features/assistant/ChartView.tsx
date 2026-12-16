import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer,
  Scatter, ScatterChart, Tooltip, XAxis, YAxis,
} from 'recharts'
import type { ChartPayload, Row } from './api'

// Categorical slots, assigned in fixed order (validated default palette; light/dark values live in index.css).
const MAX_SERIES = 8
const MAX_SCATTER_SERIES = 3
const MAX_PIE_SLICES = 6
const color = (i: number) => `var(--series-${(i % MAX_SERIES) + 1})`

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
export const fmt = (v: unknown) => (typeof v === 'number' ? full.format(v) : String(v ?? '—'))
const tick = (v: unknown) => (typeof v === 'number' ? compact.format(v) : String(v))
const truncate = (s: string, n = 22) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Column name -> readable label: total_revenue -> "Total revenue". Pivoted series values pass through. */
export const humanize = (c: string) => (/[_]/.test(c) || c === c.toLowerCase()
  ? c.replace(/_/g, ' ').replace(/^\w/, s => s.toUpperCase()) : c)

const axis = { stroke: 'var(--axis)', tick: { fill: 'var(--text-muted)', fontSize: 12 }, tickLine: false }
const labelStyle = { fill: 'var(--text-secondary)', fontSize: 12 }
const xTitle = (value: string) => ({ value, position: 'insideBottom' as const, offset: -12, ...labelStyle })
const yTitle = (value: string) => ({ value, angle: -90, position: 'insideLeft' as const, offset: 4,
                                     style: { textAnchor: 'middle' as const }, ...labelStyle })
const margin = { top: 8, right: 16, bottom: 24, left: 8 }
const grid = <CartesianGrid stroke="var(--grid)" strokeDasharray="0" vertical={false} />
const tooltip = (
  <Tooltip
    formatter={(v: unknown) => fmt(v)}
    contentStyle={{ background: 'var(--surface-1)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)' }}
    labelStyle={{ color: 'var(--text-secondary)' }}
    cursor={{ fill: 'var(--hover-wash)', stroke: 'var(--axis)' }}
  />
)
// Legend text stays in neutral ink; only the swatch carries the series color. On top, so it never collides with
// the x-axis title at the bottom.
const legend = (
  <Legend iconType="circle" iconSize={8} verticalAlign="top" wrapperStyle={{ fontSize: 12, paddingBottom: 8 }}
          formatter={v => <span style={{ color: 'var(--text-secondary)' }}>{v}</span>} />
)

/** Fold slices beyond the first MAX_PIE_SLICES-1 (by size) into "Other". */
function pieData(data: Row[], x: string, y: string) {
  const sorted = [...data].sort((a, b) => Number(b[y] ?? 0) - Number(a[y] ?? 0))
  if (sorted.length <= MAX_PIE_SLICES) return sorted
  const head = sorted.slice(0, MAX_PIE_SLICES - 1)
  const rest = sorted.slice(MAX_PIE_SLICES - 1).reduce((s, r) => s + Number(r[y] ?? 0), 0)
  return [...head, { [x]: 'Other', [y]: rest }]
}

/** `width` fixes the chart width and drops the scroll cap on tall bar charts (used for the off-screen PDF capture). */
export default function ChartView({ chart, height = 320, width }: { chart: ChartPayload; height?: number; width?: number }) {
  const { spec, data } = chart
  const x = spec.x
  const kind = spec.chart_type
  const ys = chart.y_keys.slice(0, kind === 'scatter' ? MAX_SCATTER_SERIES : MAX_SERIES)
  const multi = ys.length > 1
  const xLabel = spec.x_label || humanize(x)
  const yLabel = spec.y_label || (multi ? '' : humanize(ys[0] ?? ''))

  if (!data.length || !ys.some(y => data.some(r => typeof r[y] === 'number'))) {
    return <p className="muted">No data to chart.</p>
  }

  let body
  if (kind === 'pie') {
    const slices = pieData(data, x, ys[0])
    body = (
      <PieChart>
        <Pie data={slices} dataKey={ys[0]} nameKey={x} innerRadius="55%" outerRadius="85%"
             stroke="var(--surface-1)" strokeWidth={2} isAnimationActive={false}>
          {slices.map((_, i) => <Cell key={i} fill={color(i)} />)}
        </Pie>
        {tooltip}
        {legend}
      </PieChart>
    )
  } else if (kind === 'line') {
    body = (
      <LineChart data={data} margin={margin}>
        {grid}
        <XAxis dataKey={x} {...axis} tickFormatter={v => truncate(String(v), 12)} label={xTitle(xLabel)} />
        <YAxis {...axis} axisLine={false} tickFormatter={tick} width={64} label={yTitle(yLabel)} />
        {tooltip}
        {multi && legend}
        {ys.map((y, i) => (
          <Line key={y} dataKey={y} name={humanize(y)} stroke={color(i)} strokeWidth={2} isAnimationActive={false} connectNulls
                dot={data.length <= 40 ? { r: 4, fill: color(i), stroke: 'var(--surface-1)', strokeWidth: 2 } : false}
                activeDot={{ r: 5, stroke: 'var(--surface-1)', strokeWidth: 2 }} />
        ))}
      </LineChart>
    )
  } else if (kind === 'scatter') {
    body = (
      <ScatterChart margin={margin}>
        <CartesianGrid stroke="var(--grid)" />
        <XAxis dataKey={x} type="number" name={xLabel} {...axis} tickFormatter={tick} label={xTitle(xLabel)} />
        <YAxis type="number" {...axis} axisLine={false} tickFormatter={tick} width={64} label={yTitle(yLabel)} />
        {tooltip}
        {multi && legend}
        {ys.map((y, i) => (
          <Scatter key={y} name={humanize(y)} data={data.map(r => ({ [x]: r[x], [y]: r[y] }))} dataKey={y}
                   fill={color(i)} stroke="var(--surface-1)" strokeWidth={2} isAnimationActive={false} />
        ))}
      </ScatterChart>
    )
  } else {
    // Horizontal bars when there are many categories or long labels, so the labels stay readable.
    const longLabels = data.some(r => String(r[x]).length > 10)
    const timeLike = /year|month|date|quarter|_at$/i.test(x)
    const horizontal = !timeLike && (data.length > 8 || longLabels)
    const radius: [number, number, number, number] = horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]
    const h = horizontal ? Math.max(height, data.length * (multi ? 14 * ys.length + 12 : 28) + 60) : height
    return (
      <div className="chart-scroll" style={width ? undefined : { maxHeight: Math.max(height, 520) }}>
        <ResponsiveContainer width={width ?? '100%'} height={h}>
          <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} barCategoryGap={4} barGap={2}
                    margin={margin}>
            <CartesianGrid stroke="var(--grid)" horizontal={!horizontal} vertical={horizontal} />
            {horizontal ? (
              <>
                <XAxis type="number" {...axis} tickFormatter={tick} label={xTitle(yLabel)} />
                <YAxis type="category" dataKey={x} {...axis} width={190} interval={0}
                       tickFormatter={v => truncate(String(v), 24)} />
              </>
            ) : (
              <>
                <XAxis dataKey={x} {...axis} interval={0} tickFormatter={v => truncate(String(v), 12)}
                       label={xTitle(xLabel)} />
                <YAxis {...axis} axisLine={false} tickFormatter={tick} width={64} label={yTitle(yLabel)} />
              </>
            )}
            {tooltip}
            {multi && legend}
            {ys.map((y, i) => (
              <Bar key={y} dataKey={y} name={humanize(y)} fill={color(i)} maxBarSize={24}
                   radius={spec.series && i < ys.length - 1 ? 0 : radius /* stacks: round only the outer end */}
                   stackId={spec.series ? 'stack' : undefined} stroke="var(--surface-1)" strokeWidth={spec.series ? 1 : 0}
                   isAnimationActive={false} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    )
  }

  return (
    <ResponsiveContainer width={width ?? '100%'} height={height}>
      {body}
    </ResponsiveContainer>
  )
}
