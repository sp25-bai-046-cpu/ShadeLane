// STEP 6: Frontend. Map, search, sliders aur results. Backend ki /api/... calls yahan se hoti hain.

const CENTER = [74.2094, 31.4153]; // LDA Avenue + COMSATS ka beech (lng, lat)
const AREA_BOX = [[74.1866, 31.3977], [74.2321, 31.4328]]; // sirf yahi ilaqa
const state = { start: null, end: null, userType: "normal", pace: "normal", extra: 5, result: null };
const walk = { on: false };      // live GPS ki halat
const $ = (id) => document.getElementById(id);
const empty = { type: "FeatureCollection", features: [] };
let mapIsReady;
const mapReady = new Promise((done) => { mapIsReady = done; });   // map ki saari layers lag chuki hain
const isMobile = () => window.innerWidth <= 960;

// Map ke final rang: gehra sabz (teal) + narangi dhoop + neela saaya
const C = {
  bg: "#03232a", wide: "#0f766e", halo: "#14b8a6", core: "#5eead4", edge: "#67e8f9", out: "#011116", shadow: "#000a0d",
  label: "#86c5c0", sun: "#fb923c", shade: "#38bdf8", fast: "#a7f3d0", light: "#ffffff",
  lights: ["#fdba74", "#a5f3fc"], halos: ["#ffedd5", "#ecfeff"],        // kuch roshniyan garam, kuch thandi
  building: ["match", ["get", "kind"], "window", "#15525b", "roof", "#5cc0bb", "#2f8389"],
  tree: ["match", ["get", "kind"], "trunk", "#3b4a3a", "crown_low", "#14604a", "crown_top", "#2a9468", "#1d7a58"],
};
const icon = (name, cls = "") => `<svg class="i ${cls}"><use href="#i-${name}"/></svg>`;

