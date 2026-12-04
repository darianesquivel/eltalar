-- Calidad de datos de los negocios (fase 4 del panel admin).
--
--  1. Posibles duplicados: nombres parecidos, mismo teléfono o misma
--     dirección con nombre parecido (lo que pasó con la importación de
--     Google de julio: Lazecki, Tantone, Talar Salud Uno).
--  2. "No son el mismo": el admin descarta un par y no vuelve a aparecer.
--  3. Fichas incompletas: sin teléfono, dirección, ubicación, horarios,
--     fotos o categoría.
--  4. verified_at: cuándo chequeaste por última vez que la ficha está bien.
--  5. find_similar_businesses: al cargar un negocio nuevo, el formulario
--     avisa si ya existe uno parecido.
--
-- Todo es SECURITY DEFINER con chequeo de is_admin(), como el resto de las
-- funciones del panel (salvo find_similar_businesses, ver abajo).
--
-- IMPORTANTE: correr ANTES de deployar el código que lo usa (o justo
-- después: sin esto, la pantalla "Calidad de datos" muestra un aviso y el
-- formulario de alta simplemente no avisa de duplicados).
--
-- Correr en el SQL Editor de Supabase. Se puede volver a correr.

create extension if not exists pg_trgm with schema extensions;
-- pg_trgm puede estar en "extensions" (default de Supabase) o en "public"
set search_path = public, extensions;

-- Helpers de normalización -------------------------------------------------
-- Minúsculas, sin tildes, sin puntuación ni palabras de relleno, espacios
-- colapsados: "Farmacia Lazecki S.R.L." y "farmacia  lazecki" quedan iguales.
create or replace function public.norm_business_name(p text)
returns text
language sql
immutable
parallel safe
as $$
  select trim(regexp_replace(
    regexp_replace(
      translate(lower(coalesce(p, '')), 'áéíóúüñ', 'aeiouun'),
      '\m(s\.?r\.?l|s\.?a|sa|srl|y|de|del|la|el|los|las)\M|[^a-z0-9 ]', ' ', 'g'
    ),
    '\s+', ' ', 'g'
  ));
$$;

-- Solo dígitos, últimos 8 (ignora 011, +54 9, 15, etc.)
create or replace function public.norm_phone(p text)
returns text
language sql
immutable
parallel safe
as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 8), '');
$$;

-- Columnas normalizadas guardadas (se recalculan solas al editar) con sus
-- índices: la búsqueda de duplicados compara cada negocio contra todos y,
-- sin índice, con ~1700 negocios tardaba decenas de segundos.
alter table public.businesses
  add column if not exists name_norm text
    generated always as (public.norm_business_name(name)) stored,
  add column if not exists address_norm text
    generated always as (public.norm_business_name(address)) stored,
  add column if not exists phone_norm text
    generated always as (public.norm_phone(phone)) stored,
  add column if not exists whatsapp_norm text
    generated always as (public.norm_phone(whatsapp)) stored;

drop index if exists public.businesses_norm_name_trgm_idx;
create index if not exists businesses_name_norm_trgm_idx
  on public.businesses using gin (name_norm gin_trgm_ops);
create index if not exists businesses_phone_norm_idx
  on public.businesses (barrio_id, phone_norm) where phone_norm is not null;
create index if not exists businesses_whatsapp_norm_idx
  on public.businesses (barrio_id, whatsapp_norm) where whatsapp_norm is not null;

-- verified_at ---------------------------------------------------------------
alter table public.businesses
  add column if not exists verified_at timestamptz;

