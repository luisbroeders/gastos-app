import { parseFechaLocal } from './cicloTarjeta'
import type { Moneda } from './types'

const ars = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' })
const usd = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD' })

export const pesos = (n: number) => ars.format(n)
export const dolares = (n: number) => usd.format(n)

/** Moneda de una compra con tarjeta (las compras viejas, sin el campo, son en pesos). */
export function monedaDe(c: { moneda?: Moneda }): Moneda {
  return c.moneda ?? 'ARS'
}

/** Formatea un importe en la moneda indicada. */
export function importe(n: number, moneda: Moneda): string {
  return moneda === 'USD' ? dolares(n) : pesos(n)
}

/** '2026-10-29' -> '29/10/2026' (siempre día/mes/año, sin depender del idioma del dispositivo). */
export function fechaCorta(iso: string): string {
  return parseFechaLocal(iso).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