// ---------- Map ----------
const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/positron",
  center: CENTER, zoom: 15.2, pitch: 58, bearing: -20,
  attributionControl: false,      // credits neeche left footer mein likhe hain
  maxBounds: [[AREA_BOX[0][0] - 0.02, AREA_BOX[0][1] - 0.015], [AREA_BOX[1][0] + 0.02, AREA_BOX[1][1] + 0.015]],
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
// Gol chamakte markers (start = neela, destination = narangi)
function pin(kind, iconName) {
  const el = document.createElement("div");
  el.className = `pin pin-${kind}`;
  el.innerHTML = `<span class="pin-ring"></span><span class="pin-core">${icon(iconName)}</span>`;
  return el;
}
const startMarker = new maplibregl.Marker({ element: pin("start", "locate") });
const endMarker = new maplibregl.Marker({ element: pin("end", "flag") });
map.on("load", async () => {
  // Positron ke sirf naam (labels) rakhte hain, baqi chhupa kar apna glow map banate hain
  const layers = map.getStyle().layers;
  const firstLabel = layers.find((l) => l.type === "symbol").id;
  const tiles = map.getLayer("highway_minor").source;       // OpenFreeMap ka vector source (sarkon ke liye)
  layers.forEach((l) => { if (l.type !== "symbol") map.setLayoutProperty(l.id, "visibility", "none"); });
  layers.filter((l) => l.type === "symbol").forEach((l) => {
    try { map.setPaintProperty(l.id, "text-color", C.label); map.setPaintProperty(l.id, "text-halo-color", C.bg); } catch (e) { /* kuch labels mein text nahi */ }
  });

  // Andhera background + chamakti sarkein
  map.addLayer({ id: "glow-bg", type: "background", paint: { "background-color": C.bg } }, firstLabel);
  const roadFilter = ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "path", "track"], true, false];
  // Raat ke naqshe jaisi: patli, dheemi sarkein + halki si chamak
  const glowLine = (id, color, w12, w17, blur, opacity) => map.addLayer({ id, type: "line", source: tiles, "source-layer": "transportation", filter: roadFilter,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 12, w12, 17, w17], "line-blur": blur, "line-opacity": opacity } }, firstLabel);
  glowLine("glow-roads-wide", C.wide, 3, 14, 8, 0.18);
  glowLine("glow-roads-halo", C.halo, 1.2, 5, 2, 0.3);
  glowLine("glow-roads", C.core, 0.5, 1.6, 0, 0.8);

  document.body.classList.add("map-on");

  // LDA Avenue + COMSATS ki hadd: bahar halka andhera, kinare par line
  const area = await (await fetch("/api/area")).json();
  const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
  const holes = area.features[0].geometry.type === "Polygon"
    ? [area.features[0].geometry.coordinates[0]]
    : area.features[0].geometry.coordinates.map((p) => p[0]);
  map.addSource("outside", { type: "geojson", data: { type: "Feature", geometry: { type: "Polygon", coordinates: [world, ...holes] } } });
  map.addLayer({ id: "outside", type: "fill", source: "outside", paint: { "fill-color": C.out, "fill-opacity": 0.5 } });
  map.addSource("area", { type: "geojson", data: area });
  map.addLayer({ id: "area-glow", type: "line", source: "area",
    paint: { "line-color": C.edge, "line-width": 8, "line-blur": 6, "line-opacity": 0.35 } });
  map.addLayer({ id: "area-line", type: "line", source: "area",
    paint: { "line-color": C.edge, "line-width": 1.5, "line-dasharray": [2, 1.5] } });

  // Saaye (buildings ke neeche)
  map.addSource("shadows", { type: "geojson", data: empty });
  map.addLayer({ id: "shadows", type: "fill", source: "shadows", paint: { "fill-color": C.shadow, "fill-opacity": 0.5 } });

  // Routes: fastest (patli, tooti line) + coolest (dhoop narangi, saaya neela, neeche chamak)
  map.addSource("fastest", { type: "geojson", data: empty });
  map.addSource("coolest", { type: "geojson", data: empty });
  const round = { "line-cap": "round", "line-join": "round" };
  map.addLayer({ id: "coolest-glow", type: "line", source: "coolest", layout: round,
    paint: { "line-color": ["case", ["get", "sunny"], C.sun, C.shade], "line-width": 20, "line-blur": 10, "line-opacity": 0.8 } });
  map.addLayer({ id: "fastest", type: "line", source: "fastest", layout: round,
    paint: { "line-color": C.fast, "line-width": 2.5, "line-dasharray": [1.5, 1.5] } });
  map.addLayer({ id: "coolest", type: "line", source: "coolest", layout: round,
    paint: { "line-color": ["case", ["get", "sunny"], C.sun, C.shade], "line-width": 4.5, "line-dasharray": [2, 1.4] } });

  // 3D buildings: manzilein, khirkiyon ki patti aur chhat (height asal data se, backend se)
  const buildings = await (await fetch("/api/buildings")).json();
  map.addSource("buildings", { type: "geojson", data: buildings });
  map.addLayer({ id: "buildings-3d", type: "fill-extrusion", source: "buildings", paint: {
    "fill-extrusion-base": ["get", "base"],
    "fill-extrusion-height": ["get", "top"],
    "fill-extrusion-color": C.building,
    "fill-extrusion-opacity": 1 } });

  // Har ghar ki chhat par aik nanhi roshni (raat ke shehar ki tarah chamakte nuqte)
  const lights = buildings.features.filter((f) => f.properties.kind === "roof").map((f, i) => {
    const ring = f.geometry.coordinates[0];
    const lng = ring.reduce((a, c) => a + c[0], 0) / ring.length, lat = ring.reduce((a, c) => a + c[1], 0) / ring.length;
    return { type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] },
             properties: { warm: i % 2 === 0, glow: 0.55 + ((i * 37) % 45) / 100 } };   // kuch peeli, kuch safed; roshni thori kam zyada
  });
  // Door se nuqte, qareeb aa kar nuqte gayab aur asal 3D buildings nazar aati hain
  const near = (glow) => ["interpolate", ["linear"], ["zoom"], 14.3, glow, 15.2, 0];
  map.addSource("lights", { type: "geojson", data: { type: "FeatureCollection", features: lights } });
  map.addLayer({ id: "lights-halo", type: "circle", source: "lights", paint: {
    "circle-color": ["case", ["get", "warm"], C.halos[0], C.halos[1]],
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2.5, 17, 9], "circle-blur": 1, "circle-opacity": near(["*", 0.3, ["get", "glow"]]) } });
  map.addLayer({ id: "lights", type: "circle", source: "lights", paint: {
    "circle-color": ["case", ["get", "warm"], C.lights[0], C.lights[1]],
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 0.8, 17, 2.4], "circle-blur": 0.3, "circle-opacity": near(["get", "glow"]) } });

  // 3D darakht: bhoora tana + 3 tah wala hara taaj (height Meta satellite map se)
  const trees = await (await fetch("/api/trees")).json();
  map.addSource("trees", { type: "geojson", data: trees });
  map.addLayer({ id: "trees-3d", type: "fill-extrusion", source: "trees", paint: {
    "fill-extrusion-base": ["get", "base"],
    "fill-extrusion-height": ["get", "top"],
    "fill-extrusion-color": C.tree,
    "fill-extrusion-opacity": 1 } });

  // Pani ke points (masjid, tanki, RO plant, dukaan, tube well): neela qatra
  const water = await (await fetch("/api/water")).json();
  map.addSource("water-points", { type: "geojson", data: water });
  // Neela qatra (icon): icons 3D buildings ke upar dikhte hain, gol circles chhup jaate hain
  const drop = document.createElement("canvas");
  drop.width = drop.height = 64;
  const g = drop.getContext("2d");
  g.beginPath(); g.moveTo(32, 4);
  g.bezierCurveTo(32, 4, 10, 30, 10, 40); g.arc(32, 40, 22, Math.PI, 0, true); g.bezierCurveTo(54, 30, 32, 4, 32, 4);
  g.fillStyle = "#0ea5e9"; g.fill(); g.lineWidth = 5; g.strokeStyle = "#ffffff"; g.stroke();
  g.beginPath(); g.arc(24, 42, 6, 0, 2 * Math.PI); g.fillStyle = "rgba(255,255,255,.75)"; g.fill();
  map.addImage("water-drop", g.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
  map.addLayer({ id: "water-points", type: "symbol", source: "water-points", layout: {
    "icon-image": "water-drop", "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 17, 1.1],
    "icon-anchor": "bottom", "icon-allow-overlap": true, "icon-ignore-placement": true,
    "text-field": ["step", ["zoom"], "", 15, ["get", "name"]], "text-font": ["Noto Sans Regular"], "text-size": 11,
    "text-offset": [0, 0.4], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#e0f2fe", "text-halo-color": C.bg, "text-halo-width": 2 } });

  mapIsReady();
  updateTime();
});

// ---------- Sidebars (Claude jaisa: dono taraf band/khol) ----------
function relayout() { setTimeout(() => map.resize(), 270); }
function setSide(side, open) {
  document.body.classList.toggle(`${side}-closed`, !open);
  $(`open-${side}`).style.display = open ? "none" : "grid";
  relayout();
}
$("close-left").onclick = () => setSide("left", false);
$("open-left").onclick = () => setSide("left", true);
// Right bar: Search ka nateeja
function showResults(open) {
  document.body.classList.toggle("right-open", open);
  if (open) document.body.classList.remove("m-left");
  relayout();
}
$("close-results").onclick = () => showResults(false);
$("open-results").onclick = () => showResults(true);
// Mobile: drawers
$("m-open-left").onclick = () => { document.body.classList.remove("right-open"); document.body.classList.add("m-left"); };
$("m-close-left").onclick = () => document.body.classList.remove("m-left");

// ---------- Map par tap: pehla start, phir destination ----------
map.on("click", (e) => {
  if (walk.on) return;             // chalte waqt ghalti se tap ho to raasta na mite
  const point = { lat: e.lngLat.lat, lng: e.lngLat.lng, label: "Finding place name..." };
  let which = "end";
  if (!state.start || state.end) { which = "start"; state.end = null; endMarker.remove(); $("to").value = ""; }
  setPoint(which, point);
  showPlaceName(which, point);
});

document.querySelectorAll("[data-search]").forEach((b) => {
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = () => findPlace(b.dataset.search, b.dataset.search === "from" ? "start" : "end");
});

// Search button ke upar line: sirf tab jab kuch batana ho (jaise jagah na mile)
function say(text) { $("go-status").textContent = text; $("go-status").hidden = !text; }

// Chuni hui jagah ka asal naam (sarak / mohalla) text box mein likh do
async function showPlaceName(which, point) {
  let label = null;
  try { label = (await (await fetch(`/api/place?lat=${point.lat}&lng=${point.lng}`)).json()).label; } catch (err) { /* naam na mila */ }
  point.label = label || `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
  if (state[which] === point) $(which === "start" ? "from" : "to").value = point.label;
}

function setPoint(which, p) {
  if (state.result || routeCall) clearRoute();        // jagah badli to purana raasta hata do
  state[which] = p;
  const marker = which === "start" ? startMarker : endMarker;
  marker.setLngLat([p.lng, p.lat]).addTo(map);
  $(which === "start" ? "from" : "to").value = p.label;
  say("");
}

// ---------- Address search ----------
let allPlaces = [];
fetch("/api/places").then((r) => r.json()).then((p) => { allPlaces = p; });

function matches(label, q, whole) {
  const words = (t) => t.toLowerCase().replace(/comsats/g, "comsat").replace(/ciit/g, "comsat").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const name = words(label);
  return words(q).every((w) => name.some((n) => whole ? n === w : n.startsWith(w)));
}

// Koi dropdown nahi: address likh kar Search (ya Enter) dabayein, sab se behtar jagah khud chun li jati hai
async function findPlace(inputId, which) {
  const box = $(inputId), q = box.value.trim();
  if (!q) { say(`Type the ${which === "start" ? "starting point" : "destination"}, or tap it on the map`); box.focus(); return false; }
  let hit = allPlaces.find((p) => matches(p.label, q, true)) || allPlaces.find((p) => matches(p.label, q));   // "Block J" pehle, "Block J50" baad mein
  if (!hit && q.length >= 3) {
    say("Searching...");
    try { const res = await fetch("/api/search?q=" + encodeURIComponent(q)); hit = res.ok ? (await res.json())[0] : null; } catch (e) { hit = null; }
  }
  if (!hit) { say(`"${q}" not found. Tap the place on the map instead`); return false; }
  setPoint(which, { ...hit });
  map.flyTo({ center: [hit.lng, hit.lat] });
  return true;
}
// Dropdown: box par click karte hi map data ki saari jagahein; type karne par wohi filter ho jati hain,
// aur 3+ harf par internet search (Photon) se mazeed jagahein neeche aa jati hain (sirf LDA hadd ke andar)
function showList(listId, which, local, online, q) {
  const list = $(listId);
  list.innerHTML = "";
  const head = (text) => { const d = document.createElement("div"); d.className = "head"; d.textContent = text; list.appendChild(d); };
  const item = (it) => {
    const d = document.createElement("div");
    d.textContent = it.label;
    d.onmousedown = (e) => e.preventDefault();          // click se pehle box ka focus na jaye
    d.onclick = () => { setPoint(which, { ...it }); list.style.display = "none"; map.flyTo({ center: [it.lng, it.lat] }); };
    list.appendChild(d);
  };
  if (local.length) head(q ? `On the map: ${local.length} ${local.length === 1 ? "place" : "places"}` : `All places on the map (${local.length})`);
  local.forEach(item);
  if (online.length) { head("More from search"); online.forEach(item); }
  if (!local.length && !online.length) head(`"${q}" is not in our map data. Tap the place on the map instead.`);
  list.style.display = "block";
}
function searchBox(inputId, listId, which) {
  let timer;
  const hide = () => { $(listId).style.display = "none"; };
  const update = (showAll) => {
    clearTimeout(timer);
    const q = showAll ? "" : $(inputId).value.trim();
    const local = q ? allPlaces.filter((p) => matches(p.label, q)) : allPlaces;
    showList(listId, which, local, [], q);
    if (q.length < 3) return;
    timer = setTimeout(async () => {
      let found = [];
      try { const res = await fetch("/api/search?q=" + encodeURIComponent(q)); found = res.ok ? await res.json() : []; } catch (e) { /* internet nahi */ }
      const names = new Set(local.map((p) => p.label));
      if ($(inputId).value.trim() === q && document.activeElement === $(inputId))
        showList(listId, which, local, found.filter((p) => !names.has(p.label)), q);
    }, 350);
  };
  $(inputId).addEventListener("input", () => update(false));
  $(inputId).addEventListener("focus", () => { $(inputId).select(); update(true); });   // click par saari jagahein
  $(inputId).addEventListener("blur", () => setTimeout(hide, 150));
  $(inputId).addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); hide(); findPlace(inputId, which); }
    if (e.key === "Escape") hide();
  });
}
searchBox("from", "from-list", "start");
searchBox("to", "to-list", "end");

$("locate").onclick = () => {
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const point = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: "My location" };
      setPoint("start", point);
      showPlaceName("start", point).then(() => { if (state.start === point) $("from").value = point.label = "My location: " + point.label; });
      map.flyTo({ center: [pos.coords.longitude, pos.coords.latitude] });
    },
    () => alert("Could not get your location. Please allow location access in the browser."));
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
// Raftaar: aaram se chalne wala der se pahunchta hai, tab tak dhoop/saaya badal chuka hota hai
document.querySelectorAll("#pace button").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll("#pace button").forEach((b) => b.classList.remove("on"));
    btn.classList.add("on");
    state.pace = btn.dataset.v;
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
// ---------- Din: aaj = live mausam; koi aur din (jaise June demo) = us mahine ka average mausam ----------
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayYmd = () => ymd(new Date());
function selectedDate() {
  const v = $("day").value;
  if (!v) return new Date();
  const [y, mo, d] = v.split("-").map(Number);
  return new Date(y, mo - 1, d);
}
const isToday = () => !$("day").value || $("day").value === todayYmd();
const dayLabel = () => selectedDate().toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function timeString() {
  const m = +$("time").value;
  const hh = String(Math.floor(m / 60)).padStart(2, "0"), mm = String(m % 60).padStart(2, "0");
  const h12 = ((+hh + 11) % 12) + 1;
  const label = `${h12}:${mm} ${+hh < 12 ? "AM" : "PM"}`;
  return { iso: `${ymd(selectedDate())}T${hh}:${mm}`, label: isToday() ? label : `${label}, ${dayLabel()}` };
}
// ---------- Time strip: sooraj ka curve (sirf dikhane ke liye, hisaab backend karta hai) ----------
const LAT = 31.4, LNG = 74.21;   // LDA Avenue
const rad = Math.PI / 180;
// Sooraj ki unchai aur simt, kisi din ke kisi minute par (Pakistan time, UTC+5)
function sunAt(minutes, date = selectedDate()) {
  const n = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)) / 864e5);
  const decl = 23.44 * Math.sin(rad * (360 / 365) * (284 + n));
  const B = rad * (360 / 365) * (n - 81);
  const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);     // minutes
  const solar = minutes + 4 * (LNG - 75) + eot;                                    // solar time (minutes)
  const H = (solar / 4 - 180) * rad;
  const el = Math.asin(Math.sin(LAT * rad) * Math.sin(decl * rad) + Math.cos(LAT * rad) * Math.cos(decl * rad) * Math.cos(H));
  let az = Math.acos((Math.sin(decl * rad) - Math.sin(el) * Math.sin(LAT * rad)) / (Math.cos(el) * Math.cos(LAT * rad))) / rad;
  if (H > 0) az = 360 - az;
  const H0 = Math.acos(-Math.tan(LAT * rad) * Math.tan(decl * rad)) / rad;           // ghuroob ka hour angle
  const sunset = 720 + H0 * 4 - 4 * (LNG - 75) - eot;                              // clock minutes
  return { el: el / rad, az, sunset };
}
const fmt = (m) => { const h = Math.floor(m / 60), mm = String(Math.round(m % 60)).padStart(2, "0"); return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? "AM" : "PM"}`; };
const T0 = 360, T1 = 1140;       // slider: 6 AM se 7 PM

function drawSunCurve() {
  const pts = [];
  let max = 1;
  for (let m = T0; m <= T1; m += 10) { const e = sunAt(m).el; pts.push([m, e]); max = Math.max(max, e); }
  const xy = pts.map(([m, e]) => [((m - T0) / (T1 - T0)) * 1000, 60 - (Math.max(0, e) / max) * 54]);
  const line = "M" + xy.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" L");
  $("curve-line").setAttribute("d", line);
  $("curve-fill").setAttribute("d", `${line} L1000,60 L0,60 Z`);
  $("tb-ticks").innerHTML = [6, 9, 12, 15, 18].map((h) => `<span style="left:${((h * 60 - T0) / (T1 - T0)) * 100}%">${h}</span>`).join("");
}
function moveMarker() {
  const m = +$("time").value;
  $("tb-marker").style.left = `${((m - T0) / (T1 - T0)) * 100}%`;
  const sun = sunAt(m);
  $("sun-val").innerHTML = sun.el > 0
    ? `sun <b>${Math.round(sun.el)}°</b> up<br>direction <b>${Math.round(sun.az)}°</b><br>sunset <b>${fmt(sun.sunset)}</b>`
    : `sun <b>below</b><br>direction <b>${Math.round(sun.az)}°</b><br>sunset <b>${fmt(sun.sunset)}</b>`;
}
drawSunCurve();

// Din badla: sooraj ka curve, saaye, mausam aur raasta sab us din ke
(() => {
  const today = new Date(), shift = (n) => ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
  $("day").value = todayYmd();
  $("day").min = shift(-365);
  $("day").max = shift(365);
})();
$("day").onchange = () => {
  if (!$("day").value) $("day").value = todayYmd();
  $("day").classList.toggle("other", !isToday());
  drawSunCurve();
  $("time-val").textContent = timeString().label;
  moveMarker();
  updateTime();
};

let timeTimer;
$("time").oninput = () => {
  $("time-val").textContent = timeString().label;
  moveMarker();
  clearTimeout(timeTimer);
  timeTimer = setTimeout(updateTime, 250);
};
async function updateTime() {
  const t = timeString();
  $("time-val").textContent = t.label;
  moveMarker();
  await mapReady;
  const [shadows, weather] = await Promise.all([
    fetch("/api/shadows?time=" + t.iso).then((r) => r.json()),
    fetch("/api/weather?time=" + t.iso).then((r) => r.json()),
  ]);
  map.getSource("shadows").setData(shadows);
  // Sooraj jis taraf se hai, deewarein usi taraf se roshan
  lastSun = weather;
  applyLight();
  const day = weather.sun_elevation > 0;
  if (state.result) findRoute();
}

// Buildings par safed roshni, sooraj ki simt se
let lastSun = null;
function applyLight() {
  const el = Math.max(5, lastSun.sun_elevation);
  map.setLight({ anchor: "map", position: [1.5, lastSun.sun_azimuth, 90 - el], color: C.light, intensity: 0.5 });
}

// ---------- Route ----------
// Search: jo naam likha ho usay dhoondo, phir right side par nateeja kholo
$("go").onclick = async () => {
  $("go").disabled = true;
  for (const [box, which] of [["from", "start"], ["to", "end"]]) {
    const typed = $(box).value.trim();
    if ((!state[which] || typed !== state[which].label) && !(await findPlace(box, which))) return goReady();
  }
  $("trip-wait").hidden = !!state.result;
  showResults(true);
  document.querySelector(".right .side-inner").scrollTop = 0;
  await mapReady;
  if (!(await findRoute()) && !state.result && !routeCall) showResults(false);
};
let routeCall = 0, routeCount = 0;       // sirf aakhri maange gaye raaste ka jawab dikhao

function clearRoute() {
  routeCall = 0;
  stopWalk();
  state.result = null;
  if (map.getSource("fastest")) { map.getSource("fastest").setData(empty); map.getSource("coolest").setData(empty); }
  stepMarker.remove(); state.step = null; drawCompass();
  $("trip").hidden = $("trip-wait").hidden = true;
  document.body.classList.remove("has-result");
  showResults(false);
}

async function findRoute() {
  if (!state.start || !state.end) return false;
  const call = routeCall = ++routeCount;
  let done = false;
  $("go").disabled = true; $("go").innerHTML = `${icon("route")} Finding your route...`;
  try {
    const res = await fetch("/api/route", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        start: [state.start.lat, state.start.lng], end: [state.end.lat, state.end.lng],
        time: timeString().iso, user_type: state.userType, max_extra_min: state.extra, pace: state.pace,
      }),
    });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    if (call !== routeCall) return false;
    state.result = data;
    showResult(data);
    done = true;
  } catch (err) {
    if (call === routeCall) alert("Could not find a route: " + err.message);
  } finally {
    if (call === routeCall || !routeCall) goReady();
  }
  if (call === routeCall) routeCall = 0;
  return done;
}
function goReady() {
  $("go").disabled = false; $("go").innerHTML = `${icon("route")} Find my route`;
}

