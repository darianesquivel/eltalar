import { useEffect, useRef, useState } from "react";
import {
  Check,
  Ban,
  Star,
  Pencil,
  Eye,
  EyeOff,
  ExternalLink,
  Trash2,
  X,
  Search,
  UserX,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { supabaseBrowser } from "../../lib/supabase/browser";

type AdminBusiness = {
  id: string;
  name: string;
  slug: string;
  address: string | null;
  status: string;
  is_active: boolean | null;
  is_featured: boolean | null;
  featured_until: string | null;
  owner_id: string | null;
  created_at: string | null;
};

/** Datos del dueño (RPC admin_business_owner_info, lee auth.users). */
type OwnerInfo = {
  business_id: string;
  owner_email: string | null;
  owner_name: string | null;
  claimed_at: string | null;
};

type CategoryOption = { id: string; name: string };

const SELECT =
  "id, name, slug, address, status, is_active, is_featured, featured_until, owner_id, created_at";
const PAGE_SIZE = 30;

// Estados que separa la tabla principal. "Oculto" = aprobado pero fuera del
// sitio (is_active = false), p.ej. dado de baja por el chequeo de vigencia.
type StatusTab = "pending" | "published" | "hidden" | "rejected" | "all";

const TABS: { key: StatusTab; label: string }[] = [
  { key: "pending", label: "Pendientes" },
  { key: "published", label: "Publicados" },
  { key: "hidden", label: "Ocultos" },
  { key: "rejected", label: "Rechazados" },
  { key: "all", label: "Todos" },
];

function applyTabFilter<T extends { eq: any; not: any }>(
  request: T,
  tab: StatusTab,
): T {
  if (tab === "pending") return request.eq("status", "pending");
  if (tab === "published")
    return request.eq("status", "approved").eq("is_active", true);
  if (tab === "hidden")
    return request.eq("status", "approved").not("is_active", "is", true);
  if (tab === "rejected") return request.eq("status", "rejected");
  return request;
}

type AdminBusinessesProps = {
  /** Barrio elegido en el selector del panel (multi-barrio). */
  barrioId: string;
  /** Filtros iniciales, leídos de la URL (?estado=&buscar=&categoria=&pagina=) */
  initialTab?: StatusTab;
  initialQuery?: string;
  initialCategoryId?: string;
  initialPage?: number;
};

export const isStatusTab = (v: string | null): v is StatusTab =>
  TABS.some((t) => t.key === v);

// La lista se filtra y pagina EN LA BASE (Supabase corta cualquier select en
// 1000 filas: con 1700 negocios, "traer todo" mostraba una lista incompleta).
export default function AdminBusinesses({
  barrioId,
  initialTab = "published",
  initialQuery = "",
  initialCategoryId = "",
  initialPage = 0,
}: AdminBusinessesProps) {
  // Filtros (aplican a la tabla principal)
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [categories, setCategories] = useState<CategoryOption[]>([]);

  // Tabla izquierda: negocios del estado elegido, paginados
  const [tab, setTab] = useState<StatusTab>(initialTab);
  const [counts, setCounts] = useState<Record<StatusTab, number>>({
    pending: 0,
    published: 0,
    hidden: 0,
    rejected: 0,
    all: 0,
  });
  const [items, setItems] = useState<AdminBusiness[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(initialPage);
  const [loading, setLoading] = useState(true);

  // Selección para acciones en lote (ids de la página visible)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  // Email/nombre del dueño por negocio, cargados de a una tanda por página
  const [owners, setOwners] = useState<Record<string, OwnerInfo>>({});

  // Acciones
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmRemoveOwner, setConfirmRemoveOwner] = useState<string | null>(
    null,
  );

  // Descarta respuestas viejas si cambió el filtro mientras cargaba
  const seq = useRef(0);

  const loadAll = async (
    pageArg: number,
    q: string,
    catId: string,
    tabArg: StatusTab,
  ) => {
    const mySeq = ++seq.current;
    setLoading(true);

    let request = supabaseBrowser
      .from("businesses")
      .select(
        catId ? `${SELECT}, business_categories!inner(category_id)` : SELECT,
        { count: "exact" },
      )
      .eq("barrio_id", barrioId);

    request = applyTabFilter(request, tabArg);
    if (catId) request = request.eq("business_categories.category_id", catId);

    const clean = q.replace(/[,()%\\]/g, " ").trim();
    if (clean) {
      request = request.or(`name.ilike.%${clean}%,address.ilike.%${clean}%`);
    }

    const { data, count, error } = await request
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(pageArg * PAGE_SIZE, pageArg * PAGE_SIZE + PAGE_SIZE - 1);

    if (mySeq !== seq.current) return;
    if (error) {
      console.error(error);
    } else {
      // El parser de tipos de supabase-js no banca el select armado dinámico
      setItems((data as unknown as AdminBusiness[]) ?? []);
      setTotal(count ?? 0);
    }
    setLoading(false);
  };

  // Contadores de las pestañas (consultas head: solo el count, sin filas)
  const loadCounts = async () => {
    const base = () =>
      supabaseBrowser
        .from("businesses")
        .select("id", { count: "exact", head: true })
        .eq("barrio_id", barrioId);

    const results = await Promise.all(
      TABS.map((t) => applyTabFilter(base(), t.key)),
    );

    setCounts(
      Object.fromEntries(
        TABS.map((t, i) => [t.key, results[i].count ?? 0]),
      ) as Record<StatusTab, number>,
    );
  };

  // Carga inicial: categorías para el filtro + ambas tablas
  useEffect(() => {
    supabaseBrowser
      .from("categories")
      .select("id, name")
      .order("name")
      .then(({ data }) => setCategories((data as CategoryOption[]) ?? []));
    loadCounts();
  }, []);

  // Con la tanda visible ya cargada, pide los datos del dueño que falten
  // (una sola llamada al RPC por cambio de página/filtro)
  useEffect(() => {
    const ids = items
      .filter((b) => b.owner_id && !(b.id in owners))
      .map((b) => b.id);
    if (ids.length === 0) return;

    supabaseBrowser
      .rpc("admin_business_owner_info", { p_business_ids: ids })
      .then(({ data, error }) => {
        if (error || !data) {
          if (error) console.error(error);
          return;
        }
        setOwners((prev) => {
          const next = { ...prev };
          for (const row of data as OwnerInfo[]) next[row.business_id] = row;
          return next;
        });
      });
  }, [items]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 400);
    return () => clearTimeout(t);
  }, [query]);

  // Al cambiar un filtro se vuelve a la página 1 (salvo en la primera carga,
  // que respeta la página que venía en la URL)
  const firstLoad = useRef(true);
  useEffect(() => {
    const p = firstLoad.current ? initialPage : 0;
    firstLoad.current = false;
    setPage(p);
    setSelected(new Set());
    loadAll(p, debounced, categoryId, tab);
  }, [debounced, categoryId, tab]);

  // Los filtros quedan en la URL: al recargar, volver atrás o compartir el
  // link, seguís viendo lo mismo
  useEffect(() => {
    const url = new URL(window.location.href);
    const set = (k: string, v: string) =>
      v ? url.searchParams.set(k, v) : url.searchParams.delete(k);
    set("estado", tab);
    set("buscar", debounced.trim());
    set("categoria", categoryId);
    set("pagina", page > 0 ? String(page + 1) : "");
    if (url.href !== window.location.href) {
      history.replaceState(history.state, "", url);
    }
  }, [tab, debounced, categoryId, page]);

  const goToPage = (p: number) => {
    setPage(p);
    setSelected(new Set());
    loadAll(p, debounced, categoryId, tab);
  };

  // Después de un cambio de estado el negocio puede saltar de pestaña:
  // se re-consulta todo (lista, pendientes y contadores)
  const refresh = () => {
    loadAll(page, debounced, categoryId, tab);
    loadCounts();
  };

  // Refleja un cambio de estado en ambas tablas sin re-consultar todo
  const patchLocal = (id: string, patch: Partial<AdminBusiness>) => {
    setItems((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const setStatus = async (id: string, status: string) => {
    setBusy(id);
    setActionError(null);
    const { error } = await supabaseBrowser.rpc("admin_set_business_status", {
      p_business_id: id,
      p_status: status,
    });
    if (!error) {
      refresh();
    } else {
      console.error(error);
      setActionError("Error actualizando el estado");
    }
    setBusy(null);
  };

  // Saca/vuelve a poner en el sitio un negocio aprobado, sin tocar su estado
  // de moderación (RPC admin_set_business_active)
  const toggleActive = async (id: string, active: boolean) => {
    setBusy(id);
    setActionError(null);
    const { error } = await supabaseBrowser.rpc("admin_set_business_active", {
      p_business_id: id,
      p_active: active,
    });
    if (!error) {
      refresh();
    } else {
      console.error(error);
      setActionError("Error cambiando la visibilidad");
    }
    setBusy(null);
  };

  const toggleFeatured = async (id: string, featured: boolean) => {
    setBusy(id);
    setActionError(null);
    const { error } = await supabaseBrowser.rpc("admin_set_featured", {
      p_business_id: id,
      p_featured: featured,
    });
    if (!error) {
      patchLocal(id, { is_featured: featured });
    } else {
      console.error(error);
      setActionError("Error actualizando destacado");
    }
    setBusy(null);
  };

  // Quita el dueño y limpia los reclamos: el negocio vuelve a ser reclamable
  const removeOwner = async (id: string) => {
    setBusy(id);
    setActionError(null);
    const { error } = await supabaseBrowser.rpc("admin_remove_owner", {
      p_business_id: id,
    });
    if (!error) {
      patchLocal(id, { owner_id: null });
    } else {
      console.error(error);
      setActionError("Error quitando el dueño");
    }
    setBusy(null);
    setConfirmRemoveOwner(null);
  };

  const remove = async (id: string) => {
    setBusy(id);
    setActionError(null);
    try {
      // Las URLs de las fotos se leen antes (la fila de business_photos cae
      // en cascada al borrar el negocio), pero el storage se limpia DESPUÉS:
      // si el borrado de la fila falla, no perdemos los archivos.
      const { data: photos } = await supabaseBrowser
        .from("business_photos")
        .select("url")
        .eq("business_id", id);

      const { error } = await supabaseBrowser
        .from("businesses")
        .delete()
        .eq("id", id);
      if (error) throw error;

      const marker = "/business-photos/";
      const paths = (photos ?? [])
        .map((p) => {
          const idx = p.url.indexOf(marker);
          return idx === -1
            ? null
            : decodeURIComponent(p.url.slice(idx + marker.length));
        })
        .filter((p): p is string => Boolean(p));

      if (paths.length > 0) {
        const { error: storageError } = await supabaseBrowser.storage
          .from("business-photos")
          .remove(paths);
        if (storageError) {
          // El negocio ya no existe: solo quedan archivos huérfanos en storage
          console.error("Error limpiando fotos del storage", storageError);
        }
      }

      setItems((prev) => prev.filter((b) => b.id !== id));
      setTotal((n) => Math.max(0, n - 1));
      loadCounts();
    } catch (err) {
      console.error(err);
      setActionError("Error borrando el negocio");
    } finally {
      setBusy(null);
      setConfirmDelete(null);
    }
  };

  // -------------------------------------------------------------------------
  // Acciones en lote: se aplican de a una (mismos RPCs que las individuales)
  // y al final se re-consulta todo. Si alguna falla, se avisa cuántas.
  // -------------------------------------------------------------------------
  const runBulk = async (
    label: string,
    fn: (id: string) => PromiseLike<{ error: unknown }>,
  ) => {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBulkBusy(true);
    setActionError(null);
    let failed = 0;
    for (const id of ids) {
      const { error } = await fn(id);
      if (error) {
        console.error(error);
        failed++;
      }
    }
    if (failed > 0) {
      setActionError(`${label}: fallaron ${failed} de ${ids.length}`);
    }
    setSelected(new Set());
    setConfirmBulkDelete(false);
    setBulkBusy(false);
    refresh();
  };

  const bulkStatus = (status: string) =>
    runBulk(status === "approved" ? "Aprobar" : "Rechazar", (id) =>
      supabaseBrowser.rpc("admin_set_business_status", {
        p_business_id: id,
        p_status: status,
      }),
    );

  const bulkActive = (active: boolean) =>
    runBulk(active ? "Mostrar" : "Ocultar", (id) =>
      supabaseBrowser.rpc("admin_set_business_active", {
        p_business_id: id,
        p_active: active,
      }),
    );

  const bulkDelete = async () => {
    const ids = [...selected];
    setBulkBusy(true);
    for (const id of ids) await remove(id);
    setSelected(new Set());
    setConfirmBulkDelete(false);
    setBulkBusy(false);
  };

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const allSelected =
    items.length > 0 && items.every((b) => selected.has(b.id));
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(items.map((b) => b.id)));

  // -------------------------------------------------------------------------
  // Botones: con texto y tamaño cómodo para el dedo (antes eran íconos de
  // 24 px). Los peligrosos piden confirmación en el mismo lugar.
  // -------------------------------------------------------------------------
  const btn =
    "inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition disabled:opacity-40";
  const BTN = {
    default: `${btn} border-gray-200 bg-white text-gray-700 hover:bg-gray-50`,
    success: `${btn} border-green-600 bg-green-600 text-white hover:bg-green-700`,
    danger: `${btn} border-red-200 bg-white text-red-600 hover:bg-red-50`,
    dangerSolid: `${btn} border-red-600 bg-red-600 text-white hover:bg-red-700`,
    warning: `${btn} border-amber-200 bg-white text-amber-700 hover:bg-amber-50`,
    featured: `${btn} border-amber-300 bg-amber-100 text-amber-700 hover:bg-amber-200`,
  };

  const actions = (b: AdminBusiness) =>
    confirmRemoveOwner === b.id ? (
      <>
        <span className="text-sm font-semibold text-amber-700">
          ¿Quitar el dueño? El negocio vuelve a ser reclamable.
        </span>
        <button
          type="button"
          className={BTN.warning}
          disabled={busy === b.id}
          onClick={() => removeOwner(b.id)}
        >
          <Check size={16} /> Sí, quitar
        </button>
        <button
          type="button"
          className={BTN.default}
          onClick={() => setConfirmRemoveOwner(null)}
        >
          Cancelar
        </button>
      </>
    ) : confirmDelete === b.id ? (
      <>
        <span className="text-sm font-semibold text-red-600">
          ¿Borrar para siempre, con sus fotos?
        </span>
        <button
          type="button"
          className={BTN.dangerSolid}
          disabled={busy === b.id}
          onClick={() => remove(b.id)}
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
      </>
    ) : (
      <>
        {b.status !== "approved" && (
          <button
            type="button"
            className={BTN.success}
            disabled={busy === b.id}
            onClick={() => setStatus(b.id, "approved")}
          >
            <Check size={16} /> Aprobar
          </button>
        )}
        {b.status === "pending" && (
          <button
            type="button"
            className={BTN.danger}
            disabled={busy === b.id}
            onClick={() => setStatus(b.id, "rejected")}
          >
            <Ban size={16} /> Rechazar
          </button>
        )}
        <a href={`/app/negocios/${b.id}`} className={BTN.default}>
          <Pencil size={16} /> Editar
        </a>
        {b.status === "approved" && (
          <button
            type="button"
            className={BTN.default}
            disabled={busy === b.id}
            onClick={() => toggleActive(b.id, !b.is_active)}
            title={
              b.is_active
                ? "Lo saca del sitio sin borrarlo (queda aprobado)"
                : "Lo vuelve a mostrar en el sitio"
            }
          >
            {b.is_active ? <EyeOff size={16} /> : <Eye size={16} />}
            {b.is_active ? "Ocultar" : "Mostrar"}
          </button>
        )}
        {b.status === "approved" && (
          <button
            type="button"
            className={b.is_featured ? BTN.featured : BTN.default}
            disabled={busy === b.id}
            onClick={() => toggleFeatured(b.id, !b.is_featured)}
          >
            <Star size={16} fill={b.is_featured ? "currentColor" : "none"} />
            {b.is_featured ? "Destacado" : "Destacar"}
          </button>
        )}
        {b.is_active && (
          <a
            href={`/negocios/${b.slug}`}
            target="_blank"
            rel="noreferrer"
            className={BTN.default}
          >
            <ExternalLink size={16} /> Ver
          </a>
        )}
        {b.owner_id && (
          <button
            type="button"
            className={BTN.warning}
            disabled={busy === b.id}
            onClick={() => setConfirmRemoveOwner(b.id)}
          >
            <UserX size={16} /> Quitar dueño
          </button>
        )}
        <button
          type="button"
          className={BTN.danger}
          disabled={busy === b.id}
          onClick={() => setConfirmDelete(b.id)}
        >
          <Trash2 size={16} /> Borrar
        </button>
      </>
    );

  const fmtDate = (d: string | null) =>
    d
      ? new Date(d).toLocaleDateString("es-AR", {
          day: "2-digit",
          month: "2-digit",
          year: "2-digit",
        })
      : null;

  const statusBadge = (b: AdminBusiness) => {
    const [label, cls] =
      b.status === "approved"
        ? b.is_active
          ? ["Publicado", "bg-green-100 text-green-700"]
          : ["Oculto", "bg-gray-200 text-gray-600"]
        : b.status === "rejected"
          ? ["Rechazado", "bg-red-100 text-red-600"]
          : ["Pendiente", "bg-yellow-100 text-yellow-800"];
    return (
      <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${cls}`}>
        {label}
      </span>
    );
  };

  const card = (b: AdminBusiness) => (
    <li
      key={b.id}
      className={`flex gap-3 border-b border-gray-100 px-4 py-4 last:border-0 ${
        selected.has(b.id) ? "bg-green-50/60" : ""
      } ${busy === b.id ? "opacity-50" : ""}`}
    >
      <input
        type="checkbox"
        checked={selected.has(b.id)}
        onChange={() => toggleSelected(b.id)}
        aria-label={`Seleccionar ${b.name}`}
        className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-green-600"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-base font-semibold">
              {b.is_featured && <span className="text-amber-500">⭐ </span>}
              {b.name}
            </p>
            {statusBadge(b)}
          </div>
          <p className="text-sm text-gray-500">
            {b.address ?? "Sin dirección"}
            {b.created_at && ` · alta ${fmtDate(b.created_at)}`}
            {b.is_featured &&
              b.featured_until &&
              ` · destacado hasta ${fmtDate(b.featured_until)}`}
          </p>
          <p className="text-sm">
            {b.owner_id ? (
              <span className="text-sky-700">
                Dueño: {owners[b.id]?.owner_email ?? "…"}
                {owners[b.id]?.owner_name && ` (${owners[b.id].owner_name})`}
                {owners[b.id] &&
                  (owners[b.id].claimed_at
                    ? ` · lo gestiona desde ${fmtDate(owners[b.id].claimed_at)}`
                    : " · lo cargó él mismo")}
              </span>
            ) : (
              <span className="text-gray-400">Sin dueño (reclamable)</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions(b)}</div>
      </div>
    </li>
  );

  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const from = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const to = Math.min(total, (page + 1) * PAGE_SIZE);
  const selectedItems = items.filter((b) => selected.has(b.id));
  const anyApprovedSel = selectedItems.some((b) => b.status === "approved");
  const anyNotApprovedSel = selectedItems.some((b) => b.status !== "approved");

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* Filtros: buscan EN LA BASE (nombre o dirección) + categoría */}
      <div className="flex shrink-0 flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search
            size={18}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nombre o dirección…"
            className="field pl-10"
          />
        </div>
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          className="field select-field w-56"
        >
          <option value="">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Pestañas por estado */}
      <div
        className="flex shrink-0 flex-wrap gap-2"
        role="tablist"
        aria-label="Estado"
      >
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition ${
              tab === t.key
                ? "bg-gray-900 text-white"
                : "bg-white text-gray-600 shadow-sm hover:bg-gray-50"
            }`}
          >
            {t.label}
            <span
              className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${
                t.key === "pending" && counts.pending > 0 && tab !== t.key
                  ? "bg-red-500 text-white"
                  : tab === t.key
                    ? "bg-white/20"
                    : "bg-gray-100"
              }`}
            >
              {counts[t.key]}
            </span>
          </button>
        ))}
      </div>

      {actionError && (
        <p
          role="alert"
          className="shrink-0 rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600"
        >
          {actionError}
        </p>
      )}

      {/* Barra de selección / acciones en lote */}
      <div
        className={`flex shrink-0 flex-wrap items-center gap-2 rounded-2xl px-4 py-2 ${
          selected.size > 0 ? "bg-gray-900 text-white" : "bg-white shadow-sm"
        }`}
      >
        <label className="flex min-h-10 cursor-pointer items-center gap-2 pr-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={toggleAll}
            className="h-5 w-5 cursor-pointer accent-green-600"
          />
          {selected.size > 0
            ? `${selected.size} seleccionado${selected.size === 1 ? "" : "s"}`
            : "Seleccionar todos en esta página"}
        </label>
        {selected.size > 0 &&
          (confirmBulkDelete ? (
            <>
              <span className="text-sm font-semibold text-red-300">
                ¿Borrar {selected.size} negocio{selected.size === 1 ? "" : "s"}{" "}
                para siempre?
              </span>
              <button
                type="button"
                className={BTN.dangerSolid}
                disabled={bulkBusy}
                onClick={bulkDelete}
              >
                <Trash2 size={16} /> Sí, borrar
              </button>
              <button
                type="button"
                className={BTN.default}
                onClick={() => setConfirmBulkDelete(false)}
              >
                Cancelar
              </button>
            </>
          ) : (
            <>
              {anyNotApprovedSel && (
                <button
                  type="button"
                  className={BTN.success}
                  disabled={bulkBusy}
                  onClick={() => bulkStatus("approved")}
                >
                  <Check size={16} /> Aprobar
                </button>
              )}
              {anyNotApprovedSel && (
                <button
                  type="button"
                  className={BTN.danger}
                  disabled={bulkBusy}
                  onClick={() => bulkStatus("rejected")}
                >
                  <Ban size={16} /> Rechazar
                </button>
              )}
              {anyApprovedSel && (
                <button
                  type="button"
                  className={BTN.default}
                  disabled={bulkBusy}
                  onClick={() => bulkActive(false)}
                >
                  <EyeOff size={16} /> Ocultar
                </button>
              )}
              {anyApprovedSel && (
                <button
                  type="button"
                  className={BTN.default}
                  disabled={bulkBusy}
                  onClick={() => bulkActive(true)}
                >
                  <Eye size={16} /> Mostrar
                </button>
              )}
              <button
                type="button"
                className={BTN.danger}
                disabled={bulkBusy}
                onClick={() => setConfirmBulkDelete(true)}
              >
                <Trash2 size={16} /> Borrar
              </button>
              <button
                type="button"
                className="ml-auto inline-flex min-h-10 items-center gap-1 px-2 text-sm font-semibold text-gray-300 hover:text-white"
                onClick={() => setSelected(new Set())}
              >
                <X size={16} /> Deseleccionar
              </button>
            </>
          ))}
        {bulkBusy && <span className="text-sm text-gray-300">Aplicando…</span>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl bg-white shadow-sm">
        <ul>
          {items.map(card)}
          {!loading && items.length === 0 && (
            <li className="px-5 py-8 text-sm text-gray-500">
              {tab === "pending"
                ? "No hay negocios esperando revisión. 👌"
                : "Ningún negocio coincide con esos filtros."}
            </li>
          )}
          {loading && (
            <li className="px-5 py-8 text-sm text-gray-400">Cargando…</li>
          )}
        </ul>
      </div>

      {/* Paginado */}
      <div className="flex shrink-0 items-center justify-between text-sm text-gray-500">
        <span>
          {from}–{to} de {total.toLocaleString("es-AR")}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={BTN.default}
            disabled={page === 0 || loading}
            onClick={() => goToPage(page - 1)}
          >
            <ChevronLeft size={16} /> Anterior
          </button>
          <span className="px-1 tabular-nums">
            {page + 1} / {lastPage + 1}
          </span>
          <button
            type="button"
            className={BTN.default}
            disabled={page >= lastPage || loading}
            onClick={() => goToPage(page + 1)}
          >
            Siguiente <ChevronRight size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
