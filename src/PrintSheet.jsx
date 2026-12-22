import { useEffect, useRef, useState } from 'react'
import MapView from './MapView'
import { Donut, UnitList, DeviceBars, DeviceLegend } from './Charts'
import { CATEGORIES, DEVICE_KINDS, DEVICE_STATUS, fmtDT, fmtDay } from './model'
import { SOURCES, CREDIT } from './sources'

// Waits for an <img> to finish (or fail) so the print never has an empty logo box
function useImgsReady(ref, deps) {
  const [ok, setOk] = useState(false)
  useEffect(() => {
    const imgs = [...(ref.current?.querySelectorAll('img') || [])]
    Promise.all(imgs.map(i => (i.complete ? null : new Promise(r => { i.onload = r; i.onerror = r }))))
      .then(() => setOk(true))
  }, deps)  // eslint-disable-line react-hooks/exhaustive-deps
  return ok
}

function Head({ s, unitsText }) {
  return (
    <header className="pp-head">
      <img className="pp-logo" src={SOURCES.illovoLogo} alt="Illovo" onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
      <div className="pp-title">
        <h1>Security Daily Update</h1>
        <p>{fmtDT(s.now - s.windowH * 3600e3)} to {fmtDT(s.now)} · {s.windowH < 168 ? `last ${s.windowH} hours` : 'last 7 days'}</p>
      </div>
      <dl className="pp-meta">
        <div><dt>Business units</dt><dd>{unitsText}</dd></div>
        <div><dt>Printed</dt><dd>{fmtDay(s.now)}, {fmtDT(Date.now()).slice(-5)}</dd></div>
      </dl>
    </header>
  )
}
function Foot({ page }) {
  return (
    <footer className="pp-foot">
      <img src={SOURCES.ownLogo} alt="" onError={e => { e.currentTarget.style.display = 'none' }} />
      <span>{CREDIT}</span>
      <span className="pp-page">Page {page} of 2</span>
    </footer>
  )
}

function Kpis({ s }) {
  return (
    <div className="pp-kpis">
      <div className="pk" style={{ '--c': '#13294B' }}><span>All incidents</span><b>{s.totals.all}</b></div>
      <div className="pk" style={{ '--c': '#A50F15' }}><span>People seen</span><b>{s.totals.people}</b></div>
      {CATEGORIES.filter(c => c.key !== 'other').map(c => <div key={c.key} className="pk" style={{ '--c': c.color }}><span>{c.label}</span><b>{s.totals[c.key]}</b><small>{c.unit}</small></div>)}
      {['alm', 'cam'].map(k => (
        <div key={k} className="pk trio" style={{ '--c': '#2E7D32' }}><span>{DEVICE_KINDS[k].label}</span>
          <div>{DEVICE_STATUS.map(st => <em key={st.key}><b style={{ color: st.key === 'Disconnected' ? '#B98000' : st.color }}>{s.dev[k].totals[st.key]}</b><small>{st.short}</small></em>)}</div>
        </div>
      ))}
    </div>
  )
}

// Two A4 landscape pages, rendered only while printing. onReady fires once logos and map imagery have loaded.
export default function PrintSheet({ s, fields, mapMode, onReady }) {
  const root = useRef(null)
  const [mapOk, setMapOk] = useState(false)
  const imgsOk = useImgsReady(root, [])
  useEffect(() => { if (mapOk && imgsOk) onReady() }, [mapOk, imgsOk])  // eslint-disable-line react-hooks/exhaustive-deps
  const unitsText = s.units ? s.unitList.map(b => b.label).join(', ') : 'All business units'
  const recs = mapMode === 'ticked' ? s.shownRecs : s.recs
  const devs = mapMode === 'ticked' ? s.shownDevs : { alm: [], cam: [] }
  const placed = recs.filter(r => r.lat != null).length
  return (
    <div className="print-root" ref={root}>
      <section className="pp">
        <Head s={s} unitsText={unitsText} />
        <Kpis s={s} />
        <div className="pp-mapbox">
          <div className="pp-cap"><b>Map</b> · {mapMode === 'ticked' ? 'selected items' : 'every incident'} · {placed} on the map{recs.length - placed ? `, ${recs.length - placed} without a matched place` : ''}</div>
          <MapView s={s} fields={fields} print recs={recs} devs={devs} onReady={() => setMapOk(true)} />
        </div>
        <Foot page={1} />
      </section>
      <section className="pp">
        <Head s={s} unitsText={unitsText} />
        <div className="pp-donuts">
          {CATEGORIES.map(c => (
            <div className="pp-box" key={c.key}>
              <h3><i style={{ background: c.color }} />{c.label}</h3>
              <div className="pp-cat"><Donut rows={s.byUnit[c.key]} total={s.totals[c.key]} unit={c.unit} /><UnitList s={s} cat={c.key} print /></div>
            </div>
          ))}
        </div>
        <div className="pp-devs">
          {['alm', 'cam'].map(k => (
            <div className="pp-box" key={k}>
              <h3>{DEVICE_KINDS[k].label}<span className="grow" /><DeviceLegend s={s} kind={k} print /></h3>
              <DeviceBars s={s} kind={k} print />
            </div>
          ))}
        </div>
        <Foot page={2} />
      </section>
    </div>
  )
}
