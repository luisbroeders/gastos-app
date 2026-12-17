import Dexie, { type Table } from 'dexie'
import type { Movimiento, Categoria, CompraTarjeta, TarjetaCierre, RevisionTarjeta, TarjetaAlias, OwnHolder, CounterpartyRule } from './types'

// Base local (IndexedDB) que vive en el celular/navegador. Es la fuente de
// verdad para la UI: se escribe acá primero (funciona sin conexión) y un
// proceso de sincronización aparte la mantiene alineada con Supabase.
class GastosDB extends Dexie {
  movimientos!: Table<Movimiento, string>
  categorias!: Table<Categoria, string>
  comprasTarjeta!: Table<CompraTarjeta, string>
  tarjetasCierres!: Table<TarjetaCierre, string>
  revisionesTarjeta!: Table<RevisionTarjeta, string>
  tarjetasAlias!: Table<TarjetaAlias, string>
  ownHolders!: Table<OwnHolder, string>
  counterpartyRules!: Table<CounterpartyRule, string>

  constructor() {
    super('gastos-app-db')
    this.version(1).stores({
      // índices para las consultas más comunes: por fecha, por synced, por deleted
      movimientos: 'id, fecha, synced, deleted, household_id',
    })
    this.version(2).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
    })
    this.version(3).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
      comprasTarjeta: 'id, fecha, synced, deleted, household_id',
    })
    this.version(4).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
      comprasTarjeta: 'id, fecha, synced, deleted, household_id',
      tarjetasCierres: 'id, tarjeta, synced, deleted, household_id',
    })
    this.version(5).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
      comprasTarjeta: 'id, fecha, synced, deleted, household_id',
      tarjetasCierres: 'id, tarjeta, synced, deleted, household_id',
      revisionesTarjeta: 'id, tarjeta, cierre_actual, synced, deleted, household_id',
    })
    this.version(6).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
      comprasTarjeta: 'id, fecha, synced, deleted, household_id',
      tarjetasCierres: 'id, tarjeta, synced, deleted, household_id',
      revisionesTarjeta: 'id, tarjeta, cierre_actual, synced, deleted, household_id',
      tarjetasAlias: 'id, last4, synced, deleted, household_id',
    })
    // Wallet report imports: own holders and counterparty rules.
    this.version(7).stores({
      movimientos: 'id, fecha, synced, deleted, household_id',
      categorias: 'id, nombre, synced, deleted, household_id',
      comprasTarjeta: 'id, fecha, synced, deleted, household_id',
      tarjetasCierres: 'id, tarjeta, synced, deleted, household_id',
      revisionesTarjeta: 'id, tarjeta, cierre_actual, synced, deleted, household_id',
      tarjetasAlias: 'id, last4, synced, deleted, household_id',
      ownHolders: 'id, synced, deleted, household_id',
      counterpartyRules: 'id, clave, synced, deleted, household_id',
    })
  }
}

export const db = new GastosDB()
