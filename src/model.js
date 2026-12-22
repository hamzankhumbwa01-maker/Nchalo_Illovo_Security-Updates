import { useState, useMemo, useCallback, useEffect } from 'react'
import { TZ } from './sources'

// ═════════════════════════════════════════════════════════════════════════════
// REPORT RULES — business units, categories, cameras
// ═════════════════════════════════════════════════════════════════════════════

// Business units: classic, print-safe colours that stay apart for colour-blind readers
export const BUSINESS_UNITS = [
  { key: 'South', label: 'South / Alumenda',   short: 'South', color: '#1F5FA6' },
  { key: 'East',  label: 'East / Area 1',      short: 'East',  color: '#E07A1F' },
  { key: 'North', label: 'North / Area 3 & 4', short: 'North', color: '#3B8F45' },
  { key: 'West',  label: 'West / Area 2',      short: 'West',  color: '#8A4FA3' },
]
export const UNASSIGNED = { key: 'Unassigned', label: 'Unit not recorded', short: 'Not recorded', color: '#8C96A0' }
export const BU = Object.fromEntries([...BUSINESS_UNITS, UNASSIGNED].map(b => [b.key, b]))

// "EAST", "East Business Unit", "Area 1", "1", "Alumenda", "Area 3&4" … → one of the four units
export function businessUnitOf(unitText, areaText) {
  const u = String(unitText || '').toLowerCase(), a = String(areaText || '').toLowerCase().trim()
  if (/south|alumenda|galanwra/.test(u)) return 'South'
  if (/north/.test(u)) return 'North'
  if (/east/.test(u)) return 'East'
  if (/west/.test(u)) return 'West'
  const t = `${u} ${a}`
  if (/alumenda|south/.test(t)) return 'South'
  if (/(^|\D)3\s*(&|and|\/|-)\s*4(\D|$)|area\s*[34](\D|$)|^[34]$/.test(t) || /^(3|4)$/.test(a)) return 'North'
  if (/area\s*1(\D|$)/.test(t) || a === '1') return 'East'
  if (/area\s*2(\D|$)/.test(t) || a === '2') return 'West'
  return null
}

// Categories — one report can count in several (a theft with an arrest)
const has = (r, k) => r.actions.includes(k)
const words = r => `${r.item} ${r.action} ${r.comments || ''}`.toLowerCase()
const isSafety = r => has(r, 'Safety') || /\bsafety\b|accident|injur|hazard/.test(`${r.item} ${r.action}`.toLowerCase())
const isFire = r => has(r, 'Malicious fire') || /arson|malicious fire|deliberate fire|set (on )?fire|cane fire|burn(ing|t)? (of )?cane/.test(words(r))
const isArrest = r => r.arrests > 0 || has(r, 'Arrested')
export const CATEGORIES = [
  { key: 'arrests',    label: 'Arrests',        unit: 'people',  color: '#1F5FA6', test: isArrest, value: r => r.arrests || 1, note: 'People arrested' },
  { key: 'recoveries', label: 'Recoveries',     unit: 'reports', color: '#11806F', test: r => has(r, 'Recovered'), value: () => 1, note: 'Reports with property recovered' },
  { key: 'thefts',     label: 'Thefts',         unit: 'reports', color: '#B42318', test: r => has(r, 'Theft'), value: () => 1, note: 'Thefts that happened (attempted thefts are under Other)' },
  { key: 'safety',     label: 'Safety',         unit: 'reports', color: '#0E7490', test: isSafety, value: () => 1, note: 'Safety cases: accidents, injuries, hazards' },
  { key: 'fire',       label: 'Malicious Fire', unit: 'reports', color: '#C2410C', test: isFire, value: () => 1, note: 'Fires set on purpose' },
  { key: 'other',      label: 'Other',          unit: 'reports', color: '#5B6773', note: 'Everything else: attempted theft, trespass, confiscation, impounding',
    test: r => !(isArrest(r) || has(r, 'Recovered') || has(r, 'Theft') || isSafety(r) || isFire(r)), value: () => 1 },
]
export const CAT = Object.fromEntries(CATEGORIES.map(c => [c.key, c]))

