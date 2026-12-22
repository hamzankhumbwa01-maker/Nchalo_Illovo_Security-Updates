# Security Daily Update

A web app of its own for the daily security report. It reads the same data as the Spatial Intelligence app and changes nothing in it.

## Where the data comes from

All links are in `src/sources.js`:

| What | Source |
|---|---|
| Incidents | Supabase table `activity_sightings` (what the Activities tab records) |
| User roles | Supabase table `profiles` |
| Fields | `illovofields.geojson` |
| Alarms | `Alarms.csv` (Business Unit, Area, Location, Lat, Long, Alarm Status) |
| Cameras | `Camera.csv` (same columns; the status column may be called Camera Status, Alarm Status or Status) |
| Logos | `illovologo.png` (top left, and top of every printed page), `wwjdlogo.png` (footer credit) |
| Places named in reports | `pumps`, `alldamz`, `estate_roads`, `housing`, `all_canals`, `Alumendavillages`, `routes` (.geojson) |
| Base map | Google Hybrid (Satellite, Streets and OpenStreetMap in the layer switch) |

`src/ActivityModule.jsx` is a copy of the main app's file. The report uses it to place every incident on the map the same way the Activities tab does. If you change that file in the main app, copy it here too.

## Run it on your computer

```
npm install
copy .env.example .env      (then put in the same two Supabase values as the main app)
npm run dev
```

Without a `.env` file, or with `?demo` at the end of the address, the app opens with sample reports.

## Put it online (GitHub Pages)

1. Make a new repository, for example `security-daily`, and push this folder to it.
2. In the repository, go to **Settings → Secrets and variables → Actions** and add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
3. In **Settings → Pages**, set the Source to **GitHub Actions**.
4. Every push to `main` then publishes the app at `https://hamza-nkhumbwa.github.io/security-daily/`.

If the app is on the same GitHub Pages address as the main app, people who are already signed in there are signed in here too.

## Who can open it

Managers, pilots and admins sign in with the e-mail and password of their Spatial Intelligence account. Guards and MRT see a short message instead.

## Using it

- **Period:** choose 24 h, 48 h, 72 h or 7 days at the top.
- **Show on the map:** tick any business unit in a chart, a camera status, or a bar segment. Clicking a top tile shows that whole category. "All incidents" or "Clear ticks" goes back to every incident.
- **Expand:** any box opens full screen. The map opens as a large map. A chart opens with the list of its reports, and the cameras open with every camera listed, faults first. "Show on map" in a list zooms to that report or camera.
- **Print / PDF:** choose all business units or only some, the period, and whether the map shows every incident or only what is ticked. You get two A4 landscape pages: the map first, then the charts, alarms and cameras, each with the Illovo logo at the top and the credit line at the bottom. Choose "Save as PDF" as the printer to get a PDF.
- **People seen and hotspots:** when a report is recorded in Activities with a "People seen" number, the report adds it up per field (or per dam, village or other place). Those places are coloured on the map from faint red (fewest people) to deep red (most), with a ranked list on the map. Untick "Hotspots" above the map to hide them. Needs `activity_people.sql` run once in Supabase.
- **Safety and fires:** record them in Activities with the **Safety** and **Malicious fire** actions.
