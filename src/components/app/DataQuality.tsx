import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Pencil,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { supabaseBrowser } from "../../lib/supabase/browser";
import { deleteBusiness } from "../../lib/admin/deleteBusiness";

/**
 * Calidad de datos de los negocios:
 *  - Posibles duplicados (nombre parecido, mismo teléfono, misma dirección):
 *    borrar uno de los dos o marcar "No son el mismo".
 *  - Fichas publicadas incompletas, con "Marcar verificado" para llevar la
 *    cuenta de qué fichas ya chequeaste.
 * Todo sale de RPCs de docs/sql/2026-12-04-calidad-de-datos.sql.
 */

type Dup = {
  a_id: string;
  a_name: string;
  a_slug: string;
  a_address: string | null;
  a_phone: string | null;
  a_status: string;
  a_is_active: boolean;
  a_owner: boolean;
  a_created_at: string | null;
  b_id: string;
  b_name: string;
  b_slug: string;
  b_address: string | null;
  b_phone: string | null;
  b_status: string;
  b_is_active: boolean;
  b_owner: boolean;
  b_created_at: string | null;
  reason: string;
  score: number;
};

type Incomplete = {
  id: string;
  name: string;
  slug: string;
  has_owner: boolean;
  verified_at: string | null;
  missing: string[];
};

type Side = {
  id: string;
  name: string;
  slug: string;
  address: string | null;
  phone: string | null;
  status: string;
  is_active: boolean;
  owner: boolean;
  created_at: string | null;
};

const MISSING_LABEL: Record<string, string> = {
  telefono: "Sin teléfono",
  direccion: "Sin dirección",
  ubicacion: "Sin ubicación en el mapa",
  horarios: "Sin horarios",
  fotos: "Sin fotos",
  categoria: "Sin categoría",
};

const fmtDate = (d: string | null) =>
  d
    ? new Date(d).toLocaleDateString("es-AR", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
      })
    : null;

const btn =
  "inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition disabled:opacity-40";
const BTN = {
  default: `${btn} border-gray-200 bg-white text-gray-700 hover:bg-gray-50`,
  success: `${btn} border-green-600 bg-green-600 text-white hover:bg-green-700`,
  danger: `${btn} border-red-200 bg-white text-red-600 hover:bg-red-50`,
  dangerSolid: `${btn} border-red-600 bg-red-600 text-white hover:bg-red-700`,
};

const sideOf = (d: Dup, which: "a" | "b"): Side =>
  which === "a"
    ? {
        id: d.a_id,
        name: d.a_name,
        slug: d.a_slug,
        address: d.a_address,
        phone: d.a_phone,
        status: d.a_status,
        is_active: d.a_is_active,
        owner: d.a_owner,
        created_at: d.a_created_at,
      }
    : {
        id: d.b_id,
        name: d.b_name,
        slug: d.b_slug,
        address: d.b_address,
        phone: d.b_phone,
        status: d.b_status,
        is_active: d.b_is_active,
        owner: d.b_owner,
        created_at: d.b_created_at,
      };

