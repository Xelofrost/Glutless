/* Glutless — app principal
 * Fuentes: Google Maps Places API (New) vía Maps JavaScript API (búsquedas + reseñas)
 *          OpenStreetMap / Overpass (etiquetas diet:gluten_free)
 */
(() => {
'use strict';

/* ================== Configuración ================== */
const LS_CFG = 'sgc_cfg_v1';
const LS_CACHE = 'sgc_cache_v1_';          // formato antiguo (se borra al limpiar)
const LS_ZONES = 'sgc_zones_v3';           // zonas ya buscadas (v3: guarda también las posiciones en Google)
const LS_ZONES_OLD = ['sgc_zones_v2'];     // formatos anteriores: se borran al arrancar
const LS_GEO = 'sgc_geo_v1';               // direcciones ya convertidas en coordenadas
const CACHE_MS = 7 * 24 * 60 * 60 * 1000;  // 7 días: los sitios no cambian tan rápido; el horario se recalcula siempre
const MAX_ZONES = 8;                       // zonas guardadas como máximo (el almacenamiento del navegador es limitado)
const QUOTA_WARN = 0.8;                    // avisar al gastar el 80 % del tope mensual
const QUERIES = [                          // 10 búsquedas por zona para no dejarse sitios
  'restaurante sin gluten',
  'apto para celíacos',
  'menú para celíacos',
  'gluten free restaurant',
  'panadería sin gluten',
  'pastelería sin gluten',
  'pizzería sin gluten',
  'hamburguesería sin gluten',
  'cafetería sin gluten',
  'tapas sin gluten',
];
const GENERAL_QUERIES = 4;                 // las 4 primeras son generales; el resto, por tipo de local
// Búsquedas "señal": solo piden el identificador de cada sitio. Google no las cobra
// (Text Search Essentials IDs Only es gratis e ilimitado) y no cuentan para el tope.
// Devuelven muy pocos sitios, casi todos 100 % sin gluten aunque su nombre no lo diga.
const SIGNALS = ['100% sin gluten', 'restaurante 100% sin gluten', 'todo sin gluten', 'exclusivamente sin gluten'];
// Tope mensual de consultas de búsqueda (Google da 1.000 gratis al mes de este tipo)
const LS_USAGE = 'sgc_usage_v1';
const MONTHLY_LIMIT = 900;
const FIELDS = ['id','displayName','formattedAddress','location','rating','userRatingCount',
  'googleMapsURI','websiteURI','nationalPhoneNumber','regularOpeningHours',
  'utcOffsetMinutes','primaryTypeDisplayName','priceLevel','businessStatus','types'];
// 'reviews' y 'photos' no se piden: con facturación europea llegan vacíos y encarecen cada consulta
// (Google cobra la tarifa "Atmosphere"). Las fotos y reseñas se ven en la ficha con Places UI Kit.
// Servidores públicos de OpenStreetMap (Overpass): si uno está saturado o tarda, se prueba el siguiente
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const OSM_HEDGE_MS = 4000;                 // si un servidor no contesta en 4 s, se pregunta también al siguiente
const OSM_WAIT_MS = 5000;                  // lo que se espera a OSM antes de enseñar ya lo de Google
// Tipos de Google que son sitios donde comer o comprar comida (fuera quedan asociaciones, oficinas…)
const FOOD_TYPES = /(^|,)(food|restaurant|cafe|bar|pub|bakery|meal_takeaway|meal_delivery|store|food_store|night_club|[a-z_]+_restaurant)(,|$)/;

const state = {
  cfg: {}, pos: null, posLabel: '', radius: 5000,
  places: [], filters: { dedicated: false, open: false, reliable: false },
  sort: 'score', view: 'list', lib: null,
  map: null, markers: [], meMarker: null, dMap: null, dMarker: null, busy: false,
  seq: 0, osmPending: false, osmFailed: false,
};

const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ls = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  clearCache(){ try { Object.keys(localStorage).filter(k => k.startsWith(LS_CACHE) || k === LS_ZONES || LS_ZONES_OLD.includes(k) || k === LS_GEO).forEach(k => localStorage.removeItem(k)); } catch {} },
  // Igual que set, pero dice si se pudo guardar (falla si el almacenamiento está lleno)
  trySet(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

/* ================== Contador de uso ================== */
const monthKey = () => new Date().toISOString().slice(0, 7);
function usage() {
  const u = ls.get(LS_USAGE);
  return u && u.m === monthKey() ? u : { m: monthKey(), n: 0 };
}
function addUsage(n) { const u = usage(); u.n += n; ls.set(LS_USAGE, u); }
const usageLeft = () => MONTHLY_LIMIT - usage().n;

/* ================== Caché de zonas ================== */
// Una búsqueda guardada sirve para cualquier punto cuyo círculo quepa (casi) dentro del círculo buscado.
// Así, que el GPS se mueva unos metros, o que reduzcas el radio, no gasta consultas nuevas.
function findZone(pos, R) {
  const now = Date.now(); let best = null;
  for (const z of ls.get(LS_ZONES) || []) {
    if (now - z.t > CACHE_MS) continue;
    const fits = haversine(pos, z) + R <= z.r + Math.max(300, 0.25 * R) && z.r <= Math.max(2.5 * R, 5000);
    if (fits && (!best || z.t > best.t)) best = z;
  }
  return best;
}
// osmOk = false: OpenStreetMap no respondió; se reintenta (gratis) la próxima vez que se abra la zona
function saveZone(pos, R, places, osmOk) {
  const now = Date.now();
  let zones = (ls.get(LS_ZONES) || []).filter(z => now - z.t < CACHE_MS && !(haversine(z, pos) < 100 && z.r <= R));
  zones.unshift({ lat: pos.lat, lng: pos.lng, r: R, t: now, osmOk, places });
  zones = zones.slice(0, MAX_ZONES);
  while (zones.length && !ls.trySet(LS_ZONES, zones)) zones.pop();   // si no cabe, se descartan las más antiguas
  return now;
}
// Añade a una zona guardada los datos de OpenStreetMap que llegaron tarde
function patchZoneOsm(t, osm) {
  const zones = ls.get(LS_ZONES) || [];
  const z = zones.find(x => x.t === t);
  if (!z) return null;
  z.places = mergeOsm(z.places, osm.list);
  z.osmOk = osm.ok;
  ls.trySet(LS_ZONES, zones);
  return z;
}
const zoneCount = () => (ls.get(LS_ZONES) || []).filter(z => Date.now() - z.t < CACHE_MS).length;
const ago = t => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `hace ${Math.max(1, m)} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} día${m >= 2880 ? 's' : ''}`;
};

/* ================== Análisis de reseñas ================== */
// Señales positivas y negativas sobre seguridad para celíacos (texto normalizado, sin tildes)
const POS = [
  ['100% sin gluten', /100 ?% (sin gluten|gluten free|apto)|todo (es |el local es |su carta es )?sin gluten|(totalmente|completamente|exclusivamente|integramente) sin gluten|(entirely|fully|completely|100 ?%) gluten.?free|dedicated gluten/],
  ['Cocina separada', /cocina (separada|aparte|independiente|exclusiva)|zona (separada|aparte) para|separate kitchen/],
  ['Freidora aparte', /freidora (separada|aparte|propia|independiente|exclusiva|solo para|unica para)|aceite (aparte|separado|exclusivo)|separate fryer|dedicated fryer/],
  ['Protocolo / cuidado', /protocolo|mucho cuidado|con (mucho )?cuidado|muy cuidadosos|cuidan (mucho|la)|manipulan|careful|take (it )?seriously/],
  ['Personal informado', /(conocen?|entienden?|saben?) (bien|perfectamente|lo que|que es|de)|bien informad|personal formad|muy informad|knowledgeable|understood/],
  ['Sin reacciones', /(ninguna|sin|ni una|cero|no tuve|no tuvo|no he tenido) (reaccion|problema|sintoma)|no me (paso|sento|hizo) (nada|mal)|no reaction|didn.?t get sick|no issues|sin ningun problema/],
  ['Seguro para celíacos', /segur[oa]s? para celiac|seguro comer|con (total )?tranquilidad|con confianza|me da confianza|safe for (celiac|coeliac)|felt safe/],
  ['Carta sin gluten', /carta (sin gluten|para celiacos|especifica|aparte)|menu (sin gluten|para celiacos|especifico)|gluten.?free menu|muchas opciones|gran variedad (sin gluten|de opciones)|casi toda la carta/],
  ['Recomendado por celíacos', /(soy|somos|como|siendo|mi \w+ es|mi \w+ tiene) celiac[oa]s?.{0,80}(recomiend|recomend|genial|perfect|encant|volver|maravill|increible|lujo|tranquil)|(recomiendo|recomendable|ideal|perfecto).{0,50}celiac/],
  ['Certificado / FACE', /\bface\b|asociacion de celiacos|certificad|espiga barrada|elige sin gluten|acreditad/],
];
const NEG = [
  ['Contaminación cruzada', /contaminacion cruzada|contaminacion|cross.?contamina|trazas|misma freidora|mismo aceite|same fryer/, /(sin|evit\w*|no hay|cuidan|controlan|ningun\w*|cero|nada de|riesgo de|para evitar|previenen|tienen en cuenta)\W+(\w+\W+){0,1}$/],
  ['Reacción tras comer', /me (puse|sento|siento|senti|dejo) mal|me intoxi|reaccion|glutenad|glutened|got sick|me enferm|me hizo dano|dolor de (tripa|barriga|estomago)/, /(ninguna|sin|ni una|cero|no tuve|no tuvo|no he tenido|nunca|no)\W+(\w+\W+){0,1}$/],
  ['Pocas opciones', /no (tienen|hay|tenian|habia|ofrecen) (nada|opciones|alternativ|pan|nada sin gluten|carta)|pocas opciones|muy poca(s)? (cosa|opcion)|limited options|no (gluten.?free )?options/],
  ['No garantizan', /no (garantiz|aseguran|pueden (asegurar|garantizar))|no (es |son |era )?apt[oa]s?( para celiac)?|not safe|no lo recomiendo (para|a) celiac|no recomendable para celiac|(can.?t|cannot) guarantee/],
  ['Personal desinformado', /no sab(ian|en|ia) (que|lo que|que era)|no tenian ni idea|ni idea de|desconoc\w+ (lo que|que)|didn.?t know what/],
];
const MENTION = /gluten|celiac|celiaq|coeliac|tacc/;
const HL = /(cel[ií]aqu[ií]a|cel[ií]ac[oa]s?|celiac(?:s|os)?|coeliac|sin gluten|gluten[- ]?free|libre de gluten|sin tacc|gluten|freidora[a-záéíóú ]{0,12}|contaminaci[oó]n cruzada|trazas)/gi;

function analyzeReview(r) {
  const t = norm(r.text);
  if (!MENTION.test(t)) return null;
  const pos = POS.filter(([, re]) => re.test(t)).map(([l]) => l);
  const neg = NEG.filter(([, re, guard]) => {
    const g = new RegExp(re.source, 'g'); let m;
    while ((m = g.exec(t))) {
      const before = t.slice(Math.max(0, m.index - 40), m.index);
      if (!guard || !guard.test(before)) return true;
    }
    return false;
  }).map(([l]) => l);
  const star = r.rating || 0;
  let s = star >= 4 ? 1 : star <= 2 ? -1 : 0.2;
  s += pos.length * 0.8 - neg.length * 1.2;
  return { pos, neg, score: s };
}

// Peso de una aparición según el puesto en que sale (0 = primero): 1.º vale 1; 5.º, 0,5; 13.º, 0,24
const rankW = r => 1 / (1 + r / 4);

function scorePlace(p) {
  const reasons = [];
  const rk = p.rk || [];                            // [búsqueda, puesto] de cada vez que Google lo devolvió
  const sg = p.sg || [];                            // puesto en cada búsqueda señal (null si no sale)

  // 1) Búsquedas para celíacos: cuenta en cuántas sale y, sobre todo, lo arriba que sale.
  //    Las generales pesan más que las de tipo de local ("pizzería sin gluten" devuelve
  //    pizzerías normales al final de la lista). Rendimientos decrecientes: hasta 55 puntos.
  const ev = rk.reduce((s, [q, r]) => s + (q < GENERAL_QUERIES ? 1 : 0.7) * rankW(r), 0);
  let trust = p.hits ? 8 + 55 * (1 - Math.exp(-ev / 2.2)) : 4;
  if (p.hits) {
    const top = rk.filter(([, r]) => r < 3).length;
    reasons.push(['neu', `Aparece en ${p.hits} de las ${QUERIES.length} búsquedas para celíacos de Google Maps` +
      (top ? `, entre los 3 primeros en ${top}` : '')]);
  } else reasons.push(['neu', 'Solo aparece en OpenStreetMap: Google no lo ha devuelto en las búsquedas para celíacos']);

  // 2) Búsquedas señal (gratis): "100% sin gluten" devuelve casi solo locales donde todo es sin gluten
  const at = (i, n) => sg[i] != null && sg[i] < n;
  const sig = (sg[0] != null ? 2 : 0) + (at(1, 5) ? 2 : at(1, 8) ? 1 : 0) + (at(2, 8) ? 1 : 0) + (at(3, 8) ? 1 : 0);
  trust += Math.min(30, sig * 8);
  const sigQ = SIGNALS.filter((_, i) => i === 0 ? sg[0] != null : at(i, 8));
  const sigAt = reasons.length;                     // su explicación va aquí, tras saber si es "probablemente 100 %"

  const n = norm(p.name);
  // El nombre solo garantiza "100%" si lo dice expresamente; si solo menciona el gluten, es "especializado"
  p.dedicated = /100 ?% ?(sin gluten|gluten.?free)|(totalmente|exclusivamente) sin gluten/.test(n);
  p.specialized = !p.dedicated && /sin gluten|gluten.?free|celiac|sense gluten|singluten|glutenfree|senza glutine|sin tacc|sans gluten/.test(n) && !/con y sin|tambien/.test(n);

  if (p.osm === 'only') { trust += 35; p.dedicated = true; reasons.push(['pos', 'OpenStreetMap lo marca como 100% sin gluten']); }
  else if (p.osm === 'yes') { trust += 18; reasons.push(['pos', 'OpenStreetMap indica que tiene opciones sin gluten']); }
  else if (p.osm === 'limited') { trust += 6; reasons.push(['neu', 'OpenStreetMap indica opciones sin gluten limitadas']); }
  if (p.dedicated && p.osm !== 'only') { trust += 30; reasons.push(['pos', 'Su nombre indica que todo es sin gluten']); }
  else if (p.specialized) { trust += 20; reasons.push(['pos', 'Su nombre indica que está especializado en sin gluten']); }

  let rs = 0, mentions = 0; const posC = {}, negC = {};
  for (const r of p.reviews) {
    r.a = analyzeReview(r);
    if (!r.a) continue;
    mentions++; rs += r.a.score;
    r.a.pos.forEach(l => posC[l] = (posC[l] || 0) + 1);
    r.a.neg.forEach(l => negC[l] = (negC[l] || 0) + 1);
  }
  p.mentions = mentions;
  if (mentions) {
    trust += clamp(rs * 11, -45, 50);
    reasons.push([rs >= 0 ? 'pos' : 'neg', `${mentions} de ${p.reviews.length} reseñas recientes hablan del gluten o la celiaquía`]);
  } else if (p.reviews.length) {
    reasons.push(['neu', `Ninguna de las ${p.reviews.length} reseñas disponibles menciona el gluten`]);
  } else if (p.gid) {
    reasons.push(['neu', 'Google no permite analizar sus reseñas en Europa: puedes leerlas en la ficha']);
  }
  if (posC['100% sin gluten']) p.dedicated = true;
  // Sin confirmación expresa (nombre, OSM o reseñas), las búsquedas señal solo permiten decir "probablemente"
  p.likely = !p.dedicated && sig >= 2;
  if (sigQ.length) reasons.splice(sigAt, 0, ['pos', (p.likely ? 'Probablemente todo es sin gluten: ' : '') +
    `Google lo devuelve al buscar ${sigQ.map(q => `«${q}»`).join(', ').replace(/, ([^,]*)$/, ' y $1')}`]);
  Object.entries(posC).forEach(([l, c]) => reasons.push(['pos', `${l} (${c} reseña${c > 1 ? 's' : ''})`]));
  Object.entries(negC).forEach(([l, c]) => reasons.push(['neg', `${l} (${c} reseña${c > 1 ? 's' : ''})`]));
  p.posTags = Object.keys(posC); p.negTags = Object.keys(negC);

  p.trust = Math.round(clamp(trust, 0, 100));
  p.tier = p.trust >= 75 ? 'high' : p.trust >= 50 ? 'mid' : p.trust >= 30 ? 'low' : 'none';
  p.tierLabel = { high: 'Muy fiable', mid: 'Fiable', low: 'Con opciones', none: 'Sin confirmar' }[p.tier];

  // Calidad: media bayesiana de la nota de Google (evita que 3 reseñas de 5★ ganen a 900 de 4,7★)
  if (p.rating) {
    const b = (p.rating * p.count + 4.1 * 25) / (p.count + 25);
    p.quality = Math.round(clamp((b - 3) / 2 * 100, 0, 100));
  } else p.quality = null;

  const prox = clamp(1 - p.dist / state.radius, 0, 1) * 100;
  p.score = Math.round(p.trust * 0.6 + (p.quality ?? 45) * 0.28 + prox * 0.12);
  p.reasons = reasons;
}

/* ================== Utilidades geo ================== */
function haversine(a, b) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtDist = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',')} km`;
const fmtRating = r => r ? r.toFixed(1).replace('.', ',') : '';
const mapsLink = p => p.mapsUrl || (p.gid
  ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name)}&query_place_id=${encodeURIComponent(p.gid)}`
  : `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`);           // sitio solo de OSM: punto exacto
