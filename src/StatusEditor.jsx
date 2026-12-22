import { useEffect, useMemo, useState } from 'react'
import { BU, BUSINESS_UNITS, DEVICE_KINDS, DST, fmtDT } from './model'

// ═════════════════════════════════════════════════════════════════════════════
// UPDATE STATUS — managers change alarms / cameras here; everything saves at once
// ═════════════════════════════════════════════════════════════════════════════
const OPTIONS = [['Functional', 'Working'], ['Not functional', 'Not working'], ['Disconnected', 'Disconnected']]
const DAY = 86400e3
export const sinceText = ms => {
  if (!ms) return ''
  const d = Math.floor((Date.now() - ms) / DAY)
  return d < 1 ? 'since today' : d === 1 ? 'since yesterday' : `for ${d} days`
}
const EVENT = { added: 'Added', status: 'Status changed', note: 'Note changed', details: 'Details changed', removed: 'Removed', restored: 'Restored' }

function StatusButtons({ value, onPick, busy, name }) {
  return (
    <div className="st-seg" role="radiogroup" aria-label={`Status of ${name}`}>
      {OPTIONS.map(([k, l]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} disabled={busy} onClick={() => value !== k && onPick(k)}
          className={value === k ? 'on' : ''} style={{ '--c': DST[k].color, '--ink': DST[k].ink }}>{l}</button>
      ))}
    </div>
  )
}

function History({ dv, id }) {
  const [st, setSt] = useState({ busy: true })
  useEffect(() => { let on = true; dv.history(id).then(r => on && setSt(r)); return () => { on = false } }, [id])  // eslint-disable-line react-hooks/exhaustive-deps
  if (st.busy) return <div className="st-sub">Loading history…</div>
  if (st.error) return <div className="st-err">{st.error}</div>
  if (!st.data?.length) return <div className="st-sub">No changes recorded yet.</div>
  return (
    <ul className="st-hist">
      {st.data.map((h, i) => (
        <li key={i}><b>{fmtDT(Date.parse(h.changed_at))}</b> · {EVENT[h.event] || h.event}
          {h.event === 'status' && <> : {h.old_status} → <span style={{ color: DST[h.new_status]?.color === '#F2A900' ? '#9A6B00' : DST[h.new_status]?.color }}>{h.new_status}</span></>}
          {h.note && (h.event === 'note' || h.event === 'status') ? <> · “{h.note}”</> : null}
          <span className="st-who"> · {h.changed_by_name}</span></li>
      ))}
    </ul>
  )
}

function PointForm({ dv, start, onDone, one }) {
  const [f, setF] = useState(() => ({ name: start?.name || '', bu: start?.bu && start.bu !== 'Unassigned' ? start.bu : '', area: start?.area || '',
    lat: start?.lat != null ? String(start.lat) : '', lng: start?.lng != null ? String(start.lng) : '', status: start?.status || 'Functional' }))
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }))
  const gps = () => {
    if (!navigator.geolocation) return setErr('This device cannot share its location.')
    navigator.geolocation.getCurrentPosition(p => setF(x => ({ ...x, lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6) })),
      () => setErr('Could not get a GPS position.'), { enableHighAccuracy: true, timeout: 20000 })
  }
  const save = async e => {
    e.preventDefault()
    const lat = parseFloat(f.lat), lng = parseFloat(f.lng)
    if (!f.name.trim()) return setErr(`Give the ${one} a name, e.g. 112 Pump Station.`)
    if (!f.bu) return setErr('Choose the business unit.')
    if ((f.lat || f.lng) && !(lat >= -17.2 && lat <= -15.6 && lng >= 34.3 && lng <= 35.4)) return setErr('The position is not on the estate. Use latitude and longitude, e.g. -16.27, 34.90.')
    setBusy(true); setErr('')
    const rec = { name: f.name.trim(), business_unit: f.bu, area: f.area.trim() || null, latitude: f.lat ? lat : null, longitude: f.lng ? lng : null }
    const e2 = start ? await dv.edit(start.dbId, rec) : await dv.add({ ...rec, status: f.status })
    setBusy(false); if (e2) return setErr(e2)
    onDone()
  }
  return (
    <form className="st-form" onSubmit={save}>
      <label>Name<input value={f.name} onChange={set('name')} placeholder="e.g. 112 Pump Station" autoFocus /></label>
      <label>Business unit<select value={f.bu} onChange={set('bu')}><option value="">Choose…</option>
        {BUSINESS_UNITS.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
      <label>Area<input value={f.area} onChange={set('area')} placeholder="e.g. 1" /></label>
      <label>Latitude<input value={f.lat} onChange={set('lat')} inputMode="decimal" placeholder="-16.2716" /></label>
      <label>Longitude<input value={f.lng} onChange={set('lng')} inputMode="decimal" placeholder="34.9024" /></label>
      <div className="st-form-row">
        <button type="button" className="btn" onClick={gps}>Use my location</button>
        {!start && <StatusButtons value={f.status} onPick={st => setF(x => ({ ...x, status: st }))} name="the new point" />}
      </div>
      {err && <div className="st-err" role="alert">{err}</div>}
      <div className="st-form-row end">
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : start ? 'Save changes' : `Add ${one}`}</button>
      </div>
    </form>
  )
}