function showResult(data) {
  map.getSource("fastest").setData(data.same ? empty : data.fastest.geojson);
  map.getSource("coolest").setData(data.coolest.geojson);

  document.body.classList.add("has-result");
  showTrip(data);

  // Dono routes screen mein aa jayein
  const bounds = new maplibregl.LngLatBounds();
  [...data.coolest.geojson.features, ...data.fastest.geojson.features]
    .forEach((f) => f.geometry.coordinates.forEach((c) => bounds.extend(c)));
  if (state.start && state.end) [state.start, state.end].forEach((p) => bounds.extend([p.lng, p.lat]));
  const padding = isMobile() ? { top: 90, bottom: 140, left: 30, right: 30 }
                             : { top: 90, bottom: 60, left: 60, right: 120 };
  if (!bounds.isEmpty() && !walk.on) setTimeout(() => map.fitBounds(bounds, { padding, pitch: 50, duration: 800 }), 300);
}

// ---------- Suggested raaste ka temperature + step by step ----------
const metres = (m) => m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(5, Math.round(m / 5) * 5)} m`;
const STEP_ICON = {
  start: "M12 20V5M6 11l6-6 6 6", left: "M18 20v-7a4 4 0 0 0-4-4H5M9 5L5 9l4 4", right: "M6 20v-7a4 4 0 0 1 4-4h9M15 5l4 4-4 4",
  uturn: "M17 20V9a5 5 0 0 0-10 0v8M3.5 13.5L7 17l3.5-3.5", end: "M6 21V4h11l-2.5 4L17 12H6",
};
let nowWeather = null;
// Do jagahon ke beech faasla (m) aur simt: jagah aksar sarak se thori hat kar hoti hai
const WINDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
function gap(a, b) {
  const dy = (b.lat - a.lat) * 111320, dx = (b.lng - a.lng) * 111320 * Math.cos(a.lat * rad);
  const deg = (Math.atan2(dx, dy) / rad + 360) % 360;
  return { m: Math.hypot(dx, dy), dir: WINDS[Math.round(deg / 45) % 8] };
}

// ---------- Mausam ka manzar: temperature ke peeche asli mausam (Open-Meteo ka WMO code) ----------
const SKY_NAME = { clear: "Sunny", partly: "Partly cloudy", cloudy: "Cloudy", fog: "Foggy", rain: "Rainy", storm: "Thunderstorm" };
function skyKind(code) {
  if (code == null || code <= 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code <= 48) return "fog";
  return code >= 95 ? "storm" : "rain";
}
function drawSky(kind, el, at) {
  const light = el <= -1 ? "night" : el < 8 ? "low" : "day";       // low = suraj nikalne / doobne ke qareeb
  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i, (i * 0.618034) % 1)).join("");
  const cloud = (x, y, size, sec) => `<svg class="cloud" viewBox="0 0 120 60" style="left:${x}%;top:${y}px;width:${size}px;animation-duration:${sec}s"><path d="M26 56a20 20 0 0 1-2-39.900A28 28 0 0 1 77 14a21 21 0 0 1 17 42z"/></svg>`;
  let html = "";
  if (light === "night" && (kind === "clear" || kind === "partly"))
    html += many(22, (i, r) => `<i class="star" style="left:${(r * 100).toFixed(1)}%;top:${(i * 37) % 105}px;animation-delay:${-i * 0.4}s"></i>`);
  if (kind === "clear" || kind === "partly") html += light === "night" ? '<i class="moon"></i>' : '<i class="sun"></i>';
  if (kind === "partly") html += cloud(52, 34, 104, 16) + cloud(74, 72, 76, 21);
  if (kind === "cloudy") html += cloud(38, 4, 120, 22) + cloud(66, 26, 130, 17) + cloud(48, 66, 96, 26);
  if (kind === "rain" || kind === "storm") {
    html += cloud(36, -12, 130, 22) + cloud(64, -4, 140, 18);
    html += many(34, (i, r) => `<i class="drop" style="left:${(r * 104).toFixed(1)}%;animation-delay:${(-i * 0.137).toFixed(2)}s;animation-duration:${(0.7 + (i % 5) * 0.09).toFixed(2)}s"></i>`);
  }
  if (kind === "storm") html += '<i class="flash"></i>';
  if (kind === "fog") html += many(9, (i) => `<i class="mist" style="top:${2 + i * 34}px;animation-duration:${13 + i * 3}s;animation-delay:${-i * 4}s"></i>`);
  $("sky").className = `sky ${kind} ${light}`;
  $("sky").innerHTML = html;
  $("sky-name").textContent = !at ? "" : `${kind === "clear" && light === "night" ? "Clear" : SKY_NAME[kind]} at ${at}`;
}

async function showTrip(data) {
  const r = data.coolest, w = data.weather, at = timeString().label;
  drawSky(skyKind(w.code), sunAt(+$("time").value).el, w.live ? at : "");
  $("trip-temp").innerHTML = `${Math.round(r.feels_avg)}<small>°C</small>`;
  $("trip-facts").textContent = `${Math.round(r.minutes)} min · ${(r.distance_m / 1000).toFixed(2)} km · ${r.sun_percent}% in the sun`;
  const extra = Math.round(data.coolest.minutes - data.fastest.minutes), less = data.fastest.sun_percent - r.sun_percent;
  // Mausam khud dekha jata hai: garmi mein saaya (cool), thand mein dhoop (warm), beech mein seedha raasta
  const quick = extra > 0 ? `${extra} min longer than` : "About as quick as";
  const why = {
    cool: { same: "It's hot, and the fastest way is already the coolest one.", diff: `${quick} the fastest way, with ${less}% less sun to keep you cool.` },
    warm: { same: "It's cold, and the fastest way is already the sunniest one.", diff: `${quick} the fastest way, with ${-less}% more sun to keep you warm.` },
    comfortable: { same: "The weather is comfortable now, so the fastest way is best.",
                   diff: `${quick} the fastest way, picked for how the weather changes while you walk.` },
  }[data.mode] || { same: "", diff: "" };
  $("trip-note").textContent = `Leaving at ${at}. ` + (data.same || less === 0 ? why.same : why.diff);

  // Raaste mein pani (50 m ke andar): naam CSV se aate hain, is liye textContent
  const stops = r.water || [];
  $("trip-water").innerHTML = icon("drop");
  $("trip-water").append(stops.length
    ? `${stops.length} water ${stops.length === 1 ? "stop" : "stops"} on this route: ${stops.map((w) => w.name).join(", ")}`
    : "No water stop on this route");

  // Steps: naam OSM se aate hain, is liye textContent
  const list = $("steps");
  list.innerHTML = "";
  r.steps.forEach((s, i) => {
    const li = document.createElement("li"), btn = document.createElement("button"), box = document.createElement("div");
    const title = document.createElement("b"), sub = document.createElement("small");
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${STEP_ICON[s.kind]}"/></svg>`;
    const street = s.street ? ` ${s.kind === "start" ? "along" : "onto"} ${s.street}` : "";
    title.textContent = s.kind === "end" ? `Arrive at ${state.end.label}` : s.text + (s.turn ? ` ${s.turn}°` : "") + street;
    const off = s.kind === "end" ? gap(s, state.end) : s.kind === "start" ? gap(state.start, s) : { m: 0 };
    const far = off.m > 25;            // is se kam ho to jagah sarak par hi samjho
    if (s.kind === "end" && far) title.textContent = `End of the route for ${state.end.label}`;
    sub.textContent = s.kind === "end" ? (far ? `It is about ${metres(off.m)} ${off.dir} of here` : "You are there")
      : (far ? `First walk about ${metres(off.m)} ${off.dir} to the street. ` : "") + (Math.abs(s.curve) < 25 ? `Go straight ${metres(s.distance_m)}, facing ${s.compass} (${s.heading}°)`
        : `Follow the road ${metres(s.distance_m)} as it curves ${s.curve > 0 ? "right" : "left"}, starting ${s.compass} (${s.heading}°)`) + (data.utci_sun > data.utci_shade ? ` · ${s.sun_percent}% sun` : "");
    box.append(title, sub); btn.append(box); li.append(btn); list.append(li);
    btn.onclick = () => goToStep(i);
  });
  $("steps-box").hidden = !r.steps.length;
  $("steps-count").textContent = `${r.steps.length} steps`;
  if (!r.steps.length) $("trip-note").textContent = "These two places are on the same corner. No walk needed.";
  stepMarker.remove(); state.step = null; drawCompass();
  $("trip-wait").hidden = true;
  $("trip").hidden = false;
  showGraphs(data);
  $("walk").hidden = !r.steps.length;
  if (walk.on) { walk.along = null; walk.arrived = false; if (walk.pos) onPosition(walk.pos); }

  // Aaj: abhi ka asal temperature (slider wala nahi). Koi aur din: us waqt ka average temperature
  $("trip-now").textContent = "";
  const other = !isToday();
  try { nowWeather = await (await fetch("/api/weather" + (other ? "?time=" + timeString().iso : ""))).json(); } catch (e) { nowWeather = null; }
  if (state.result === data && nowWeather)
    $("trip-now").textContent = other
      ? `Temperature on ${dayLabel()}: ${Math.round(nowWeather.temp)}°C (average Lahore weather for this month, not live)`
      : `Current temperature: ${Math.round(nowWeather.temp)}°C${nowWeather.live ? "" : " (estimated)"}`;
}

