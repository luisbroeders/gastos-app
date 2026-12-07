import { supabase } from './supabaseClient'
import type { EstadoAviso, NotificacionTarjeta } from './types'

// Avisos de consumo que llegan por mail (tabla notificaciones_tarjeta). Se leen
// directo de Supabase (necesitan conexión): no se guardan en el celular. Los
// usuarios solo pueden cambiar `estado` y `compra_id` (ver migracion_avisos_gmail.sql).

/** Estados que se muestran en "Avisos por revisar". */
export const ESTADOS_A_REVISAR: EstadoAviso[] = ['sin_tarjeta', 'error', 'ignorada']

export async function avisosPorRevisar(householdId: string): Promise<NotificacionTarjeta[]> {
  const { data, error } = await supabase
    .from('notificaciones_tarjeta')
    .select('*')
    .eq('household_id', householdId)
    .in('estado', ESTADOS_A_REVISAR)
    .order('recibido_at', { ascending: false })
    .limit(200)
  if (error) throw new Error(error.message)
  return (data ?? []) as NotificacionTarjeta[]
}

/** Avisos vinculados a una compra que informan cuotas (para detectar diferencias con lo cargado). */
export async function avisosConCuotas(householdId: string): Promise<NotificacionTarjeta[]> {
  const { data, error } = await supabase
    .from('notificaciones_tarjeta')
    .select('*')
    .eq('household_id', householdId)
    .eq('estado', 'vinculada')
    .not('compra_id', 'is', null)
    .not('cuotas', 'is', null)
    .order('recibido_at', { ascending: false })
    .limit(300)
  if (error) throw new Error(error.message)
  return (data ?? []) as NotificacionTarjeta[]
}

/** Fecha/hora (ISO) del último aviso que procesó la Edge Function, o null si nunca llegó ninguno. */
export async function ultimoAvisoProcesado(householdId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('notificaciones_tarjeta')
    .select('created_at')
    .eq('household_id', householdId)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(error.message)
  return data?.[0]?.created_at ?? null
}

export async function descartarAviso(id: string): Promise<void> {
  const { error } = await supabase.from('notificaciones_tarjeta').update({ estado: 'descartada' }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** Marca el aviso como resuelto con una compra (por ejemplo, una creada a mano desde el aviso). */
export async function vincularAviso(id: string, compraId: string): Promise<void> {
  const { error } = await supabase.from('notificaciones_tarjeta').update({ estado: 'vinculada', compra_id: compraId }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** "06/12/2026 17:46" en hora de Argentina. */
export function fechaHoraCorta(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
