import { SOURCES, FEATURE_DEFS } from './sources'

// Property lookup that ignores capitals ("caption" finds "CAPTION")
export const getProp = (p, k) => {
  if (!p) return undefined
  if (k in p) return p[k]
  const hit = Object.keys(p).find(x => x.toLowerCase() === String(k).toLowerCase())
  return hit === undefined ? undefined : p[hit]
}

const json = url => fetch(url).then(r => (r.ok ? r.json() : Promise.reject(new Error(`${url.split('/').pop()}: HTTP ${r.status}`))))

// The fields file split into farms → [{ name, geojson }] (what the Activities place-matching expects)
export async function loadFarms() {
  const gj = await json(SOURCES.fields)
  const groups = new Map()
  ;(gj.features || []).forEach(f => {
    const raw = String(f.properties?.Farm_Num ?? '').trim()
    const name = !raw ? 'Unassigned' : /^\d+$/.test(raw) ? `Farm ${raw}` : raw
    ;(groups.get(name) || groups.set(name, []).get(name)).push(f)
  })
  return [...groups].map(([name, features]) => ({ name, geojson: { type: 'FeatureCollection', features } }))
}

// Every Features layer; a layer that fails to load is skipped, not fatal
export async function loadFeatures() {
  const out = {}
  await Promise.all(FEATURE_DEFS.map(d => json(d.url).then(g => { out[d.key] = g }).catch(() => {})))
  return out
}

export const loadVillages = () => json(SOURCES.villages)
export const loadRoutes = () => json(SOURCES.routes)
// kind: 'alm' → Alarms.csv, 'cam' → Camera.csv
export const loadDeviceCsv = kind => {
  const url = kind === 'alm' ? SOURCES.alarms : SOURCES.cameras
  return fetch(url, { cache: 'no-cache' })
    .then(r => (r.ok ? r.text() : Promise.reject(new Error(`${url.split('/').pop()} not found (HTTP ${r.status})`))))
}