create or replace function public.admin_mark_verified(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo admins';
  end if;
  update public.businesses set verified_at = now() where id = p_business_id;
end;
$$;
revoke all on function public.admin_mark_verified(uuid) from public;
grant execute on function public.admin_mark_verified(uuid) to authenticated;

-- Pares descartados ("no son el mismo") ------------------------------------
create table if not exists public.business_duplicate_dismissals (
  business_a uuid not null references public.businesses(id) on delete cascade,
  business_b uuid not null references public.businesses(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (business_a, business_b),
  check (business_a < business_b)
);
alter table public.business_duplicate_dismissals enable row level security;
-- Sin policies: solo se toca a través de las funciones de abajo.

create or replace function public.admin_dismiss_duplicate(p_a uuid, p_b uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo admins';
  end if;
  insert into public.business_duplicate_dismissals (business_a, business_b)
  values (least(p_a, p_b), greatest(p_a, p_b))
  on conflict do nothing;
end;
$$;
revoke all on function public.admin_dismiss_duplicate(uuid, uuid) from public;
grant execute on function public.admin_dismiss_duplicate(uuid, uuid) to authenticated;

-- Posibles duplicados -------------------------------------------------------
create or replace function public.admin_possible_duplicates(p_barrio_id uuid)
returns table (
  a_id uuid, a_name text, a_slug text, a_address text, a_phone text,
  a_status text, a_is_active boolean, a_owner boolean, a_created_at timestamptz,
  b_id uuid, b_name text, b_slug text, b_address text, b_phone text,
  b_status text, b_is_active boolean, b_owner boolean, b_created_at timestamptz,
  reason text,
  score real
)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo admins';
  end if;

  -- Umbral del operador % (similitud de trigramas) solo para esta consulta
  perform set_config('pg_trgm.similarity_threshold', '0.6', true);
  perform set_config('pg_trgm.word_similarity_threshold', '0.8', true);

  return query
  with pairs as (
    -- Nombre parecido (índice de trigramas)
    select x.id as ida, y.id as idb,
           similarity(x.name_norm, y.name_norm) as sc, 'Nombre parecido'::text as why
    from public.businesses x
    join public.businesses y
      on y.name_norm % x.name_norm and y.id > x.id
    where x.barrio_id = p_barrio_id and y.barrio_id = p_barrio_id
      and x.status <> 'rejected' and y.status <> 'rejected'
    union all
    -- Un nombre contenido en el otro ("Tantone" / "Tantone Materiales")
    select x.id, y.id, word_similarity(x.name_norm, y.name_norm),
           'Nombre contenido en otro'
    from public.businesses x
    join public.businesses y
      on x.name_norm <% y.name_norm and y.id <> x.id
    where x.barrio_id = p_barrio_id and y.barrio_id = p_barrio_id
      and x.status <> 'rejected' and y.status <> 'rejected'
      and length(x.name_norm) >= 6
    union all
    -- Misma dirección y nombre algo parecido
    select x.id, y.id, similarity(x.name_norm, y.name_norm), 'Misma dirección'
    from public.businesses x
    join public.businesses y
      on y.address_norm = x.address_norm and y.id > x.id
    where x.barrio_id = p_barrio_id and y.barrio_id = p_barrio_id
      and x.status <> 'rejected' and y.status <> 'rejected'
      and length(x.address_norm) >= 6
      and similarity(x.name_norm, y.name_norm) >= 0.25
    union all
    -- Mismo teléfono o WhatsApp
    select x.id, y.id, 1.0::real, 'Mismo teléfono'
    from public.businesses x
    join public.businesses y
      on y.id > x.id
     and (y.phone_norm in (x.phone_norm, x.whatsapp_norm)
          or y.whatsapp_norm in (x.phone_norm, x.whatsapp_norm))
    where x.barrio_id = p_barrio_id and y.barrio_id = p_barrio_id
      and x.status <> 'rejected' and y.status <> 'rejected'
  ),
  best as (
    select distinct on (lo, hi) lo as ida, hi as idb, sc, why
    from (
      select least(ida, idb) as lo, greatest(ida, idb) as hi, sc, why from pairs
    ) q
    order by lo, hi, sc desc
  )
  select
    a.id, a.name, a.slug, a.address, a.phone, a.status, coalesce(a.is_active, false), a.owner_id is not null, a.created_at,
    b.id, b.name, b.slug, b.address, b.phone, b.status, coalesce(b.is_active, false), b.owner_id is not null, b.created_at,
    p.why, p.sc
  from best p
  join public.businesses a on a.id = p.ida
  join public.businesses b on b.id = p.idb
  where not exists (
    select 1 from public.business_duplicate_dismissals d
    where d.business_a = p.ida and d.business_b = p.idb
  )
  -- Cadenas con sucursales (mismo nombre, otra dirección y otro teléfono)
  -- igual aparecen: se descartan una vez con "No son el mismo".
  order by p.sc desc, a.name
  limit 300;
end;
$$;
revoke all on function public.admin_possible_duplicates(uuid) from public;
grant execute on function public.admin_possible_duplicates(uuid) to authenticated;

-- Fichas incompletas --------------------------------------------------------
-- Solo las publicadas (lo que ve el vecino). missing = lista de faltantes.
create or replace function public.admin_incomplete_businesses(p_barrio_id uuid)
returns table (
  id uuid, name text, slug text, has_owner boolean,
  verified_at timestamptz, missing text[]
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo admins';
  end if;

  return query
  select * from (
    select b.id, b.name, b.slug, b.owner_id is not null, b.verified_at,
      array_remove(array[
        case when coalesce(b.phone, b.whatsapp) is null then 'telefono' end,
        case when b.address is null or b.address = '' then 'direccion' end,
        case when b.lat is null or b.lng is null then 'ubicacion' end,
        case when not b.by_appointment and not exists (
          select 1 from public.business_hours h where h.business_id = b.id
        ) then 'horarios' end,
        case when not exists (
          select 1 from public.business_photos f where f.business_id = b.id
        ) then 'fotos' end,
        case when not exists (
          select 1 from public.business_categories c where c.business_id = b.id
        ) then 'categoria' end
      ], null) as missing
    from public.businesses b
    where b.barrio_id = p_barrio_id
      and b.status = 'approved'
      and b.is_active = true
  ) t
  where cardinality(t.missing) > 0
  order by cardinality(t.missing) desc, t.name;
end;
$$;
revoke all on function public.admin_incomplete_businesses(uuid) from public;
grant execute on function public.admin_incomplete_businesses(uuid) to authenticated;

-- Aviso al cargar un negocio ------------------------------------------------
-- La puede llamar cualquier usuario logueado (el comerciante que carga su
-- negocio): devuelve solo datos que ya son públicos (negocios publicados).
-- El admin ve además los pendientes.
create or replace function public.find_similar_businesses(
  p_barrio_id uuid,
  p_name text,
  p_phone text default null
)
returns table (id uuid, name text, slug text, address text, has_owner boolean, is_active boolean, reason text)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_admin boolean := public.is_admin();
  v_name text := public.norm_business_name(p_name);
  v_phone text := public.norm_phone(p_phone);
begin
  if auth.uid() is null or length(v_name) < 3 then
    return;
  end if;

  return query
  select b.id, b.name, b.slug, b.address, b.owner_id is not null, coalesce(b.is_active, false),
         case when v_phone is not null and v_phone in (b.phone_norm, b.whatsapp_norm)
              then 'Mismo teléfono' else 'Nombre parecido' end
  from public.businesses b
  where b.barrio_id = p_barrio_id
    and b.status <> 'rejected'
    and (v_admin or (b.status = 'approved' and b.is_active))
    and (
      similarity(b.name_norm, v_name) >= 0.6
      or (length(v_name) >= 6 and word_similarity(v_name, b.name_norm) >= 0.8)
      or (length(b.name_norm) >= 6 and word_similarity(b.name_norm, v_name) >= 0.8)
      or (v_phone is not null and v_phone in (b.phone_norm, b.whatsapp_norm))
    )
  order by similarity(b.name_norm, v_name) desc
  limit 5;
end;
$$;
revoke all on function public.find_similar_businesses(uuid, text, text) from public;
grant execute on function public.find_similar_businesses(uuid, text, text) to authenticated;
