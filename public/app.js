// ===========================================================================
// Weather dashboard — front end
//
// Data (all via this site's own Worker, so no keys reach the browser):
//   /api/weather     station readings + 24h history      every 60 s
//   /api/tides       NOAA high/low predictions            every 30 min
//   /api/forecast    National Weather Service             every 30 min
//   /api/rain-month  daily rain totals for the calendar   on load
// Radar comes straight from RainViewer (public, keyless) into Leaflet.
// Sun and moon times are calculated locally with SunCalc.
// ===========================================================================

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const state = {
  data: null,      // /api/weather
  tides: null,     // /api/tides
  forecast: null,  // /api/forecast
  rain: null,      // /api/rain-month
  alerts: null,    // /api/alerts
  rainYear: null,  // /api/rain-year (only if the station has no yearly total)
  normals: null,   // /api/normals (NOAA 1991–2020, Ketchikan airport)
  metric: readPref(),
};

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

function readPref() { try { return localStorage.getItem('wx-units') === 'metric'; } catch { return false; } }
function savePref() { try { localStorage.setItem('wx-units', state.metric ? 'metric' : 'us'); } catch { /* ignore */ } }

const C = {
  temp: (f) => (f == null ? null : state.metric ? ((f - 32) * 5) / 9 : f),
  delta: (f) => (f == null ? null : state.metric ? (f * 5) / 9 : f), // temperature differences
  speed: (v) => (v == null ? null : state.metric ? v * 1.609344 : v),
  rain: (v) => (v == null ? null : state.metric ? v * 25.4 : v),
  press: (v) => (v == null ? null : state.metric ? v * 33.8639 : v),
  height: (v) => (v == null ? null : state.metric ? v * 0.3048 : v),
};
const U = () => state.metric
  ? { temp: '°C', speed: 'km/h', rain: 'mm', rate: 'mm/hr', press: 'hPa', height: 'm', rainDp: 1, pressDp: 0, heightDp: 2 }
  : { temp: '°F', speed: 'mph', rain: 'in', rate: 'in/hr', press: 'inHg', height: 'ft', rainDp: 2, pressDp: 2, heightDp: 1 };

function fmt(v, dp = 0) {
  if (v == null || Number.isNaN(v)) return '—';
  return Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
const signed = (v, dp = 1) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), dp));

// ---------------------------------------------------------------------------
// Time (always shown in the station's time zone)
// ---------------------------------------------------------------------------

const tz = () => state.data?.current?.tz || undefined;
const fmtTime = (t, opts) => new Intl.DateTimeFormat(undefined, { timeZone: tz(), ...opts }).format(t);
const clock = (t) => fmtTime(t, { hour: 'numeric', minute: '2-digit' });
const hourLabel = (t) => fmtTime(t, { hour: 'numeric' });

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function ago(t) {
  const s = Math.round((t - Date.now()) / 1000), a = Math.abs(s);
  if (a < 60) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

// Wall-clock parts / epoch in the station zone
function zoned(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz(), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short',
  }).formatToParts(t).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, wd: p.weekday };
}
function zonedEpoch(y, m, d, hh = 0, mm = 0) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const z = zoned(guess);
  return guess - (Date.UTC(z.y, z.m - 1, z.d, z.h, z.min) - guess);
}
const startOfLocalDay = (t) => { const z = zoned(t); return zonedEpoch(z.y, z.m, z.d); };

// ---------------------------------------------------------------------------
// Icons: simple outline set, 24×24, drawn with the current text colour.
// ---------------------------------------------------------------------------

