import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import L from 'leaflet'
import { supabase } from './supabaseClient'

// ═════════════════════════════════════════════════════════════════════════════
// ACTIVITIES TAB — one incident register (Supabase table activity_sightings)
// shown two ways:
//   Daily updates   : reports from the last 24 h / 48 h / 7 days / 30 days
//   General updates : the whole register, by month
// A report entered today is in both at once; after the window it stays in General.
// Each record is placed on the map from its coordinates, or failing that from
// its PLACE OF OCCURRENCE (field number, field block, estate feature, village).
// ═════════════════════════════════════════════════════════════════════════════
export const ACTIVITY_TAB_ID = 'Activity'
const TABLE = 'activity_sightings'
const LS_CACHE = 'alumenda_activity_cache_v3'

// Who did it (BY) — Robbers added
export const BY_TYPES = [
  { key: 'Intruders',    color: '#e5484d' },
  { key: 'Robbers',      color: '#d6409f' },
  { key: 'Sweepers',     color: '#f5a524' },
  { key: 'Fish-Mongers', color: '#3e9bff' },
  { key: 'Fuel Mongers', color: '#a46bff' },
  { key: 'Others',       color: '#8b97a8' },
]
export const ACTIVITY_TYPES = BY_TYPES                                    // kept for older imports
const BY = Object.fromEntries(BY_TYPES.map(t => [t.key, t]))
export const byColor = k => BY[k]?.color || '#8b97a8'

// ── People seen → hotspot colour: faint red (few people) to deep red (the most) ──
export const HEAT = ['#fde0dd', '#fcbba1', '#fc9272', '#ef3b2c', '#a50f15']
export const heatColor = ratio => HEAT[Math.min(HEAT.length - 1, Math.max(0, Math.ceil(ratio * HEAT.length) - 1))]
const groupWord = (n, g) => `${n} ${String(g).toLowerCase().replace(n === 1 ? /s$/ : /$^/, '')}`          // 1 robber, 4 robbers
export const groupsText = groups => groups.map(x => groupWord(x.n, x.label)).join(', ')

// Reports → hotspots: people seen added up per field, or per dam / village / feature / block when no field is known.
// A report without a people count still counts as a report, not as people.
export function buildHotspots(recs, fieldIdx) {
  const m = new Map()
  recs.forEach(r => {
    if (r.voided) return
    const fid = r.field && fieldIdx?.has(String(r.field)) ? String(r.field) : null, loc = r.loc
    let key, label, geom, kind
    if (fid) { const f = fieldIdx.get(fid); key = 'field:' + fid; label = `Field ${fid}${f.farm ? ' · ' + f.farm : ''}`; geom = f.geom; kind = 'field' }
    else if (loc?.geom && loc.kind !== 'coords' && loc.kind !== 'gazetteer') { key = loc.kind + ':' + loc.label; geom = loc.geom; kind = loc.kind
      label = loc.label.replace(/^([^:]+): (.*)$/, (_m, l, n) => n.toLowerCase().startsWith(l.toLowerCase()) ? n : `${n} (${l})`) }   // "Dam: Dam 66" → "Dam 66" 
    else if (loc || r.lat != null) { key = 'pt:' + r.placeKey; label = r.place || loc?.label || 'GPS point'; geom = null; kind = 'point' }
    else return
    const h = m.get(key) || { key, label, kind, geom, lat: loc?.lat ?? r.lat, lng: loc?.lng ?? r.lng, people: 0, reports: 0, unknown: 0, g: new Map(), recs: [], last: 0 }
    h.reports++; h.recs.push(r); h.last = Math.max(h.last, r.at || 0)
    if (r.people > 0) { h.people += r.people; h.g.set(r.by, (h.g.get(r.by) || 0) + r.people) } else h.unknown++
    m.set(key, h)
  })
  return [...m.values()].filter(h => h.people > 0)
    .map(({ g, ...h }) => ({ ...h, groups: [...g].map(([label, n]) => ({ label, n })).sort((x, y) => y.n - x.n) }))
    .sort((x, y) => y.people - x.people || y.reports - x.reports)
}

// What was done (ACTIONS)
export const ACTIONS = [
  { key: 'Theft',            color: '#e5484d' },
  { key: 'Recovered',        color: '#2ec4b6' },
  { key: 'Arrested',         color: '#3e9bff' },
  { key: 'Attempted theft',  color: '#f5a524' },
  { key: 'Confiscation',     color: '#a46bff' },
  { key: 'Impounded',        color: '#6e7bff' },
  { key: 'Malicious damage', color: '#ff7a45' },
  { key: 'Malicious fire',   color: '#ff4d1a' },
  { key: 'Safety',           color: '#00b4d8' },
  { key: 'Reported',         color: '#8b97a8' },
]
const ACT = Object.fromEntries(ACTIONS.map(a => [a.key, a]))
// actions added later by managers get their own steady colour (the same action always gets the same colour)
const EXTRA_COLORS = ['#59c26b', '#d6409f', '#00b4d8', '#c49c6e', '#b6e35a', '#ff9da7', '#76b7b2', '#edc948', '#9d7cf0', '#f28e2b']
const actColor = k => {
  if (ACT[k]) return ACT[k].color
  if (!k) return '#8b97a8'
  let h = 0; for (const ch of String(k).toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return EXTRA_COLORS[h % EXTRA_COLORS.length]
}

// ── "Is this really new?" ─────────────────────────────────────────────────────
// Two spellings count as the same word when they only differ in capitals, spaces,
// punctuation or a plural ending ("Hose pipes" = "Hosepipe"), and as "probably the
// same" when they are one or two letters apart ("Hosepype" ≈ "Hosepipe").
const wordKey = s => { const w = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
  return w.length > 3 ? w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1').replace(/e$/, '') : w }
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 9
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
// → { same: existing spelling } | { near: existing spelling } | { isNew: true } | {}
export function matchExisting(text, list) {
  const k = wordKey(text); if (k.length < 2) return {}
  let near = null, best = 9
  for (const x of list) {
    const kx = wordKey(x)
    if (kx === k) return { same: x }
    const tol = k.length >= 9 ? 2 : k.length >= 4 ? 1 : 0
    const d = tol ? editDistance(k, kx) : 9
    if (d <= tol && d < best) { best = d; near = x }
  }
  return near ? { near } : { isNew: true }
}
const PALETTE = ['#3e9bff', '#2ec4b6', '#f5a524', '#e5484d', '#a46bff', '#d6409f', '#6e7bff', '#ff7a45', '#59c26b', '#8b97a8']

const DAY_C = '#f2c14e', NIGHT_C = '#6e7bff'
const MUTED = 'rgba(255,255,255,0.42)', GRID = 'rgba(255,255,255,0.07)', TEXT = '#dce8f5', RED = '#e5484d', GREEN = '#2ec4b6', BLUE = '#2176ff'
const DAY = 864e5
// a coordinate is only trusted inside this box around the estate
const EST = { s: -17.2, n: -15.6, w: 34.3, e: 35.4 }

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '')
export function canonBy(raw) {
  const n = norm(raw)
  if (n.startsWith('intrud')) return 'Intruders'
  if (n.startsWith('rob')) return 'Robbers'                               // "Robers", "Robbers", "Robbery"
  if (n.startsWith('sweep')) return 'Sweepers'
  if (n.startsWith('fish')) return 'Fish-Mongers'
  if (n.startsWith('fuel')) return 'Fuel Mongers'
  return 'Others'
}
function canonAction(raw) {
  const n = norm(raw)
  if (!n) return 'Reported'
  if (n.startsWith('attempt')) return 'Attempted theft'
  if (n.startsWith('theft') || n === 'stolen') return 'Theft'
  if (n.startsWith('recover')) return 'Recovered'
  if (n.startsWith('arrest')) return 'Arrested'
  if (n.startsWith('confisc')) return 'Confiscation'
  if (n.startsWith('impound')) return 'Impounded'
  if (n.startsWith('maliciousfire') || n.startsWith('arson') || n === 'fire' || n.startsWith('canefire') || n.startsWith('deliberatefire')) return 'Malicious fire'
  if (n.startsWith('malicious')) return 'Malicious damage'
  if (n.startsWith('safety') || n.startsWith('accident') || n.startsWith('injur')) return 'Safety'
  if (n.startsWith('report')) return 'Reported'
  return String(raw).trim().replace(/^\w/, c => c.toUpperCase())
}
const titleCase = s => String(s || '').trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
const cleanItem = s => { const t = String(s || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : 'Not stated' }
const isNightHour = h => h < 6 || h >= 18                                   // 18:00–05:59 = night
// All times are shown in estate time, whatever the viewer's device is set to
const TZ = 'Africa/Blantyre'
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' })
const hourOf = ms => +hourFmt.format(new Date(ms)) % 24
const monthFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' })
const fmtDT = ms => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Date not recorded'
const fmtD  = ms => new Date(ms).toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short' })
const fmtHM = ms => ms ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : '—'
const num = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isFinite(n) ? n : 0 }
const pct = (a, b) => b ? Math.round(a / b * 100) : 0
const kg = v => v >= 1000 ? `${(v / 1000).toFixed(1)} t` : `${Math.round(v)} kg`
function ago(ms) {
  if (!ms) return '—'
  const m = Math.round((Date.now() - ms) / 60000)
  if (m < 60) return `${Math.max(1, m)} min ago`
  const h = Math.round(m / 60); if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}
// One report can have several actions, stored together as "Recovered; Arrested"
const ACTION_ORDER = ['Theft', 'Attempted theft', 'Recovered', 'Arrested', 'Confiscation', 'Impounded', 'Malicious damage', 'Malicious fire', 'Safety', 'Reported']
export const splitActions = raw => {
  const list = [...new Set(String(raw || '').split(/\s*(?:;|\+|\|)\s*/).filter(Boolean).map(canonAction))]
  return list.length ? list : ['Reported']
}
// like countBy, but a record with two actions counts once under each
const countMulti = (arr, fn, w = () => 1) => {
  const m = new Map(); arr.forEach(x => fn(x).forEach(k => { if (k) m.set(k, (m.get(k) || 0) + w(x)) }))
  return [...m].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n)
}
const countBy = (arr, fn, w = () => 1) => {
  const m = new Map(); arr.forEach(x => { const k = fn(x); if (k == null || k === '') return; m.set(k, (m.get(k) || 0) + w(x)) })
  return [...m].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n)
}

// UTM 36S → WGS84
function utm36sToLatLon(easting, northing) {
  const a = 6378137.0, f = 1 / 298.257223563, b = a * (1 - f), e2 = 1 - (b / a) ** 2, k0 = 0.9996
  const M = (northing - 10000000.0) / k0, E = easting - 500000.0
  const mu = M / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256))
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2))
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu)
  const N1 = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2), T1 = Math.tan(p1) ** 2, C1 = (e2 / (1 - e2)) * Math.cos(p1) ** 2
  const R1 = a * (1 - e2) / (1 - e2 * Math.sin(p1) ** 2) ** 1.5, D = E / (N1 * k0)
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (D ** 2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * e2 / (1 - e2)) * D ** 4 / 24)
    + (N1 * Math.tan(p1) / R1) * ((61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * e2 / (1 - e2) - 3 * C1 ** 2) * D ** 6 / 720)
  const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * e2 / (1 - e2) + 24 * T1 ** 2) * D ** 5 / 120) / Math.cos(p1)
  return [lat * 180 / Math.PI, lon * 180 / Math.PI + 33]
}
const toLL = c => (Math.abs(c[0]) > 360 || Math.abs(c[1]) > 90) ? utm36sToLatLon(c[0], c[1]) : [c[1], c[0]]   // → [lat, lng]
export const coordsToLatLng = c => L.latLng(...toLL(c))            // lat-lon or UTM 36S

// "-16.05, 34.81" (lat, lon) or "704000 8197000" (UTM 36S) → { lat, lng }
export function parseLatLon(q) {
  const m = String(q).trim().match(/^(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)$/)
  if (!m) return null
  const a = parseFloat(m[1]), b = parseFloat(m[2])
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return { lat: a, lng: b }
  if (a > 100000 && a < 1000000 && b > 1000000 && b < 10000000) { const [lat, lng] = utm36sToLatLon(a, b); return { lat, lng } }
  return null
}
const onEstate = (lat, lng) => isFinite(lat) && isFinite(lng) && lat >= EST.s && lat <= EST.n && lng >= EST.w && lng <= EST.e

function parseCsv(text) {
  const lines = text.replace(/^﻿/, '').replace(/\r/g, '').split('\n').filter(l => l.trim())
  if (!lines.length) return []
  const split = l => { const out = []; let cur = '', q = false
    for (let i = 0; i < l.length; i++) { const ch = l[i]
      if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++ } else q = !q }
      else if (ch === ',' && !q) { out.push(cur); cur = '' } else cur += ch }
    out.push(cur); return out.map(s => s.trim()) }
  const head = split(lines[0]).map(h => h.replace(/^﻿/, '').trim())
  return lines.slice(1).map(l => { const v = split(l); return Object.fromEntries(head.map((h, i) => [h, v[i] ?? ''])) })
}
// geometry helpers
function inRing(x, y, ring) {
  let ins = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) ins = !ins
  }
  return ins
}
function inGeom(lng, lat, g) {
  const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []
  return polys.some(p => p.length && inRing(lng, lat, p[0]) && !p.slice(1).some(h => inRing(lng, lat, h)))
}
function bboxCentre(gj) {                                    // works for geometry / Feature / FeatureCollection, lat-lon or UTM
  let s = 90, n = -90, w = 180, e = -180, any = false
  const walk = c => { if (!Array.isArray(c)) return
    if (typeof c[0] === 'number') { const [la, lo] = toLL(c); if (!isFinite(la)) return; any = true; s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo) }
    else c.forEach(walk) }
  const geoms = g => !g ? [] : g.type === 'FeatureCollection' ? g.features.flatMap(f => geoms(f)) : (g.type === 'Feature' || g.geometry) ? geoms(g.geometry)
    : g.type === 'GeometryCollection' ? g.geometries.flatMap(geoms) : [g]
  geoms(gj).forEach(g => walk(g.coordinates))
  return any ? { lat: (s + n) / 2, lng: (w + e) / 2 } : null
}

// ─────────────────────────────────────────────────────────────────────────────
// LOCATION RESOLVER — coordinates first, then the place name
// ─────────────────────────────────────────────────────────────────────────────
const GENERIC = new Set(['compound', 'compounds', 'village', 'vge', 'market', 'road', 'bridge', 'houses', 'house', 'only', 'station', 'the', 'near',
  'centre', 'center', 'trading', 'office', 'offices', 'junction', 'area', 'coumpound'])
const coreName = s => String(s || '').toLowerCase().replace(/[_./]/g, ' ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
  .filter(w => w && !GENERIC.has(w)).join(' ')
const placeKeyOf = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')

// ─────────────────────────────────────────────────────────────────────────────
// PLACE INDEX — every named thing on the estate, from every dataset the app has:
// fields, farms, all Features layers (pumps, dams, roads, housing, canals…),
// villages and theft routes. Used to put reports on the map and to suggest
// places while a report is being written.
// ─────────────────────────────────────────────────────────────────────────────
const NAME_KEYS = ['NAME', 'Name', 'name', 'CAPTION', 'Caption', 'LABEL', 'Label', 'TITLE']
const singular = s => String(s).replace(/ies$/, 'y').replace(/s$/, '')
const normName = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
// a point to pin a place on: polygons → middle of their box; lines and points → the vertex nearest that middle (so it sits ON the road / canal)
function anchorOf(gj) {
  const c = bboxCentre(gj); if (!c) return null
  let poly = false; const verts = []
  const geoms = g => !g ? [] : g.type === 'FeatureCollection' ? g.features.flatMap(geoms) : (g.type === 'Feature' || g.geometry) ? geoms(g.geometry)
    : g.type === 'GeometryCollection' ? g.geometries.flatMap(geoms) : [g]
  const walk = a => { if (!Array.isArray(a)) return; if (typeof a[0] === 'number') { const ll = toLL(a); if (isFinite(ll[0])) verts.push(ll); return }
    a.forEach(walk)
    if (Array.isArray(a[0]) && typeof a[0][0] === 'number')                  // a line: its segment midpoints are candidates too
      for (let i = 1; i < a.length; i++) { const p = toLL(a[i - 1]), q = toLL(a[i]); if (isFinite(p[0]) && isFinite(q[0])) verts.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]) } }
  geoms(gj).forEach(g => { if (/Polygon/.test(g.type)) poly = true; else walk(g.coordinates) })
  if (poly || !verts.length) return c
  let best = verts[0], bd = Infinity
  verts.forEach(v => { const d = (v[0] - c.lat) ** 2 + (v[1] - c.lng) ** 2; if (d < bd) { bd = d; best = v } })
  return { lat: best[0], lng: best[1] }
}

export function buildPlaceIndex({ fieldIdx, farms, features, featureDefs, getProp, villages, routes }) {
  const out = []
  const prop = (p, k) => getProp ? getProp(p, k) : p?.[k]
  const fc = list => ({ type: 'FeatureCollection', features: list })
  // "Dam 66" already says what it is, so it is its own label; "Nyamaseko" becomes "Nyamaseko (Dam)"
  const push = (kind, layer, name, geom, color, extra = {}) => {
    const says = kind === 'field' || kind === 'farm' || normName(name).startsWith(normName(layer))
    const label = says ? name : `${name} (${layer})`
    const aliases = says && kind !== 'field' && kind !== 'farm' ? [normName(`${name} (${layer})`)] : []   // labels saved by the earlier version
    out.push({ kind, layer, name, label, geom, color, core: coreName(name), key: normName(label), aliases, ...extra })
  }
  // fields (the plain field number is the label, as the registers already use it)
  for (const [id, v] of fieldIdx) push('field', 'Field', id, v.geom, '#5ba4ff', { farm: v.farm, sub: v.farm })
  // farms
  ;(farms || []).forEach(f => f.geojson?.features?.length && push('farm', 'Farm', f.name, f.geojson, f.color || '#5ba4ff', { sub: `${f.geojson.features.length} fields` }))
  // named features of one dataset: features sharing a name are kept together as one place
  const fromLayer = (kind, layer, list, keys, color, idKeys = []) => {
    const done = new Set()
    keys.forEach(k => {
      const groups = new Map()
      list.forEach(f => {
        const v = prop(f.properties, k); if (v == null || typeof v === 'object') return
        const t = String(v).trim(); if (!t || t.length > 80 || t === '0') return
        if (/^-?[\d.,\s]+$/.test(t) && !idKeys.includes(k)) return            // numbers (areas, lengths) are not names
        ;(groups.get(t) || groups.set(t, []).get(t)).push(f)
      })
      groups.forEach((g, t) => {
        const name = /^[\d\s./-]+$/.test(t) ? `${layer} ${t}` : t          // a bare number (canal ID 12) → "Canal 12"
        if (done.has(normName(name))) return; done.add(normName(name))
        push(kind, layer, name, fc(g), color, { sub: [k !== keys[0] ? k.replace(/_/g, ' ') : '', g.length > 1 ? `${g.length} parts` : ''].filter(Boolean).join(' · ') })
      })
    })
  }
  // every Features layer, named by the columns its definition gives in `place` (CAPTION for dams, ID for canals…)
  ;(featureDefs || []).forEach(def => {
    const list = features?.[def.key]?.features || []; if (!list.length) return
    const own = def.place?.length ? def.place : [def.pick, ...def.fields.map(x => x[0])]
    const keys = [...new Set([...own, ...NAME_KEYS].filter(Boolean))]
    fromLayer('feature', singular(def.label), list, keys, def.color, own)        // its own columns may hold numbers (IDs)
  })
  fromLayer('village', 'Village', villages?.features || [], ['NAME'], '#3af7ee')
  fromLayer('route', 'Theft route', routes?.features || [], [...NAME_KEYS, 'Route', 'ROUTE', 'ID', 'id'], '#e63946', ['ID', 'id', 'Route', 'ROUTE'])
  return out
}

