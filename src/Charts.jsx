import { CAT, DEVICE_KINDS, DEVICE_STATUS, pct } from './model'
import { GLYPH } from './MapView'

// ── doughnut: one ring split by business unit, total in the middle ──
export function Donut({ rows, total, unit, big }) {
  const R = 42, C = 2 * Math.PI * R, sum = rows.reduce((t, r) => t + r.n, 0)
  let off = 0
  return (
    <svg className={big ? 'donut big' : 'donut'} viewBox="0 0 100 100" role="img" aria-label={`${total} ${unit}`}>
      <circle cx="50" cy="50" r={R} fill="none" className="ring-bg" strokeWidth="13" />
      {sum > 0 && rows.filter(r => r.n > 0).map(r => {
        const len = (r.n / sum) * C, gap = rows.filter(x => x.n > 0).length > 1 ? 0.8 : 0
        const el = <circle key={r.key} cx="50" cy="50" r={R} fill="none" stroke={r.color} strokeWidth="13"
          strokeDasharray={`${Math.max(0, len - gap)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 50 50)" />
        off += len; return el
      })}
      <text x="50" y="50" className="d-num" textAnchor="middle" dominantBaseline="central">{total}</text>
      <text x="50" y="66" className="d-unit" textAnchor="middle">{unit}</text>
    </svg>
  )
}

// ── tick list beside a doughnut: tick = show on the map ──
export function UnitList({ s, cat, print }) {
  const rows = s.byUnit[cat], sum = rows.reduce((t, r) => t + r.n, 0)
  return (
    <ul className={print ? 'units print' : 'units'}>
      {rows.map(r => {
        const k = `${cat}|${r.key}`, dis = !r.reports
        return (
          <li key={r.key} className={dis ? 'dis' : ''}>
            <label>
              {!print && <input type="checkbox" disabled={dis} checked={s.ticks.has(k)} onChange={() => s.toggle(k)} style={{ accentColor: r.color }} />}
              <i style={{ background: r.color }} />
              <span className="u-name" title={r.label}><span className="u-full">{r.label}</span><span className="u-short">{r.short}</span></span>
              <b>{r.n}</b>
              <small>{pct(r.n, sum)}%</small>
            </label>
          </li>
        )
      })}
    </ul>
  )
}

export function ExpandBtn({ onClick, label }) {
  return (
    <button type="button" className="icon-btn" onClick={onClick} aria-label={`Expand ${label}`} title="Expand">
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" /></svg>
    </button>
  )
}

export function CategoryCard({ s, cat }) {
  const c = CAT[cat], st = s.catState(cat)
  return (
    <section className="card cat">
      <header>
        <h2><span className="dot" style={{ background: c.color }} />{c.label}</h2>
        {st !== 'none' && <button type="button" className="link" onClick={() => s.setCategory(cat, st !== 'all')}>{st === 'all' ? 'Hide on map' : 'Show on map'}</button>}
        <ExpandBtn onClick={() => s.setExpanded(cat)} label={c.label} />
      </header>
      <div className="cat-body">
        <Donut rows={s.byUnit[cat]} total={s.totals[cat]} unit={c.unit} />
        <UnitList s={s} cat={cat} />
      </div>
    </section>
  )
}

// ── alarms / cameras: one stacked bar per business unit ──
export function DeviceBars({ s, kind, big, print }) {
  const { rows } = s.dev[kind], max = Math.max(1, ...rows.map(b => b.total)), one = DEVICE_KINDS[kind].one
  return (
    <div className={big ? 'cams big' : 'cams'}>
      {rows.map(b => (
        <div className="cam-row" key={b.key}>
          <span className="cam-bu"><i style={{ background: b.color }} />{b.label}</span>
          <div className="cam-track">
            {b.total === 0 ? <span className="cam-none">No {one}s listed</span>
              : <div className="cam-bar" style={{ width: `${Math.max(14, (b.total / max) * 100)}%` }}>
                {DEVICE_STATUS.map(st => {
                  const n = b.counts[st.key]; if (!n) return null
                  const k = `${kind}|${st.key}|${b.key}`, on = !print && (s.ticks.has(k) || s.ticks.has(`${kind}|${st.key}`))
                  return (
                    <button type="button" key={st.key} className={on ? 'cseg on' : 'cseg'} onClick={() => s.toggle(k)} tabIndex={print ? -1 : 0}
                      style={{ flexGrow: n, background: st.color, color: st.ink }} title={`${b.label}: ${n} ${st.label.toLowerCase()}, click to show on the map`}
                      aria-pressed={on} aria-label={`${b.label}, ${n} ${st.label}`}>{n}</button>
                  )
                })}
              </div>}
          </div>
          <span className="cam-total">{b.total}</span>
        </div>
      ))}
    </div>
  )
}

export function DeviceLegend({ s, kind, print }) {
  return (
    <div className="cam-legend">
      {DEVICE_STATUS.map(st => {
        const state = s.devState(kind, st.key)
        return (
          <label key={st.key}>
            {!print && <input type="checkbox" checked={state === 'all'} ref={el => el && (el.indeterminate = state === 'some')}
              onChange={() => s.setDevStatus(kind, st.key, state !== 'all')} style={{ accentColor: st.color }} />}
            <i className="sq" style={{ background: st.color }} />{st.label}<b>{s.dev[kind].totals[st.key]}</b>
          </label>
        )
      })}
    </div>
  )
}

export function DeviceCard({ s, kind, info, ctl, onUpdate }) {
  const manage = ctl && (ctl.canEdit || ctl.canImport || ctl.managerNoDb)
  const k = DEVICE_KINDS[kind]
  return (
    <section className={`card devcard ${kind}`}>
      <header>
        <h2><svg className="h-glyph" viewBox="0 0 24 24" width="13" height="13"><path d={GLYPH[kind]} /></svg>{k.label}</h2>
        <DeviceLegend s={s} kind={kind} />
        {manage && <button type="button" className="upd-btn" onClick={onUpdate} title={`Change the status of ${k.label.toLowerCase()}`}>
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M11 2.5l2.5 2.5L6 12.5H3.5V10z" /></svg>Update</button>}
        <ExpandBtn onClick={() => s.setExpanded(kind)} label={k.label} />
      </header>
      {info ? <div className="empty">{info}</div> : <DeviceBars s={s} kind={kind} />}
    </section>
  )
}