// Alarms and cameras ("devices"): same statuses, same CSV layout
export const DEVICE_KINDS = {
  alm: { key: 'alm', label: 'Alarms',  one: 'alarm',  file: 'Alarms.csv' },
  cam: { key: 'cam', label: 'Cameras', one: 'camera', file: 'Camera.csv' },
}
export const DEVICE_STATUS = [
  { key: 'Functional',     label: 'Functional',     short: 'working',      color: '#2E7D32', ink: '#fff' },
  { key: 'Not functional', label: 'Not functional', short: 'not working',  color: '#C62828', ink: '#fff' },
  { key: 'Disconnected',   label: 'Disconnected',   short: 'disconnected', color: '#F2A900', ink: '#2b2100' },
]
export const DST = Object.fromEntries(DEVICE_STATUS.map(c => [c.key, c]))
export function deviceStatusOf(raw) {
  const s = String(raw || '').toLowerCase().replace(/[_-]/g, ' ').trim()
  if (/disconn|offline|no signal|no network|unreachable/.test(s)) return 'Disconnected'
  if (/\b(not|non|un)\s?(working|functional|function)|faulty|broken|down|damaged|stolen|vandal|dead/.test(s)) return 'Not functional'
  if (/work|function|\bok\b|online|active|good|up\b/.test(s)) return 'Functional'
  return 'Not functional'
}
function parseCsv(textIn) {
  const lines = String(textIn).replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter(l => l.trim())
  if (!lines.length) return []
  const split = l => { const out = []; let cur = '', q = false
    for (let i = 0; i < l.length; i++) { const ch = l[i]
      if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++ } else q = !q }
      else if (ch === ',' && !q) { out.push(cur); cur = '' } else cur += ch }
    out.push(cur); return out.map(x => x.trim()) }
  const head = split(lines[0])
  return lines.slice(1).map(l => { const v = split(l); return Object.fromEntries(head.map((h, i) => [h, v[i] ?? ''])) })
}
const col = (row, ...names) => { for (const n of names) { const k = Object.keys(row).find(x => x.trim().toLowerCase() === n); if (k && String(row[k]).trim() !== '') return String(row[k]).trim() } return '' }
// Alarms.csv / Camera.csv → points. Columns: Business Unit, Area, Location, Lat, Long, and a status column
export function devicesFromCsv(textIn, fan = true) {
  const out = parseCsv(textIn).map((row, i) => {
    const lat = parseFloat(col(row, 'lat', 'latitude', 'y')), lng = parseFloat(col(row, 'long', 'lng', 'lon', 'longitude', 'x'))
    const unit = col(row, 'business unit', 'business_unit', 'bu', 'unit'), area = col(row, 'area')
    const raw = col(row, 'alarm status', 'camera status', 'status', 'alarm_status', 'camera_status', 'condition', 'state')
    return { id: i, name: col(row, 'location', 'name', 'camera', 'alarm', 'site') || `Point ${i + 1}`, area, bu: businessUnitOf(unit, area) || 'Unassigned',
      status: deviceStatusOf(raw), statusRaw: raw, lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null }
  })
  return fan ? fanOut(out) : out
}
// points on one spot are fanned out so each stays clickable
export function fanOut(out) {
  const spots = new Map()
  out.forEach(c => { if (c.lat == null) return; const k = c.lat.toFixed(5) + ',' + c.lng.toFixed(5); (spots.get(k) || spots.set(k, []).get(k)).push(c) })
  spots.forEach(list => list.forEach((c, i) => { if (!i) return
    const ang = i * 2.39996, d = 12 * Math.sqrt(i)
    c.lat += d * Math.sin(ang) / 110574; c.lng += d * Math.cos(ang) / (111320 * Math.cos(c.lat * Math.PI / 180)) }))
  return out
}

// Formatting (estate time whatever the device is set to)
export const fmtDT = ms => new Date(ms).toLocaleString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
export const fmtHM = ms => new Date(ms).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
export const fmtDay = ms => new Date(ms).toLocaleDateString('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
export const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)

export const WINDOWS = [[24, '24 h'], [48, '48 h'], [72, '72 h'], [168, '7 days']]

// ═════════════════════════════════════════════════════════════════════════════
// useReport — everything the screen and the printout show.
//   records: register entries · devices: { alm: [...], cam: [...] } · units: null (all) or a Set of business units
// ═════════════════════════════════════════════════════════════════════════════
const KINDS = ['alm', 'cam']
const isDevKey = k => k.startsWith('alm|') || k.startsWith('cam|')

