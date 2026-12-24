# Thor — weather graphs

An HTML5 rebuild of the old WeatherSpark Flash dashboard (2010–2016). "Thor" was the
codename of the original Flash app (`thor_mq_*.swf`). It is a static web app with no build
step and no API keys, installable on Android as a PWA.

## Running it

```sh
cd ~/projects/claude/weather/app
python3 -m http.server 8765
# open http://localhost:8765/
```

The service worker is skipped on `localhost`, so edits show up on reload. On any other host
it caches the app shell for offline use: bump `VERSION` in `sw.js` after changing files.

## On Android

Chrome only installs a PWA ("Add to Home screen" → standalone app) from an HTTPS origin.
Any static host works: GitHub Pages, Netlify, or `tailscale serve` from tortuga. Copy the
whole `app/` folder. A Capacitor wrapper could turn it into a real APK later if that's ever
wanted; the code needs no changes for that.

## What it does

- **One zoomable graph from 1940 to +16 days.** Drag to pan, scroll/pinch/double-click to
  zoom, hover or tap for a readout. Up to 21 days it shows hourly data, beyond that daily.
- **Forecast:** Open-Meteo "best match" (selectable) in red, with a shaded likely range
  (10–90% and 25–75%) on temperature and wind. The range pools 161 ensemble members from
  five centres (ECMWF, ICON, GFS, GEM, UKMO) with seven deterministic models, each system
  weighted equally. The individual models can also be shown as thin lines.
- **Layout:** drag the line under a graph to resize it; reorder graphs in the Graphs menu.
  On touch screens resizing is off until switched on in that menu, so panning can't do it.
- **Past:** ERA5 reanalysis via Open-Meteo's archive API (hourly from 1940), in black.
- **Climate bands:** grey bands behind the temperature, from ERA5 since 2010. In hourly
  views they follow the time of day (percentiles of the hourly temperature, as the
  original did); in daily views they show the typical daily range.
- **Long views:** daily range envelope plus a 1-year running mean (the old "global
  warming" view), share of wet days, per-pixel aggregation.
- **Panes:** sky/cloud strip, precipitation probability, temperature (with weather
  icons, feels-like, dew point, daily max/min labels), precipitation amount, rain totals,
  wind with direction arrows and gusts; optional humidity, pressure, cloud layers, UV,
  visibility, snow depth.
- **Rain totals:** a ramp per rain event with its total on top. Four dry hours end an event,
  and midnight doesn't, so 6pm–4am rain is one total. Rain lasting over 36 hours is split by
  day (a first or last part under 6 hours joins its neighbour). Hovering adds the calendar
  day's total. In daily views it shows precipitation since 1 January against the average.
- **Dark mode:** follows the device by default. The ☀/☾ buttons override it; Theme in the
  Graphs menu goes back to matching the device.
- **Radar map:** Leaflet + OpenStreetMap with RainViewer radar playback (last ~2 hours,
  global). Click the map to pick a location.

## Data and limits

| Source                       | Used for                          | Notes                                       |
| ---------------------------- | --------------------------------- | ------------------------------------------- |
| api.open-meteo.com           | forecast, 14 past days, models    | free, non-commercial, CC BY 4.0             |
| ensemble-api.open-meteo.com  | five ensembles (uncertainty)      | 161 members, refreshed every 3 hours        |
| archive-api.open-meteo.com   | hourly/daily history, climate     | metered: days/14 × vars/10 per call         |
| geocoding-api.open-meteo.com | place search                      |                                             |
| nominatim.openstreetmap.org  | names for map clicks / GPS        | light use only                              |
| api.rainviewer.com           | radar tiles                       | free tier: one colour scheme, zoom ≤ 7      |

Open-Meteo's free tier allows 600 weighted calls/minute, 5,000/hour and 10,000/day, per
IP address. `js/api.js` schedules requests by priority inside a rolling per-minute
budget; if Open-Meteo reports a limit, that server is paused until the reset time it
gives and the graph says so. Everything older than the current year is cached in
IndexedDB permanently, and history is only fetched for what you actually scroll to.

Rough costs: a new location is about 200 calls once (forecast, ensemble, and 16 years of
hourly climate data); keeping the page open costs about 35 calls an hour in refreshes.
Browsing history is about 50 calls per year viewed hourly, and about 50–200 per decade
viewed daily. The Graphs menu shows today's total from this browser.

## Files

| File            | What                                                                 |
| --------------- | -------------------------------------------------------------------- |
| `js/main.js`    | app shell: search, locations, units, menus, presets                  |
| `js/graph.js`   | canvas graph engine: layout, ticks, pan/zoom/pinch, crosshair        |
| `js/panes.js`   | the individual graphs                                                |
| `js/data.js`    | per-location dataset: forecast, history, daily aggregation, climate  |
| `js/rain.js`    | rain events (dry-gap rule) and accumulation since 1 January          |
| `js/api.js`     | Open-Meteo/Nominatim calls, rate-limit scheduler, cache wrapper      |
| `js/map.js`     | Leaflet map + RainViewer radar playback                              |
| `js/tz.js`      | location time-zone maths (independent of the browser's zone)         |
| `js/sun.js`     | sunrise/sunset for night shading                                     |
| `js/icons.js`   | weather icons drawn as vector layers (sun/moon, cloud, precip)       |
| `js/units.js`   | unit conversion                                                      |
| `js/store.js`   | IndexedDB cache + settings                                           |

Debug handle in the browser console: `thor.ds`, `thor.graph`, `thor.settings`.
