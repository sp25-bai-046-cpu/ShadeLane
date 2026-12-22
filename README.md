---
title: ShadeLane
emoji: 🌳
colorFrom: green
colorTo: yellow
sdk: docker
app_port: 7860
pinned: false
---

# 🌳 ShadeLane: dhoop se bach kar chalne ka raasta

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/sp25-bai-046-cpu/thandi-raah)

**Browser mein chalayein:** upar wala button dabayein → *Create codespace*. App khud install ho kar chal jayegi (pehli dafa ~3–5 min), aur website naye tab mein khul jayegi. Na khule to neeche **PORTS** tab mein port 8000 ke saath globe 🌐 icon dabayein.

COMSATS Lahore / LDA Avenue ke aas paas (~3 × 3 km) paidal chalne ke **2 raaste** batata hai:
- **Fastest**: sab se jaldi pahunchne wala
- **Coolest**: jis par sab se kam dhoop aur garmi ho (aap ki extra-minute ki shart ke andar)

Saath mein 3D buildings, waqt ke saath badalte saaye, aur "feels like" garmi (UTCI).

---

## Chalana kaise hai (Windows / Mac / Linux)

Sirf **Python 3.10+** chahiye. Node.js ki zaroorat nahi.

```bash
pip install -r requirements.txt
python main.py
```
Phir browser mein kholein: **http://localhost:8000**

`data/` folder pehle se bana hua hai. `prepare_data.py` dobara chalane ki zaroorat nahi, siwaye is ke ke aap data naya banana chahein (us ke liye `data/` ki files delete karke `python prepare_data.py`).

---

## Files (sirf itni hi hain)

| File | Kaam |
|---|---|
| `prepare_data.py` | **Step 1.** Aik dafa: OSM se sarkein, Google se buildings + asal height, Meta se darakht + height |
| `engine.py` | **Step 2–4.** Sooraj, saaye, garmi (UTCI) aur routing ka saara hisaab |
| `main.py` | **Step 5.** FastAPI backend: 5 API endpoints + website serve karta hai |
| `static/index.html` | **Step 6.** Website ka design (map, search, sliders, results) |
| `static/app.js` | Website ka kaam: map banana, API call karna, routes dikhana |
| `static/logo.svg` | ShadeLane ka logo |
| `static/lib/` | MapLibre (map library) ki copy, internet CDN ki zaroorat nahi |
| `data/` | Tayyar data: `area.osm`, `streets.graphml`, `buildings.geojson`, `trees.geojson`, `water_points.csv` |

---

## Viva ke liye: har step aasaan alfaaz mein

### Step 1: Data (`prepare_data.py`)
- **Ilaqa (hadd):** sirf **LDA Avenue ki asal sarkari hadd** (OpenStreetMap way 900432184) + **COMSATS Lahore campus** (way 321228974). `make_area()` dono shapes OSM API se laata hai aur `data/area.geojson` mein rakhta hai. Sarkein, buildings, darakht aur search sab isi hadd (+30 m kinara) ke andar hain. Bahria Town, Safari Villas waghera bahar. Map par halki neeli dashed line yahi hadd hai, bahar ka hissa halka andhera.
- **Sarkein:** OpenStreetMap ki API se area ka data (`area.osm`), phir **OSMnx** us se graph banata hai. Har mor (chauraha) aik *node*, har sarak ka tukra aik *edge* (lambai meters mein). Motorway / private sarkein nikaal di. Sarkein hadd ke polygon par kaat di (`truncate_graph_polygon`). **4120 street segments.**
- **Buildings:** OSM mein sirf ~200 buildings thin. Is liye **Google Open Buildings** (satellite + AI se bani shapes) use ki: bari file ko *stream* karke sirf LDA + COMSATS hadd ki buildings rakhi (confidence ≥ 0.70). 5476 shapes mili, jin mein se **5343 buildings** rakhi (neeche dekhein).
- **OSM ki asal manzilein pehle:** jin buildings ki manzilein/height logon ne OpenStreetMap mein likhi hain (hamare ilaqe mein 66 Google shapes), un ki height = manzilein × 3.2 m. Baqi sab ki height Google se.
- **Height (asal satellite data):** Google ka **Open Buildings 2.5D Temporal** (2023) har 0.5 m pixel par building ki height deta hai. Har building ki shape ke andar ke pixels ka **median** = us building ki height. Koi andaza ya rule nahi: har height Google ke data se hai.
  - Pehle 2023 ka map: **5059 buildings**. Jo 2023 mein na mili, un ke liye 2022, 2021 … 2016 ke map dekhe: **218 aur** mil gayi.
  - **133 shapes chhor di**: kisi bhi saal Google ke height map mein (aur OSM mein bhi) inki height nahi thi. Yeh sab 6–43 m² ki choti cheezein hain (kamra, shed, ya ghalat pehchani shape), saaye par asar na hone ke barabar.
  - Height median 5 m, sab se oonchi 23 m.