// ---------- Graphs: yehi raasta din bhar kaisa rahega, aur kab nikalna behtar hai ----------
function niceTicks(lo, hi) {
  const step = [1, 2, 5, 10, 20].find((s) => Math.ceil(hi / s) - Math.floor(lo / s) <= 4) || 20;
  const ticks = [];
  for (let t = Math.floor(lo / step) * step; t < hi + step; t += step) ticks.push(t);
  if (ticks.length < 2) ticks.push(ticks[0] + step);
  return ticks;
}
const deg1 = (v) => `${Math.round(v)}°`;

function drawChart(id, rows, { fast, nowLabel, name }) {
  const W = 290, H = 128, L = 28, R = 8, T = 16, B = 20, now = +$("time").value;
  const vals = rows.flatMap((r) => fast ? [r.coolest, r.fastest] : [r.coolest]);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals)), lo = ticks[0], hi = ticks.at(-1);
  const first = rows[0].minutes, last = rows.at(-1).minutes;
  const x = (m) => L + ((m - first) / (last - first)) * (W - L - R), y = (v) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
  const path = (key) => "M" + rows.map((r) => `${x(r.minutes).toFixed(1)},${y(r[key]).toFixed(1)}`).join("L");
  const cur = rows.find((r) => r.minutes === now), mid = rows[Math.floor(rows.length / 2)].minutes;
  const box = $(id), edge = cur && x(now) > W - 50 ? "end" : cur && x(now) < L + 20 ? "start" : "middle";
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${name}. Feels like ${deg1(rows[0].coolest)} at ${fmt(first)} and ${deg1(rows.at(-1).coolest)} at ${fmt(last)}.">
    ${ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 6}" y="${y(t) + 3.5}" text-anchor="end">${t}°</text>`).join("")}
    <text x="${L}" y="${H - 4}">${fmt(first)}</text>${rows.length > 5 ? `<text x="${x(mid)}" y="${H - 4}" text-anchor="middle">${fmt(mid)}</text>` : ""}<text x="${W - R}" y="${H - 4}" text-anchor="end">${fmt(last)}</text>
    ${fast ? `<path class="fast" d="${path("fastest")}"/>` : ""}<path class="cool" d="${path("coolest")}"/>
    ${cur ? `<circle class="dot-now" cx="${x(now)}" cy="${y(cur.coolest)}" r="5"/><text x="${x(now)}" y="${Math.max(10, y(Math.max(cur.coolest, fast ? cur.fastest : cur.coolest)) - 9)}" text-anchor="${edge}">${nowLabel}</text>` : ""}
    <line class="cross" y1="${T - 6}" y2="${H - B}" visibility="hidden"/></svg><div class="chart-tip" hidden></div>`;
  const svg = box.querySelector("svg"), cross = box.querySelector(".cross"), tip = box.querySelector(".chart-tip");
  box.onpointermove = (e) => {
    const b = svg.getBoundingClientRect(), px = ((e.clientX - b.left) / b.width) * W;
    const r = rows.reduce((a, c) => Math.abs(x(c.minutes) - px) < Math.abs(x(a.minutes) - px) ? c : a);
    cross.setAttribute("x1", x(r.minutes)); cross.setAttribute("x2", x(r.minutes)); cross.setAttribute("visibility", "visible");
    tip.innerHTML = `<b>${deg1(r.coolest)}</b> at ${fmt(r.minutes)}, ${r.coolest_sun}% sun` + (fast ? `<br>Fastest way <b>${deg1(r.fastest)}</b>, ${r.fastest_sun}% sun` : "");
    tip.hidden = false;
    const half = tip.offsetWidth / 2, at = (x(r.minutes) / W) * b.width;
    tip.style.left = `${Math.min(b.width - half, Math.max(half, at))}px`;
  };
  box.onpointerleave = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
}

function jumpButton(id, text, minutes) {
  $(id).hidden = !text;
  $(id).textContent = text || "";
  $(id).onclick = () => { $("time").value = minutes; $("time").oninput(); };
}

// UTCI ke hisaab se 9° se 26° aaram deh hai: is se kitna bahar hai
let comfort = [18, 26];   // backend ka COMFORT (UTCI °C): is se neeche thand, upar garmi
const strain = (v) => Math.max(comfort[0] - v, v - comfort[1], 0);

function showGraphs(data) {
  const rows = data.hours || [], now = +$("time").value;
  if (data.comfort) comfort = data.comfort;
  $("graphs").hidden = !rows.length;
  if (!rows.length) return;
  const at = rows.find((r) => r.minutes === now) || rows[0];

  // 1. Poora din: suggested (seedhi line) aur fastest (tooti line)
  const fast = !data.same;
  $("key-fast").hidden = !fast;
  drawChart("chart-day", rows, { fast, nowLabel: "you", name: "This route through the day" });
  const hot = rows.reduce((a, b) => b.coolest > a.coolest ? b : a), cold = rows.reduce((a, b) => b.coolest < a.coolest ? b : a);
  $("say-day").textContent = `Warmest at ${deg1(hot.coolest)} around ${fmt(hot.minutes)}, coolest at ${deg1(cold.coolest)} around ${fmt(cold.minutes)}.`;

  // 2. Agle 4 ghante: kab nikalna behtar hai
  const next = rows.filter((r) => r.minutes >= now && r.minutes <= now + 240);
  $("chart-leave").hidden = next.length < 2;
  if (next.length < 2) {
    $("say-leave").textContent = "No later times left on today's slider.";
    return jumpButton("jump-leave", "");
  }
  drawChart("chart-leave", next, { fast: false, nowLabel: fmt(now), name: "Leaving later" });
  const best = next.reduce((a, b) => strain(b.coolest) < strain(a.coolest) - 0.05 ? b : a);
  const gain = Math.round(Math.abs(best.coolest - at.coolest));
  const worth = strain(at.coolest) - strain(best.coolest) >= 1;
  $("say-leave").textContent = strain(at.coolest) === 0 ? `${fmt(now)} is already comfortable. No need to wait.`
    : worth ? `Leaving at ${fmt(best.minutes)} feels ${gain}° ${best.coolest < at.coolest ? "cooler" : "warmer"}.`
    : "Waiting up to 4 hours won't make it more comfortable.";
  jumpButton("jump-leave", worth ? `Leave at ${fmt(best.minutes)}` : "", best.minutes);
}

const stepEl = document.createElement("div");
stepEl.className = "step-arrow";
stepEl.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 2l8 19-8-5-8 5z"/></svg>`;
const stepMarker = new maplibregl.Marker({ element: stepEl, rotationAlignment: "map", pitchAlignment: "map" });

