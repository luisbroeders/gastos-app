-- =========================================================
-- Migration: automatic import of digital-wallet movements from PDF reports
-- sent by mail (Naranja X first).
-- Run in: Supabase Dashboard -> SQL Editor -> New query
--
-- Run it BEFORE deploying the app version that ships these changes: the app
-- uploads the new movimientos columns and Supabase would reject them otherwise.
-- Safe to run more than once.
--
-- Privacy: the PDF is never stored. Only the last 4 digits of the account and
-- the parsed operations are kept (no CBU, account number, CUIL or address).
-- =========================================================

-- ---------- 1) New columns in movimientos ----------
alter table movimientos
  -- 'billetera' = created by a wallet report import
  add column if not exists origen text not null default 'manual' check (origen in ('manual', 'billetera')),
  -- true = imported without a category: shows a badge and the batch screen picks it up
  add column if not exists por_categorizar boolean not null default false,
  -- true = the user edited it: later imports never touch it
  add column if not exists editado_manual boolean not null default false,
  -- true = there were several manual movements that could be this same one
  add column if not exists posible_duplicado boolean not null default false;

-- Candidate lookup for linking (same type, exact amount, date window).
create index if not exists idx_movimientos_tipo_monto_fecha on movimientos(household_id, tipo, monto, fecha);

-- ---------- 2) Own holders: transfers to/from them are own-account transfers ----------
-- Synced by the app's generic mechanism (client id, updated_at, soft delete).
create table if not exists titulares_propios (
  id uuid primary key,
  household_id uuid not null references households(id),
  nombre text not null,
  updated_at timestamptz not null default now(),
  deleted smallint not null default 0
);
create index if not exists idx_titulares_propios_updated_at on titulares_propios(updated_at);

alter table titulares_propios enable row level security;
drop policy if exists "select titulares_propios same household" on titulares_propios;
create policy "select titulares_propios same household" on titulares_propios
  for select using (household_id = get_my_household());
drop policy if exists "insert titulares_propios same household" on titulares_propios;
create policy "insert titulares_propios same household" on titulares_propios
  for insert with check (household_id = get_my_household());
drop policy if exists "update titulares_propios same household" on titulares_propios;
create policy "update titulares_propios same household" on titulares_propios
  for update using (household_id = get_my_household());

-- ---------- 3) Counterparty rules: counterparty -> category ----------
-- Synced by the app's generic mechanism. `clave` is the normalized name
-- (lowercase words without accents, see counterpartyKey in _shared/billeteras/text.ts).
create table if not exists reglas_contraparte (
  id uuid primary key,
  household_id uuid not null references households(id),
  clave text not null,
  contraparte text not null, -- name as printed in the report
  categoria text not null,
  origen text not null default 'manual' check (origen in ('manual', 'aprendida')),
  updated_at timestamptz not null default now(),
  deleted smallint not null default 0
);
create unique index if not exists ux_reglas_contraparte_clave on reglas_contraparte(household_id, clave) where deleted = 0;
create index if not exists idx_reglas_contraparte_updated_at on reglas_contraparte(updated_at);

alter table reglas_contraparte enable row level security;
drop policy if exists "select reglas_contraparte same household" on reglas_contraparte;
create policy "select reglas_contraparte same household" on reglas_contraparte
  for select using (household_id = get_my_household());
drop policy if exists "insert reglas_contraparte same household" on reglas_contraparte;
create policy "insert reglas_contraparte same household" on reglas_contraparte
  for insert with check (household_id = get_my_household());
drop policy if exists "update reglas_contraparte same household" on reglas_contraparte;
create policy "update reglas_contraparte same household" on reglas_contraparte
  for update using (household_id = get_my_household());

-- ---------- 4) Wallet accounts: test mode / automatic loading toggle ----------
-- One row per wallet account, created by the Edge Function on the first report.
create table if not exists cuentas_billetera (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id),
  billetera text not null, -- adapter id: 'naranjax', 'mercadopago'
  cuenta_ultimos4 text not null check (cuenta_ultimos4 ~ '^[0-9]{4}$'),
  moneda text not null check (moneda in ('ARS', 'USD')),
  -- false = test mode: every import waits for a confirmation in the app
  carga_automatica boolean not null default false,
  ultimo_reporte_at timestamptz,
  ultimo_periodo text, -- 'YYYY-MM'
  updated_at timestamptz not null default now(),
  unique (household_id, billetera, cuenta_ultimos4)
);