const ICONS = {
  outside: '<path d="M14 14.76V4.5a2 2 0 0 0-4 0v10.26a4 4 0 1 0 4 0Z"/><path d="M12 9v8"/>',
  indoors: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v11h14V9"/><path d="M10 20v-5h4v5"/>',
  tides: '<path d="M2 13c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M2 19c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M12 8V2M9.5 4.5 12 2l2.5 2.5"/>',
  sunmoon: '<path d="M15.5 4.5a7.5 7.5 0 1 0 4 13.6A6 6 0 0 1 15.5 4.5Z"/><path d="M19 3v3M17.5 4.5h3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  rain: '<path d="M17 14H7.5a4.5 4.5 0 1 1 1.3-8.8A5.5 5.5 0 0 1 19.4 7.6 3.2 3.2 0 0 1 17 14Z"/><path d="M8 17.5l-1 2.5M12 17.5l-1 2.5M16 17.5l-1 2.5"/>',
  wind: '<path d="M3 8h10a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h7"/>',
  pressure: '<path d="M4.6 18.5a9 9 0 1 1 14.8 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14" r="1.6"/>',
  humidity: '<path d="M12 3s6 6.4 6 11a6 6 0 0 1-12 0c0-4.6 6-11 6-11Z"/>',
  rainfall: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M12 12.5s2 2.2 2 3.6a2 2 0 0 1-4 0c0-1.4 2-3.6 2-3.6Z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>',
  degree: '<path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-2.5 1.4-4 2.5-5 .3 2 1.4 3 2.5 3 0-3-1-5 0-8Z"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  forecast: '<path d="M12 3V2M5.6 5.6 4.9 4.9M3 12H2M19.1 4.9l-.7.7"/><path d="M7.5 11a4.5 4.5 0 0 1 8.7-1.6"/><path d="M17 20H9a4 4 0 1 1 1-7.9A5 5 0 0 1 19.5 14a3 3 0 0 1-2.5 6Z"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
};
const icon = (name) => `<svg class="ico" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
const heading = (name, text) => `<h2 class="h-ico">${icon(name)}<span>${text}</span></h2>`;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const DIRS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const DIRS8 = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const dir16 = (deg) => DIRS16[Math.round(deg / 22.5) % 16];
const dir8 = (deg) => DIRS8[Math.round(deg / 45) % 8];

const kv = (rows, cls = 'kv') => `<dl class="${cls}">${rows.map(([k, v, extra = '']) =>
  `<div><dt>${k}</dt><dd${extra ? ` class="${extra}"` : ''}>${v}</dd></div>`).join('')}</dl>`;
const withUnit = (v, unit) => `${v}<small> ${unit}</small>`;

function rainWord(rate) {
  if (!rate) return null;
  return rate >= 0.3 ? 'heavy' : rate >= 0.1 ? 'moderate' : 'light';
}
function uvWord(uv) {
  return uv >= 11 ? 'extreme' : uv >= 8 ? 'very high' : uv >= 6 ? 'high' : uv >= 3 ? 'moderate' : 'low';
}

// Value from history about `hoursAgo` back (closest record at or after that time)
function valueAgo(hist, key, hoursAgo) {
  const target = Date.now() - hoursAgo * 3600e3;
  const r = hist.find((x) => x.dateutc >= target && x[key] != null);
  return r ? r[key] : null;
}

// Highest value of `key` in the last `hours` of history
function maxSince(hist, key, hours) {
  const since = Date.now() - hours * 3600e3;
  const vals = hist.filter((r) => r.dateutc >= since && r[key] != null).map((r) => r[key]);
  return vals.length ? Math.max(...vals) : null;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function getJSON(url, opts = {}) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, ...opts });
  if (res.status === 401) { location.reload(); throw new Error('Signed out'); }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

async function loadWeather() {
  try {
    state.data = await getJSON('/api/weather');
    setNotice('');
    renderAll();
    initMap();
    if (!state.forecast) loadForecast();
    if (!state.alerts) loadAlerts();
  } catch (err) {
    setNotice(state.data ? `${err.message} Showing the last reading received.` : err.message);
  }
}

async function loadTides() {
  try { state.tides = await getJSON('/api/tides'); renderTides(); }
  catch (err) { $('tideState').textContent = err.message; }
}

async function loadForecast() {
  const c = state.data?.coords;
  if (!c) { $('forecastNote').textContent = 'Station location unknown, so no forecast.'; return; }
  try { state.forecast = await getJSON(`/api/forecast?lat=${c.lat}&lon=${c.lon}`); renderForecast(); }
  catch (err) { $('forecastNote').textContent = err.message; }
}

async function loadAlerts() {
  const c = state.data?.coords;
  if (!c) return;
  try {
    state.alerts = await getJSON(`/api/alerts?lat=${c.lat}&lon=${c.lon}`);
    renderAlerts();
    renderHero(); // the summary mentions wind alerts
  } catch { /* banner just stays hidden */ }
}

async function loadNormals() {
  try { state.normals = await getJSON('/api/normals'); renderCalendar(); }
  catch { /* calendar falls back to fixed thresholds */ }
}

let yearPolls = 0;
async function loadRainYear() {
  try {
    state.rainYear = await getJSON('/api/rain-year', { cache: yearPolls ? 'no-store' : 'default' });
    renderRain();
    if (!state.rainYear.pending) return;
  } catch { /* e.g. Ambient rate limit; retry below */ }
  if (yearPolls++ < 8) setTimeout(loadRainYear, 12_000);
  else { state.yearGaveUp = true; renderRain(); } // stop the placeholder, show a dash
}

let rainPolls = 0;
async function loadRainMonth() {
  try {
    state.rain = await getJSON('/api/rain-month', { cache: rainPolls ? 'no-store' : 'default' });
    renderCalendar();
    // The server fills in a few past days per request; keep asking until done.
    if (state.rain.pending) {
      if (rainPolls++ < 10) setTimeout(loadRainMonth, 10_000);
      else { state.rainGaveUp = true; renderCalendar(); } // stop shimmering, show dashes
    }
  } catch {
    state.rainGaveUp = true; // calendar shows today only
    renderCalendar();
  }
}

function setNotice(msg) { $('notice').textContent = msg; $('notice').hidden = !msg; }

// ---------------------------------------------------------------------------
// Render: everything that depends on station data
// ---------------------------------------------------------------------------

function renderAll() {
  if (!state.data) return;
  renderHeader();
  renderHero();
  renderIndoor();
  renderSunMoon();
  renderUV();
  renderRain();
  renderWind();
  renderPressure();
  renderHumidity();
  renderCalendar();
  renderRose();
  renderDegree();
  renderMultiples();
  renderTides();
  renderForecast();
  renderAlerts();
}

function renderHeader() {
  const d = state.data;
  $('station').textContent = d.name;
  $('place').textContent = d.location ?? '';
  $('signout').hidden = !d.locked;
  document.querySelectorAll('[data-units]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.units === 'metric') === state.metric)));
  renderUpdated();
}

function renderUpdated() {
  const t = state.data?.current?.dateutc;
  if (!t) return;
  const stale = Date.now() - t > 15 * 60e3;
  $('updated').textContent = stale ? `No report since ${clock(t)}` : `Updated ${ago(t)}`;
  $('updated').style.color = stale ? '#FFB4A0' : '';
}

// --- Alerts banner ----------------------------------------------------------

function whenLabel(t) {
  const sameDay = startOfLocalDay(t) === startOfLocalDay(Date.now());
  return sameDay ? clock(t) : `${fmtTime(t, { weekday: 'short' })} ${clock(t)}`;
}

function renderAlerts() {
  const el = $('alerts');
  const list = mergeAlerts(state.alerts?.alerts || []);
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ''; return; }
  const now = Date.now();
  const wasOpen = el.querySelector('details')?.open;
  const sev = (a) => (a.severity || 'unknown').toLowerCase();
  const when = (a) => Date.parse(a.onset) > now ? `from ${whenLabel(Date.parse(a.onset))}` : `until ${whenLabel(Date.parse(a.ends))}`;

  // One compact bar: a chip per alert. Open it for the full text.
  el.innerHTML = `<details class="alert-bar"${wasOpen ? ' open' : ''}>
    <summary>
      ${icon('alert')}
      <span class="chips-row">${list.map((a) => `<span class="achip sev-${sev(a)}"><span class="dot" aria-hidden="true"></span><strong>${esc(a.event)}</strong> ${when(a)}</span>`).join('')}</span>
      <span class="more">Details</span>
    </summary>
    <div class="alert-list">${list.map((a) => {
      const start = Date.parse(a.onset), end = Date.parse(a.ends);
      const span = start > now ? `From ${whenLabel(start)} to ${whenLabel(end)}` : `Until ${whenLabel(end)}`;
      const body = [a.description, a.instruction].filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');
      return `<section class="alert-item sev-${sev(a)}">
        <h3><span class="dot" aria-hidden="true"></span>${esc(a.event)}</h3>
        <p class="meta">${span}. ${a.marine ? 'On the water: ' : ''}${esc(a.area)}.</p>
        <div class="body">${body || '<p>No details given.</p>'}</div>
      </section>`;
    }).join('')}</div>
  </details>`;
}

// Same alert issued for several zones at once → one entry with both areas.
function mergeAlerts(list) {
  const out = [];
  for (const a of list) {
    const twin = out.find((b) => b.event === a.event && b.ends === a.ends && b.onset === a.onset);
    if (twin) { if (!twin.area.includes(a.area)) twin.area += `; ${a.area}`; continue; }
    out.push({ ...a });
  }
  return out;
}

// --- Hero -------------------------------------------------------------------

function renderHero() {
  const { current: c, history: h } = state.data;
  const u = U();
  const temps = h.map((r) => r.tempf).filter((v) => v != null);
  const yest = valueAgo(h, 'tempf', 24);

  $('temp').textContent = fmt(C.temp(c.tempf), 1);
  $('tempUnit').textContent = u.temp;

  const word = rainWord(c.hourlyrainin);
  $('rainLabel').textContent = word ? `Rain, ${word}` : 'Not raining';
  $('rainRate').textContent = fmt(C.rain(c.hourlyrainin ?? 0), u.rainDp);
  $('rainRateUnit').textContent = u.rate;

  $('summary').textContent = summary(c, h);

  $('heroStats').innerHTML = [
    ['Feels like', `${fmt(C.temp(c.feelsLike), 1)}°`],
    ['Dew point', `${fmt(C.temp(c.dewPoint), 1)}°`],
    ['vs. yesterday', yest == null ? '—' : `${signed(C.delta(c.tempf - yest))}°`, 'amber'],
    ['Rain today', withUnit(fmt(C.rain(c.dailyrainin), u.rainDp), u.rain)],
    ['This storm', withUnit(fmt(C.rain(c.eventrainin), u.rainDp), u.rain)],
    ['24-hr range', temps.length ? `${fmt(C.temp(Math.min(...temps)))}–${fmt(C.temp(Math.max(...temps)))}°` : '—'],
  ].map(([k, v, cls]) => `<div><dt>${k}</dt><dd${cls ? ` class="${cls}"` : ''}>${v}</dd></div>`).join('');
}

// A couple of plain sentences describing what it's like out there.
function summary(c, h) {
  const parts = [];
  const word = rainWord(c.hourlyrainin);
  const u = U();

  // Wind: 10-minute average plus the strongest gust in the last hour, so a
  // gusty day never reads as "no wind".
  const avg = c.windspdmph_avg10m ?? c.windspeedmph ?? 0;
  const gust = Math.max(c.windgustmph ?? 0, maxSince(h, 'windgustmph', 1) ?? 0);
  const g = `${fmt(C.speed(gust))} ${u.speed}`;
  let windTxt;
  if (avg < 1 && gust < 5) windTxt = 'calm air';
  else if (gust >= 15) windTxt = avg >= 3 ? `${fmt(C.speed(avg))} ${u.speed} wind gusting to ${g}` : `gusts to ${g}`;
  else if (avg < 8) windTxt = 'a light breeze';
  else windTxt = `a steady ${fmt(C.speed(avg))} ${u.speed} wind`;

  if (word) parts.push(`${word === 'heavy' ? 'Raining hard' : word === 'moderate' ? 'Raining steadily' : 'Light rain'}, with ${windTxt}.`);
  else parts.push(`Dry right now, with ${windTxt}.`);

  // A wind alert nearby while the (sheltered) station reads low
  const windAlert = (state.alerts?.alerts || []).find((a) => /wind|gale|storm|hurricane/i.test(a.event) && Date.parse(a.onset) <= Date.now());
  if (windAlert && gust < 25) parts.push(`A ${windAlert.event} is in effect, so open ground and the water are windier than this sheltered station shows.`);

  const spread = c.tempf != null && c.dewPoint != null ? c.tempf - c.dewPoint : null;
  if (spread != null && spread <= 2 && (c.humidity ?? 0) >= 95) {
    parts.push(`The dew point is ${fmt(C.delta(spread), 1)}° below the air temperature, so expect fog.`);
  }

  const p3 = valueAgo(h, 'baromrelin', 3);
  if (c.baromrelin != null && p3 != null) {
    const d = c.baromrelin - p3;
    const level = c.baromrelin < 29.5 ? 'low' : c.baromrelin > 30.2 ? 'high' : 'near normal';
    const trend = d > 0.06 ? 'rising' : d < -0.06 ? 'falling' : 'steady';
    parts.push(`Pressure is ${level} and ${trend}.`);
  }
  return parts.join(' ');
}

// --- Indoors / sun & moon / UV ---------------------------------------------

function renderIndoor() {
  const c = state.data.current, u = U();
  if (c.tempinf == null) { $('tileIndoor').innerHTML = `${heading('indoors', 'Indoors')}<p class="muted">No indoor sensor reporting.</p>`; return; }
  $('tileIndoor').innerHTML = `
    ${heading('indoors', 'Indoors')}
    <div class="lead">
      <span class="big num amber">${fmt(C.temp(c.tempinf), 1)}<span class="big-unit">${u.temp}</span></span>
      <span class="big num" style="font-size:36px">${fmt(c.humidityin)}<span class="big-unit">%</span></span>
    </div>
    ${kv([
      ['Dew point', `${fmt(C.temp(c.dewPointin), 1)}°`],
      ['Feels like', `${fmt(C.temp(c.feelsLikein ?? c.tempinf), 1)}°`],
      ['vs. outside', `${signed(C.delta(c.tempinf - c.tempf))}°`],
    ])}`;
}

function renderSunMoon() {
  const el = $('tileSunMoon');
  const co = state.data.coords;
  if (!window.SunCalc || !co) { el.innerHTML = `${heading('sunmoon', 'Sun and moon')}<p class="muted">Needs the station’s location.</p>`; return; }
  const now = new Date();
  const s = SunCalc.getTimes(now, co.lat, co.lon);
  const ill = SunCalc.getMoonIllumination(now);
  const mt = SunCalc.getMoonTimes(now, co.lat, co.lon);
  const daylight = s.sunset - s.sunrise;
  const valid = (d) => d instanceof Date && !Number.isNaN(d.getTime());

  el.innerHTML = `
    ${heading('sunmoon', 'Sun and moon')}
    <div class="moon-row">
      ${kv([
        ['Sunrise', valid(s.sunrise) ? clock(s.sunrise) : '—'],
        ['Sunset', valid(s.sunset) ? clock(s.sunset) : '—'],
        ['Daylight', valid(s.sunrise) ? `${Math.floor(daylight / 3600e3)}h ${Math.round((daylight % 3600e3) / 60e3)}m` : '—'],
      ])}
      <div class="moon">
        ${moonSvg(ill.fraction, ill.phase)}
        ${kv([
          [phaseName(ill.phase), `${Math.round(ill.fraction * 100)}%`],
          ['Moonrise', mt.rise ? clock(mt.rise) : '—'],
          ['Moonset', mt.set ? clock(mt.set) : '—'],
        ])}
      </div>
    </div>`;
}

function phaseName(p) {
  if (p < 0.03 || p > 0.97) return 'New moon';
  if (p < 0.22) return 'Waxing crescent';
  if (p < 0.28) return 'First quarter';
  if (p < 0.47) return 'Waxing gibbous';
  if (p < 0.53) return 'Full moon';
  if (p < 0.72) return 'Waning gibbous';
  if (p < 0.78) return 'Last quarter';
  return 'Waning crescent';
}

// Lit side on the right while waxing, left while waning.
function moonSvg(f, phase) {
  const r = 34, waxing = phase < 0.5, rx = Math.abs(1 - 2 * f) * r;
  const outer = waxing ? 1 : 0;
  const term = f < 0.5 ? (waxing ? 0 : 1) : (waxing ? 1 : 0);
  const lit = f < 0.01 ? '' : `<path d="M0 ${-r} A${r} ${r} 0 0 ${outer} 0 ${r} A${rx.toFixed(1)} ${r} 0 0 ${term} 0 ${-r}Z" fill="#F1F6F8"/>`;
  return `<svg viewBox="-40 -40 80 80" width="64" height="64" role="img" aria-label="Moon ${Math.round(f * 100)} percent lit" style="flex:none">
    <circle r="${r}" fill="#22343D"/>${lit}</svg>`;
}

function renderUV() {
  const { current: c, history: h } = state.data;
  const since = startOfLocalDay(Date.now());
  const today = h.filter((r) => r.dateutc >= since);
  const peak = today.reduce((m, r) => Math.max(m, r.solarradiation ?? 0), 0);
  // Integrate W/m² over the 5-minute steps → kJ/m²
  const total = today.reduce((sum, r) => sum + (r.solarradiation ?? 0) * 300, 0) / 1000;
  const uv = c.uv ?? 0;
  const segs = Array.from({ length: 11 }, (_, i) => `<div style="height:8px;border-radius:2px;background:${i <= uv && (i > 0 || uv === 0) ? '#FFC27A' : '#2B3C45'}"></div>`).join('');
  $('tileUV').innerHTML = `
    ${heading('sun', 'Sun and UV')}
    <div class="lead"><span class="big num">${fmt(uv)}</span><span class="note">UV index, ${uvWord(uv)}</span></div>
    <div aria-hidden="true" style="display:grid;grid-template-columns:repeat(11,minmax(0,1fr));gap:3px">${segs}</div>
    ${kv([
      ['Solar now', fmt(c.solarradiation, 1)],
      ['Peak today', fmt(peak, 1), 'amber'],
      ['Total today', fmt(total)],
    ])}
    <p class="muted small">Solar in W/m², total in kJ/m².</p>`;
}

// --- Rain / wind / pressure / humidity --------------------------------------

// Station's own yearly total if it sends one, else finished months + this month.
function yearTotal(c) {
  if (c.yearlyrainin != null) return c.yearlyrainin;
  const ry = state.rainYear;
  if (!ry || ry.pending) return null;
  return Object.values(ry.months).reduce((a, b) => a + b, 0) + (c.monthlyrainin ?? 0);
}

function yearNote(c) {
  const ry = state.rainYear;
  if (c.yearlyrainin != null) return '';
  if (!ry) return ' Adding up this year…';
  if (ry.pending) return ' Adding up this year…';
  if (!ry.missing.length) return '';
  const first = Math.max(...ry.missing) + 1;
  const name = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' }).format(Date.UTC(ry.year, first - 1, 1));
  return ` Year total counts from ${name}, when the station started reporting.`;
}

// True while the computed yearly total is still being added up
function yearLoading(c) {
  return c.yearlyrainin == null && !state.yearGaveUp && (!state.rainYear || state.rainYear.pending);
}

function renderRain() {
  const { current: c, history: h } = state.data, u = U();
  $('tileRain').innerHTML = `
    ${heading('rain', 'Rain')}
    <div class="lead"><span class="big num teal">${fmt(C.rain(c.dailyrainin), u.rainDp)}</span><span class="muted">${u.rain} today</span></div>
    <svg viewBox="0 0 1000 60" preserveAspectRatio="none" role="img" aria-label="Rain rate over the last 24 hours" style="width:100%;height:44px;display:block">
      <path d="${barsPath(h.map((r) => r.hourlyrainin ?? 0), h)}" stroke="#86DCEB" stroke-width="3" vector-effect="non-scaling-stroke"/>
    </svg>
    ${kv([
      ['This week', fmt(C.rain(c.weeklyrainin), u.rainDp)],
      ['This month', fmt(C.rain(c.monthlyrainin), u.rainDp)],
      ['This year', yearLoading(c)
        ? '<span class="skel" role="status" aria-label="Loading this year’s total"></span>'
        : fmt(C.rain(yearTotal(c)), u.rainDp)],
    ])}
    <p class="muted small">${c.lastRain && !c.hourlyrainin ? `Last rain ${ago(new Date(c.lastRain).getTime())}. ` : ''}Amounts in ${u.rain === 'in' ? 'inches' : 'millimetres'}.${yearNote(c)}</p>`;
}

function renderWind() {
  const c = state.data.current, u = U();
  const speed = c.windspeedmph ?? 0, deg = c.winddir_avg10m ?? c.winddir ?? 0;
  let ticks = '', majors = '';
  for (let a = 0; a < 360; a += 5) {
    const r = (a * Math.PI) / 180, major = a % 90 === 0, r0 = major ? 54 : 60;
    const seg = `M${(Math.sin(r) * r0).toFixed(1)} ${(-Math.cos(r) * r0).toFixed(1)}L${(Math.sin(r) * 66).toFixed(1)} ${(-Math.cos(r) * 66).toFixed(1)}`;
    if (major) majors += seg; else ticks += seg;
  }
  const label = (x, y, t, bold) => `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" fill="#B2C3CA" font-size="13" ${bold ? 'font-weight="700"' : ''}>${t}</text>`;
  $('tileWind').innerHTML = `
    ${heading('wind', 'Wind')}
    <div class="with-dial">
      <svg viewBox="-80 -80 160 160" width="128" height="128" role="img" aria-label="${speed < 1 ? 'Calm' : `${fmt(C.speed(speed))} ${u.speed}`}, from the ${dir8(deg)}">
        <circle r="66" fill="none" stroke="#2B3C45" stroke-width="1.5"/>
        <path d="${ticks}" stroke="#41565F" stroke-width="1.2"/><path d="${majors}" stroke="#B2C3CA" stroke-width="2"/>
        ${label(0, -44, 'N', true)}${label(44, 0, 'E')}${label(0, 44, 'S')}${label(-44, 0, 'W')}
        <g transform="rotate(${deg})"><path d="M0 -77 L8 -58 L0 -62 L-8 -58 Z" fill="#F1F6F8" opacity="${speed < 1 ? 0.5 : 1}"/></g>
        <text x="0" y="-2" text-anchor="middle" dominant-baseline="central" fill="#F1F6F8" font-size="30">${fmt(C.speed(speed), 1)}</text>
        <text x="0" y="20" text-anchor="middle" fill="#B2C3CA" font-size="12">${u.speed}</text>
      </svg>
      ${kv([
        ['From', dir16(deg)],
        ['Gust now', withUnit(fmt(C.speed(c.windgustmph), 1), u.speed)],
        ['Gust, last hour', withUnit(fmt(C.speed(maxSince(state.data.history, 'windgustmph', 1)), 1), u.speed)],
        ['Today’s peak', withUnit(fmt(C.speed(c.maxdailygust), 1), u.speed), 'amber'],
      ], 'kv col')}
    </div>`;
}

