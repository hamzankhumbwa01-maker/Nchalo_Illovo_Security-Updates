import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { supabase } from './supabaseClient'
import { loadDeviceCsv } from './loaders'
import { devicesFromCsv, fanOut, businessUnitOf } from './model'

// ═════════════════════════════════════════════════════════════════════════════
// ALARMS AND CAMERAS — live from Supabase (table security_devices, devices_setup.sql)
// Until that table holds a kind's points, the GitHub CSV is shown instead, and a
// manager can move the CSV into the database with one button.
// ═════════════════════════════════════════════════════════════════════════════
export const DEV_TABLE = 'security_devices', DEV_LOG = 'security_device_log'
const DB_KIND = { alm: 'alarm', cam: 'camera' }
const LS_DEV = { alm: 'sdr_alarm_csv_v1', cam: 'sdr_camera_csv_v1' }
const lsGet = k => { try { return localStorage.getItem(k) } catch { return null } }
const lsSet = (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }

const fromRow = r => ({
  id: r.id, dbId: r.id, name: r.name, area: r.area || '', buRaw: r.business_unit || '',
  bu: businessUnitOf(r.business_unit, r.area) || 'Unassigned', status: r.status, statusRaw: r.status,
  lat: r.latitude ?? null, lng: r.longitude ?? null, note: r.note || '', since: r.status_since ? Date.parse(r.status_since) : null,
})
const errText = e => /row-level|permission|policy/i.test(e.message) ? 'Only managers can change alarms and cameras.'
  : /fetch|network/i.test(e.message) ? 'No connection. Try again when you have signal.' : e.message

export function useDevices(kind, { demo, demoCsv, canEdit, userId }) {
  // the CSV: always read, for the fallback and for the one-time import
  const [csvText, setCsvText] = useState(demo ? demoCsv : '')
  const [csvSrc, setCsvSrc] = useState(demo ? 'sample' : 'loading')
  useEffect(() => {
    if (demo) return
    loadDeviceCsv(kind).then(t => { setCsvText(t); setCsvSrc('GitHub') }).catch(() => {
      const t = lsGet(LS_DEV[kind]); if (t) { setCsvText(t); setCsvSrc('this device') } else setCsvSrc('missing')
    })
  }, [kind, demo])
  const fromFile = useCallback(async e => {
    const f = e.target.files?.[0]; if (!f) return
    const t = await f.text(); if (!devicesFromCsv(t).length) return
    lsSet(LS_DEV[kind], t); setCsvText(t); setCsvSrc('this device')
  }, [kind])
  const csvRaw = useMemo(() => (csvText ? devicesFromCsv(csvText, false) : []), [csvText])

  // the database (demo: the same actions work on a copy in memory)
  const [rows, setRows] = useState(null)
  const [db, setDb] = useState(demo ? 'demo' : 'loading')      // loading | ok | missing | error | demo
  const demoLog = useRef([]), nextId = useRef(1)
  useEffect(() => {
    if (!demo || rows) return
    setRows(devicesFromCsv(demoCsv, false).map(d => ({ id: nextId.current++, kind: DB_KIND[kind], name: d.name, business_unit: d.bu, area: d.area,
      latitude: d.lat, longitude: d.lng, status: d.status, note: '', status_since: new Date(Date.now() - (d.id % 5 + 1) * 86400e3).toISOString(), active: true })))
  }, [demo])  // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (demo || !supabase || !userId) return
    const { data, error } = await supabase.from(DEV_TABLE).select('*').eq('kind', DB_KIND[kind]).eq('active', true).order('name')
    if (error) { setDb(/does not exist|schema cache|relation/i.test(error.message) ? 'missing' : 'error'); return }
    setRows(data || []); setDb('ok')
  }, [demo, kind, userId])
  useEffect(() => {
    if (demo || !supabase || !userId) return
    load()
    let t
    const ch = supabase.channel(`devices-${kind}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: DEV_TABLE }, () => { clearTimeout(t); t = setTimeout(load, 400) }).subscribe()
    const vis = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', vis)
    return () => { supabase.removeChannel(ch); clearTimeout(t); document.removeEventListener('visibilitychange', vis) }
  }, [demo, kind, userId, load])

  const live = rows?.filter(r => r.active !== false) || []
  const mode = (db === 'ok' && live.length) || db === 'demo' ? 'db' : 'csv'
  const list = useMemo(() => (mode === 'db' ? fanOut(live.map(fromRow)) : fanOut(csvRaw.map(d => ({ ...d })))), [mode, rows, csvRaw])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── changes (optimistic: the screen changes at once, and goes back if the database refuses) ──
  const patchLocal = (id, patch) => setRows(rs => rs.map(r => (r.id === id ? { ...r, ...patch } : r)))
  const write = async (id, patch, logEvent) => {
    const before = rows.find(r => r.id === id)
    const local = { ...patch, ...(patch.status && patch.status !== before.status ? { status_since: new Date().toISOString() } : {}) }
    patchLocal(id, local)
    if (demo) { demoLog.current.unshift({ device_id: id, event: logEvent, old_status: before.status, new_status: patch.status || before.status,
      note: patch.note ?? before.note, changed_at: new Date().toISOString(), changed_by_name: 'You (demo)' }); return null }
    const { data, error } = await supabase.from(DEV_TABLE).update(patch).eq('id', id).select('id')
    if (error || !data?.length) { patchLocal(id, before); return error ? errText(error) : 'Only managers can change alarms and cameras.' }
    return null
  }
  const setStatus = (id, status, note) => write(id, note === undefined ? { status } : { status, note: note || null }, 'status')
  const saveNote = (id, note) => write(id, { note: note.trim() || null }, 'note')
  const edit = (id, rec) => write(id, rec, 'details')
  const remove = id => write(id, { active: false }, 'removed')
  const add = async rec => {
    const row = { kind: DB_KIND[kind], status: 'Functional', ...rec }
    if (demo) { const r = { ...row, id: nextId.current++, active: true, status_since: new Date().toISOString() }; setRows(rs => [...rs, r]); return null }
    const { error } = await supabase.from(DEV_TABLE).insert(row)
    if (error) return errText(error)
    load(); return null
  }
  const importCsv = async () => {
    const recs = csvRaw.map(d => ({ kind: DB_KIND[kind], name: d.name, business_unit: d.bu === 'Unassigned' ? null : d.bu, area: d.area || null,
      latitude: d.lat, longitude: d.lng, status: d.status }))
    if (!recs.length) return 'The CSV has no rows to move.'
    const { error } = await supabase.from(DEV_TABLE).insert(recs)
    if (error) return errText(error)
    load(); return null
  }
  const history = async id => {
    if (demo) return { data: demoLog.current.filter(x => x.device_id === id) }
    const { data, error } = await supabase.from(DEV_LOG).select('*').eq('device_id', id).order('changed_at', { ascending: false }).limit(15)
    return error ? { error: errText(error) } : { data }
  }

  const srcText = mode === 'db' ? (demo ? 'sample list' : 'live database') : csvSrc === 'GitHub' ? (kind === 'alm' ? 'Alarms.csv' : 'Camera.csv') : csvSrc
  return {
    kind, list, mode, db, csvSrc, srcText, fromFile, csvCount: csvRaw.length, rows: live,
    canEdit: !!canEdit && mode === 'db', canImport: !!canEdit && db === 'ok' && !live.length && csvRaw.length > 0, managerNoDb: !!canEdit && db === 'missing',
    setStatus, saveNote, edit, remove, add, importCsv, history, reload: load,
  }
}
