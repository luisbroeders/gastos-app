-- =========================================================
-- Migración: carga automática de compras con tarjeta desde los avisos de Gmail
-- Ejecutar en: Supabase Dashboard -> SQL Editor -> New query
--
-- Requiere haber corrido antes migracion_moneda_compras.sql (columna `moneda`).
-- Correrla ANTES de desplegar la versión de la app que trae estos cambios: la
-- app sube estos campos nuevos y Supabase rechazaría las compras si no existen.
-- Se puede correr más de una vez sin problema.
-- =========================================================

-- ---------- 1) Columnas nuevas en compras_tarjeta ----------
alter table compras_tarjeta
  add column if not exists origen text not null default 'manual' check (origen in ('manual', 'email')),
  -- false = la compra vino de un aviso que no informa cuotas (BBVA) y nadie las confirmó todavía
  add column if not exists cuotas_confirmadas boolean not null default true,
  -- true = el usuario la editó: los avisos posteriores no la modifican
  add column if not exists editado_manual boolean not null default false,
  add column if not exists tarjeta_last4 text null check (tarjeta_last4 ~ '^[0-9]{4}$'),
  -- marca heredada: la Edge Function ya no la pone (los avisos se vinculan por 2 de 3)
  add column if not exists posible_duplicado boolean not null default false;

-- Para buscar candidatas por fecha (ventana de ±3 días) al unificar avisos.
create index if not exists idx_compras_tarjeta_fecha_monto on compras_tarjeta(household_id, fecha, monto);
create index if not exists idx_compras_tarjeta_last4 on compras_tarjeta(household_id, tarjeta_last4);

-- ---------- 2) Alias de tarjeta: últimos 4 dígitos -> tarjeta de la app ----------
-- Se sincroniza con el mecanismo genérico de la app (id del cliente, updated_at, borrado lógico).
create table if not exists tarjetas_alias (
  id uuid primary key,
  household_id uuid not null references households(id),
  last4 text not null check (last4 ~ '^[0-9]{4}$'),
  tarjeta text not null, -- uno de los valores de TARJETAS en src/categories.ts
  updated_at timestamptz not null default now(),
  deleted smallint not null default 0
);

-- Un solo alias activo por terminación (la app reutiliza el id si se vuelve a crear).
create unique index if not exists ux_tarjetas_alias_last4 on tarjetas_alias(household_id, last4) where deleted = 0;
create index if not exists idx_tarjetas_alias_updated_at on tarjetas_alias(updated_at);

alter table tarjetas_alias enable row level security;

drop policy if exists "select tarjetas_alias same household" on tarjetas_alias;
create policy "select tarjetas_alias same household" on tarjetas_alias
  for select using (household_id = get_my_household());
drop policy if exists "insert tarjetas_alias same household" on tarjetas_alias;
create policy "insert tarjetas_alias same household" on tarjetas_alias
  for insert with check (household_id = get_my_household());
drop policy if exists "update tarjetas_alias same household" on tarjetas_alias;
create policy "update tarjetas_alias same household" on tarjetas_alias
  for update using (household_id = get_my_household());

-- ---------- 3) Avisos recibidos: una fila por mail ----------
create table if not exists notificaciones_tarjeta (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id),
  gmail_message_id text not null,
  fuente text not null check (fuente in ('bbva', 'prisma')),
  recibido_at timestamptz,
  tipo_aviso text not null check (tipo_aviso in ('consumo', 'debito_automatico', 'otro')),
  tarjeta_last4 text,
  marca text,
  titular text,
  comercio_raw text,
  fecha date, -- del cuerpo del mail (hora local)
  hora time,
  moneda text check (moneda in ('ARS', 'USD')),
  monto numeric(14,2),
  cuotas integer, -- null = el aviso no informa cuotas
  -- descartada = el usuario lo sacó de "Avisos por revisar"
  estado text not null check (estado in ('vinculada', 'sin_tarjeta', 'ignorada', 'error', 'descartada')),
  error text,
  -- Sin foreign key a propósito: la Edge Function registra primero el aviso
  -- (para reservar el message_id) y después crea la compra.
  compra_id uuid,
  texto_plano text, -- para depurar
  created_at timestamptz not null default now(),
  -- Fuente de verdad de la idempotencia: el mismo mail nunca se procesa dos veces.
  unique (household_id, gmail_message_id)
);

create index if not exists idx_notificaciones_tarjeta_compra on notificaciones_tarjeta(compra_id);
create index if not exists idx_notificaciones_tarjeta_estado on notificaciones_tarjeta(household_id, estado);
create index if not exists idx_notificaciones_tarjeta_clave on notificaciones_tarjeta(household_id, tarjeta_last4, fecha, monto);

alter table notificaciones_tarjeta enable row level security;

-- Los usuarios ven los avisos de su household...
drop policy if exists "select notificaciones_tarjeta same household" on notificaciones_tarjeta;
create policy "select notificaciones_tarjeta same household" on notificaciones_tarjeta
  for select using (household_id = get_my_household());

-- ...y desde "Avisos por revisar" solo pueden cambiar el estado y la compra vinculada
-- (descartar, o vincular el aviso a una compra creada a mano). Los datos del mail
-- y los inserts quedan reservados a la Edge Function (service role, que saltea RLS).
drop policy if exists "update notificaciones_tarjeta same household" on notificaciones_tarjeta;
create policy "update notificaciones_tarjeta same household" on notificaciones_tarjeta
  for update using (household_id = get_my_household()) with check (household_id = get_my_household());

revoke insert, update, delete on notificaciones_tarjeta from anon, authenticated;
grant select on notificaciones_tarjeta to authenticated;
grant update (estado, compra_id) on notificaciones_tarjeta to authenticated;

-- ---------- 4) Al asignar un alias, completar retroactivamente ----------
-- Las compras con esos últimos 4 que habían quedado sin tarjeta la reciben (con
-- updated_at nuevo, así llegan a los celulares por el sync), y sus avisos dejan
-- de figurar como "sin tarjeta". Nunca se pisa una tarjeta ya cargada.
create or replace function aplicar_alias_tarjeta()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.deleted = 0 then
    update compras_tarjeta
       set tarjeta = new.tarjeta, updated_at = now()
     where household_id = new.household_id
       and tarjeta_last4 = new.last4
       and (tarjeta is null or tarjeta = '')
       and deleted = 0;

    update notificaciones_tarjeta
       set estado = 'vinculada'
     where household_id = new.household_id
       and tarjeta_last4 = new.last4
       and estado = 'sin_tarjeta';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_aplicar_alias_tarjeta on tarjetas_alias;
create trigger trg_aplicar_alias_tarjeta
  after insert or update on tarjetas_alias
  for each row execute function aplicar_alias_tarjeta();

-- ---------- 5) Semilla de alias (confirmada) ----------
-- 7942 y 7934 -> Visa BBVA (adicionales; el aviso de Prisma trae el código de banco 017 = BBVA)
-- 9864 -> Mastercard BBVA
-- Solo se carga si hay un único household (el caso de esta app) y si esa terminación no tiene alias.
insert into tarjetas_alias (id, household_id, last4, tarjeta)
select gen_random_uuid(), h.id, v.last4, v.tarjeta
  from households h
 cross join (values ('7942', 'Visa BBVA'), ('7934', 'Visa BBVA'), ('9864', 'Mastercard BBVA')) as v(last4, tarjeta)
 where (select count(*) from households) = 1
   and not exists (
     select 1 from tarjetas_alias a where a.household_id = h.id and a.last4 = v.last4 and a.deleted = 0
   );
