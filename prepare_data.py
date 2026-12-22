"""
STEP 1: Data tayyar karna (sirf aik dafa chalana hai).

    python prepare_data.py

Ye script data/ folder mein ye files save karti hai:
  0. data/area.geojson      -> LDA Avenue + COMSATS campus ki asal hadd (OSM se)
     data/area.osm          -> OpenStreetMap ka us area ka raw data (aik download)
  1. data/streets.graphml   -> us mein se paidal chalne wali sarkein (OSMnx)
  2. data/buildings.geojson -> Google Open Buildings ki shapes + Google 2.5D se har building ki asal height
  3. data/trees.geojson     -> darakht + un ki height (Meta ka satellite canopy height map, 1 m)

Jo file pehle se bani ho, woh dobara nahi banti.
"""

import csv
import gzip
import io
import json
import os
import xml.etree.ElementTree as ET

import numpy as np
from scipy import ndimage
import osmnx as ox
import rasterio
import requests
from rasterio import features
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds
from shapely import wkt
from shapely.geometry import Polygon, mapping, shape
from shapely.ops import unary_union

from engine import BBOX, DATA, area_shape

# Google Open Buildings ka woh hissa (S2 cell "3919") jis mein LDA Avenue aata hai
GOOGLE_URL = ("https://storage.googleapis.com/open-buildings-data/v3/"
              "polygons_s2_level_6_gzip_no_header/3919_buildings.csv.gz")
MIN_CONFIDENCE = 0.70  # is se kam yaqeen wali shapes chhor dete hain

# Google Open Buildings 2.5D Temporal (2023): har 0.5 m pixel par building ki height (meter).
# Ye tile hamare poore area ko cover karta hai (manifest: 39_EPSG_32643_2023_06_30.json).
# Google 2.5D: har saal (June) ka satellite height map. Pehle 2023 dekhte hain, na mile to pichla saal.
HEIGHTS_URL = ("https://storage.googleapis.com/open-buildings-temporal-data/v1/geotiffs/"
               "3918c_{year}_06_30/tile_5ALEmeHOs9A.tif")
HEIGHT_YEARS = range(2023, 2015, -1)  # 2023, 2022, ... 2016
HEIGHT_BAND = 2  # band 1 = count, band 2 = building_height, band 3 = presence

# Meta + WRI ka "Canopy Height Maps v2" (2026, DINOv3 model): har ~1.2 m pixel = darakht ki height (meter)
# Hamare ilaqe wala tile (quadkey 1231210013). Satellite tasveer 18 Feb 2020 ki hai.
TREES_URL = ("https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/"
             "dinov3_global_chm_v2_ml3/chm/1231210013.tif")
# Microsoft ML Buildings (Overture Maps ke zariye): jo buildings Google ki file mein nahi
OVERTURE_BUILDINGS = "overturemaps-us-west-2/release/2026-12-16.0/theme=buildings/type=building"
MS_MAX_OVERLAP = 0.3     # hamari kisi building se 30% se zyada takraye to woh pehle se hai
MS_MIN_PRESENCE = 0.13   # Google 2023 "building presence" ka kam az kam itna average (hamari 90% asal buildings is se upar hain)
PRESENCE_BAND = 3

MIN_TREE = 3   # 3 m se oonchi cheez ko darakht maante hain
MIN_CROWN = 5  # 5 m² se chhote tukre chhor dete hain


OSM_FILE = f"{DATA}/area.osm"
# Project ka ilaqa = OSM ki do shapes: "Lda Avenue" ki hadd (way 900432184) + COMSATS campus (way 321228974)
AREA_WAYS = {"LDA Avenue": 900432184, "COMSATS Lahore": 321228974}
NOT_WALKABLE = {"motorway", "motorway_link", "trunk_link", "construction", "proposed"}


