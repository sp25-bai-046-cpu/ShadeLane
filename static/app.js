// STEP 6: Frontend. Map, search, sliders aur results. Backend ki /api/... calls yahan se hoti hain.

const CENTER = [74.2107, 31.4006]; // COMSATS Lahore (lng, lat)
const state = { start: null, end: null, userType: "normal", extra: 5, result: null };
const $ = (id) => document.getElementById(id);
const empty = { type: "FeatureCollection", features: [] };

// ---------- Map ----------
const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/positron",
  center: CENTER, zoom: 15.5, pitch: 55, bearing: -20,
});
map.addControl(new maplibregl.NavigationControl(), "bottom-right");
const startMarker = new maplibregl.Marker({ color: "#14b8a6" });
const endMarker = new maplibregl.Marker({ color: "#f97316" });

map.on("load", async () => {
  // Saaye (buildings ke neeche)
  map.addSource("shadows", { type: "geojson", data: empty });
  map.addLayer({ id: "shadows", type: "fill", source: "shadows", paint: { "fill-color": "#1e293b", "fill-opacity": 0.22 } });

  // Routes: fastest (grey, dashed) + coolest (dhoop orange, saaya teal)
  map.addSource("fastest", { type: "geojson", data: empty });
  map.addSource("coolest", { type: "geojson", data: empty });
  map.addLayer({ id: "fastest", type: "line", source: "fastest",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#94a3b8", "line-width": 5, "line-dasharray": [1.5, 1.5] } });
  map.addLayer({ id: "coolest", type: "line", source: "coolest",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["get", "sunny"], "#f97316", "#14b8a6"], "line-width": 7 } });

  // 3D buildings, height backend se
  const buildings = await (await fetch("/api/buildings")).json();
  map.addSource("buildings", { type: "geojson", data: buildings });
  map.addLayer({ id: "buildings-3d", type: "fill-extrusion", source: "buildings", paint: {
    "fill-extrusion-height": ["get", "height"],
    "fill-extrusion-color": ["interpolate", ["linear"], ["get", "height"], 4, "#d6d0c2", 18, "#a89f8c"],
    "fill-extrusion-opacity": 0.92 } });

  // 3D darakht (Meta satellite map se): taaj zameen se thora upar shuru hota hai
  const trees = await (await fetch("/api/trees")).json();
  map.addSource("trees", { type: "geojson", data: trees });
  map.addLayer({ id: "trees-3d", type: "fill-extrusion", source: "trees", paint: {
    "fill-extrusion-height": ["get", "height"],
    "fill-extrusion-base": ["*", ["get", "height"], 0.35],
    "fill-extrusion-color": "#5fae6e",
    "fill-extrusion-opacity": 0.85 } });

  setNowOnSlider();
  updateTime();
});

// Map par tap: pehla start, phir destination
map.on("click", (e) => {
  const point = { lat: e.lngLat.lat, lng: e.lngLat.lng, label: "Map par chuna hua jagah" };
  if (!state.start || state.end) { setPoint("start", point); state.end = null; endMarker.remove(); $("to").value = ""; }
  else setPoint("end", point);
});

function setPoint(which, p) {
  state[which] = p;
  const marker = which === "start" ? startMarker : endMarker;
  marker.setLngLat([p.lng, p.lat]).addTo(map);
  $(which === "start" ? "from" : "to").value = p.label;
  $("go").disabled = !(state.start && state.end);
}

// ---------- Address search ----------
function searchBox(inputId, listId, which) {
  let timer;
  $(inputId).addEventListener("input", () => {
    clearTimeout(timer);
    const q = $(inputId).value.trim();
    if (q.length < 3) { $(listId).style.display = "none"; return; }
    timer = setTimeout(async () => {
      const res = await fetch("/api/search?q=" + encodeURIComponent(q));
      const items = res.ok ? await res.json() : [];
      $(listId).innerHTML = "";
      items.forEach((it) => {
        const div = document.createElement("div");
        div.textContent = it.label;
        div.onclick = () => { setPoint(which, it); $(listId).style.display = "none"; map.flyTo({ center: [it.lng, it.lat] }); };
        $(listId).appendChild(div);
      });
      if (!items.length) $(listId).innerHTML = "<div>Kuch nahi mila (sirf LDA Avenue ke aas paas)</div>";
      $(listId).style.display = "block";
    }, 350);
  });
}
searchBox("from", "from-list", "start");
searchBox("to", "to-list", "end");

$("locate").onclick = () => {
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setPoint("start", { lat: pos.coords.latitude, lng: pos.coords.longitude, label: "Meri location" });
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