function renderPressure() {
  const { current: c, history: h } = state.data, u = U();
  const p = c.baromrelin;
  const cx = 90, cy = 90, R = 68;
  const pt = (deg, r) => { const a = (deg * Math.PI) / 180; return [(cx + r * Math.sin(a)).toFixed(1), (cy - r * Math.cos(a)).toFixed(1)]; };
  const arc = (a0, a1) => { const p0 = pt(a0, R), p1 = pt(a1, R); return `M${p0[0]} ${p0[1]}A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p1[0]} ${p1[1]}`; };
  const clamp = Math.min(32, Math.max(28, p ?? 30));
  const ang = -120 + ((clamp - 28) / 4) * 240;
  let ticks = '';
  for (let t = 0; t <= 16; t++) { const d = -120 + t * 15, a = pt(d, t % 4 === 0 ? 50 : 54), b = pt(d, 58); ticks += `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`; }
  const n = pt(ang, 52);
  const p3 = valueAgo(h, 'baromrelin', 3);
  const d3 = p != null && p3 != null ? p - p3 : null;
  const trend = d3 == null ? '—' : d3 > 0.06 ? 'Rising' : d3 < -0.06 ? 'Falling' : 'Steady';
  const lo = state.metric ? '948' : '28', hi = state.metric ? '1084' : '32';

  $('tilePressure').innerHTML = `
    ${heading('pressure', 'Pressure')}
    <div class="with-dial">
      <svg viewBox="0 0 180 150" width="140" height="117" role="img" aria-label="${fmt(C.press(p), u.pressDp)} ${u.press}, ${trend.toLowerCase()}">
        <path d="${arc(-120, 120)}" fill="none" stroke="#2B3C45" stroke-width="10" stroke-linecap="round"/>
        <path d="${arc(-120, ang)}" fill="none" stroke="#86DCEB" stroke-width="10" stroke-linecap="round"/>
        <path d="${ticks}" stroke="#41565F" stroke-width="1.2"/>
        <text x="22" y="142" fill="#B2C3CA" font-size="13">${lo}</text><text x="158" y="142" text-anchor="end" fill="#B2C3CA" font-size="13">${hi}</text>
        <line x1="90" y1="90" x2="${n[0]}" y2="${n[1]}" stroke="#F1F6F8" stroke-width="3" stroke-linecap="round"/><circle cx="90" cy="90" r="5" fill="#F1F6F8"/>
      </svg>
      ${kv([
        ['Relative', withUnit(fmt(C.press(p), u.pressDp), u.press)],
        ['3-hour trend', trend],
        ['3-hour change', d3 == null ? '—' : signed(C.press(d3), u.pressDp)],
      ], 'kv col')}
    </div>`;
}

