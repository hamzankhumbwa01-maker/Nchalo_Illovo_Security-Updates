// ═════════════════════════════════════════════════════════════════════════════
// EVERY DATASET THE DAILY REPORT USES — all taken from the Spatial Intelligence app.
// Change a link here and the whole report follows.
// ═════════════════════════════════════════════════════════════════════════════
export const DATA_HOME = 'https://hamza-nkhumbwa.github.io/galanwra/'

export const SOURCES = {
  // incident register (Supabase, same table the Activities tab writes to)
  activityTable: 'activity_sightings',
  profilesTable: 'profiles',                                   // role of each signed-in user
  // estate fields, one file; each field's farm is in Farm_Num, its number in ID
  fields:   DATA_HOME + 'illovofields.geojson',
  // alarms and CCTV cameras: Business Unit, Area, Location, Lat, Long, and a status column
  // (Alarm Status / Camera Status / Status). Statuses: Working, Not working, Disconnected (any spelling)
  alarms:   DATA_HOME + 'Alarms.csv',
  cameras:  DATA_HOME + 'Camera.csv',
  // logos
  illovoLogo: DATA_HOME + 'illovologo.png',
  ownLogo:    DATA_HOME + 'wwjdlogo.png',
  // places that reports name
  villages: DATA_HOME + 'Alumendavillages.geojson',
  routes:   DATA_HOME + 'routes.geojson',
}

// Estate features (same as the Features tab). `place` = the columns that name a place in reports.
export const FEATURE_DEFS = [
  { key: 'Pumps',   label: 'Pumps',   url: DATA_HOME + 'pumps.geojson',        color: '#ff9f1c', fields: [['ID', 'ID']],                          pick: 'ID',         place: ['ID'] },
  { key: 'Dams',    label: 'Dams',    url: DATA_HOME + 'alldamz.geojson',      color: '#00b4d8', fields: [['CAPTION', 'Caption'], ['AREA', 'Area']], pick: 'CAPTION',    place: ['CAPTION'] },
  { key: 'Roads',   label: 'Roads',   url: DATA_HOME + 'estate_roads.geojson', color: '#ffd166', fields: [['CAPTION', 'Caption']],                pick: 'CAPTION',    place: ['CAPTION'] },
  { key: 'Housing', label: 'Housing', url: DATA_HOME + 'housing.geojson',      color: '#d77bff', fields: [['ID', 'ID'], ['layer', 'Layer']],      pick: 'layer',      place: ['layer'] },
  { key: 'Canals',  label: 'Canals',  url: DATA_HOME + 'all_canals.geojson',   color: '#4895ef', fields: [['Canal_Type', 'Canal type']],          pick: 'Canal_Type', place: ['ID'] },
]

// Base maps (Google Hybrid first, as in the main app)
export const BASEMAPS = {
  'Google Hybrid':    { url: 'https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', subdomains: ['mt0', 'mt1', 'mt2', 'mt3'], maxZoom: 22, attribution: 'Imagery © Google' },
  'Google Satellite': { url: 'https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', subdomains: ['mt0', 'mt1', 'mt2', 'mt3'], maxZoom: 22, attribution: 'Imagery © Google' },
  'Google Streets':   { url: 'https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', subdomains: ['mt0', 'mt1', 'mt2', 'mt3'], maxZoom: 22, attribution: 'Map © Google' },
  'OpenStreetMap':    { url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', subdomains: ['a', 'b', 'c'], maxZoom: 19, attribution: '© OpenStreetMap contributors' },
}

export const TZ = 'Africa/Blantyre'

export const CREDIT = '© 2026 Spatial Intelligence. All Rights Reserved. Developed and Maintained by Hamza Nkhumbwa'
