import { useState } from "react";
import {
  Check,
  X,
  Undo2,
  ExternalLink,
  Pencil,
  Store,
  UserCheck,
  Star,
  Newspaper,
  PartyPopper,
} from "lucide-react";
import { supabaseBrowser } from "../../lib/supabase/browser";

/**
 * Bandeja "Para revisar" del dashboard: todo lo que espera una decisión del
 * admin (altas de negocios, reclamos, reseñas y avisos de vecinos) en una
 * sola lista, con botones grandes para resolver sin cambiar de pantalla.
 *
 * Lo resuelto no desaparece de golpe: queda una línea con el resultado y,
 * donde se puede, "Deshacer" (vuelve a pendiente). Los reclamos no tienen
 * deshacer porque aprobar transfiere la ficha: por eso piden confirmación.
 */

export type InboxKind = "business" | "claim" | "review" | "classified";

export type InboxItem = {
  kind: InboxKind;
  id: string;
  title: string;
  /** Líneas de detalle (dirección, quién lo cargó, etc.) */
  details: string[];
  /** Texto del vecino: mensaje del reclamo, comentario, descripción */
  quote?: string | null;
  /** Estrellas (solo reseñas) */
  rating?: number;
  photo?: string | null;
  created_at: string;
  links: { label: string; href: string; external?: boolean }[];
  /** Aviso extra en ámbar (ej: "ya tiene dueño") */
  warning?: string | null;
};

type Resolution = "approved" | "rejected";

const KIND_META: Record<
  InboxKind,
  {
    label: string;
    icon: typeof Store;
    approve: string;
    reject: string;
    color: string;
  }
> = {
  business: {
    label: "Negocio nuevo",
    icon: Store,
    approve: "Aprobar y publicar",
    reject: "Rechazar",
    color: "bg-green-100 text-green-700",
  },
  claim: {
    label: "Reclamo",
    icon: UserCheck,
    approve: "Aprobar y transferir",
    reject: "Rechazar",
    color: "bg-blue-100 text-blue-700",
  },
  review: {
    label: "Reseña",
    icon: Star,
    approve: "Publicar",
    reject: "Rechazar",
    color: "bg-amber-100 text-amber-700",
  },
  classified: {
    label: "Aviso de vecino",
    icon: Newspaper,
    approve: "Publicar",
    reject: "Rechazar",
    color: "bg-violet-100 text-violet-700",
  },
};

