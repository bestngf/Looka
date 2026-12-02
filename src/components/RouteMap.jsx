import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
  getRoute,
  googleMapsUrl,
  prettyDistance,
  prettyDuration,
  wazeUrl,
} from "../lib/routing";

const MODES = [
  { id: "moto", label: "Moto" },
  { id: "voiture", label: "Voiture" },
  { id: "velo", label: "Vélo" },
  { id: "pied", label: "À pied" },
];

function distToSegment(p, a, b) {
  const toM = (lat, lng) => {
    const x = lng * 111320 * Math.cos((lat * Math.PI) / 180);
    const y = lat * 110540;
    return { x, y };
  };
  const P = toM(p.lat, p.lng);
  const A = toM(a[0], a[1]);
  const B = toM(b[0], b[1]);
  const ABx = B.x - A.x, ABy = B.y - A.y;
  const t = Math.max(0, Math.min(1, ((P.x - A.x) * ABx + (P.y - A.y) * ABy) / (ABx * ABx + ABy * ABy || 1)));
  return Math.hypot(P.x - (A.x + t * ABx), P.y - (A.y + t * ABy));
}

function minDistToRoute(p, points) {
  if (points.length < 2) return Infinity;
  let min = Infinity;
  for (let i = 0; i < points.length - 1; i++) min = Math.min(min, distToSegment(p, points[i], points[i + 1]));
  return min;
}