const dirLink = p => p.gid
  ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(p.name)}&destination_place_id=${encodeURIComponent(p.gid)}&travelmode=walking`
  : `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=walking`;

/* ================== Google Maps ================== */
function loadGoogle(key) {
  if (window.google?.maps?.importLibrary) return Promise.resolve();
  return new Promise((res, rej) => {
    window.__sgcInit = res;
    window.gm_authFailure = () => {
      const fileKey = (window.SGC_CONFIG || {}).googleMapsApiKey;
      const saved = ls.get(LS_CFG) || {};
      if (saved.key && fileKey && saved.key !== fileKey) {      // clave antigua guardada en el móvil: se descarta
        delete saved.key; delete saved.keyOverride; ls.set(LS_CFG, saved); location.reload(); return;
      }
      showSetup('Google ha rechazado la clave. Revisa que sea correcta, que tenga activadas Maps JavaScript API, Places API (New) y Places UI Kit, y que esta web esté permitida.');
    };
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&language=es&callback=__sgcInit`;
    s.async = true; s.onerror = () => rej(new Error('No se pudo cargar Google Maps'));
    document.head.appendChild(s);
  });
}
async function initLibs() {
  const [{ Place }, { Map }, { AdvancedMarkerElement }] = await Promise.all([
    google.maps.importLibrary('places'), google.maps.importLibrary('maps'), google.maps.importLibrary('marker')]);
  state.lib = { Place, Map, AdvancedMarkerElement };
}

