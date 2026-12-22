import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { BASEMAPS } from './sources'
import { BU, BUSINESS_UNITS, DST, DEVICE_STATUS, DEVICE_KINDS, CAT, fmtDT } from './model'
import { buildHotspots, heatColor, groupsText, coordsToLatLng, HEAT } from './ActivityModule'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const row = (k, v) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`
function recordHtml(r) {
  return `<div class="pop"><div class="pop-t" style="border-color:${BU[r.bu].color}">${esc(r.placeLabel || r.place || 'Incident')}</div><table>
    ${row('Item', r.item)}${row('Actions', r.action)}${r.arrests ? row('Arrests', r.arrests) : ''}
    ${row('When', r.timeKnown ? fmtDT(r.at) : fmtDT(r.at).slice(0, 6) + ', time not recorded')}
    ${row('Business unit', BU[r.bu].label + (r.buGuessed ? ' (from earlier reports here)' : ''))}
    ${row('Counted in', r.cats.map(c => CAT[c].label).join(', '))}</table></div>`
}
function hotHtml(h) {
  return `<div class="pop"><div class="pop-t" style="border-color:${HEAT[4]}">${esc(h.label)}</div><table>
    ${row('People seen', h.people)}${h.groups.map(g => row(g.label, g.n)).join('')}
    ${row('Reports', h.reports + (h.unknown ? ` (${h.unknown} without a count)` : ''))}${row('Last', fmtDT(h.last))}</table></div>`
}
function deviceHtml(kind, d) {
  return `<div class="pop"><div class="pop-t" style="border-color:${DST[d.status].color}">${esc(d.name)}</div><table>
    ${row('Type', DEVICE_KINDS[kind].one === 'alarm' ? 'Alarm' : 'Camera')}
    ${row('Status', d.status + (d.statusRaw && d.statusRaw.toLowerCase() !== d.status.toLowerCase() ? ` (${d.statusRaw})` : ''))}
    ${d.status !== 'Functional' && d.since ? row('Since', fmtDT(d.since)) : ''}${d.note ? row('Note', d.note) : ''}
    ${row('Business unit', BU[d.bu].label)}${d.area ? row('Area', d.area) : ''}</table></div>`
}
// small glyphs: bell = alarm, camera = camera
export const GLYPH = {
  alm: 'M12 3a5 5 0 0 0-5 5v3.6L5.3 14.3A1 1 0 0 0 6.1 16h11.8a1 1 0 0 0 .8-1.7L17 11.6V8a5 5 0 0 0-5-5zm-2 14a2 2 0 0 0 4 0z',
  cam: 'M4 7h11a2 2 0 0 1 2 2v1.2l3.4-2.3A1 1 0 0 1 22 8.7v6.6a1 1 0 0 1-1.6.8L17 13.8V15a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z',
}
const devIcon = (kind, st) => L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10], popupAnchor: [0, -10],
  html: `<div class="dev-pin ${kind}" style="background:${DST[st].color}"><svg viewBox="0 0 24 24" width="12" height="12" fill="${DST[st].ink}"><path d="${GLYPH[kind]}"/></svg></div>` })

// One Leaflet map: Google Hybrid, faint field outlines, incidents, alarms and cameras.
//   print: no controls, fits the frame exactly, calls onReady once the imagery has loaded
//   recs / devs: what to draw (defaults: what is ticked on screen)
export default function MapView({ s, fields, print = false, recs, devs, onReady }) {
  const box = useRef(null), map = useRef(null), group = useRef(null), base = useRef(null), markers = useRef(new Map()), fitted = useRef(false)
  const showRecs = recs || s.shownRecs, showDevs = devs || s.shownDevs
  const nDevs = showDevs.alm.length + showDevs.cam.length
  // hotspots: the places of the incidents on this map, coloured by people seen
  const hot = useMemo(() => (s.showHeat ? buildHotspots(showRecs, s.fieldIdx) : []), [showRecs, s.fieldIdx, s.showHeat])
  const hotMax = hot[0]?.people || 1
  // the hotspot list can fold down to one small bar; the choice is remembered on this device (printouts always show it open)
  const [hotOpen, setHotOpen] = useState(() => { try { return localStorage.getItem('sdr_hot_open') !== '0' } catch { return true } })
  const toggleHot = () => setHotOpen(o => { try { localStorage.setItem('sdr_hot_open', o ? '0' : '1') } catch { /* private mode */ } return !o })
  const showList = print || hotOpen

  useEffect(() => {
    const m = L.map(box.current, { zoomControl: !print, attributionControl: true, zoomSnap: print ? 0.25 : 1,
      fadeAnimation: !print, zoomAnimation: !print, markerZoomAnimation: !print }).setView([-16.25, 34.88], 12)
    const bases = Object.fromEntries(Object.entries(BASEMAPS).map(([k, b]) => [k, L.tileLayer(b.url, { subdomains: b.subdomains, maxZoom: b.maxZoom, attribution: b.attribution })]))
    base.current = bases['Google Hybrid'].addTo(m)
    if (!print) L.control.layers(bases, null, { position: 'topright' }).addTo(m)
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(m)
    group.current = L.featureGroup().addTo(m)
    map.current = m
    const ro = new ResizeObserver(() => m.invalidateSize()); ro.observe(box.current)
    return () => { ro.disconnect(); m.remove(); map.current = null }
  }, [print])

  // estate fields, faint, for context
  useEffect(() => {
    const m = map.current; if (!m || !fields?.features?.length) return
    const lyr = L.geoJSON(fields, { interactive: false, style: { color: '#ffffff', weight: print ? 0.5 : 0.7, opacity: 0.5, fill: false } }).addTo(m)
    lyr.bringToBack()
    if (!fitted.current && !print) { m.fitBounds(lyr.getBounds(), { padding: [10, 10] }); fitted.current = true }
    return () => { m.removeLayer(lyr) }
  }, [fields, print])

  // incidents, alarms, cameras
  useEffect(() => {
    const m = map.current, g = group.current; if (!m) return
    g.clearLayers(); markers.current.clear()
    ;[...hot].reverse().forEach(h => {
      const c = heatColor(h.people / hotMax)
      const lyr = h.geom
        ? L.geoJSON(h.geom, { coordsToLatLng, pointToLayer: (_f, ll) => L.circleMarker(ll, { radius: 12 }),
            style: { color: HEAT[4], weight: 1.3, opacity: 0.95, fillColor: c, fillOpacity: 0.72 } })
        : h.lat != null ? L.circleMarker([h.lat, h.lng], { radius: 8 + 12 * Math.sqrt(h.people / hotMax), color: HEAT[4], weight: 1.3, fillColor: c, fillOpacity: 0.8 }) : null
      if (!lyr) return
      if (!print) lyr.bindPopup(hotHtml(h), { maxWidth: 260 }).bindTooltip(`${esc(h.label)} · ${h.people} people`, { sticky: true })
      lyr.addTo(g); markers.current.set('hot' + h.key, lyr)
    })
    showRecs.forEach(r => {
      if (r.lat == null) return
      const mk = L.circleMarker([r.lat, r.lng], { radius: print ? 6 : 7, color: '#fff', weight: 2, fillColor: BU[r.bu].color, fillOpacity: 1 })
      if (!print) mk.bindPopup(recordHtml(r), { maxWidth: 280 }).bindTooltip(esc(r.placeLabel || r.place), { direction: 'top', offset: [0, -6] })
      mk.addTo(g); markers.current.set('rec' + r.key, mk)
    })
    ;['alm', 'cam'].forEach(kind => showDevs[kind].forEach(d => {
      if (d.lat == null) return
      const mk = L.marker([d.lat, d.lng], { icon: devIcon(kind, d.status), zIndexOffset: 500 })
      if (!print) mk.bindPopup(deviceHtml(kind, d), { maxWidth: 260 }).bindTooltip(esc(d.name), { direction: 'top', offset: [0, -10] })
      mk.addTo(g); markers.current.set(kind + d.id, mk)
    }))
    const b = g.getBounds()
    if (print) {
      // fit the frame: the incidents if there are any, else the estate
      const fb = b.isValid() ? b : fields?.features?.length ? L.geoJSON(fields).getBounds() : null
      m.invalidateSize()
      if (fb?.isValid()) m.fitBounds(fb, { padding: [28, 28], maxZoom: 15, animate: false })
      let done = false
      const ready = () => { if (!done) { done = true; onReady?.() } }
      base.current.once('load', () => setTimeout(ready, 250))
      const t = setTimeout(ready, 7000)                        // never wait for ever on slow imagery
      return () => clearTimeout(t)
    }
    if (b.isValid() && (s.anyTicks || !fitted.current)) { m.fitBounds(b, { padding: [40, 40], maxZoom: 16 }); fitted.current = true }
  }, [showRecs, showDevs, s.anyTicks, print, fields, hot])  // eslint-disable-line react-hooks/exhaustive-deps

  const focusHot = h => {
    const m = map.current, lyr = markers.current.get('hot' + h.key); if (!m || !lyr) return
    if (lyr.getBounds) m.fitBounds(lyr.getBounds(), { padding: [60, 60], maxZoom: 16 }); else m.setView(lyr.getLatLng(), 16)
    lyr.openPopup?.()
  }

  // a report or point picked from a list
  useEffect(() => {
    const f = s.focus, m = map.current; if (print || !f || !m || Date.now() - f.n > 4000) return
    const t = setTimeout(() => {
      const tgt = f.kind === 'rec' ? f.r : f.d; if (tgt.lat == null) return
      m.setView([tgt.lat, tgt.lng], 17); markers.current.get(f.kind === 'rec' ? 'rec' + f.r.key : f.kind + f.d.id)?.openPopup()
    }, 200)
    return () => clearTimeout(t)
  }, [s.focus, print])

  return (
    <div className={print ? 'map-wrap print' : 'map-wrap'}>
      <div ref={box} className="map" />
      {hot.length > 0 && (
        <div className={showList ? 'hot-box' : 'hot-box folded'}>
          <div className="hot-head">
            <span className="hot-title">Hotspots · people seen</span>
            {!showList && <span className="hot-top">{hot.length} {hot.length === 1 ? "place" : "places"}</span>}
            {!print && <button type="button" className="hot-fold" onClick={toggleHot} aria-expanded={showList}
              aria-label={showList ? 'Collapse the hotspot list' : 'Expand the hotspot list'} title={showList ? 'Collapse' : 'Expand'}>
              <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d={showList ? 'M2.5 7.5 6 4l3.5 3.5' : 'M2.5 4.5 6 8l3.5-3.5'} /></svg>
            </button>}
          </div>
          {showList && <>
          <div className="hot-key"><span>Fewer</span><i>{HEAT.map(c => <b key={c} style={{ background: c }} />)}</i><span>Most</span></div>
          <ol>
            {hot.slice(0, print ? 6 : 5).map((h, i) => (
              <li key={h.key}>
                <button type="button" onClick={() => focusHot(h)} tabIndex={print ? -1 : 0} title={`${h.label}: ${groupsText(h.groups)}`}>
                  <span className="hot-sw" style={{ background: heatColor(h.people / hotMax), color: h.people / hotMax > 0.6 ? '#fff' : '#5a0a0f' }}>{i + 1}</span>
                  <span className="hot-name">{h.label}<small>{groupsText(h.groups)}</small></span>
                  <b>{h.people}</b>
                </button>
              </li>
            ))}
          </ol>
          {hot.length > (print ? 6 : 5) && <div className="hot-more">+ {hot.length - (print ? 6 : 5)} more places</div>}
          </>}
        </div>
      )}
      <div className="map-key">
        {BUSINESS_UNITS.filter(b => !s.units || s.units.has(b.key)).map(b => <span key={b.key}><i style={{ background: b.color }} />{b.label}</span>)}
        {nDevs > 0 && DEVICE_STATUS.map(c => <span key={c.key}><i className="sq" style={{ background: c.color }} />{c.label}</span>)}
        {showDevs.alm.length > 0 && <span><svg viewBox="0 0 24 24" width="11" height="11"><path d={GLYPH.alm} /></svg>Alarm</span>}
        {showDevs.cam.length > 0 && <span><svg viewBox="0 0 24 24" width="11" height="11"><path d={GLYPH.cam} /></svg>Camera</span>}
      </div>
    </div>
  )
}
