// STEP 6: Frontend. Map, search, sliders aur results. Backend ki /api/... calls yahan se hoti hain.

const CENTER = [74.2094, 31.4153]; // LDA Avenue + COMSATS ka beech (lng, lat)
const AREA_BOX = [[74.1866, 31.3977], [74.2321, 31.4328]]; // sirf yahi ilaqa
const state = { start: null, end: null, userType: "normal", extra: 5, result: null };
const $ = (id) => document.getElementById(id);
const empty = { type: "FeatureCollection", features: [] };

// ---------- Map ----------
const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/positron",
  center: CENTER, zoom: 14, pitch: 45, bearing: -20,
  maxBounds: [[AREA_BOX[0][0] - 0.02, AREA_BOX[0][1] - 0.015], [AREA_BOX[1][0] + 0.02, AREA_BOX[1][1] + 0.015]],
});
map.addControl(new maplibregl.NavigationControl(), "bottom-right");
const startMarker = new maplibregl.Marker({ color: "#14b8a6" });
const endMarker = new maplibregl.Marker({ color: "#f97316" });

map.on("load", async () => {
  // Neeche asal satellite tasveer (Esri). Positron ke sirf naam (labels) rakhte hain, baqi chhupa dete hain.
  const firstLabel = map.getStyle().layers.find((l) => l.type === "symbol").id;
  map.getStyle().layers.forEach((l) => { if (l.type !== "symbol") map.setLayoutProperty(l.id, "visibility", "none"); });
  map.addSource("satellite", { type: "raster", tileSize: 256, maxzoom: 19,
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    attribution: "Satellite © Esri, Maxar, Earthstar Geographics" });
  map.addLayer({ id: "satellite", type: "raster", source: "satellite",
    paint: { "raster-saturation": -0.15, "raster-brightness-max": 0.9 } }, firstLabel);
  // Satellite na khule (internet/firewall) to purana saada map wapis dikha do
  let fallback = false;
  map.on("error", (e) => {
    if (fallback || e.sourceId !== "satellite") return;
    fallback = true;
    map.getStyle().layers.forEach((l) => { if (l.source !== "satellite") map.setLayoutProperty(l.id, "visibility", "visible"); });
  });

  // LDA Avenue + COMSATS ki hadd: bahar halka andhera, kinare par line
  const area = await (await fetch("/api/area")).json();
  const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  const holes = area.features[0].geometry.type === "Polygon"
    ? [area.features[0].geometry.coordinates[0]]
    : area.features[0].geometry.coordinates.map((p) => p[0]);
  map.addSource("outside", { type: "geojson", data: { type: "Feature", geometry: { type: "Polygon", coordinates: [world, ...holes] } } });
  map.addLayer({ id: "outside", type: "fill", source: "outside", paint: { "fill-color": "#0f172a", "fill-opacity": 0.45 } });
  map.addSource("area", { type: "geojson", data: area });
  map.addLayer({ id: "area-line", type: "line", source: "area",
    paint: { "line-color": "#facc15", "line-width": 2.5, "line-dasharray": [2, 1.5] } });

  // Saaye (buildings ke neeche)
  map.addSource("shadows", { type: "geojson", data: empty });
  map.addLayer({ id: "shadows", type: "fill", source: "shadows", paint: { "fill-color": "#0f172a", "fill-opacity": 0.35 } });

  // Routes: fastest (grey, dashed) + coolest (dhoop orange, saaya teal)
  map.addSource("fastest", { type: "geojson", data: empty });
  map.addSource("coolest", { type: "geojson", data: empty });
  map.addLayer({ id: "fastest", type: "line", source: "fastest",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#94a3b8", "line-width": 5, "line-dasharray": [1.5, 1.5] } });
  map.addLayer({ id: "coolest", type: "line", source: "coolest",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["get", "sunny"], "#f97316", "#14b8a6"], "line-width": 7 } });

  // 3D buildings: manzilein, khirkiyon ki patti aur chhat (height asal data se, backend se)
  const buildings = await (await fetch("/api/buildings")).json();
  map.addSource("buildings", { type: "geojson", data: buildings });
  map.addLayer({ id: "buildings-3d", type: "fill-extrusion", source: "buildings", paint: {
    "fill-extrusion-base": ["get", "base"],
    "fill-extrusion-height": ["get", "top"],
    "fill-extrusion-color": ["match", ["get", "kind"], "window", "#5b6b78", "roof", "#b9aa94", "#e8dcc8"],
    "fill-extrusion-opacity": 1 } });

  // 3D darakht: bhoora tana + 3 tah wala hara taaj (height Meta satellite map se)
  const trees = await (await fetch("/api/trees")).json();
  map.addSource("trees", { type: "geojson", data: trees });
  map.addLayer({ id: "trees-3d", type: "fill-extrusion", source: "trees", paint: {
    "fill-extrusion-base": ["get", "base"],
    "fill-extrusion-height": ["get", "top"],
    "fill-extrusion-color": ["match", ["get", "kind"], "trunk", "#6b4f35", "crown_low", "#2f6e3b", "crown_top", "#6cbf6a", "#3f9049"],
    "fill-extrusion-opacity": 1 } });

  setNowOnSlider();
  updateTime();
});

