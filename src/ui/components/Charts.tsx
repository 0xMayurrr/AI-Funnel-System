import { useState } from 'react'

export function MiniBars({ color = '#7c3aed', values = [4, 6, 8, 5, 9, 12, 10] }: { color?: string; values?: number[] }) {
  const max = Math.max(...values, 1)
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '32px', padding: '2px 0' }}>
      {values.map((v, i) => {
        const heightPct = Math.max(14, Math.round((v / max) * 100))
        const isHighlight = i === values.length - 2 || i === values.length - 1
        return (
          <span
            key={i}
            style={{
              width: '5px',
              height: `${heightPct}%`,
              borderRadius: '2px',
              backgroundColor: isHighlight ? color : `${color}35`,
              transition: 'all 0.2s ease',
            }}
          />
        )
      })}
    </div>
  )
}

export function RevenueTrendChart({
  title = 'Pipeline & Revenue Trend',
  total = '$9.7M',
  growth = '+22% vs last month',
  series,
}: {
  title?: string
  total?: string
  growth?: string
  series?: Array<{ label: string; val: number; amount: string }>
}) {
  const [period, setPeriod] = useState<'1W' | '1M' | '6M' | '1Y'>('1Y')
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)

  const allMonths = series && series.length > 0 ? series : [
    { label: 'May', val: 38, amount: '$1.4M' },
    { label: 'Jun', val: 52, amount: '$2.1M' },
    { label: 'Jul', val: 64, amount: '$2.8M' },
    { label: 'Aug', val: 58, amount: '$2.5M' },
    { label: 'Sep', val: 74, amount: '$3.1M' },
    { label: 'Oct', val: 68, amount: '$2.9M' },
    { label: 'Nov', val: 88, amount: '$3.8M' },
    { label: 'Dec', val: 80, amount: '$3.4M' },
  ]

  const months =
    period === '1W' ? allMonths.slice(-2)
      : period === '1M' ? allMonths.slice(-4)
      : period === '6M' ? allMonths.slice(-6)
      : allMonths

  return (
    <div className="panel chart-panel">
      <div className="chart-header">
        <div>
          <span className="chart-subtitle">{title}</span>
          <div className="chart-stat-row">
            <span className="chart-stat-big">{total}</span>
            <span className="chart-growth-pill">{growth}</span>
          </div>
        </div>
        <div className="chart-period-toggle">
          {(['1W', '1M', '6M', '1Y'] as const).map(p => (
            <button
              key={p}
              type="button"
              className={`period-btn ${period === p ? 'active' : ''}`}
              onClick={() => {
                setPeriod(p)
                setHoveredIdx(null)
              }}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="bar-chart-container">
        <div className="y-axis-labels">
          <span>$4M</span>
          <span>$3M</span>
          <span>$2M</span>
          <span>$1M</span>
          <span>0</span>
        </div>

        <div className="bars-area" onMouseLeave={() => setHoveredIdx(null)}>
          {months.map((m, idx) => {
            const isHovered = hoveredIdx === idx
            const isSelected = hoveredIdx !== null ? isHovered : idx === months.length - 1
            return (
              <div
                key={m.label}
                className="bar-column"
                tabIndex={0}
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setHoveredIdx(idx)}
                onBlur={() => setHoveredIdx(null)}
              >
                <div className="bar-track">
                  {isHovered && (
                    <div className="bar-tooltip" style={{ bottom: `calc(${Math.min(m.val, 95)}% + 8px)` }}>
                      <small>{m.label} Pipeline</small>
                      <strong>{m.amount}</strong>
                    </div>
                  )}
                  <div
                    className={`bar-fill purple-stepped ${isSelected ? 'highlight' : ''}`}
                    style={{ height: `${m.val}%` }}
                  />
                </div>
                <span className="bar-label">{m.label}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function RetentionSegmentedBars({
  title = 'Show-Up & Recovery Rate',
  headline = '94%',
  delta = '+12% vs last month',
}: {
  title?: string
  headline?: string
  delta?: string
}) {
  const columns = [
    { label: 'Jun', segs: [26, 22, 18] },
    { label: 'Jul', segs: [30, 24, 20] },
    { label: 'Aug', segs: [28, 26, 22] },
    { label: 'Sep', segs: [34, 24, 22] },
    { label: 'Oct', segs: [32, 28, 24] },
    { label: 'Nov', segs: [38, 28, 26] },
  ]

  return (
    <div className="panel chart-panel">
      <div className="chart-header">
        <div>
          <span className="chart-subtitle">{title}</span>
          <div className="chart-stat-row">
            <span className="chart-stat-big">{headline}</span>
            <span className="chart-growth-pill">{delta}</span>
          </div>
        </div>
        <div className="seg-legend">
          <span><i style={{ background: '#5b21b6' }} /> Booked</span>
          <span><i style={{ background: '#8b5cf6' }} /> Recovered</span>
          <span><i style={{ background: '#ddd6fe' }} /> Nurture</span>
        </div>
      </div>
      <div className="seg-bars-grid">
        {columns.map(col => (
          <div key={col.label} className="seg-bar-col">
            <div className="seg-bar-stack">
              <div className="seg-block light" style={{ height: `${col.segs[2]}%` }} />
              <div className="seg-block mid" style={{ height: `${col.segs[1]}%` }} />
              <div className="seg-block dark" style={{ height: `${col.segs[0]}%` }} />
            </div>
            <span className="bar-label">{col.label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function LeadsBreakdownCard({
  items,
  sourceData,
  qualificationData,
}: {
  items: Array<{ label: string; count: number; pct: number; color: string }>
  sourceData?: Array<{ label: string; count: number; pct: number; color: string }>
  qualificationData?: Array<{ label: string; count: number; pct: number; color: string }>
}) {
  const [tab, setTab] = useState<'status' | 'sources' | 'qualification'>('status')

  const sourceItems = sourceData ?? [
    { label: 'Meta / Instagram Ads', count: 56, pct: 43, color: '#6d28d9' },
    { label: 'WhatsApp Direct', count: 36, pct: 28, color: '#8b5cf6' },
    { label: 'Public Funnel URL', count: 23, pct: 18, color: '#a78bfa' },
    { label: 'Missed Call Recovery', count: 14, pct: 11, color: '#ddd6fe' },
  ]

  const qualItems = qualificationData ?? [
    { label: 'Hot Qualified (80–100)', count: 48, pct: 37, color: '#5b21b6' },
    { label: 'Warm Review (60–79)', count: 41, pct: 32, color: '#7c3aed' },
    { label: 'Nurture (40–59)', count: 25, pct: 19, color: '#a78bfa' },
    { label: 'Disqualified (< 40)', count: 15, pct: 12, color: '#cbd5e1' },
  ]

  const activeItems = tab === 'status' ? items : tab === 'sources' ? sourceItems : qualItems

  return (
    <div className="panel chart-panel">
      <div className="chart-header" style={{ marginBottom: '12px' }}>
        <span className="chart-subtitle" style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
          Leads Management
        </span>
      </div>

      <div className="seg-tabs">
        {(['status', 'sources', 'qualification'] as const).map(t => (
          <button
            key={t}
            type="button"
            className={`seg-tab ${tab === t ? 'active' : ''}`}
            onClick={() => setTab(t)}
          >
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {/* Stacked top progress bar */}
      <div className="stacked-progress-bar">
        {activeItems.map(item => (
          <div
            key={item.label}
            style={{ width: `${Math.max(item.pct, 4)}%`, backgroundColor: item.color }}
            title={`${item.label}: ${item.pct}%`}
          />
        ))}
      </div>

      <div className="breakdown-list">
        {activeItems.map(item => (
          <div key={item.label} className="breakdown-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="breakdown-dot" style={{ backgroundColor: item.color }} />
              <span className="breakdown-label">{item.label}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <strong className="breakdown-count">{item.count} leads</strong>
              <span className="breakdown-pct">{item.pct}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function AcquisitionSourcesDonut() {
  const sources = [
    { label: 'Meta Ads', pct: 43, color: '#6d28d9' },
    { label: 'Direct WhatsApp', pct: 28, color: '#8b5cf6' },
    { label: 'Public Funnels', pct: 18, color: '#a78bfa' },
    { label: 'Missed Call AI', pct: 11, color: '#ddd6fe' },
  ]

  return (
    <div className="panel chart-panel donut-panel">
      <div className="chart-header">
        <h3 className="chart-title">Top Acquisition Sources</h3>
      </div>

      <div className="donut-content-row">
        <div
          className="donut-ring"
          style={{
            background: `conic-gradient(
              #6d28d9 0% 43%,
              #8b5cf6 43% 71%,
              #a78bfa 71% 89%,
              #ddd6fe 89% 100%
            )`,
          }}
        >
          <div className="donut-center">
            <strong>100%</strong>
            <small>Attributed</small>
          </div>
        </div>

        <div className="donut-legend">
          {sources.map(s => (
            <div key={s.label} className="legend-row">
              <div className="legend-left">
                <span className="legend-dot" style={{ backgroundColor: s.color }} />
                <span>{s.label}</span>
              </div>
              <strong className="legend-pct">{s.pct}%</strong>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