export function useReport({ records, devices, units, windowH, setWindowH, fieldIdx }) {
  const [showHeat, setShowHeat] = useState(true)            // colour hotspots on the map by people seen
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60e3); return () => clearInterval(t) }, [])
  const unitList = useMemo(() => (units ? BUSINESS_UNITS.filter(b => units.has(b.key)) : BUSINESS_UNITS), [units])
  const inUnits = useCallback(bu => !units || units.has(bu), [units])

  // business unit for every report: as recorded, or learned from earlier reports at the same place
  const placeUnit = useMemo(() => {
    const votes = new Map()
    records.forEach(r => {
      const b = businessUnitOf(r.unitBU === 'Not stated' ? '' : r.unitBU, r.area); if (!b) return
      const m = votes.get(r.placeKey) || new Map(); m.set(b, (m.get(b) || 0) + 1); votes.set(r.placeKey, m)
    })
    return new Map([...votes].map(([k, m]) => [k, [...m].sort((x, y) => y[1] - x[1])[0][0]]))
  }, [records])

  const recs = useMemo(() => records
    .filter(r => r.at && r.at >= now - windowH * 3600e3 && r.at <= now + 5 * 60e3)
    .map(r => {
      const own = businessUnitOf(r.unitBU === 'Not stated' ? '' : r.unitBU, r.area)
      const bu = own || placeUnit.get(r.placeKey) || 'Unassigned'
      return { ...r, bu, buGuessed: !own && bu !== 'Unassigned', cats: CATEGORIES.filter(c => c.test(r)).map(c => c.key) }
    })
    .filter(r => inUnits(r.bu))
    .sort((x, y) => y.at - x.at), [records, now, windowH, placeUnit, inUnits])

  const totals = useMemo(() => {
    const t = { all: recs.length, people: recs.reduce((s, r) => s + (r.people || 0), 0) }
    CATEGORIES.forEach(c => { t[c.key] = recs.filter(r => r.cats.includes(c.key)).reduce((s, r) => s + c.value(r), 0) })
    return t
  }, [recs])

  const byUnit = useMemo(() => Object.fromEntries(CATEGORIES.map(c => {
    const rows = [...unitList, UNASSIGNED].map(b => {
      const list = recs.filter(r => r.bu === b.key && r.cats.includes(c.key))
      return { ...b, n: list.reduce((s, r) => s + c.value(r), 0), reports: list.length }
    })
    return [c.key, rows.filter(x => x.key !== 'Unassigned' || x.reports > 0)]
  })), [recs, unitList])

  // alarms and cameras, per kind
  const dev = useMemo(() => Object.fromEntries(KINDS.map(k => {
    const list = (devices[k] || []).filter(d => inUnits(d.bu))
    const totals = Object.fromEntries(DEVICE_STATUS.map(st => [st.key, list.filter(d => d.status === st.key).length]))
    const rows = [...unitList, ...(list.some(d => d.bu === 'Unassigned') ? [UNASSIGNED] : [])].map(b => ({
      ...b, total: list.filter(d => d.bu === b.key).length,
      counts: Object.fromEntries(DEVICE_STATUS.map(st => [st.key, list.filter(d => d.bu === b.key && d.status === st.key).length])),
    }))
    return [k, { list, totals, rows }]
  })), [devices, inUnits, unitList])

  // ── map ticks: "thefts|East", "alm|Disconnected", "cam|Not functional|West" ──
  const [ticks, setTicks] = useState(() => new Set())
  const [focus, setFocus] = useState(null)
  const [expanded, setExpanded] = useState(null)              // 'map' | category key | 'alm' | 'cam'
  const toggle = useCallback(k => setTicks(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n }), [])
  const unitKeys = cat => (byUnit[cat] || []).filter(x => x.reports > 0).map(x => `${cat}|${x.key}`)
  const catState = cat => { const ks = unitKeys(cat), on = ks.filter(k => ticks.has(k)).length
    return !ks.length ? 'none' : on === ks.length ? 'all' : on ? 'some' : 'off' }
  const setCategory = (cat, on) => setTicks(s => { const n = new Set(s); unitKeys(cat).forEach(k => (on ? n.add(k) : n.delete(k))); return n })
  const devState = (kind, st) => ticks.has(`${kind}|${st}`) ? 'all' : [...ticks].some(k => k.startsWith(`${kind}|${st}|`)) ? 'some' : 'off'
  const setDevStatus = (kind, st, on) => setTicks(s => {
    const n = new Set([...s].filter(k => !k.startsWith(`${kind}|${st}|`))); on ? n.add(`${kind}|${st}`) : n.delete(`${kind}|${st}`); return n })
  const clearTicks = () => { setTicks(new Set()); setFocus(null) }

  const incTicks = [...ticks].some(k => !isDevKey(k)), devTicks = [...ticks].some(isDevKey)
  const shownRecs = useMemo(() => !incTicks ? (devTicks ? [] : recs) : recs.filter(r => r.cats.some(c => ticks.has(`${c}|${r.bu}`))), [recs, ticks, incTicks, devTicks])
  const shownDevs = useMemo(() => Object.fromEntries(KINDS.map(k => [k,
    dev[k].list.filter(d => ticks.has(`${k}|${d.status}`) || ticks.has(`${k}|${d.status}|${d.bu}`))])), [dev, ticks])

  return {
    now, windowH, setWindowH, units, unitList, recs, totals, byUnit, dev, fieldIdx, showHeat, setShowHeat,
    ticks, toggle, catState, setCategory, devState, setDevStatus, clearTicks, anyTicks: ticks.size > 0, shownRecs, shownDevs,
    focus, focusRecord: r => setFocus({ kind: 'rec', r, n: Date.now() }), focusDevice: (kind, d) => setFocus({ kind, d, n: Date.now() }),
    expanded, setExpanded,
  }
}
