export function PanelSkeleton({ rows = 4, title }: { rows?: number; title?: string }) {
  return (
    <div className="panel skeleton-panel" aria-busy="true" aria-label={title ?? 'Loading content'}>
      <div className="skeleton-line skeleton-title" />
      <div className="skeleton-line skeleton-subtitle" />
      <div className="skeleton-grid">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="skeleton-block" />
        ))}
      </div>
    </div>
  )
}

export function PageShellSkeleton() {
  return (
    <div style={{ padding: '32px', maxWidth: '1240px', margin: '0 auto' }} aria-busy="true">
      <div className="skeleton-line skeleton-title" style={{ width: '220px', marginBottom: '20px' }} />
      <div className="skeleton-kpi-row">
        <div className="skeleton-block" style={{ height: '92px' }} />
        <div className="skeleton-block" style={{ height: '92px' }} />
        <div className="skeleton-block" style={{ height: '92px' }} />
        <div className="skeleton-block" style={{ height: '92px' }} />
      </div>
      <PanelSkeleton rows={4} />
    </div>
  )
}
