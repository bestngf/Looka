/** Routage gratuit sans clé : OSM FOSSGIS → OSRM public → ligne droite. */

const CACHE = new Map();
let inflight = null;

function round4(n) {
  return Math.round(n * 1e4) / 1e4;
}
function cacheKey(from, to, mode) {
  return `${round4(from.lat)},${round4(from.lng)}>${round4(to.lat)},${round4(to.lng)}:${mode}`;
}

export function haversineKm(a, b) {
  const R = 6371;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function profilePath(mode) {
  if (mode === "velo") return { host: "https://routing.openstreetmap.de/routed-bike", profile: "driving" };
  if (mode === "pied") return { host: "https://routing.openstreetmap.de/routed-foot", profile: "driving" };
  return { host: "https://routing.openstreetmap.de/routed-car", profile: "driving" };
}

function translateStep(type, modifier, name, km) {
  const rue = name ? ` (${name})` : "";
  const mod = (modifier || "").toLowerCase();
  const t = (type || "").toLowerCase();
  if (t === "depart" || t === "start") return `Départ${rue}`;
  if (t === "arrive" || t === "destination") return "Vous êtes arrivé";
  if (t === "roundabout" || t === "rotary") {
    const n = mod.match(/\d+/)?.[0];
    return n ? `Au rond-point, prenez la ${n}e sortie${rue}` : `Au rond-point${rue}`;
  }
  if (t === "turn" || t === "new name" || t === "fork") {
    if (mod.includes("left")) return `Tournez à gauche${rue}`;
    if (mod.includes("right")) return `Tournez à droite${rue}`;
    if (mod.includes("straight") || mod === "straight") return `Continuez tout droit${rue}`;
    if (mod.includes("uturn") || mod.includes("u-turn")) return `Faites demi-tour${rue}`;
    return `Continuez${rue}`;
  }
  if (t === "continue") return `Continuez${rue}`;
  if (t === "merge") return `Rejoignez la voie${rue}`;
  if (t === "end of road") {
    if (mod.includes("left")) return `En fin de route, tournez à gauche${rue}`;
    if (mod.includes("right")) return `En fin de route, tournez à droite${rue}`;
  }
  if (km > 0.05) return `Continuez${rue}`;
  return rue ? `Puis ${name}` : "Continuez";
}

async function fetchOsrm(base, profile, from, to, signal) {
  const path = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const url = `${base}/route/v1/${profile}/${path}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.code && data.code !== "Ok") throw new Error(data.code);
  const route = data.routes?.[0];
  if (!route) throw new Error("no route");
  const coords = (route.geometry?.coordinates || []).map((c) => [c[1], c[0]]);
  const km = (route.distance || 0) / 1000;
  let minutes = Math.max(1, Math.round((route.duration || 0) / 60));
  const steps = [];
  for (const leg of route.legs || []) {
    for (const s of leg.steps || []) {
      const skm = (s.distance || 0) / 1000;
      const man = s.maneuver || {};
      steps.push({
        texte: translateStep(man.type || "", man.modifier, s.name || "", skm),
        km: skm,
      });
    }
  }
  return {
    points: coords.length ? coords : [[from.lat, from.lng], [to.lat, to.lng]],
    km,
    minutes,
    steps,
    source: "osrm",
  };
}

function approx(from, to, mode) {
  const km = haversineKm(from, to);
  const speed = mode === "pied" ? 4.5 : mode === "velo" ? 12 : mode === "moto" ? 28 : 22;
  const minutes = Math.max(1, Math.round((km / speed) * 60));
  return {
    points: [[from.lat, from.lng], [to.lat, to.lng]],
    km,
    minutes,
    steps: [
      { texte: "Itinéraire approximatif (ligne droite)", km: 0 },
      { texte: "Vous êtes arrivé", km },
    ],
    source: "approx",
  };
}

export async function getRoute(from, to, mode = "moto") {
  const key = cacheKey(from, to, mode);
  const mem = CACHE.get(key);
  if (mem) return mem;
  try {
    const raw = sessionStorage.getItem("ngf-route:" + key);
    if (raw) {
      const parsed = JSON.parse(raw);
      CACHE.set(key, parsed);
      return parsed;
    }
  } catch { /* ignore */ }

  const run = async () => {
    const tryOne = async (fn) => {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 8000);
      try {
        return await fn(c.signal);
      } finally {
        clearTimeout(t);
      }
    };

    let result = null;
    try {
      const { host, profile } = profilePath(mode);
      result = await tryOne((s) => fetchOsrm(host, profile, from, to, s));
    } catch {
      try {
        result = await tryOne((s) =>
          fetchOsrm("https://router.project-osrm.org", "driving", from, to, s)
        );
      } catch {
        result = approx(from, to, mode);
      }
    }

    if (mode === "moto" && result.source === "osrm") {
      result = { ...result, minutes: Math.max(1, Math.round(result.minutes * 0.8)) };
    }

    CACHE.set(key, result);
    try {
      sessionStorage.setItem("ngf-route:" + key, JSON.stringify(result));
    } catch { /* quota */ }
    return result;
  };

  if (inflight) {
    await inflight.catch(() => null);
    const again = CACHE.get(key);
    if (again) return again;
  }
  inflight = run();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

export function googleMapsUrl(from, to, mode) {
  const travel = mode === "pied" ? "walking" : mode === "velo" ? "bicycling" : "driving";
  const dest = `${to.lat},${to.lng}`;
  if (from) return `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${dest}&travelmode=${travel}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=${travel}`;
}

export function wazeUrl(to) {
  return `https://waze.com/ul?ll=${to.lat},${to.lng}&navigate=yes`;
}

export function prettyDistance(km) {
  if (km < 1) return `${Math.max(50, Math.round(km * 1000))} m`;
  return `${km.toFixed(1).replace(".", ",")} km`;
}

export function prettyDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