function buildResolver({ fieldIdx, index, gazetteer }) {
  const blocks = new Map()                                   // "580" → [field ids starting with 580]
  for (const id of fieldIdx.keys()) { const d = id.replace(/\D/g, ''); if (d.length >= 4) { const p = d.slice(0, 3); (blocks.get(p) || blocks.set(p, []).get(p)).push(id) } }
  const named = index.filter(x => x.kind !== 'field')
  const byLabel = new Map(); index.forEach(x => [x.key, ...(x.aliases || [])].forEach(k => { if (!byLabel.has(k)) byLabel.set(k, x) }))
  const tight = s => s.replace(/\s+/g, '')                                       // "dam66" = "dam 66" 
  const RANK = { feature: 0, village: 1, farm: 2, route: 3 }
  const ranked = [...named].sort((x, y) => RANK[x.kind] - RANK[y.kind])
  const cache = new Map()
  const placeLoc = x => {
    if (cache.has(x)) return cache.get(x)
    const c = anchorOf(x.geom)
    const v = c && { kind: x.kind, layer: x.layer, color: x.color, label: x.kind === 'farm' ? x.name : `${x.layer}: ${x.name}`, ...c, geom: x.geom, approx: true,
                     ...(x.kind === 'farm' ? { farm: x.name } : {}) }
    cache.set(x, v); return v
  }
  const fieldLoc = id => { const v = fieldIdx.get(id); const c = v && bboxCentre(v.geom)
    return c && { kind: 'field', layer: 'Field', label: `Field ${id}${v.farm ? ' · ' + v.farm : ''}`, ...c, geom: v.geom, field: id, farm: v.farm, approx: true } }
  const blockLoc = p => { const ids = blocks.get(p); if (!ids?.length) return null
    const g = { type: 'FeatureCollection', features: ids.map(id => ({ type: 'Feature', properties: {}, geometry: fieldIdx.get(id).geom })) }
    const c = bboxCentre(g); const farm = fieldIdx.get(ids[0])?.farm
    return c && { kind: 'block', layer: 'Block', label: `Block ${p} · ${ids.length} fields${farm ? ', ' + farm : ''}`, ...c, geom: g, farm, approx: true } }
  const pumpLoc = n => { const x = named.find(p => p.layer === 'Pump' && p.name.replace(/\D/g, '') === n); return x ? placeLoc(x) : null }
  // "Dam 66", "Canal 12", "Housing 7": a layer word plus its number
  const layerNo = p => { const m = p.match(/^([a-z ]+?)\s*(?:no\.?|number|#)?\s*(\d+[a-z]?)$/i); if (!m) return null
    const w = normName(m[1]).replace(/s$/, ''), n = m[2].toLowerCase()
    const x = named.find(e => normName(e.layer) === w && normName(e.name).endsWith(' ' + n)); return x ? placeLoc(x) : null }

  return (place, lat, lng) => {
    if (onEstate(lat, lng)) return { kind: 'coords', layer: 'GPS', label: 'GPS position', lat, lng, approx: false }
    const p = String(place || '').trim(); if (!p) return null
    const exact = byLabel.get(normName(p))                 // chosen from the list, e.g. "Nyamaseko (Dam)", "Farm 41", "1405"
    if (exact) return exact.kind === 'field' ? fieldLoc(exact.name) : placeLoc(exact)
    const digits = p.replace(/\D/g, '')
    const ln = layerNo(p); if (ln) return ln
    if (/^\d{4,}$/.test(p)) { const f = fieldLoc(p); if (f) return f }
    if (/^\d{3}$/.test(p)) { const b = blockLoc(p) || pumpLoc(p); if (b) return b }
    const g = gazetteer.get(placeKeyOf(p)); if (g) return { kind: 'gazetteer', layer: 'GPS', label: 'Position from another report here', ...g, approx: true }
    const lead = p.match(/^(\d{3,4})\b/)?.[1]
    if (lead) {
      if (/pump/i.test(p)) { const x = pumpLoc(lead); if (x) return x }
      if (lead.length === 4) { const f = fieldLoc(lead); if (f) return f }
      const b = blockLoc(lead.slice(0, 3)); if (b) return b
    }
    const core = coreName(p)
    if (core.length >= 3) {
      const ex = ranked.find(x => x.core === core) || ranked.find(x => tight(x.core) === tight(core)); if (ex) return placeLoc(ex)
      if (core.length >= 4) { const part = ranked.find(x => x.core.length >= 4 && (core.includes(x.core) || x.core.includes(core))); if (part) return placeLoc(part) }
    }
    if (digits.length >= 4) { const f = fieldLoc(digits.slice(0, 4)); if (f) return f }
    return null
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// IMPORT — turn a Daily.csv or Activitiesnew.csv style file into database rows
// Every row gets a fingerprint (date|time|place|item|quantity|action) so the same
// file can be imported twice without creating duplicates.
// ─────────────────────────────────────────────────────────────────────────────
const keyNorm = s => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const pad2 = n => String(n).padStart(2, '0')
// "11/10/2026" (day/month/year, Malawi) + "3:00" → { iso (Africa/Blantyre), hour, timeKnown }
function csvWhen(dateStr, timeStr) {
  const d = String(dateStr || '').trim()
  let y, mo, da, m
  if ((m = d.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) { y = +m[1]; mo = +m[2]; da = +m[3] }
  else if ((m = d.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) { da = +m[1]; mo = +m[2]; y = +m[3]; if (y < 100) y += 2000 }
  else return null
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || y < 2000) return null
  const t = String(timeStr || '').trim().match(/^(\d{1,2})[:h.](\d{2})/)
  const h = t ? +t[1] : 12, mi = t ? +t[2] : 0
  if (h > 23 || mi > 59) return null
  const iso = `${y}-${pad2(mo)}-${pad2(da)}T${pad2(h)}:${pad2(mi)}:00+02:00`
  return isNaN(Date.parse(iso)) ? null : { iso, at: Date.parse(iso), hour: h, timeKnown: !!t }
}
const col = (r, ...names) => { for (const n of names) { const k = Object.keys(r).find(x => x.trim().toLowerCase() === n.toLowerCase()); if (k !== undefined && String(r[k]).trim() !== '') return String(r[k]).trim() } return '' }

export function csvToRows(text) {
  const raw = parseCsv(text)
  if (!raw.length) return { error: 'The file is empty.' }
  const heads = Object.keys(raw[0]).map(h => h.trim().toLowerCase())
  const format = heads.includes('item/activities') ? 'register' : heads.includes('item') && heads.includes('action') ? 'daily' : null
  if (!format) return { error: 'Columns not recognised. Use the Daily.csv layout (Date, Time, PLACE OF OCCURRENCE, Item, Numbers, Unit, Action…) or the Activitiesnew.csv layout (DATE, TIME, PLACE OF OCCURRENCE, ITEM/ACTIVITIES, BY, ACTIONS…).' }
  const seen = new Map()
  const rows = raw.map((r, i) => {
    const line = i + 2, issues = []
    const date = col(r, 'DATE'), time = col(r, 'TIME'), place = col(r, 'PLACE OF OCCURRENCE')
    const itemRaw = format === 'register' ? col(r, 'ITEM/ACTIVITIES') : col(r, 'Item')
    const qtyRaw = format === 'register' ? col(r, 'Quantity') : col(r, 'Numbers')
    const actRaw = format === 'register' ? col(r, 'ACTIONS') : col(r, 'Action')
    const w = csvWhen(date, time)
    if (!w) return { line, status: 'error', issues: [`date "${date}" / time "${time}" not understood`] }
    if (w.at > Date.now() + 5 * 60000) return { line, status: 'error', issues: [`date ${date} is in the future (day and month swapped?)`] }
    if (!w.timeKnown) issues.push('no time: counted as "time unknown"')
    let lat = num(col(r, 'latitude')), lng = num(col(r, 'longitude'))
    let notes = format === 'register' ? col(r, 'COMMENTS') : col(r, 'Comments')
    if ((lat || lng) && !onEstate(lat, lng)) {
      issues.push(`coordinates ${lat}, ${lng} are outside the estate: left out, place name used`)
      notes = `${notes}${notes ? ' ' : ''}[Import: coordinates ${lat}, ${lng} were outside the estate and were left out.]`
      lat = 0; lng = 0
    }
    if (!place && !(lat && lng)) return { line, status: 'error', issues: ['no place and no coordinates'] }
    const item = cleanItem(itemRaw), qty = num(qtyRaw)
    let unit = format === 'register' ? col(r, 'UNITS') : col(r, 'Unit')
    const isCane = /cane/i.test(item)
    let byRaw, caneKg = null, arrests, successes = null
    if (format === 'register') {
      byRaw = col(r, 'BY')
      const c = num(col(r, 'CANE(50kg per Quantity)', 'CANE'))
      if (c) caneKg = c
      if (isCane && /kg/i.test(unit) && c && qty && qty < c) unit = 'bundles'        // Quantity counts bundles; CANE column is the kg
      arrests = Math.round(num(col(r, 'ARRESTS')))
    } else {
      byRaw = ''
      if (isCane && /kg/i.test(unit)) caneKg = qty
      successes = col(r, 'Successes') || null
      arrests = Math.round(num(String(successes || '').match(/\d+/)?.[0]))
    }
    const by = byRaw ? canonBy(byRaw) : (/cane|trespass/i.test(item) ? 'Intruders' : 'Robbers')
    const byDetail = !byRaw ? 'Not in file: set from item' : by === 'Others' || norm(byRaw) !== norm(by) && !/^rob/i.test(byRaw) ? byRaw : null
    let ref = 'k:' + [date, time, place, itemRaw, qtyRaw, actRaw].map(keyNorm).join('|')
    const n = (seen.get(ref) || 0) + 1; seen.set(ref, n); if (n > 1) ref += '#' + n
    const field = /^\d{4,}$/.test(place) ? place : null
    return {
      line, issues, at: w.at, placeKey: placeKeyOf(place),
      rec: {
        activity_type: by, by_detail: byDetail ? byDetail.slice(0, 60) : null, head_count: 1, item, quantity: qty || null, unit: unit || null,
        cane_kg: caneKg, action: canonAction(actRaw), arrests: Math.max(0, Math.min(500, arrests || 0)), successes,
        place: place || null, field, latitude: lat || null, longitude: lng || null,
        occurred_at: w.iso, time_known: w.timeKnown, day_night: !w.timeKnown ? 'Unknown' : isNightHour(w.hour) ? 'Night' : 'Day',
        location_method: lat ? 'import' : null, notes: notes ? notes.slice(0, 1500) : null,
        area_summary: col(r, 'AREA SUMMARY') || null, business_unit: col(r, 'BUSINESS_UNIT') || null,
        asset_type: col(r, 'TYPE') ? titleCase(col(r, 'TYPE')) : null, source: 'upload', source_ref: ref.slice(0, 400),
      },
      priv: { reporter: col(r, 'THEFT REPORTER') || null, company_no: col(r, 'COMPANY NO.', 'COMPANY NO') || null },
    }
  })
  return { format, rows }
}

// ─────────────────────────────────────────────────────────────────────────────
// useActivities — ONE register in Supabase, shown two ways:
//   Daily updates   = reports from the last 24 h / 48 h / 7 days / 30 days
//   General updates = the whole register, by month
// ─────────────────────────────────────────────────────────────────────────────
const DAILY_WINDOWS = [['24h', '24 hours', 1], ['48h', '48 hours', 2], ['7d', '7 days', 7], ['30d', '30 days', 30]]
const DEFAULT_FILTERS = {
  daily:   { win: '24h', dn: 'All', action: [], item: null, place: null },
  general: { month: 'all', dn: 'All', by: null, action: [], item: null, place: null },
}
const COLS_FULL = 'id,activity_type,head_count,field,farm,place,item,quantity,unit,action,arrests,cane_kg,successes,by_detail,area_summary,business_unit,asset_type,time_known,source,source_ref,voided_at,void_reason,latitude,longitude,occurred_at,day_night,location_method,notes,created_at'
const COLS_BASIC = 'id,activity_type,head_count,field,farm,latitude,longitude,occurred_at,day_night,location_method,notes,created_at'
const monthKey = ms => monthFmt.format(new Date(ms)).slice(0, 7)
const monthLabel = k => { const [y, m] = k.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) }

async function fetchAll(build) {                          // PostgREST returns at most 1000 rows per request
  const out = []
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await build().range(from, from + 999)
    if (error) return { error }
    out.push(...(data || [])); if (!data || data.length < 1000) break
  }
  return { data: out }
}

export function useActivities({ auth, enabled, farms, features, featureDefs, getProp, villages, routes }) {
  // Managers (and app admins) enter and correct data; pilots view; guards and MRT get locations only (for patrol risk zones)
  const uid = auth?.user?.id, isManager = !!auth?.isAdmin || auth?.role === 'manager', isAdmin = isManager
  const canView = isManager || auth?.role === 'pilot'
  const [live, setLive]       = useState(() => { try { return JSON.parse(localStorage.getItem(LS_CACHE) || '[]') } catch { return [] } })
  const [priv, setPriv]       = useState(() => new Map())
  const [status, setStatus]   = useState('idle')        // idle | ok | offline | missing | upgrade | error
  const [view, setViewRaw]    = useState('daily')
  const [filters, setFilters] = useState(DEFAULT_FILTERS)
  const [showVoided, setShowVoided] = useState(false)
  const [sel, setSel]         = useState(null)
  const [picking, setPicking] = useState(false)
  const [draft, setDraft]     = useState(null)
  const [peopleReady, setPeopleReady] = useState(true)      // false until activity_people.sql has been run
  const [showHeat, setShowHeat] = useState(true)            // colour hotspots on the map by people seen
  const timer = useRef(null)

  const reload = useCallback(async () => {
    if (!uid) return
    try {
      if (!canView) {
        const r = await fetchAll(() => supabase.rpc('activity_risk_points').order('occurred_at', { ascending: false }))
        if (!r.error) { setLive(r.data); setStatus('ok') } else setStatus('error')
        return
      }
      // newer columns are optional: without them the register still loads (people_seen comes from activity_people.sql)
      let extra = ['people_seen', 'edited_at'], res, st = 'ok'
      for (;;) {
        res = await fetchAll(() => supabase.from(TABLE).select([COLS_FULL, ...extra].join(',')).order('occurred_at', { ascending: false }))
        const miss = res.error && extra.find(c => res.error.message.includes(c))
        if (!miss) break
        extra = extra.filter(c => c !== miss)
      }
      setPeopleReady(extra.includes('people_seen'))
      if (res.error && /column/i.test(res.error.message)) { res = await fetchAll(() => supabase.from(TABLE).select(COLS_BASIC).order('occurred_at', { ascending: false })); st = 'upgrade' }
      if (res.error) { setStatus(/does not exist|schema cache|relation/i.test(res.error.message) ? 'missing' : 'error'); return }
      setLive(res.data); setStatus(st)
      try { localStorage.setItem(LS_CACHE, JSON.stringify(res.data.slice(0, 3000))) } catch {}
      if (isManager && st === 'ok') {
        const p = await fetchAll(() => supabase.from('activity_private').select('sighting_id,reporter,company_no'))
        if (!p.error) setPriv(new Map(p.data.map(x => [x.sighting_id, x])))
      }
    } catch { setStatus('offline') }
  }, [uid, isManager, canView])
  useEffect(() => {
    if (!uid) return
    reload()
    const later = () => { clearTimeout(timer.current); timer.current = setTimeout(reload, 600) }
    const ch = supabase.channel('activity-live').on('postgres_changes', { event: '*', schema: 'public', table: TABLE }, later).subscribe()
    const vis = () => { if (document.visibilityState === 'visible') reload() }
    window.addEventListener('online', reload); document.addEventListener('visibilitychange', vis)
    return () => { supabase.removeChannel(ch); clearTimeout(timer.current); window.removeEventListener('online', reload); document.removeEventListener('visibilitychange', vis) }
  }, [uid, reload])

  // estate fields
  const fieldIdx = useMemo(() => {
    const m = new Map()
    ;(farms || []).forEach(f => (f.geojson?.features || []).forEach(ft => {
      const id = String(ft.properties?.ID ?? ft.properties?.id ?? '').trim()
      if (id) m.set(id, { farm: f.name, geom: ft.geometry })
    }))
    return m
  }, [farms])
  const fieldAt = useCallback((lat, lng) => {
    for (const [id, v] of fieldIdx) if (inGeom(lng, lat, v.geom)) return { field: id, farm: v.farm }
    return null
  }, [fieldIdx])
  const fieldCentre = useCallback(id => { const v = fieldIdx.get(String(id).trim()); return v ? bboxCentre(v.geom) : null }, [fieldIdx])
  const gazetteer = useMemo(() => {                       // a place that once had good GPS gives its position to later reports
    const g = new Map()
    live.forEach(r => { if (r.place && onEstate(r.latitude, r.longitude)) g.set(placeKeyOf(r.place), { lat: r.latitude, lng: r.longitude }) })
    return g
  }, [live])
  const placeIndex = useMemo(() => buildPlaceIndex({ fieldIdx, farms, features, featureDefs, getProp, villages, routes }),
    [fieldIdx, farms, features, featureDefs, getProp, villages, routes])
  const resolve = useMemo(() => buildResolver({ fieldIdx, index: placeIndex, gazetteer }), [fieldIdx, placeIndex, gazetteer])

  // ── database rows → records ──
  const allRecords = useMemo(() => {
    const out = live.map(r => {
      const at = Date.parse(r.occurred_at), timeKnown = r.time_known !== false
      const place = String(r.place || r.field || '').trim()
      const loc = resolve(place, r.latitude, r.longitude)
      const by = canonBy(r.activity_type), item = cleanItem(r.item || r.activity_type)
      const p = priv.get(r.id)
      return {
        key: 'L' + r.id, id: r.id, source: r.source || 'app', sourceRef: r.source_ref, at, timeKnown,
        dayNight: !timeKnown ? 'Unknown' : r.day_night === 'Day' || r.day_night === 'Night' ? r.day_night : isNightHour(hourOf(at)) ? 'Night' : 'Day',
        place, placeKey: placeKeyOf(place) || '(not stated)', loc, lat: loc?.lat ?? null, lng: loc?.lng ?? null,
        badCoords: (r.latitude || r.longitude) && !onEstate(r.latitude, r.longitude),
        field: loc?.field || r.field || (/^\d{4,}$/.test(place) ? place : ''), farm: loc?.farm || r.farm || '',
        placeLabel: loc?.kind === 'field' || loc?.kind === 'block' ? loc.label : (place || 'Place not stated'),
        item, by, byDetail: r.by_detail || '', type: by, rawType: r.activity_type, count: r.head_count || 1, people: r.people_seen > 0 ? r.people_seen : null,
        qty: num(r.quantity), unit: r.unit || '', caneKg: num(r.cane_kg), ...(acts => ({ actions: acts, mainAction: acts[0], action: acts.join(' + ') }))(splitActions(r.action)), arrests: r.arrests || 0,
        successes: r.successes || '', comments: r.notes || '', area: r.area_summary || '', unitBU: r.business_unit || 'Not stated',
        category: r.asset_type || 'Not stated', reporter: p?.reporter || '', companyNo: p?.company_no || '', method: r.location_method,
        voided: !!r.voided_at, voidReason: r.void_reason || '', voidedAt: r.voided_at ? Date.parse(r.voided_at) : null,
        editedAt: r.edited_at ? Date.parse(r.edited_at) : null, raw: r,
      }
    })
    const groups = new Map()                             // fan out records sharing one spot so each stays tappable
    out.forEach(r => { if (r.lat == null) return; const k = r.lat.toFixed(5) + ',' + r.lng.toFixed(5); (groups.get(k) || groups.set(k, []).get(k)).push(r) })
    groups.forEach(list => list.forEach((r, i) => {
      if (!i) return
      const ang = i * 2.39996, d = 14 * Math.sqrt(i)
      r.lat += d * Math.sin(ang) / 110574; r.lng += d * Math.cos(ang) / (111320 * Math.cos(r.lat * Math.PI / 180))
    }))
    return out.sort((x, y) => (y.at || 0) - (x.at || 0))
  }, [live, priv, resolve])
  const records = useMemo(() => allRecords.filter(r => !r.voided), [allRecords])           // what charts, buffer and risk use

  const f = filters[view]
  const winDays = DAILY_WINDOWS.find(x => x[0] === filters.daily.win)?.[2] || 1
  const inDaily = useCallback(r => r.at >= Date.now() - winDays * DAY, [winDays])
  const months = useMemo(() => countBy(records, r => monthKey(r.at)).sort((x, y) => y.label.localeCompare(x.label)), [records])
  const viewRecs = useMemo(() => {
    const pool = view === 'general' && showVoided && isAdmin ? allRecords : records
    return view === 'daily' ? pool.filter(inDaily) : pool.filter(r => filters.general.month === 'all' || monthKey(r.at) === filters.general.month)
  }, [view, records, allRecords, showVoided, isAdmin, inDaily, filters.general.month])
  const base = useMemo(() => viewRecs.filter(r => (f.dn === 'All' || r.dayNight === f.dn) && (!f.by || r.by === f.by)
    && (!f.action?.length || r.actions.some(x => f.action.includes(x))) && (!f.item || r.item === f.item)), [viewRecs, f])
  const filtered = useMemo(() => f.place ? base.filter(r => r.placeKey === f.place) : base, [base, f.place])
  const forActions = useMemo(() => viewRecs.filter(r => !r.voided && (f.dn === 'All' || r.dayNight === f.dn) && (!f.by || r.by === f.by)
    && (!f.item || r.item === f.item) && (!f.place || r.placeKey === f.place)), [viewRecs, f])
  const places = useMemo(() => {
    const m = new Map()
    base.forEach(r => {
      const p = m.get(r.placeKey) || { key: r.placeKey, place: r.place || 'Place not stated', label: r.placeLabel, loc: r.loc, n: 0, night: 0, arrests: 0, last: 0, recs: [] }
      p.n++; if (r.dayNight === 'Night') p.night++; p.arrests += r.arrests; p.last = Math.max(p.last, r.at || 0); p.recs.push(r); m.set(r.placeKey, p)
    })
    return [...m.values()].sort((x, y) => y.n - x.n || y.last - x.last)
  }, [base])

  const hotspots = useMemo(() => buildHotspots(filtered, fieldIdx), [filtered, fieldIdx])
  const selectHot = useCallback(key => setSel(s => key ? { kind: 'hot', key, n: (s?.n || 0) + 1 } : null), [])

  const filteredRef = useRef(filtered); filteredRef.current = filtered
  const setView = v => { setViewRaw(v); setSel(null) }
  const setFilter = (k, v) => setFilters(s => ({ ...s, [view]: { ...s[view], [k]: v } }))
  const toggleFilter = (k, v) => k === 'action'
    ? setFilter('action', (f.action || []).includes(v) ? f.action.filter(x => x !== v) : [...(f.action || []), v])   // several actions at once
    : setFilter(k, f[k] === v ? null : v)
  const resetFilters = () => { setFilters(s => ({ ...s, [view]: { ...DEFAULT_FILTERS[view], win: s[view].win } })); setSel(null) }
  const select = useCallback(r => {
    if (!filteredRef.current.some(x => x.key === r.key)) {                          // not visible here → open it in the full register
      setViewRaw('general'); setFilters(s => ({ ...s, general: DEFAULT_FILTERS.general }))
    }
    setSel(s => ({ kind: 'rec', key: r.key, n: (s?.n || 0) + 1 }))
  }, [])
  const selectPlace = useCallback(key => {
    setFilters(s => ({ ...s, [view]: { ...s[view], place: key } }))
    setSel(s => key ? { kind: 'place', place: key, n: (s?.n || 0) + 1 } : null)
  }, [view])
  const clearSel = () => setSel(null)
  useEffect(() => { if (sel?.kind === 'rec' && !filtered.some(r => r.key === sel.key)) setSel(null) }, [filtered, sel])

  // same item at the same place within an hour → probably the same incident
  const findSimilar = useCallback((item, placeKey, at, exceptRef, exceptId) => records.find(r =>
    norm(r.item) === norm(item) && r.placeKey === placeKey && Math.abs(r.at - at) <= 3600e3 && (!exceptRef || r.sourceRef !== exceptRef)
    && (exceptId == null || r.id !== exceptId)), [records])

  // ── admin actions ──
  const errText = e => /row-level|permission/i.test(e.message) ? 'Only the administrator can change the register.'
    : /could not find the .* column|column .* does not exist|schema cache/i.test(e.message) ? 'Run activity_register.sql in Supabase first.'
    : /null value in column "?(\w+)/i.test(e.message) ? `Missing value: ${e.message.match(/null value in column "?(\w+)/i)[1].replace(/_/g, ' ')}. Fill it in and save again.`
    : /people_seen/i.test(e.message) ? 'Run activity_people.sql in Supabase to save people seen.'
    : /need_place/.test(e.message) ? 'Intruders need a field or place.' : /has_location/.test(e.message) ? 'Give a place or a location.'
    : /violates check constraint/i.test(e.message) ? `A value is not allowed (${(e.message.match(/constraint "?([\w]+)/i) || [])[1] || 'check'}). Check the form and save again.`
    : e.message
  const add = async (rec, p) => {
    const { data, error } = await supabase.from(TABLE).insert({ ...rec, source: 'app' }).select('id').single()
    if (error) return errText(error)
    if (p && (p.reporter || p.company_no)) await supabase.from('activity_private').upsert({ sighting_id: data.id, ...p })
    reload(); return null
  }
  // correct a report (managers only; the database logs what changed, see activity_edit.sql)
  const update = async (id, rec, p, hadPriv) => {
    const { error } = await supabase.from(TABLE).update(rec).eq('id', id)
    if (error) return errText(error)
    if (p && (p.reporter || p.company_no || hadPriv)) await supabase.from('activity_private').upsert({ sighting_id: id, ...p }, { onConflict: 'sighting_id' })
    reload(); return null
  }
  const history = async id => {
    const { data, error } = await supabase.from('activity_edits').select('edited_at,before,after').eq('sighting_id', id).order('edited_at', { ascending: false }).limit(20)
    return error ? { error: /does not exist|schema cache|relation/i.test(error.message) ? 'Run activity_edit.sql in Supabase to keep a change log.' : error.message } : { data }
  }
  const voidRec = async (id, reason) => {
    const { error } = await supabase.from(TABLE).update({ voided_at: new Date().toISOString(), void_reason: reason, voided_by: uid }).eq('id', id)
    if (error) return errText(error)
    reload(); return null
  }
  const restore = async id => {
    const { error } = await supabase.from(TABLE).update({ voided_at: null, void_reason: null, voided_by: null }).eq('id', id)
    if (error) return errText(error)
    reload(); return null
  }
  // preview a CSV before importing
  const planImport = useCallback(text => {
    const res = csvToRows(text); if (res.error) return res
    const refs = new Set(allRecords.map(r => r.sourceRef).filter(Boolean))
    const unknown = new Map()
    res.rows.forEach(x => {
      if (x.status === 'error') return
      if (refs.has(x.rec.source_ref)) { x.status = 'exists'; return }
      const sim = findSimilar(x.rec.item, x.placeKey, x.at, x.rec.source_ref)
      x.status = sim ? 'similar' : 'new'; if (sim) x.similar = sim
      if (!x.rec.latitude && !resolve(x.rec.place)) unknown.set(x.rec.place, (unknown.get(x.rec.place) || 0) + 1)
    })
    const c = s => res.rows.filter(x => x.status === s).length
    return { ...res, counts: { new: c('new'), exists: c('exists'), similar: c('similar'), error: c('error') },
      unknownPlaces: [...unknown].sort((x, y) => y[1] - x[1]), warnings: res.rows.filter(x => x.status !== 'error' && x.issues.length) }
  }, [allRecords, findSimilar, resolve])
  const runImport = async (rows, onProgress) => {
    let inserted = 0
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200)
      const { data, error } = await supabase.from(TABLE).upsert(chunk.map(x => x.rec), { onConflict: 'source_ref', ignoreDuplicates: true }).select('id,source_ref')
      if (error) { reload(); return { inserted, error: errText(error) } }
      inserted += data.length
      const byRef = new Map(chunk.map(x => [x.rec.source_ref, x.priv]))
      const p = data.map(d => ({ sighting_id: d.id, ...byRef.get(d.source_ref) })).filter(x => x.reporter || x.company_no)
      if (p.length) await supabase.from('activity_private').upsert(p, { onConflict: 'sighting_id' })
      onProgress?.(Math.min(rows.length, i + 200) / rows.length)
    }
    reload(); return { inserted }
  }
  const pick = latlng => { setDraft({ lat: latlng.lat, lng: latlng.lng, method: 'map' }); setPicking(false) }

  const quality = useMemo(() => ({
    unplaced: viewRecs.filter(r => r.lat == null).length, badCoords: viewRecs.filter(r => r.badCoords).length,
    noTime: viewRecs.filter(r => !r.timeKnown).length, total: viewRecs.length,
    voided: allRecords.length - records.length,
  }), [viewRecs, allRecords, records])

  return {
    isAdmin, isManager, status, records, allRecords, viewRecs, filtered, forActions, base, places, months, quality, view, setView,
    filters: f, setFilter, toggleFilter, resetFilters, showVoided, setShowVoided, sel, select, selectPlace, clearSel,
    fieldIdx, fieldAt, fieldCentre, resolve, placeIndex, findSimilar, picking, setPicking, pick, draft, setDraft,
    add, update, history, voidRec, restore, planImport, runImport, reload, enabled, latest: records[0] || null,
    hotspots, selectHot, showHeat, setShowHeat, peopleReady,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CHARTS
// ─────────────────────────────────────────────────────────────────────────────
const niceMax = v => { if (v <= 5) return 5; const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p }
const Empty = ({ children }) => <div style={{ fontSize: 11, color: MUTED, padding: '6px 0' }}>{children}</div>

function Donut({ rows, colorOf, center = 'TOTAL', onPick, active }) {
  const on = Array.isArray(active) ? active : active ? [active] : []
  const isOn = l => on.includes(l), dimmed = l => on.length > 0 && !isOn(l)
  const total = rows.reduce((s, r) => s + r.n, 0)
  if (!total) return <Empty>Nothing to show.</Empty>
  const R = 44, C = 2 * Math.PI * R
  let acc = 0
  const col = (r, i) => colorOf?.(r.label) || PALETTE[i % PALETTE.length]
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
      <svg viewBox="0 0 120 120" width={118} height={118} style={{ flexShrink: 0 }} role="img" aria-label="Doughnut chart">
        <circle cx="60" cy="60" r={R} fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="16" />
        {rows.map((r, i) => { const len = r.n / total * C, off = acc; acc += len
          return <circle key={r.label} cx="60" cy="60" r={R} fill="none" stroke={col(r, i)} strokeWidth={isOn(r.label) ? 20 : 16}
            opacity={dimmed(r.label) ? 0.35 : 1}
            strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 60 60)"
            style={{ cursor: onPick ? 'pointer' : 'default' }} onClick={() => onPick?.(r.label)}><title>{`${r.label}: ${r.n} (${pct(r.n, total)}%)`}</title></circle> })}
        <text x="60" y="58" textAnchor="middle" fill="#fff" fontSize="20" fontWeight="700">{total}</text>
        <text x="60" y="72" textAnchor="middle" fill={MUTED} fontSize="8" letterSpacing="1">{center}</text>
      </svg>
      <div style={{ flex: 1, minWidth: 0 }}>
        {rows.map((r, i) => (
          <div key={r.label} onClick={() => onPick?.(r.label)} role="button" tabIndex={0} onKeyDown={e => e.key === 'Enter' && onPick?.(r.label)}
            aria-pressed={onPick ? isOn(r.label) : undefined}
            style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 4px', margin: '0 -4px', borderRadius: 4, cursor: onPick ? 'pointer' : 'default',
                     opacity: dimmed(r.label) ? 0.4 : 1, background: isOn(r.label) ? 'rgba(255,255,255,0.07)' : 'transparent' }}>
            {onPick && <span aria-hidden style={{ width: 12, height: 12, borderRadius: 3, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, color: '#0b1626', fontWeight: 900,
              border: `1.5px solid ${col(r, i)}`, background: isOn(r.label) ? col(r, i) : 'transparent' }}>{isOn(r.label) ? '✓' : ''}</span>}
            <span style={{ width: 9, height: 9, borderRadius: 2, background: col(r, i), flexShrink: 0 }} />
            <span style={{ flex: 1, fontSize: 11, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.label}</span>
            <span style={{ fontSize: 10.5, color: MUTED, fontFamily: 'DM Mono,monospace' }}>{r.n}</span>
            <span style={{ fontSize: 10.5, color: TEXT, fontFamily: 'DM Mono,monospace', width: 34, textAlign: 'right' }}>{pct(r.n, total)}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function HBars({ rows, colorOf, color = BLUE, onPick, active, limit = 8, fmt = v => v }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return <Empty>Nothing to show.</Empty>
  const shown = all ? rows : rows.slice(0, limit), max = Math.max(...rows.map(r => r.n), 1)
  return (<>
    {shown.map((r, i) => { const c = colorOf?.(r.label) || color
      return (
        <div key={r.label} role={onPick ? 'button' : undefined} tabIndex={onPick ? 0 : undefined} onClick={() => onPick?.(r.label)}
          onKeyDown={e => e.key === 'Enter' && onPick?.(r.label)}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 4px', margin: '0 -4px', borderRadius: 5, cursor: onPick ? 'pointer' : 'default',
                   background: active === r.label ? 'rgba(255,255,255,0.08)' : 'transparent', opacity: active && active !== r.label ? 0.45 : 1 }}>
          <span style={{ width: 96, fontSize: 10.5, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0 }} title={r.label}>{r.label}</span>
          <div style={{ flex: 1, height: 7, background: 'rgba(255,255,255,0.06)', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{ width: `${r.n / max * 100}%`, height: '100%', background: c, borderRadius: 4 }} />
          </div>
          <span style={{ fontSize: 10.5, fontWeight: 700, color: c, fontFamily: 'DM Mono,monospace', minWidth: 30, textAlign: 'right' }}>{fmt(r.n)}</span>
        </div>
      ) })}
    {rows.length > limit && (
      <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all}
        style={{ marginTop: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 10.5, color: '#5ba4ff', fontFamily: 'inherit' }}>
        {all ? 'Show top ' + limit + ' only' : `Show all ${rows.length} (${rows.length - limit} more)`}
      </button>
    )}
  </>)
}

// Stacked bars per day (or week when the span is long)
function TrendChart({ recs, cats, keyOf }) {
  const dated = recs.filter(r => r.at)
  if (!dated.length) return <Empty>No dated records.</Empty>
  const day0 = t => { const x = new Date(t); x.setHours(0, 0, 0, 0); return x.getTime() }
  const min = day0(Math.min(...dated.map(r => r.at))), max = day0(Math.max(...dated.map(r => r.at)))
  const span = Math.round((max - min) / DAY) + 1, step = span > 45 ? 7 : 1
  const n = Math.min(60, Math.ceil(span / step))
  const buckets = Array.from({ length: n }, (_, i) => ({ t: min + i * step * DAY, by: {} }))
  dated.forEach(r => { const i = Math.min(n - 1, Math.floor((day0(r.at) - min) / (step * DAY))); const k = keyOf(r); buckets[i].by[k] = (buckets[i].by[k] || 0) + 1 })
  const totals = buckets.map(b => Object.values(b.by).reduce((s, v) => s + v, 0))
  const top = niceMax(Math.max(1, ...totals))
  const W = 320, H = 140, L0 = 24, R0 = 4, T0 = 8, B0 = 20, iw = W - L0 - R0, ih = H - T0 - B0
  const bw = iw / n, gap = Math.min(3, bw * 0.25), every = Math.ceil(n / 6)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Records per ${step === 1 ? 'day' : 'week'}`}>
      {[0, 0.5, 1].map(fr => { const y = T0 + ih - fr * ih; return (
        <g key={fr}><line x1={L0} x2={W - R0} y1={y} y2={y} stroke={GRID} />
          <text x={L0 - 4} y={y + 3} fill={MUTED} fontSize="8.5" textAnchor="end">{Math.round(top * fr)}</text></g>) })}
      {buckets.map((b, i) => {
        let y = T0 + ih; const x = L0 + i * bw + gap / 2, w = Math.max(1, bw - gap)
        return (
          <g key={b.t}>
            <title>{`${fmtD(b.t)}${step > 1 ? ' (week)' : ''}: ${totals[i]}\n` + cats.filter(c => b.by[c.key]).map(c => `${c.key}: ${b.by[c.key]}`).join('\n')}</title>
            {cats.map(c => { const v = b.by[c.key] || 0; if (!v) return null; const h = v / top * ih; y -= h
              return <rect key={c.key} x={x} y={y} width={w} height={h} fill={c.color} rx={w > 6 ? 1.5 : 0} /> })}
            {i % every === 0 && <text x={x + w / 2} y={H - 6} fill={MUTED} fontSize="8.5" textAnchor="middle">{fmtD(b.t)}</text>}
          </g>
        )
      })}
    </svg>
  )
}

function HourChart({ recs }) {
  const dated = recs.filter(r => r.at && r.timeKnown !== false)
  if (!dated.length) return <Empty>No times recorded.</Empty>
  const hrs = Array(24).fill(0); dated.forEach(r => hrs[hourOf(r.at)]++)
  const top = niceMax(Math.max(1, ...hrs))
  const W = 320, H = 116, L0 = 22, R0 = 4, T0 = 8, B0 = 18, iw = W - L0 - R0, ih = H - T0 - B0, bw = iw / 24
  const peak = hrs.indexOf(Math.max(...hrs))
  return (<>
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Records by hour of day">
      <rect x={L0} y={T0} width={6 * bw} height={ih} fill="rgba(110,123,255,0.08)" />
      <rect x={L0 + 18 * bw} y={T0} width={6 * bw} height={ih} fill="rgba(110,123,255,0.08)" />
      {[0, 0.5, 1].map(fr => { const y = T0 + ih - fr * ih; return (
        <g key={fr}><line x1={L0} x2={W - R0} y1={y} y2={y} stroke={GRID} />
          <text x={L0 - 4} y={y + 3} fill={MUTED} fontSize="8.5" textAnchor="end">{Math.round(top * fr)}</text></g>) })}
      {hrs.map((v, h) => { const bh = v / top * ih
        return <rect key={h} x={L0 + h * bw + 1} y={T0 + ih - bh} width={bw - 2} height={bh} rx="1.5" fill={isNightHour(h) ? NIGHT_C : DAY_C} opacity={h === peak ? 1 : 0.8}>
          <title>{`${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59: ${v}`}</title></rect> })}
      {[0, 6, 12, 18, 23].map(h => <text key={h} x={L0 + h * bw + bw / 2} y={H - 4} fill={MUTED} fontSize="8.5" textAnchor="middle">{String(h).padStart(2, '0')}h</text>)}
    </svg>
    <div style={{ display: 'flex', gap: 12, fontSize: 10, color: MUTED, marginTop: 2 }}>
      <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: DAY_C, marginRight: 5 }} />Day 06–18</span>
      <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: NIGHT_C, marginRight: 5 }} />Night 18–06</span>
      <span style={{ marginLeft: 'auto' }}>Peak <b style={{ color: TEXT }}>{String(peak).padStart(2, '0')}:00</b></span>
    </div>
  </>)
}

const Kpi = ({ label, value, color = TEXT, sub }) => (
  <div style={{ flex: 1, minWidth: 0, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 8, padding: '8px 9px' }}>
    <div style={{ fontSize: 8.5, letterSpacing: 1.1, color: MUTED, textTransform: 'uppercase', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
    <div style={{ fontSize: 17, fontWeight: 700, color, fontFamily: 'DM Mono,monospace', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</div>
    {sub && <div style={{ fontSize: 9, color: MUTED, marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</div>}
  </div>
)
const Card = ({ title, right, children, style }) => (
  <div className="card" style={style}>
    {title && <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{title}</span>{right && <span style={{ letterSpacing: 0, textTransform: 'none' }}>{right}</span>}</div>}
    {children}
  </div>
)
const Insights = ({ lines }) => !lines.length ? null : (
  <Card title="Key findings">
    {lines.map((l, i) => (
      <div key={i} style={{ display: 'flex', gap: 8, fontSize: 11, color: TEXT, lineHeight: 1.55, padding: '3px 0' }}>
        <span style={{ width: 5, height: 5, borderRadius: '50%', background: '#5ba4ff', marginTop: 6, flexShrink: 0 }} /><span>{l}</span>
      </div>
    ))}
  </Card>
)

// ─────────────────────────────────────────────────────────────────────────────
// SEARCHABLE DROPDOWN (places and records share it)
// ─────────────────────────────────────────────────────────────────────────────
function Dropdown({ items, value, placeholder, onPick, render, searchText, searchHint }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const box = useRef(null), listRef = useRef(null)
  const cur = items.find(x => x.key === value)
  const t = q.trim().toLowerCase()
  const shown = useMemo(() => (t ? items.filter(x => searchText(x).toLowerCase().includes(t)) : items).slice(0, 300), [items, t, searchText])
  useEffect(() => {
    if (!open) return
    const off = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', off); return () => document.removeEventListener('pointerdown', off)
  }, [open])
  useEffect(() => { setHi(0) }, [t, open])
  useEffect(() => { listRef.current?.children[hi]?.scrollIntoView?.({ block: 'nearest' }) }, [hi])
  const choose = x => { onPick(x); setOpen(false); setQ('') }
  const onKey = e => {
    if (e.key === 'Escape') setOpen(false)
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) setOpen(true); else setHi(h => Math.min(shown.length - 1, h + 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)) }
    if (e.key === 'Enter' && open && shown[hi]) { e.preventDefault(); choose(shown[hi]) }
  }
  return (
    <div ref={box} style={{ position: 'relative' }} onKeyDown={onKey}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-haspopup="listbox" aria-expanded={open}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '8px 10px', borderRadius: 7, cursor: 'pointer', textAlign: 'left',
                 fontFamily: 'inherit', background: '#0b1729', border: `1px solid ${open ? 'rgba(33,118,255,0.6)' : 'rgba(33,118,255,0.22)'}` }}>
        <span style={{ flex: 1, minWidth: 0 }}>{cur ? render(cur, true) : <span style={{ fontSize: 11.5, color: MUTED }}>{placeholder}</span>}</span>
        <svg width={12} height={12} viewBox="0 0 12 12" style={{ flexShrink: 0, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>
          <path d="M2 4l4 4 4-4" fill="none" stroke="#5ba4ff" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="fade-up" style={{ position: 'absolute', left: 0, right: 0, top: 'calc(100% + 4px)', zIndex: 30, background: 'rgba(8,16,32,0.99)',
                                          border: '1px solid rgba(33,118,255,0.4)', borderRadius: 8, boxShadow: '0 12px 32px rgba(0,0,0,0.6)', overflow: 'hidden' }}>
          <div style={{ padding: 6, borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={searchHint} aria-label="Search"
              style={{ width: '100%', boxSizing: 'border-box', height: 30, padding: '0 9px', borderRadius: 5, fontSize: 11.5, fontFamily: 'inherit',
                       background: '#0b1729', border: '1px solid rgba(33,118,255,0.22)', color: TEXT, outline: 'none' }} />
          </div>
          <div ref={listRef} role="listbox" style={{ maxHeight: 270, overflowY: 'auto', overscrollBehavior: 'contain' }}>
            {!shown.length && <div style={{ fontSize: 11, color: MUTED, padding: '10px 12px' }}>No match.</div>}
            {shown.map((x, i) => (
              <div key={x.key} role="option" aria-selected={x.key === value} onClick={() => choose(x)} onMouseEnter={() => setHi(i)}
                style={{ padding: '7px 10px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.04)',
                         background: i === hi ? 'rgba(33,118,255,0.14)' : x.key === value ? 'rgba(255,255,255,0.06)' : 'transparent' }}>
                {render(x, false, i)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

const LOC_BADGE = { coords: ['GPS', GREEN], field: ['Field', '#5ba4ff'], block: ['Block', '#5ba4ff'], feature: ['Feature', '#ff9f1c'],
  village: ['Village', '#3af7ee'], gazetteer: ['GPS', GREEN], farm: ['Farm', '#59c26b'], route: ['Route', '#e63946'] }
const LocBadge = ({ loc }) => { const [t, c] = !loc ? ['Not on map', 'rgba(255,255,255,0.3)'] : LOC_BADGE[loc.kind] && loc.kind !== 'feature' ? LOC_BADGE[loc.kind] : [loc.layer || 'Map', loc.color || MUTED]
  return <span style={{ fontSize: 8.5, letterSpacing: 0.5, color: c, border: `1px solid ${c}55`, borderRadius: 3, padding: '0 4px', whiteSpace: 'nowrap' }}>{t}</span> }

function PlacePicker({ a }) {
  const items = a.places
  return (
    <Dropdown items={items} value={a.filters.place} placeholder={`Choose a place (${items.length}), most incidents first`}
      searchHint="Search field, block, compound, village…" searchText={p => `${p.place} ${p.label}`}
      onPick={p => a.selectPlace(p.key)}
      render={(p, closed, i) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!closed && <span style={{ width: 18, fontSize: 10, color: MUTED, textAlign: 'right', fontFamily: 'DM Mono,monospace' }}>{i + 1}</span>}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11.5, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.place}</div>
            <div style={{ fontSize: 9.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {p.loc ? p.loc.label : 'Not matched to the map'} · {p.night} at night
            </div>
          </div>
          <LocBadge loc={p.loc} />
          <span style={{ fontSize: 12, fontWeight: 700, color: RED, fontFamily: 'DM Mono,monospace', minWidth: 22, textAlign: 'right' }}>{p.n}</span>
        </div>
      )} />
  )
}


function RecordPicker({ a, recs, colorOf }) {
  const selKey = a.sel?.kind === 'rec' ? a.sel.key : null
  return (
    <Dropdown items={recs} value={selKey} placeholder={`Choose a record (${recs.length})`}
      searchHint="Search item, place, action, date…"
      searchText={r => `${r.item} ${r.place} ${r.action} ${r.by} ${r.dayNight} ${fmtDT(r.at)}`}
      onPick={r => a.select(r)}
      render={r => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, opacity: r.voided ? 0.5 : 1 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.voided ? '#5b6270' : colorOf(r), flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11.5, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: r.voided ? 'line-through' : 'none' }}>{r.item} · {r.place || 'place not stated'}</div>
            <div style={{ fontSize: 9.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {fmtDT(r.at)}{r.timeKnown ? '' : ' (time unknown)'} · {r.dayNight} · {a.view === 'general' ? r.by : r.action}{r.voided ? ' · VOID' : ''}
            </div>
          </div>
          <LocBadge loc={r.loc} />
        </div>
      )} />
  )
}

// What a correction changed, in plain words: "Place: 1405 → Dam 66"
const EDIT_LABEL = { item: 'Item', place: 'Place', action: 'Actions', arrests: 'Arrests', quantity: 'Quantity', unit: 'Unit', cane_kg: 'Cane (kg)',
  occurred_at: 'Date and time', activity_type: 'By', notes: 'Comments', latitude: 'Latitude', longitude: 'Longitude', business_unit: 'Business unit',
  area_summary: 'Area', asset_type: 'Asset type', successes: 'Successes', time_known: 'Time recorded', people_seen: 'People seen' }
const editVal = (k, v) => v == null || v === '' ? '(empty)' : k === 'occurred_at' ? fmtDT(Date.parse(v)) : k === 'time_known' ? (v ? 'yes' : 'no') : String(v)
function ChangeLog({ a, id }) {
  const [st, setSt] = useState({ busy: true })
  useEffect(() => { let live = true; a.history(id).then(r => live && setSt(r)); return () => { live = false } }, [id])
  if (st.busy) return <div style={{ fontSize: 10, color: MUTED, marginTop: 6 }}>Loading changes…</div>
  if (st.error) return <div style={{ fontSize: 10, color: '#f5a524', marginTop: 6 }}>{st.error}</div>
  if (!st.data?.length) return <div style={{ fontSize: 10, color: MUTED, marginTop: 6 }}>No corrections recorded.</div>
  return (
    <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
      {st.data.map((h, i) => {
        const keys = Object.keys(h.after || {}).filter(k => EDIT_LABEL[k])
        return (
          <div key={i} style={{ fontSize: 10, lineHeight: 1.6, marginBottom: 5 }}>
            <div style={{ color: '#f5a524', fontWeight: 600 }}>Corrected {fmtDT(Date.parse(h.edited_at))}</div>
            {keys.length ? keys.map(k => (
              <div key={k} style={{ color: TEXT }}><span style={{ color: MUTED }}>{EDIT_LABEL[k]}: </span>
                <span style={{ textDecoration: 'line-through', opacity: 0.6 }}>{editVal(k, h.before?.[k])}</span> → {editVal(k, h.after[k])}</div>))
              : <div style={{ color: MUTED }}>Location details updated</div>}
          </div>)
      })}
    </div>)
}

// Every detail of the chosen record (the map pop-up only shows a few)
function RecordCard({ a, r, showToast }) {
  const [editing, setEditing] = useState(false)
  const [showLog, setShowLog] = useState(false)
  useEffect(() => { setEditing(false); setShowLog(false) }, [r.key])
  if (editing) return <LogForm a={a} showToast={showToast} edit={r} onDone={() => setEditing(false)} />
  const rows = [
    ['Date and time', r.timeKnown ? fmtDT(r.at) : `${fmtD(r.at)} ${new Date(r.at).getFullYear()} (time not recorded)`], ['Day / night', r.dayNight],
    ['Place', r.place || '—'], ['Located as', r.loc ? r.loc.label : 'Not on the map'],
    ['Item / activity', r.item], ['By', r.byDetail && r.by === 'Others' ? `Others (${r.byDetail})` : r.by],
    ['People seen', r.people ? groupWord(r.people, r.by) : 'Not recorded'],
    ['Quantity', r.qty ? `${r.qty} ${r.unit}`.trim() : ''], ['Cane', r.caneKg ? kg(r.caneKg) : ''],
    [r.actions.length > 1 ? 'Actions' : 'Action', r.action], ['Arrests', String(r.arrests)], ['Successes', r.successes],
    ['Asset type', r.category !== 'Not stated' ? r.category : ''], ['Area / unit', [r.area, r.unitBU !== 'Not stated' ? r.unitBU : ''].filter(Boolean).join(' · ')],
    ['Reported by', r.reporter ? `${r.reporter}${r.companyNo ? ` (Co. No. ${r.companyNo})` : ''}` : ''],
    ['Source', r.source === 'app' ? 'Entered in the app' : 'Imported from CSV'],
    ['Last corrected', r.editedAt ? fmtDT(r.editedAt) : ''],
  ].filter(([, v]) => v !== '' && v != null)
  const doVoid = async () => {
    const reason = window.prompt(`Void this record?\n${r.item} · ${r.place} · ${fmtDT(r.at)}\n\nIt stays in the register for the audit trail but is left out of all charts and the map. Reason:`)
    if (reason == null) return
    if (!reason.trim()) return showToast?.('A reason is needed to void a record')
    const e = await a.voidRec(r.id, reason.trim().slice(0, 300)); showToast?.(e ? `Could not void: ${e}` : 'Record voided')
  }
  const doRestore = async () => { const e = await a.restore(r.id); showToast?.(e ? `Could not restore: ${e}` : 'Record restored') }
  const c = r.voided ? '#5b6270' : a.view === 'general' ? byColor(r.by) : actColor(r.mainAction)
  return (
    <div className="fade-up" style={{ marginTop: 8, padding: '9px 10px', borderRadius: 7, background: 'rgba(255,255,255,0.04)', borderLeft: `3px solid ${c}` }}>
      {r.voided && <div style={{ fontSize: 10.5, color: '#f5a524', marginBottom: 6 }}>VOID since {fmtDT(r.voidedAt)}: {r.voidReason}</div>}
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', gap: 10, fontSize: 10.5, lineHeight: 1.7 }}>
          <span style={{ color: MUTED, width: 92, flexShrink: 0 }}>{k}</span><span style={{ color: TEXT, flex: 1, wordBreak: 'break-word' }}>{v}</span>
        </div>
      ))}
      {r.comments && <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.7)', lineHeight: 1.6, marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.06)' }}>{r.comments}</div>}
      {showLog && <ChangeLog a={a} id={r.id} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 7 }}>
        {r.lat != null ? <span className="chip on-blue" onClick={() => a.select(r)}>Show on map</span>
          : <span style={{ fontSize: 10, color: MUTED, marginRight: 8 }}>This place is not on the map yet</span>}
        <span className="chip" onClick={a.clearSel}>Clear</span>
        {a.isAdmin && !r.voided && <span className="chip on-amber" onClick={() => setEditing(true)}>Edit</span>}
        {a.isAdmin && r.editedAt && <span className="chip" onClick={() => setShowLog(v => !v)}>{showLog ? 'Hide changes' : 'Show changes'}</span>}
        {a.isAdmin && !r.voided && <span className="chip on-red" onClick={doVoid}>Void</span>}
        {a.isAdmin && r.voided && <span className="chip on-amber" onClick={doRestore}>Restore</span>}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN: add one report (lands in Daily, and in General straight away)
// ─────────────────────────────────────────────────────────────────────────────
const FIELD = { width: '100%', boxSizing: 'border-box', height: 36, padding: '0 10px', background: '#0b1729',
  border: '1px solid rgba(33,118,255,0.22)', borderRadius: 6, color: TEXT, fontSize: 12.5, fontFamily: 'inherit', outline: 'none', colorScheme: 'dark' }
const LBL = { fontSize: 9.5, color: MUTED, display: 'block', margin: '8px 0 3px' }
const localInput = ms => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16) }
const COMMON_ITEMS = ['Cane from fields', 'Trespassing', 'Tripods', 'Hosepipes', 'Sprinklers', 'Extensions', 'Sockets', 'Cable', 'Hydraulic Oil',
  'Iron sheets', 'Window glasses', 'Window frames', 'Doors', 'Security light', 'Fuel', 'Fish']
const mostCommon = (arr, fn) => countBy(arr, fn).filter(x => x.label && x.label !== 'Not stated')[0]?.label || ''

// Place box: type a field number or any name; suggestions come from every estate dataset
function PlaceSearch({ a, value, onChange, knownPlaces }) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const box = useRef(null)
  const t = normName(value)
  const pool = useMemo(() => {
    const seen = new Set(a.placeIndex.map(x => x.key))
    const earlier = knownPlaces.filter(p => !seen.has(normName(p))).map(p => ({ kind: 'earlier', layer: 'Used before', name: p, label: p, key: normName(p), color: '#8b97a8', core: coreName(p) }))
    return [...a.placeIndex, ...earlier]
  }, [a.placeIndex, knownPlaces])
  const shown = useMemo(() => {
    if (!t) return []
    const c = coreName(value)
    const tt = t.replace(/\s+/g, '')
    const score = x => { const n = normName(x.name), nt = n.replace(/\s+/g, '')
      return n === t || x.key === t || nt === tt ? 0 : n.startsWith(t) || nt.startsWith(tt) || (/^\d+$/.test(tt) && n.split(' ').includes(tt)) ? 1
        : x.key.includes(t) || nt.includes(tt) ? 2 : c.length >= 3 && x.core.includes(c) ? 3 : 9 }
    return pool.map(x => [x, score(x)]).filter(([, sc]) => sc < 9)
      .sort((x, y) => x[1] - y[1] || (x[0].kind === 'earlier') - (y[0].kind === 'earlier') || (x[0].kind === 'field') - (y[0].kind === 'field') || x[0].name.length - y[0].name.length).slice(0, 40).map(x => x[0])
  }, [pool, t, value])
  useEffect(() => { setHi(0) }, [t])
  useEffect(() => {
    if (!open) return
    const off = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', off); return () => document.removeEventListener('pointerdown', off)
  }, [open])
  const choose = x => { onChange(x.label); setOpen(false) }
  const onKey = e => {
    if (!open || !shown.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(shown.length - 1, h + 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)) }
    if (e.key === 'Enter') { e.preventDefault(); choose(shown[hi]) }
    if (e.key === 'Escape') setOpen(false)
  }
  const counts = useMemo(() => countBy(a.placeIndex, x => x.layer), [a.placeIndex])
  return (
    <div ref={box} style={{ position: 'relative' }}>
      <input id="du-place" style={FIELD} autoComplete="off" role="combobox" aria-expanded={open && shown.length > 0} aria-autocomplete="list"
        placeholder="Field no., Dam 66, Canal 12, pump, road, housing, village…" value={value}
        onChange={e => { onChange(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {open && shown.length > 0 && (
        <div role="listbox" className="fade-up" style={{ position: 'absolute', left: 0, right: 0, top: 'calc(100% + 4px)', zIndex: 40, maxHeight: 260, overflowY: 'auto',
                                                         overscrollBehavior: 'contain', background: 'rgba(8,16,32,0.99)', border: '1px solid rgba(33,118,255,0.4)', borderRadius: 8, boxShadow: '0 12px 32px rgba(0,0,0,0.6)' }}>
          {shown.map((x, i) => (
            <div key={x.kind + x.key} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onPointerDown={e => { e.preventDefault(); choose(x) }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.04)',
                       background: i === hi ? 'rgba(33,118,255,0.14)' : 'transparent' }}>
              <span className="theme-keep" style={{ width: 8, height: 8, borderRadius: x.kind === 'feature' || x.kind === 'village' ? '50%' : 2, background: x.color, flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11.5, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.kind === 'field' ? `Field ${x.name}` : x.name}</div>
                {x.sub && <div style={{ fontSize: 9.5, color: MUTED }}>{x.sub}</div>}
              </div>
              <span style={{ fontSize: 8.5, letterSpacing: 0.4, color: x.color, border: `1px solid ${x.color}66`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>{x.layer}</span>
            </div>
          ))}
        </div>
      )}
      {!value && counts.length > 0 && <div style={{ fontSize: 9, color: MUTED, marginTop: 3, lineHeight: 1.5 }}>
        Searches {counts.map(c => `${c.n} ${c.label === 'Theft route' ? 'routes' : c.label.toLowerCase() + (c.n > 1 && !/s$/.test(c.label) ? 's' : '')}`).join(', ')}</div>}
    </div>
  )
}

// edit = a record to correct (the form opens filled in); without it the form adds a new report
function LogForm({ a, fieldIndex, showToast, edit, onDone }) {
  const E = edit, ns = v => v && v !== 'Not stated' ? v : ''
  const startWhen = useMemo(() => localInput(E ? E.at : Date.now()), [])
  const [item, setItem]     = useState(E ? E.item : '')
  const [qty, setQty]       = useState(E?.qty ? String(E.qty) : '')
  const [unit, setUnit]     = useState(E ? E.unit : 'kg')
  const [actions, setActions] = useState(E ? E.actions : ['Theft'])     // one or more
  const [arrests, setArrests] = useState(E ? String(E.arrests) : '0')
  const [by, setBy]         = useState(E ? E.by : 'Intruders')
  const [people, setPeople] = useState(E?.people ? String(E.people) : '')
  const [when, setWhen]     = useState(startWhen)
  const [place, setPlace]   = useState(E ? E.place : '')
  const [method, setMethod] = useState('place')
  const [manual, setManual] = useState('')
  const [comments, setComments] = useState(E ? E.comments : '')
  const [more, setMore]     = useState(!!E)
  const [bu, setBu]         = useState(E ? ns(E.unitBU) : '')
  const [area, setArea]     = useState(E ? E.area : '')
  const [asset, setAsset]   = useState(E ? ns(E.category) : '')
  const [reporter, setReporter] = useState(E ? E.reporter : '')
  const [companyNo, setCompanyNo] = useState(E ? E.companyNo : '')
  const [touched, setTouched] = useState(E ? { bu: true, area: true, asset: true } : {})   // keep the saved values
  // a report with its own GPS point keeps it; closing the edit form clears it again
  useEffect(() => {
    if (!E) return
    if (E.loc?.kind === 'coords') a.setDraft({ lat: E.loc.lat, lng: E.loc.lng, method: E.method || 'manual' })
    return () => a.setDraft(null)
  }, [])
  const [gps, setGps]       = useState({ busy: false, acc: null })
  const [err, setErr]       = useState('')
  const [busy, setBusy]     = useState(false)
  const d = a.draft
  const inside = useMemo(() => d ? a.fieldAt(d.lat, d.lng) : null, [d, a.fieldAt])
  useEffect(() => { if (inside && !place) setPlace(inside.field) }, [inside])
  const items = useMemo(() => {                                    // one entry per item, in its most used spelling
    const best = new Map()
    countBy(a.records, r => r.item).forEach(x => { if (x.label !== 'Not stated') { const k = wordKey(x.label); if (!best.has(k)) best.set(k, x.label) } })
    COMMON_ITEMS.forEach(x => { const k = wordKey(x); if (!best.has(k)) best.set(k, x) })
    return [...best.values()].sort((x, y) => x.localeCompare(y))
  }, [a.records])
  const itemMatch = useMemo(() => item.trim().length >= 3 ? matchExisting(item, items) : {}, [item, items])
  const [itemNewOk, setItemNewOk] = useState('')                   // the new spelling the manager confirmed as new
  // actions: the standard ones, plus any added earlier (found in the register), plus any added in this form
  const [extraActs, setExtraActs] = useState([])
  const actionList = useMemo(() => {
    const seen = new Set(ACTIONS.map(x => x.key)), out = ACTIONS.map(x => x.key)
    ;[...countMulti(a.records, r => r.actions).map(x => x.label), ...extraActs].forEach(k => { if (!seen.has(k)) { seen.add(k); out.push(k) } })
    return out
  }, [a.records, extraActs])
  const [newAct, setNewAct] = useState({ open: false, text: '', msg: null })
  const knownPlaces = useMemo(() => [...new Set(a.records.map(r => r.place).filter(Boolean))], [a.records])
  const opts = useMemo(() => ({
    bu: [...new Set(a.records.map(r => r.unitBU).filter(x => x && x !== 'Not stated'))].sort(),
    area: [...new Set(a.records.map(r => r.area).filter(Boolean))].sort(),
    asset: [...new Set(a.records.map(r => r.category).filter(x => x && x !== 'Not stated'))].sort(),
  }), [a.records])
  // suggest business unit / area from earlier reports at the same place, asset type from the same item
  useEffect(() => {
    const at = a.records.filter(r => r.placeKey === placeKeyOf(place))
    if (!touched.bu) setBu(mostCommon(at, r => r.unitBU))
    if (!touched.area) setArea(mostCommon(at, r => r.area))
  }, [place])
  useEffect(() => { if (!touched.asset) setAsset(mostCommon(a.records.filter(r => norm(r.item) === norm(item)), r => r.category)) }, [item])
  const loc = useMemo(() => place.trim() ? a.resolve(place.trim()) : null, [place, a.resolve])

  const useGps = () => {
    if (!navigator.geolocation) return setErr('This device cannot share its location.')
    setGps({ busy: true, acc: null }); setErr('')
    navigator.geolocation.getCurrentPosition(
      p => { a.setDraft({ lat: p.coords.latitude, lng: p.coords.longitude, method: 'gps' }); setGps({ busy: false, acc: Math.round(p.coords.accuracy) }) },
      e => { setGps({ busy: false, acc: null }); setErr(e.code === 1 ? 'Location permission was refused.' : 'Could not get a GPS fix. Try again outside.') },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
  }
  const applyManual = () => { const c = parseLatLon(manual); if (!c) return setErr('Type "latitude, longitude", e.g. -16.2792, 34.9034'); setErr(''); a.setDraft({ ...c, method: 'manual' }) }

  const submit = async () => {
    if (busy) return
    const n = num(qty), at = new Date(when).getTime(), arr = parseInt(arrests, 10) || 0, p = place.trim()
    if (!item.trim()) return setErr('Enter the item or activity.')
    if (itemMatch.near && itemNewOk !== item && !window.confirm(`"${item.trim()}" looks like "${itemMatch.near}", which is already in the list.\n\nOK = save it as a NEW item\nCancel = go back and choose`)) return
    if (!p && !d) return setErr('Give the place of occurrence, or set a location.')
    if (by === 'Intruders' && !p) return setErr('Intruders need a field or place.')
    if (!at || at > Date.now() + 5 * 60000) return setErr('The date and time cannot be in the future.')
    if (!actions.length) return setErr('Choose at least one action.')
    if (arr < 0 || arr > 500) return setErr('Arrests must be 0–500.')
    const ppl = people.trim() ? parseInt(people, 10) : null
    if (people.trim() && !(ppl >= 1 && ppl <= 1000)) return setErr('People seen must be a whole number from 1 to 1000, or left empty.')
    if (actions.includes('Arrested') && !arr && !window.confirm('You chose "Arrested" but arrests is 0. Save anyway?')) return
    if (!d && !loc && (!E || p !== E.place) && !window.confirm(`"${p}" is not matched to a field, feature or village, so this report will not show on the map. Save anyway?`)) return
    const sim = a.findSimilar(item, placeKeyOf(p), at, null, E?.id)
    if (sim && !window.confirm(`A similar report already exists:\n${sim.item} at ${sim.place}, ${fmtDT(sim.at)} (${sim.action}).\n\nIs this a different incident? Save anyway?`)) return
    const itemName = itemMatch.same || cleanItem(item)                // the list's spelling when it is the same word
    const isCane = /cane/i.test(item), isField = a.fieldIdx.has(p)
    const timeKnown = !(E && !E.timeKnown && when === startWhen)        // an imported report without a time stays "time unknown" unless the time is set
    let caneKg = isCane ? (unit === 'kg' ? n : unit === 'bundles' ? n * 50 : null) || null : null
    if (E && isCane && caneKg == null && E.caneKg) caneKg = E.caneKg   // keep the register's own cane figure
    const rec = {
      activity_type: by, item: itemName, quantity: n || null, unit: unit || null, action: [...ACTION_ORDER.filter(x => actions.includes(x)), ...actions.filter(x => !ACTION_ORDER.includes(x))].join('; '), arrests: arr,
      cane_kg: caneKg,
      successes: E && arr === E.arrests ? (E.successes || null) : arr ? `${arr} Arrest${arr > 1 ? 's' : ''}` : null,
      place: p || null, field: isField ? p : (inside?.field || null), farm: isField ? a.fieldIdx.get(p).farm : (inside?.farm || null),
      latitude: d ? +d.lat.toFixed(6) : null, longitude: d ? +d.lng.toFixed(6) : null, location_method: d?.method || null,
      occurred_at: E && when === startWhen ? E.raw.occurred_at : new Date(at).toISOString(),   // an untouched time is kept exactly
      time_known: timeKnown,
      day_night: !timeKnown ? 'Unknown' : isNightHour(hourOf(at)) ? 'Night' : 'Day',
      notes: comments.trim() || null, business_unit: bu || null, area_summary: area || null, asset_type: asset || null,
      ...(a.peopleReady ? { people_seen: ppl } : {}),
    }
    const priv = { reporter: reporter.trim() || null, company_no: companyNo.trim() || null }
    setBusy(true); setErr('')
    const e = E ? await a.update(E.id, rec, priv, !!(E.reporter || E.companyNo)) : await a.add({ ...rec, head_count: 1 }, priv)
    setBusy(false)
    if (e) return setErr(/fetch|network/i.test(e) ? 'No connection. Try again when you have signal.' : e)
    if (E) { showToast?.(`Report corrected: ${itemName}${p ? ` at ${p}` : ''}`); onDone?.(); return }
    showToast?.(`${itemName} recorded${p ? ` at ${p}` : ''}${itemMatch.isNew || (itemMatch.near && itemNewOk === item) ? '. New item added to the list' : ''}`)
    a.setDraft(null); setItem(''); setQty(''); setArrests('0'); setPeople(''); setActions(['Theft']); setItemNewOk(''); setNewAct({ open: false, text: '', msg: null }); setComments(''); setPlace(''); setManual(''); setReporter(''); setCompanyNo('')
    setTouched({}); setWhen(localInput(Date.now()))
  }

  const tab = (k, l) => (
    <button key={k} type="button" onClick={() => { setMethod(k); setErr(''); if (k !== 'map') a.setPicking(false) }}
      style={{ flex: 1, height: 30, borderRadius: 6, cursor: 'pointer', fontSize: 10.5, fontFamily: 'inherit',
               border: `1px solid ${method === k ? 'rgba(33,118,255,0.6)' : 'rgba(255,255,255,0.1)'}`,
               background: method === k ? 'rgba(33,118,255,0.16)' : 'transparent', color: method === k ? '#8fc0ff' : MUTED }}>{l}</button>)
  const pill = (val, cur, set, color) => (
    <button key={val} type="button" onClick={() => { set(val); setErr('') }} aria-pressed={cur === val}
      style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 9px', borderRadius: 20, cursor: 'pointer', fontSize: 10.5, fontFamily: 'inherit',
               border: `1px solid ${cur === val ? color : 'rgba(255,255,255,0.1)'}`, background: cur === val ? `${color}22` : 'transparent', color: cur === val ? '#fff' : MUTED }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: color }} />{val}
    </button>)
  const set = (k, fn) => v => { fn(v); setTouched(t => ({ ...t, [k]: true })) }

  return (
    <div className="card" style={{ borderColor: E ? 'rgba(245,165,36,0.6)' : 'rgba(33,118,255,0.45)', ...(E ? { marginTop: 8, marginBottom: 0 } : {}) }}>
      <div className="card-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>{E ? 'Correct this report' : 'Add a report'}</span>
        <span style={{ fontSize: 8.5, letterSpacing: 1, color: E ? '#f5a524' : '#5ba4ff', border: `1px solid ${E ? 'rgba(245,165,36,0.5)' : 'rgba(33,118,255,0.45)'}`, borderRadius: 4, padding: '1px 6px' }}>{E ? 'EDIT' : 'ADMIN'}</span>
      </div>
      <div style={{ fontSize: 9.5, color: MUTED, marginTop: -2 }}>{E
        ? 'Change what was wrong and save. The old values are kept in the change log.'
        : 'Shows in Daily updates now, and stays in General updates for good.'}</div>
      <label style={LBL} htmlFor="du-item">Item / activity</label>
      <input id="du-item" style={FIELD} list="du-items" placeholder="e.g. Cane from fields" value={item} onChange={e => { setItem(e.target.value); setErr('') }} />
      <datalist id="du-items">{items.map(i => <option key={i} value={i} />)}</datalist>
      {itemMatch.same && normName(itemMatch.same) !== normName(item) &&
        <div style={{ fontSize: 9.5, color: MUTED, marginTop: 3 }}>Already in the list as <b style={{ color: TEXT }}>{itemMatch.same}</b>: it will be saved that way.</div>}
      {itemMatch.near && itemNewOk !== item && <div style={{ fontSize: 10, color: '#f5a524', marginTop: 4, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        Did you mean <b>{itemMatch.near}</b>?
        <span className="chip on-blue" style={{ margin: 0 }} onClick={() => setItem(itemMatch.near)}>Use {itemMatch.near}</span>
        <span className="chip" style={{ margin: 0 }} onClick={() => setItemNewOk(item)}>No, it is a new item</span></div>}
      {(itemMatch.isNew || (itemMatch.near && itemNewOk === item)) &&
        <div style={{ fontSize: 9.5, color: GREEN, marginTop: 3 }}>New item: it will be added to the list when you save.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 72px 80px', gap: 8 }}>
        <div><label style={LBL} htmlFor="du-when">Date and time</label>
          <input id="du-when" style={FIELD} type="datetime-local" value={when} max={localInput(Date.now() + 5 * 60000)} onChange={e => setWhen(e.target.value)} /></div>
        <div><label style={LBL} htmlFor="du-n">Quantity</label>
          <input id="du-n" style={FIELD} type="number" min={0} inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} /></div>
        <div><label style={LBL} htmlFor="du-u">Unit</label>
          <select id="du-u" className="sel" style={{ height: 36, marginBottom: 0 }} value={unit} onChange={e => setUnit(e.target.value)}>
            {[['kg', 'kg'], ['bundles', 'bundles'], ['m', 'm'], ['l', 'litres'], ['pcs', 'pieces'], ['', '—'],
              ...(unit && !['kg', 'bundles', 'm', 'l', 'pcs'].includes(unit) ? [[unit, unit]] : [])].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      </div>
      {/cane/i.test(item) && unit === 'bundles' && num(qty) > 0 && <div style={{ fontSize: 9.5, color: MUTED, marginTop: 3 }}>= {kg(num(qty) * 50)} of cane (50 kg per bundle)</div>}
      <label style={LBL}>Action <span style={{ color: 'rgba(255,255,255,0.35)' }}>(tap all that apply, e.g. Recovered and Arrested)</span></label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }} role="group" aria-label="Actions">
        {actionList.map(key => { const x = { key, color: actColor(key) }, on = actions.includes(x.key)
          return (
            <button key={x.key} type="button" aria-pressed={on} onClick={() => { setErr(''); setActions(s => on ? s.filter(k => k !== x.key) : [...s, x.key]) }}
              style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 9px', borderRadius: 20, cursor: 'pointer', fontSize: 10.5, fontFamily: 'inherit',
                       border: `1px solid ${on ? x.color : 'rgba(255,255,255,0.1)'}`, background: on ? `${x.color}22` : 'transparent', color: on ? '#fff' : MUTED }}>
              <span style={{ width: 12, height: 12, borderRadius: 3, border: `1.5px solid ${x.color}`, background: on ? x.color : 'transparent',
                             display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, color: '#0b1626', fontWeight: 900 }}>{on ? '✓' : ''}</span>
              {x.key}
            </button>) })}
        {!newAct.open && <button type="button" onClick={() => setNewAct({ open: true, text: '', msg: null })}
          style={{ padding: '4px 10px', borderRadius: 20, cursor: 'pointer', fontSize: 10.5, fontFamily: 'inherit', border: '1px dashed rgba(33,118,255,0.6)', background: 'transparent', color: '#8fc0ff' }}>
          + Other action</button>}
      </div>
      {newAct.open && (() => {
        const addAct = () => {
          const raw = newAct.text.replace(/[;+|]/g, ' ').replace(/\s+/g, ' ').trim()
          if (raw.length < 3) return setNewAct(s => ({ ...s, msg: ['err', 'Type the action, e.g. "Handed to police".'] }))
          const canon = canonAction(raw)
          if (ACT[canon] && wordKey(canon) !== wordKey(raw)) {                    // e.g. "arrest" → Arrested
            setActions(s => s.includes(canon) ? s : [...s, canon])
            return setNewAct({ open: true, text: '', msg: ['ok', `That is "${canon}", already in the list: ticked it.`] })
          }
          const m = matchExisting(raw, actionList)
          if (m.same) { setActions(s => s.includes(m.same) ? s : [...s, m.same]); return setNewAct({ open: true, text: '', msg: ['ok', `"${m.same}" is already in the list: ticked it.`] }) }
          if (m.near && newAct.force !== raw) return setNewAct(s => ({ ...s, msg: ['near', m.near, raw] }))
          const name = raw[0].toUpperCase() + raw.slice(1)
          setExtraActs(s => [...s, name]); setActions(s => [...s, name])
          setNewAct({ open: false, text: '', msg: null })
        }
        const msg = newAct.msg
        return (
          <div className="fade-up" style={{ marginTop: 7 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input style={FIELD} maxLength={40} autoFocus placeholder="New action, e.g. Handed to police" value={newAct.text}
                onChange={e => setNewAct(s => ({ ...s, text: e.target.value, msg: null }))} onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), addAct())} />
              <button type="button" className="btn btn-ghost" style={{ width: 'auto', padding: '0 12px', marginBottom: 0 }} onClick={addAct}>Add</button>
              <button type="button" className="btn btn-ghost" style={{ width: 'auto', padding: '0 10px', marginBottom: 0 }} onClick={() => setNewAct({ open: false, text: '', msg: null })}>✕</button>
            </div>
            {msg?.[0] === 'ok' && <div style={{ fontSize: 9.5, color: GREEN, marginTop: 4 }}>{msg[1]}</div>}
            {msg?.[0] === 'err' && <div style={{ fontSize: 9.5, color: RED, marginTop: 4 }}>{msg[1]}</div>}
            {msg?.[0] === 'near' && <div style={{ fontSize: 10, color: '#f5a524', marginTop: 4, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              Did you mean <b>{msg[1]}</b>?
              <span className="chip on-blue" style={{ margin: 0 }} onClick={() => { setActions(s => s.includes(msg[1]) ? s : [...s, msg[1]]); setNewAct({ open: false, text: '', msg: null }) }}>Use {msg[1]}</span>
              <span className="chip" style={{ margin: 0 }} onClick={() => setNewAct(s => ({ ...s, force: msg[2], msg: null }))}>No, add it as new</span></div>}
            {newAct.force && newAct.force === newAct.text.replace(/[;+|]/g, ' ').replace(/\s+/g, ' ').trim() && !msg &&
              <div style={{ fontSize: 9.5, color: GREEN, marginTop: 4 }}>Press Add again to add it as a new action.</div>}
            <div style={{ fontSize: 9, color: MUTED, marginTop: 4 }}>A new action gets its own colour and appears in the charts, the colour key and the map from now on.</div>
          </div>)
      })()}
      <div style={{ display: 'grid', gridTemplateColumns: '84px 1fr', gap: 8, alignItems: 'end' }}>
        <div><label style={LBL} htmlFor="du-arr">Arrests</label>
          <input id="du-arr" style={FIELD} type="number" min={0} max={500} inputMode="numeric" value={arrests} onChange={e => setArrests(e.target.value)} /></div>
        <div><label style={LBL}>By</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>{BY_TYPES.map(x => pill(x.key, by, setBy, x.color))}</div></div>
      </div>
      <label style={LBL} htmlFor="du-ppl">People seen <span style={{ color: 'rgba(255,255,255,0.35)' }}>(how many {by.toLowerCase()}; leave empty if not known)</span></label>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
        <input id="du-ppl" style={{ ...FIELD, width: 84 }} type="number" min={1} max={1000} step={1} inputMode="numeric" placeholder="—"
          value={people} onChange={e => { setPeople(e.target.value); setErr('') }} />
        {[1, 2, 3, 5, 10, 20].map(n => { const on = people === String(n)
          return <button key={n} type="button" aria-pressed={on} onClick={() => setPeople(on ? '' : String(n))}
            style={{ minWidth: 34, height: 30, borderRadius: 15, cursor: 'pointer', fontSize: 11.5, fontFamily: 'DM Mono,monospace', fontWeight: 700,
                     border: `1px solid ${on ? byColor(by) : 'rgba(255,255,255,0.12)'}`, background: on ? `${byColor(by)}2e` : 'transparent', color: on ? '#fff' : MUTED }}>{n}</button> })}
      </div>
      {people.trim() && parseInt(people, 10) > 0 && <div style={{ fontSize: 9.5, color: a.peopleReady ? MUTED : '#f5a524', marginTop: 3 }}>
        {a.peopleReady ? <>{groupWord(parseInt(people, 10), by)}{place.trim() ? ` at ${place.trim()}` : ''}: counts towards the hotspot colour of that place.</>
          : 'Run activity_people.sql in Supabase first: until then the number is not saved.'}</div>}

      <label style={LBL} htmlFor="du-place">Place of occurrence {by === 'Intruders' ? <b style={{ color: RED }}>(required for intruders)</b> : ''}</label>
      <PlaceSearch a={a} value={place} onChange={v => { setPlace(v); setErr('') }} knownPlaces={knownPlaces} />
      {place.trim() && <div style={{ fontSize: 9.5, marginTop: 3, color: loc ? GREEN : '#f5a524' }}>{loc ? `On the map as ${loc.label}` : 'Not matched to any estate dataset: choose from the suggestions, or pick the spot below'}</div>}

      <label style={LBL}>Exact spot (optional when the place is on the map)</label>
      <div style={{ display: 'flex', gap: 4 }}>{tab('place', 'From place')}{tab('map', 'Pick on map')}{tab('gps', 'My location')}{tab('manual', 'Lat, lon')}</div>
      <div style={{ marginTop: 7 }}>
        {method === 'place' && <div style={{ fontSize: 10, color: MUTED }}>{d ? '' : 'The place above is used. Choose another option for a GPS point.'}</div>}
        {method === 'map' && <button type="button" className={`btn ${a.picking ? 'btn-danger' : 'btn-ghost'}`} style={{ marginBottom: 0 }}
          onClick={() => a.setPicking(!a.picking)}>{a.picking ? 'Cancel picking' : d ? 'Pick again on the map' : 'Tap here, then tap the map'}</button>}
        {method === 'gps' && <button type="button" className="btn btn-ghost" style={{ marginBottom: 0 }} disabled={gps.busy} onClick={useGps}>
          {gps.busy ? 'Getting GPS fix…' : 'Use my current location'}</button>}
        {method === 'manual' && (
          <div style={{ display: 'flex', gap: 6 }}>
            <input style={FIELD} placeholder="-16.2792, 34.9034" inputMode="decimal" value={manual} onChange={e => setManual(e.target.value)} onKeyDown={e => e.key === 'Enter' && applyManual()} />
            <button type="button" className="btn btn-ghost" style={{ width: 'auto', padding: '0 12px', marginBottom: 0 }} onClick={applyManual}>Set</button>
          </div>)}
      </div>
      {d && <div style={{ fontSize: 10, marginTop: 6, color: GREEN }}>
        <span style={{ fontFamily: 'DM Mono,monospace' }}>{d.lat.toFixed(6)}, {d.lng.toFixed(6)}</span>{d.method === 'gps' && gps.acc ? `  ±${gps.acc} m` : ''}
        <span style={{ color: MUTED }}>{inside ? ` · inside field ${inside.field}, ${inside.farm}` : ''}</span>
        <span style={{ color: '#5ba4ff', cursor: 'pointer', marginLeft: 8 }} onClick={() => a.setDraft(null)}>remove</span></div>}

      <label style={LBL} htmlFor="du-c">Comments</label>
      <textarea id="du-c" style={{ ...FIELD, height: 58, padding: 8, resize: 'vertical' }} maxLength={1500}
        placeholder="What happened, who responded. Avoid naming minors." value={comments} onChange={e => setComments(e.target.value)} />

      <button type="button" onClick={() => setMore(m => !m)} aria-expanded={more}
        style={{ background: 'none', border: 'none', color: '#5ba4ff', fontSize: 10.5, cursor: 'pointer', padding: '8px 0 0', fontFamily: 'inherit' }}>
        {more ? '▾' : '▸'} Register details {bu || area || asset ? `(${[bu, asset].filter(Boolean).join(', ')})` : ''}
      </button>
      {more && (<>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div><label style={LBL} htmlFor="du-bu">Business unit</label>
            <input id="du-bu" style={FIELD} list="du-bus" value={bu} onChange={e => set('bu', setBu)(e.target.value)} /></div>
          <div><label style={LBL} htmlFor="du-area">Area summary</label>
            <input id="du-area" style={FIELD} list="du-areas" value={area} onChange={e => set('area', setArea)(e.target.value)} /></div>
        </div>
        <datalist id="du-bus">{opts.bu.map(x => <option key={x} value={x} />)}</datalist>
        <datalist id="du-areas">{opts.area.map(x => <option key={x} value={x} />)}</datalist>
        <label style={LBL} htmlFor="du-asset">Asset type</label>
        <input id="du-asset" style={FIELD} list="du-assets" placeholder="e.g. Irrigation, Cane, Building Materials" value={asset} onChange={e => set('asset', setAsset)(e.target.value)} />
        <datalist id="du-assets">{opts.asset.map(x => <option key={x} value={x} />)}</datalist>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 8 }}>
          <div><label style={LBL} htmlFor="du-rep">Reported by</label>
            <input id="du-rep" style={FIELD} value={reporter} onChange={e => setReporter(e.target.value)} /></div>
          <div><label style={LBL} htmlFor="du-co">Company No.</label>
            <input id="du-co" style={FIELD} value={companyNo} onChange={e => setCompanyNo(e.target.value)} /></div>
        </div>
        <div style={{ fontSize: 9, color: MUTED, marginTop: 4 }}>Name and company number are visible to managers only.</div>
      </>)}

      {err && <div role="alert" style={{ fontSize: 10.5, color: RED, marginTop: 8 }}>{err}</div>}
      {E && !E.timeKnown && when === startWhen && <div style={{ fontSize: 9.5, color: '#f5a524', marginTop: 6 }}>This report has no time recorded: set the date and time above to fix it, or leave it as "time unknown".</div>}
      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
        <button className="btn btn-primary" style={{ marginBottom: 0, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={submit}>{busy ? 'Saving…' : E ? 'Save changes' : 'Save report'}</button>
        {E && <button type="button" className="btn btn-ghost" style={{ marginBottom: 0, width: 'auto', padding: '0 14px' }} onClick={onDone}>Cancel</button>}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN: import a CSV (the monthly register, or a batch of daily reports)
// ─────────────────────────────────────────────────────────────────────────────
function ImportCard({ a, showToast }) {
  const [open, setOpen]   = useState(false)
  const [file, setFile]   = useState('')
  const [plan, setPlan]   = useState(null)
  const [withSim, setWithSim] = useState(false)
  const [busy, setBusy]   = useState(false)
  const [prog, setProg]   = useState(0)
  const inp = useRef(null)
  const onFile = async e => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setFile(f.name); setPlan(null); setWithSim(false)
    try { setPlan(a.planImport(await f.text())) } catch { setPlan({ error: 'Could not read the file.' }) }
  }
  const toImport = plan?.rows?.filter(x => x.status === 'new' || (withSim && x.status === 'similar')) || []
  const go = async () => {
    if (!toImport.length || busy) return
    setBusy(true); setProg(0)
    const res = await a.runImport(toImport, setProg)
    setBusy(false)
    if (res.error) showToast?.(`Import stopped after ${res.inserted} records: ${res.error}`)
    else { showToast?.(`${res.inserted} records imported`); setPlan(null); setFile('') }
  }
  const Stat = ({ n, label, color }) => (
    <div style={{ flex: 1, textAlign: 'center', padding: '6px 2px', borderRadius: 6, background: `${color}12`, border: `1px solid ${color}40` }}>
      <div style={{ fontSize: 15, fontWeight: 700, color, fontFamily: 'DM Mono,monospace' }}>{n}</div>
      <div style={{ fontSize: 8.5, color: MUTED, lineHeight: 1.2 }}>{label}</div>
    </div>)
  return (
    <div className="card" style={{ borderColor: 'rgba(33,118,255,0.45)' }}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        style={{ width: '100%', display: 'flex', alignItems: 'center', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit' }}>
        <span className="card-title" style={{ margin: 0, flex: 1, textAlign: 'left' }}>Import records from CSV</span>
        <span style={{ fontSize: 8.5, letterSpacing: 1, color: '#5ba4ff', border: '1px solid rgba(33,118,255,0.45)', borderRadius: 4, padding: '1px 6px', marginRight: 8 }}>ADMIN</span>
        <span style={{ color: MUTED, fontSize: 11 }}>{open ? '▾' : '▸'}</span>
      </button>
      {open && (<div style={{ marginTop: 8 }}>
        <div style={{ fontSize: 10, color: MUTED, lineHeight: 1.6, marginBottom: 8 }}>
          Accepts the Activitiesnew.csv layout (monthly register) or the Daily.csv layout. Nothing is saved until you press Import.
          Rows already in the register are skipped, so importing the same file twice is safe.
        </div>
        <input ref={inp} type="file" accept=".csv,text/csv" onChange={onFile} style={{ display: 'none' }} />
        <button type="button" className="btn btn-ghost" style={{ marginBottom: 0 }} onClick={() => inp.current?.click()} disabled={busy}>
          {file ? `Choose another file (${file})` : 'Choose a CSV file'}</button>
        {plan?.error && <div role="alert" style={{ fontSize: 10.5, color: RED, marginTop: 8, lineHeight: 1.5 }}>{plan.error}</div>}
        {plan?.rows && (<div className="fade-up" style={{ marginTop: 10 }}>
          <div style={{ fontSize: 10.5, color: TEXT, marginBottom: 6 }}>
            {plan.format === 'register' ? 'Monthly register layout' : 'Daily layout'} · {plan.rows.length} rows · {periodOf(plan.rows.filter(x => x.at))}
          </div>
          <div style={{ display: 'flex', gap: 5, marginBottom: 8 }}>
            <Stat n={plan.counts.new} label="new" color={GREEN} /><Stat n={plan.counts.exists} label="already in" color="#8b97a8" />
            <Stat n={plan.counts.similar} label="possible duplicate" color="#f5a524" /><Stat n={plan.counts.error} label="can't read" color={RED} />
          </div>
          {plan.counts.similar > 0 && (<>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10.5, color: TEXT, cursor: 'pointer', marginBottom: 4 }}>
              <input type="checkbox" checked={withSim} onChange={e => setWithSim(e.target.checked)} style={{ accentColor: '#f5a524' }} />
              Also import the {plan.counts.similar} possible duplicate{plan.counts.similar > 1 ? 's' : ''}
            </label>
            <div style={{ fontSize: 9.5, color: MUTED, marginBottom: 6, lineHeight: 1.5 }}>
              Same item at the same place within an hour of a report already in the register, e.g. {(() => { const x = plan.rows.find(r => r.status === 'similar'); return `${x.rec.item} at ${x.rec.place}, ${fmtDT(x.at)} (already: ${x.similar.action})` })()}.
            </div></>)}
          {plan.counts.error > 0 && <div style={{ fontSize: 9.5, color: RED, lineHeight: 1.6 }}>
            {plan.rows.filter(x => x.status === 'error').slice(0, 4).map(x => <div key={x.line}>Row {x.line}: {x.issues[0]}</div>)}
            {plan.counts.error > 4 && <div>+ {plan.counts.error - 4} more</div>}</div>}
          {plan.warnings.length > 0 && <div style={{ fontSize: 9.5, color: '#f5a524', lineHeight: 1.6, marginTop: 4 }}>
            {plan.warnings.slice(0, 4).map(x => <div key={x.line}>Row {x.line}: {x.issues.join('; ')}</div>)}
            {plan.warnings.length > 4 && <div>+ {plan.warnings.length - 4} more</div>}</div>}
          {plan.unknownPlaces.length > 0 && <div style={{ fontSize: 9.5, color: MUTED, lineHeight: 1.6, marginTop: 4 }}>
            {plan.unknownPlaces.reduce((s, x) => s + x[1], 0)} rows have places not on the map yet (they still count in the charts):{' '}
            {plan.unknownPlaces.slice(0, 8).map(([p, n]) => `${p} (${n})`).join(', ')}{plan.unknownPlaces.length > 8 ? '…' : ''}</div>}
          <button className="btn btn-primary" style={{ marginTop: 10, marginBottom: 0, opacity: busy || !toImport.length ? 0.6 : 1 }} disabled={busy || !toImport.length} onClick={go}>
            {busy ? `Importing… ${Math.round(prog * 100)}%` : toImport.length ? `Import ${toImport.length} record${toImport.length > 1 ? 's' : ''}` : 'Nothing new to import'}</button>
        </div>)}
      </div>)}
    </div>
  )
}

// Summary of the chosen place
function PlaceCard({ a, p }) {
  const items = countBy(p.recs, r => r.item).slice(0, 3)
  const bys = countBy(p.recs, r => r.by)
  const acts = countMulti(p.recs, r => r.actions)
  return (
    <div className="fade-up" style={{ marginTop: 8, padding: '9px 10px', borderRadius: 7, background: 'rgba(255,255,255,0.04)', borderLeft: `3px solid ${RED}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, fontSize: 12, color: TEXT, fontWeight: 600 }}>{p.place}</div><LocBadge loc={p.loc} />
      </div>
      <div style={{ fontSize: 10, color: MUTED, margin: '2px 0 6px' }}>{p.loc ? p.loc.label : 'Not matched to a field, feature or coordinates'}</div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        <Kpi label="Incidents" value={p.n} color={RED} /><Kpi label="Night" value={`${pct(p.night, p.n)}%`} color={NIGHT_C} /><Kpi label="Arrests" value={p.arrests} color={BLUE} />
      </div>
      <div style={{ fontSize: 10.5, color: TEXT, lineHeight: 1.7 }}>
        <span style={{ color: MUTED }}>Top items: </span>{items.map(x => `${x.label} (${x.n})`).join(', ')}<br />
        <span style={{ color: MUTED }}>By: </span>{bys.map(x => `${x.label} ${x.n}`).join(', ')}<br />
        <span style={{ color: MUTED }}>Actions: </span>{acts.map(x => `${x.label} ${x.n}`).join(', ')}<br />
        <span style={{ color: MUTED }}>Last: </span>{fmtDT(p.last)}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 7 }}>
        {p.loc && <span className="chip on-blue" onClick={() => a.selectPlace(p.key)}>Show on map</span>}
        <span className="chip" onClick={() => a.selectPlace(null)}>Show all places</span>
      </div>
    </div>
  )
}


// ─────────────────────────────────────────────────────────────────────────────
// INSIGHTS (plain-language statements)
// ─────────────────────────────────────────────────────────────────────────────
function periodOf(recs) {
  const t = recs.map(r => r.at).filter(Boolean); if (!t.length) return ''
  const a = Math.min(...t), b = Math.max(...t)
  return fmtD(a) === fmtD(b) ? fmtD(a) : `${fmtD(a)} – ${new Date(b).toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' })}`
}
function peakHour(recs) { const h = Array(24).fill(0); recs.forEach(r => r.at && r.timeKnown !== false && h[hourOf(r.at)]++); const m = Math.max(...h); return m ? h.indexOf(m) : null }

function generalInsights(recs, places) {
  if (!recs.length) return []
  const L = [], n = recs.length, night = recs.filter(r => r.dayNight === 'Night').length
  L.push(`${n} incidents (${periodOf(recs)}): ${pct(night, n)}% happened at night.`)
  countBy(recs, r => r.by).slice(0, 2).forEach(b => {
    const top = countBy(recs.filter(r => r.by === b.label), r => r.item).slice(0, 3).map(x => x.label.toLowerCase())
    L.push(`${b.label}: ${pct(b.n, n)}% of incidents, mostly ${top.join(', ')}.`)
  })
  const cane = recs.filter(r => r.caneKg > 0), caneKg = cane.reduce((s, r) => s + r.caneKg, 0)
  if (caneKg) { const rec = cane.filter(r => r.actions.includes('Recovered')).reduce((s, r) => s + r.caneKg, 0)
    L.push(`${kg(caneKg)} of cane involved; ${pct(rec, caneKg)}% of it was recovered.`) }
  if (places[0]) L.push(`Most hit place: ${places[0].place}${places[0].loc?.kind === 'field' ? ` (${places[0].loc.label})` : ''} with ${places[0].n} incidents.`)
  const ph = peakHour(recs); if (ph != null) L.push(`Peak hour: ${String(ph).padStart(2, '0')}:00–${String(ph).padStart(2, '0')}:59.`)
  const arrests = recs.reduce((s, r) => s + r.arrests, 0), withArr = recs.filter(r => r.arrests > 0).length
  if (arrests) L.push(`${arrests} people arrested across ${withArr} incidents (${pct(withArr, n)}%).`)
  const bu = countBy(recs, r => r.unitBU)[0]; if (bu) L.push(`Most affected business unit: ${bu.label} (${pct(bu.n, n)}%).`)
  return L
}

// ─────────────────────────────────────────────────────────────────────────────
// PANEL
// ─────────────────────────────────────────────────────────────────────────────
const SegBtn = ({ on, onClick, children, color = BLUE }) => (
  <button type="button" onClick={onClick} aria-pressed={on}
    style={{ flex: 1, padding: '8px 6px', borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11.5, fontWeight: on ? 700 : 500,
             border: `1px solid ${on ? color : 'rgba(255,255,255,0.1)'}`, background: on ? `${color}22` : 'transparent', color: on ? '#fff' : MUTED }}>{children}</button>
)


function ActiveFilters({ a }) {
  const f = a.filters, chips = []
  if (f.by) chips.push(['by', `By: ${f.by}`])
  if (f.action?.length) chips.push(['action', `Action${f.action.length > 1 ? 's' : ''}: ${f.action.join(' + ')}`])
  if (f.item) chips.push(['item', `Item: ${f.item}`])
  if (f.place) chips.push(['place', `Place: ${a.places.find(p => p.key === f.place)?.place || f.place}`])
  if (!chips.length) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
      {chips.map(([k, l]) => <span key={k} className="chip on-blue" onClick={() => k === 'place' ? a.selectPlace(null) : a.setFilter(k, k === 'action' ? [] : null)}>{l} ✕</span>)}
      <span className="chip" onClick={a.resetFilters}>Clear all</span>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// HOTSPOTS — places ranked by people seen; the same colours fill them on the map
// ─────────────────────────────────────────────────────────────────────────────
export function HeatKey({ max }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, color: MUTED }}>
      <span>Fewer</span>
      <span className="theme-keep" style={{ display: 'flex', flex: 1, height: 8, borderRadius: 4, overflow: 'hidden' }}>
        {HEAT.map(c => <span key={c} style={{ flex: 1, background: c }} />)}
      </span>
      <span>Most{max ? ` (${max})` : ''}</span>
    </div>
  )
}
function HotspotCard({ a }) {
  const [all, setAll] = useState(false)
  const list = a.hotspots, max = list[0]?.people || 1, shown = all ? list : list.slice(0, 5)
  const live = a.filtered.filter(r => !r.voided), noCount = live.filter(r => !r.people).length
  const selKey = a.sel?.kind === 'hot' ? a.sel.key : null
  return (
    <Card title="Hotspots: people seen" right={list.length ? (
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: MUTED, cursor: 'pointer' }}>
        <input type="checkbox" checked={a.showHeat} onChange={e => a.setShowHeat(e.target.checked)} style={{ accentColor: HEAT[3], margin: 0 }} />Colour the map</label>) : null}>
      {!list.length ? <Empty>{!a.peopleReady ? 'Run activity_people.sql in Supabase to start recording people seen.'
        : live.length ? 'No people counts in these reports yet. Fill in "People seen" when you add or correct a report.' : 'Nothing reported in this period.'}</Empty> : <>
        <HeatKey max={max} />
        <div style={{ marginTop: 6 }}>
          {shown.map((h, i) => {
            const on = h.key === selKey
            return (
              <div key={h.key} role="button" tabIndex={0} aria-pressed={on} onClick={() => a.selectHot(on ? null : h.key)}
                onKeyDown={e => e.key === 'Enter' && a.selectHot(on ? null : h.key)}
                style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 8px', margin: '0 -8px', borderRadius: 8, cursor: 'pointer',
                         background: on ? 'rgba(229,72,77,0.14)' : 'transparent', borderTop: i ? '1px solid rgba(255,255,255,0.05)' : 'none' }}>
                <span className="theme-keep" style={{ width: 22, height: 22, borderRadius: 5, flexShrink: 0, background: heatColor(h.people / max),
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10.5, fontWeight: 800, color: h.people / max > 0.6 ? '#fff' : '#5a0a0f' }}>{i + 1}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <span style={{ flex: 1, fontSize: 12.5, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.label}</span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#fff', fontFamily: 'DM Mono,monospace' }}>{h.people}</span>
                  </div>
                  <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', gap: 1, margin: '4px 0', width: `${Math.max(16, h.people / max * 100)}%` }}>
                    {h.groups.map(g => <span key={g.label} className="theme-keep" style={{ flex: g.n, background: byColor(g.label) }} title={groupWord(g.n, g.label)} />)}
                  </div>
                  <div style={{ fontSize: 10, color: MUTED }}>{groupsText(h.groups)} · {plural(h.reports, 'report')}{h.unknown ? ` (${h.unknown} without a count)` : ''}</div>
                </div>
              </div>
            )
          })}
        </div>
        {list.length > 5 && <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all} style={{ ...LINK_BTN, marginTop: 6 }}>
          {all ? 'Show top 5 only' : `Show all ${list.length} hotspots`}</button>}
        <div style={{ fontSize: 9.5, color: MUTED, marginTop: 6, lineHeight: 1.5 }}>
          Fields are coloured by the people seen in them: deep red for the most, faint red for the fewest. Tap a hotspot to see it on the map.
          {noCount ? ` ${plural(noCount, 'report')} here ${noCount === 1 ? 'has' : 'have'} no people count.` : ''}
        </div>
      </>}
    </Card>
  )
}

