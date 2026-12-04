import { useState } from "react";
import { supabaseBrowser } from "../../lib/supabase/browser";
import AddressAutocomplete from "./AddressAutocomplete";
import type { Category } from "../../lib/repositories/business.repository";

type BusinessFormData = {
  id?: string;
  name: string;
  description: string | null;
  address: string | null;
  phone: string | null;
  whatsapp: string | null;
  instagram: string | null;
  website: string | null;
  services?: string | null;
  lat?: number | null;
  lng?: number | null;
};

type Props = {
  categories: Category[];
  /** Barrio al que pertenece el negocio (multi-barrio). Requerido en alta. */
  barrioId?: string;
  /** Si viene, es edición; si no, alta. */
  business?: BusinessFormData;
  /** IDs de categorías ya asignadas (en edición). */
  selectedCategoryIds?: string[];
  /** Habilita la carga administrativa (negocio sin dueño, reclamable). */
  isAdmin?: boolean;
  /** El plan Destacado desbloquea la lista de servicios y precios. */
  isFeatured?: boolean;
  /** Nombre del barrio: el portal solo acepta negocios de adentro. */
  barrioName?: string;
};

const slugify = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // saca tildes
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const inputClass = "field";

export default function BusinessForm({
  categories,
  barrioId,
  business,
  selectedCategoryIds = [],
  isAdmin = false,
  isFeatured = false,
  barrioName = "el barrio",
}: Props) {
  const isEdit = Boolean(business?.id);
  const [adminNoOwner, setAdminNoOwner] = useState(isAdmin);

  const [form, setForm] = useState<BusinessFormData>({
    name: business?.name ?? "",
    description: business?.description ?? "",
    address: business?.address ?? "",
    phone: business?.phone ?? "",
    whatsapp: business?.whatsapp ?? "",
    instagram: business?.instagram ?? "",
    website: business?.website ?? "",
    services: business?.services ?? "",
    lat: business?.lat ?? null,
    lng: business?.lng ?? null,
  });
  const [selectedCats, setSelectedCats] =
    useState<string[]>(selectedCategoryIds);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Aviso de posible duplicado (solo en alta): antes de crear se buscan
  // negocios parecidos; si hay, se muestran y hay que confirmar.
  type Similar = {
    id: string;
    name: string;
    slug: string;
    address: string | null;
    has_owner: boolean;
    is_active: boolean;
    reason: string;
  };
  const [similar, setSimilar] = useState<Similar[]>([]);
  const [dupConfirmed, setDupConfirmed] = useState(false);
  const [saved, setSaved] = useState(false);

  const set = (field: keyof BusinessFormData) => (e: any) => {
    const value = e.target.value;
    // Update funcional: evita pisar cambios con un closure viejo de `form`
    setForm((f) => ({ ...f, [field]: value }));
    setSaved(false);
    // Si cambia el nombre o el teléfono, hay que volver a chequear duplicados
    if (field === "name" || field === "phone" || field === "whatsapp") {
      setDupConfirmed(false);
      setSimilar([]);
    }
  };

  const toggleCat = (id: string) => {
    setSelectedCats((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
    setSaved(false);
  };

  const syncCategories = async (businessId: string) => {
    const { error: delError } = await supabaseBrowser
      .from("business_categories")
      .delete()
      .eq("business_id", businessId);
    if (delError) throw delError;

    if (selectedCats.length > 0) {
      const { error: insError } = await supabaseBrowser
        .from("business_categories")
        .insert(
          selectedCats.map((category_id) => ({
            business_id: businessId,
            category_id,
          })),
        );
      if (insError) throw insError;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      if (!form.name.trim()) throw new Error("El nombre es obligatorio");

      // Solo negocios del barrio: la dirección tiene que salir de la lista
      // (el servidor solo sugiere direcciones de adentro y devuelve las
      // coordenadas). Al editar, solo si se cambió la dirección. El admin
      // puede cargar igual (casos raros: la calle no figura en el mapa).
      const addressChanged =
        !isEdit || (form.address ?? "") !== (business?.address ?? "");
      if (
        !isAdmin &&
        addressChanged &&
        (!form.address?.trim() || form.lat == null || form.lng == null)
      ) {
        throw new Error(
          `Elegí la dirección de la lista de sugerencias. Solo se aceptan negocios ubicados en ${barrioName}.`,
        );
      }

      const payload = {
        name: form.name.trim(),
        description: form.description || null,
        address: form.address || null,
        phone: form.phone || null,
        whatsapp: form.whatsapp || null,
        instagram: form.instagram || null,
        website: form.website || null,
        services: form.services || null,
        // Del autocompletado de dirección: con esto aparece en el mapa
        lat: form.lat ?? null,
        lng: form.lng ?? null,
      };

      if (isEdit) {
        const { error: updateError } = await supabaseBrowser
          .from("businesses")
          .update(payload)
          .eq("id", business!.id!);
        if (updateError) throw updateError;

        await syncCategories(business!.id!);
        setSaved(true);
      } else {
        const {
          data: { user },
        } = await supabaseBrowser.auth.getUser();
        if (!user) throw new Error("Sesión expirada, volvé a ingresar");
        if (!barrioId) throw new Error("Falta el barrio del negocio");

        if (!dupConfirmed) {
          // Si la función todavía no existe en la base, se sigue sin avisar
          const { data: found } = await supabaseBrowser.rpc(
            "find_similar_businesses",
            {
              p_barrio_id: barrioId,
              p_name: payload.name,
              p_phone: payload.phone ?? payload.whatsapp,
            },
          );
          if (found && found.length > 0) {
            setSimilar(found as Similar[]);
            setSaving(false);
            return;
          }
        }

        let slug = slugify(form.name);

        // Reintento con sufijo si el slug ya existe
        for (let attempt = 0; attempt < 3; attempt++) {
          const { data, error: insertError } = await supabaseBrowser
            .from("businesses")
            .insert({
              ...payload,
              barrio_id: barrioId,
              slug,
              // Carga administrativa: sin dueño, el comerciante lo reclama después
              owner_id: isAdmin && adminNoOwner ? null : user.id,
            })
            .select("id")
            .single();

          if (!insertError && data) {
            await syncCategories(data.id);
            window.location.href = `/app/negocios/${data.id}?creado=1`;
            return;
          }

          if (insertError?.code === "23505") {
            slug = `${slugify(form.name)}-${Math.random().toString(36).slice(2, 6)}`;
            continue;
          }

          throw insertError;
        }
        throw new Error("No pudimos generar una URL única, probá otro nombre");
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message ?? "Error guardando los datos");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {isAdmin && !isEdit && (
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm">
          <input
            type="checkbox"
            checked={adminNoOwner}
            onChange={(e) => setAdminNoOwner(e.target.checked)}
            className="h-4 w-4"
          />
          <span>
            <strong>Carga administrativa</strong> — el negocio queda sin dueño y
            el comerciante puede reclamarlo desde su ficha.
          </span>
        </label>
      )}

      <div>
        <label className="mb-1 block text-sm font-semibold">
          Nombre del negocio *
        </label>
        <input
          required
          value={form.name}
          onChange={set("name")}
          placeholder="Ej: Panadería La Espiga"
          className={inputClass}
        />
      </div>

      <div>
        <label className="mb-1 block text-sm font-semibold">Descripción</label>
        <textarea
          rows={4}
          value={form.description ?? ""}
          onChange={set("description")}
          placeholder="Contale a tus vecinos qué ofrecés…"
          className={`${inputClass} resize-none`}
        />
      </div>

      {isEdit && (
        <div>
          <label className="mb-1 block text-sm font-semibold">
            Servicios y precios{" "}
            {!isFeatured && (
              <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                ⭐ Destacado
              </span>
            )}
          </label>
          {isFeatured ? (
            <>
              <textarea
                rows={5}
                value={form.services ?? ""}
                onChange={set("services")}
                placeholder={
                  "Uno por línea, ej:\nCorte de pelo — $8.000\nColor — desde $25.000"
                }
                className={`${inputClass} resize-none`}
              />
              <p className="mt-1 text-xs text-gray-400">
                Se muestran como lista en tu ficha. Un servicio por línea.
              </p>
            </>
          ) : (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              Con el <strong>plan Destacado</strong> podés publicar tu lista de
              servicios y precios en la ficha.
            </p>
          )}
        </div>
      )}

      <div>
        <label className="mb-1 block text-sm font-semibold">Rubros</label>
        <div className="flex flex-wrap gap-2">
          {categories.map((cat) => (
            <button
              type="button"
              key={cat.id}
              onClick={() => toggleCat(cat.id)}
              className={`rounded-full border px-4 py-1.5 text-sm transition ${
                selectedCats.includes(cat.id)
                  ? "border-primary bg-primary text-white"
                  : "border-gray-200 bg-white text-gray-600 hover:border-primary/50"
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-semibold">Dirección</label>
          <AddressAutocomplete
            barrioName={barrioName}
            value={form.address ?? ""}
            onChange={(address) => {
              // Tipeo manual: la dirección cambió, las coordenadas viejas no valen
              setForm((f) => ({ ...f, address, lat: null, lng: null }));
              setSaved(false);
            }}
            onSelect={(address, lat, lng) => {
              setForm((f) => ({ ...f, address, lat, lng }));
              setSaved(false);
            }}
          />
          <p className="mt-1 text-xs text-gray-500">
            Solo negocios de {barrioName}. Elegí tu dirección de la lista y tu
            negocio aparece en el mapa.
            {isAdmin &&
              " (Como admin podés cargar una dirección escrita a mano.)"}
          </p>
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold">Teléfono</label>
          <input
            value={form.phone ?? ""}
            onChange={set("phone")}
            placeholder="011 4740-0000"
            className={inputClass}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold">
            WhatsApp (con 549 adelante)
          </label>
          <input
            value={form.whatsapp ?? ""}
            onChange={set("whatsapp")}
            placeholder="5491122334455"
            className={inputClass}
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold">Instagram</label>
          <input
            value={form.instagram ?? ""}
            onChange={set("instagram")}
            placeholder="Tu usuario (ej: @tunegocio) o el link"
            className={inputClass}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-sm font-semibold">Sitio web</label>
          <input
            value={form.website ?? ""}
            onChange={set("website")}
            placeholder="https://…"
            className={inputClass}
          />
        </div>
      </div>

      {similar.length > 0 && !dupConfirmed && (
        <div
          role="alert"
          className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4"
        >
          <p className="font-semibold text-amber-800">
            Ojo: ya hay{" "}
            {similar.length === 1
              ? "un negocio parecido"
              : "negocios parecidos"}{" "}
            cargado
            {similar.length === 1 ? "" : "s"}
          </p>
          <ul className="space-y-2">
            {similar.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-sm"
              >
                <span>
                  <strong>{b.name}</strong>
                  {b.address && ` · ${b.address}`}
                  <span className="text-gray-500">
                    {" "}
                    · {b.reason.toLowerCase()}
                  </span>
                </span>
                <span className="flex flex-wrap gap-3 font-semibold text-primary">
                  {b.is_active && (
                    <a
                      href={`/negocios/${b.slug}`}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      Ver ficha
                    </a>
                  )}
                  {isAdmin ? (
                    <a
                      href={`/app/negocios/${b.id}`}
                      className="hover:underline"
                    >
                      Editar ese
                    </a>
                  ) : (
                    !b.has_owner && (
                      <a
                        href={`/app/reclamar/${b.id}`}
                        className="hover:underline"
                      >
                        ¿Es tuyo? Reclamalo
                      </a>
                    )
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-amber-800">
            Si es el mismo negocio, no lo cargues de nuevo
            {isAdmin
              ? ": editá el que ya existe."
              : ": reclamalo para poder editarlo."}{" "}
            Si es otro, seguí.
          </p>
          <button
            type="button"
            onClick={() => setDupConfirmed(true)}
            className="rounded-xl border border-amber-300 bg-white px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100"
          >
            Es otro negocio, quiero cargarlo igual
          </button>
        </div>
      )}

      {error && (
        <p className="rounded-xl bg-red-50 p-3 text-sm text-red-600">{error}</p>
      )}
      {saved && (
        <p className="rounded-xl bg-green-50 p-3 text-sm text-green-700">
          ✓ Cambios guardados
        </p>
      )}

      <button
        type="submit"
        disabled={saving}
        className="w-full rounded-xl bg-primary px-6 py-3 font-semibold text-white transition hover:bg-green-700 disabled:opacity-60 sm:w-auto"
      >
        {saving ? "Guardando…" : isEdit ? "Guardar cambios" : "Crear negocio"}
      </button>
    </form>
  );
}
