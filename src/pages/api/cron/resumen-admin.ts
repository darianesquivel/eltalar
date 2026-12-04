import type { APIRoute } from "astro";
import { createSupabaseAdmin } from "../../../lib/supabase/admin";
import {
  emailLayout,
  escapeHtml,
  getAdminEmails,
  sendEmail,
} from "../../../lib/notify";

/**
 * Resumen diario para el admin (cron de Vercel, 9 h de Argentina; ver
 * vercel.json): todo lo que sigue esperando una decisión, por barrio.
 *
 * Es la red de seguridad del aviso inmediato (/api/webhooks/admin-notify):
 * si ese mail no llegó o se traspapeló, al día siguiente aparece acá. Si no
 * hay nada pendiente, no manda nada.
 *
 * Protegido con CRON_SECRET, igual que /api/cron/avisos.
 */

const json = (body: object, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const MAX_NAMES = 8;

type Section = { label: string; href: string; names: string[]; total: number };

export const GET: APIRoute = async ({ request }) => {
  const secret = import.meta.env.CRON_SECRET;
  if (!secret) return json({ error: "CRON_SECRET no configurado" }, 503);
  if (request.headers.get("Authorization") !== `Bearer ${secret}`) {
    return json({ error: "unauthorized" }, 401);
  }

  const admin = createSupabaseAdmin();
  if (!admin) return json({ error: "service role no configurada" }, 503);

  const since = new Date(Date.now() - 86_400_000).toISOString();

  // Pocas filas (lo pendiente): se traen y se agrupan por barrio acá
  const [barrios, negocios, reclamos, resenas, avisos, mensajes] =
    await Promise.all([
      admin.from("barrios").select("id, name, url").eq("is_active", true),
      admin
        .from("businesses")
        .select("name, barrio_id")
        .eq("status", "pending")
        .order("created_at"),
      admin
        .from("business_claims")
        .select("claimer_email, businesses!inner(name, barrio_id)")
        .eq("status", "pending")
        .order("created_at"),
      admin
        .from("reviews")
        .select("author_name, businesses!inner(name, barrio_id)")
        .eq("status", "pending")
        .order("created_at"),
      admin
        .from("classifieds")
        .select("title, barrio_id")
        .eq("status", "pending")
        .order("created_at"),
      admin
        .from("contact_messages")
        .select("name, barrio_id")
        .gte("created_at", since)
        .order("created_at"),
    ]);

  const firstError = [barrios, negocios, reclamos, resenas, avisos, mensajes]
    .map((r) => r.error)
    .find(Boolean);
  if (firstError) {
    console.error("[resumen-admin]", firstError);
    return json({ error: "error leyendo la base" }, 500);
  }

  const to = await getAdminEmails(admin);
  const results: Record<string, number> = {};

  for (const barrio of barrios.data ?? []) {
    const base = barrio.url;
    const pick = <T>(
      rows: T[] | null,
      barrioOf: (r: T) => string | undefined,
    ) => (rows ?? []).filter((r) => barrioOf(r) === barrio.id);

    const sections: Section[] = [];
    const add = (label: string, path: string, names: string[]) => {
      if (names.length === 0) return;
      sections.push({
        label,
        href: `${base}${path}`,
        names,
        total: names.length,
      });
    };

    add(
      "Negocios esperando aprobación",
      "/app/admin/negocios",
      pick(negocios.data, (r) => r.barrio_id).map((r) => r.name),
    );
    add(
      "Reclamos de negocios",
      "/app/admin/reclamos",
      pick(reclamos.data, (r) => r.businesses?.barrio_id).map(
        (r) => `${r.businesses?.name} (${r.claimer_email ?? "?"})`,
      ),
    );
    add(
      "Reseñas para moderar",
      "/app/admin/resenas",
      pick(resenas.data, (r) => r.businesses?.barrio_id).map(
        (r) => `${r.author_name} sobre ${r.businesses?.name}`,
      ),
    );
    add(
      "Avisos de vecinos para moderar",
      "/app/admin/avisos-vecinos",
      pick(avisos.data, (r) => r.barrio_id).map((r) => r.title),
    );
    add(
      "Mensajes y reportes nuevos (últimas 24 h)",
      "/app/admin/mensajes",
      pick(mensajes.data, (r) => r.barrio_id).map((r) => r.name),
    );

    if (sections.length === 0) continue;

    const total = sections.reduce((n, s) => n + s.total, 0);
    results[barrio.name] = total;

    const html = sections
      .map((s) => {
        const items = s.names
          .slice(0, MAX_NAMES)
          .map((n) => `<li>${escapeHtml(n)}</li>`)
          .join("");
        const more =
          s.total > MAX_NAMES ? `<li>y ${s.total - MAX_NAMES} más…</li>` : "";
        return `<h2 style="font-size:16px;margin:20px 0 6px">${escapeHtml(s.label)}: ${s.total}</h2>
<ul style="margin:0;padding-left:20px;font-size:14px;color:#374151">${items}${more}</ul>
<p style="margin:6px 0 0;font-size:14px"><a href="${escapeHtml(s.href)}" style="color:#15803d;font-weight:600">Ir a revisar →</a></p>`;
      })
      .join("");

    const text = sections
      .map(
        (s) =>
          `${s.label}: ${s.total}\n${s.names
            .slice(0, MAX_NAMES)
            .map((n) => `- ${n}`)
            .join(
              "\n",
            )}${s.total > MAX_NAMES ? `\n- y ${s.total - MAX_NAMES} más…` : ""}\n${s.href}`,
      )
      .join("\n\n");

    await sendEmail({
      to,
      subject: `[${barrio.name}] ${total} ${total === 1 ? "cosa pendiente" : "cosas pendientes"} en el panel`,
      html: emailLayout(`Pendientes en ${barrio.name}`, html, {
        href: `${base}/app/admin`,
        label: "Abrir el panel",
      }),
      text,
    });
  }

  return json({ ok: true, enviados: results }, 200);
};