function renderHumidity() {
  const { current: c, history: h } = state.data;
  const spread = c.tempf != null && c.dewPoint != null ? c.tempf - c.dewPoint : null;
  const yest = valueAgo(h, 'humidity', 24);
  const note = spread != null && spread <= 2 && c.humidity >= 95 ? 'Air is saturated. Fog likely.'
    : c.humidity >= 80 ? 'Damp air.' : c.humidity <= 30 ? 'Dry air.' : 'Comfortable.';
  $('tileHumidity').innerHTML = `
    ${heading('humidity', 'Humidity')}
    <div class="lead"><span class="big num teal">${fmt(c.humidity)}</span><span class="muted" style="font-size:24px">%</span></div>
    <div class="bar" aria-hidden="true"><div style="width:${Math.min(100, c.humidity ?? 0)}%"></div></div>
    ${kv([
      ['Dew point', `${fmt(C.temp(c.dewPoint), 1)}°`],
      ['Spread', spread == null ? '—' : `${fmt(C.delta(spread), 1)}°`],
      ['vs. yest.', yest == null ? '—' : `${signed(c.humidity - yest, 0)}%`],
    ])}
    <p class="note">${note}</p>`;
}

// --- Rainfall calendar + normals -------------------------------------------------
//
// Colours come from NOAA's 1991–2020 daily normals for the date (Ketchikan
// airport) when they've loaded:
//   green  = typical: up to what 3 in 4 rainy days on that date get (75th pct)
//   yellow = wetter than usual
//   red    = unusual: an amount reached on only ~1 in 20 days for that date
// Before they load (or if NOAA is down) fixed 1 in / 2 in cutoffs are used.

const pad2 = (n) => String(n).padStart(2, '0');

// Amount (in) reached on only `pct`% of all days, interpolated on a log scale
// between NOAA's "at least X inches" frequencies.
function amountForPct(norm, pct) {
  const amts = state.normals.geAmounts, ge = norm.ge;
  for (let i = 0; i < amts.length - 1; i++) {
    if (ge[i] != null && ge[i + 1] != null && ge[i] >= pct && ge[i + 1] <= pct) {
      const f = ge[i] === ge[i + 1] ? 0 : (ge[i] - pct) / (ge[i] - ge[i + 1]);
      return Math.exp(Math.log(amts[i]) + f * (Math.log(amts[i + 1]) - Math.log(amts[i])));
    }
  }
  return null;
}

function thresholds(m, d) {
  const norm = state.normals?.days?.[`${pad2(m)}-${pad2(d)}`];
  if (norm?.p75 != null) {
    const unusual = amountForPct(norm, 5);
    if (unusual) return { wet: norm.p75, unusual, fromNormals: true };
  }
  return { wet: 1, unusual: 2, fromNormals: false };
}

function rainBand(v, t) {
  if (!v) return null;
  if (v >= t.unusual) return { cls: 'band-high dark', bg: 'rgba(255,122,107,0.9)', word: 'unusual for the date' };
  if (v >= t.wet) return { cls: 'band-wet dark', bg: 'rgba(242,210,75,0.85)', word: 'wetter than usual' };
  const a = 0.25 + 0.5 * (v / t.wet); // deeper green as it nears the "wet" line
  return { cls: `band-normal${a > 0.5 ? ' dark' : ''}`, bg: `rgba(95,207,142,${a.toFixed(2)})`, word: 'typical' };
}

