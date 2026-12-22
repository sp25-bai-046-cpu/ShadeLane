"""
STEP 5: Backend API (FastAPI). Isi se website bhi khulti hai.

    python main.py      ->  browser mein kholein: http://localhost:8000
"""

import json
from datetime import datetime

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import engine

app = FastAPI(title="ShadeLane")
app.add_middleware(GZipMiddleware, minimum_size=1000)   # bara 3D data zip ho kar jaldi pahunchta hai
engine.load()
engine.buildings_3d(), engine.trees_3d()   # map ki 3D shakal pehle hi bana lo


def parse_time(value):
    """'2026-06-15T14:30' jaisa waqt; na ho to abhi ka waqt (Pakistan time)."""
    if value:
        return datetime.fromisoformat(value).replace(tzinfo=engine.TZ)
    return datetime.now(engine.TZ)


@app.get("/api/search")
def search(q: str):
    """Address dhoondna (Photon)."""
    return engine.search(q)


@app.get("/api/places")
def places():
    """Map data mein maujood saari jagahein (search ke dropdown ke liye)."""
    return engine.all_places()


@app.get("/api/place")
def place(lat: float, lng: float):
    """Map par chuni jagah ka naam."""
    return {"label": engine.place_name(lat, lng)}


@app.get("/api/weather")
def weather(time: str = None):
    """Us waqt ka mausam + dhoop aur saaye ka 'feels like'."""
    when = parse_time(time)
    elevation, azimuth = engine.sun_position(when)
    utci_sun, utci_shade, w = engine.heat(when, elevation)
    day = engine.get_weather(when.date())
    return {**w, "live": day["live"], "average": day.get("average", False), "utci_sun": round(utci_sun, 1),
            "utci_shade": round(utci_shade, 1), "sun_elevation": round(elevation, 1),
            "sun_azimuth": round(azimuth, 1)}


@app.get("/api/area")
def area():
    """LDA Avenue + COMSATS ki hadd (map par line aur bahar halka andhera)."""
    with open(f"{engine.DATA}/area.geojson") as f:
        return json.load(f)


@app.get("/api/water")
def water():
    """Pani ke points (masjid, tanki, RO plant, dukaan, tube well): data/water_points.csv se."""
    return engine.water_geojson()


@app.get("/api/buildings")
def buildings():
    """3D map ke liye buildings: manzilein, khirkiyan aur chhat (asal height se)."""
    return engine.buildings_3d()


@app.get("/api/trees")
def trees():
    """3D map ke liye darakht: tane aur taaj (Meta satellite map ki asal height se)."""
    return engine.trees_3d()


@app.get("/api/shadows")
def shadows(time: str = None):
    """Us waqt ke saaye (GeoJSON)."""
    return engine.shadows_geojson(parse_time(time))


class RouteRequest(BaseModel):
    start: list[float]          # [lat, lng]
    end: list[float]            # [lat, lng]
    time: str | None = None     # '2026-06-15T14:30'
    user_type: str = "normal"   # normal / sensitive / high_risk
    max_extra_min: float = 5    # zyada se zyada kitne minute extra chalna manzoor hai
    pace: str = "normal"        # slow / normal / fast (paidal ki raftaar)


@app.post("/api/route")
def route(req: RouteRequest):
    """Fastest aur coolest, dono routes + un ki stats."""
    return engine.find_routes(req.start, req.end, parse_time(req.time), req.user_type, req.max_extra_min,
                             req.pace)


@app.get("/")
def home():
    return FileResponse("static/index.html")


app.mount("/static", StaticFiles(directory="static"), name="static")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