// Place.searchByText es el nombre actual; searchText era el anterior
const textSearch = req => (state.lib.Place.searchByText || state.lib.Place.searchText).call(state.lib.Place, req);

// ¿Abierto ahora? Calculado con los periodos de apertura y el huso horario del local
function isOpenNow(hours, offsetMin) {
  const periods = hours?.periods;
  if (!periods?.length || offsetMin == null) return null;
  const d = new Date(Date.now() + offsetMin * 60000);
  const t = d.getUTCDay() * 1440 + d.getUTCHours() * 60 + d.getUTCMinutes();
  const W = 10080;
  for (const p of periods) {
    if (!p.open) continue;
    if (!p.close) return true;                       // abierto 24 h
    const o = p.open.day * 1440 + p.open.hour * 60 + (p.open.minute || 0);
    let c = p.close.day * 1440 + p.close.hour * 60 + (p.close.minute || 0);
    if (c <= o) c += W;
    if ((t >= o && t < c) || (t + W >= o && t + W < c)) return true;
  }
  return false;
}

async function googleSearch(center, radius) {
  const { Place } = state.lib;
  const bias = { center, radius: Math.min(radius, 50000) };
  addUsage(QUERIES.length);
  const ask = (q, fields) => textSearch({ textQuery: q, fields, locationBias: bias, maxResultCount: 20, language: 'es' });
  // Las búsquedas señal piden solo el id (gratis); si fallan no pasa nada
  const [runs, sigRuns] = await Promise.all([
    Promise.allSettled(QUERIES.map(q => ask(q, FIELDS))),
    Promise.allSettled(SIGNALS.map(q => ask(q, ['id'])))]);
  const byId = new Map(), skip = new Set(); let ok = 0, lastErr = null;
  runs.forEach((r, qi) => {
    if (r.status !== 'fulfilled') { lastErr = r.reason; return; }
    ok++;
    (r.value.places || []).forEach((pl, pos) => {
      if (skip.has(pl.id)) return;
      if (byId.has(pl.id)) { byId.get(pl.id).rk.push([qi, pos]); return; }
      const types = (pl.types || []).join(',');
      if ((pl.businessStatus && String(pl.businessStatus).includes('CLOSED')) || (types && !FOOD_TYPES.test(types))) { skip.add(pl.id); return; }
      byId.set(pl.id, { pl, rk: [[qi, pos]] });
    });
  });
  if (!ok) { addUsage(-QUERIES.length); throw lastErr || new Error('Sin respuesta de Google'); }   // si todo falló, no cuenta
  const sigPos = sigRuns.map(r => r.status === 'fulfilled' ? new Map((r.value.places || []).map((pl, i) => [pl.id, i])) : new Map());
  const out = [];
  for (const { pl, rk } of byId.values()) {
    let openNow = null;
    try { openNow = isOpenNow(pl.regularOpeningHours, pl.utcOffsetMinutes); } catch {}
    let photo = '', photoAttr = '';
    try {
      const ph = pl.photos?.[0];
      if (ph) { photo = ph.getURI({ maxWidth: 900, maxHeight: 500 }); photoAttr = ph.authorAttributions?.[0]?.displayName || ''; }
    } catch {}
    out.push({
      gid: pl.id, name: pl.displayName || 'Sin nombre', address: pl.formattedAddress || '',
      lat: pl.location.lat(), lng: pl.location.lng(),
      rating: pl.rating || 0, count: pl.userRatingCount || 0,
      mapsUrl: pl.googleMapsURI || '', web: pl.websiteURI || '', phone: pl.nationalPhoneNumber || '',
      type: pl.primaryTypeDisplayName || '', price: pl.priceLevel || '',
      hours: pl.regularOpeningHours?.weekdayDescriptions || [], openNow, photo, photoAttr,
      periods: (pl.regularOpeningHours?.periods || []).map(x => ({
        open: x.open ? { day: x.open.day, hour: x.open.hour, minute: x.open.minute } : null,
        close: x.close ? { day: x.close.day, hour: x.close.hour, minute: x.close.minute } : null })),
      utc: pl.utcOffsetMinutes ?? null,
      reviews: (pl.reviews || []).map(rv => ({
        text: rv.text || rv.originalText || '', rating: rv.rating || 0,
        author: rv.authorAttribution?.displayName || 'Usuario de Google',
        authorUri: rv.authorAttribution?.uri || '', when: rv.relativePublishTimeDescription || '',
      })).filter(rv => rv.text),
      hits: rk.length, rk, sg: sigPos.map(m => m.has(pl.id) ? m.get(pl.id) : null), osm: null, src: ['Google Maps'],
    });
  }
  return out;
}

// Pregunta a los servidores de Overpass. Devuelve la lista de elementos o null si ninguno responde bien.
// Empieza por el principal; si falla o tarda más de OSM_HEDGE_MS, lanza también el siguiente, y se
// queda con la primera respuesta válida (los servidores públicos a veces tardan medio minuto o rechazan
// peticiones cuando están saturados).
function overpass(q) {
  return new Promise(resolve => {
    const ctrls = []; let i = 0, running = 0, done = false;
    const finish = v => { if (done) return; done = true; ctrls.forEach(c => c.abort()); resolve(v); };
    const next = () => {
      if (done) return;
      if (i >= OVERPASS.length) { if (!running) finish(null); return; }
      const url = OVERPASS[i++], ctrl = new AbortController(); ctrls.push(ctrl); running++;
      const hedge = setTimeout(next, OSM_HEDGE_MS), stop = setTimeout(() => ctrl.abort(), 25000);
      fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctrl.signal })
        .then(res => res.ok ? res.json() : null)                       // una página de error no es JSON: salta al catch
        .then(js => Array.isArray(js?.elements) && !/error/i.test(js.remark || '') ? js.elements : null)
        .catch(() => null)
        .then(els => { clearTimeout(hedge); clearTimeout(stop); running--; els ? finish(els) : next(); });
    };
    next();
  });
}

// Devuelve { ok, list }: ok = false si OpenStreetMap no respondió (se reintentará más tarde)
async function osmSearch(center, radius) {
  const r = Math.min(radius, 25000);
  const els = await overpass(`[out:json][timeout:25];(nwr["diet:gluten_free"~"^(yes|only|limited)$"](around:${r},${center.lat},${center.lng});nwr["cuisine"~"gluten_free"](around:${r},${center.lat},${center.lng}););out center tags 200;`);
  if (!els) return { ok: false, list: [] };
  return { ok: true, list: els.filter(e => e.tags?.name).map(e => ({
    name: e.tags.name, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon,
    gf: /gluten_free/.test(e.tags.cuisine || '') ? 'only' : e.tags['diet:gluten_free'],
    amenity: e.tags.amenity || e.tags.shop || '', web: e.tags.website || e.tags['contact:website'] || '',
    phone: e.tags.phone || e.tags['contact:phone'] || '', hours: e.tags.opening_hours || '',
    street: [e.tags['addr:street'], e.tags['addr:housenumber']].filter(Boolean).join(' '),
  })).filter(e => e.lat && e.lng) };
}

