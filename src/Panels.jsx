import { useEffect, useRef, useState } from 'react'
import MapView from './MapView'
import { Donut, UnitList, DeviceBars, DeviceLegend } from './Charts'
import { BU, BUSINESS_UNITS, CAT, CATEGORIES, DEVICE_KINDS, DEVICE_STATUS, DST, WINDOWS, fmtDT } from './model'
import { sinceText } from './StatusEditor'

const periodText = h => (h < 168 ? `last ${h} hours` : 'last 7 days')

// ── top bar of totals; a tile shows its category on the map ──
function DeviceTile({ s, kind }) {
  return (
    <div className="kpi cam-kpi" style={{ '--c': '#2E7D32' }}>
      <span className="k-label">{DEVICE_KINDS[kind].label}</span>
      <span className="k-trio">
        {DEVICE_STATUS.map(st => (
          <button type="button" key={st.key} onClick={() => s.setDevStatus(kind, st.key, s.devState(kind, st.key) !== 'all')}
            aria-pressed={s.devState(kind, st.key) === 'all'} title={`Show ${st.label.toLowerCase()} ${DEVICE_KINDS[kind].one}s on the map`}>
            <b style={{ color: st.key === 'Disconnected' ? '#B98000' : st.color }}>{s.dev[kind].totals[st.key]}</b>
            <small>{st.short}</small>
          </button>
        ))}
      </span>
    </div>
  )
}
export function KpiBar({ s }) {
  const tile = c => {
    const st = s.catState(c.key), on = st === 'all' || st === 'some'
    return (
      <button type="button" key={c.key} className={on ? 'kpi on' : 'kpi'} style={{ '--c': c.color }} disabled={st === 'none'}
        onClick={() => s.setCategory(c.key, st !== 'all')} aria-pressed={on} title={st === 'none' ? 'Nothing to show' : 'Show on the map'}>
        <span className="k-label">{c.label}</span>
        <span className="k-num">{s.totals[c.key]}</span>
        <span className="k-sub">{c.unit}</span>
      </button>
    )
  }
  return (
    <div className="kpis">
      <button type="button" className={!s.anyTicks ? 'kpi on' : 'kpi'} style={{ '--c': '#13294B' }} onClick={s.clearTicks} aria-pressed={!s.anyTicks} title="Show every incident on the map">
        <span className="k-label">All incidents</span>
        <span className="k-num">{s.totals.all}</span>
        <span className="k-sub">{periodText(s.windowH)}</span>
      </button>
      <div className="kpi people" style={{ '--c': '#A50F15' }} title="People seen in the reports of this period">
        <span className="k-label">People seen</span>
        <span className="k-num">{s.totals.people}</span>
        <span className="k-sub">in reports</span>
      </div>
      {CATEGORIES.filter(c => c.key !== 'other').map(tile)}
      <DeviceTile s={s} kind="alm" />
      <DeviceTile s={s} kind="cam" />
    </div>
  )
}

const when = r => r.timeKnown ? fmtDT(r.at) : `${fmtDT(r.at).slice(0, 6)}, time not recorded`

function ReportsTable({ s, rows }) {
  const show = r => { s.focusRecord(r); s.setExpanded('map') }
  if (!rows.length) return <div className="empty">No reports in this period.</div>
  return (
    <table className="tbl">
      <thead><tr><th>When</th><th>Item</th><th>Place</th><th>Business unit</th><th>Actions</th><th className="num">Arrests</th><th /></tr></thead>
      <tbody>{rows.map(r => (
        <tr key={r.key}>
          <td className="nowrap">{when(r)}</td><td>{r.item}</td><td>{r.placeLabel || r.place || '—'}</td>
          <td className="nowrap"><i className="sw" style={{ background: BU[r.bu].color }} />{BU[r.bu].short}{r.buGuessed ? ' *' : ''}</td>
          <td>{r.action}</td><td className="num">{r.arrests || ''}</td>
          <td className="nowrap">{r.lat != null ? <button type="button" className="link" onClick={() => show(r)}>Show on map</button> : <span className="muted">Not on map</span>}</td>
        </tr>))}
      </tbody>
    </table>
  )
}

function DeviceTable({ s, kind }) {
  const order = { 'Not functional': 0, Disconnected: 1, Functional: 2 }
  const rows = [...s.dev[kind].list].sort((x, y) => order[x.status] - order[y.status] || x.bu.localeCompare(y.bu) || x.name.localeCompare(y.name, undefined, { numeric: true }))
  const show = d => { if (s.devState(kind, d.status) !== 'all' && !s.ticks.has(`${kind}|${d.status}|${d.bu}`)) s.toggle(`${kind}|${d.status}|${d.bu}`); s.focusDevice(kind, d); s.setExpanded('map') }
  return (
    <table className="tbl">
      <thead><tr><th>{kind === 'alm' ? 'Alarm' : 'Camera'}</th><th>Business unit</th><th>Area</th><th>Status</th><th>Note</th><th /></tr></thead>
      <tbody>{rows.map(d => (
        <tr key={d.id}>
          <td>{d.name}</td><td>{BU[d.bu].short}</td><td>{d.area || '—'}</td>
          <td><span className="badge" style={{ background: DST[d.status].color, color: DST[d.status].ink }}>{d.status}</span>
            {d.status !== 'Functional' && d.since ? <div className="muted small">{sinceText(d.since)}</div> : null}</td>
          <td className="small">{d.note}</td>
          <td className="nowrap">{d.lat != null && <button type="button" className="link" onClick={() => show(d)}>Show on map</button>}</td>
        </tr>))}
      </tbody>
    </table>
  )
}