function renderCalendar() {
  const el = $('tileCalendar');
  if (!state.data) return;
  const c = state.data.current, u = U();
  const now = zoned(Date.now());
  const y = state.rain?.year ?? now.y, m = state.rain?.month ?? now.m;
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const vals = { ...(state.rain?.days || {}) };
  vals[now.d] = c.dailyrainin ?? 0; // today comes from the live reading
  const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 1));
  const amt = (v) => `${fmt(C.rain(v), u.rainDp)} ${u.rain}`;
  // Full words for the pace sentence ("11.02 inches so far" reads better than "11.02 in so far")
  const words = (v) => `${fmt(C.rain(v), u.rainDp)} ${state.metric ? 'mm' : 'inches'}`;
  // True until the daily totals arrive (or we give up on them)
  const loading = !state.rainGaveUp && (!state.rain || state.rain.pending);

  // --- calendar cells ---
  let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span class="cal-head">${d}</span>`).join('');
  for (let i = 0; i < firstDow; i++) cells += '<div class="cal-day empty" aria-hidden="true"></div>';
  for (let d = 1; d <= daysIn; d++) {
    const v = vals[d], future = d > now.d;
    const band = rainBand(v, thresholds(m, d));
    const skeleton = loading && !future && d !== now.d && v == null; // past day we haven't heard about yet
    const label = future || skeleton ? '' : v == null ? '—' : v === 0 ? '0' : fmt(C.rain(v), u.rainDp);
    cells += `<div class="cal-day${d === now.d ? ' today' : ''}${skeleton ? ' loading' : ''}${band ? ` ${band.cls}` : ''}"${band ? ` style="background:${band.bg}"` : ''} aria-label="${monthName} ${d}: ${future ? 'future' : skeleton ? 'loading' : `${label} ${u.rain}${band ? `, ${band.word}` : ''}`}">
      <span class="d num">${d}</span><span class="v">${label}</span></div>`;
  }

  // --- legend (today's thresholds) ---
  const tToday = thresholds(m, now.d);
  const legend = `<div class="cal-legend">
      <span><span class="chip-sw" style="background:#5FCF8E"></span>Typical, under ${amt(tToday.wet)}</span>
      <span><span class="chip-sw" style="background:#F2D24B"></span>Wetter than usual</span>
      <span><span class="chip-sw" style="background:#FF7A6B"></span>Unusual, ${amt(tToday.unusual)}+</span>
    </div>`;

  // --- #1 pace vs normal, #4 running total chart ---
  const norms = state.normals?.days;
  const normTo = (d) => norms?.[`${pad2(m)}-${pad2(d)}`]?.mtd ?? null;
  const normalNow = normTo(now.d), normalMonth = normTo(daysIn);
  const actual = c.monthlyrainin ?? Object.values(vals).reduce((s, v) => s + (v || 0), 0);
  let pace = '', chart = '';
  if (normalNow != null && normalMonth != null) {
    const diff = actual - normalNow;
    const verdict = Math.abs(diff) < 0.1 * normalNow ? 'right about normal'
      : `${words(Math.abs(diff))} ${diff > 0 ? 'ahead of' : 'behind'} normal`;
    const scale = Math.max(normalMonth, actual) * 1.04;
    pace = `<div class="pace">
        <p class="pace-text"><strong class="num">${words(actual)}</strong> so far, ${verdict}.
          <span class="muted">Normal by ${monthName} ${now.d}: ${words(normalNow)}. Whole month: ${words(normalMonth)}.</span></p>
        <div class="pace-bar" role="img" aria-label="${amt(actual)} this month against ${amt(normalNow)} normal to date and ${amt(normalMonth)} for the whole month">
          <div class="pace-fill ${diff > 0 ? 'ahead' : ''}" style="width:${((actual / scale) * 100).toFixed(1)}%"></div>
          <div class="pace-month" style="left:${((normalMonth / scale) * 100).toFixed(1)}%"></div>
          <div class="pace-now" style="left:${((normalNow / scale) * 100).toFixed(1)}%"></div>
        </div>
        <div class="pace-key" aria-hidden="true">
          <span><i class="fill"></i>This month</span><span><i></i>Normal by today</span><span><i class="month"></i>Normal for the month</span>
        </div>
      </div>`;
    // The chart adds up daily totals, so it waits until they're all in
    chart = loading
      ? '<p class="loading-note" role="status">Loading this month’s daily totals…</p>'
      : runningChart(vals, now.d, daysIn, normTo, monthName, amt);
  }

  $('running').innerHTML = chart;
  const source = tToday.fromNormals ? ' Colours and normals: NOAA 1991–2020, Ketchikan airport.' : '';
  el.innerHTML = `
    <div class="row-between">${heading('rainfall', `Rainfall, ${monthName} ${y}`)}${loading ? '<span class="loading-note" role="status">Loading daily totals…</span>' : ''}</div>
    ${pace}
    <div class="cal">${cells}</div>
    ${legend}
    <p class="muted small">Today is outlined.${source}</p>`;
}

// Running total this month vs the normal running total.
function runningChart(vals, today, daysIn, normTo, monthName, amt) {
  // Draw at a width close to the displayed one so labels stay readable on phones
  const shown = $('running').clientWidth || 600;
  const W = Math.round(Math.min(1000, Math.max(520, shown * 1.5))), H = 230, L = 8, R = 8, T = 22, B = 30;
  const act = []; let sum = 0;
  for (let d = 1; d <= today; d++) { sum += vals[d] || 0; act.push(sum); }
  const norm = Array.from({ length: daysIn }, (_, i) => normTo(i + 1) ?? 0);
  const top = Math.max(norm[daysIn - 1], sum) * 1.12 || 1;
  const x = (d) => L + ((d - 1) / (daysIn - 1)) * (W - L - R);
  const yv = (v) => T + (1 - v / top) * (H - T - B);
  const path = (arr) => arr.map((v, i) => `${i ? 'L' : 'M'}${x(i + 1).toFixed(1)} ${yv(v).toFixed(1)}`).join('');
  const area = `${path(act)}L${x(today).toFixed(1)} ${yv(0).toFixed(1)}L${x(1).toFixed(1)} ${yv(0).toFixed(1)}Z`;
  const ticks = [1, 8, 15, 22, daysIn].map((d, i, a) => `<text x="${x(d).toFixed(0)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === a.length - 1 ? 'end' : 'middle'}" fill="#B2C3CA" font-size="22">${d}</text>`).join('');
  const ax = x(today), ay = yv(sum);
  return `<figure class="running">
      <div class="row-between"><p class="strong">Rain this month vs normal</p></div>
      <figcaption class="running-key">
        <span><span class="key-line act" aria-hidden="true"></span>This ${monthName}</span>
        <span><span class="key-line norm" aria-hidden="true"></span>Normal</span>
      </figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Running rain total for ${monthName}: ${amt(sum)} by day ${today}, against a normal of ${amt(norm[today - 1])}.">
        <line x1="${L}" x2="${W - R}" y1="${yv(0).toFixed(1)}" y2="${yv(0).toFixed(1)}" stroke="#2B3C45"/>
        <path d="${area}" fill="#86DCEB" opacity="0.14"/>
        <path d="${path(norm)}" fill="none" stroke="#D4E0E5" stroke-width="3" stroke-dasharray="8 8"/>
        <path d="${path(act)}" fill="none" stroke="#86DCEB" stroke-width="4" stroke-linejoin="round"/>
        <circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="7" fill="#86DCEB" stroke="#152229" stroke-width="3"/>
        <text x="${(W - R).toFixed(0)}" y="${(yv(norm[daysIn - 1]) - 10).toFixed(1)}" text-anchor="end" fill="#D4E0E5" font-size="22">${amt(norm[daysIn - 1])}</text>
        <text x="${Math.min(ax + 12, W - 130).toFixed(1)}" y="${(ay - 12).toFixed(1)}" fill="#F1F6F8" font-size="24" font-weight="700">${amt(sum)}</text>
        ${ticks}
      </svg>
    </figure>`;
}

// --- Wind rose (last 24 h) ------------------------------------------------------

function renderRose() {
  const h = state.data.history, u = U();
  const bands = state.metric ? ['Under 6 km/h', '6–13', '13+'] : ['Under 4 mph', '4–8', '8+'];
  const colors = ['#3B7F8E', '#5FB3C3', '#BFEFF7'];
  const counts = Array.from({ length: 16 }, () => [0, 0, 0]);
  let n = 0, calm = 0;
  h.forEach((r) => {
    if (r.winddir == null || r.windspeedmph == null) return;
    n++;
    if (r.windspeedmph < 0.5) { calm++; return; }
    const b = r.windspeedmph < 4 ? 0 : r.windspeedmph < 8 ? 1 : 2;
    counts[Math.round(r.winddir / 22.5) % 16][b]++;
  });
  const totals = counts.map((c) => c[0] + c[1] + c[2]);
  const maxTot = Math.max(1, ...totals);
  const P = (r, deg) => { const a = (deg * Math.PI) / 180; return `${(r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)}`; };
  const wedge = (r0, r1, a0, a1) => `M${P(r0, a0)}L${P(r1, a0)}A${r1} ${r1} 0 0 1 ${P(r1, a1)}L${P(r0, a1)}${r0 > 0 ? `A${r0} ${r0} 0 0 0 ${P(r0, a0)}` : ''}Z`;
  const paths = ['', '', ''];
  counts.forEach((c, k) => {
    let r = 0;
    c.forEach((v, b) => { if (!v) return; const r2 = r + (v / maxTot) * 92; paths[b] += wedge(r, r2, k * 22.5 - 9, k * 22.5 + 9); r = r2; });
  });
  const top = totals.indexOf(Math.max(...totals));
  const note = n === 0 ? 'No wind data yet.' : calm === n ? 'Calm all day.'
    : `Mostly from the ${dir8(top * 22.5)}.${calm / n > 0.25 ? ` Calm ${Math.round((calm / n) * 100)}% of the time.` : ''}`;
  const lbl = (x, y, t, b) => `<text x="${x}" y="${y}" text-anchor="middle" fill="${b ? '#F1F6F8' : '#B2C3CA'}" font-size="13" ${b ? 'font-weight="700"' : ''}>${t}</text>`;

  $('tileRose').innerHTML = `
    ${heading('compass', 'Wind rose, 24 hours')}
    <svg viewBox="-110 -110 220 220" role="img" aria-label="Wind rose. ${note}" style="width:100%;max-width:240px;height:auto;align-self:center">
      <circle r="96" fill="none" stroke="#2B3C45"/><circle r="64" fill="none" stroke="#2B3C45"/><circle r="32" fill="none" stroke="#2B3C45"/>
      <path d="M0 -96V96M-96 0H96" stroke="#2B3C45"/>
      ${paths.map((d, i) => `<path d="${d}" fill="${colors[i]}"/>`).join('')}
      ${lbl(0, -100, 'N', true)}${lbl(104, 4, 'E')}${lbl(0, 110, 'S')}${lbl(-104, 4, 'W')}
    </svg>
    <div class="chips">${bands.map((b, i) => `<span><span class="chip-sw" style="background:${colors[i]}" aria-hidden="true"></span>${b}</span>`).join('')}</div>
    <p class="muted small">${note}</p>`;
}

// --- Degree days + evaporation estimate ------------------------------------------

function renderDegree() {
  const { history: h, coords } = state.data, u = U();
  const temps = h.map((r) => r.tempf).filter((v) => v != null);
  if (!temps.length) { $('tileDegree').innerHTML = `${heading('degree', 'Degree days')}<p class="muted">Not enough data yet.</p>`; return; }
  const mean = temps.reduce((a, b) => a + b, 0) / temps.length;
  const tmax = Math.max(...temps), tmin = Math.min(...temps);
  const hdd = Math.max(0, 65 - mean), cdd = Math.max(0, mean - 65);
  const gdd = Math.max(0, (Math.min(tmax, 86) + Math.max(tmin, 50)) / 2 - 50);

  // Hargreaves reference evapotranspiration (rough, from temps + latitude)
  let et = null;
  if (coords) {
    const tc = (f) => ((f - 32) * 5) / 9;
    const doy = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 0)) / 864e5);
    const phi = (coords.lat * Math.PI) / 180;
    const dr = 1 + 0.033 * Math.cos(((2 * Math.PI) / 365) * doy);
    const dec = 0.409 * Math.sin(((2 * Math.PI) / 365) * doy - 1.39);
    const ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(dec))));
    const Ra = ((24 * 60) / Math.PI) * 0.082 * dr * (ws * Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.sin(ws));
    const mm = 0.0023 * (tc(mean) + 17.8) * Math.sqrt(Math.max(0, tc(tmax) - tc(tmin))) * Ra * 0.408;
    et = Math.max(0, mm / 25.4); // inches
  }
  const dd = (v) => fmt(C.delta(v), 1);
  $('tileDegree').innerHTML = `
    ${heading('degree', 'Degree days')}
    <dl class="rows">
      <div><dt>Heating</dt><dd class="amber">${dd(hdd)}</dd></div>
      <div><dt>Cooling</dt><dd>${dd(cdd)}</dd></div>
      <div><dt>Growing</dt><dd>${dd(gdd)}</dd></div>
      <div><dt>Evaporation (est.)</dt><dd>${et == null ? '—' : withUnit(fmt(C.rain(et), u.rainDp), u.rain)}</dd></div>
    </dl>
    <p class="muted small">Last 24 hours. Heating and cooling use a ${state.metric ? '18.3°C' : '65°F'} base, growing ${state.metric ? '10°C' : '50°F'}.</p>`;
}

// --- Last 24 hours small multiples -----------------------------------------------

function xFor(h) {
  const t0 = h[0].dateutc, t1 = h[h.length - 1].dateutc || t0 + 1;
  return (t) => (((t - t0) / Math.max(1, t1 - t0)) * 1000).toFixed(1);
}
function linePath(vals, h, lo, hi) {
  const X = xFor(h);
  let d = '', pen = false;
  vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    const gap = i > 0 && h[i].dateutc - h[i - 1].dateutc > 20 * 60e3;
    d += `${!pen || gap ? 'M' : 'L'}${X(h[i].dateutc)} ${(56 - ((v - lo) / (hi - lo || 1)) * 50).toFixed(1)}`;
    pen = true;
  });
  return d;
}
function barsPath(vals, h) {
  const X = xFor(h), hi = Math.max(0.1, ...vals.map((v) => v ?? 0));
  return vals.map((v, i) => (v > 0.001 ? `M${X(h[i].dateutc)} 60V${(60 - (v / hi) * 56).toFixed(1)}` : '')).join('');
}

function renderMultiples() {
  const { current: c, history: h } = state.data, u = U();
  if (h.length < 2) { $('multiples').innerHTML = '<p class="muted">History fills in as the station reports.</p>'; return; }
  const series = (key, conv) => h.map((r) => (r[key] == null ? null : conv(r[key])));
  const range = (a) => { const v = a.filter((x) => x != null); return [Math.min(...v), Math.max(...v)]; };

  const temp = series('tempf', C.temp), [tLo, tHi] = range(temp);
  const rate = series('hourlyrainin', C.rain), [, rHi] = range(rate.map((v) => v ?? 0));
  const pres = series('baromrelin', C.press), [pLo, pHi] = range(pres);
  const wind = series('windspeedmph', C.speed), [, wHi] = range(wind.map((v) => v ?? 0));
  const pPad = state.metric ? 0.7 : 0.02;

  const rows = [
    { label: 'Temperature', sub: `${fmt(tLo, 1)}° to ${fmt(tHi, 1)}°`, now: fmt(C.temp(c.tempf), 1), unit: u.temp, color: '#FFC27A', d: linePath(temp, h, tLo - 0.5, tHi + 0.5), area: true },
    { label: 'Rain rate', sub: `Peak ${fmt(rHi, u.rainDp)} ${u.rate}`, now: fmt(C.rain(c.hourlyrainin ?? 0), u.rainDp), unit: u.rate, color: '#86DCEB', d: barsPath(rate.map((v) => v ?? 0), h), bars: true },
    { label: 'Pressure', sub: `${fmt(pLo, u.pressDp)} to ${fmt(pHi, u.pressDp)}`, now: fmt(C.press(c.baromrelin), u.pressDp), unit: u.press, color: '#D4E0E5', d: linePath(pres, h, pLo - pPad, pHi + pPad), area: true },
    { label: 'Wind', sub: `Peak ${fmt(wHi, 1)} ${u.speed}`, now: fmt(C.speed(c.windspeedmph), 1), unit: u.speed, color: '#B2C3CA', d: linePath(wind, h, 0, wHi + 1), area: true },
  ];
  const t0 = h[0].dateutc, t1 = h[h.length - 1].dateutc;
  const ticks = [0, 0.25, 0.5, 0.75].map((f) => hourLabel(t0 + f * (t1 - t0)));

  $('multiples').innerHTML = rows.map((r) => `
    <div class="mrow">
      <div><p class="strong">${r.label}</p><p class="muted small num">${r.sub}</p></div>
      <svg viewBox="0 0 1000 60" preserveAspectRatio="none" role="img" aria-label="${r.label} over the last 24 hours">
        ${r.area && r.d ? `<path d="${r.d}L1000 60L0 60Z" fill="${r.color}" opacity="0.14"/>` : ''}
        <path d="${r.d}" fill="none" stroke="${r.color}" stroke-width="${r.bars ? 3 : 2.5}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      </svg>
      <p class="mnow">${r.now}<small> ${r.unit}</small></p>
    </div>`).join('') + `
    <div class="mrow axis"><span></span><div class="axis-labels num">${ticks.map((t) => `<span>${t}</span>`).join('')}<span>Now</span></div><span></span></div>`;
}

// --- Tides ----------------------------------------------------------------------

function tideAt(events, t) {
  for (let k = 0; k < events.length - 1; k++) {
    const a = events[k], b = events[k + 1];
    if (t >= a.t && t <= b.t) {
      const f = (t - a.t) / (b.t - a.t);
      return a.ft + (b.ft - a.ft) * (1 - Math.cos(Math.PI * f)) / 2;
    }
  }
  return null;
}

function renderTides() {
  const td = state.tides;
  if (!td || !state.data) return;
  const u = U(), ev = td.events, now = Date.now();
  const hNow = tideAt(ev, now);
  const next = ev.find((e) => e.t > now);

  $('tideNow').textContent = fmt(C.height(hNow), u.heightDp);
  $('tideUnit').textContent = ` ${u.height}`;
  $('tideState').textContent = next ? `${next.type === 'High' ? 'Rising' : 'Falling'}, ${next.type.toLowerCase()} tide at ${clock(next.t)}` : '';
  $('tideObserved').textContent = td.observed ? `Predicted. Measured ${fmt(C.height(td.observed.ft), u.heightDp)} ${u.height} at ${clock(td.observed.t)}.` : 'Predicted height.';

  // Today's table
  const day0 = startOfLocalDay(now), day1 = day0 + 86400e3;
  $('tideCaption').textContent = `Today, ${fmtTime(now, { weekday: 'long' })}`;
  $('tideRows').innerHTML = ev.filter((e) => e.t >= day0 && e.t < day1).map((e) => `
    <tr class="${e.t < now ? 'past' : ''}">
      <th scope="row" style="color:${e.t < now ? '' : e.type === 'High' ? '#86DCEB' : '#F1F6F8'}">${e.type} tide</th>
      <td>${clock(e.t)}</td><td>${fmt(C.height(e.ft), u.heightDp)} ${u.height}</td>
    </tr>`).join('');

  // 36-hour chart from local midnight
  const T0 = day0, T1 = day0 + 36 * 3600e3;
  const inWin = ev.filter((e) => e.t >= T0 - 7 * 3600e3 && e.t <= T1 + 7 * 3600e3);
  const lo = Math.min(...inWin.map((e) => e.ft), 0) - 0.5, hi = Math.max(...inWin.map((e) => e.ft)) + 1;
  const x = (t) => ((t - T0) / (T1 - T0)) * 1000;
  const y = (ft) => 212 - ((ft - lo) / (hi - lo)) * 172; // leaves room for low-tide labels above the axis

  let path = '';
  for (let s = 0; s <= 240; s++) {
    const t = T0 + (s / 240) * (T1 - T0), v = tideAt(ev, t);
    if (v != null) path += `${path ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`;
  }

  // Night shading from SunCalc (station location)
  let nights = '';
  const co = state.data.coords;
  if (window.SunCalc && co) {
    const a = SunCalc.getTimes(new Date(T0 + 12 * 3600e3), co.lat, co.lon);
    const b = SunCalc.getTimes(new Date(T0 + 36 * 3600e3), co.lat, co.lon);
    [[T0, +a.sunrise], [+a.sunset, +b.sunrise], [+b.sunset, T1]].forEach(([s, e]) => {
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return;
      const xs = Math.max(0, x(s)), xe = Math.min(1000, x(e));
      if (xe > xs) nights += `<rect x="${xs.toFixed(1)}" y="20" width="${(xe - xs).toFixed(1)}" height="240" fill="#1E3039"/>`;
    });
  }

  const marks = ev.filter((e) => e.t > T0 + 0.4 * 3600e3 && e.t < T1 - 0.4 * 3600e3).map((e) => {
    const cx = x(e.t), cy = y(e.ft), high = e.type === 'High';
    const anchor = cx < 50 ? 'start' : cx > 950 ? 'end' : 'middle';
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="#152229" stroke="#86DCEB" stroke-width="2.5"/>
      <text x="${cx.toFixed(1)}" y="${(high ? cy - 30 : cy + 26).toFixed(1)}" text-anchor="${anchor}" fill="#F1F6F8" font-size="17" font-weight="700">${fmt(C.height(e.ft), u.heightDp)} ${u.height}</text>
      <text x="${cx.toFixed(1)}" y="${(high ? cy - 12 : cy + 44).toFixed(1)}" text-anchor="${anchor}" fill="#B2C3CA" font-size="14">${clock(e.t)}</text>`;
  }).join('');

  const axis = [0, 6, 12, 18, 24, 30, 36].map((hh, i, arr) => {
    const t = T0 + hh * 3600e3;
    const lbl = hh % 24 === 0 ? fmtTime(t, { weekday: 'short' }) : hourLabel(t);
    return `<text x="${x(t).toFixed(0)}" y="292" text-anchor="${i === 0 ? 'start' : i === arr.length - 1 ? 'end' : 'middle'}" fill="#B2C3CA" font-size="14">${lbl}</text>`;
  }).join('');

  const nx = x(now), ny = hNow == null ? null : y(hNow);
  $('tideSvg').setAttribute('aria-label', `Tide over the next 36 hours. ${ev.filter((e) => e.t > now && e.t < T1).slice(0, 4).map((e) => `${e.type} ${fmt(C.height(e.ft), u.heightDp)} ${u.height} at ${clock(e.t)}`).join(', ')}.`);
  $('tideSvg').innerHTML = `
    ${nights}
    <line x1="0" y1="${y(0).toFixed(1)}" x2="1000" y2="${y(0).toFixed(1)}" stroke="#3A4F59" stroke-dasharray="4 6"/>
    <text x="6" y="${(y(0) - 6).toFixed(1)}" fill="#B2C3CA" font-size="14">0 ${u.height}</text>
    <path d="${path}L1000 260L0 260Z" fill="#86DCEB" opacity="0.16"/>
    <path d="${path}" fill="none" stroke="#86DCEB" stroke-width="3" stroke-linejoin="round"/>
    ${nx >= 0 && nx <= 1000 ? `<line x1="${nx.toFixed(1)}" y1="14" x2="${nx.toFixed(1)}" y2="262" stroke="#FFC27A" stroke-width="3"/>` : ''}
    ${ny != null && nx >= 0 && nx <= 1000 ? `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="7" fill="#FFC27A" stroke="#152229" stroke-width="3"/>` : ''}
    ${marks}${axis}`;
}