- **Microsoft buildings (Google mein jo nahi thin):** `microsoft_buildings()` Overture Maps (Dec 2026 release) se **Microsoft ML Buildings** padhta hai.
  - Hadd ke andar Microsoft ki 2083 buildings sirf Microsoft mein thin; in mein se 1657 hamari Google buildings se takrati thin (pehle se hain). **426 bilkul nayi.**
  - Saboot: Google ki **2023** satellite tasveer ka "building presence" (0–1) dekha. Hamari 90% asal buildings 0.13 se upar hain, is liye wohi had rakhi.
  - **281 add ki:** Google 2023 ne bhi wahan building dekhi, aur **asal height Google 2.5D 2023** se mili (median 2.8 m, sab se oonchi 18.5 m). `source = microsoft+google_2.5d_2023`.
  - **145 chhor di:** Google ne 2023 mein wahan building nahi dekhi, aur kahin se asal height nahi mili (ya to 2023 ke baad bani hain, ya Microsoft ki ghalti, ya gir chuki hain: farq karne ka koi free asal data nahi).
  - Kul buildings ab **5624** (Google 5277 + OSM 66 + Microsoft 281).
- **Trees (asal satellite data):** Meta + WRI ka **Canopy Height Maps v2** (March 2026 mein release, naya DINOv3 AI model; purane v1 se kaafi zyada accurate). Har ~1.2 m pixel par darakht ki height; hamare ilaqe ki satellite tasveer **18 Feb 2020** ki hai. Sirf apna hissa padha, 3 m se oonche pixels ko darakht maana, buildings ki chhaton wale pixels hata diye. Jude hue pixels ka har group = aik darakht ya jhund, us ki **average height**; 5 m² se chhote tukre chhor diye. **3065 darakht/jhund**, height 3–12.4 m (median 3.6 m).

### Step 2: Saaye (`engine.py` → `sun_position`, `shadow_of`, `shadows`)
1. **pvlib** se kisi bhi waqt sooraj ki **unchai (elevation)** aur **simt (azimuth)** nikalti hai (Lahore 31.40°N).
2. Saaye ki lambai = **height ÷ tan(elevation)**. Building ki shape ko sooraj ki **ulti taraf** itna kheench kar dono shapes ko jod dete hain (convex hull) → yeh us building ka saaya.
3. Darakht ke taaj (crown) ki shape ko bhi isi tarah us ki apni height se kheencha jata hai.
4. Har sarak par **har 10 m par points**, sarak ke **dono kinaron par** (beech se 4 m, kyun ke paidal kinare par chalta hai). Jo points saaye ke andar hain woh shade mein. Jo kinara zyada saaye wala ho, paidal woh chunega → us sarak ka **sun %**.
5. **Cache:** har din ke har aadhe ghante ka hisaab aik dafa hota hai (`lru_cache`), phir foran jawab.

### Step 3: Garmi (`engine.py` → `get_weather`, `heat`)
1. **Open-Meteo** se ghante-war: temperature, nami (humidity), hawa, sooraj ki radiation (10 minute cache). Internet na ho to `guess_weather()`: is mahine ka aam Lahore mausam (har mahine ka din/raat ka temperature aur nami `LAHORE_CLIMATE` table mein; subah 6 baje sab se thanda, 3 baje sab se garam; dhoop pvlib ki sooraj ki unchai se). Screen par "live nahi" likha aata hai.
2. **pythermalcomfort** se **UTCI** ("feels like"):
   - **Saaye mein:** radiant temperature = hawa ka temperature
   - **Dhoop mein:** SolarCal model (`solar_gain`) batata hai sooraj kitna radiant temperature barhata hai, phir UTCI
3. Har sarak ka feels-like = **sun% × dhoop wala + (1 − sun%) × saaye wala**. Route ka average aur max.

### Step 4: Routing (`engine.py` → `find_routes`, `best_path`)
- **Mausam khud dekhta hai (season enter nahi karna):** aaram deh range **UTCI 18–26°C** (`COMFORT`).
  - Takleef = aaram se kitne °C bahar: `discomfort(x) = max(0, x − 26) + max(0, 18 − x)`
  - Garmi (dhoop zyada takleef de) → **cool mode**: saaye wala raasta (June mein khud)
  - Thand (saaya zyada takleef de) → **warm mode**: dhoop wala raasta (December mein khud)
  - Dono aaram deh → seedha raasta
