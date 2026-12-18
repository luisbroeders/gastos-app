-- ---------------------------------------------------------------------------
-- Card notices: BNA Mastercard notices (alertas@misconsultas.com.ar) as a new
-- source. Run in the SQL Editor before deploying the ingest-tarjeta-email
-- function that parses them.
-- ---------------------------------------------------------------------------

alter table notificaciones_tarjeta drop constraint if exists notificaciones_tarjeta_fuente_check;
alter table notificaciones_tarjeta
  add constraint notificaciones_tarjeta_fuente_check check (fuente in ('bbva', 'prisma', 'bna'));