const AMENITY_ES = { restaurant: 'Restaurante', cafe: 'Cafetería', bakery: 'Panadería', fast_food: 'Comida rápida', pastry: 'Pastelería', bar: 'Bar', pub: 'Pub', ice_cream: 'Heladería', confectionery: 'Confitería', supermarket: 'Supermercado' };
function mergeOsm(google, osm) {
  const tok = s => norm(s).split(/[^a-z0-9]+/).filter(w => w.length > 3);
  for (const o of osm) {
    const ot = tok(o.name);
    let best = null, bestD = Infinity;
    for (const g of google) {
      const d = haversine(g, o);
      if (d > 120) continue;
      const share = ot.some(w => tok(g.name).includes(w));
      if ((share || d < 25) && d < bestD) { best = g; bestD = d; }
    }
    const rank = { only: 3, yes: 2, limited: 1 };
    if (best) {
      if (!best.osm || rank[o.gf] > rank[best.osm]) best.osm = o.gf;
      if (!best.src.includes('OpenStreetMap')) best.src.push('OpenStreetMap');
    } else {
      google.push({
        gid: '', name: o.name, address: o.street, lat: o.lat, lng: o.lng, rating: 0, count: 0,
        mapsUrl: '', web: o.web, phone: o.phone, type: AMENITY_ES[o.amenity] || 'Local', price: '',
        hours: o.hours ? [o.hours] : [], openNow: null, photo: '', photoAttr: '', reviews: [],
        hits: 0, rk: [], sg: [], osm: o.gf, src: ['OpenStreetMap'],
      });
    }
  }
  return google;
}

/* ================== Búsqueda principal ================== */
async function search() {
  if (!state.pos || !state.lib) return;
  if (state.busy) { state.pending = true; return; }
  state.busy = true;
  const seq = ++state.seq;                  // para no mezclar resultados que llegan tarde con otra búsqueda
  const pos = { ...state.pos }, { lat, lng } = pos, R = state.radius;
  const force = state.forceRefresh; state.forceRefresh = false;
  const zone = force ? null : findZone(pos, R);
  if (!zone) showLoading();            // con una zona guardada el resultado es inmediato: sin esqueleto que parpadee
  Object.assign(state, { googleError: null, osmPending: false, osmFailed: false, limitHit: false, cachedAt: zone ? zone.t : null });
  try {
    let places, osmLater = null, zoneT = null;
    if (zone) {
      places = zone.places;
      // Si OpenStreetMap no respondió cuando se guardó la zona, se vuelve a intentar (es gratis)
      if (zone.osmOk === false) { osmLater = osmSearch(zone, zone.r); zoneT = zone.t; }
    } else if (usageLeft() < QUERIES.length) {
      // Tope alcanzado: no se llama a Google, solo OpenStreetMap (gratis)
      state.limitHit = true;
      const o = await osmSearch({ lat, lng }, R);
      state.osmFailed = !o.ok;
      places = mergeOsm([], o.list);
    } else {
      const osmP = osmSearch({ lat, lng }, R);
      const g = await googleSearch({ lat, lng }, R).catch(err => { state.googleError = err; return null; });
      if (!g) {
        const o = await osmP;
        if (!o.list.length) throw state.googleError;          // sin nada que enseñar: error
        places = mergeOsm([], o.list);
      } else {
        // Se espera un poco a OSM; si tarda, se enseña ya lo de Google y OSM se añade cuando llegue
        const o = await Promise.race([osmP, sleep(OSM_WAIT_MS).then(() => null)]);
        places = mergeOsm(g, o ? o.list : []);
        zoneT = saveZone(pos, R, places, !!o?.ok);            // solo se guarda una búsqueda con Google
        if (!o) osmLater = osmP;
        else state.osmFailed = !o.ok;
      }
    }
    state.osmPending = !!osmLater;
    show(places);
    if (osmLater) osmLater.then(o => {
      if (o.ok) patchZoneOsm(zoneT, o);
      if (state.seq !== seq) return;                        // ya se está viendo otra búsqueda
      state.osmPending = false; state.osmFailed = !o.ok;
      if (o.list.length) show(mergeOsm(places, o.list), { fit: false });
      else render({ fit: false });
    });
  } catch (e) {
    console.error(e);
    const msg = String(e?.message || e);
    $('#status').innerHTML = `<span class="err">No se pudo buscar.</span> ${esc(/PERMISSION|API key|REQUEST_DENIED|not authorized|billing/i.test(msg) ? 'Google ha rechazado la petición: revisa que Places API (New) esté activada y la facturación configurada.' : msg)}<br><button class="btn small" type="button" id="retry">Reintentar</button>`;
    $('#list').innerHTML = '';
    $('#retry')?.addEventListener('click', search);
  } finally {
    state.busy = false;
    if (state.pending) { state.pending = false; search(); }
  }
}

// Calcula distancias, horario y puntuación de una lista de sitios y la pinta
function show(list, opts) {
  let places = list.map(p => ({ ...p, reviews: (p.reviews || []).map(r => ({ ...r })) }));
  for (const p of places) {
    p.dist = haversine(state.pos, p);
    if (p.periods?.length) p.openNow = isOpenNow({ periods: p.periods }, p.utc);   // recalcula si viene de caché
  }
  places = places.filter(p => p.dist <= state.radius * 1.05);
  places.forEach(scorePlace);
  state.places = places;
  refreshFavs(places);
  render(opts);
}

// Fuerza una búsqueda nueva de la zona actual (gasta consultas), avisando antes
function refreshZone() {
  const left = Math.floor(usageLeft() / QUERIES.length);
  if (left <= 0) { $('#status').textContent = 'Has llegado al límite gratuito de este mes: no se puede actualizar hasta el día 1.'; return; }
  const box = $('#quotaNote');
  box.hidden = false; box.className = 'quota-note';
  box.innerHTML = `<b>¿Actualizar esta zona?</b> Gasta ${QUERIES.length} consultas (te quedan ${left} búsquedas de zona este mes).
    <span class="q-actions"><button type="button" class="btn small primary" id="qYes">Actualizar</button><button type="button" class="btn small ghost" id="qNo">Cancelar</button></span>`;
  $('#qYes').addEventListener('click', () => { box.hidden = true; state.forceRefresh = true; search(); });
  $('#qNo').addEventListener('click', () => updateQuotaNote());
}

// Aviso cuando se acerca el máximo gratuito del mes
function updateQuotaNote() {
  const box = $('#quotaNote'); if (!box) return;
  const used = usage().n, left = Math.max(0, Math.floor((MONTHLY_LIMIT - used) / QUERIES.length));
  if (used < MONTHLY_LIMIT * QUOTA_WARN) { box.hidden = true; return; }
  box.hidden = false;
  box.className = 'quota-note' + (left <= 5 ? ' danger' : '');
  box.innerHTML = left > 0
    ? `<b>Te acercas al límite gratuito.</b> Llevas ${used} de ${MONTHLY_LIMIT} consultas este mes: te quedan <b>${left} búsqueda${left === 1 ? '' : 's'} de zona nueva${left === 1 ? '' : 's'}</b>. Las zonas ya guardadas no gastan. Se reinicia el día 1.`
    : `<b>Límite gratuito alcanzado.</b> Hasta el día 1 solo se usan las zonas guardadas y OpenStreetMap, sin coste.`;
}

function showLoading() {
  $('#status').textContent = 'Buscando sitios aptos y leyendo reseñas…';
  $('#list').innerHTML = Array.from({ length: 4 }, () => '<li class="skeleton"></li>').join('');
}

/* ================== Render ================== */
function visiblePlaces() {
  const f = state.filters;
  let arr = state.places.filter(p =>
    (!f.dedicated || p.dedicated || p.likely || p.specialized) && (!f.open || p.openNow === true) && (!f.reliable || p.trust >= 50));
  const by = {
    score: (a, b) => b.score - a.score || a.dist - b.dist,
    trust: (a, b) => b.trust - a.trust || b.score - a.score,
    quality: (a, b) => (b.quality ?? -1) - (a.quality ?? -1) || b.trust - a.trust,
    distance: (a, b) => a.dist - b.dist,
  }[state.sort];
  return arr.sort(by);
}

const ICON = {
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/></svg>',
  walk: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 21 3l-8.5 18-2.3-7.2L3 11.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  web: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.2-9.4C1.6 7.6 3.9 4 7.4 4c2 0 3.6 1.1 4.6 2.7C13 5.1 14.6 4 16.6 4c3.5 0 5.8 3.6 4.6 7.1-1.7 4.8-9.2 9.4-9.2 9.4Z" fill="var(--heart-fill,none)" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  plate: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
};

function tagsHtml(p, max = 4) {
  const t = [];
  if (p.dedicated) t.push('<span class="tag gold">100% sin gluten</span>');
  else if (p.likely) t.push('<span class="tag gold">Probablemente 100% sin gluten</span>');
  else if (p.specialized) t.push('<span class="tag gold">Especializado sin gluten</span>');
  if (p.osm && p.osm !== 'only') t.push('<span class="tag">Verificado en OSM</span>');
  if (p.mentions) t.push(`<span class="tag">${p.mentions} reseña${p.mentions > 1 ? 's' : ''} celíaca${p.mentions > 1 ? 's' : ''}</span>`);
  p.posTags.filter(x => x !== '100% sin gluten').slice(0, 2).forEach(x => t.push(`<span class="tag">${esc(x)}</span>`));
  p.negTags.slice(0, 1).forEach(x => t.push(`<span class="tag bad">${esc(x)}</span>`));
  return t.slice(0, max).join('');
}