function Row({ dv, d, one, flash }) {
  const [open, setOpen] = useState(null)                       // 'note' | 'history' | 'edit'
  const [note, setNote] = useState(d.note || '')
  const [busy, setBusy] = useState(false), [err, setErr] = useState('')
  useEffect(() => setNote(d.note || ''), [d.note])
  const pick = async st => {
    setBusy(true); setErr('')
    const e = await dv.setStatus(d.dbId, st); setBusy(false)
    if (e) setErr(e); else { flash(`${d.name}: ${OPTIONS.find(o => o[0] === st)[1].toLowerCase()}`); if (st !== 'Functional' && !d.note) setOpen('note') }
  }
  const saveNote = async e => { e.preventDefault(); setBusy(true); const x = await dv.saveNote(d.dbId, note); setBusy(false); if (x) setErr(x); else { setOpen(null); flash('Note saved') } }
  const remove = async () => {
    if (!window.confirm(`Remove ${d.name} from the ${one} list? Its history is kept.`)) return
    const x = await dv.remove(d.dbId); if (x) setErr(x); else flash(`${d.name} removed`)
  }
  const tog = k => setOpen(o => (o === k ? null : k))
  return (
    <li className={d.status === 'Functional' ? 'st-row' : 'st-row bad'} style={{ '--c': DST[d.status].color }}>
      <div className="st-main">
        <div className="st-name">
          <b>{d.name}</b>
          <span className="st-sub">{[d.area && `Area ${d.area}`, d.status !== 'Functional' && `${OPTIONS.find(o => o[0] === d.status)[1].toLowerCase()} ${sinceText(d.since)}`].filter(Boolean).join(' · ')}</span>
          {d.note && <span className="st-note">“{d.note}”</span>}
        </div>
        <StatusButtons value={d.status} onPick={pick} busy={busy} name={d.name} />
      </div>
      <div className="st-links">
        <button type="button" className="link" onClick={() => tog('note')}>{d.note ? 'Edit note' : 'Add note'}</button>
        <button type="button" className="link" onClick={() => tog('history')}>History</button>
        <button type="button" className="link" onClick={() => tog('edit')}>Edit details</button>
        <button type="button" className="link danger" onClick={remove}>Remove</button>
      </div>
      {err && <div className="st-err" role="alert">{err}</div>}
      {open === 'note' && (
        <form className="st-noteform" onSubmit={saveNote}>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="e.g. Cable cut, reported to IT" autoFocus aria-label={`Note for ${d.name}`} />
          <button className="btn primary" disabled={busy}>Save note</button>
        </form>
      )}
      {open === 'history' && <History dv={dv} id={d.dbId} />}
      {open === 'edit' && <PointForm dv={dv} start={d} one={one} onDone={() => setOpen(null)} />}
    </li>
  )
}

