"""
Saara hisaab-kitaab isi file mein hai:
  STEP 2: sooraj ki position aur saaye        -> sun_position(), shadows()
  STEP 3: "feels like" garmi (UTCI)           -> get_weather(), heat()
  STEP 4: fastest aur coolest route            -> find_routes()

Sab kaam meters mein hota hai (UTM zone 43N), aur map ke liye wapis lat/lng mein badalta hai.
"""

import csv
import heapq
import json
import math
import re
import time
from datetime import datetime, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

import networkx as nx
import numpy as np
import osmnx as ox
import pandas as pd
import pvlib
import requests
import shapely
from pyproj import Transformer
from pythermalcomfort.models import solar_gain, utci
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import transform, unary_union

# ---------- Settings ----------
DATA = "data"
BBOX = (74.1866, 31.3977, 74.2321, 31.4328)  # west, south, east, north: LDA Avenue + COMSATS ka bahar wala dabba
AREA_BUFFER = 30         # hadd se 30 m bahar tak (hadd wali sarkein bhi aa jayein)
CENTER = (31.4006, 74.2107)                  # COMSATS Lahore (lat, lng)
TZ = ZoneInfo("Asia/Karachi")
WALK_SPEED = 1.25        # meter per second (aam paidal raftaar)
PACE = {"slow": 0.9, "normal": 1.25, "fast": 1.6}   # raftaar (m/s): aaram se / aam / tez
ROUTE_SLOT = 15          # route par har 15 minute baad dhoop/saaya dobara: paidal ke pahunchne ke waqt ka
COMFORT = (18, 26)       # UTCI (°C) jis mein chalna aaram deh hai. Neeche = thand (dhoop achhi), upar = garmi (saaya achha)
SAMPLE_EVERY = 10        # har sarak par har 10 m par aik point check hota hai
SIDEWALK = 4             # paidal sarak ke kinare chalta hai: beech se 4 m left/right
TREE_HEIGHT = 6          # haath se draw kiye darakht ki height (m), agar file mein na ho
TREE_RADIUS = 3          # haath se draw kiye darakht ke taaj (crown) ka radius (m)
ALPHA = {"normal": 1, "sensitive": 2, "high_risk": 3}  # user type -> garmi se kitna bachna hai
WATER_REACH = 50         # pani ka point sarak se itne meter ke andar ho to woh sarak "pani wali" hai
WATER_BONUS = 0.4        # pani wali sarak par dhoop ki garmi ka bojh 40% kam gino (ruk kar pani pee sakte hain)

to_m = Transformer.from_crs("EPSG:4326", "EPSG:32643", always_xy=True).transform    # lng/lat -> meter
to_ll = Transformer.from_crs("EPSG:32643", "EPSG:4326", always_xy=True).transform   # meter -> lng/lat

# Data jo load() bharta hai
G = None            # sarkon ka graph (meters mein)
EDGES = []          # har sarak: (u, v, key, left kinare ke points, right kinare ke points)
BUILDINGS = []      # (shape meters mein, height)
TREES = []          # darakht: (taaj ki shape meters mein, height)
BUILDINGS_GEOJSON = None
AREA = None         # LDA Avenue + COMSATS ki asal hadd (meters mein), data/area.geojson se
PLACES = []         # apne ilaqe ki naam wali jagahein: (naam, lat, lng) -> search ke liye
WATER = []          # pani ke points (data/water_points.csv): masjid, tanki, RO plant, dukaan, tube well
NEAR_WATER = {}     # har sarak (u, v, k) -> us ke 50 m ke andar wale pani ke points (WATER ke index)


def load():
    """Server shuru hote hi data/ folder se sab kuch memory mein le aana."""
    global G, EDGES, BUILDINGS, TREES, BUILDINGS_GEOJSON, PLACES, AREA, WATER, NEAR_WATER
    AREA = area_shape()
    G = ox.project_graph(ox.load_graphml(f"{DATA}/streets.graphml"), to_crs="EPSG:32643")

    EDGES = []
    for u, v, k, d in G.edges(keys=True, data=True):
        line = d.get("geometry") or LineString([(G.nodes[u]["x"], G.nodes[u]["y"]),
                                                (G.nodes[v]["x"], G.nodes[v]["y"])])
        d["geometry"] = line
        EDGES.append((u, v, k, sample(line, SIDEWALK), sample(line, -SIDEWALK)))

    with open(f"{DATA}/buildings.geojson") as f:
        BUILDINGS_GEOJSON = json.load(f)
    BUILDINGS = [(transform(to_m, shape(b["geometry"])), b["properties"]["height"])
                 for b in BUILDINGS_GEOJSON["features"]]

    with open(f"{DATA}/trees.geojson") as f:
        TREES = []
        for t in json.load(f)["features"]:
            geom = transform(to_m, shape(t["geometry"]))
            height = (t.get("properties") or {}).get("height", TREE_HEIGHT)
            if geom.geom_type in ("Polygon", "MultiPolygon"):   # satellite se mila taaj (crown)
                TREES.append((geom, height))
            elif geom.geom_type == "Point":                      # haath se: aik darakht
                TREES.append((geom.buffer(TREE_RADIUS), height))
            elif geom.geom_type == "LineString":                 # haath se: darakhton ki line, har 8 m par aik
                TREES += [(geom.interpolate(d).buffer(TREE_RADIUS), height)
                          for d in np.arange(0, geom.length + 1, 8)]
    PLACES = load_places()
    WATER, NEAR_WATER = load_water()
    print(f"Loaded: {G.number_of_edges()} street segments, {len(BUILDINGS)} buildings, {len(TREES)} trees, "
          f"{len(PLACES)} places, {len(WATER)} water points ({len(NEAR_WATER)} streets near water)")