// Qadam par click: map wahan jata hai aur chalne ki simt upar ho jati hai
function goToStep(i) {
  const s = state.result.coolest.steps[i];
  state.step = s;
  markStep(i);
  if (walk.on) { walk.follow = false; drawLive(); }
  stepMarker.setLngLat([s.lng, s.lat]).setRotation(s.heading).addTo(map);
  if (isMobile()) showResults(false);
  map.flyTo({ center: [s.lng, s.lat], zoom: 17, bearing: s.heading, pitch: 50, duration: 900 });
  drawCompass();
}
function markStep(i) {
  [...$("steps").querySelectorAll("button")].forEach((b, n) => { b.classList.toggle("on", n === i); b.setAttribute("aria-current", n === i ? "step" : "false"); });
}

// ---------- Compass ----------
// N hamesha asal north par; teer = chune hue qadam ki simt (warna map ka upar wala rukh)
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
$("compass-ticks").innerHTML = Array.from({ length: 24 }, (_, i) => `<line x1="50" y1="4" x2="50" y2="${i % 6 ? 7 : 9}" transform="rotate(${i * 15} 50 50)"/>`).join("");
function drawCompass() {
  const up = ((map.getBearing() % 360) + 360) % 360;
  const deg = walk.on && walk.heading != null ? Math.round(walk.heading) % 360 : state.step ? state.step.heading : Math.round(up) % 360;
  $("compass-dial").setAttribute("transform", `rotate(${-up} 50 50)`);
  $("compass-needle").setAttribute("transform", `rotate(${deg} 50 50)`);
  $("compass-read").textContent = `${deg}° ${DIRS[Math.round(deg / 45) % 8]}`;
}
map.on("rotate", drawCompass);
$("compass").onclick = () => { if (walk.on) { walk.follow = false; drawLive(); } map.easeTo({ bearing: 0, duration: 500 }); };

