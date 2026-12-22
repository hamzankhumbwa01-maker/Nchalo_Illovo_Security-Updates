import { useState, useEffect, useMemo, useCallback } from 'react'
import { hasSupabase } from './supabaseClient'
import { useAuth, LoginScreen } from './auth'
import { useActivities } from './ActivityModule'
import { FEATURE_DEFS, SOURCES, CREDIT } from './sources'
import { getProp, loadFarms, loadFeatures, loadVillages, loadRoutes } from './loaders'
import { useDevices } from './devices'
import StatusEditor from './StatusEditor'
import { useReport, CATEGORIES, DEVICE_KINDS, WINDOWS, fmtDay, fmtHM } from './model'
import MapView from './MapView'
import { CategoryCard, DeviceCard, ExpandBtn } from './Charts'
import { KpiBar, Expanded, PrintDialog } from './Panels'
import PrintSheet from './PrintSheet'
import { demoRecords, demoAlarmCsv, demoCameraCsv } from './demo/sample'

const DEMO = !hasSupabase || new URLSearchParams(location.search).has('demo')
const LS_THEME = 'sdr_theme_v1'
const lsGet = k => { try { return localStorage.getItem(k) } catch { return null } }
const lsSet = (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }

export default function App() {
  const auth = useAuth()
  if (DEMO) return <Report demo auth={null} />
  if (auth.checking) return <div className="splash">Loading…</div>
  if (!auth.user) return <LoginScreen />
  if (auth.disabled) { auth.signOut(); return <LoginScreen message="This account is disabled." /> }
  if (!auth.canView) return (
    <div className="splash"><p>The daily report is for managers and pilots.</p><button className="btn" onClick={auth.signOut}>Sign out</button></div>
  )
  return <Report auth={auth} />
}

