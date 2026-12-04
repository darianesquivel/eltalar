import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

/**
 * Avisos por mail al admin (altas de negocios, reclamos, resumen diario).
 *
 * Se mandan con Resend (https://resend.com, plan gratis: 3.000 mails/mes)
 * por su API HTTP: sin dependencias extra.
 *
 * Env vars (solo server):
 *  - RESEND_API_KEY: API key de Resend. Sin ella no se manda nada (el
 *    endpoint responde 503 y el resto del sitio sigue igual).
 *  - NOTIFY_FROM: remitente. Mientras el dominio no esté verificado en
 *    Resend, usar el default `onboarding@resend.dev` (Resend solo deja
 *    mandarle al email de la propia cuenta). Con el dominio verificado:
 *    "El Talar <info@eltalar.com.ar>".
 *  - ADMIN_NOTIFY_EMAILS: opcional, destinatarios separados por coma. Si no
 *    está, se usan los emails de la tabla admin_users.
 */

type Admin = SupabaseClient<Database>;

const DEFAULT_FROM = "El Talar <onboarding@resend.dev>";

export const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export async function getAdminEmails(admin: Admin): Promise<string[]> {
  const fromEnv = (import.meta.env.ADMIN_NOTIFY_EMAILS ?? "")
    .split(",")
    .map((e: string) => e.trim())
    .filter(Boolean);
  if (fromEnv.length > 0) return fromEnv;

  const { data, error } = await admin.from("admin_users").select("email");
  if (error) {
    console.error("[notify] no se pudo leer admin_users", error);
    return [];
  }
  return (data ?? []).map((r) => r.email);
}

type Email = {
  to: string[];
  subject: string;
  html: string;
  text: string;
};

/** Manda un mail. Devuelve false (y loguea) si falla o falta configuración. */
export async function sendEmail({ to, subject, html, text }: Email) {
  const apiKey = import.meta.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      "[notify] RESEND_API_KEY no configurada: no se manda",
      subject,
    );
    return false;
  }
  if (to.length === 0) {
    console.warn("[notify] sin destinatarios: no se manda", subject);
    return false;
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: import.meta.env.NOTIFY_FROM || DEFAULT_FROM,
      to,
      subject,
      html,
      text,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    console.error("[notify] Resend respondió", res.status, await res.text());
    return false;
  }
  return true;
}

/** Envoltorio HTML mínimo y legible en cualquier cliente de mail. */
export function emailLayout(
  title: string,
  body: string,
  cta?: { href: string; label: string },
) {
  const button = cta
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(cta.href)}" style="display:inline-block;background:#15803d;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:999px">${escapeHtml(cta.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827">
<div style="max-width:560px;margin:0 auto;padding:24px">
<div style="background:#fff;border-radius:16px;padding:24px">
<h1 style="margin:0 0 16px;font-size:20px">${escapeHtml(title)}</h1>
${body}
${button}
</div>
<p style="color:#9ca3af;font-size:12px;margin:16px 4px 0">Aviso automático del panel de administración.</p>
</div></body></html>`;
}