// ---------- Live GPS: chalte waqt map, compass aur qadam saath chalte hain ----------
const meEl = document.createElement("div");
meEl.className = "me no-heading";
meEl.innerHTML = `<svg viewBox="0 0 44 44"><path class="cone" d="M22 22L8 -4Q22 -12 36 -4Z"/><circle cx="22" cy="22" r="8"/></svg>`;
const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: "map", pitchAlignment: "viewport" });
const OFF_ROUTE = 35;      // itne meter (+ GPS ki ghalti) se zyada door = raaste se hat gaye
const LIVE_ICON = { ...STEP_ICON, wait: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18", warn: "M12 4L2.5 20h19L12 4M12 10v4M12 17v.1" };

function live(iconName, main, sub, act) {
  $("live-icon").setAttribute("d", LIVE_ICON[iconName]);
  if ($("live-main").textContent !== main) $("live-main").textContent = main;
  $("live-sub").textContent = sub || "";
  $("live-act").hidden = !act;
  if (act) { $("live-act").textContent = act[0]; $("live-act").onclick = act[1]; }
}

// Raaste ki line par sab se qareeb jagah: shuru se kitne meter (along), line se kitna door (off)
function snap(line, p, last) {
  const kx = 111320 * Math.cos(p.lat * rad), ky = 111320;
  let run = 0, best = null;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1][0] - p.lng) * kx, ay = (line[i - 1][1] - p.lat) * ky;
    const dx = (line[i][0] - p.lng) * kx - ax, dy = (line[i][1] - p.lat) * ky - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (len * len)));
    const off = Math.hypot(ax + t * dx, ay + t * dy), along = run + t * len;
    // Raasta do dafa aik jagah se guzre to pichli jagah ke qareeb wala hissa chuno
    const score = off + (last == null ? 0 : Math.min(30, Math.abs(along - last) / 20));
    if (!best || score < best.score) best = { off, along, score };
    run += len;
  }
  return { ...best, total: run };
}