def make_area():
    """LDA Avenue aur COMSATS ki hadd OSM se le kar aik shape bana lo (data/area.geojson)."""
    shapes = []
    for name, way_id in AREA_WAYS.items():
        resp = requests.get(f"https://api.openstreetmap.org/api/0.6/way/{way_id}/full", timeout=60)
        resp.raise_for_status()
        root = ET.fromstring(resp.content)
        nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.iter("node")}
        ring = [nodes[nd.get("ref")] for nd in root.find("way").iter("nd")]
        shapes.append(Polygon(ring))
        print(name, "ki hadd mil gayi")
    area = unary_union(shapes)
    with open(f"{DATA}/area.geojson", "w") as f:
        json.dump({"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": mapping(area), "properties": {"name": " + ".join(AREA_WAYS)}}]}, f)


def download_osm():
    """OpenStreetMap ki official API se apne box ka saara data (sarkein + buildings)."""
    west, south, east, north = BBOX
    url = f"https://api.openstreetmap.org/api/0.6/map?bbox={west},{south},{east},{north}"
    resp = requests.get(url, timeout=180)
    resp.raise_for_status()
    with open(OSM_FILE, "wb") as f:
        f.write(resp.content)
    print("area.osm:", len(resp.content) // 1024, "KB")


def make_streets():
    """OSM se paidal chalne ka network (har sarak aik 'edge', har mor aik 'node')."""
    graph = ox.graph_from_xml(OSM_FILE, bidirectional=True)   # paidal dono taraf chal sakte hain
    blocked = [(u, v, k) for u, v, k, d in graph.edges(keys=True, data=True)
               if str(d.get("highway")) in NOT_WALKABLE or d.get("foot") == "no" or d.get("access") == "private"]
    graph.remove_edges_from(blocked)
    graph = ox.truncate.truncate_graph_polygon(graph, area_shape(meters=False))   # sirf LDA + COMSATS
    graph = ox.truncate.largest_component(graph)           # alag-thalag tukre hata do
    ox.save_graphml(graph, f"{DATA}/streets.graphml")
    print("streets:", graph.number_of_edges() // 2, "street segments")


def osm_heights():
    """OSM mein jin buildings ki height ya manzilein likhi hain, un ki list."""
    found = []
    osm = ox.features_from_xml(OSM_FILE, tags={"building": True})
    for _, row in osm.iterrows():
        height = None
        try:
            if str(row.get("height")) not in ("nan", "None"):
                height = float(str(row["height"]).replace("m", "").strip())
            elif str(row.get("building:levels")) not in ("nan", "None"):
                height = float(row["building:levels"]) * 3.2  # aik manzil ~3.2 m
        except ValueError:
            pass  # galat likha hua: phir Google wali height lagegi
        if height and row.geometry.geom_type in ("Polygon", "MultiPolygon"):
            found.append((row.geometry, height))
    print("OSM se height mili:", len(found), "buildings")
    return found


def google_heights(polys):
    """Har building ki shape ke andar Google 2.5D heights ka median = us building ki height.
    Jo building 2023 ke map mein na mile, us ke liye 2022, 2021 ... 2016 ke map dekhte hain."""
    result = [None] * len(polys)
    for year in HEIGHT_YEARS:
        missing = [i for i, r in enumerate(result) if r is None]
        if not missing:
            break
        with rasterio.open("/vsicurl/" + HEIGHTS_URL.format(year=year)) as src:   # sirf apna hissa padhte hain
            window = from_bounds(*transform_bounds("EPSG:4326", src.crs, *BBOX), transform=src.transform)
            heights = src.read(HEIGHT_BAND, window=window)
            transform = src.window_transform(window)
            crs = src.crs
        # Har building ko raster par uske number (1, 2, 3...) se bhar do (chhoti building ka har chhoota pixel bhi)
        shapes = [(transform_geom(polys[i], crs), k + 1) for k, i in enumerate(missing)]
        labels = features.rasterize(shapes, out_shape=heights.shape, transform=transform,
                                    dtype="int32", all_touched=True)
        labels[heights <= 0] = 0                               # jahan height nahi, woh pixel nahi ginte
        index = range(1, len(missing) + 1)
        counts = ndimage.sum(labels > 0, labels, index)
        medians = ndimage.median(heights, labels, index)
        for i, c, m in zip(missing, counts, medians):
            if c >= 1:
                result[i] = (round(float(m), 1), year)
        print(f"  Google 2.5D {year}: {len(missing) - sum(r is None for r in result)} buildings ki height mili")
    return result


def make_buildings():
    """Google Open Buildings ki bari file ko stream karke sirf apne area ki buildings rakhna."""
    west, south, east, north = BBOX
    hadd = area_shape(meters=False)   # LDA + COMSATS ki hadd
    known = osm_heights()
    found, features = [], []

    print("Google Open Buildings download ho rahi hain (bari file, thora waqt lagega)...")
    with requests.get(GOOGLE_URL, stream=True, timeout=120) as resp:
        resp.raise_for_status()
        lines = io.TextIOWrapper(gzip.GzipFile(fileobj=resp.raw), encoding="utf-8")
        # columns: latitude, longitude, area_in_meters, confidence, geometry, plus_code
        for lat, lng, area, conf, geom, _ in csv.reader(lines):
            lat, lng = float(lat), float(lng)
            if not (south <= lat <= north and west <= lng <= east):
                continue
            if float(conf) < MIN_CONFIDENCE:
                continue
            poly = wkt.loads(geom)
            if not poly.intersects(hadd):
                continue
            found.append((poly, float(area)))

    # Height: pehle OSM (logon ne asal manzilein/height likhi hain), phir Google 2.5D (satellite).
    # Jis ki asal height kahin na mile, woh building chhor dete hain (yeh aksar 6-40 m² ki choti cheezein
    # hain jo Google ko kisi saal building nahi lagi).
    real = google_heights([poly for poly, _ in found])
    dropped = 0
    for (poly, area), google in zip(found, real):
        osm = [h for osm_poly, h in known if osm_poly.intersects(poly.centroid)]
        if osm:
            height, source = osm[0], "osm"
        elif google:
            height, source = google[0], f"google_2.5d_{google[1]}"
        else:
            dropped += 1
            continue
        features.append({"type": "Feature", "geometry": mapping(poly),
                         "properties": {"height": height, "source": source}})
    print("asal height na milne par chhori gayi buildings:", dropped)
    features += microsoft_buildings(features)

    with open(f"{DATA}/buildings.geojson", "w") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f)
    sources = [f["properties"]["source"] for f in features]
    print("buildings:", len(features), {s: sources.count(s) for s in set(sources)})


def microsoft_buildings(existing):
    """Microsoft ki wo buildings jo hamari (Google) list mein nahi. Sirf wo rakhte hain jinhein Google ki
    2023 satellite tasveer bhi building maanti hai (presence), aur jin ki asal height Google 2.5D se milti hai."""
    import pyarrow.compute as pc
    import pyarrow.dataset as ds
    import pyarrow.fs as pfs
    import shapely

    west, south, east, north = BBOX
    hadd = area_shape(meters=False)
    s3 = pfs.S3FileSystem(anonymous=True, region="us-west-2")
    where = ((pc.field("bbox", "xmin") >= west) & (pc.field("bbox", "xmax") <= east)
             & (pc.field("bbox", "ymin") >= south) & (pc.field("bbox", "ymax") <= north))
    rows = ds.dataset(OVERTURE_BUILDINGS, filesystem=s3, format="parquet").to_table(
        filter=where, columns=["geometry", "sources"]).to_pylist()
    ours = [shape(f["geometry"]) for f in existing]
    tree = shapely.STRtree(ours)
    new = []
    for r in rows:
        if [s["dataset"] for s in r["sources"]] != ["Microsoft ML Buildings"]:
            continue
        poly = shapely.from_wkb(r["geometry"])
        if poly.geom_type != "Polygon" or not poly.intersects(hadd):
            continue
        hits = tree.query(poly, predicate="intersects")
        if sum(ours[i].intersection(poly).area for i in hits) / poly.area <= MS_MAX_OVERLAP:
            new.append(poly)
    print(f"Microsoft: {len(new)} buildings hamari list mein nahi thin")

    # Google 2023 tasveer mein wahan building hai? (presence = 0..1)
    with rasterio.open("/vsicurl/" + HEIGHTS_URL.format(year=2023)) as src:
        window = from_bounds(*transform_bounds("EPSG:4326", src.crs, *BBOX), transform=src.transform)
        presence = src.read(PRESENCE_BAND, window=window)
        labels = features.rasterize([(transform_geom(p, src.crs), i + 1) for i, p in enumerate(new)],
                                    out_shape=presence.shape, transform=src.window_transform(window),
                                    dtype="int32")
    seen = np.nan_to_num(ndimage.mean(presence, labels, range(1, len(new) + 1)))
    sure = [p for p, s in zip(new, seen) if s >= MS_MIN_PRESENCE]
    heights = google_heights(sure)
    out = [{"type": "Feature", "geometry": mapping(p),
            "properties": {"height": h[0], "source": f"microsoft+google_2.5d_{h[1]}"}}
           for p, h in zip(sure, heights) if h]
    print(f"Microsoft: {len(out)} add ki (Google 2023 ne bhi building dekhi + asal height mili), "
          f"{len(new) - len(out)} chhori (saboot ya height nahi)")
    return out


def make_trees():
    """Meta ke canopy map se darakhton ke 'taaj' (crown) ki shapes aur height."""
    with rasterio.open("/vsicurl/" + TREES_URL) as src:     # poori file nahi, sirf apna hissa padhte hain
        window = from_bounds(*transform_bounds("EPSG:4326", src.crs, *BBOX), transform=src.transform)
        heights = src.read(1, window=window).astype(float)
        transform = src.window_transform(window)
        crs = src.crs

    # Buildings ki jagah wale pixel hata do (map kabhi kabhi chhat ko darakht samajh leta hai)
    with open(f"{DATA}/buildings.geojson") as f:
        roofs = [shape(b["geometry"]) for b in json.load(f)["features"]]
    roofs = [transform_geom(r, crs) for r in roofs]
    on_roof = features.rasterize(roofs, out_shape=heights.shape, transform=transform)
    heights[on_roof == 1] = 0

    # Jude hue darakht-pixels ka har group = aik darakht (ya darakhton ka jhund)
    groups, count = ndimage.label(heights >= MIN_TREE)
    sizes = ndimage.sum(heights >= MIN_TREE, groups, range(1, count + 1))   # har group kitne m² ka
    avg_h = ndimage.mean(heights, groups, range(1, count + 1))              # har group ki average height
    area = area_shape(meters=False)
    trees = []
    for geom, label in features.shapes(groups.astype("int32"), mask=groups > 0, transform=transform):
        label = int(label)
        if sizes[label - 1] < MIN_CROWN:
            continue  # bohat chhota: shayad ghalat pixel
        crown = transform_geom(shape(geom), crs, to_latlng=True).simplify(0.00001)
        if not crown.intersects(area):
            continue  # LDA + COMSATS se bahar
        trees.append({"type": "Feature", "geometry": mapping(crown),
                      "properties": {"height": round(float(avg_h[label - 1]), 1)}})

    with open(f"{DATA}/trees.geojson", "w") as f:
        json.dump({"type": "FeatureCollection", "features": trees}, f)
    print("trees:", len(trees), "crowns")


def transform_geom(geom, crs, to_latlng=False):
    """Shape ko lat/lng aur map ke projection (EPSG:3857) ke darmiyan badalna."""
    from pyproj import Transformer
    from shapely.ops import transform
    src, dst = ("EPSG:4326", crs) if not to_latlng else (crs, "EPSG:4326")
    return transform(Transformer.from_crs(src, dst, always_xy=True).transform, geom)


if __name__ == "__main__":
    os.makedirs(DATA, exist_ok=True)
    steps = [("area.geojson", make_area),
             ("area.osm", download_osm),
             ("streets.graphml", make_streets),
             ("buildings.geojson", make_buildings),
             ("trees.geojson", make_trees)]
    for filename, step in steps:
        if os.path.exists(f"{DATA}/{filename}"):
            print(filename, "pehle se hai, skip")
        else:
            step()
    print("Data tayyar hai. Ab chalayein: python main.py")
