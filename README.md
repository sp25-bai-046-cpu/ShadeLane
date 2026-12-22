<div align="center">

# 🌳 ShadeLane

### The walking route that knows where the shade will be when you get there.

**Heat-aware pedestrian navigation for Lahore.** ShadeLane models every building and tree in the neighbourhood, casts their shadows for the exact minute you'll walk past, and picks the route that keeps you cool in June and warm in December.

![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![NetworkX](https://img.shields.io/badge/NetworkX-graph%20search-2C5BB4)
![Shapely](https://img.shields.io/badge/Shapely-geometry-6A4CE2)
![MapLibre](https://img.shields.io/badge/MapLibre%20GL-3D%20map-396CB2?logo=maplibre&logoColor=white)
![Real data](https://img.shields.io/badge/data-100%25%20real%2C%20no%20guesses-00A86B)

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/sp25-bai-046-cpu/ShadeLane)

<img src="docs/hero.jpg" alt="ShadeLane: a 3D map of LDA Avenue, Lahore, with a shaded walking route, water points and the feels-like temperature panel" width="100%">

</div>

---

## 🔥 The problem

Lahore summers reach **45°C+**, and a heatwave in Karachi in 2015 killed more than 1,200 people. Yet every navigation app answers the same question: *what's the fastest way?* None of them asks *what's the most bearable way?*

On a June afternoon, the sunny side of a street can **feel 9°C hotter** than the shady side. In December it flips: the shade is the uncomfortable part, and the sun is what you want.

<p align="center">
  <img src="docs/sun-vs-shade.svg" alt="Chart: feels-like temperature in sun vs shade by hour. In June the sun peaks at 50°C while shade stays near 42°C. In December the sun reaches 20°C at 11 AM while shade is only 13.5°C." width="100%">
</p>

ShadeLane turns that into a routing decision.

## ✨ What makes it different

| | |
|---|---|
| ⏱️ **Time-dependent shadows** | Shadows move while you walk. ShadeLane works out *when* you'll reach every street, based on your pace, and uses the shade at **that** minute, not at the moment you left. |
| 🌡️ **Season-aware, automatically** | No "summer mode" switch. It reads live weather, computes how hot the sun and the shade feel (UTCI), and picks **cool**, **warm** or **direct** routing on its own. |
| 🚶 **Walking pace matters** | *Strolling*, *Normal* or *Briskly*. A brisk walker and a slow one leaving together can get **completely different routes** (example below). |
| 🏙️ **A real 3D city** | 5,624 buildings with satellite-measured heights and 3,065 tree canopies, rendered in 3D with live shadows. |
| 💧 **Water stops** | 14 verified drinking-water points (mosques, a tube well, RO plants). On a hot day, routes that pass one count as cooler. |
| 🧭 **Turn-by-turn + live GPS** | Directions, hour-by-hour comfort chart, "best time to leave" and a live walking mode. |

## 🚶 Same start, same time, different pace, different route

COMSAT University → LDA Avenue, **15 June, 5:30 PM**:

<table>
<tr>
<td width="50%"><img src="docs/pace-strolling.jpg" alt="Strolling route"></td>
<td width="50%"><img src="docs/pace-briskly.jpg" alt="Briskly route"></td>
</tr>
<tr>
<td><b>Strolling</b> · 58 min · 3.12 km · 59% sun<br>Arrives after 6 PM, when long evening shadows already cover the main road, so the direct way is fine.</td>
<td><b>Briskly</b> · 34 min · 3.23 km · <b>45% sun</b><br>Walks while the sun is still strong, so it cuts through the narrow streets of Khizrabad, where buildings cast shade. That means 23% less sun for 1 extra minute.</td>
</tr>
</table>

## ❄️ And in winter, it hunts for sunshine

<img src="docs/winter.jpg" alt="Winter morning: ShadeLane picks the sunnier route and suggests leaving at 11 AM for a warmer walk" width="100%">

December, 10 AM, 7°C outside: *"1 min longer than the fastest way, with more sun to keep you warm. Leaving at 11:00 AM feels 4° warmer."*

---

## 🧠 How it works

```mermaid
flowchart TB
    subgraph DATA["📦 Real-world data"]
        direction LR
        OSM["🗺️ OpenStreetMap<br/>streets · places"]
        GOB["🏢 Google Open Buildings<br/>+ 2.5D heights"]
        MS["🏗️ Microsoft<br/>ML Buildings"]
        META["🌳 Meta / WRI<br/>tree canopy v2"]
        WP["💧 14 water<br/>points"]
        WX["🌦️ Open-Meteo<br/>live weather"]
        OSM ~~~ GOB ~~~ MS ~~~ META ~~~ WP ~~~ WX
    end

    subgraph ENGINE["⚙️ engine.py"]
        direction LR
        SUN["☀️ Sun position<br/>pvlib SPA"] --> SHADOW["🌓 Shadow casting<br/>Shapely + STRtree"]
        SUN --> HEAT["🌡️ Feels-like heat<br/>UTCI"]
        SHADOW --> ROUTE["🧭 Time-dependent<br/>Dijkstra"]
        HEAT --> ROUTE
    end

    DATA ==> ENGINE
    ENGINE ==> API["⚡ FastAPI · main.py"] ==> UI["🗺️ MapLibre 3D web app"]
```

### The routing algorithm

The street network is a graph: every intersection is a node and every street segment is an edge. ShadeLane runs a **time-dependent Dijkstra search**. Each node remembers the time the walker arrives there, so each street is scored with the shadows and heat **at the moment the walker reaches it**.

```mermaid
flowchart TD
    A["Pop the closest intersection from the heap<br/>(and the time you'd arrive there)"] --> B["Look up the 15-minute slot<br/>for that arrival time"]
    B --> C["For each street leaving it:<br/>sun % = how much of the sidewalk is in shadow"]
    C --> D["discomfort = how far the feels-like temperature<br/>is outside the 18–26°C comfort band"]
    D --> E["cost = walk time × (1 + α × discomfort)<br/>−40% near a water point when it's hot"]
    E --> F{"Cheaper than the best<br/>known way to the next node?"}
    F -- yes --> G["Push it with its new<br/>arrival time"] --> A
    F -- no --> A
```

- **α** comes from the walker profile: *Standard* 1, *Sensitive* 2, *High risk* 3.
- **Detour budget:** if the comfortable route is more than *N* minutes slower than the fastest one (you choose N), α is halved and the search runs again.
- **Mode is automatic:** if the sun is the problem (summer), discomfort favours shade. If the shade is the problem (winter), it favours sun. If both are comfortable, you get the direct route.

### The physics

| Step | Method |
|---|---|
| Sun position | NREL **Solar Position Algorithm** (pvlib) |
| Shadow of a building or tree | footprint shifted by `height / tan(sun elevation)` away from the sun, then the convex hull of both. Vectorised for all 8,700 shapes at once. |
| Shade on a street | sample points along both sidewalks, query an **STRtree** spatial index: sun % = points not in any shadow |
| How hot it feels | **UTCI** (Universal Thermal Climate Index) from temperature, humidity, wind and solar radiation, computed separately for sun and shade |
| Speed | shadows for each 15-minute slot are cached (~0.3 s per slot), so a route takes 1–7 s |

## 📊 The data: real, cited, no guesses

| Layer | Source | Count |
|---|---|---|
| Street network | OpenStreetMap via OSMnx | 4,120 segments |
| Area | Official LDA Avenue boundary + COMSATS campus (OSM) | ~4 km² |
| Building footprints | Google Open Buildings (≥70% confidence) + OSM | 5,343 |
| Newer buildings | Microsoft ML Buildings (Overture Maps, Dec 2026), each confirmed by Google's 2023 imagery | +281 |
| Building heights | Google **Open Buildings 2.5D Temporal** (0.5 m pixels, 2023); OSM floor counts where mapped | every building |
| Trees | Meta + WRI **Canopy Height Maps v2** (DINOv3, 2026) | 3,065 canopies |
| Weather | Open-Meteo live hourly forecast | live |
| Water points | OSM + Overture Places + manual verification | 14 |

Anything that couldn't be verified was left out: 145 Microsoft-only shapes with no second source and no measured height were dropped, not guessed.

## 🚀 Run it

**In the browser:** click **Open in GitHub Codespaces** above. It installs and starts by itself.

**Locally** (Python 3.10+):

```bash
pip install -r requirements.txt
python main.py
```

Open **http://localhost:8000**. The `data/` folder ships pre-built, so `prepare_data.py` is only needed to rebuild it.

> **Demo tip:** use the date picker under *Leaving at* to try a summer day in winter (and vice versa). Today uses live weather. Any other date uses that month's average Lahore weather, clearly labelled.

## 🗂️ Project structure

```
ShadeLane/
├── engine.py          # the brain: sun, shadows, UTCI heat, time-dependent routing, directions
├── main.py            # FastAPI server: /api/route, /api/shadows, /api/weather, /api/search …
├── prepare_data.py    # one-off data pipeline: OSM, Google, Microsoft, Meta → data/
├── data/              # pre-built streets, buildings, trees, water points, boundary
├── static/            # MapLibre 3D web app (index.html, app.js)
└── docs/              # screenshots, chart, and a detailed step-by-step guide (Roman Urdu)
```

## ⚠️ Honest limitations

- Building heights and tree canopies come from AI models run on satellite imagery: close, but not surveyed (about ±2.6 m against OSM-mapped buildings).
- Tree imagery is from 2020, and building imagery from 2023.
- Shade comes from buildings and trees only, not awnings, walls or umbrellas.
- The comfort band (UTCI 18–26°C) is a design choice. 26°C is the official UTCI heat-stress threshold.
- It covers one neighbourhood for now. The pipeline is generic, but other areas need their data rebuilt.

## 🛣️ Where it could go

- 🏙️ **City heat map for planners:** which streets have no shade, and where trees would help most.
- 🛵 **Delivery riders:** heat-safe routing for people who spend all day outside.
- 📱 **Mobile app** with heatwave alerts for high-risk walkers.
- 🌍 **Any hot city:** the same pipeline works wherever Google, Microsoft and Meta have coverage.

---

<div align="center">

Built as a semester project at **COMSATS University Islamabad, Lahore Campus**.<br>
Detailed walkthrough of every step: [docs/GUIDE_ROMAN_URDU.md](docs/GUIDE_ROMAN_URDU.md)

</div>