/* ================== Favoritos (locales visitados) ================== */
// Se guardan en este dispositivo (localStorage) con una copia del local,
// así se pueden ver aunque estés en otra ciudad o sin conexión.
const LS_FAVS = 'sgc_favs_v1';
let favs = ls.get(LS_FAVS) || {};                  // clave -> { p: copia del local, at: fecha }
const favKey = p => p.gid || `osm:${norm(p.name)}@${(+p.lat).toFixed(4)},${(+p.lng).toFixed(4)}`;
const isFav = p => !!favs[favKey(p)];
function toggleFav(p) {
  const k = favKey(p);
  if (favs[k]) delete favs[k];
  else favs[k] = { p: JSON.parse(JSON.stringify(p)), at: Date.now() };
  ls.set(LS_FAVS, favs);
  updateFavTab();
  return !!favs[k];
}
// Al volver a encontrar un favorito, se guarda su versión nueva (puntuación, horario…) para verla al día
function refreshFavs(places) {
  let changed = false;
  for (const p of places) {
    const k = favKey(p);
    if (favs[k]) { favs[k].p = JSON.parse(JSON.stringify(p)); changed = true; }
  }
  if (changed) ls.set(LS_FAVS, favs);
}
// Usa la versión recién buscada del local si está en los resultados; si no, la copia guardada
function favPlace(k) {
  const f = favs[k]; if (!f) return null;
  const live = state.places.find(x => favKey(x) === k);
  const p = live || f.p;
  if (!live && state.pos) p.dist = haversine(state.pos, p);
  return p;
}
function favEntries() {
  return Object.entries(favs).sort((a, b) => b[1].at - a[1].at).map(([k, f]) => ({ k, at: f.at, p: favPlace(k) }));
}
function updateFavTab() {
  const n = Object.keys(favs).length;
  $('#tabFav').textContent = n ? `Favoritos (${n})` : 'Favoritos';
}
const fmtDate = t => new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
const favBtn = (p, small) => {
  const on = isFav(p);
  return `<button type="button" class="btn ${small ? 'small ' : ''}fav-btn" data-fav aria-pressed="${on}" aria-label="${on ? 'Quitar de favoritos' : 'Añadir a favoritos'}">${ICON.heart}<span>${on ? 'En favoritos' : 'Favorito'}</span></button>`;
};

function cardHtml(p, { attr, num, extra = '' }) {
  const dist = Number.isFinite(p.dist) ? `<span class="c-dist">${fmtDist(p.dist)}</span>` : '';
  return `
      <li class="card${isFav(p) ? ' is-fav' : ''}" ${attr} tabindex="0" aria-label="${esc(p.name)}, fiabilidad ${p.trust} de 100">
        <div class="ring t-${p.tier}" style="--p:${p.trust}" title="Fiabilidad para celíacos"><b>${p.trust}</b></div>
        <div class="c-body">
          <div class="c-head"><h3 class="c-name">${num ? num + '. ' : ''}${esc(p.name)}</h3>${dist}</div>
          <div class="c-meta">
            <span><b>${esc(p.tierLabel)}</b></span>
            ${p.rating ? `<span class="stars">★ ${fmtRating(p.rating)}</span><span>(${p.count.toLocaleString('es-ES')})</span>` : '<span>Sin nota en Google</span>'}
            ${p.type ? `<span>${esc(p.type)}</span>` : ''}
            ${p.openNow === true ? '<span class="open">Abierto</span>' : p.openNow === false ? '<span class="closed">Cerrado</span>' : ''}
          </div>
          ${extra}
          <div class="tags">${tagsHtml(p)}</div>
          <div class="c-actions">
            <a class="btn small primary" href="${esc(mapsLink(p))}" target="_blank" rel="noopener" data-stop>${ICON.pin} Localizar en Google Maps</a>
            ${favBtn(p, true)}
          </div>
        </div>
      </li>`;
}

function renderFavs() {
  const list = favEntries();
  $('#status').textContent = list.length
    ? `${list.length} local${list.length === 1 ? '' : 'es'} guardado${list.length === 1 ? '' : 's'} en este móvil · los más recientes primero`
    : '';
  $('#favList').innerHTML = list.length
    ? list.map(({ k, at, p }) => cardHtml(p, { attr: `data-k="${esc(k)}"`, extra: `<div class="c-meta fav-date">${ICON.heart}<span>Guardado el ${fmtDate(at)}</span></div>` })).join('')
    : `<li class="empty"><b>Aún no tienes favoritos</b>Pulsa el corazón de un local que hayas visitado y te gustó para guardarlo aquí.</li>`;
}

function render(opts = {}) {
  const items = visiblePlaces();
  const total = state.places.length;
  $('#status').textContent = total
    ? `${items.length} sitio${items.length === 1 ? '' : 's'} a menos de ${fmtDist(state.radius)}${items.length !== total ? ` (de ${total})` : ''} · datos de Google Maps y OpenStreetMap`
    : '';
  if (state.limitHit) $('#status').textContent = `Has llegado al límite gratuito de este mes (${MONTHLY_LIMIT} consultas a Google). Hasta el día 1 solo se muestran sitios de OpenStreetMap. ` + $('#status').textContent;
  if (state.googleError) $('#status').textContent = 'Google no ha respondido, así que solo ves sitios de OpenStreetMap. Vuelve a intentarlo en un rato pulsando la diana o cambiando el radio. ' + $('#status').textContent;
  if (state.osmPending && total) $('#status').textContent += ' · Consultando también OpenStreetMap…';
  else if (state.osmFailed) $('#status').textContent += `${total ? ' · ' : ''}OpenStreetMap no responde ahora; se volverá a intentar la próxima vez.`;
  if (total && state.cachedAt) {
    const more = document.createElement('span');
    more.className = 'cache-info';
    more.innerHTML = ` · Guardado ${esc(ago(state.cachedAt))}, sin gastar consultas. <button type="button" class="link-btn" id="btnRefresh">Actualizar</button>`;
    $('#status').appendChild(more);
    $('#btnRefresh').addEventListener('click', refreshZone);
  }
  updateQuotaNote();
  if (!items.length) {
    $('#list').innerHTML = `<li class="empty"><b>${total ? 'Ningún sitio con estos filtros' : 'No hemos encontrado sitios cerca'}</b>${total ? 'Prueba a quitar algún filtro.' : 'Amplía el radio de búsqueda o busca otra zona.'}</li>`;
  } else {
    $('#list').innerHTML = items.map((p, i) => cardHtml(p, { attr: `data-i="${state.places.indexOf(p)}"`, num: i + 1 })).join('');
  }
  if (state.view === 'map') renderMap(items, opts.fit !== false);
  if (state.view === 'fav') renderFavs();
}

/* ---------- Mapa general ---------- */
function ensureMap() {
  if (state.map) return;
  const { Map } = state.lib;
  state.map = new Map($('#map'), {
    center: state.pos, zoom: 14, mapId: state.cfg.mapId || 'DEMO_MAP_ID',
    disableDefaultUI: true, zoomControl: true, gestureHandling: 'greedy', clickableIcons: false,
  });
}
function pinEl(p, label) {
  const d = document.createElement('div');
  d.className = `pin t-${p.tier}${isFav(p) ? ' fav' : ''}`; d.textContent = (isFav(p) ? '♥ ' : '') + label; return d;
}
function renderMap(items, fit = true) {
  ensureMap();
  const { AdvancedMarkerElement } = state.lib;
  state.markers.forEach(m => m.map = null); state.markers = [];
  if (state.meMarker) state.meMarker.map = null;
  const me = document.createElement('div'); me.className = 'me';
  state.meMarker = new AdvancedMarkerElement({ map: state.map, position: state.pos, content: me, title: 'Tú', zIndex: 999 });
  const bounds = new google.maps.LatLngBounds(state.pos);
  // Solo los 40 mejores según el orden elegido: con más, el mapa se vuelve ilegible
  items.slice(0, 40).forEach((p, i) => {
    const m = new AdvancedMarkerElement({ map: state.map, position: { lat: p.lat, lng: p.lng }, content: pinEl(p, String(p.trust)), zIndex: 500 - i, gmpClickable: true });
    m.addListener('click', () => openDetail(p));
    state.markers.push(m);
    if (i < 15) bounds.extend({ lat: p.lat, lng: p.lng });
  });
  if (!fit) return;                      // p. ej. al marcar un favorito: el mapa no salta
  if (items.length) state.map.fitBounds(bounds, 48); else state.map.setCenter(state.pos);
}