// Map par tap: pehla start, phir destination
map.on("click", (e) => {
  const point = { lat: e.lngLat.lat, lng: e.lngLat.lng, label: "Jagah ka naam dhoond rahe hain..." };
  let which = "end";
  if (!state.start || state.end) { which = "start"; state.end = null; endMarker.remove(); $("to").value = ""; }
  setPoint(which, point);
  showPlaceName(which, point);
});

// Chuni hui jagah ka asal naam (sarak / mohalla) text box mein likh do
async function showPlaceName(which, point) {
  let label = null;
  try { label = (await (await fetch(`/api/place?lat=${point.lat}&lng=${point.lng}`)).json()).label; } catch (err) { /* naam na mila */ }
  point.label = label || `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
  if (state[which] === point) $(which === "start" ? "from" : "to").value = point.label;
}

function setPoint(which, p) {
  state[which] = p;
  const marker = which === "start" ? startMarker : endMarker;
  marker.setLngLat([p.lng, p.lat]).addTo(map);
  $(which === "start" ? "from" : "to").value = p.label;
  $("go").disabled = !(state.start && state.end);
}

// ---------- Address search ----------
// Dropdown: box par click karte hi map data ki saari jagahein; type karne par wohi filter ho jati hain,
// aur 3+ harf par Photon se mazeed jagahein neeche aa jati hain.
let allPlaces = [];
fetch("/api/places").then((r) => r.json()).then((p) => { allPlaces = p; });

function matches(label, q) {
  const words = (t) => t.toLowerCase().replace(/comsats/g, "comsat").replace(/ciit/g, "comsat").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const name = words(label);
  return words(q).every((w) => name.some((n) => n.startsWith(w)));
}

function showList(listId, which, local, online, q) {
  const list = $(listId);
  list.innerHTML = "";
  const head = (text) => { const d = document.createElement("div"); d.className = "head"; d.textContent = text; list.appendChild(d); };
  const item = (it) => {
    const d = document.createElement("div");
    d.textContent = it.label;
    d.onmousedown = (e) => e.preventDefault();          // click se pehle box ka focus na jaye
    d.onclick = () => { setPoint(which, it); list.style.display = "none"; map.flyTo({ center: [it.lng, it.lat] }); };
    list.appendChild(d);
  };
  if (local.length) head(q ? `Map data mein: ${local.length} jagah` : `Map data mein maujood saari jagahein (${local.length})`);
  local.forEach(item);
  if (online.length) { head("Internet search (Photon) se"); online.forEach(item); }
  if (!local.length && !online.length) {
    head(`"${q}" hamare map data mein nahi hai. Map par us jagah tap kar ke chunein.`);
  }
  list.style.display = "block";
}

function searchBox(inputId, listId, which) {
  let timer;
  const update = (showAll) => {
    clearTimeout(timer);
    const q = showAll === true ? "" : $(inputId).value.trim();
    const local = q ? allPlaces.filter((p) => matches(p.label, q)) : allPlaces;
    showList(listId, which, local, [], q);
    if (q.length < 3) return;
    timer = setTimeout(async () => {
      const res = await fetch("/api/search?q=" + encodeURIComponent(q));
      const found = res.ok ? await res.json() : [];
      const names = new Set(local.map((p) => p.label));
      if ($(inputId).value.trim() === q) showList(listId, which, local, found.filter((p) => !names.has(p.label)), q);
    }, 350);
  };
  $(inputId).addEventListener("input", () => update(false));
  $(inputId).addEventListener("focus", () => { $(inputId).select(); update(true); });   // click par saari jagahein
  $(inputId).addEventListener("blur", () => setTimeout(() => { $(listId).style.display = "none"; }, 150));
}
searchBox("from", "from-list", "start");
searchBox("to", "to-list", "end");

$("locate").onclick = () => {
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const point = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: "Meri location" };
      setPoint("start", point);
      showPlaceName("start", point).then(() => { $("from").value = "Meri location: " + point.label; });
      map.flyTo({ center: [pos.coords.longitude, pos.coords.latitude] });
    },
    () => alert("Location nahi mili. Browser ko location ki ijazat dein."));
};

// ---------- User type + extra minutes ----------
document.querySelectorAll("#usertype button").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll("#usertype button").forEach((b) => b.classList.remove("on"));
    btn.classList.add("on");
    state.userType = btn.dataset.v;
    if (state.result) findRoute();
  };
});
$("extra").oninput = () => { state.extra = +$("extra").value; $("extra-val").textContent = state.extra + " min"; };
$("extra").onchange = () => { if (state.result) findRoute(); };

// ---------- Time slider ----------
function setNowOnSlider() {
  const now = new Date();
  const minutes = Math.round((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
  $("time").value = Math.min(1140, Math.max(360, minutes));
}
function timeString() {
  const m = +$("time").value;
  const hh = String(Math.floor(m / 60)).padStart(2, "0"), mm = String(m % 60).padStart(2, "0");
  const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { iso: `${date}T${hh}:${mm}`, label: `${hh}:${mm}` };
}
let timeTimer;
$("time").oninput = () => {
  $("time-val").textContent = timeString().label;
  clearTimeout(timeTimer);
  timeTimer = setTimeout(updateTime, 250);
};
async function updateTime() {
  const t = timeString();
  $("time-val").textContent = t.label;
  const [shadows, weather] = await Promise.all([
    fetch("/api/shadows?time=" + t.iso).then((r) => r.json()),
    fetch("/api/weather?time=" + t.iso).then((r) => r.json()),
  ]);
  map.getSource("shadows").setData(shadows);
  // Sooraj jis taraf se hai, deewarein usi taraf se roshan
  const el = Math.max(5, weather.sun_elevation);
  map.setLight({ anchor: "map", position: [1.5, weather.sun_azimuth, 90 - el], intensity: weather.sun_elevation > 0 ? 0.55 : 0.25 });
  $("sun-val").textContent = weather.sun_elevation > 0 ? `${Math.round(weather.temp)}°C hawa` : "🌙 raat";
  if (state.result) findRoute();
}

// ---------- Route ----------
$("go").onclick = findRoute;

async function findRoute() {
  if (!state.start || !state.end) return;
  $("go").disabled = true; $("go").textContent = "Dhoondh rahe hain...";
  try {
    const res = await fetch("/api/route", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        start: [state.start.lat, state.start.lng], end: [state.end.lat, state.end.lng],
        time: timeString().iso, user_type: state.userType, max_extra_min: state.extra,
      }),
    });
    if (!res.ok) throw new Error(await res.text());
    state.result = await res.json();
    showResult(state.result);
  } catch (err) {
    alert("Route nahi mila: " + err.message);
  }
  $("go").disabled = false; $("go").textContent = "Find cool route";
}

function routeCard(title, r, cool) {
  return `<div class="route ${cool ? "cool" : ""}">
    <h3><span class="swatch" style="background:${cool ? "linear-gradient(90deg,#14b8a6,#f97316)" : "#94a3b8"}"></span>${title}</h3>
    <div class="stats">
      <div><span>Waqt</span><br><b>${r.minutes} min</b></div>
      <div><span>Faasla</span><br><b>${(r.distance_m / 1000).toFixed(2)} km</b></div>
      <div><span>Dhoop</span><br><b>${r.sun_percent}%</b></div>
      <div><span>Garmi (avg / max)</span><br><b>${r.feels_avg}° / ${r.feels_max}°</b></div>
    </div>
    <div class="bar"><i style="width:${r.sun_percent}%"></i></div>
  </div>`;
}

function showResult(data) {
  map.getSource("fastest").setData(data.same ? empty : data.fastest.geojson);
  map.getSource("coolest").setData(data.coolest.geojson);

  const w = data.weather;
  $("feels").innerHTML = `${Math.round(data.coolest.feels_avg)}°<small> feels like</small>`;
  $("weather").textContent = `Hawa ${Math.round(w.temp)}°C · nami ${Math.round(w.humidity)}% · hawa ki raftaar ${w.wind.toFixed(1)} m/s` +
    ` · dhoop mein ${data.utci_sun}° / saaye mein ${data.utci_shade}°` + (w.live ? "" : " · (andazan mausam, live nahi)");

  let html = "";
  if (data.same) html += `<div class="note">✅ Yahan fast wala raasta hi sab se thanda hai.</div>`;
  html += routeCard("Coolest route", data.coolest, true);
  if (!data.same) {
    html += routeCard("Fastest route", data.fastest, false);
    const extra = (data.coolest.minutes - data.fastest.minutes).toFixed(1);
    const less = data.fastest.sun_percent - data.coolest.sun_percent;
    html += `<div class="note">Cool route ${extra} min lamba hai lekin ${less}% kam dhoop.</div>`;
  }
  $("routes").innerHTML = html;
  $("sheet").style.display = "block";
  document.body.classList.add("has-result", "folded");

  // Dono routes screen mein aa jayein
  const bounds = new maplibregl.LngLatBounds();
  [...data.coolest.geojson.features, ...data.fastest.geojson.features]
    .forEach((f) => f.geometry.coordinates.forEach((c) => bounds.extend(c)));
  const mobile = window.innerWidth <= 760;
  const padding = mobile ? { top: 90, bottom: window.innerHeight * 0.5, left: 30, right: 30 }
                         : { top: 80, bottom: 120, left: 380, right: 360 };
  if (!bounds.isEmpty()) map.fitBounds(bounds, { padding, pitch: 50, duration: 800 });
}

// Mobile: form dobara kholna
$("edit").onclick = () => document.body.classList.remove("folded");
