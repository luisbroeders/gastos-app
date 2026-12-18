-- ---------------------------------------------------------------------------
-- Wallet accounts: holder name, used in the monthly yield movement
-- ("Rendimientos Naranja X - Luis"). Run in the SQL Editor before deploying
-- the ingest-tarjeta-email function that uses it.
--
-- The Edge Function fills it from the report header (first name) on the next
-- report, or the user sets it in the Dashboard. It is written only by the
-- function (service role), so no grant is needed for the app.
-- ---------------------------------------------------------------------------

alter table cuentas_billetera add column if not exists titular text;