function DayNightCompare({ recs }) {
  const side = dn => {
    const r = recs.filter(x => x.dayNight === dn)
    return { n: r.length, item: countBy(r, x => x.item)[0], by: countBy(r, x => x.by)[0], arrests: r.reduce((s, x) => s + x.arrests, 0), place: countBy(r, x => x.place)[0] }
  }
  const D = side('Day'), N = side('Night'), tot = D.n + N.n
  if (!tot) return null
  const Col = ({ s, label, color }) => (
    <div style={{ flex: 1, minWidth: 0, padding: '8px 9px', borderRadius: 7, background: `${color}10`, border: `1px solid ${color}40` }}>
      <div style={{ fontSize: 10, color, fontWeight: 700, letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 700, color: '#fff', fontFamily: 'DM Mono,monospace' }}>{s.n} <span style={{ fontSize: 10, color: MUTED }}>{pct(s.n, tot)}%</span></div>
      <div style={{ fontSize: 9.5, color: MUTED, lineHeight: 1.6 }}>
        Top item: <span style={{ color: TEXT }}>{s.item?.label || '—'}</span><br />
        Mostly: <span style={{ color: TEXT }}>{s.by?.label || '—'}</span><br />
        Hot spot: <span style={{ color: TEXT }}>{s.place?.label || '—'}</span><br />
        Arrests: <span style={{ color: TEXT }}>{s.arrests}</span>
      </div>
    </div>
  )
  return (<>
    <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', marginBottom: 8 }}>
      <div style={{ width: `${pct(D.n, tot)}%`, background: DAY_C }} /><div style={{ flex: 1, background: NIGHT_C }} />
    </div>
    <div style={{ display: 'flex', gap: 6 }}><Col s={D} label="☀ DAY 06–18" color={DAY_C} /><Col s={N} label="☾ NIGHT 18–06" color={NIGHT_C} /></div>
  </>)
}


