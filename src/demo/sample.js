import CSV from './Camera.sample.csv?raw'

// Sample data for demo mode (no Supabase keys, or ?demo in the address).
// Alarms: the real point list with three set faulty. Cameras: made-up points beside them.
export const demoAlarmCsv = CSV
  .replace('113 Pump Station,-16.275478,34.896015,Working', '113 Pump Station,-16.275478,34.896015,Disconnected')
  .replace('290 Pump Station,-16.228963,34.851414,Working', '290 Pump Station,-16.228963,34.851414,Not_Functional')
  .replace('Kalulu Water Treatment,-16.241623,34.91179,Working', 'Kalulu Water Treatment,-16.241623,34.91179,Not Working')

export const demoCameraCsv = (() => {
  const lines = CSV.replace(/\r/g, '').trim().split('\n').slice(1)
  const out = ['Business Unit,Area,Location,Lat,Long,Camera Status']
  lines.forEach((l, i) => {
    if (i % 2) return
    const [bu, area, loc, lat, lng] = l.split(',')
    const st = i % 14 === 6 ? 'Not working' : i % 10 === 4 ? 'Disconnected' : 'Working'
    out.push([bu, area, `${loc} CCTV`, (+lat + 0.0012).toFixed(6), (+lng + 0.0012).toFixed(6), st].join(','))
  })
  out.push('South,,Alumenda Gate CCTV,-16.3302,34.8735,Working', 'South,,Alumenda Stores CCTV,-16.3318,34.8701,Disconnected', 'North,3,Area 3 Workshop CCTV,-16.1801,34.9262,Working')
  return out.join('\n')
})()

export function demoRecords() {
  const H = 3600e3, now = Date.now()
  const mk = (i, h, item, action, arrests, unitBU, area, place, lat, lng) => {
    const actions = action.split('; ')
    return { key: 'D' + i, id: i, at: now - h * H, timeKnown: true, item, action: actions.join(' + '), actions, arrests, unitBU, area,
      placeKey: place.toLowerCase(), place, placeLabel: place, lat, lng, comments: '' }
  }
  return [
    mk(1, 2, 'Cane from fields', 'Theft; Arrested', 2, 'East', '1', '1142', -16.262, 34.893),
    mk(2, 5, 'Hosepipes', 'Recovered; Arrested', 1, 'West', '2', 'Dam 66', -16.231, 34.853),
    mk(3, 7, 'Cane from fields', 'Recovered', 0, 'SOUTH', 'Alumenda', 'Alumenda compound', -16.330, 34.874),
    mk(4, 9, 'Trespassing', 'Attempted theft', 0, 'North', 'Area 3&4', '3105', -16.183, 34.921),
    mk(5, 12, 'Cane', 'Malicious fire', 0, 'East', '1', '1210', -16.252, 34.904),
    mk(6, 14, 'Worker injured at pump', 'Safety', 0, 'East', '1', '112 Pump Station', -16.2716, 34.9024),
    mk(7, 20, 'Sprinklers', 'Theft', 0, 'Not stated', '', 'Dam 66', null, null),
    mk(8, 26, 'Cable', 'Theft; Recovered; Arrested', 3, 'South', '', 'Alumenda compound', -16.331, 34.871),
    mk(9, 30, 'Fuel', 'Confiscation', 0, 'West', '2', '411 Pump Station', -16.238, 34.843),
    mk(10, 40, 'Cane from fields', 'Theft', 0, 'Not stated', '', 'Unknown place', null, null),
    mk(11, 47, 'Iron sheets', 'Theft', 0, 'Area 2', '', '260', -16.222, 34.866),
    mk(12, 60, 'Fuel', 'Theft; Arrested', 1, 'North', '', '3301', -16.175, 34.930),
  ]
}
