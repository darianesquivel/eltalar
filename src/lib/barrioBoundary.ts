import type { Barrio } from "./barrio";

/**
 * Límite real del barrio (polígono administrativo de OpenStreetMap), para
 * aceptar solo direcciones que caen ADENTRO de El Talar. El radio de
 * `barrios.radius_m` alcanza para sesgar búsquedas, pero un círculo de 6 km
 * alrededor de El Talar incluye medio Pacheco.
 *
 * Se pide una vez a Nominatim y queda en memoria (los límites no cambian).
 * Si Nominatim no responde, devuelve null y quien llama cae al chequeo por
 * radio: mejor dejar cargar que trabar el formulario.
 */

type Ring = [number, number][]; // [lng, lat]
type Polygon = Ring[]; // [exterior, ...huecos]
export type Boundary = Polygon[]; // MultiPolygon

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const UA = "eltalar.com.ar (limite del barrio)";
const TTL_MS = 24 * 60 * 60_000;
const RETRY_MS = 10 * 60_000;

const cache = new Map<string, { boundary: Boundary | null; at: number }>();
const inFlight = new Map<string, Promise<Boundary | null>>();

function toBoundary(geojson: any): Boundary | null {
  if (geojson?.type === "Polygon") return [geojson.coordinates];
  if (geojson?.type === "MultiPolygon") return geojson.coordinates;
  return null;
}

async function fetchBoundary(barrio: Barrio): Promise<Boundary | null> {
  const url = new URL(NOMINATIM);
  url.searchParams.set(
    "q",
    `${barrio.name}, ${barrio.partido}, Buenos Aires, Argentina`,
  );
  url.searchParams.set("format", "json");
  url.searchParams.set("polygon_geojson", "1");
  url.searchParams.set("limit", "5");
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const results = (await res.json()) as any[];
    // El límite administrativo (no un nodo o una calle con el mismo nombre)
    const admin =
      results.find(
        (r) =>
          (r.type === "administrative" || r.class === "boundary") &&
          toBoundary(r.geojson),
      ) ?? results.find((r) => toBoundary(r.geojson));
    return admin ? toBoundary(admin.geojson) : null;
  } catch {
    return null;
  }
}

export async function getBarrioBoundary(
  barrio: Barrio,
): Promise<Boundary | null> {
  const hit = cache.get(barrio.slug);
  const now = Date.now();
  if (hit && now - hit.at < (hit.boundary ? TTL_MS : RETRY_MS)) {
    return hit.boundary;
  }
  let p = inFlight.get(barrio.slug);
  if (!p) {
    p = fetchBoundary(barrio).then((boundary) => {
      // Si falló pero había uno viejo, se sigue usando el viejo
      const keep = boundary ?? hit?.boundary ?? null;
      cache.set(barrio.slug, { boundary: keep, at: Date.now() });
      inFlight.delete(barrio.slug);
      return keep;
    });
    inFlight.set(barrio.slug, p);
  }
  return p;
}

/** Ray casting punto-en-polígono (respeta huecos). */
export function pointInBoundary(
  lat: number,
  lng: number,
  boundary: Boundary,
): boolean {
  const inRing = (ring: Ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > lat !== yj > lat &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
    }
    return inside;
  };
  return boundary.some(
    ([outer, ...holes]) => inRing(outer) && !holes.some(inRing),
  );
}

/** Margen por radio (fallback cuando no hay polígono). */
export function withinRadius(barrio: Barrio, lat: number, lng: number) {
  const dLat = barrio.radius_m / 111_320;
  const dLng =
    barrio.radius_m / (111_320 * Math.cos((barrio.lat * Math.PI) / 180));
  return (
    Math.abs(lat - barrio.lat) <= dLat * 1.2 &&
    Math.abs(lng - barrio.lng) <= dLng * 1.2
  );
}

/**
 * ¿La coordenada está en el barrio? true/false con polígono; si no se pudo
 * obtener el polígono, cae al radio.
 */
export async function isInBarrio(barrio: Barrio, lat: number, lng: number) {
  const boundary = await getBarrioBoundary(barrio);
  return boundary
    ? pointInBoundary(lat, lng, boundary)
    : withinRadius(barrio, lat, lng);
}