function StatusLine({ a }) {
  const live = { ok: [GREEN, 'Live register: updates instantly'], idle: [MUTED, 'Connecting…'], offline: ['#f5a524', 'Offline: last saved copy'],
    upgrade: ['#f5a524', 'Run activity_register.sql in Supabase'], missing: [RED, 'Register table missing (run activity_live.sql)'], error: [RED, 'Could not reach the register'] }[a.status] || [MUTED, '']
  const q = a.quality
  return (
    <div style={{ fontSize: 9.5, color: MUTED, display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
      <span style={{ color: live[0] }}>● <span style={{ color: MUTED }}>{live[1]}</span></span>
      {q.unplaced > 0 && <span title="No coordinates, and the place could not be matched to a field, block, feature or village">{q.unplaced} not on map</span>}
      {q.noTime > 0 && <span style={{ color: '#f5a524' }} title="Left out of day/night and time-of-day figures">{q.noTime} without a time</span>}
      {q.badCoords > 0 && <span style={{ color: '#f5a524' }} title="Coordinates outside the estate were ignored; the place name was used">{q.badCoords} bad coordinate{q.badCoords > 1 ? 's' : ''}</span>}
      {a.isAdmin && q.voided > 0 && a.view === 'general' &&
        <span style={{ cursor: 'pointer', color: a.showVoided ? '#f5a524' : MUTED, textDecoration: 'underline' }} onClick={() => a.setShowVoided(!a.showVoided)}>
          {a.showVoided ? 'Hide' : 'Show'} {q.voided} voided</span>}
    </div>
  )
}

function DayNightSwitch({ a }) {
  const all = a.viewRecs, nD = all.filter(r => r.dayNight === 'Day').length, nN = all.filter(r => r.dayNight === 'Night').length
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      <SegBtn on={a.filters.dn === 'All'} onClick={() => a.setFilter('dn', 'All')}>All · {all.length}</SegBtn>
      <SegBtn on={a.filters.dn === 'Day'} onClick={() => a.setFilter('dn', 'Day')} color={DAY_C}>☀ Day · {nD}</SegBtn>
      <SegBtn on={a.filters.dn === 'Night'} onClick={() => a.setFilter('dn', 'Night')} color={NIGHT_C}>☾ Night · {nN}</SegBtn>
    </div>
  )
}

// "tick one or more" / "2 selected · clear"
const ActionsHint = ({ a }) => a.filters.action?.length
  ? <span style={{ color: '#5ba4ff', cursor: 'pointer' }} onClick={() => a.setFilter('action', [])}>{a.filters.action.length} selected · clear</span>
  : <span style={{ color: MUTED }}>tick one or more</span>

function GeneralView({ a, showToast }) {
  const recs = a.filtered, f = a.filters
  const selRec = a.sel?.kind === 'rec' ? recs.find(r => r.key === a.sel.key) : null
  const selPlace = f.place ? a.places.find(p => p.key === f.place) : null
  const live = recs.filter(r => !r.voided)
  const arrests = live.reduce((s, r) => s + r.arrests, 0)
  const caneKg = live.reduce((s, r) => s + r.caneKg, 0)
  const recovered = live.filter(r => r.actions.includes('Recovered')).length
  return (<>
    {a.isAdmin && <ImportCard a={a} showToast={showToast} />}

    <Card title="Period and day / night" right={<span style={{ color: MUTED }}>{periodOf(a.viewRecs)}</span>}>
      <select className="sel" aria-label="Month" value={f.month} onChange={e => a.setFilter('month', e.target.value)}>
        <option value="all">All months · {a.records.length} records</option>
        {a.months.map(m => <option key={m.label} value={m.label}>{monthLabel(m.label)} · {m.n}</option>)}
      </select>
      <DayNightSwitch a={a} />
      <StatusLine a={a} />
      <ActiveFilters a={a} />
    </Card>

    {!a.records.length && a.status !== 'idle' && (
      <Card><Empty>The register is empty. {a.isAdmin ? 'Use "Import records from CSV" above to load Activitiesnew.csv and Daily.csv.' : 'The administrator has not loaded any records yet.'}</Empty></Card>
    )}

    <Card title="Place of occurrence" right={<span style={{ color: MUTED }}>{a.places.length} places</span>}>
      <PlacePicker a={a} />
      {selPlace && <PlaceCard a={a} p={selPlace} />}
      {!selPlace && <div style={{ fontSize: 9.5, color: MUTED, marginTop: 6 }}>Ranked by number of incidents. Choosing a place shows it on the map and filters everything below.</div>}
    </Card>

    <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
      <Kpi label="Incidents" value={live.length} color={RED} />
      <Kpi label="Arrests" value={arrests} color={BLUE} />
      <Kpi label="Cane" value={caneKg ? kg(caneKg) : '—'} color={DAY_C} />
      <Kpi label="Recovered" value={`${pct(recovered, live.length)}%`} color={GREEN} sub="of incidents" />
    </div>

    <HotspotCard a={a} />

    <Insights lines={generalInsights(live, a.places)} />

    {f.dn === 'All' && !f.place && <Card title="Day vs night"><DayNightCompare recs={live} /></Card>}

    <Card title="Actions" right={<ActionsHint a={a} />}>
      <Donut rows={countMulti(a.forActions, r => r.actions)} colorOf={actColor} center="ACTIONS" onPick={k => a.toggleFilter('action', k)} active={f.action} />
    </Card>
    <Card title="By" right={<span style={{ color: MUTED }}>tap to filter</span>}>
      <HBars rows={countBy(live, r => r.by)} colorOf={byColor} onPick={k => a.toggleFilter('by', k)} active={f.by} />
    </Card>
    <Card title="Items / activities" right={<span style={{ color: MUTED }}>tap to filter</span>}>
      <HBars rows={countBy(live, r => r.item)} color="#d6409f" onPick={k => a.toggleFilter('item', k)} active={f.item} limit={10} />
    </Card>
    <Card title="Incidents over time">
      <TrendChart recs={live} cats={BY_TYPES} keyOf={r => r.by} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 9.5, color: MUTED, marginTop: 4 }}>
        {BY_TYPES.filter(t => live.some(r => r.by === t.key)).map(t => <span key={t.key}><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: t.color, marginRight: 4 }} />{t.key}</span>)}
      </div>
    </Card>
    <Card title="Time of day"><HourChart recs={live} /></Card>
    <Card title="Asset type"><HBars rows={countBy(live, r => r.category)} color="#3e9bff" limit={8} /></Card>
    <Card title="Business unit"><HBars rows={countBy(live, r => r.unitBU)} color="#2ec4b6" /></Card>
    <Card title="Cane by action (kg)"><HBars rows={countMulti(live.filter(r => r.caneKg), r => r.actions, r => r.caneKg)} colorOf={actColor} fmt={kg} /></Card>

    <Card title="Incident records" right={recs.length}>
      {recs.length ? <RecordPicker a={a} recs={recs} colorOf={r => byColor(r.by)} /> : <Empty>Nothing matches these filters.</Empty>}
      {selRec && <RecordCard a={a} r={selRec} showToast={showToast} />}
    </Card>
  </>)
}