export default function RouteMap({ destination, destLabel, origin = null, height = "45dvh" }) {
  const mapEl = useRef(null);
  const mapRef = useRef(null);
  const userMarker = useRef(null);
  const lineRef = useRef(null);
  const watchId = useRef(null);
  const lastReroute = useRef(0);

  const [mode, setMode] = useState("moto");
  const [from, setFrom] = useState(origin);
  const [route, setRoute] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [geoDenied, setGeoDenied] = useState(false);
  const [pickStart, setPickStart] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    const map = L.map(mapEl.current, { zoomControl: false }).setView([destination.lat, destination.lng], 14);
    L.control.zoom({ position: "topright" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap",
    }).addTo(map);
    L.marker([destination.lat, destination.lng], {
      title: destLabel || "Destination",
      icon: L.divIcon({
        className: "",
        html: `<div style="width:18px;height:18px;border-radius:50% 50% 50% 0;background:var(--accent,#6D28D9);border:2px solid #fff;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 18],
      }),
    }).addTo(map);
    mapRef.current = map;
    map.on("click", (e) => {
      if (!pickStart && !geoDenied) return;
      setFrom({ lat: e.latlng.lat, lng: e.latlng.lng });
      setPickStart(false);
      setGeoDenied(false);
    });
    return () => {
      if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current);
      map.remove();
      mapRef.current = null;
    };
  }, [destination.lat, destination.lng]);

  useEffect(() => {
    if (origin) { setFrom(origin); return; }
    if (!navigator.geolocation) {
      setGeoDenied(true);
      setPickStart(true);
      setError("Géolocalisation indisponible. Touche la carte pour le départ.");
      return;
    }
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        setFrom(pos);
        setGeoDenied(false);
        const map = mapRef.current;
        if (!map) return;
        if (!userMarker.current) {
          userMarker.current = L.marker([pos.lat, pos.lng], {
            icon: L.divIcon({
              className: "",
              html: `<div style="width:16px;height:16px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 2px #2563eb88"></div>`,
              iconSize: [16, 16],
              iconAnchor: [8, 8],
            }),
          }).addTo(map);
        } else userMarker.current.setLatLng([pos.lat, pos.lng]);
      },
      () => {
        setGeoDenied(true);
        setPickStart(true);
        setError("Position refusée. Touche la carte pour indiquer ton départ.");
      },
      { enableHighAccuracy: true, maximumAge: 8000, timeout: 12000 }
    );
    return () => {
      if (watchId.current != null) navigator.geolocation.clearWatch(watchId.current);
    };
  }, [origin]);

  const drawRoute = useCallback(async (start, m) => {
    setLoading(true);
    setError(null);
    try {
      const r = await getRoute(start, destination, m);
      setRoute(r);
      const map = mapRef.current;
      if (!map) return;
      if (lineRef.current) { map.removeLayer(lineRef.current); lineRef.current = null; }
      const dashed = r.source === "approx";
      lineRef.current = L.polyline(r.points, {
        color: dashed ? "#6b7280" : "#6D28D9",
        weight: 5,
        opacity: 0.9,
        dashArray: dashed ? "8 10" : undefined,
      }).addTo(map);
      map.fitBounds(L.latLngBounds(r.points), { padding: [40, 40], maxZoom: 16 });
      if (r.source === "approx") setError("Itinéraire approximatif (réseau indisponible).");
    } catch {
      setError("Impossible de calculer l'itinéraire.");
    } finally {
      setLoading(false);
    }
  }, [destination]);

  useEffect(() => { if (from) drawRoute(from, mode); }, [from, mode, drawRoute]);

  useEffect(() => {
    if (!from || !route || route.points.length < 2) return;
    if (minDistToRoute(from, route.points) > 60) {
      const now = Date.now();
      if (now - lastReroute.current > 15000) {
        lastReroute.current = now;
        drawRoute(from, mode);
      }
    }
  }, [from, route, mode, drawRoute]);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    setOffline(!navigator.onLine);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  return (
    <div className="rmap">
      <div ref={mapEl} style={{ height, width: "100%" }} className="rmap__canvas" />
      <div className="rmap__panel">
        <div className="rmap__modes">
          {MODES.map((m) => (
            <button key={m.id} type="button" className={mode === m.id ? "is-on" : ""} onClick={() => setMode(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        {loading && <p className="rmap__hint">Calcul de l&apos;itinéraire…</p>}
        {offline && route && <p className="rmap__hint">Hors ligne : dernier tracé affiché.</p>}
        {error && <p className="rmap__err" role="alert">{error}</p>}
        {geoDenied && <p className="rmap__hint">Touche la carte pour placer ton départ{pickStart ? " (actif)" : ""}.</p>}
        {route && (
          <p className="rmap__stats">
            <strong>{prettyDistance(route.km)}</strong>
            {" · "}
            <strong>{prettyDuration(route.minutes)}</strong>
            {mode === "moto" && route.source === "osrm" ? " · temps moto" : ""}
            {route.source === "approx" ? " · approximatif" : ""}
          </p>
        )}
        <div className="rmap__actions">
          <button type="button" onClick={() => route && mapRef.current?.fitBounds(L.latLngBounds(route.points), { padding: [40, 40] })}>Recentrer</button>
          <a href={googleMapsUrl(from, destination, mode)} target="_blank" rel="noopener noreferrer">Google Maps</a>
          <a href={wazeUrl(destination)} target="_blank" rel="noopener noreferrer">Waze</a>
          {route?.steps?.length > 0 && (
            <button type="button" onClick={() => setStepsOpen((v) => !v)}>{stepsOpen ? "Masquer" : "Étapes"}</button>
          )}
        </div>
        {stepsOpen && route && (
          <ol className="rmap__steps">
            {route.steps.map((s, i) => (
              <li key={i}>{i + 1}. {s.texte}{s.km >= 0.1 ? ` · ${prettyDistance(s.km)}` : ""}</li>
            ))}
          </ol>
        )}
      </div>
      <style>{`
        .rmap { border-radius: var(--radius, 16px); overflow: hidden; border: 1px solid var(--line, #ddd); background: var(--surface, #fff); color: var(--text, inherit); }
        .rmap__canvas { background: #ccc; }
        .rmap__panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
        .rmap__modes { display: flex; flex-wrap: wrap; gap: 8px; }
        .rmap__modes button, .rmap__actions button, .rmap__actions a {
          min-height: 44px; padding: 0 14px; border-radius: 12px; border: 1.5px solid var(--line, #ddd);
          background: var(--surface-2, #f5f5f5); color: inherit; font: inherit; font-weight: 600; text-decoration: none;
          display: inline-flex; align-items: center; cursor: pointer;
        }
        .rmap__modes button.is-on { background: var(--accent, #6D28D9); color: var(--ngf-on-accent, #fff); border-color: transparent; }
        .rmap__actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .rmap__hint { font-size: .9rem; color: var(--muted, #666); margin: 0; }
        .rmap__err { font-size: .9rem; color: var(--danger, #b91c1c); margin: 0; }
        .rmap__stats { margin: 0; font-size: .95rem; }
        .rmap__steps { margin: 0; padding-left: 1.2rem; max-height: 10rem; overflow: auto; font-size: .9rem; }
      `}</style>
    </div>
  );
}