def load_water():
    """data/water_points.csv parho, aur har sarak ke 50 m ke andar wale pani ke points yaad rakho."""
    water = []
    with open(f"{DATA}/water_points.csv") as f:
        for row in csv.DictReader(line for line in f if not line.startswith("#")):
            lat, lng = float(row["lat"]), float(row["lng"])
            water.append({"name": row["name"], "type": row["type"], "lat": lat, "lng": lng,
                          "point": Point(to_m(lng, lat))})
    near = {}
    for u, v, k, d in G.edges(keys=True, data=True):
        ids = [i for i, w in enumerate(water) if d["geometry"].distance(w["point"]) <= WATER_REACH]
        if ids:
            near[(u, v, k)] = ids
    return water, near


def water_geojson():
    """Map par pani ke points dikhane ke liye."""
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [w["lng"], w["lat"]]},
         "properties": {"name": w["name"], "type": w["type"]}} for w in WATER]}


def sample(line, side):
    """Sarak ke aik kinare (beech se `side` meter) par har 10 m par aik point."""
    edge_line = line.offset_curve(side) if line.length > 1 else line
    if edge_line.is_empty or edge_line.length == 0:
        edge_line = line
    count = max(2, int(edge_line.length // SAMPLE_EVERY) + 1)
    points = [edge_line.interpolate(i / (count - 1), normalized=True) for i in range(count)]
    return np.array([[p.x, p.y] for p in points])


# ---------- STEP 2: sooraj aur saaye ----------

def sun_position(when):
    """pvlib se sooraj ki unchai (elevation) aur simt (azimuth) degrees mein."""
    pos = pvlib.solarposition.get_solarposition(pd.DatetimeIndex([when]), CENTER[0], CENTER[1])
    return float(pos["apparent_elevation"].iloc[0]), float(pos["azimuth"].iloc[0])


def shadow_of(footprint, height, elevation, azimuth):
    """Saaya = building ki shape ko sooraj ki ulti taraf (height / tan(elevation)) meter kheenchna."""
    length = height / math.tan(math.radians(elevation))
    length = min(length, 200)  # subah/shaam saaye bohat lambe ho jaate hain, had laga di
    dx = -length * math.sin(math.radians(azimuth))   # ulti taraf
    dy = -length * math.cos(math.radians(azimuth))
    moved = shapely.affinity.translate(footprint, dx, dy)
    return shapely.convex_hull(shapely.union(footprint, moved))


@lru_cache(maxsize=64)
def shadows(date_str, minutes):
    """Kisi din ke kisi waqt (aadhe ghante ke slot) ke saare saaye + har sarak ka sun %. Cache hota hai."""
    when = datetime.fromisoformat(date_str).replace(hour=minutes // 60, minute=minutes % 60, tzinfo=TZ)
    elevation, azimuth = sun_position(when)
    if elevation <= 2:  # sooraj nahi hai -> sab saaye mein
        return None, {(u, v, k): 0.0 for u, v, k, _, _ in EDGES}, elevation

    parts = [shadow_of(b, h, elevation, azimuth) for b, h in BUILDINGS]
    parts += [shadow_of(crown, h, elevation, azimuth) for crown, h in TREES]
    shade = unary_union(parts) if parts else None

    sun = {}
    for u, v, k, left, right in EDGES:
        if shade is None:
            sun[(u, v, k)] = 1.0
            continue
        # har kinare par: kitne points dhoop mein hain. Paidal zyada saaye wala kinara chunta hai.
        left_sun = 1 - shapely.contains_xy(shade, left[:, 0], left[:, 1]).mean()
        right_sun = 1 - shapely.contains_xy(shade, right[:, 0], right[:, 1]).mean()
        sun[(u, v, k)] = min(left_sun, right_sun)
    return shade, sun, elevation


@lru_cache(maxsize=64)
def walk_shade(date_str, minutes):
    """Saaye ka area + 4 m: paidal itna hat kar saaye wale kinare par chal sakta hai (map ke rang ke liye)."""
    shade, _, _ = shadows(date_str, minutes)
    return shade.buffer(SIDEWALK) if shade is not None else None


def slot(when):
    """Waqt ko qareebi aadhe ghante par le aana (cache ke liye)."""
    minutes = round((when.hour * 60 + when.minute) / 30) * 30
    return when.date().isoformat(), min(max(minutes, 0), 23 * 60 + 30)


def shadows_geojson(when):
    shade, _, _ = shadows(*slot(when))
    if shade is None:
        return {"type": "FeatureCollection", "features": []}
    shade = transform(to_ll, shade.simplify(0.5))
    return {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": mapping(shade), "properties": {}}]}


# ---------- Map ki 3D shakal (sirf dikhawa, hisaab par koi asar nahi) ----------

FLOOR = 3.2   # aik manzil ki aam unchai (m), khirkiyon ki patti banane ke liye


def part(geom, kind, base, top):
    """Aik 3D tukra: shape + kis cheez ka hissa hai + kahan se kahan tak uncha (m)."""
    return {"type": "Feature", "geometry": geom,
            "properties": {"kind": kind, "base": round(base, 2), "top": round(top, 2)}}


def to_map(geom_m):
    """Meter wali shape ko map ke lng/lat mein (0.1 m tak gol)."""
    return mapping(shapely.set_precision(transform(to_ll, geom_m), 1e-6))


@lru_cache(maxsize=1)
def buildings_3d():
    """Har building ko manzilon mein baant kar: deewar, khirkiyon ki patti, deewar ... aur upar chhat."""
    features = []
    for b in BUILDINGS_GEOJSON["features"]:
        geom, h = b["geometry"], b["properties"]["height"]
        floors = max(1, round(h / FLOOR)) if h >= 2.5 else 0
        level = 0.0
        for i in range(floors):
            floor_h = h / floors
            window_base, window_top = i * floor_h + 0.35 * floor_h, i * floor_h + 0.75 * floor_h
            features.append(part(geom, "wall", level, window_base))
            features.append(part(geom, "window", window_base, window_top))
            level = window_top
        features.append(part(geom, "wall", level, h))
        features.append(part(geom, "roof", h, h + 0.25))
    return {"type": "FeatureCollection", "features": features}


@lru_cache(maxsize=1)
def trees_3d():
    """Har darakht: bhoore tane (bare jhund mein har ~6 m par aik) aur 3 tah wala gol sa hara taaj."""
    features = []
    for crown, h in TREES:
        crown = crown.buffer(1).buffer(-1).simplify(0.4) or crown   # satellite pixels ke tez kone gol
        lower, upper = crown.buffer(-0.8), crown.buffer(-1.5)
        features.append(part(to_map(lower if not lower.is_empty else crown), "crown_low", 0.4 * h, 0.55 * h))
        features.append(part(to_map(crown), "crown", 0.55 * h, 0.85 * h))
        features.append(part(to_map(upper if not upper.is_empty else crown), "crown_top", 0.85 * h, h))
        x0, y0, x1, y1 = crown.bounds
        trunks = [Point(x, y) for x in np.arange(x0 + 3, x1, 6) for y in np.arange(y0 + 3, y1, 6)]
        trunks = [p for p in trunks if crown.contains(p)] or [crown.representative_point()]
        for p in trunks:
            features.append(part(to_map(p.buffer(0.3 + 0.03 * h, quad_segs=2)), "trunk", 0, 0.5 * h))
    return {"type": "FeatureCollection", "features": features}


# ---------- STEP 3: mausam aur garmi ----------

_weather_cache = {"time": 0, "data": None}


# Lahore ka aam mausam har mahine (Jan..Dec): din ka zyada temp, raat ka kam temp (°C), nami (%)
LAHORE_CLIMATE = [(19, 6, 70), (22, 9, 62), (28, 14, 55), (34, 20, 40), (39, 25, 35), (40, 28, 45),
                  (36, 27, 70), (35, 27, 75), (35, 24, 68), (32, 18, 60), (26, 11, 65), (21, 7, 70)]


def guess_weather(today):
    """Internet na ho to: is mahine ka aam Lahore mausam (subah 6 baje sab se thanda, 3 baje sab se garam)."""
    t_max, t_min, humidity = LAHORE_CLIMATE[today.month - 1]
    hours = []
    for h in range(24):
        warm = (1 + math.cos(math.pi * (h - 15) / 9)) / 2 if 6 <= h <= 24 else 0  # 0 = sab se thanda, 1 = sab se garam
        elevation, _ = sun_position(today.replace(hour=h, minute=0, second=0, microsecond=0))
        sun = math.sin(math.radians(elevation)) if elevation > 0 else 0
        hours.append({"temp": round(t_min + (t_max - t_min) * warm, 1), "humidity": humidity, "wind": 2,
                      "direct": round(900 * sun), "diffuse": round(120 * sun), "code": None})
    return hours


@lru_cache(maxsize=32)
def average_weather(day_iso):
    """Aaj ke ilawa kisi aur din (demo, jaise June): us mahine ka Lahore ka aam (average) mausam. Live nahi."""
    day = datetime.fromisoformat(day_iso).replace(tzinfo=TZ)
    return {"live": False, "average": True, "hours": guess_weather(day)}


def get_weather(day=None):
    """Open-Meteo se aaj ka ghante-war mausam. 10 minute tak cache.
    day = koi aur din ho to us mahine ka average mausam (average_weather)."""
    if day is not None and day != datetime.now(TZ).date():
        return average_weather(day.isoformat())
    if _weather_cache["data"] and time.time() - _weather_cache["time"] < 600:
        return _weather_cache["data"]
    try:
        resp = requests.get("https://api.open-meteo.com/v1/forecast", timeout=10, params={
            "latitude": CENTER[0], "longitude": CENTER[1], "timezone": "Asia/Karachi", "forecast_days": 1,
            "wind_speed_unit": "ms",
            "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m,direct_normal_irradiance,diffuse_radiation,weather_code",
        })
        resp.raise_for_status()
        hourly = resp.json()["hourly"]
        data = {"live": True, "hours": [
            {"temp": hourly["temperature_2m"][i], "humidity": hourly["relative_humidity_2m"][i],
             "wind": hourly["wind_speed_10m"][i], "direct": hourly["direct_normal_irradiance"][i],
             "diffuse": hourly["diffuse_radiation"][i],
             "code": hourly["weather_code"][i]} for i in range(24)]}
    except Exception as err:
        print("Open-Meteo nahi mila, is mahine ka andazan mausam use ho raha hai:", err)
        data = {"live": False, "hours": guess_weather(datetime.now(TZ))}
    _weather_cache.update(time=time.time(), data=data)
    return data


def heat(when, elevation):
    """Dhoop mein aur saaye mein UTCI ('feels like' °C), pythermalcomfort se."""
    w = get_weather(when.date())["hours"][when.hour]
    wind = max(0.5, w["wind"])
    # Saaye mein: radiant temperature ~ hawa ka temperature
    shade = utci(tdb=w["temp"], tr=w["temp"], v=wind, rh=w["humidity"], limit_inputs=False).utci
    sun = shade
    if elevation > 2 and w["direct"] > 0:
        # Dhoop mein: sooraj ki radiation jism ka radiant temperature barhati hai (SolarCal model)
        extra = solar_gain(sol_altitude=elevation, sharp=90, sol_radiation_dir=w["direct"],
                           sol_transmittance=1, f_svv=0.7, f_bes=0.5, asw=0.7, posture="standing").delta_mrt
        sun = utci(tdb=w["temp"], tr=w["temp"] + extra, v=wind, rh=w["humidity"], limit_inputs=False).utci
    return float(sun), float(shade), w


# ---------- STEP 4: routing ----------

def nearest_node(lat, lng):
    x, y = to_m(lng, lat)
    ids = list(G.nodes)
    xy = np.array([[G.nodes[n]["x"], G.nodes[n]["y"]] for n in ids])
    return ids[int(np.argmin(((xy - [x, y]) ** 2).sum(axis=1)))]


def discomfort(feels):
    """Aaram (COMFORT) se kitne °C bahar: garmi ho ya thand, dono takleef hain."""
    return max(0.0, feels - COMFORT[1]) + max(0.0, COMFORT[0] - feels)


def route_slot(when):
    """Waqt ko qareebi 15 minute par le aana (routing ke saaye cache hote hain)."""
    minutes = round((when.hour * 60 + when.minute) / ROUTE_SLOT) * ROUTE_SLOT
    return when.date().isoformat(), min(max(minutes, 0), 24 * 60 - ROUTE_SLOT)


_ALL = None     # sun_fast() ke liye: saari buildings/darakht ke kone aur saari sarkon ke kinaron ke points


@lru_cache(maxsize=256)
def sun_fast(date_str, minutes):
    """shadows() jaisa hi hisaab (har sarak ke zyada saaye wale kinare ka sun %), lekin saare saaye aik saath
    numpy se: saaya = building ke kone + sooraj ki ulti taraf sarkaye kone, dono ko gherne wali shakal."""
    global _ALL
    if _ALL is None:
        both = BUILDINGS + TREES
        hulls = shapely.convex_hull(np.array([g for g, _ in both]))
        xy, which = shapely.get_coordinates(hulls, return_index=True)
        sides = [side for _, _, _, left, right in EDGES for side in (left, right)]
        _ALL = ([(u, v, k) for u, v, k, _, _ in EDGES], np.array([h for _, h in both], dtype=float), xy, which,
                np.repeat(np.arange(len(sides)), [len(x) for x in sides]), shapely.points(np.vstack(sides)), len(sides))
    keys, heights, xy, which, owner, spots, count = _ALL
    when = datetime.fromisoformat(date_str).replace(hour=minutes // 60, minute=minutes % 60, tzinfo=TZ)
    elevation, azimuth = sun_position(when)
    if elevation <= 2:
        return {e: 0.0 for e in keys}, elevation
    length = np.minimum(heights / math.tan(math.radians(elevation)), 200)
    shift = -length[:, None] * [math.sin(math.radians(azimuth)), math.cos(math.radians(azimuth))]
    pairs = np.concatenate([which, which])
    order = np.argsort(pairs, kind="stable")
    shade = shapely.convex_hull(shapely.multipoints(np.vstack([xy, xy + shift[which]])[order], indices=pairs[order]))
    lit = np.ones(len(spots))
    lit[np.unique(shapely.STRtree(shade).query(spots, predicate="within")[0])] = 0
    share = np.bincount(owner, lit, count) / np.bincount(owner, minlength=count)
    return dict(zip(keys, np.minimum(share[0::2], share[1::2]).tolist())), elevation


@lru_cache(maxsize=256)
def moment(date_str, minutes):
    """Kisi waqt par: har sarak ka sun %, dhoop/saaye ka UTCI, aur dono ki takleef (discomfort)."""
    when = datetime.fromisoformat(date_str).replace(hour=minutes // 60, minute=minutes % 60, tzinfo=TZ)
    sun, elevation = sun_fast(date_str, minutes)
    utci_sun, utci_shade, _ = heat(when, elevation)
    return sun, utci_sun, utci_shade, discomfort(utci_sun), discomfort(utci_shade)


def edge_penalty(m, e):
    """Is sarak par chalne ki extra takleef (har 10°C = 1). Garmi mein dhoop buri, thand mein saaya bura.
    Garmi mein pani ke point ke 50 m andar wali sarak par takleef WATER_BONUS jitni kam (ruk kar pani pee sakte hain)."""
    sun, _, _, d_sun, d_shade = m
    s = sun[e]
    penalty = (s * d_sun + (1 - s) * d_shade - min(d_sun, d_shade)) / 10
    if e in NEAR_WATER and d_sun > d_shade:
        penalty *= 1 - WATER_BONUS
    return penalty


def best_path(a, b, start, speed, alpha):
    """Dijkstra, lekin waqt ke saath: har sarak par dhoop/saaya us waqt ka jab paidal wahan pahunchega.
    Cost = chalne ka waqt x (1 + alpha x takleef). alpha = 0 -> sirf sab se chhota raasta."""
    if alpha == 0:
        return nx.shortest_path(G, a, b, weight="length")
    heap, best, prev, done = [(0.0, 0.0, a)], {a: 0.0}, {}, set()
    while heap:
        cost, seconds, u = heapq.heappop(heap)
        if u in done:
            continue
        done.add(u)
        if u == b:
            break
        m = moment(*route_slot(start + timedelta(seconds=seconds)))    # paidal yahan kab pahunchega
        for v, edges in G[u].items():
            if v in done:
                continue
            for k, d in edges.items():
                walk = d["length"] / speed
                new = cost + walk * (1 + alpha * edge_penalty(m, (u, v, k)))
                if new < best.get(v, math.inf):
                    best[v], prev[v] = new, u
                    heapq.heappush(heap, (new, seconds + walk, v))
    if b not in done:
        raise nx.NetworkXNoPath("in do jagahon ke beech raasta nahi mila")
    path = [b]
    while path[-1] != a:
        path.append(prev[path[-1]])
    return path[::-1]


def timeline(path, start, speed):
    """Raaste ki har sarak: paidal kab pahunchega, us waqt sun %, aur kaisa mehsoos hoga (UTCI)."""
    rows, seconds = [], 0.0
    for e in path_edges(path):
        when = start + timedelta(seconds=seconds)
        m = moment(*route_slot(when))
        s = m[0][e]
        rows.append({"edge": e, "when": when, "sun": s, "feels": s * m[1] + (1 - s) * m[2],
                     "near_shade": walk_shade(*slot(when))})   # rang ke liye map wale aadhe ghante ke saaye
        seconds += G[e[0]][e[1]][e[2]]["length"] / speed
    return rows


COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]
TURN_MIN = 30     # is se kam mor (degree) ko "seedha" samjho
LOOK = 15         # mor naapne ke liye chowk se itne meter pehle aur baad dekho
JOIN = 20         # itne meter ke andar do mor hon to aik hi mor samjho


def bearing(a, b):
    """North se clockwise degree (0 = north, 90 = east)."""
    lng1, lat1 = to_ll(*a[:2])
    lng2, lat2 = to_ll(*b[:2])
    dx = (lng2 - lng1) * math.cos(math.radians((lat1 + lat2) / 2))
    return math.degrees(math.atan2(dx, lat2 - lat1)) % 360


def compass_name(deg):
    return COMPASS[round(deg / 45) % 8]


def turn_between(before, after):
    """-180..180: manfi = left, musbat = right."""
    return (after - before + 180) % 360 - 180


def turn_text(angle):
    side = "right" if angle > 0 else "left"
    size = abs(angle)
    if size > 160:
        return "Make a U-turn", "uturn"
    if size > 120:
        return f"Take a sharp {side}", side
    if size < 55:
        return f"Bear {side}", side
    return f"Turn {side}", side


def directions(path, sun):
    """Raaste ke qadam (kahan, kitne degree murna hai, kitna chalna hai) + poori line [lng, lat] live GPS ke liye."""
    coords, marks, legs = [], [0.0], []       # marks = har chowk shuru se kitne meter par hai
    for u, v in zip(path[:-1], path[1:]):
        k = min(G[u][v], key=lambda kk: G[u][v][kk]["length"])
        d = G[u][v][k]
        pts = [p[:2] for p in d["geometry"].coords]
        here = (G.nodes[u]["x"], G.nodes[u]["y"])
        if math.dist(pts[-1], here) < math.dist(pts[0], here):
            pts.reverse()                     # geometry ulti simt mein ho to seedhi karo
        coords += pts if not coords else pts[1:]
        name = d.get("name")
        name = name[0] if isinstance(name, list) else name
        size = LineString(pts).length
        legs.append({"name": name, "length": size, "sun": sun[(u, v, k)]})
        marks.append(marks[-1] + size)
    if len(coords) < 2:
        return [], []
    line = LineString(coords)
    total = line.length

    def at(m):
        p = line.interpolate(min(max(m, 0), total))
        return p.x, p.y

    def angle(first, last):
        return turn_between(bearing(at(first - LOOK), at(first)), bearing(at(last), at(last + LOOK)))

    # Mor wale chowk; bohat qareeb wale mor aik group mein
    groups = []
    for m in marks[1:-1]:
        if abs(angle(m, m)) >= TURN_MIN:
            if groups and m - groups[-1][1] <= JOIN:
                groups[-1][1] = m
            else:
                groups.append([m, m])
    turns = [(a, b, angle(a, b)) for a, b in groups]
    turns = [t for t in turns if abs(t[2]) >= TURN_MIN]

    starts = [0.0] + [b for _, b, _ in turns]
    steps = []
    for i, begin in enumerate(starts):
        finish = starts[i + 1] if i + 1 < len(starts) else total
        heading = bearing(at(begin), at(min(begin + LOOK, finish)))
        curve = turn_between(heading, bearing(at(max(finish - LOOK, begin)), at(finish)))   # sarak khud kitni muri
        inside = [(leg, min(marks[j + 1], finish) - max(marks[j], begin)) for j, leg in enumerate(legs)]
        inside = [(leg, part) for leg, part in inside if part > 0.5]
        names = {}
        for leg, part in inside:
            if leg["name"]:
                names[leg["name"]] = names.get(leg["name"], 0) + part
        street = max(names, key=names.get) if names else None
        if street and names[street] < (finish - begin) / 2:
            street = None                     # sirf thora sa hissa us sarak par hai
        turn = turns[i - 1][2] if i else 0
        text, kind = turn_text(turn) if i else (f"Head {compass_name(heading)}", "start")
        lng, lat = to_ll(*at(begin))
        steps.append({
            "kind": kind, "text": text, "street": street, "turn": round(abs(turn)),
            "heading": round(heading) % 360, "compass": compass_name(heading),
            "at_m": round(begin, 1), "distance_m": round(finish - begin), "curve": round(curve),
            "sun_percent": round(100 * sum(leg["sun"] * part for leg, part in inside) / max(finish - begin, 1)),
            "lat": lat, "lng": lng,
        })
    lng, lat = to_ll(*at(total))
    last = bearing(at(total - LOOK), at(total))
    steps.append({"kind": "end", "text": "Arrive", "street": None, "turn": 0, "heading": round(last) % 360,
                  "compass": compass_name(last), "at_m": round(total, 1), "distance_m": 0, "curve": 0, "sun_percent": 0, "lat": lat, "lng": lng})
    return steps, [to_ll(*c) for c in coords]


def describe(path, start, speed):
    """Route ki stats + map ke liye rangeen tukre (dhoop = orange, saaya = teal)."""
    pieces, length, sunny_m, feels_all = [], 0.0, 0.0, []
    rows = timeline(path, start, speed)
    sun = {r["edge"]: r["sun"] for r in rows}
    for r in rows:
        u, v, k = r["edge"]
        d = G[u][v][k]
        s, feels, near_shade = r["sun"], r["feels"], r["near_shade"]
        length += d["length"]
        sunny_m += d["length"] * s
        feels_all.append((feels, d["length"]))
        # Map ke liye: sarak ka jo hissa saaye mein hai woh teal, baqi orange
        if near_shade is None:
            parts = [(d["geometry"], s > 0.5)]
        else:
            parts = [(d["geometry"].difference(near_shade), True), (d["geometry"].intersection(near_shade), False)]
        for geom, sunny in parts:
            for line in shapely.get_parts(geom):
                if line.geom_type == "LineString":
                    pieces.append({"type": "Feature", "geometry": mapping(transform(to_ll, line)),
                                   "properties": {"sunny": bool(sunny)}})
    steps, line = directions(path, sun)
    avg = sum(f * l for f, l in feels_all) / max(length, 1)
    # Raaste mein (50 m ke andar) pani ke points, raaste ki tarteeb se
    seen = []
    for e in path_edges(path):
        seen += [i for i in NEAR_WATER.get(e, []) if i not in seen]
    water = [{k: WATER[i][k] for k in ("name", "type", "lat", "lng")} for i in seen]
    return {
        "minutes": round(length / speed / 60, 1),
        "distance_m": round(length),
        "sun_percent": round(100 * sunny_m / max(length, 1)),
        "feels_avg": round(avg, 1),
        "feels_max": round(max((f for f, _ in feels_all), default=avg), 1),
        "geojson": {"type": "FeatureCollection", "features": pieces},
        "steps": steps, "line": line, "water": water,
    }


def path_edges(path):
    return [(u, v, min(G[u][v], key=lambda kk: G[u][v][kk]["length"])) for u, v in zip(path[:-1], path[1:])]


def hour_by_hour(paths, day):
    """Yehi raaste din ke har aadhe ghante mein kaise mehsoos honge (6 AM se 7 PM).
    Poore ilaqe ke saaye banana slow hai, is liye sirf raaste ke aas paas ki buildings aur darakht lete hain.
    Hisaab wahi hai jo shadows() ka hai: har sarak ka zyada saaye wala kinara."""
    global _SHAPES, _HEIGHTS, _TREE, _SIDES
    if _SHAPES is None:
        both = BUILDINGS + TREES
        _SHAPES, _HEIGHTS = shapely.convex_hull(np.array([g for g, _ in both])), np.array([h for _, h in both], dtype=float)
        _TREE = shapely.STRtree(_SHAPES)
        _SIDES = {(u, v, k): (left, right) for u, v, k, left, right in EDGES}
    edges = sorted({e for path in paths for e in path_edges(path)})
    if not edges:
        return []
    sides = [side for e in edges for side in _SIDES[e]]              # left, right, left, right...
    owner = np.repeat(np.arange(len(sides)), [len(x) for x in sides])
    spots = shapely.points(np.vstack(sides))
    near = np.unique(_TREE.query(spots, predicate="dwithin", distance=205)[1])   # saaya 200 m se lamba nahi hota
    shapes, heights = _SHAPES[near], _HEIGHTS[near]
    xy, which = shapely.get_coordinates(shapes, return_index=True)
    turn = np.argsort(np.concatenate([which, which]), kind="stable")
    pairs = np.concatenate([which, which])[turn]
    size = np.array([G[u][v][k]["length"] for u, v, k in edges])
    order = {e: i for i, e in enumerate(edges)}
    picks = [[order[e] for e in path_edges(path)] for path in paths]

    rows = []
    for minutes in range(360, 1141, 30):
        when = day.replace(hour=minutes // 60, minute=minutes % 60, second=0, microsecond=0)
        elevation, azimuth = sun_position(when)
        if elevation <= 2:
            sun = np.zeros(len(edges))
        else:
            length = np.minimum(heights / math.tan(math.radians(elevation)), 200)
            shift = -length[:, None] * [math.sin(math.radians(azimuth)), math.cos(math.radians(azimuth))]
            # shadow_of() wali shakal: building ke kone + sarkaye hue kone, dono ko gher lo
            corners = np.vstack([xy, xy + shift[which]])[turn]
            shade = shapely.convex_hull(shapely.multipoints(corners, indices=pairs))
            lit = np.ones(len(spots))
            lit[np.unique(shapely.STRtree(shade).query(spots, predicate="within")[0])] = 0
            share = np.bincount(owner, lit, len(sides)) / np.bincount(owner, minlength=len(sides))
            sun = np.minimum(share[0::2], share[1::2])
        utci_sun, utci_shade, _ = heat(when, elevation)
        row = {"minutes": minutes}
        for name, pick in zip(("coolest", "fastest"), picks):
            part = float((sun[pick] * size[pick]).sum() / max(size[pick].sum(), 1))
            row[name] = round(part * utci_sun + (1 - part) * utci_shade, 1)
            row[name + "_sun"] = round(100 * part)
        rows.append(row)
    return rows


_SHAPES = _HEIGHTS = _TREE = _SIDES = None      # hour_by_hour() pehli dafa bharta hai


def find_routes(start, end, when, user_type, max_extra_min, pace="normal"):
    speed = PACE.get(pace, WALK_SPEED)
    _, utci_sun, utci_shade, d_sun, d_shade = moment(*route_slot(when))
    _, _, w = heat(when, sun_position(when)[0])
    # Mausam khud dekhte hain: thand mein dhoop wala (garam) raasta, garmi mein saaye wala (thanda)
    mode = "warm" if d_shade > d_sun else "cool" if d_sun > d_shade else "comfortable"
    a, b = nearest_node(*start), nearest_node(*end)

    fast_path = cool_path = best_path(a, b, when, speed, 0)
    fastest = describe(fast_path, when, speed)

    alpha = ALPHA.get(user_type, 1)
    coolest = None
    while alpha >= 0.05:                # "comfortable" mein bhi: raaste mein aage mausam badal sakta hai
        cool_path = best_path(a, b, when, speed, alpha)
        coolest = describe(cool_path, when, speed)
        if coolest["minutes"] - fastest["minutes"] <= max_extra_min:
            break                       # shart poori ho gayi
        alpha /= 2                      # zyada lamba hai -> takleef ki ahmiyat kam karke dobara
    else:
        coolest, cool_path = fastest, fast_path

    same = coolest["distance_m"] == fastest["distance_m"] and coolest["sun_percent"] == fastest["sun_percent"]
    return {
        "fastest": fastest, "coolest": coolest, "same": same, "mode": mode, "pace": pace, "comfort": list(COMFORT),
        "hours": hour_by_hour([cool_path, fast_path], when),
        "utci_sun": round(utci_sun, 1), "utci_shade": round(utci_shade, 1),
        "weather": {"temp": w["temp"], "humidity": w["humidity"], "wind": w["wind"], "code": w["code"],
                    "live": get_weather(when.date())["live"], "average": get_weather(when.date()).get("average", False)},
    }


# ---------- Address search ----------

def area_shape(meters=True):
    """LDA Avenue + COMSATS ki hadd (data/area.geojson), 30 m bahar tak."""
    with open(f"{DATA}/area.geojson") as f:
        area = shape(json.load(f)["features"][0]["geometry"])
    area_m = transform(to_m, area).buffer(AREA_BUFFER)
    return area_m if meters else transform(to_ll, area_m)


def load_places():
    """Search ke liye apni jagahein: (1) data/landmarks.csv (aap ki khud likhi, jaise COMSATS Gate 3),
    (2) apne OSM data ki har naam wali cheez (blocks, buildings, dukanein, sarkein)."""
    places = []
    try:
        with open(f"{DATA}/landmarks.csv", encoding="utf-8") as f:
            for row in csv.DictReader(line for line in f if not line.startswith("#")):
                places.append((row["name"].strip(), float(row["lat"]), float(row["lng"])))
    except FileNotFoundError:
        pass
    named = ox.features_from_xml(f"{DATA}/area.osm", tags={"name": True})
    english = named["name:en"] if "name:en" in named else [None] * len(named)
    for name, en, geom in zip(named["name"], english, named.geometry):
        point = geom.representative_point()
        if isinstance(name, str) and isinstance(en, str) and re.search(r"[\u0600-\u06ff]", name):
            name = f"{en} ({name})"      # sirf Urdu naam ho to OSM ka English naam bhi: "Jinnah Avenue (خیابان جناح)"
        if isinstance(name, str) and AREA.contains(Point(to_m(point.x, point.y))):   # sirf hadd ke andar
            places.append((name, point.y, point.x))
    return places


def local_search(q):
    """Apni jagahon mein dhoondna: sawal ka har lafz naam ke kisi lafz ka shuru ho (COMSATS = CIIT)."""
    def words(text):
        text = text.lower().replace("comsats", "comsat").replace("ciit", "comsat")
        return re.findall(r"[^\W_]+", text)
    query = words(q)
    results, seen = [], set()
    for name, lat, lng in PLACES:
        name_words = words(name)
        if query and all(any(n.startswith(w) for n in name_words) for w in query) and name not in seen:
            seen.add(name)
            results.append({"label": name, "lat": lat, "lng": lng})
    if not results and len(query) > 1:   # "N Block COMSATS" -> "N Block": aam lafz hata kar dobara
        rest = " ".join(w for w in query if w not in ("comsat", "lahore", "university", "cui", "campus"))
        if rest and rest != " ".join(query):
            return local_search(rest)
    return sorted(results, key=lambda r: len(r["label"]))[:10]


def all_places():
    """Dropdown ke liye: apne ilaqe ki saari naam wali jagahein (aik naam aik dafa), A-Z."""
    seen, out = set(), []
    for name, lat, lng in PLACES:
        if name not in seen:
            seen.add(name)
            out.append({"label": name, "lat": lat, "lng": lng})
    return sorted(out, key=lambda p: p["label"].lower())


def search(q):
    """Pehle apne ilaqe ki jagahein, phir Photon (OSM ka search) se, LDA Avenue ke qareeb waale."""
    local = local_search(q)
    try:
        resp = requests.get("https://photon.komoot.io/api/", timeout=10,
                            headers={"User-Agent": "ShadeLane/1.0 (university project)"},
                            params={"q": q, "limit": 6, "lat": CENTER[0], "lon": CENTER[1],
                                    "bbox": ",".join(map(str, BBOX))})
        resp.raise_for_status()
    except Exception as err:
        print("Photon search nahi chali:", err)
        return local
    results = []
    for f in resp.json()["features"]:
        p = f["properties"]
        label = ", ".join(x for x in [p.get("name"), p.get("street"), p.get("district"), p.get("city")] if x)
        if label not in {r["label"] for r in local}:
            results.append({"label": label, "lng": f["geometry"]["coordinates"][0], "lat": f["geometry"]["coordinates"][1]})
    return (local + results)[:12]


def place_name(lat, lng):
    """Map par tap ki gayi jagah ka naam: pehle apni qareebi jagah (60 m ke andar, jaise "N Block"),
    phir Photon reverse, phir qareebi sarak."""
    x, y = to_m(lng, lat)
    near = [(math.dist((x, y), to_m(p_lng, p_lat)), name) for name, p_lat, p_lng in PLACES]
    near = [n for n in near if n[0] <= 60]
    if near:
        return min(near)[1]
    try:
        resp = requests.get("https://photon.komoot.io/reverse", timeout=10,
                            headers={"User-Agent": "ShadeLane/1.0 (university project)"},
                            params={"lat": lat, "lon": lng, "limit": 1})
        resp.raise_for_status()
        p = resp.json()["features"][0]["properties"]
    except Exception as err:
        print("Photon se naam nahi mila, apne OSM data se qareebi sarak le rahe hain:", err)
        return nearest_street(lat, lng)
    street = " ".join(x for x in [p.get("housenumber"), p.get("street")] if x)
    parts = [p.get("name"), street, p.get("district") or p.get("locality")]
    parts = [x for i, x in enumerate(parts) if x and x not in parts[:i]]   # dohrao hata do
    return ", ".join(parts) or nearest_street(lat, lng)


def nearest_street(lat, lng):
    """Internet na ho to: apni sarkon ke data (OSM) se sab se qareeb naam wali sarak."""
    x, y = to_m(lng, lat)
    point = Point(x, y)
    best, best_dist = None, 400   # 400 m se door ho to naam nahi batate
    for u, v, d in G.edges(data=True):
        name = d.get("name")
        if not name:
            continue
        dist = d["geometry"].distance(point)
        if dist < best_dist:
            best, best_dist = (name[0] if isinstance(name, list) else name), dist
    return f"{best} ke paas" if best else None