/* ---------- Detalle ---------- */
function highlight(text) {
  return esc(text).replace(HL, '<mark>$1</mark>');
}
function reviewHtml(r) {
  const cls = r.a ? (r.a.neg.length && r.a.score < 0 ? 'warn' : 'relevant') : '';
  const tags = r.a ? [...r.a.pos.map(t => `<span class="tag">${esc(t)}</span>`), ...r.a.neg.map(t => `<span class="tag bad">${esc(t)}</span>`)].join('') : '';
  const author = r.authorUri ? `<a href="${esc(r.authorUri)}" target="_blank" rel="noopener">${esc(r.author)}</a>` : esc(r.author);
  return `<div class="review ${cls}">
    <div class="r-head"><b>${author}</b><span><span class="stars">${'★'.repeat(Math.round(r.rating))}</span> ${esc(r.when)}</span></div>
    <p>${r.a ? highlight(r.text) : esc(r.text)}</p>
    ${tags ? `<div class="tags">${tags}</div>` : ''}
  </div>`;
}

// ¿Esta línea del horario ("martes: 9:00–21:00") es la de hoy?
const DAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const isToday = line => norm(line).startsWith(DAYS[new Date().getDay()]);

function openDetail(p) {
  const rel = p.reviews.filter(r => r.a).sort((a, b) => Math.abs(b.a.score) - Math.abs(a.a.score));
  const other = p.reviews.filter(r => !r.a);
  const webQ = encodeURIComponent(`"${p.name}" ${p.address.split(',').slice(-3).join(' ')} celiacos sin gluten opiniones`);
  const qualTxt = p.quality == null ? 'Sin datos' : p.quality >= 75 ? 'Excelente' : p.quality >= 55 ? 'Muy buena' : p.quality >= 35 ? 'Buena' : 'Regular';
  $('#detail').innerHTML = `
    ${p.photo ? `<div class="d-photo" style="background-image:url('${esc(p.photo)}')" role="img" aria-label="Foto de ${esc(p.name)}"></div>` : ''}
    <h2 class="d-title" id="dName">${esc(p.name)}</h2>
    <div class="d-sub">
      ${p.type ? `<span>${esc(p.type)}</span>` : ''}${Number.isFinite(p.dist) ? `<span>${fmtDist(p.dist)}</span>` : ''}
      ${p.rating ? `<span class="stars">★ ${fmtRating(p.rating)} <span style="color:var(--muted);font-weight:500">(${p.count.toLocaleString('es-ES')} en Google)</span></span>` : ''}
      ${p.openNow === true ? '<span class="open">Abierto ahora</span>' : p.openNow === false ? '<span class="closed">Cerrado ahora</span>' : ''}
    </div>
    <div class="tags" style="margin-top:10px">${tagsHtml(p, 6)}</div>

    <div class="d-actions">
      <a class="btn primary" href="${esc(mapsLink(p))}" target="_blank" rel="noopener">${ICON.pin} Localizar en Google Maps</a>
      ${favBtn(p)}
      <a class="btn" href="${esc(dirLink(p))}" target="_blank" rel="noopener">${ICON.walk} Cómo llegar</a>
      ${p.web ? `<a class="btn" href="${esc(p.web)}" target="_blank" rel="noopener">${ICON.web} Web</a>` : ''}
      ${p.phone ? `<a class="btn" href="tel:${esc(p.phone.replace(/\s/g, ''))}">${ICON.phone} ${esc(p.phone)}</a>` : ''}
    </div>

    <div class="d-scores">
      <div class="score-box"><small>Fiabilidad celíaca</small><strong>${p.trust}</strong><span style="color:var(--brand-ink)">${esc(p.tierLabel)}</span><div class="bar"><i style="width:${p.trust}%"></i></div></div>
      <div class="score-box"><small>Calidad del sitio</small><strong>${p.quality ?? '–'}</strong><span>${qualTxt}</span><div class="bar"><i style="width:${p.quality ?? 0}%;background:var(--wheat)"></i></div></div>
    </div>

    <h3 class="sec">Por qué tiene esta puntuación</h3>
    <ul class="reasons">${p.reasons.map(([k, t]) => `<li class="${k}">${esc(t)}</li>`).join('')}</ul>
    <p class="attr">Fuentes: ${esc(p.src.join(' + '))}</p>

    <h3 class="sec">Dónde está</h3>
    <div class="d-map" id="dMapSlot"></div>
    <dl class="info" style="margin-top:12px">
      ${p.address ? `<div><span class="k">Dirección</span><span>${esc(p.address)}</span></div>` : ''}
      ${p.hours.length ? `<div><span class="k">Horario</span><ul class="hours">${p.hours.map(h => `<li${isToday(h) ? ' class="today"' : ''}>${esc(h)}</li>`).join('')}</ul></div>` : ''}
    </dl>

    ${p.reviews.length ? `
      <h3 class="sec">Lo que dicen sobre el gluten</h3>
      ${rel.length ? rel.map(reviewHtml).join('') : '<p class="attr" style="font-size:14px">Ninguna de las reseñas que ofrece Google menciona el gluten. Pregunta en el local antes de pedir.</p>'}
      ${other.length ? `<h3 class="sec">Otras opiniones sobre el sitio</h3>${other.map(reviewHtml).join('')}` : ''}
      <p class="attr">Reseñas de Google Maps (Google entrega hasta 5 por sitio).</p>` : ''}
    ${p.gid ? `<h3 class="sec">Fotos y opiniones en Google</h3>
      <div class="gluten-reviews">
        <a class="btn primary" href="${esc(mapsLink(p))}" target="_blank" rel="noopener" data-gluten-reviews>${ICON.search} Ver qué dicen del gluten</a>
        <p>Se abre en Google Maps. Ve a <b>Opiniones</b>, toca la <b>lupa</b> y escribe <b>gluten</b>: verás solo las reseñas que hablan de ello. Al pulsar el botón, la palabra se copia para que solo tengas que pegarla.</p>
      </div>
      <div id="gDetails" class="g-details"></div>` : ''}
    <a class="more-link" href="https://www.google.com/search?q=${webQ}" target="_blank" rel="noopener">Buscar más opiniones de celíacos en internet →</a>
    ${p.photoAttr ? `<p class="attr">Foto: ${esc(p.photoAttr)} · Google Maps</p>` : ''}
  `;
  state.detailP = p;
  state.lastFocus = document.activeElement;
  $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#sheet .sheet-card').scrollTop = 0;
  $('#sheet .close').focus({ preventScroll: true });
  // Botón "atrás" del móvil: cierra la ficha en vez de salir de la app
  if (!history.state?.sheet) history.pushState({ sheet: 1 }, '');
  if (p.gid) mountGoogleDetails(p.gid);
  requestAnimationFrame(() => {
    if (!state.lib) return;
    const { Map, AdvancedMarkerElement } = state.lib;
    const pos = { lat: p.lat, lng: p.lng };
    // Un solo mapa para todas las fichas: cada mapa nuevo cuenta como una carga en Google
    if (!state.dMapEl) {
      state.dMapEl = document.createElement('div'); state.dMapEl.className = 'd-map-inner';
      state.dMap = new Map(state.dMapEl, { center: pos, zoom: 16, mapId: state.cfg.mapId || 'DEMO_MAP_ID', disableDefaultUI: true, gestureHandling: 'cooperative', clickableIcons: false });
    }
    $('#dMapSlot')?.appendChild(state.dMapEl);
    state.dMap.setCenter(pos); state.dMap.setZoom(16);
    (state.dMarkers || []).forEach(m => m.map = null);
    const me = document.createElement('div'); me.className = 'me';
    state.dMarkers = [new AdvancedMarkerElement({ map: state.dMap, position: pos, content: pinEl(p, String(p.trust)) })];
    if (state.pos) state.dMarkers.push(new AdvancedMarkerElement({ map: state.dMap, position: state.pos, content: me, title: 'Tú' }));
  });
}
// Fotos, valoración y reseñas de Google mediante Places UI Kit (lo que Google permite mostrar en Europa)
function mountGoogleDetails(placeId) {
  const box = $('#gDetails'); if (!box) return;
  if (!customElements.get('gmp-place-details')) { box.innerHTML = '<p class="attr">No se pudieron cargar las opiniones de Google.</p>'; return; }
  const el = document.createElement('gmp-place-details');
  const req = document.createElement('gmp-place-details-place-request');
  req.setAttribute('place', placeId);
  el.appendChild(req);
  ['gmp-place-media', 'gmp-place-rating', 'gmp-place-review-summary', 'gmp-place-reviews', 'gmp-place-attribution']
    .forEach(t => el.appendChild(document.createElement(t)));
  el.querySelector('gmp-place-media').setAttribute('lightbox-preferred', '');
  el.addEventListener('gmp-error', () => {
    box.innerHTML = '<p class="attr" style="font-size:14px">Google no ha devuelto las opiniones de este sitio. Puedes leerlas con el enlace de abajo. Si nunca aparecen, revisa que <b>Places UI Kit</b> esté activado y permitido en la clave.</p>';
  });
  box.appendChild(el);
}

function closeDetail(fromHistory) {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true; document.body.style.overflow = '';
  $('#detail').innerHTML = ''; state.detailP = null;   // el mapa de la ficha se conserva para reutilizarlo
  if (!fromHistory && history.state?.sheet) history.back();
  state.lastFocus?.focus?.({ preventScroll: true });
}