// --- Forecast ---------------------------------------------------------------------

function renderForecast() {
  const f = state.forecast;
  if (!f || !state.data) return;
  const days = f.days || [];
  const temps = days.flatMap((d) => [d.hi, d.lo]).filter((v) => v != null);
  const lo = Math.min(...temps), hi = Math.max(...temps), span = Math.max(1, hi - lo);
  const batt = state.data.current.battout;
  $('forecastNote').textContent = `${f.source}.${batt === 1 || batt === '1' ? ' Station batteries OK.' : batt === 0 || batt === '0' ? ' Station battery low.' : ''}`;
  $('forecast').innerHTML = days.map((d, i) => {
    const a = d.lo ?? d.hi, b = d.hi ?? d.lo;
    const left = ((a - lo) / span) * 100, width = Math.max(4, ((b - a) / span) * 100);
    const t = (v) => (v == null ? '—' : `${fmt(C.temp(v))}°`);
    return `<div class="fday${i === 0 ? ' first' : ''}">
      <p class="strong">${esc(d.name)}</p>
      <p class="sky">${esc(d.sky)}${d.pop ? `, ${d.pop}%` : ''}</p>
      <div class="temps"><span class="hi num">${t(d.hi)}</span><span class="lo num">${t(d.lo)}</span></div>
      <div class="range" aria-hidden="true"><div style="left:${left.toFixed(0)}%;width:${width.toFixed(0)}%"></div></div>
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Radar map: Leaflet + CARTO dark tiles + RainViewer radar frames
// (RainViewer's free tier: radar zoom tops out at 7, so we stretch it.)
// ---------------------------------------------------------------------------

const radar = { map: null, layers: [], frames: [], idx: 0, timer: null, clouds: null, visible: true };

function initMap() {
  if (radar.map || !window.L) return;
  const co = state.data?.coords;
  if (!co) { $('map').innerHTML = '<p class="radar-empty">Radar needs the station’s location from Ambient Weather.</p>'; return; }

  radar.map = L.map('map', { zoomControl: true, attributionControl: false, scrollWheelZoom: false, maxZoom: 12, minZoom: 4 })
    .setView([co.lat, co.lon], 8);
  radar.map.zoomControl.setPosition('topright');
  // Base map: Stadia "Alidade Smooth Dark" (free, authorised by domain in the
  // Stadia dashboard, so no key in the code). If its tiles are refused, e.g.
  // before the domain is registered, fall back to OpenStreetMap tiles
  // darkened with a CSS filter.
  // Stadia answers an unauthorised request with a 401 *image*, which Leaflet
  // treats as a normal tile, so test one tile first and pick the layer.
  addBaseMap(co);

  // Find the newest frame first, then draw, so every tile uses the same one.
  radar.clouds = makeCloudLayer();
  refreshClouds().finally(() => {
    if (document.querySelector('[data-layer="clouds"]').getAttribute('aria-pressed') === 'true') radar.clouds.addTo(radar.map);
  });
  setInterval(refreshClouds, 10 * 60e3);
  L.marker([co.lat, co.lon], { icon: L.divIcon({ className: '', html: '<div class="station-pin"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), keyboard: false })
    .bindTooltip(esc(state.data.name), { permanent: true, direction: 'right', className: 'station-label', offset: [12, 0] })
    .addTo(radar.map);

  loadRadarFrames();
  setInterval(loadRadarFrames, 10 * 60e3);
}

// ---------------------------------------------------------------------------
// Satellite clouds: NASA GIBS, GOES-West band 13 ("clean" infrared), latest
// image (~10 minute cadence). NASA serves it colour-enhanced; we turn each
// colour back into a cloud-top temperature with NASA's own colour table and
// redraw it as white cloud: warmer than ~2°C (ground, sea) is clear, colder
// tops (thicker, higher cloud) get more opaque. Works where radar can't reach.
// ---------------------------------------------------------------------------

// [rgb as int, °C] pairs from gibs.earthdata.nasa.gov/colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml
const IR_LUT_FLAT = [16777215,-91.6,8323199,-90.6,9178503,-89.6,10033550,-88.6,10823318,-87.6,11678621,-86.6,12533925,-85.6,13388973,-84.6,14244276,-83.6,15034044,-82.6,15889091,-81.6,16744395,-80.6,15132390,-79.6,13421772,-78.6,11645361,-77.6,10197915,-76.6,8487297,-75.6,6710886,-74.6,5000268,-73.6,3552822,-72.6,1776411,-71.6,328965,-70.6,1703936,-69.6,3342336,-68.6,5046272,-67.6,6684672,-66.6,8388608,-65.6,10027008,-64.6,11730944,-63.6,13369344,-62.6,15073280,-61.6,16711680,-60.6,16718336,-59.6,16724736,-58.6,16731392,-57.6,16737792,-56.6,16744448,-55.6,16750848,-54.6,16757504,-53.6,16763904,-52.6,16770560,-51.6,16776960,-50.6,15138560,-49.6,13434624,-48.6,11796224,-47.6,10092288,-46.6,8453888,-45.6,6749952,-44.6,5111552,-43.6,3407616,-42.6,1769216,-41.6,65280,-40.6,59914,-39.6,54291,-38.6,48925,-37.6,43558,-36.6,38192,-35.6,32826,-34.6,27203,-33.6,21837,-32.6,16470,-31.6,10848,-30.9,5481,-30.4,115,-29.9,125,-29.4,3450,-28.9,6785,-28.4,9864,-27.9,13199,-27.4,16534,-26.9,19613,-26.4,22948,-25.9,26283,-25.4,29618,-24.9,32953,-24.4,36032,-23.9,39367,-23.4,42702,-22.9,45781,-22.4,49116,-21.9,52451,-21.4,55786,-20.9,59121,-20.4,62200,-19.9,65535,-19.4,12961221,-18.9,12895428,-18.4,12763842,-17.9,12698049,-17.4,12632256,-16.9,12566463,-16.4,12434877,-15.9,12369084,-15.3,12303291,-14.8,12171705,-14.3,12105912,-13.8,12040119,-13.3,11908533,-12.8,11842740,-12.3,11776947,-11.8,11711154,-11.3,11579568,-10.8,11513775,-10.3,11447982,-9.8,11316396,-9.3,11250603,-8.8,11184810,-8.3,11119017,-7.8,10987431,-7.3,10921638,-6.8,10855845,-6.3,10724259,-5.8,10658466,-5.3,10592673,-4.8,10461087,-4.3,10395294,-3.8,10329501,-3.4,10263708,-2.9,10132122,-2.4,10066329,-1.9,10000536,-1.4,9868950,-0.9,9803157,-0.3,9737364,0.2,9671571,0.7,9539985,1.1,9474192,1.6,9408399,2.1,9276813,2.6,9211020,3.1,9145227,3.6,9079434,4.2,8947848,4.7,8882055,5.2,8816262,5.7,8684676,6.2,8618883,6.7,8553090,7.2,8421504,7.7,8355711,8.2,8289918,8.7,8224125,9.2,8092539,9.7,8026746,10.2,7960953,10.7,7829367,11.2,7763574,11.7,7697781,12.2,7631988,12.7,7500402,13.2,7434609,13.7,7368816,14.2,7237230,14.7,7171437,15.2,7105644,15.7,6974058,16.1,6908265,16.6,6842472,17.1,6776679,17.6,6645093,18.1,6579300,18.6,6513507,19.1,6381921,19.6,6316128,20.1,6250335,20.6,6184542,21.1,6052956,21.6,5987163,22.1,5921370,22.6,5789784,23.1,5723991,23.6,5658198,24.1,5526612,24.6,5460819,25.1,5395026,25.6,5329233,26.1,5197647,26.6,5131854,27.1,5066061,27.6,4934475,28.1,4868682,28.6,4802889,29.1,4737096,29.6,4605510,30.1,4539717,30.6,4473924,31.1,4342338,31.6,4276545,32.1,4210752,32.6,4079166,33.1,4013373,33.6,3947580,34.1,3881787,34.6,3750201,35.1,3684408,35.6,3618615,36.1,3487029,36.6,3421236,37.1,3355443,37.6,3289650,38.1,3158064,38.6,3092271,39.1,3026478,39.6,2894892,40.1,2829099,40.6,2763306,41.1,2697513,41.6,2565927,42.1,2500134,42.6,2434341,43.1,2302755,43.6,2236962,44.1,2171169,44.6,2039583,45.1,1973790,45.6,1907997,46.1,1842204,46.6,1710618,47.1,1644825,47.6,1579032,48.1,1447446,48.6,1381653,49.1,1315860,49.6,1250067,50.1,1118481,50.6,1052688,51.1,986895,51.6,855309,52.1,789516,52.6,723723,53.1,592137,53.6,526344,54.1,460551,54.6,394758,55.1,263172,55.6,197379,56.1,131586,56.6,65793,57.4];
const IR_LUT = new Map();
for (let i = 0; i < IR_LUT_FLAT.length; i += 2) IR_LUT.set(IR_LUT_FLAT[i], IR_LUT_FLAT[i + 1]);
const IR_ENTRIES = [...IR_LUT].map(([k, t]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255, t]);
const irCache = new Map();

// Exact colour match, else nearest table colour (tiles get resampled), cached.
function irTemp(r, g, b) {
  const k = (r << 16) | (g << 8) | b;
  let t = IR_LUT.get(k) ?? irCache.get(k);
  if (t !== undefined) return t;
  let best = Infinity;
  for (const e of IR_ENTRIES) {
    const d = (e[0] - r) ** 2 + (e[1] - g) ** 2 + (e[2] - b) ** 2;
    if (d < best) { best = d; t = e[3]; }
  }
  irCache.set(k, t);
  return t;
}
function cloudAlpha(t) {
  if (t >= 2) return 0;
  const f = Math.min(1, (2 - t) / 62); // 2°C (clear) → -60°C (deep storm tops)
  return Math.round((0.06 + 0.56 * f ** 0.8) * 255); // max ~62% so the map stays readable
}

function cloudUrl(minx, miny, maxx, maxy, size, time) {
  return 'https://gibs.earthdata.nasa.gov/wms/epsg3857/all/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0' +
    '&LAYERS=GOES-West_ABI_Band13_Clean_Infrared&STYLES=&FORMAT=image/png&TRANSPARENT=true&CRS=EPSG:3857' +
    `&BBOX=${minx},${miny},${maxx},${maxy}&WIDTH=${size}&HEIGHT=${size}` + (time ? `&TIME=${time}` : '');
}

function makeCloudLayer() {
  const R = 20037508.342789244; // web-mercator half-width in metres
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const size = this.getTileSize();
      const canvas = document.createElement('canvas');
      canvas.width = size.x; canvas.height = size.y;
      // Satellite pixels are ~2-4 km here, so fetch a small image, recolour, then
      // scale up with smoothing: soft cloud edges instead of blocks.
      const small = document.createElement('canvas');
      small.width = 48; small.height = 48; // ~ the satellite's real resolution at these latitudes
      const span = (2 * R) / 2 ** coords.z;
      const minx = -R + coords.x * span, maxy = R - coords.y * span;
      const sctx = small.getContext('2d', { willReadFrequently: true });

      // Try the chosen frame; if this patch isn't filled in yet, step back
      // up to three older frames.
      const attempt = (n) => {
        const time = this.options.time ? new Date(Date.parse(this.options.time) - n * 6e5).toISOString().replace('.000Z', 'Z') : null;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          sctx.clearRect(0, 0, small.width, small.height);
          sctx.drawImage(img, 0, 0);
          const data = sctx.getImageData(0, 0, small.width, small.height);
          const p = data.data;
          let filled = 0;
          for (let i = 3; i < p.length; i += 4) if (p[i] > 0) filled++;
          if (filled === 0 && time && n < 3) return attempt(n + 1);
          for (let i = 0; i < p.length; i += 4) {
            const a = p[i + 3] === 0 ? 0 : cloudAlpha(irTemp(p[i], p[i + 1], p[i + 2]));
            p[i] = 236; p[i + 1] = 243; p[i + 2] = 246; p[i + 3] = a;
          }
          sctx.putImageData(data, 0, 0);
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(small, 0, 0, size.x, size.y);
          done(null, canvas);
        };
        img.onerror = () => done(null, canvas); // leave the tile empty
        img.src = cloudUrl(minx, maxy - span, minx + span, maxy, small.width, time) + (time ? '' : `&_=${this.options.stamp}`);
      };
      attempt(0);
      return canvas;
    },
  });
  return new Layer({ maxNativeZoom: 8, maxZoom: 12, zIndex: 5, stamp: Math.floor(Date.now() / 6e5), time: null });
}

// Newest frame that covers the whole visible map (usually 40-70 min behind).
// NASA fills frames in piece by piece, and missing areas come back fully
// transparent, so check pixels, not the HTTP status.
async function latestCloudFrame() {
  const base = Math.floor(Date.now() / 6e5) * 6e5;
  const b = radar.map.getBounds();
  const sw = L.CRS.EPSG3857.project(b.getSouthWest()), ne = L.CRS.EPSG3857.project(b.getNorthEast());
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (let k = 2; k <= 18; k++) {
    const iso = new Date(base - k * 6e5).toISOString().replace('.000Z', 'Z');
    try {
      const img = new Image(); img.crossOrigin = 'anonymous';
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = cloudUrl(sw.x, sw.y, ne.x, ne.y, 32, iso); });
      ctx.clearRect(0, 0, 32, 32); ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, 32, 32).data;
      let filled = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i] > 0) filled++;
      if (filled >= 0.97 * 1024) return iso; // this frame covers the whole view
    } catch { /* try the next older frame */ }
  }
  return null;
}

async function refreshClouds() {
  if (!radar.clouds) return;
  const t = await latestCloudFrame();
  if (t && t === radar.clouds.options.time) return; // nothing new
  radar.clouds.options.time = t;
  radar.clouds.options.stamp = Math.floor(Date.now() / 6e5);
  radar.clouds.redraw();
  $('cloudTime').textContent = t ? `, ${clock(Date.parse(t))}` : '';
}

function setLayer(which, on) {
  document.querySelector(`[data-layer="${which}"]`).setAttribute('aria-pressed', String(on));
  if (which === 'clouds' && radar.clouds) {
    if (on) radar.clouds.addTo(radar.map); else radar.map.removeLayer(radar.clouds);
  }
  if (which === 'radar') { radar.visible = on; showFrame(radar.idx); }
  $('legendRadar').hidden = !radar.visible;
  $('legendClouds').hidden = !radar.map?.hasLayer(radar.clouds);
}

async function addBaseMap(co) {
  const z = 8;
  const x = Math.floor(((co.lon + 180) / 360) * 2 ** z);
  const latR = (co.lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * 2 ** z);
  let stadiaOk = false;
  try {
    const res = await fetch(`https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/${z}/${x}/${y}.png`, { mode: 'cors' });
    stadiaOk = res.ok;
  } catch { /* network or CORS problem: use the fallback */ }

  if (stadiaOk) {
    L.tileLayer('https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png', { maxZoom: 12 }).addTo(radar.map);
  } else {
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 12, className: 'osm-dark' }).addTo(radar.map);
    $('mapCredit').innerHTML = 'Map © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.';
  }
}

async function loadRadarFrames() {
  try {
    const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
    const data = await res.json();
    const frames = (data.radar?.past || []).slice(-7); // last hour, 10-minute steps
    if (!frames.length) throw new Error('No radar frames');

    radar.layers.forEach((l) => radar.map.removeLayer(l));
    radar.frames = frames;
    radar.layers = frames.map((f) => L.tileLayer(`${data.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, {
      opacity: 0, maxNativeZoom: 7, maxZoom: 12, zIndex: 10,
    }).addTo(radar.map));

    const input = $('radarFrame');
    input.max = String(frames.length - 1);
    $('radarStart').textContent = `${Math.round((frames.at(-1).time - frames[0].time) / 60)} min ago`;
    showFrame(frames.length - 1);
  } catch {
    $('radarNow').textContent = 'Radar unavailable right now';
  }
}