export default function StatusEditor({ dv, onClose }) {
  const k = DEVICE_KINDS[dv.kind], one = k.one
  const [q, setQ] = useState(''), [only, setOnly] = useState('all'), [bu, setBu] = useState(null), [adding, setAdding] = useState(false)
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { const f = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f) }, [onClose])
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(''), 2600); return () => clearTimeout(t) }, [msg])
  const counts = useMemo(() => ({ bad: dv.list.filter(d => d.status !== 'Functional').length, all: dv.list.length }), [dv.list])
  const t = q.trim().toLowerCase()
  const shown = dv.list.filter(d => (only === 'all' || d.status !== 'Functional') && (!bu || d.bu === bu)
    && (!t || `${d.name} ${d.area} ${d.note}`.toLowerCase().includes(t)))
  const groups = [...BUSINESS_UNITS, BU.Unassigned].map(b => ({ ...b, items: shown.filter(d => d.bu === b.key)
    .sort((x, y) => (x.status === 'Functional') - (y.status === 'Functional') || x.name.localeCompare(y.name, undefined, { numeric: true })) })).filter(g => g.items.length)
  const doImport = async () => { setBusy(true); const e = await dv.importCsv(); setBusy(false); setMsg(e || `${dv.csvCount} ${one}s moved into the database`) }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`Update ${k.label.toLowerCase()}`}>
      <div className="sheet st-sheet">
        <header className="sheet-head">
          <h2>Update {k.label.toLowerCase()}</h2>
          <span className="muted">{counts.all} {one}s · {counts.bad} not working or disconnected</span>
          <span className="grow" />
          {dv.canEdit && <button type="button" className="btn" onClick={() => setAdding(a => !a)}>+ Add {one}</button>}
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </header>
        {msg && <div className="st-toast" role="status">{msg}</div>}

        {dv.managerNoDb && <div className="card pad st-info"><b>One setup step first.</b> In Supabase, open SQL Editor, paste <code>devices_setup.sql</code> and run it.
          Then reload this page: the {k.label.toLowerCase()} can be updated here, and every change is saved with who made it.</div>}
        {dv.canImport && <div className="card pad st-info"><b>Move the {k.label.toLowerCase()} into the database.</b> This copies the {dv.csvCount} {one}s from {k.file} once.
          After that you update them here, and the GitHub file is no longer needed.
          <div><button type="button" className="btn primary" disabled={busy} onClick={doImport}>{busy ? 'Moving…' : `Move ${dv.csvCount} ${one}s`}</button></div></div>}
        {!dv.canEdit && !dv.canImport && !dv.managerNoDb && <div className="card pad st-info">Only managers can change {k.label.toLowerCase()}.</div>}

        {dv.canEdit && <>
          {adding && <div className="card pad"><PointForm dv={dv} one={one} onDone={() => { setAdding(false); setMsg(`New ${one} added`) }} /></div>}
          <div className="st-tools">
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={`Search ${one}s…`} aria-label={`Search ${one}s`} />
            <div className="seg2" role="group" aria-label="Show">
              <button type="button" className={only === 'all' ? 'on' : ''} aria-pressed={only === 'all'} onClick={() => setOnly('all')}>All · {counts.all}</button>
              <button type="button" className={only === 'bad' ? 'on' : ''} aria-pressed={only === 'bad'} onClick={() => setOnly('bad')}>Problems · {counts.bad}</button>
            </div>
            <div className="st-bus">
              {BUSINESS_UNITS.map(b => <button key={b.key} type="button" className={bu === b.key ? 'chip on' : 'chip'} style={{ '--c': b.color }}
                aria-pressed={bu === b.key} onClick={() => setBu(x => (x === b.key ? null : b.key))}><i style={{ background: b.color }} />{b.short}</button>)}
            </div>
          </div>
          <div className="st-list scroll">
            {!groups.length && <div className="empty">{only === 'bad' ? `Every ${one} is working.` : 'Nothing matches.'}</div>}
            {groups.map(g => (
              <section key={g.key}>
                <h3><i style={{ background: g.color }} />{g.label}<small>{g.items.length}</small></h3>
                <ul>{g.items.map(d => <Row key={d.dbId} dv={dv} d={d} one={one} flash={setMsg} />)}</ul>
              </section>
            ))}
          </div>
        </>}
      </div>
    </div>
  )
}
