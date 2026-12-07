-- =========================================================
-- Migración: moneda (pesos o dólares) en compras_tarjeta
-- Ejecutar en: Supabase Dashboard -> SQL Editor -> New query
--
-- IMPORTANTE: correrla ANTES de usar la versión de la app que permite cargar
-- compras en dólares. Si no, Supabase rechaza las compras nuevas (no conoce
-- la columna) y quedan pendientes de sincronizar hasta que se corra.
-- =========================================================

alter table compras_tarjeta
  add column if not exists moneda text not null default 'ARS'
  check (moneda in ('ARS', 'USD'));

-- No hace falta backfill: las compras existentes quedan en 'ARS' (pesos) por
-- el "default" de la columna, que es como se cargaron.