const FILTERS: { key: InboxKind | "all"; label: string }[] = [
  { key: "all", label: "Todo" },
  { key: "business", label: "Negocios" },
  { key: "claim", label: "Reclamos" },
  { key: "review", label: "Reseñas" },
  { key: "classified", label: "Avisos" },
];

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString("es-AR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  });

/** Aplica la decisión en la base. Devuelve un mensaje de error o null. */
async function resolve(
  item: InboxItem,
  decision: Resolution | "pending",
): Promise<string | null> {
  const db = supabaseBrowser;
  let error: { message?: string } | null = null;

  if (item.kind === "business") {
    ({ error } = await db.rpc("admin_set_business_status", {
      p_business_id: item.id,
      p_status: decision,
    }));
  } else if (item.kind === "claim") {
    if (decision === "pending")
      return "Un reclamo resuelto no se puede deshacer";
    ({ error } = await db.rpc("admin_resolve_claim", {
      p_claim_id: item.id,
      p_approve: decision === "approved",
    }));
  } else {
    const table = item.kind === "review" ? "reviews" : "classifieds";
    const status = decision === "approved" ? "published" : decision;
    ({ error } = await db.from(table).update({ status }).eq("id", item.id));
  }

  if (error) {
    console.error(error);
    return error.message ?? "No se pudo guardar";
  }
  return null;
}

export default function ReviewInbox({ items }: { items: InboxItem[] }) {
  const [filter, setFilter] = useState<InboxKind | "all">("all");
  const [resolved, setResolved] = useState<Record<string, Resolution>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; msg: string } | null>(null);

  const key = (i: InboxItem) => `${i.kind}:${i.id}`;

  const pendingCount = (k: InboxKind | "all") =>
    items.filter((i) => (k === "all" || i.kind === k) && !resolved[key(i)])
      .length;

  const act = async (item: InboxItem, decision: Resolution | "pending") => {
    const k = key(item);
    // Reclamos: el primer click pide confirmación
    if (
      item.kind === "claim" &&
      decision !== "pending" &&
      confirming !== `${k}:${decision}`
    ) {
      setConfirming(`${k}:${decision}`);
      return;
    }
    setConfirming(null);
    setBusy(k);
    setError(null);
    const msg = await resolve(item, decision);
    if (msg) {
      setError({ id: k, msg });
    } else {
      setResolved((prev) => {
        const next = { ...prev };
        if (decision === "pending") delete next[k];
        else next[k] = decision;
        return next;
      });
    }
    setBusy(null);
  };

  const visible = items.filter((i) => filter === "all" || i.kind === filter);
  const remaining = pendingCount("all");

  if (items.length === 0) {
    return (
      <div className="flex items-center gap-4 rounded-2xl bg-green-50 p-6 text-green-800">
        <PartyPopper size={28} className="shrink-0" />
        <div>
          <p className="text-lg font-bold">Todo al día</p>
          <p className="text-sm">
            No hay negocios, reclamos, reseñas ni avisos esperando tu revisión.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="tablist">
        {FILTERS.map((f) => {
          const n = pendingCount(f.key);
          if (f.key !== "all" && !items.some((i) => i.kind === f.key))
            return null;
          return (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                filter === f.key
                  ? "bg-gray-900 text-white"
                  : "bg-white text-gray-600 shadow-sm hover:bg-gray-50"
              }`}
            >
              {f.label} <span className="tabular-nums opacity-70">({n})</span>
            </button>
          );
        })}
      </div>

      {remaining === 0 && (
        <p className="rounded-2xl bg-green-50 p-4 text-sm font-semibold text-green-700">
          ¡Listo! Resolviste todo lo pendiente.
        </p>
      )}

      <ul className="space-y-3">
        {visible.map((item) => {
          const k = key(item);
          const meta = KIND_META[item.kind];
          const done = resolved[k];
          const Icon = meta.icon;

          if (done) {
            return (
              <li
                key={k}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/60 px-5 py-3 text-sm text-gray-500"
              >
                <span>
                  {done === "approved" ? (
                    <Check size={16} className="mr-1 inline text-green-600" />
                  ) : (
                    <X size={16} className="mr-1 inline text-red-500" />
                  )}
                  <strong className="text-gray-700">{item.title}</strong> ·{" "}
                  {done === "approved"
                    ? item.kind === "claim"
                      ? "transferido"
                      : "publicado"
                    : "rechazado"}
                </span>
                {item.kind !== "claim" && (
                  <button
                    type="button"
                    disabled={busy === k}
                    onClick={() => act(item, "pending")}
                    className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    <Undo2 size={15} /> Deshacer
                  </button>
                )}
              </li>
            );
          }

          const confirmApprove = confirming === `${k}:approved`;
          const confirmReject = confirming === `${k}:rejected`;

          return (
            <li
              key={k}
              className={`rounded-2xl bg-white p-5 shadow-sm ${busy === k ? "opacity-50" : ""}`}
            >
              <div className="flex gap-4">
                {item.photo && (
                  <img
                    src={item.photo}
                    alt=""
                    className="h-20 w-20 shrink-0 rounded-xl object-cover"
                    loading="lazy"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${meta.color}`}
                    >
                      <Icon size={13} /> {meta.label}
                    </span>
                    <span className="text-xs text-gray-400">
                      {fmtDate(item.created_at)}
                    </span>
                  </div>
                  <p className="text-lg font-bold leading-tight">
                    {item.title}
                    {item.rating ? (
                      <span className="ml-2 text-base text-amber-500">
                        {"★".repeat(item.rating)}
                        <span className="text-gray-300">
                          {"★".repeat(5 - item.rating)}
                        </span>
                      </span>
                    ) : null}
                  </p>
                  {item.details.map((d) => (
                    <p key={d} className="text-sm text-gray-600">
                      {d}
                    </p>
                  ))}
                  {item.warning && (
                    <p className="text-sm font-semibold text-amber-700">
                      ⚠ {item.warning}
                    </p>
                  )}
                </div>
              </div>

              {item.quote && (
                <p className="mt-3 whitespace-pre-line rounded-xl bg-gray-50 p-3 text-sm text-gray-700">
                  “{item.quote}”
                </p>
              )}

              {error?.id === k && (
                <p role="alert" className="mt-3 text-sm text-red-600">
                  {error.msg}
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy === k}
                  onClick={() => act(item, "approved")}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-green-600 px-5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                >
                  <Check size={18} />
                  {confirmApprove ? "¿Confirmás? Tocá de nuevo" : meta.approve}
                </button>
                <button
                  type="button"
                  disabled={busy === k}
                  onClick={() => act(item, "rejected")}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-200 bg-white px-5 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
                >
                  <X size={18} />
                  {confirmReject ? "¿Confirmás? Tocá de nuevo" : meta.reject}
                </button>
                {(confirmApprove || confirmReject) && (
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="min-h-11 px-3 text-sm font-semibold text-gray-500 hover:text-gray-700"
                  >
                    Cancelar
                  </button>
                )}
                <div className="ml-auto flex flex-wrap gap-2">
                  {item.links.map((l) => (
                    <a
                      key={l.href}
                      href={l.href}
                      target={l.external ? "_blank" : undefined}
                      rel={l.external ? "noreferrer" : undefined}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 text-sm font-semibold text-primary hover:bg-green-50"
                    >
                      {l.external ? (
                        <ExternalLink size={15} />
                      ) : (
                        <Pencil size={15} />
                      )}
                      {l.label}
                    </a>
                  ))}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