function showFrame(i) {
  radar.idx = i;
  radar.layers.forEach((l, k) => l.setOpacity(radar.visible && k === i ? 0.8 : 0));
  $('radarFrame').value = String(i);
  const f = radar.frames[i];
  if (f) $('radarNow').textContent = `${i === radar.frames.length - 1 ? 'Latest, ' : ''}${clock(f.time * 1000)}`;
}

function togglePlay() {
  const btn = $('radarPlay');
  if (radar.timer) {
    clearInterval(radar.timer); radar.timer = null;
    $('playIcon').setAttribute('d', 'M1 1l12 7-12 7z');
    btn.setAttribute('aria-label', 'Play the last hour of radar');
    return;
  }
  $('playIcon').setAttribute('d', 'M1 1h4v14H1zM9 1h4v14H9z');
  btn.setAttribute('aria-label', 'Pause radar');
  if (radar.idx === radar.frames.length - 1) showFrame(0);
  radar.timer = setInterval(() => {
    const n = radar.frames.length;
    if (!n) return;
    showFrame((radar.idx + 1) % n);
  }, 700);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

document.querySelectorAll('[data-units]').forEach((b) => b.addEventListener('click', () => {
  state.metric = b.dataset.units === 'metric';
  savePref();
  renderAll();
}));
$('radarPlay').addEventListener('click', togglePlay);
document.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => setLayer(b.dataset.layer, b.getAttribute('aria-pressed') !== 'true')));
$('radarFrame').addEventListener('input', (e) => {
  if (radar.timer) togglePlay();
  showFrame(Number(e.target.value));
});

// Static headings in index.html get their icon from data-icon
document.querySelectorAll('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)));

// Scripts load with `defer`; wait for Leaflet/SunCalc before first render.
window.addEventListener('DOMContentLoaded', () => {
  loadWeather();
  loadTides();
  setTimeout(loadRainMonth, 2500); // after the first weather call, to spare Ambient's rate limit
  loadNormals();
  // Yearly rain fallback: only needed when the station has no yearly total.
  setTimeout(() => { if (state.data && state.data.current.yearlyrainin == null) loadRainYear(); }, 8000);
});
setInterval(loadWeather, 60_000);
setInterval(loadTides, 30 * 60_000);
setInterval(loadAlerts, 3 * 60_000);
setInterval(() => { state.forecast = null; loadForecast(); }, 30 * 60_000);
setInterval(renderUpdated, 20_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadWeather(); });

// Re-fit the running-total chart when the window size changes
let calResize;
window.addEventListener('resize', () => { clearTimeout(calResize); calResize = setTimeout(renderCalendar, 200); });