// ─────────────────────────────────────────────────────────────────────────────
// DAILY UPDATES: the simple, at-a-glance view for busy readers
// Every colour means one action, and is always shown with its name.
// A report or place with several actions shows all their colours together.
// ─────────────────────────────────────────────────────────────────────────────
const plural = (n, w, ws = w + 's') => `${n} ${n === 1 ? w : ws}`
const winPhrase = win => ({ '24h': 'the last 24 hours', '48h': 'the last 48 hours', '7d': 'the last 7 days', '30d': 'the last 30 days' })[win] || 'the last 24 hours'
const winDaysOf = win => DAILY_WINDOWS.find(x => x[0] === win)?.[2] || 1
const placeName = p => p.loc?.kind === 'field' || p.loc?.kind === 'block' ? p.loc.label : p.place
// one dot that shows every action of a report (or place) as slices
const multiBg = acts => {
  const list = acts.length ? acts : ['Reported']
  if (list.length === 1) return actColor(list[0])
  const step = 360 / list.length
  return `conic-gradient(${list.map((k, i) => `${actColor(k)} ${i * step}deg ${(i + 1) * step}deg`).join(',')})`
}
const MultiDot = ({ acts, size = 12 }) => (
  <span aria-hidden className="theme-keep" style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, background: multiBg(acts), boxShadow: '0 0 0 2px rgba(8,14,26,0.9)' }} />
)
const ActPill = ({ k, n, on, onClick, small }) => {
  const c = actColor(k)
  return (
    <span role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} aria-pressed={onClick ? !!on : undefined}
      onClick={onClick} onKeyDown={e => onClick && e.key === 'Enter' && onClick()}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: small ? '1px 7px' : '5px 10px', borderRadius: 20,
               fontSize: small ? 10 : 11.5, fontWeight: 600, whiteSpace: 'nowrap', cursor: onClick ? 'pointer' : 'default',
               color: on ? '#0b1626' : TEXT, background: on ? c : `${c}22`, border: `1px solid ${c}${on ? '' : '88'}` }}>
      {!on && <span className="theme-keep" style={{ width: small ? 6 : 8, height: small ? 6 : 8, borderRadius: '50%', background: c }} />}
      {on && '✓ '}{k}{n != null && <b style={{ fontFamily: 'DM Mono,monospace', marginLeft: 2 }}>{n}</b>}
    </span>
  )
}
// stacked bar: how a place's reports split across actions
const SegBar = ({ rows, height = 8 }) => {
  const tot = rows.reduce((s, r) => s + r.n, 0); if (!tot) return null
  return (
    <div style={{ display: 'flex', height, borderRadius: height / 2, overflow: 'hidden', gap: 2 }}>
      {rows.map(r => <div key={r.label} className="theme-keep" title={`${r.label}: ${r.n}`} style={{ flex: r.n, background: actColor(r.label) }} />)}
    </div>
  )
}