alter table cuentas_billetera enable row level security;
drop policy if exists "select cuentas_billetera same household" on cuentas_billetera;
create policy "select cuentas_billetera same household" on cuentas_billetera
  for select using (household_id = get_my_household());
drop policy if exists "update cuentas_billetera same household" on cuentas_billetera;
create policy "update cuentas_billetera same household" on cuentas_billetera
  for update using (household_id = get_my_household());
grant select on cuentas_billetera to authenticated;
grant update (carga_automatica, updated_at) on cuentas_billetera to authenticated;

-- ---------- 5) Imports: one row per processed PDF ----------
create table if not exists importaciones_billetera (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id),
  billetera text, -- null if the PDF could not be identified
  origen text not null check (origen in ('email', 'manual')),
  gmail_message_id text,
  adjunto_indice integer,
  asunto text,
  nombre_archivo text,
  recibido_at timestamptz,
  pdf_sha256 text not null, -- the PDF itself is never stored
  periodo text, -- 'YYYY-MM'
  -- en_prueba: parsed, waiting for confirmation; aplicada: movements loaded;
  -- descartada: the user rejected it; error: invalid or unknown PDF
  estado text not null check (estado in ('en_prueba', 'aplicada', 'descartada', 'error')),
  error text,
  resumen jsonb, -- counts per decision, totals checked
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ux_importaciones_billetera_sha on importaciones_billetera(household_id, pdf_sha256);
create unique index if not exists ux_importaciones_billetera_mail on importaciones_billetera(household_id, gmail_message_id, adjunto_indice)
  where gmail_message_id is not null;
create index if not exists idx_importaciones_billetera_created on importaciones_billetera(household_id, created_at desc);

alter table importaciones_billetera enable row level security;
drop policy if exists "select importaciones_billetera same household" on importaciones_billetera;
create policy "select importaciones_billetera same household" on importaciones_billetera
  for select using (household_id = get_my_household());
grant select on importaciones_billetera to authenticated;

-- ---------- 6) Operations: one row per report operation ----------
create table if not exists operaciones_billetera (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id),
  importacion_id uuid not null references importaciones_billetera(id),
  billetera text not null,
  cuenta_ultimos4 text not null check (cuenta_ultimos4 ~ '^[0-9]{4}$'),
  moneda text not null check (moneda in ('ARS', 'USD')),
  nro_operacion text not null,
  fecha date not null,
  descripcion text not null,
  contraparte text,
  tipo_operacion text not null check (tipo_operacion in ('yield', 'qr_payment', 'transfer_out', 'transfer_in', 'other')),
  sentido text not null check (sentido in ('in', 'out')),
  monto numeric not null check (monto > 0),
  decision text not null check (decision in ('cargada', 'vinculada', 'propia', 'ignorada', 'revisar')),
  -- pendiente: proposal of an import in test mode; aplicada: decision carried out
  estado text not null check (estado in ('pendiente', 'aplicada')),
  movimiento_id uuid references movimientos(id),
  motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, billetera, cuenta_ultimos4, nro_operacion)
);
create index if not exists idx_operaciones_billetera_import on operaciones_billetera(importacion_id);
create index if not exists idx_operaciones_billetera_mov on operaciones_billetera(movimiento_id);
create index if not exists idx_operaciones_billetera_yield on operaciones_billetera(household_id, billetera, cuenta_ultimos4, tipo_operacion, fecha);

alter table operaciones_billetera enable row level security;
drop policy if exists "select operaciones_billetera same household" on operaciones_billetera;
create policy "select operaciones_billetera same household" on operaciones_billetera
  for select using (household_id = get_my_household());
grant select on operaciones_billetera to authenticated;

-- Writes to cuentas (except the toggle), importaciones and operaciones are done
-- only by the Edge Function with the service role.

-- ---------- 7) Seed: own holders (confirmed by the household) ----------
insert into titulares_propios (id, household_id, nombre)
select gen_random_uuid(), h.id, n.nombre
from households h
cross join (values ('Luis Manuel Broeders'), ('María Eugenia Altamirano')) as n(nombre)
where not exists (
  select 1 from titulares_propios t where t.household_id = h.id and t.nombre = n.nombre and t.deleted = 0
);
