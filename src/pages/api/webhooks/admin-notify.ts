import type { APIRoute } from "astro";
import { timingSafeEqual } from "node:crypto";
import { createSupabaseAdmin } from "../../../lib/supabase/admin";
import {
  emailLayout,
  escapeHtml,
  getAdminEmails,
  sendEmail,
} from "../../../lib/notify";

/**
 * Aviso inmediato al admin cuando:
 *  - un comerciante da de alta un negocio (queda "pending"), o
 *  - alguien reclama un negocio cargado por el portal.
 *
 * Las dos cosas se insertan DIRECTO desde el navegador a Supabase (no pasan
 * por este servidor), así que el disparador vive en la base: un trigger con
 * pg_net hace POST acá (ver docs/sql/2026-12-04-avisos-admin.sql).
 *
 * Body: { "type": "business" | "claim", "id": "<uuid>" }. Solo viaja el id:
 * los datos se leen de la base con la service role, así nadie puede
 * inyectar contenido en los mails aunque conozca el secreto.
 *
 * Env vars: ADMIN_NOTIFY_SECRET (el mismo que se guarda en el Vault de
 * Supabase), SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY (ver lib/notify.ts).
 */

const json = (body: object, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isAuthorized(request: Request, secret: string) {
  const got = Buffer.from(request.headers.get("Authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

const row = (label: string, value: string | null | undefined) =>
  value
    ? `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;vertical-align:top">${label}</td><td style="padding:4px 0">${escapeHtml(value)}</td></tr>`
    : "";

export const POST: APIRoute = async ({ request }) => {
  const secret = import.meta.env.ADMIN_NOTIFY_SECRET;
  if (!secret)
    return json({ error: "ADMIN_NOTIFY_SECRET no configurado" }, 503);
  if (!isAuthorized(request, secret))
    return json({ error: "unauthorized" }, 401);

  const admin = createSupabaseAdmin();
  if (!admin) return json({ error: "service role no configurada" }, 503);

  let body: { type?: unknown; id?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "JSON inválido" }, 400);
  }
  const { type, id } = body;
  if (
    (type !== "business" && type !== "claim") ||
    typeof id !== "string" ||
    !UUID_RE.test(id)
  ) {
    return json({ error: "Datos inválidos" }, 400);
  }

  // Negocio afectado (en un reclamo, el reclamado)
  let businessId = id;
  let claim: { claimer_email: string | null; message: string | null } | null =
    null;

  if (type === "claim") {
    const { data } = await admin
      .from("business_claims")
      .select("business_id, claimer_email, message")
      .eq("id", id)
      .maybeSingle();
    if (!data) return json({ error: "reclamo no encontrado" }, 404);
    businessId = data.business_id;
    claim = data;
  }

  const { data: business } = await admin
    .from("businesses")
    .select(
      "id, name, address, phone, whatsapp, owner_id, barrio_id, created_at",
    )
    .eq("id", businessId)
    .maybeSingle();
  if (!business) return json({ error: "negocio no encontrado" }, 404);

  const { data: barrio } = await admin
    .from("barrios")
    .select("name, url")
    .eq("id", business.barrio_id)
    .maybeSingle();
  const baseUrl = barrio?.url ?? "https://eltalar.com.ar";
  const barrioName = barrio?.name ?? "El Talar";

  // Email de quien cargó el negocio (vive en auth.users)
  let ownerEmail: string | null = null;
  if (type === "business" && business.owner_id) {
    const { data } = await admin.auth.admin.getUserById(business.owner_id);
    ownerEmail = data.user?.email ?? null;
  }

  const details = `<table style="font-size:14px;border-collapse:collapse">
${row("Negocio", business.name)}
${row("Dirección", business.address)}
${row("Teléfono", business.phone)}
${row("WhatsApp", business.whatsapp)}
${type === "business" ? row("Cargado por", ownerEmail) : row("Reclamado por", claim?.claimer_email)}
</table>
${
  claim?.message
    ? `<p style="margin:16px 0 0;padding:12px;background:#f9fafb;border-radius:12px;font-size:14px">“${escapeHtml(claim.message)}”</p>`
    : ""
}`;

  const isClaim = type === "claim";
  const subject = isClaim
    ? `[${barrioName}] Reclamo de «${business.name}»`
    : `[${barrioName}] Negocio nuevo para aprobar: «${business.name}»`;
  const title = isClaim
    ? "Alguien reclamó un negocio"
    : "Hay un negocio nuevo esperando aprobación";
  const href = `${baseUrl}/app/admin/${isClaim ? "reclamos" : "negocios"}`;
  const hint = isClaim
    ? '<p style="font-size:14px;color:#4b5563">Antes de aprobar, verificá que sea el dueño real (llamá al local, chequeá las redes).</p>'
    : '<p style="font-size:14px;color:#4b5563">No se publica hasta que lo apruebes.</p>';

  const sent = await sendEmail({
    to: await getAdminEmails(admin),
    subject,
    html: emailLayout(title, hint + details, {
      href,
      label: isClaim ? "Revisar reclamo" : "Revisar negocio",
    }),
    text: [
      title,
      "",
      `Negocio: ${business.name}`,
      business.address ? `Dirección: ${business.address}` : "",
      business.phone ? `Teléfono: ${business.phone}` : "",
      isClaim
        ? `Reclamado por: ${claim?.claimer_email ?? "?"}`
        : `Cargado por: ${ownerEmail ?? "?"}`,
      claim?.message ? `Mensaje: ${claim.message}` : "",
      "",
      href,
    ]
      .filter((l, i, a) => l !== "" || a[i - 1] !== "")
      .join("\n"),
  });

  return json({ sent }, sent ? 200 : 502);
};