function Report({ demo, auth }) {
  // ── reference data (same files as the Spatial Intelligence app) ──
  const [farms, setFarms] = useState([]), [features, setFeatures] = useState(null)
  const [villages, setVillages] = useState(null), [routes, setRoutes] = useState(null)
  useEffect(() => {
    loadFarms().then(setFarms).catch(() => {})
    if (demo) return
    loadFeatures().then(setFeatures)
    loadVillages().then(setVillages).catch(() => {})
    loadRoutes().then(setRoutes).catch(() => {})
  }, [demo])
  const fields = useMemo(() => farms.length ? { type: 'FeatureCollection', features: farms.flatMap(f => f.geojson.features) } : null, [farms])

  // ── incident register: the Activities engine places each report on the map ──
  const a = useActivities({ auth: demo ? null : { user: auth.user, role: auth.role, isAdmin: auth.isAdmin }, enabled: !demo,
    farms, features, featureDefs: FEATURE_DEFS, getProp, villages, routes })
  const sample = useMemo(() => (demo ? demoRecords() : []), [demo])
  const records = demo ? sample : a.records

  // ── alarms and cameras ──
  const canEdit = demo || !!(auth?.isAdmin || auth?.role === 'manager')
  const alm = useDevices('alm', { demo, demoCsv: demoAlarmCsv, canEdit, userId: auth?.user?.id })
  const cam = useDevices('cam', { demo, demoCsv: demoCameraCsv, canEdit, userId: auth?.user?.id })
  const [editKind, setEditKind] = useState(null)              // 'alm' | 'cam': the Update status page
  const devices = useMemo(() => ({ alm: alm.list, cam: cam.list }), [alm.list, cam.list])

  // ── print job: business units chosen in the dialog apply while printing ──
  const [windowH, setWindowH] = useState(48)
  const [dialog, setDialog] = useState(false)
  const [job, setJob] = useState(null)                         // { units, mapMode }
  const noFields = useMemo(() => new Map(), [])
  const s = useReport({ records, devices, units: job?.units || null, windowH, setWindowH, fieldIdx: demo ? noFields : a.fieldIdx })
  s.devCtl = { alm, cam, open: setEditKind }
  const unitCounts = useMemo(() => s.recs.reduce((m, r) => ({ ...m, [r.bu]: (m[r.bu] || 0) + 1 }), {}), [s.recs])
  const startPrint = opts => { setDialog(false); setJob(opts) }
  const endPrint = useCallback(() => setJob(null), [])
  const printNow = useCallback(() => setTimeout(() => window.print(), 150), [])
  useEffect(() => { window.addEventListener('afterprint', endPrint); return () => window.removeEventListener('afterprint', endPrint) }, [endPrint])

  // ── theme ──
  const [theme, setTheme] = useState(() => lsGet(LS_THEME) || 'light')
  useEffect(() => { document.documentElement.dataset.theme = theme; lsSet(LS_THEME, theme) }, [theme])

  const unplaced = s.shownRecs.filter(r => r.lat == null).length
  const status = demo ? 'Demo: sample reports, alarms and cameras'
    : a.status === 'ok' ? `Live from the incident register · updated ${fmtHM(s.now)}`
    : a.status === 'offline' ? 'Offline: showing the last copy on this device'
    : a.status === 'missing' || a.status === 'upgrade' ? 'The incident register needs its database update (activity_register.sql)'
    : a.status === 'error' ? 'Could not read the incident register' : 'Loading the incident register…'
  const devInfo = (kind, f) => f.mode === 'db' ? null : f.csvSrc === 'loading' ? `Loading ${DEVICE_KINDS[kind].file}…` : f.csvSrc === 'missing' ? (
    <span>{DEVICE_KINDS[kind].file} was not found on GitHub. Upload it to the galanwra folder, or{' '}
      <label className="link">load it from this device<input type="file" accept=".csv,text/csv" hidden onChange={f.fromFile} /></label>.</span>) : null
  const srcText = (kind, f) => `${DEVICE_KINDS[kind].label}: ${f.mode === 'csv' && f.csvSrc === 'missing' ? 'file missing' : f.mode === 'csv' && f.csvSrc === 'loading' ? '…' : `${f.list.length} from ${f.srcText}`}`

  return (
    <>
      <div className="app">
        <header className="masthead">
          <span className="logo-plate"><img src={SOURCES.illovoLogo} alt="Illovo Sugar" onError={e => { e.currentTarget.parentElement.style.display = 'none' }} /></span>
          <div className="brand">
            <h1>Security Daily Update</h1>
            <p>{fmtDay(s.now)} · Illovo estate</p>
          </div>
          <div className="seg" role="group" aria-label="Period">
            {WINDOWS.map(([h, l]) => <button type="button" key={h} aria-pressed={windowH === h} className={windowH === h ? 'on' : ''} onClick={() => setWindowH(h)}>{l}</button>)}
          </div>
          <div className="actions">
            {s.anyTicks && <button type="button" className="btn ghost" onClick={s.clearTicks}>Clear ticks</button>}
            <button type="button" className="btn ghost" onClick={() => setTheme(t => (t === 'light' ? 'dark' : 'light'))}>{theme === 'light' ? 'Dark' : 'Light'}</button>
            <button type="button" className="btn print-btn" onClick={() => setDialog(true)}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2M6 14h12v7H6z" /></svg>
              Print / PDF</button>
            {!demo && <button type="button" className="btn ghost" onClick={auth.signOut} title={auth.name}>Sign out</button>}
          </div>
        </header>

        <KpiBar s={s} />

        <main className="board">
          <section className="card mapcard">
            <header>
              <h2>Map</h2>
              <span className="muted small">{s.anyTicks ? 'Ticked boxes only' : 'Every incident'} · {s.shownRecs.length - unplaced} on map{unplaced ? `, ${unplaced} not matched to a place` : ''}{s.shownDevs.alm.length + s.shownDevs.cam.length ? ` · ${s.shownDevs.alm.length + s.shownDevs.cam.length} alarms/cameras` : ''}</span>
              <label className="heat-tog"><input type="checkbox" checked={s.showHeat} onChange={e => s.setShowHeat(e.target.checked)} />Hotspots</label>
              <ExpandBtn onClick={() => s.setExpanded('map')} label="map" />
            </header>
            <MapView s={s} fields={fields} />
          </section>
          {CATEGORIES.map(c => <CategoryCard key={c.key} s={s} cat={c.key} />)}
          <DeviceCard s={s} kind="alm" info={devInfo('alm', alm)} ctl={alm} onUpdate={() => setEditKind('alm')} />
          <DeviceCard s={s} kind="cam" info={devInfo('cam', cam)} ctl={cam} onUpdate={() => setEditKind('cam')} />
        </main>

        <footer className="foot">
          <span className="foot-status">{status} · {srcText('alm', alm)} · {srcText('cam', cam)}</span>
          <span className="credit">
            <img src={SOURCES.ownLogo} alt="" onError={e => { e.currentTarget.style.display = 'none' }} />
            {CREDIT}
          </span>
        </footer>

        {s.expanded && <Expanded s={s} fields={fields} />}
        {editKind && <StatusEditor dv={editKind === 'alm' ? alm : cam} onClose={() => setEditKind(null)} />}
        {dialog && <PrintDialog s={s} counts={unitCounts} onCancel={() => setDialog(false)} onPrint={startPrint} />}
        {job && (
          <div className="overlay preparing" role="status">
            <div className="prep-card"><b>Preparing the printout…</b><span>Loading the map imagery. The print window opens by itself.</span>
              <button type="button" className="btn" onClick={endPrint}>Cancel</button></div>
          </div>
        )}
      </div>
      {job && <PrintSheet s={s} fields={fields} mapMode={job.mapMode} onReady={printNow} />}
    </>
  )
}