function setHeading(deg, source) {
  if (!walk.on || deg == null || Number.isNaN(deg)) return;
  walk.source = source;
  deg = (deg + 360) % 360;
  if (walk.heading != null && Math.abs(((deg - walk.heading + 540) % 360) - 180) < 3) return;    // halki kaanp ko chhoro
  walk.heading = deg;
  meEl.classList.remove("no-heading");
  meMarker.setRotation(deg);
  drawCompass();
  if (Date.now() - walk.turned > 250) { walk.turned = Date.now(); followMe(300); }
}

// Phone ka apna compass (laptop mein nahi hota, wahan simt chalne se nikalti hai)
function onOrientation(e) {
  let deg = null;
  if (typeof e.webkitCompassHeading === "number") deg = e.webkitCompassHeading;
  else if (e.absolute && e.alpha != null) deg = 360 - e.alpha;
  if (deg != null) setHeading(deg + ((screen.orientation && screen.orientation.angle) || 0), "phone");
}

function followMe(duration = 700) {
  if (!walk.on || !walk.follow || !walk.near || !walk.pos) return;
  map.easeTo({ center: [walk.pos.lng, walk.pos.lat], zoom: Math.max(16.5, map.getZoom()), pitch: 50, duration,
    ...(walk.heading != null ? { bearing: walk.heading } : {}) });
}
function recenter() { walk.follow = true; stepMarker.remove(); followMe(); drawLive(); }