// ── one box at full size ──
export function Expanded({ s, fields }) {
  const k = s.expanded, c = CAT[k], dk = DEVICE_KINDS[k]
  useEffect(() => {
    const f = e => e.key === 'Escape' && s.setExpanded(null)
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f)
  }, [s])
  const title = k === 'map' ? 'Map' : dk ? dk.label : c.label
  const rows = c ? s.recs.filter(r => r.cats.includes(k)) : []
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`${title}, full screen`}>
      <div className="sheet">
        <header className="sheet-head">
          <h2>{title}</h2>
          <span className="muted">{fmtDT(s.now - s.windowH * 3600e3)} to {fmtDT(s.now)}</span>
          <span className="grow" />
          {k !== 'map' && <button type="button" className="btn" onClick={() => s.setExpanded('map')}>Open map</button>}
          {s.anyTicks && <button type="button" className="btn" onClick={s.clearTicks}>Clear ticks</button>}
          <button type="button" className="btn primary" onClick={() => s.setExpanded(null)}>Close</button>
        </header>
        {k === 'map' && <div className="sheet-map"><MapView s={s} fields={fields} /></div>}
        {c && (
          <div className="sheet-split">
            <div className="card pad">
              <Donut rows={s.byUnit[k]} total={s.totals[k]} unit={c.unit} big />
              <UnitList s={s} cat={k} />
              <p className="muted small">{c.note}. Tick a business unit to show it on the map.</p>
            </div>
            <div className="card pad scroll">
              <h3>Reports counted here ({rows.length})</h3>
              <ReportsTable s={s} rows={rows} />
              {rows.some(r => r.buGuessed) && <p className="muted small">* business unit taken from earlier reports at the same place</p>}
            </div>
          </div>
        )}
        {dk && (
          <div className="sheet-split">
            <div className="card pad"><DeviceLegend s={s} kind={k} /><DeviceBars s={s} kind={k} big />
              {s.devCtl?.[k] && (s.devCtl[k].canEdit || s.devCtl[k].canImport) &&
                <button type="button" className="btn primary" style={{ marginTop: 14 }} onClick={() => s.devCtl.open(k)}>Update {dk.label.toLowerCase()}</button>}</div>
            <div className="card pad scroll"><h3>All {dk.label.toLowerCase()} ({s.dev[k].list.length}), problems first</h3><DeviceTable s={s} kind={k} /></div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── print dialog: which business units, which period, what the map shows ──
export function PrintDialog({ s, counts, onCancel, onPrint }) {
  const [mode, setMode] = useState('all')
  const [picked, setPicked] = useState(() => new Set())
  const [mapMode, setMapMode] = useState(s.anyTicks ? 'ticked' : 'all')
  const first = useRef(null)
  useEffect(() => {
    first.current?.focus()
    const f = e => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f)
  }, [onCancel])
  const pick = k => { setMode('some'); setPicked(p => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n }) }
  const ok = mode === 'all' || picked.size > 0
  const go = () => ok && onPrint({ units: mode === 'all' ? null : new Set(picked), mapMode })
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="pd-t">
      <form className="pdlg" onSubmit={e => { e.preventDefault(); go() }}>
        <h2 id="pd-t">Print or save as PDF</h2>

        <fieldset>
          <legend>Business units</legend>
          <label className="opt"><input ref={first} type="radio" name="u" checked={mode === 'all'} onChange={() => setMode('all')} />
            <span><b>All business units</b><small>The whole estate</small></span></label>
          <label className="opt"><input type="radio" name="u" checked={mode === 'some'} onChange={() => setMode('some')} />
            <span><b>Only the units I choose</b><small>Tick one or more below</small></span></label>
          <div className={mode === 'some' ? 'unit-pick' : 'unit-pick dim'}>
            {BUSINESS_UNITS.map(b => (
              <label key={b.key} className={picked.has(b.key) ? 'chip on' : 'chip'} style={{ '--c': b.color }}>
                <input type="checkbox" checked={picked.has(b.key)} onChange={() => pick(b.key)} />
                <i style={{ background: b.color }} />{b.label}<small>{counts[b.key] || 0}</small>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Period</legend>
          <div className="seg2" role="group" aria-label="Period">
            {WINDOWS.map(([h, l]) => <button type="button" key={h} aria-pressed={s.windowH === h} className={s.windowH === h ? 'on' : ''} onClick={() => s.setWindowH(h)}>{l}</button>)}
          </div>
        </fieldset>

        <fieldset>
          <legend>The map shows</legend>
          <label className="opt"><input type="radio" name="m" checked={mapMode === 'all'} onChange={() => setMapMode('all')} />
            <span><b>Every incident</b></span></label>
          <label className="opt"><input type="radio" name="m" checked={mapMode === 'ticked'} onChange={() => setMapMode('ticked')} disabled={!s.anyTicks} />
            <span><b>Only what is ticked on screen</b>{!s.anyTicks && <small>Nothing is ticked at the moment</small>}</span></label>
        </fieldset>

        <p className="muted small">Two A4 landscape pages: the map first, then the charts. To get a PDF, choose “Save as PDF” as the printer.</p>
        <div className="pd-actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn primary" disabled={!ok}>{ok ? 'Print' : 'Choose a unit'}</button>
        </div>
      </form>
    </div>
  )
}