// figures for one set of reports
function dayStats(recs) {
  const live = recs.filter(r => !r.voided)
  return {
    n: live.length,
    thefts: live.filter(r => r.actions.includes('Theft')).length,
    arrests: live.reduce((s, r) => s + r.arrests, 0),
    recKg: live.filter(r => r.actions.includes('Recovered')).reduce((s, r) => s + r.caneKg, 0),
    night: live.filter(r => r.dayNight === 'Night').length,
    people: live.reduce((s, r) => s + (r.people || 0), 0),
    day: live.filter(r => r.dayNight === 'Day').length,
  }
}
// the same length of time just before this one, to say "busier" or "quieter"
function previousWindow(a) {
  const w = winDaysOf(a.filters.win) * DAY, now = Date.now()
  return a.records.filter(r => r.at >= now - 2 * w && r.at < now - w)
}

function headlineLines(a, recs, places) {
  const s = dayStats(recs), L = []
  if (!s.n) return L
  const bits = []
  if (s.thefts) bits.push(plural(s.thefts, 'theft'))
  if (s.arrests) bits.push(plural(s.arrests, 'arrest'))
  if (s.recKg) bits.push(`${kg(s.recKg)} of cane recovered`)
  const last = bits.length > 1 ? bits.slice(0, -1).join(', ') + ' and ' + bits.at(-1) : bits[0]
  L.push(`${plural(s.n, 'report')} in ${winPhrase(a.filters.win)}${last ? `: ${last}` : ''}.`)
  const top = places[0]
  if (top && top.n > 1) {
    const acts = countMulti(top.recs, r => r.actions).map(x => x.label)
    L.push(`Busiest place: ${placeName(top)} with ${plural(top.n, 'report')} (${acts.join(', ')}).`)
  }
  const hot = a.hotspots?.[0]
  if (hot) L.push(`Hotspot: ${hot.label} with ${plural(hot.people, 'person', 'people')} seen (${groupsText(hot.groups)}).`)
  if (s.day + s.night >= 3) {
    const nightShare = pct(s.night, s.day + s.night)
    L.push(nightShare >= 60 ? `Most happened at night (${nightShare}%).` : nightShare <= 40 ? `Most happened during the day (${100 - nightShare}%).` : 'Day and night were about the same.')
  }
  return L
}