- Har sarak ki **cost = chalne ka waqt × (1 + α × takleef)**
  - takleef = (sun% × dhoop ki takleef + saaya% × saaye ki takleef − dono mein se kam) ÷ 10
  - α user type se: **normal = 1, sensitive = 2, high risk = 3**
- **Raftaar (pace):** Strolling 0.9 m/s, Normal 1.25 m/s, Briskly 1.6 m/s. Chalne ka waqt = lambai ÷ raftaar.
- **Waqt ke saath badalti dhoop:** Dijkstra har mor par yaad rakhta hai ke paidal wahan **kitne minute baad** pahunchega. Har sarak par dhoop/saaya **us waqt** ka liya jata hai (har 15 minute ka alag hisaab, `moment()`). Aaram se chalne wala der se pahunchta hai, to us ke liye saaye alag hote hain aur raasta bhi badal sakta hai (test: December subah 9 baje 40 mein se 8 raaste slow aur fast ke liye alag).
  - Tez hisaab: `sun_fast()` saare saaye aik saath numpy se banata hai (har 15 min ~0.3 s). `shadows()` wala hi nateeja (4120 sarkon par farq 0.0).
- **Fastest:** sirf lambai, **Dijkstra** (NetworkX)
- **Suggested (cool/warm):** user ka α
- **Test (December 10 AM, 60 random raaste):** 40 mein app ne zyada dhoop wala raasta diya; misaal: +31% dhoop, 1.8°C zyada garam, sirf 1.4 min lamba.
- **Shart:** agar coolest, fastest se X minute se zyada lamba ho → α ko aadha karke dobara, jab tak shart poori na ho
- Dono aik jaise hon → "Yahan fast wala raasta hi sab se thanda hai"

### Step 4b: Pani ke points (`data/water_points.csv`, `engine.py` → `load_water`)
- **14 asal jagahein** jahan raaste mein pani mil sakta hai: 9 masjidein (wuzu khana, nalke), COMSATS ki pani ki tanki, tube well, 2 RO/mineral water plant, 2 dukaanein.
- **Har aik pakki ki:** Google Maps ke link/Plus Code, OpenStreetMap ya Overture Maps (Meta) se lat/lng li, phir check kiya ke LDA + COMSATS ki hadd (+30 m) ke andar hai aur wahan asal sarak/building hai.
- **Hisaab:** jo sarak kisi pani ke point se **50 m** ke andar hai, us par dhoop ka penalty **40% kam** gina jata hai (wahan ruk kar pani pee sakte hain, is liye dhoop ka asar kam bura hai):
  **cost = waqt × (1 + α × penalty × sun% × 0.6)** pani wali sarak par.
- Raat ko ya saaye mein penalty pehle hi 0 hai, to pani ka farq bhi nahi padta (pani sirf garmi mein madad karta hai).
- **Test (200 random raaste, June 2:30 PM):** pani ke hisaab ke baghair 95 cool routes pani ke paas se guzre; hisaab ke saath **114**. Waqt mein farq sirf ~1 second.
- Map par neela qatra 💧 (zoom karne par naam), aur result mein "N water stops on this route: …".
- Nayi jagah add karni ho to `data/water_points.csv` mein aik line likhein (naam, qisam, lat, lng, source) aur server dobara chalayein.

### Step 5: API (`main.py`, FastAPI)
| Endpoint | Kaam |
|---|---|
| `GET /api/search?q=` | Address dhoondna (Photon, OSM ka search) |
| `GET /api/weather?time=` | Us waqt ka mausam + dhoop/saaye ka UTCI |
| `GET /api/buildings` | 3D ke liye buildings + height (GeoJSON) |
| `GET /api/shadows?time=` | Us waqt ke saaye (GeoJSON) |
| `GET /api/water` | Pani ke points (GeoJSON) |
| `POST /api/route` | start, end, time, user_type, max_extra_min → 2 routes + stats + raaste ke pani ke points |

`http://localhost:8000/docs` par FastAPI khud saari APIs ka page bana deta hai (viva mein dikhane ke liye acha hai).