/* ================== Ubicación ================== */
const LS_LAST = 'sgc_last_v1';
function setPos(pos, label, saveLabel = label) {
  state.pos = pos; state.posLabel = label;
  ls.set(LS_LAST, { lat: pos.lat, lng: pos.lng, label: saveLabel });
  $('#locLabel').textContent = label;
  if (state.map) state.map.setCenter(pos);
  search();
}
// Cada petición de ubicación lleva un número; si el usuario busca una zona a mano
// mientras tanto, la respuesta tardía del GPS se ignora y no pisa sus resultados.
let locToken = 0;
function locate() {
  const t = ++locToken;
  const hadResults = state.places.length > 0;
  $('#locLabel').textContent = 'Buscando tu ubicación…';
  if (!hadResults) $('#status').textContent = 'Buscando tu ubicación… (si tarda, escribe una zona arriba)';
  if (!navigator.geolocation) return askManual('Tu navegador no permite la ubicación.');
  navigator.geolocation.getCurrentPosition(
    g => { if (t === locToken) setPos({ lat: g.coords.latitude, lng: g.coords.longitude }, 'Cerca de ti · cambiar zona'); },
    err => {
      if (t !== locToken) return;
      if (state.places.length) {                                  // hay resultados: se conservan y solo se avisa
        $('#locLabel').textContent = state.posLabel || 'Elige una zona';
        $('#status').textContent = err?.code === 1
          ? 'No hay permiso de ubicación: sigues viendo la última zona. Actívalo en los ajustes del móvil o escribe otra zona.'
          : 'No hemos podido actualizar tu ubicación (¿GPS apagado?). Sigues viendo la última zona.';
        return;
      }
      if (err && err.code === 1) showLocationPrompt('denied');     // permiso denegado
      else askManual('No hemos podido obtener tu ubicación (¿GPS apagado o sin cobertura?). Activa la ubicación del móvil y pulsa la diana, o escribe una zona.');
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 120000 });
}

/* ---------- Permiso de ubicación ---------- */
const LOC_IMG = '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="var(--brand-soft)"/><path d="M32 50s13-11.5 13-22a13 13 0 1 0-26 0c0 10.5 13 22 13 22Z" fill="var(--brand)"/><circle cx="32" cy="28" r="5" fill="#fff"/></svg>';
function deniedSteps() {
  const ua = navigator.userAgent || '';
  if (/iphone|ipad|ipod/i.test(ua)) return `<ol>
      <li>Abre <b>Ajustes</b> del iPhone → <b>Privacidad y seguridad</b> → <b>Localización</b> y comprueba que está activada.</li>
      <li>En esa lista, entra en <b>Sitios web de Safari</b> y elige <b>Al usarse la app</b>.</li>
      <li>Vuelve a Glutless y pulsa <b>Volver a intentarlo</b>. Si sigue sin preguntarte, en Safari toca <b>aA</b> → <b>Ajustes del sitio web</b> → <b>Ubicación</b> → <b>Permitir</b>.</li></ol>`;
  return `<ol>
      <li>Activa la <b>Ubicación</b> en los ajustes rápidos del móvil (desliza desde arriba).</li>
      <li>Si tienes Glutless instalada: mantén pulsado su icono → <b>Información de la app</b> → <b>Permisos</b> → <b>Ubicación</b> → <b>Permitir</b>.</li>
      <li>Si la usas en Chrome: toca el icono a la izquierda de la dirección → <b>Permisos</b> → <b>Ubicación</b> → <b>Permitir</b>.</li>
      <li>Vuelve aquí y pulsa <b>Volver a intentarlo</b>.</li></ol>`;
}
function showLocationPrompt(mode) {
  locToken++;
  const denied = mode === 'denied';
  $('#locLabel').textContent = denied ? 'Ubicación desactivada' : 'Elige una zona';
  $('#status').textContent = '';
  $('#list').innerHTML = `<li class="loc-ask">
      ${LOC_IMG}
      <h2>${denied ? 'Glutless no tiene permiso para usar tu ubicación' : 'Encuentra sitios sin gluten cerca de ti'}</h2>
      <p>${denied
        ? 'Lo has bloqueado antes, así que el móvil ya no te lo pregunta. Para activarlo:'
        : 'Glutless usa el GPS solo para saber qué sitios tienes cerca. Tu ubicación se usa únicamente para buscar en Google Maps y OpenStreetMap; no se comparte con nadie más.'}</p>
      ${denied ? deniedSteps() : ''}
      <div class="loc-actions">
        <button class="btn primary" type="button" data-loc-allow>${denied ? 'Volver a intentarlo' : 'Permitir ubicación'}</button>
        <button class="btn ghost" type="button" data-loc-manual>Prefiero escribir una zona</button>
      </div>
    </li>`;
  $('[data-loc-allow]').addEventListener('click', locate);
  $('[data-loc-manual]').addEventListener('click', () => askManual('Escribe una calle, barrio o ciudad en el buscador de arriba.'));
}
// Pide permiso con una explicación antes del aviso del sistema; si ya está concedido, localiza directamente
async function requestLocation() {
  // Si la última zona sigue guardada, se enseña ya (sin gastar) mientras llega el GPS
  const last = ls.get(LS_LAST);
  const restored = !!(last && findZone(last, state.radius));
  if (restored) setPos({ lat: last.lat, lng: last.lng },
    last.label.startsWith('Cerca de ti') ? 'Tu última ubicación · cambiar zona' : `Última zona: ${last.label}`, last.label);
  if (!navigator.geolocation) return restored || askManual('Tu navegador no permite la ubicación. Escribe una zona o dirección.');
  let st = null;
  try { st = await navigator.permissions?.query({ name: 'geolocation' }); } catch {}
  if (st) {
    st.onchange = () => { if (st.state === 'granted') locate(); };
    if (st.state === 'granted') return locate();
    if (restored) return;                // ya hay resultados: la diana pide el permiso cuando quieras
    if (st.state === 'denied') return showLocationPrompt('denied');
  }
  if (!restored) showLocationPrompt('ask');
}
function askManual(msg) {
  $('#locLabel').textContent = 'Elige una zona';
  $('#status').textContent = msg; $('#list').innerHTML = '';
  $('#locInput').focus();
}
async function geocode(text) {
  if (!state.lib) return;
  locToken++;   // anula cualquier ubicación GPS pendiente
  $('#status').textContent = 'Buscando la zona…';
  const gkey = norm(text).trim();
  const geo = ls.get(LS_GEO) || {};
  if (geo[gkey]) { const g = geo[gkey]; setPos({ lat: g.lat, lng: g.lng }, g.label); return; }   // ya buscada antes: gratis
  try {
    const { places } = await textSearch({ textQuery: text, fields: ['location', 'displayName', 'formattedAddress'], maxResultCount: 1, language: 'es' });
    const pl = places?.[0];
    if (!pl) { $('#status').textContent = 'No encontramos esa zona. Prueba con otra dirección o ciudad.'; return; }
    const label = pl.formattedAddress || pl.displayName || text;
    geo[gkey] = { lat: pl.location.lat(), lng: pl.location.lng(), label };
    const keys = Object.keys(geo); if (keys.length > 40) delete geo[keys[0]];
    ls.set(LS_GEO, geo);
    setPos({ lat: geo[gkey].lat, lng: geo[gkey].lng }, label);
  } catch (e) { $('#status').textContent = 'No se pudo buscar esa zona.'; console.error(e); }
}

/* ================== Ajustes ================== */
function showSetup(msg = '') {
  const u = usage();
  $('#usageInfo').textContent = `Este mes: ${u.n} de ${MONTHLY_LIMIT} consultas a Google (${Math.floor(Math.max(0, MONTHLY_LIMIT - u.n) / QUERIES.length)} búsquedas de zona nuevas disponibles). Se reinicia el día 1. Zonas guardadas: ${zoneCount()} (se reutilizan 7 días sin gastar).`;
  $('#keyInput').value = state.cfg.key || '';
  $('#mapIdInput').value = state.cfg.mapId || '';
  $('#setupMsg').textContent = msg;
  $('#setup').hidden = false;
}

