import type { Barrio } from "./barrio";
import { isInBarrio } from "./barrioBoundary";

/**
 * Problemas de una ficha que el comerciante tiene que resolver: datos que
 * faltan y, sobre todo, una dirección que no es del barrio. Se muestran en
 * un cartel rojo en su panel (Mi panel y la página de edición).
 */

export type BusinessForHealth = {
  address: string | null;
  phone: string | null;
  whatsapp: string | null;
  lat: number | null;
  lng: number | null;
  by_appointment: boolean;
  business_hours?: unknown[] | null;
  business_photos?: unknown[] | null;
  business_categories?: unknown[] | null;
};

export type HealthIssue = {
  key: string;
  text: string;
  /** Lo más grave va arriba y con otro tono */
  severe?: boolean;
};

/** Select de Supabase con todo lo que hace falta para el chequeo. */
export const HEALTH_SELECT =
  "address, phone, whatsapp, lat, lng, by_appointment, business_hours ( id ), business_photos ( id ), business_categories ( category_id )";

export async function businessHealth(
  b: BusinessForHealth,
  barrio: Barrio,
): Promise<HealthIssue[]> {
  const issues: HealthIssue[] = [];
  const hasAddress = Boolean(b.address?.trim());
  const hasCoords = b.lat != null && b.lng != null;

  if (hasCoords && !(await isInBarrio(barrio, b.lat!, b.lng!))) {
    issues.push({
      key: "fuera",
      severe: true,
      text: `Tu dirección no es de ${barrio.name}. Solo publicamos negocios del barrio: corregila eligiéndola de la lista de sugerencias.`,
    });
  } else if (!hasAddress) {
    issues.push({ key: "direccion", text: "Falta cargar la dirección." });
  } else if (!hasCoords) {
    issues.push({
      key: "ubicacion",
      text: "Tu dirección no está ubicada en el mapa: volvé a elegirla de la lista de sugerencias.",
    });
  }

  if (!b.phone?.trim() && !b.whatsapp?.trim()) {
    issues.push({
      key: "telefono",
      text: "Falta un teléfono o WhatsApp para que te contacten.",
    });
  }
  if (!b.by_appointment && !b.business_hours?.length) {
    issues.push({ key: "horarios", text: "Faltan los horarios de atención." });
  }
  if (!b.business_photos?.length) {
    issues.push({ key: "fotos", text: "Falta al menos una foto." });
  }
  if (!b.business_categories?.length) {
    issues.push({ key: "categoria", text: "Falta elegir el rubro." });
  }

  return issues;
}