### Step 6: Website (`static/`)
- **MapLibre** par 3D map (`fill-extrusion` = building ko height deta hai), thoda jhuka hua
- **Search:** pehle apne ilaqe ki naam wali jagahein (OSM data: N Block, CIIT Admin Block, sarkein… aur `data/landmarks.csv`), phir Photon. "COMSATS" aur "CIIT" ek hi samjhe jate hain.
- **Apni jagah add karna (jaise COMSATS Gate 3):** `data/landmarks.csv` mein nayi line likhein: `COMSATS Gate 3,31.40112,74.21250` (lat,lng Google Maps mein jagah par right-click / lamba daba kar milte hain). Server dobara chalayein.
- **Map par tap = jagah ka naam:** `/api/place` pehle 60 m ke andar apni naam wali jagah, phir Photon; na mile to apne OSM data se sab se qareeb naam wali sarak ("Ali Akbar Road ke paas").
- **Asal jaisa look** (sirf dikhawa, hisaab par koi asar nahi; `engine.py` mein `buildings_3d()` aur `trees_3d()`):
  - Gehra sabz (teal) glow map: chamakti sarkein. Door se har ghar par nanhi roshni, qareeb aane par asal 3D buildings.
  - **Building** ko manzilon mein baanta (aik manzil ≈ 3.2 m): deewar, khirkiyon ki gehri patti, deewar … aur upar chhat. Height wohi asal Google wali.
  - **Darakht**: bhoora tana (bare jhund mein har ~6 m par aik) + 3 tah ka taaj (neeche patla, beech mein chaura, upar patla) taake gol lage. Height wohi asal Meta wali.
  - **Roshni** sooraj ki asal simt (azimuth) se aati hai, is liye time badalne par deewarein bhi roshan/andheri hoti hain.
- Left panel: start/destination search, **Use my current location**, ya **map par tap**, phir **Find my route**
- User type ke 3 buttons + "max extra minutes" slider
- Neeche **time slider** (6 AM–7 PM): saaye map par chalte hain, route dobara banta hai
- Routes: fastest = patli dashed line; coolest = **narangi (dhoop)** aur **neela (saaya)**
- Right panel "Your walk": bara "feels like" number (peeche us waqt ke asal mausam ka manzar), waqt, faasla, dhoop %, din bhar ka graph, nikalne ka behtar waqt, aur qadam ba qadam raasta. **Start walking** live GPS se rehnumai karta hai (localhost ya https par)
- Mobile par dono panel side se khulte hain

---

## Apne darakht haath se add karna (optional)

Satellite wale darakht pehle se `data/trees.geojson` mein hain. Agar koi naya darakht add karna ho:

1. **geojson.io** kholein, upar search mein "COMSATS Lahore" likhein.
2. Neeche-right se layer **Satellite** kar dein, taake darakht nazar aayen.
3. Toolbar se:
   - **Line** tool: sarak ke kinare darakhton ki qataar par line kheenchein (app har 8 m par aik darakht maanti hai)
   - **Point** tool: akela darakht
4. **Save → GeoJSON** se file download karein, aur us ke `features` ko `data/trees.geojson` ke `features` mein jod dein (purane mat mitayein). Haath wale darakht ki height 6 m maani jati hai.
5. Server dobara chalayein (`python main.py`). Terminal mein likha aayega: `... N trees`.

---

## Imaandari se hadein (limitations)
- Building heights satellite se AI ka andaza hain (Google 2.5D, 2023): asal ke qareeb, lekin naapi hui nahi. Har height Google 2.5D (2016–2023) se hai; 218 buildings ki height 2023 se purani hai.
- Darakht Feb 2020 ki satellite tasveer se hain (Meta v2 model 2026 ka, lekin tasveer 2020 ki): us ke baad lage ya kate darakht farq ho sakte hain. Kabhi kabhi map chhat ya deewar ko bhi darakht samajh leta hai (buildings wale pixels hata diye hain).
- Saaya sirf buildings aur darakhton ka; deewaron, shades waghera ka nahi.
- Aaram ka range 18–26°C hamara faisla hai (UTCI ka sarkari "no thermal stress" 9–26°C hai, lekin Lahore mein 9–18°C thanda mehsoos hota hai). `engine.py` mein `COMFORT` badal kar check kar sakte hain.
- **Demo ke liye din (date picker):** neeche time patti mein "Leaving at" ke neeche tareekh. Aaj = Open-Meteo ka **live** mausam. Koi aur din (jaise 15 June) = us mahine ka Lahore ka **average** mausam (`average_weather()`), aur sooraj, saaye aur raasta us din ke. Screen par likha aata hai "average Lahore weather for this month, not live". Test: 15 June 2:30 PM par 40°C, khud **cool mode**, 8% kam dhoop.
- Sardiyon mein dopahar ke waqt saaye chhote hote hain, is liye aksar fastest hi coolest hota hai. Darakhton ki wajah se dopahar mein bhi farq aata hai, aur shaam (3–5 PM) ko sab se zyada.
- Open-Meteo na mile to is mahine ka aam (average) mausam use hota hai, aaj ka asal nahi (screen par "live nahi" likha aata hai).