export default function DataQuality({ barrioId }: { barrioId: string }) {
  const [tab, setTab] = useState<"dups" | "incomplete">("dups");
  const [dups, setDups] = useState<Dup[] | null>(null);
  const [incomplete, setIncomplete] = useState<Incomplete[] | null>(null);
  const [missingFilter, setMissingFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupMissing, setSetupMissing] = useState(false);

  useEffect(() => {
    supabaseBrowser
      .rpc("admin_possible_duplicates", { p_barrio_id: barrioId })
      .then(({ data, error }) => {
        if (error) {
          console.error(error);
          setSetupMissing(true);
          setDups([]);
        } else setDups((data as Dup[]) ?? []);
      });
    supabaseBrowser
      .rpc("admin_incomplete_businesses", { p_barrio_id: barrioId })
      .then(({ data, error }) => {
        if (error) {
          console.error(error);
          setSetupMissing(true);
          setIncomplete([]);
        } else setIncomplete((data as Incomplete[]) ?? []);
      });
  }, [barrioId]);

  const pairKey = (d: Dup) => `${d.a_id}:${d.b_id}`;

  const dismiss = async (d: Dup) => {
    setBusy(pairKey(d));
    setError(null);
    const { error } = await supabaseBrowser.rpc("admin_dismiss_duplicate", {
      p_a: d.a_id,
      p_b: d.b_id,
    });
    if (error) setError(error.message);
    else
      setDups((prev) => prev?.filter((x) => pairKey(x) !== pairKey(d)) ?? null);
    setBusy(null);
  };

  const removeBusiness = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await deleteBusiness(id);
      // Saca todos los pares donde aparecía
      setDups(
        (prev) => prev?.filter((x) => x.a_id !== id && x.b_id !== id) ?? null,
      );
      setIncomplete((prev) => prev?.filter((x) => x.id !== id) ?? null);
    } catch (err) {
      console.error(err);
      setError("No se pudo borrar el negocio");
    }
    setConfirmDelete(null);
    setBusy(null);
  };

  const markVerified = async (id: string) => {
    setBusy(id);
    setError(null);
    const { error } = await supabaseBrowser.rpc("admin_mark_verified", {
      p_business_id: id,
    });
    if (error) setError(error.message);
    else
      setIncomplete(
        (prev) =>
          prev?.map((x) =>
            x.id === id ? { ...x, verified_at: new Date().toISOString() } : x,
          ) ?? null,
      );
    setBusy(null);
  };

  const sideCard = (s: Side) => (
    <div className="min-w-0 flex-1 space-y-2 rounded-xl border border-gray-100 bg-gray-50 p-4">
      <p className="text-base font-semibold">{s.name}</p>
      <div className="space-y-0.5 text-sm text-gray-600">
        <p>{s.address ?? "Sin dirección"}</p>
        <p>{s.phone ?? "Sin teléfono"}</p>
        <p className="text-gray-500">
          {s.status === "pending"
            ? "Pendiente"
            : s.is_active
              ? "Publicado"
              : "Oculto"}
          {s.owner ? " · con dueño" : " · sin dueño"}
          {s.created_at && ` · alta ${fmtDate(s.created_at)}`}
        </p>
      </div>
      {confirmDelete === s.id ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-red-600">
            ¿Borrar este, con sus fotos?
          </span>
          <button
            type="button"
            className={BTN.dangerSolid}
            disabled={busy === s.id}
            onClick={() => removeBusiness(s.id)}
          >
            <Trash2 size={16} /> Sí, borrar
          </button>
          <button
            type="button"
            className={BTN.default}
            onClick={() => setConfirmDelete(null)}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <a href={`/app/negocios/${s.id}`} className={BTN.default}>
            <Pencil size={16} /> Editar
          </a>
          {s.is_active && (
            <a
              href={`/negocios/${s.slug}`}
              target="_blank"
              rel="noreferrer"
              className={BTN.default}
            >
              <ExternalLink size={16} /> Ver
            </a>
          )}
          <button
            type="button"
            className={BTN.danger}
            disabled={busy === s.id}
            onClick={() => setConfirmDelete(s.id)}
          >
            <Trash2 size={16} /> Borrar este
          </button>
        </div>
      )}
    </div>
  );

  const filteredIncomplete = (incomplete ?? []).filter(
    (x) => !missingFilter || x.missing.includes(missingFilter),
  );
  const missingCounts = Object.fromEntries(
    Object.keys(MISSING_LABEL).map((k) => [
      k,
      (incomplete ?? []).filter((x) => x.missing.includes(k)).length,
    ]),
  );

  return (
    <div className="space-y-4">
      {setupMissing && (
        <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-700">
          Falta habilitar esta pantalla en la base: corré{" "}
          <code className="font-mono text-xs">
            docs/sql/2026-12-04-calidad-de-datos.sql
          </code>{" "}
          en el SQL Editor de Supabase.
        </p>
      )}

      <div className="flex flex-wrap gap-2" role="tablist">
        {(
          [
            ["dups", "Posibles duplicados", dups?.length],
            ["incomplete", "Fichas incompletas", incomplete?.length],
          ] as const
        ).map(([key, label, n]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition ${
              tab === key
                ? "bg-gray-900 text-white"
                : "bg-white text-gray-600 shadow-sm hover:bg-gray-50"
            }`}
          >
            {label}
            <span
              className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${
                tab === key ? "bg-white/20" : "bg-gray-100"
              }`}
            >
              {n ?? "…"}
            </span>
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600"
        >
          {error}
        </p>
      )}

      {tab === "dups" &&
        (dups === null ? (
          <p className="text-sm text-gray-400">Buscando duplicados…</p>
        ) : dups.length === 0 ? (
          <p className="rounded-2xl bg-green-50 p-5 text-sm font-semibold text-green-700">
            No hay posibles duplicados. 👌
          </p>
        ) : (
          <ul className="space-y-3">
            {dups.map((d) => (
              <li
                key={pairKey(d)}
                className={`space-y-3 rounded-2xl bg-white p-5 shadow-sm ${
                  busy === pairKey(d) ? "opacity-50" : ""
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
                    <Copy size={13} /> {d.reason}
                  </span>
                  <button
                    type="button"
                    className={BTN.default}
                    disabled={busy === pairKey(d)}
                    onClick={() => dismiss(d)}
                  >
                    <X size={16} /> No son el mismo
                  </button>
                </div>
                <div className="flex flex-col gap-3 md:flex-row">
                  {sideCard(sideOf(d, "a"))}
                  {sideCard(sideOf(d, "b"))}
                </div>
              </li>
            ))}
          </ul>
        ))}

      {tab === "incomplete" &&
        (incomplete === null ? (
          <p className="text-sm text-gray-400">Revisando fichas…</p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setMissingFilter("")}
                className={`min-h-9 rounded-full px-3 text-sm font-semibold ${
                  !missingFilter
                    ? "bg-gray-900 text-white"
                    : "bg-white text-gray-600 shadow-sm"
                }`}
              >
                Todas ({incomplete.length})
              </button>
              {Object.entries(MISSING_LABEL).map(([k, label]) =>
                missingCounts[k] ? (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setMissingFilter(k)}
                    className={`min-h-9 rounded-full px-3 text-sm font-semibold ${
                      missingFilter === k
                        ? "bg-gray-900 text-white"
                        : "bg-white text-gray-600 shadow-sm"
                    }`}
                  >
                    {label} ({missingCounts[k]})
                  </button>
                ) : null,
              )}
            </div>

            {filteredIncomplete.length === 0 ? (
              <p className="rounded-2xl bg-green-50 p-5 text-sm font-semibold text-green-700">
                Todas las fichas publicadas están completas. 👌
              </p>
            ) : (
              <ul className="rounded-2xl bg-white shadow-sm">
                {filteredIncomplete.slice(0, 200).map((x) => (
                  <li
                    key={x.id}
                    className={`flex flex-wrap items-center gap-3 border-b border-gray-100 px-5 py-4 last:border-0 ${
                      busy === x.id ? "opacity-50" : ""
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-base font-semibold">
                        {x.name}
                        {x.has_owner && (
                          <span className="ml-2 text-xs font-normal text-sky-700">
                            con dueño
                          </span>
                        )}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {x.missing.map((m) => (
                          <span
                            key={m}
                            className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700"
                          >
                            {MISSING_LABEL[m] ?? m}
                          </span>
                        ))}
                      </div>
                      <p className="text-xs text-gray-400">
                        {x.verified_at
                          ? `Verificada el ${fmtDate(x.verified_at)}`
                          : "Nunca verificada"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a href={`/app/negocios/${x.id}`} className={BTN.default}>
                        <Pencil size={16} /> Completar
                      </a>
                      <button
                        type="button"
                        className={x.verified_at ? BTN.default : BTN.success}
                        disabled={busy === x.id}
                        onClick={() => markVerified(x.id)}
                        title="Chequeaste que los datos son correctos (por ej. llamando al local)"
                      >
                        {x.verified_at ? (
                          <Check size={16} />
                        ) : (
                          <ShieldCheck size={16} />
                        )}
                        {x.verified_at
                          ? "Verificar de nuevo"
                          : "Marcar verificada"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {filteredIncomplete.length > 200 && (
              <p className="text-sm text-gray-500">
                Mostrando 200 de {filteredIncomplete.length}. Filtrá por lo que
                falta para ver el resto.
              </p>
            )}
          </div>
        ))}
    </div>
  );
}