function onPosition(pos) {
  if (!walk.on || !state.result) return;
  const before = walk.fix;
  walk.pos = pos;
  walk.error = null;
  // Simt: phone ka compass, warna GPS, warna pichli jagah se
  if (walk.source !== "phone") {
    if (pos.heading != null && !Number.isNaN(pos.heading) && pos.speed > 0.5) setHeading(pos.heading, "gps");
    else if (before) {
      const dy = (pos.lat - before.lat) * 111320, dx = (pos.lng - before.lng) * 111320 * Math.cos(pos.lat * rad);
      if (Math.hypot(dx, dy) > Math.max(5, Math.min(20, pos.accuracy / 2))) setHeading(Math.atan2(dx, dy) / rad, "move");
    }
  }
  if (!before || gap(before, pos).m > Math.max(5, Math.min(20, pos.accuracy / 2))) walk.fix = pos;
  meMarker.setLngLat([pos.lng, pos.lat]).addTo(map);

  const at = snap(state.result.coolest.line, pos, walk.along);
  walk.off = at.off;
  walk.near = at.off < 1000;                    // bohat door ho to map wahan na le jao
  walk.lost = at.off > OFF_ROUTE + Math.min(60, pos.accuracy);
  if (!walk.lost) {
    walk.along = at.along; walk.total = at.total;
    if (at.total - at.along < 15) walk.arrived = true;
  }
  drawLive();
  followMe();
}

function drawLive() {
  if (!walk.on) return;
  if (walk.error) return live("warn", walk.error[0], walk.error[1], walk.error[2]);
  if (!walk.pos) return live("wait", "Finding your location...", "Allow location access if the browser asks");
  const steps = state.result.coolest.steps, name = state.end.label;
  if (walk.arrived) {
    const g = gap(walk.pos, state.end);
    markStep(steps.length - 1);
    return live("end", "You have arrived", g.m > 25 ? `${name} is about ${metres(g.m)} ${g.dir} of you` : name);
  }
  if (walk.lost) {
    markStep(-1);
    const inside = walk.pos.lng > AREA_BOX[0][0] && walk.pos.lng < AREA_BOX[1][0] && walk.pos.lat > AREA_BOX[0][1] && walk.pos.lat < AREA_BOX[1][1];
    return live("warn", `You are ${metres(walk.off)} away from the route`,
      inside ? "Go back to the line, or get a new route from here" : "You are outside the LDA Avenue map area",
      inside ? ["New route", reroute] : null);
  }
  let i = 0;
  while (i < steps.length - 2 && steps[i + 1].at_m <= walk.along + 3) i++;
  markStep(i);
  const next = steps[i + 1], ahead = next.at_m - walk.along;
  const what = next.kind === "end" ? "Arrive" : `${next.text} ${next.turn}°`;
  const left = walk.total - walk.along;
  live(ahead > 60 ? "start" : next.kind, ahead > 60 ? `Keep going ${metres(ahead)}` : ahead < 12 ? `${what} now` : `${what} in ${metres(ahead)}`,
    `${ahead > 60 ? `Then ${what[0].toLowerCase() + what.slice(1)} · ` : ""}${metres(left)} left, about ${Math.max(1, Math.round(left / 75))} min · GPS ±${Math.round(walk.pos.accuracy)} m`,
    walk.follow ? null : ["Recenter", recenter]);
}

// Raasta chhoot gaya: abhi ki jagah se naya raasta, GPS chalta rahe
async function reroute() {
  const p = walk.pos;
  state.start = { lat: p.lat, lng: p.lng, label: "My location" };
  $("from").value = "My location";
  startMarker.setLngLat([p.lng, p.lat]);
  live("wait", "Finding a new route...", "");
  if (!(await findRoute())) drawLive();
}

async function startWalk() {
  if (!state.result) return;
  Object.assign(walk, { on: true, follow: true, pos: null, fix: null, heading: null, source: null, along: null, lost: false, near: false, arrived: false, error: null, turned: 0 });
  state.step = null; stepMarker.remove();
  $("live").hidden = false;
  $("walk").querySelector("span").textContent = "Stop walking";
  if (isMobile()) showResults(false);
  drawLive();
  if (!navigator.geolocation || !window.isSecureContext) {
    walk.error = ["Location is not available here", "On a phone the site must be opened over https"];
    return drawLive();
  }
  // iPhone compass ki ijazat click ke foran baad hi mang sakte hain
  if (window.DeviceOrientationEvent && DeviceOrientationEvent.requestPermission) DeviceOrientationEvent.requestPermission().catch(() => {});
  window.addEventListener("deviceorientationabsolute", onOrientation);
  window.addEventListener("deviceorientation", onOrientation);
  watchGps();
  const run = walk.run = {};
  try { const lock = await navigator.wakeLock.request("screen"); if (walk.on && walk.run === run) walk.lock = lock; else lock.release(); } catch (e) { /* screen jagti rakhna zaroori nahi */ }
}
function watchGps() {
  if (walk.watch != null) navigator.geolocation.clearWatch(walk.watch);
  walk.error = null;
  drawLive();
  walk.watch = navigator.geolocation.watchPosition(
    ({ coords: c }) => onPosition({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, heading: c.heading, speed: c.speed }),
    (err) => {
      if (!walk.on) return;
      if (err.code === 1) walk.error = ["Location is blocked", "Allow location for this site in the browser, then try again", ["Try again", watchGps]];
      else if (!walk.pos || err.code === 2) walk.error = ["No GPS signal yet", "Still trying. It works best outdoors"];
      drawLive();
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}
function stopWalk() {
  if (!walk.on) return;
  walk.on = false;
  walk.run = null;
  if (walk.watch != null) navigator.geolocation.clearWatch(walk.watch);
  walk.watch = null;
  window.removeEventListener("deviceorientationabsolute", onOrientation);
  window.removeEventListener("deviceorientation", onOrientation);
  if (walk.lock) { walk.lock.release().catch(() => {}); walk.lock = null; }
  meMarker.remove(); meEl.classList.add("no-heading");
  $("live").hidden = true;
  $("walk").querySelector("span").textContent = "Start walking";
  markStep(-1);
  drawCompass();
}
$("walk").onclick = () => walk.on ? stopWalk() : startWalk();
$("live-stop").onclick = stopWalk;
map.on("dragstart", () => { if (walk.on) { walk.follow = false; drawLive(); } });
drawCompass();

// Waqt page khulte hi set, map ka intezar nahi (warna foran Search dabane par ghalat waqt jata)
setNowOnSlider();
$("time-val").textContent = timeString().label;
moveMarker();
