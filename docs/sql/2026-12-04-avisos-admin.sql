-- Avisos inmediatos al admin: cuando un comerciante da de alta un negocio o
-- alguien reclama uno, la base le avisa al sitio (POST a
-- /api/webhooks/admin-notify) y el sitio te manda un mail.
--
-- Por qué en la base: el alta (BusinessForm) y el reclamo (ClaimForm) se
-- insertan directo desde el navegador a Supabase, no pasan por Astro.
--
-- Usa pg_net (HTTP asíncrono: el insert del vecino no espera al mail ni
-- falla si el sitio no responde) y el Vault de Supabase para no dejar el
-- secreto escrito en el código de la función.
--
-- ANTES de correr esto:
--   1. Generá un secreto largo (ej: `openssl rand -hex 32`).
--   2. Cargalo en Vercel como ADMIN_NOTIFY_SECRET (+ RESEND_API_KEY) y
--      deployá el código que trae /api/webhooks/admin-notify.
--   3. Reemplazá abajo <SECRETO> por ese mismo valor.
--
-- Correr en el SQL Editor de Supabase. Se puede volver a correr sin romper
-- nada (si los secretos ya existen, se actualizan).

create extension if not exists pg_net;

-- 1) Secretos en el Vault ---------------------------------------------------
do $$
declare
  v_url    text := 'https://eltalar.com.ar/api/webhooks/admin-notify';
  v_secret text := '<SECRETO>';
  v_id     uuid;
begin
  -- El secreto de openssl son 64 caracteres hexadecimales
  if v_secret !~ '^[0-9a-f]{32,}$' then
    raise exception 'Poné el valor de ADMIN_NOTIFY_SECRET en v_secret';
  end if;

  select id into v_id from vault.secrets where name = 'admin_notify_url';
  if v_id is null then
    perform vault.create_secret(v_url, 'admin_notify_url', 'Endpoint de avisos al admin');
  else
    perform vault.update_secret(v_id, v_url);
  end if;

  select id into v_id from vault.secrets where name = 'admin_notify_secret';
  if v_id is null then
    perform vault.create_secret(v_secret, 'admin_notify_secret', 'Bearer de /api/webhooks/admin-notify');
  else
    perform vault.update_secret(v_id, v_secret);
  end if;
end $$;

-- 2) Función que hace el POST ----------------------------------------------
-- Nunca rompe el insert: si algo falla (Vault vacío, pg_net caído), deja un
-- warning en los logs y el negocio/reclamo se guarda igual. Para eso está
-- también el resumen diario (cron /api/cron/resumen-admin) como red.
create or replace function public.notify_admin(p_type text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url    text;
  v_secret text;
begin
  select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'admin_notify_url';
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'admin_notify_secret';

  if v_url is null or v_secret is null then
    raise warning 'notify_admin: faltan secretos en el Vault';
    return;
  end if;

  perform net.http_post(
    url     := v_url,
    body    := jsonb_build_object('type', p_type, 'id', p_id),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'notify_admin falló: %', sqlerrm;
end;
$$;

-- Nadie la llama desde la API: solo los triggers
revoke all on function public.notify_admin(text, uuid) from public, anon, authenticated;

-- 3) Triggers --------------------------------------------------------------
create or replace function public.trg_notify_new_business()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Lo que carga el propio admin no necesita aviso
  if new.status = 'pending' and not public.is_admin() then
    perform public.notify_admin('business', new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists notify_new_business on public.businesses;
create trigger notify_new_business
  after insert on public.businesses
  for each row execute function public.trg_notify_new_business();

create or replace function public.trg_notify_new_claim()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'pending' then
    perform public.notify_admin('claim', new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists notify_new_claim on public.business_claims;
create trigger notify_new_claim
  after insert on public.business_claims
  for each row execute function public.trg_notify_new_claim();

-- Para probar sin cargar nada (te tiene que llegar un mail):
--   select public.notify_admin('business', (select id from public.businesses limit 1));
-- Ver qué respondió el sitio:
--   select status_code, content from net._http_response order by created desc limit 5;