/* ================== Eventos ================== */
function bind() {
  $('#radiusChips').addEventListener('click', e => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    document.querySelectorAll('#radiusChips .chip').forEach(c => c.classList.toggle('on', c === b));
    state.radius = +b.dataset.r; state.cfg.radius = state.radius; ls.set(LS_CFG, state.cfg); search();
  });
  [['#fDedicated', 'dedicated'], ['#fOpen', 'open'], ['#fReliable', 'reliable']].forEach(([id, k]) => {
    $(id).addEventListener('click', () => {
      state.filters[k] = !state.filters[k]; $(id).setAttribute('aria-pressed', state.filters[k]); render();
    });
  });
  $('#sortSel').addEventListener('change', e => { state.sort = e.target.value; render(); });
  const tabs = { list: '#tabList', map: '#tabMap', fav: '#tabFav' };
  const setView = v => {
    state.view = v;
    Object.entries(tabs).forEach(([k, id]) => { $(id).classList.toggle('on', k === v); $(id).setAttribute('aria-selected', k === v); });
    document.body.classList.toggle('view-fav', v === 'fav');
    $('#list').hidden = v !== 'list'; $('#mapWrap').hidden = v !== 'map'; $('#favList').hidden = v !== 'fav';
    if (v === 'map' && state.lib && state.pos) renderMap(visiblePlaces());
    if (v === 'fav') renderFavs(); else if (state.places.length) render();
  };
  Object.entries(tabs).forEach(([k, id]) => $(id).addEventListener('click', () => setView(k)));
  state.setView = setView;
  // Accesos directos del icono instalado: #favoritos, #mapa, #lista
  const fromHash = () => { const v = { favoritos: 'fav', mapa: 'map', lista: 'list' }[location.hash.slice(1)]; if (v) setView(v); };
  window.addEventListener('hashchange', fromHash); fromHash();

  const placeOf = c => c.dataset.k ? favPlace(c.dataset.k) : state.places[+c.dataset.i];
  const onCardClick = e => {
    if (e.target.closest('[data-stop]')) return;
    const c = e.target.closest('.card'); if (!c) return;
    const p = placeOf(c); if (!p) return;
    if (e.target.closest('[data-fav]')) { toggleFav(p); state.view === 'fav' ? renderFavs() : render({ fit: false }); return; }
    openDetail(p);
  };
  const onCardKey = e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const c = e.target.closest('.card'); if (c && e.target === c) { e.preventDefault(); const p = placeOf(c); if (p) openDetail(p); }
  };
  ['#list', '#favList'].forEach(id => { $(id).addEventListener('click', onCardClick); $(id).addEventListener('keydown', onCardKey); });

  $('#sheet').addEventListener('click', e => {
    if (e.target.closest('[data-close]')) { closeDetail(); return; }
    if (e.target.closest('[data-gluten-reviews]')) {
      try { navigator.clipboard?.writeText('gluten').catch(() => {}); } catch {}
      return;   // el enlace sigue su curso y abre Google Maps
    }
    const b = e.target.closest('[data-fav]');
    if (b && state.detailP) {
      const on = toggleFav(state.detailP);
      b.outerHTML = favBtn(state.detailP);
      if (state.view === 'fav') renderFavs(); else render({ fit: false });
    }
  });
  window.addEventListener('popstate', () => closeDetail(true));
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    closeDetail(); $('#iosSheet').hidden = true;
    if (!$('#setup').hidden) $('#setup .close').click();        // misma lógica que la X de Ajustes
  });

  $('#locForm').addEventListener('submit', e => { e.preventDefault(); const v = $('#locInput').value.trim(); if (v) { geocode(v); $('#locInput').blur(); } });
  $('#btnLocate').addEventListener('click', () => { $('#locInput').value = ''; locate(); });
  $('#locLabel').addEventListener('click', () => $('#locInput').focus());

  $('#btnSettings').addEventListener('click', () => showSetup());
  $('#setup').addEventListener('click', e => {
    if (!e.target.closest('[data-close-setup]')) return;
    $('#setup').hidden = true;
    if (!state.cfg.key) {
      $('#status').innerHTML = 'Falta conectar Google Maps. <button class="btn small primary" type="button" id="openSetup">Poner la clave</button>';
      $('#list').innerHTML = '';
      $('#openSetup').addEventListener('click', () => showSetup());
    }
  });
  $('#btnClearCache').addEventListener('click', () => { ls.clearCache(); $('#setupMsg').textContent = 'Zonas guardadas borradas. La próxima búsqueda gastará consultas.'; });
  $('#btnSaveKey').addEventListener('click', () => {
    const key = $('#keyInput').value.trim(), mapId = $('#mapIdInput').value.trim();
    if (!/^AIza[\w-]{20,}$/.test(key)) { $('#setupMsg').textContent = 'Esa clave no parece válida (empieza por "AIza").'; return; }
    const changed = key !== state.cfg.key;
    const fileKey = (window.SGC_CONFIG || {}).googleMapsApiKey;
    state.cfg = { ...state.cfg, key, mapId, keyOverride: !!fileKey && key !== fileKey };
    ls.set(LS_CFG, state.cfg);
    if (changed && window.google?.maps) { location.reload(); return; }
    $('#setup').hidden = true; start();
  });
}

/* ================== Instalación en el móvil ================== */
const LS_INSTALL = 'sgc_install_dismissed';
let deferredPrompt = null;
const ua = navigator.userAgent || '';
const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const isMobile = /android|iphone|ipad|ipod|mobile/i.test(ua) || isIOS;
const SHARE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function showInstallUI() {
  if (isStandalone()) return;
  const canPrompt = !!deferredPrompt;
  const show = canPrompt || isIOS || isMobile;
  $('#installBanner').hidden = !show || ls.get(LS_INSTALL) === true;
  $('#btnInstall').hidden = !show || !$('#installBanner').hidden;   // el botón de arriba solo si el aviso está cerrado
}
function installSteps() {
  if (isIOS && !/safari/i.test(ua.replace(/crios|fxios|edgios/ig, 'x')) || /crios|fxios|edgios/i.test(ua)) {
    return `<p>En iPhone la instalación se hace desde <b>Safari</b>. Abre esta misma dirección en Safari y sigue los pasos:</p>
      <ol class="ios-steps"><li><span>Pulsa <b>Compartir</b> ${SHARE_ICON} en la barra de Safari.</span></li><li><span>Elige <b>Añadir a pantalla de inicio</b>.</span></li><li><span>Pulsa <b>Añadir</b>. El icono aparecerá junto a tus apps.</span></li></ol>`;
  }
  if (isIOS) {
    return `<ol class="ios-steps"><li><span>Pulsa <b>Compartir</b> ${SHARE_ICON} en la barra de Safari (abajo o arriba).</span></li><li><span>Desliza y elige <b>Añadir a pantalla de inicio</b>.</span></li><li><span>Pulsa <b>Añadir</b>. Ábrela desde su icono: se verá a pantalla completa.</span></li></ol>`;
  }
  return `<ol class="ios-steps"><li><span>Abre el menú del navegador (<b>⋮</b> en Chrome).</span></li><li><span>Pulsa <b>Instalar aplicación</b> o <b>Añadir a pantalla de inicio</b>.</span></li><li><span>Confirma. La encontrarás junto a tus apps.</span></li></ol>`;
}
async function doInstall() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice.catch(() => ({}));
    deferredPrompt = null;
    if (outcome === 'accepted') { $('#btnInstall').hidden = true; $('#installBanner').hidden = true; }
    return;
  }
  $('#iosSteps').innerHTML = installSteps();
  $('#iosSheet').hidden = false;
}
function bindInstall() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; showInstallUI(); });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; $('#btnInstall').hidden = true; $('#installBanner').hidden = true; });
  $('#btnInstall').addEventListener('click', doInstall);
  $('#bannerInstall').addEventListener('click', doInstall);
  $('#bannerClose').addEventListener('click', () => { ls.set(LS_INSTALL, true); showInstallUI(); });
  $('#iosSheet').addEventListener('click', e => { if (e.target.closest('[data-close-ios]')) $('#iosSheet').hidden = true; });
  showInstallUI();
}

/* ================== Arranque ================== */
async function start() {
  if (!state.cfg.key) { showSetup(); return; }
  try {
    showLoading(); $('#status').textContent = 'Cargando Google Maps…';
    await loadGoogle(state.cfg.key);
    await initLibs();
    requestLocation();
  } catch (e) {
    console.error(e);
    $('#list').innerHTML = '';
    $('#status').innerHTML = `<span class="err">No se pudo conectar con Google Maps.</span> ${navigator.onLine === false ? 'Parece que no tienes conexión.' : 'Comprueba tu conexión.'} Tus favoritos siguen disponibles en su pestaña.<br><button class="btn small" type="button" id="retryStart">Reintentar</button>`;
    $('#retryStart').addEventListener('click', () => location.reload());
  }
}

function init() {
  const saved = ls.get(LS_CFG) || {};
  const file = window.SGC_CONFIG || {};
  // La clave publicada con la web manda; la escrita en el móvil solo si no hay otra o se cambió a propósito
  const key = (saved.keyOverride && saved.key) || file.googleMapsApiKey || saved.key || '';
  state.cfg = { key, keyOverride: !!saved.keyOverride, mapId: saved.mapId || file.mapId || '', radius: saved.radius };
  if (saved.radius) {
    state.radius = saved.radius;
    document.querySelectorAll('#radiusChips .chip').forEach(c => c.classList.toggle('on', +c.dataset.r === saved.radius));
  }
  LS_ZONES_OLD.forEach(k => { try { localStorage.removeItem(k); } catch {} });   // zonas con el formato anterior
  bind();
  bindInstall();
  updateFavTab();
  start();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
})();