function summaryText(a, recs, places) {
  const lines = [`ACTIVITY UPDATE, ${winPhrase(a.filters.win)} (${fmtDT(Date.now())})`, '', ...headlineLines(a, recs, places)]
  if (places.length) {
    lines.push('', 'WHERE')
    places.slice(0, 5).forEach(p => lines.push(`- ${placeName(p)}: ${plural(p.n, 'report')} (${countMulti(p.recs, r => r.actions).map(x => `${x.label} ${x.n}`).join(', ')})`))
  }
  if (a.hotspots?.length) {
    lines.push('', 'HOTSPOTS (people seen)')
    a.hotspots.slice(0, 5).forEach(h => lines.push(`- ${h.label}: ${h.people} (${groupsText(h.groups)})`))
  }
  if (recs.length) {
    lines.push('', 'LATEST')
    recs.slice(0, 8).forEach(r => lines.push(`- ${fmtHM(r.at)} ${r.item}${r.qty && (r.unit || r.qty > 1) ? ` (${`${r.qty} ${r.unit}`.trim()})` : ''} at ${r.placeLabel}: ${r.actions.join(' + ')}`))
  }
  return lines.join('\n')
}

// big number tile, with a small arrow against the previous period
function BigTile({ label, value, color, delta, upIsGood, hint }) {
  let chip = null
  if (delta != null && isFinite(delta)) {
    const good = delta === 0 ? null : (delta > 0) === upIsGood
    const c = good == null ? MUTED : good ? GREEN : RED
    chip = <span style={{ fontSize: 10, color: c, fontWeight: 700 }}>{delta === 0 ? '= same' : `${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)}`}</span>
  }
  return (
    <div style={{ background: 'rgba(255,255,255,0.035)', border: '1px solid rgba(255,255,255,0.08)', borderTop: `3px solid ${color}`, borderRadius: 10, padding: '10px 11px', minWidth: 0 }}>
      <div style={{ fontSize: 11, color: MUTED }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 2 }}>
        <span style={{ fontSize: 26, fontWeight: 800, color: '#fff', fontFamily: 'DM Mono,monospace', lineHeight: 1.1 }}>{value}</span>{chip}
      </div>
      {hint && <div style={{ fontSize: 9.5, color: MUTED, marginTop: 2 }}>{hint}</div>}
    </div>
  )
}

function Headline({ a, recs, places, showToast }) {
  const now = viewStats(a), prev = dayStats(previousWindow(a))
  const lines = headlineLines(a, recs, places)
  let mood
  if (!now.n && !prev.n) mood = [GREEN, 'All quiet']
  else if (now.n < prev.n) mood = [GREEN, `Quieter than the ${winPhrase(a.filters.win).replace('the last', 'previous')}`]
  else if (now.n > prev.n) mood = [RED, `Busier than the ${winPhrase(a.filters.win).replace('the last', 'previous')}`]
  else mood = ['#f5a524', `Same as the ${winPhrase(a.filters.win).replace('the last', 'previous')}`]
  const share = async () => {
    const text = summaryText(a, recs, places)
    try {
      if (navigator.share) { await navigator.share({ title: 'Activity update', text }); return }
      await navigator.clipboard.writeText(text); showToast?.('Summary copied. Paste it into WhatsApp or an email')
    } catch (e) { if (e?.name !== 'AbortError') showToast?.('Could not copy the summary') }
  }
  return (
    <div className="card" style={{ background: 'linear-gradient(160deg, rgba(33,118,255,0.14), rgba(255,255,255,0.02))', borderColor: 'rgba(33,118,255,0.35)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: mood[0], background: `${mood[0]}1f`,
                       border: `1px solid ${mood[0]}66`, borderRadius: 20, padding: '3px 10px' }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: mood[0] }} />{mood[1]}
        </span>
        <button type="button" onClick={share} disabled={!recs.length}
          style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.15)', color: TEXT, borderRadius: 16, padding: '4px 11px',
                   fontSize: 11, fontFamily: 'inherit', cursor: recs.length ? 'pointer' : 'default', opacity: recs.length ? 1 : 0.4 }}>Share summary</button>
      </div>
      {lines.length
        ? <div style={{ marginTop: 9 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#fff', lineHeight: 1.4 }}>{lines[0]}</div>
            {lines.slice(1).map((l, i) => <div key={i} style={{ fontSize: 12, color: TEXT, lineHeight: 1.55, marginTop: 4 }}>{l}</div>)}
          </div>
        : <div style={{ fontSize: 13, color: TEXT, marginTop: 9 }}>Nothing reported in {winPhrase(a.filters.win)}.</div>}
    </div>
  )
}
const viewStats = a => dayStats(a.viewRecs)

function Tiles({ a, recs }) {
  const s = dayStats(recs)
  const f = a.filters, plain = f.dn === 'All' && !f.action?.length && !f.item && !f.place && !f.by
  const p = plain ? dayStats(previousWindow(a)) : null                       // only compare like with like
  const d = k => p ? s[k] - p[k] : null
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
      <BigTile label="Reports" value={s.n} color="#5ba4ff" delta={d('n')} upIsGood={false} />
      <BigTile label="Thefts" value={s.thefts} color={actColor('Theft')} delta={d('thefts')} upIsGood={false} />
      <BigTile label="People arrested" value={s.arrests} color={actColor('Arrested')} delta={d('arrests')} upIsGood />
      <BigTile label="Cane recovered" value={s.recKg ? kg(s.recKg) : '0'} color={actColor('Recovered')} />
      <div style={{ gridColumn: '1 / -1' }}>
        <BigTile label="People seen" value={s.people} color={HEAT[4]} delta={d('people')} upIsGood={false}
          hint={a.hotspots[0] ? `Most at ${a.hotspots[0].label} (${a.hotspots[0].people})` : 'Add "People seen" when recording a report'} />
      </div>
      {p && <div style={{ gridColumn: '1 / -1', fontSize: 9.5, color: MUTED, marginTop: -2 }}>Arrows compare with the {winPhrase(f.win).replace('the last', 'previous')}.</div>}
    </div>
  )
}

// colour key, which is also the action filter (tick one or more)
function ColourKey({ a }) {
  const rows = countMulti(a.forActions, r => r.actions), on = a.filters.action || []
  return (
    <Card title="What the colours mean" right={on.length ? <span style={{ color: '#5ba4ff', cursor: 'pointer' }} onClick={() => a.setFilter('action', [])}>Show all</span> : <span style={{ color: MUTED }}>tap to show only</span>}>
      {rows.length ? <>
        <SegBar rows={rows} height={10} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 9 }}>
          {rows.map(r => <ActPill key={r.label} k={r.label} n={r.n} on={on.includes(r.label)} onClick={() => a.toggleFilter('action', r.label)} />)}
        </div>
        {a.forActions.some(r => r.actions.length > 1) &&
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10, color: MUTED, marginTop: 9 }}>
            <MultiDot acts={['Theft', 'Recovered', 'Arrested']} size={14} /> A split circle means one report or place had several actions.
          </div>}
      </> : <Empty>No actions to show.</Empty>}
    </Card>
  )
}

function DayNightBar({ a, recs }) {
  const s = dayStats(recs), tot = s.day + s.night, dn = a.filters.dn
  if (!tot && dn === 'All') return null
  const half = (k, n, c, icon) => (
    <button type="button" aria-pressed={dn === k} onClick={() => a.setFilter('dn', dn === k ? 'All' : k)}
      style={{ flex: Math.max(n, tot * 0.28) || 1, minWidth: 0, padding: '8px 10px', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
               background: dn === k ? c : `${c}2e`, color: dn === k ? '#0b1626' : '#fff', opacity: dn !== 'All' && dn !== k ? 0.45 : 1 }}>
      <div style={{ fontSize: 11, fontWeight: 700 }}>{icon} {k}</div>
      <div style={{ fontSize: 17, fontWeight: 800, fontFamily: 'DM Mono,monospace' }}>{n} <span style={{ fontSize: 10, fontWeight: 600 }}>{pct(n, tot)}%</span></div>
    </button>
  )
  return (
    <Card title="Day or night" right={<span style={{ color: MUTED }}>{dn === 'All' ? 'tap to show only' : <span style={{ color: '#5ba4ff', cursor: 'pointer' }} onClick={() => a.setFilter('dn', 'All')}>Show both</span>}</span>}>
      <div style={{ display: 'flex', borderRadius: 9, overflow: 'hidden', gap: 2 }}>
        {half('Day', s.day, DAY_C, '☀')}{half('Night', s.night, NIGHT_C, '☾')}
      </div>
      <div style={{ fontSize: 9.5, color: MUTED, marginTop: 5 }}>Day 06:00–17:59 · Night 18:00–05:59</div>
    </Card>
  )
}

function PlaceList({ a }) {
  const [all, setAll] = useState(false)
  const list = a.places, shown = all ? list : list.slice(0, 5), max = Math.max(1, ...list.map(p => p.n))
  if (!list.length) return null
  return (
    <Card title="Where it happened" right={<span style={{ color: MUTED }}>{plural(list.length, 'place')}</span>}>
      {shown.map((p, i) => {
        const acts = countMulti(p.recs, r => r.actions), on = a.filters.place === p.key
        return (
          <div key={p.key} role="button" tabIndex={0} aria-pressed={on} onClick={() => a.selectPlace(on ? null : p.key)}
            onKeyDown={e => e.key === 'Enter' && a.selectPlace(on ? null : p.key)}
            style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 8px', margin: '0 -8px', borderRadius: 8, cursor: 'pointer',
                     background: on ? 'rgba(33,118,255,0.14)' : 'transparent', borderTop: i ? '1px solid rgba(255,255,255,0.05)' : 'none' }}>
            <MultiDot acts={acts.map(x => x.label)} size={22} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ flex: 1, fontSize: 13, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{placeName(p)}</span>
                <span style={{ fontSize: 13, fontWeight: 800, color: '#fff', fontFamily: 'DM Mono,monospace' }}>{p.n}</span>
              </div>
              <div style={{ width: `${Math.max(18, p.n / max * 100)}%`, margin: '5px 0' }}><SegBar rows={acts} height={7} /></div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {acts.map(x => <ActPill key={x.label} k={x.label} n={acts.length > 1 || x.n > 1 ? x.n : null} small />)}
                <span style={{ fontSize: 10, color: MUTED, alignSelf: 'center' }}>last {fmtHM(p.last)}{!p.loc ? ' · not on map' : ''}</span>
              </div>
            </div>
          </div>
        )
      })}
      {list.length > 5 && <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all}
        style={{ marginTop: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11, color: '#5ba4ff', fontFamily: 'inherit' }}>
        {all ? 'Show top 5 only' : `Show all ${list.length} places`}</button>}
      <div style={{ fontSize: 9.5, color: MUTED, marginTop: 6 }}>Tap a place to see it on the map and only its reports below.</div>
    </Card>
  )
}

function Timeline({ a, recs, showToast }) {
  const [all, setAll] = useState(false)
  const selKey = a.sel?.kind === 'rec' ? a.sel.key : null
  const shown = all ? recs : recs.slice(0, 6)
  let lastDay = ''
  return (
    <Card title="What happened" right={<span style={{ color: MUTED }}>newest first</span>}>
      {!recs.length && <Empty>Nothing matches these choices.</Empty>}
      {shown.map((r, i) => {
        const day = fmtD(r.at), head = day !== lastDay && (winDaysOf(a.filters.win) > 1); lastDay = day
        const on = r.key === selKey
        return (
          <div key={r.key}>
            {head && <div style={{ fontSize: 10, fontWeight: 700, color: MUTED, letterSpacing: 0.8, textTransform: 'uppercase', margin: i ? '10px 0 4px' : '0 0 4px' }}>{day}</div>}
            <div role="button" tabIndex={0} onClick={() => on ? a.clearSel() : a.select(r)} onKeyDown={e => e.key === 'Enter' && a.select(r)}
              style={{ display: 'flex', gap: 10, padding: '8px 8px', margin: '0 -8px', borderRadius: 8, cursor: 'pointer', background: on ? 'rgba(33,118,255,0.14)' : 'transparent' }}>
              <div style={{ width: 42, flexShrink: 0, textAlign: 'right' }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fff', fontFamily: 'DM Mono,monospace' }}>{r.timeKnown ? fmtHM(r.at) : '—'}</div>
                <div style={{ fontSize: 10, color: r.dayNight === 'Night' ? NIGHT_C : r.dayNight === 'Day' ? DAY_C : MUTED }}>{r.dayNight === 'Night' ? '☾ night' : r.dayNight === 'Day' ? '☀ day' : ''}</div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 3 }}>
                <MultiDot acts={r.actions} size={14} />
                {i < shown.length - 1 && <span style={{ flex: 1, width: 2, background: 'rgba(255,255,255,0.08)', marginTop: 4 }} />}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>{r.item}{r.qty && (r.unit || r.qty > 1) ? <span style={{ fontWeight: 500, color: MUTED }}> · {r.qty} {r.unit}</span> : null}</div>
                <div style={{ fontSize: 11, color: TEXT, opacity: 0.8, margin: '1px 0 5px' }}>{r.placeLabel}{r.people ? ` · ${groupWord(r.people, r.by)}` : ''}{r.arrests ? ` · ${plural(r.arrests, 'arrest')}` : ''}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>{r.actions.map(k => <ActPill key={k} k={k} small />)}</div>
              </div>
            </div>
            {on && <RecordCard a={a} r={r} showToast={showToast} />}
          </div>
        )
      })}
      {recs.length > 6 && <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all}
        style={{ marginTop: 6, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11, color: '#5ba4ff', fontFamily: 'inherit' }}>
        {all ? 'Show the latest 6 only' : `Show all ${recs.length} reports`}</button>}
    </Card>
  )
}

function DailyView({ a, fieldIndex, showToast }) {
  const recs = a.filtered, f = a.filters
  const [detail, setDetail] = useState(false)
  const selRec = a.sel?.kind === 'rec' ? recs.find(r => r.key === a.sel.key) : null
  const selPlace = f.place ? a.places.find(p => p.key === f.place) : null
  const [formOpen, setFormOpen] = useState(false)
  return (<>
    {a.isAdmin && (formOpen
      ? <><LogForm a={a} fieldIndex={fieldIndex} showToast={showToast} />
          <button type="button" onClick={() => setFormOpen(false)} style={{ ...LINK_BTN, marginBottom: 10 }}>Hide the form</button></>
      : <button type="button" onClick={() => setFormOpen(true)}
          style={{ width: '100%', marginBottom: 10, padding: '10px', borderRadius: 9, border: '1px dashed rgba(33,118,255,0.6)', background: 'rgba(33,118,255,0.1)',
                   color: '#fff', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer' }}>+ Add a report</button>)}

    <div style={{ display: 'flex', gap: 6, marginBottom: 10 }} role="group" aria-label="Show reports from the last">
      {DAILY_WINDOWS.map(([k, l]) => <SegBtn key={k} on={f.win === k} onClick={() => a.setFilter('win', k)}>{l.replace(' hours', ' h')}</SegBtn>)}
    </div>
    {(f.action?.length || f.place || f.item || f.dn !== 'All') ? <div style={{ marginTop: -4, marginBottom: 8 }}><ActiveFilters a={a} />
      {f.dn !== 'All' && <span className="chip on-blue" onClick={() => a.setFilter('dn', 'All')}>{f.dn} only ✕</span>}</div> : null}

    <Headline a={a} recs={recs} places={a.places} showToast={showToast} />

    {!a.viewRecs.length && a.status !== 'idle' ? (
      <Card>
        <Empty>{a.latest ? <>The last report was <b style={{ color: TEXT }}>{a.latest.item}</b> at {a.latest.placeLabel}, {fmtDT(a.latest.at)} ({ago(a.latest.at)}).</> : 'No reports yet.'}</Empty>
        <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 4 }}>
          {f.win !== '7d' && <span className="chip on-blue" onClick={() => a.setFilter('win', '7d')}>Show 7 days</span>}
          {f.win !== '30d' && <span className="chip on-blue" onClick={() => a.setFilter('win', '30d')}>Show 30 days</span>}
        </div>
      </Card>
    ) : (<>
      <Tiles a={a} recs={recs} />
      <HotspotCard a={a} />
      <ColourKey a={a} />
      <PlaceList a={a} />
      <Timeline a={a} recs={recs} showToast={showToast} />
      <DayNightBar a={a} recs={a.viewRecs.filter(r => (!f.action?.length || r.actions.some(x => f.action.includes(x))) && (!f.place || r.placeKey === f.place) && (!f.item || r.item === f.item))} />

      <button type="button" onClick={() => setDetail(v => !v)} aria-expanded={detail}
        style={{ width: '100%', marginBottom: 10, padding: '9px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.12)', background: 'transparent',
                 color: MUTED, fontSize: 11.5, fontFamily: 'inherit', cursor: 'pointer' }}>{detail ? '▲ Hide the detail' : '▼ More detail for analysts'}</button>
      {detail && <>
        <Card title="Items" right={<span style={{ color: MUTED }}>tap to filter</span>}>
          <HBars rows={countBy(recs, r => r.item)} color="#d6409f" onPick={k => a.toggleFilter('item', k)} active={f.item} />
        </Card>
        <Card title="Time of day"><HourChart recs={recs} /></Card>
        <Card title="Find a place" right={<span style={{ color: MUTED }}>{a.places.length} places</span>}>
          <PlacePicker a={a} />
          {selPlace && <PlaceCard a={a} p={selPlace} />}
        </Card>
        <Card title="Find a report" right={recs.length}>
          <RecordPicker a={a} recs={recs} colorOf={r => actColor(r.mainAction)} />
          {selRec && <RecordCard a={a} r={selRec} showToast={showToast} />}
        </Card>
        <StatusLine a={a} />
      </>}
    </>)}
  </>)
}
const LINK_BTN = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11, color: '#5ba4ff', fontFamily: 'inherit' }

export function ActivityPanel({ a, fieldIndex, showToast }) {
  const nDaily = a.view === 'daily' ? a.viewRecs.length : a.records.filter(r => r.at >= Date.now() - DAY).length
  return (<>
    <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
      <SegBtn on={a.view === 'daily'} onClick={() => a.setView('daily')}>Daily updates · {nDaily}</SegBtn>
      <SegBtn on={a.view === 'general'} onClick={() => a.setView('general')}>General updates · {a.records.length}</SegBtn>
    </div>
    {a.view === 'daily' ? <DailyView a={a} fieldIndex={fieldIndex} showToast={showToast} /> : <GeneralView a={a} showToast={showToast} />}
  </>)
}

// ─────────────────────────────────────────────────────────────────────────────
// MAP
// ─────────────────────────────────────────────────────────────────────────────
function ensureCss() {
  if (typeof document === 'undefined' || document.getElementById('act-css')) return
  const s = document.createElement('style'); s.id = 'act-css'
  s.textContent = `@keyframes actPulse{0%,100%{stroke-opacity:1;stroke-width:3px}50%{stroke-opacity:.3;stroke-width:8px}}
  .act-sel{animation:actPulse 1.3s ease-in-out infinite}
  .act-pie{background:none;border:none}
  .act-pie svg{display:block;filter:drop-shadow(0 2px 4px rgba(0,0,0,.55));transition:transform .15s}
  .act-pie:hover svg{transform:scale(1.12)}
  @keyframes actRing{0%{box-shadow:0 0 0 0 rgba(255,255,255,.75)}100%{box-shadow:0 0 0 14px rgba(255,255,255,0)}}
  .act-pie-sel{border-radius:50%;animation:actRing 1.4s ease-out infinite}
  @media (prefers-reduced-motion: reduce){.act-sel,.act-pie-sel{animation:none}}`
  document.head.appendChild(s)
}
const markerColor = (r, view) => r.voided ? '#5b6270' : view === 'daily' ? actColor(r.mainAction) : byColor(r.by)
const placeTitle = r => r.loc?.kind === 'field' || r.loc?.kind === 'block' ? r.loc.label : (r.place || 'Activity')

// Map pop-up: Daily → Item, Action, Time · General → ITEM/ACTIVITIES, BY
export function popupFor(r, view = 'general') {
  const data = view === 'general'
    ? [{ key: 'Item / activity', val: r.item }, { key: 'By', val: r.people ? groupWord(r.people, r.by) : r.by }]
    : [{ key: 'Item', val: r.item }, { key: r.actions.length > 1 ? 'Actions' : 'Action', val: r.action }, { key: 'Time', val: fmtHM(r.at) }]
  return { type: 'feature', title: `${placeTitle(r)}${r.voided ? ' (VOID)' : ''}`, color: markerColor(r, view), data }
}

// Daily map marker: a ring split into the colours of every action at that spot, with the number of reports in the middle
function pieIcon(acts, n, sel) {
  const size = Math.round(Math.min(48, 28 + 6 * Math.sqrt(n - 1))), c = size / 2, w = size * 0.19, R = c - w / 2 - 1.5, C = 2 * Math.PI * R
  const tot = acts.reduce((s, x) => s + x.n, 0) || 1
  let off = 0
  const segs = acts.map(x => { const len = x.n / tot * C, o = off; off += len
    return `<circle cx="${c}" cy="${c}" r="${R}" fill="none" stroke="${actColor(x.label)}" stroke-width="${w}" stroke-dasharray="${acts.length > 1 ? Math.max(0, len - 1.2) : len} ${C}" stroke-dashoffset="${-o}" transform="rotate(-90 ${c} ${c})"/>` }).join('')
  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<circle cx="${c}" cy="${c}" r="${c - 0.5}" fill="${sel ? '#ffffff' : 'rgba(8,14,26,0.95)'}"/>${segs}` +
    `<circle cx="${c}" cy="${c}" r="${R - w / 2 - 0.5}" fill="#0b1626"/>` +
    `<text x="${c}" y="${c}" dy="0.36em" text-anchor="middle" fill="#fff" font-size="${Math.round(size * 0.36)}" font-weight="800" font-family="DM Mono,monospace">${n}</text></svg>`
  return L.divIcon({ className: 'act-pie' + (sel ? ' act-pie-sel' : ''), html: svg, iconSize: [size, size], iconAnchor: [c, c] })
}
function groupPopup(list, acts) {
  const r0 = list[0], seen = {}
  const rows = [...list].sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 6).map(r => {
    let k = r.timeKnown ? fmtHM(r.at) : fmtD(r.at); seen[k] = (seen[k] || 0) + 1; if (seen[k] > 1) k += ` (${seen[k]})`
    return { key: k, val: `${r.item} · ${r.actions.join(' + ')}` }
  })
  return { type: 'feature', title: `${placeTitle(r0)} · ${list.length} reports`, color: actColor(acts[0]?.label), data: [
    { key: 'Actions', val: acts.map(x => `${x.label} ${x.n}`).join(', ') }, ...rows,
    ...(list.length > 6 ? [{ key: 'More', val: `${list.length - 6} more in the panel` }] : []) ] }
}

export function ActivityMapLayer({ mapRef, active, a, setPopup }) {
  const grp = useRef(null), lastN = useRef(0), popRef = useRef(setPopup); popRef.current = setPopup
  useEffect(ensureCss, [])

  useEffect(() => {
    const map = mapRef.current; if (!map) return
    if (grp.current) { map.removeLayer(grp.current); grp.current = null }
    if (!active) return
    const g = L.featureGroup()
    const selKey = a.sel?.kind === 'rec' ? a.sel.key : null
    const selRec = selKey ? a.filtered.find(r => r.key === selKey) : null
    const focusLoc = selRec?.loc || (a.filters.place ? a.places.find(p => p.key === a.filters.place)?.loc : null)
    if (focusLoc?.geom) {
      L.geoJSON(focusLoc.geom, { coordsToLatLng, interactive: false, pointToLayer: (_f, ll) => L.circleMarker(ll, { radius: 14 }),
        style: { color: '#ffffff', weight: 2.5, dashArray: '6 4', fillColor: RED, fillOpacity: 0.16 } }).addTo(g)
    }
    // hotspots: each place filled by people seen, faint red → deep red
    const heatOn = a.showHeat && a.hotspots.length > 0
    if (heatOn) {
      const hmax = a.hotspots[0].people, hotSel = a.sel?.kind === 'hot' ? a.sel.key : null
      ;[...a.hotspots].reverse().forEach(h => {
        const c = heatColor(h.people / hmax), on = h.key === hotSel
        const tip = `${h.label} · ${plural(h.people, 'person', 'people')} seen (${groupsText(h.groups)})`
        const click = e => { L.DomEvent.stopPropagation(e); a.selectHot(h.key) }
        const lyr = h.geom
          ? L.geoJSON(h.geom, { coordsToLatLng, pointToLayer: (_f, ll) => L.circleMarker(ll, { radius: 12 }),
              style: { color: on ? '#ffffff' : HEAT[4], weight: on ? 3 : 1.4, opacity: 0.95, fillColor: c, fillOpacity: on ? 0.85 : 0.7 } })
          : h.lat != null ? L.circleMarker([h.lat, h.lng], { radius: 8 + 12 * Math.sqrt(h.people / hmax), color: on ? '#ffffff' : HEAT[4], weight: on ? 3 : 1.4, fillColor: c, fillOpacity: 0.8 }) : null
        if (!lyr) return
        lyr.bindTooltip(tip, { sticky: true }); lyr.on('click', click); g.addLayer(lyr)
      })
    }
    if (a.view === 'daily') {
      // one marker per spot; reports at the same spot are joined and their actions shown together
      const spots = new Map()
      a.filtered.forEach(r => { if (!r.loc || r.loc.lat == null) return
        const k = r.loc.lat.toFixed(4) + ',' + r.loc.lng.toFixed(4); (spots.get(k) || spots.set(k, []).get(k)).push(r) })
      const drawnGeom = new Set()
      ;[...spots.values()].sort((x, y) => x.some(r => r.key === selKey) - y.some(r => r.key === selKey) || x.length - y.length).forEach(list => {
        const acts = countMulti(list, r => r.actions), loc = list[0].loc, isSel = list.some(r => r.key === selKey), dim = selKey && !isSel
        if (!heatOn && loc.geom && loc.kind !== 'coords' && loc.kind !== 'gazetteer' && !drawnGeom.has(loc.label) && !(focusLoc && focusLoc.label === loc.label)) {
          drawnGeom.add(loc.label)
          L.geoJSON(loc.geom, { coordsToLatLng, interactive: false, pointToLayer: (_f, ll) => L.circleMarker(ll, { radius: 9 }),
            style: { color: actColor(acts[0].label), weight: 2, opacity: dim ? 0.35 : 0.9, fillColor: actColor(acts[0].label), fillOpacity: dim ? 0.05 : 0.14 } }).addTo(g)
        }
        const m = L.marker([loc.lat, loc.lng], { icon: pieIcon(acts, list.length, isSel), opacity: dim ? 0.45 : 1, zIndexOffset: isSel ? 1000 : list.length * 10, keyboard: false })
        m.bindTooltip(`${placeTitle(list[0])} · ${plural(list.length, 'report')} · ${acts.map(x => x.label).join(', ')}`, { direction: 'top', offset: [0, -14] })
        m.on('click', e => { L.DomEvent.stopPropagation(e)
          if (list.length === 1) a.select(list[0]); else popRef.current?.(groupPopup(list, acts)) })
        g.addLayer(m)
      })
    }
    const ordered = a.view === 'daily' ? [] : a.filtered.filter(r => r.lat != null).sort((x, y) => (x.key === selKey) - (y.key === selKey))
    ordered.forEach(r => {
      const isSel = r.key === selKey, dim = selKey && !isSel
      const m = L.circleMarker([r.lat, r.lng], {
        radius: isSel ? 10 : 6.5, color: isSel ? '#ffffff' : r.loc?.approx ? 'rgba(255,255,255,0.75)' : 'rgba(8,14,26,0.95)',
        weight: isSel ? 3 : 1.4, dashArray: r.loc?.approx && !isSel ? '2 2' : null,
        fillColor: markerColor(r, a.view), fillOpacity: dim ? 0.3 : r.voided ? 0.5 : 0.92, opacity: dim ? 0.45 : 1, className: isSel ? 'act-sel' : '',
      })
      m.bindTooltip(a.view === 'general' ? `${r.item} · ${r.by}` : `${r.item} · ${r.action} · ${fmtHM(r.at)}`, { direction: 'top', offset: [0, -6] })
      m.on('click', e => { L.DomEvent.stopPropagation(e); a.select(r) })
      g.addLayer(m)
    })
    if (a.draft) {
      L.circleMarker([a.draft.lat, a.draft.lng], { radius: 11, color: '#ffffff', weight: 2, dashArray: '4 3', fillColor: BLUE, fillOpacity: 0.35, interactive: false }).addTo(g)
      L.circleMarker([a.draft.lat, a.draft.lng], { radius: 3, color: '#ffffff', weight: 1, fillColor: '#ffffff', fillOpacity: 1, interactive: false }).addTo(g)
    }
    g.addTo(map); grp.current = g
  }, [active, a.filtered, a.sel, a.draft, a.filters.place, a.places, a.view, a.hotspots, a.showHeat, mapRef])

  // fly to the chosen record / place and open its pop-up
  useEffect(() => {
    const map = mapRef.current, s = a.sel
    if (!map || !active || !s || s.n === lastN.current) return
    lastN.current = s.n
    if (s.kind === 'hot') {
      const h = a.hotspots.find(x => x.key === s.key); if (!h) return
      if (h.geom) { try { map.fitBounds(L.geoJSON(h.geom, { coordsToLatLng }).getBounds(), { padding: [60, 60], maxZoom: 17 }) } catch {} }
      else if (h.lat != null) map.setView([h.lat, h.lng], Math.max(16, map.getZoom()), { animate: true })
      popRef.current?.({ type: 'feature', title: h.label, color: HEAT[4], data: [
        { key: 'People seen', val: String(h.people) }, ...h.groups.map(g => ({ key: g.label, val: String(g.n) })),
        { key: 'Reports', val: `${h.reports}${h.unknown ? ` (${h.unknown} without a count)` : ''}` }, { key: 'Last', val: fmtDT(h.last) }] })
      return
    }
    if (s.kind === 'rec') {
      const r = a.filtered.find(x => x.key === s.key) || a.allRecords.find(x => x.key === s.key); if (!r) return
      if (r.lat != null) map.setView([r.lat, r.lng], Math.max(17, map.getZoom()), { animate: true })
      popRef.current?.(popupFor(r, a.view))
    } else {
      const p = a.places.find(x => x.key === s.place); if (!p) return
      if (p.loc?.geom && p.loc.kind !== 'coords' && p.loc.kind !== 'gazetteer') {
        try { map.fitBounds(L.geoJSON(p.loc.geom, { coordsToLatLng }).getBounds(), { padding: [60, 60], maxZoom: 17 }) } catch {}
      } else if (p.loc) map.setView([p.loc.lat, p.loc.lng], Math.max(16, map.getZoom()), { animate: true })
      if (a.view === 'daily') { popRef.current?.(groupPopup(p.recs, countMulti(p.recs, r => r.actions))); return }
      const items = countBy(p.recs, r => r.item).slice(0, 2).map(x => `${x.label} (${x.n})`).join(', ')
      popRef.current?.({ type: 'feature', title: p.place, data: [
        { key: 'Incidents', val: String(p.n) }, { key: 'At night', val: `${pct(p.night, p.n)}%` }, { key: 'Top items', val: items || '—' },
        { key: 'Located as', val: p.loc ? p.loc.label : 'Not on the map' } ] })
    }
  }, [a.sel, active, mapRef])

  useEffect(() => () => { try { grp.current && mapRef.current?.removeLayer(grp.current) } catch {} }, [])
  return null
}

export function ActivityPickOverlay({ a }) {
  if (!a.picking) return null
  return (
    <div role="status" style={{ position: 'fixed', top: 70, left: '50%', transform: 'translateX(-50%)', zIndex: 1900, display: 'flex', alignItems: 'center', gap: 10,
                                background: 'rgba(8,16,32,0.97)', border: '1px solid rgba(33,118,255,0.6)', borderRadius: 24, padding: '8px 10px 8px 16px',
                                boxShadow: '0 6px 24px rgba(0,0,0,0.6)', color: TEXT, fontSize: 12.5 }}>
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="#5ba4ff" strokeWidth={2} strokeLinecap="round"><circle cx="12" cy="12" r="7" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg>
      Tap the map where it happened
      <button onClick={() => a.setPicking(false)} style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.15)', color: TEXT, borderRadius: 16, padding: '4px 12px', cursor: 'pointer', fontSize: 11.5, fontFamily: 'inherit' }}>Cancel</button>
    </div>
  )
}
