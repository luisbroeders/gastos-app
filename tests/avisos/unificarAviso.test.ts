import { beforeEach, describe, expect, it } from 'vitest'
import {
  procesarMensaje,
  StoreEnMemoria,
  type CompraEnMemoria,
  type Contexto,
  type MensajeEntrante,
} from '../../supabase/functions/_shared/unificarAviso'
import { calcularValorCuota } from '../../src/cicloTarjeta'
import { MAIL } from './fixtures'

const HOUSEHOLD = 'h-1'

let store: StoreEnMemoria
let ctx: Contexto

beforeEach(() => {
  store = new StoreEnMemoria()
  // Alias sembrados (confirmados): 7942 y 7934 -> Visa BBVA, 9864 -> Mastercard BBVA.
  store.alias.set('7942', 'Visa BBVA')
  store.alias.set('7934', 'Visa BBVA')
  store.alias.set('9864', 'Mastercard BBVA')
  let n = 0
  ctx = { householdId: HOUSEHOLD, ahoraIso: '2026-12-06T21:00:00.000Z', nuevoId: () => `id-${++n}` }
})

const procesar = (msg: MensajeEntrante) => procesarMensaje(store, msg, ctx)
const activas = () => store.compras.filter((c) => c.deleted === 0)

/** Aviso BBVA #1 con otros datos (comercio, fecha dd/mm/yyyy, monto con formato argentino). */
function bbvaCon(id: string, d: { comercio?: string; fecha?: string; monto?: string }): MensajeEntrante {
  let html = MAIL.bbva1.html
  if (d.comercio) html = html.replace('MERPAGO*MERCADOLIB', d.comercio)
  if (d.fecha) html = html.replace('06/12/2026', d.fecha)
  if (d.monto) html = html.replace('ARS 59.000,00', `ARS ${d.monto}`)
  return { ...MAIL.bbva1, message_id: id, html }
}

/** Aviso Prisma #2 con otro monto. */
function prismaCon(id: string, d: { monto?: string }): MensajeEntrante {
  let html = MAIL.prisma2.html
  if (d.monto) html = html.replace('59.000,00 en 3 cuotas', `${d.monto} en 3 cuotas`)
  return { ...MAIL.prisma2, message_id: id, html }
}

function compraManual(datos: Partial<CompraEnMemoria>): CompraEnMemoria {
  return {
    id: 'manual-1',
    household_id: HOUSEHOLD,
    fecha: '2026-12-06',
    descripcion: 'Mercado Libre',
    monto: 59000,
    moneda: 'ARS',
    tarjeta: 'Visa BBVA',
    cuotas: 1,
    tasa: 0,
    created_by: 'usuario',
    created_by_nombre: 'Luis',
    updated_at: '2026-12-06T18:00:00.000Z',
    deleted: 0,
    origen: 'manual',
    cuotas_confirmadas: true,
    editado_manual: false,
    tarjeta_last4: null,
    posible_duplicado: false,
    ...datos,
  }
}

describe('suscripciones (débitos automáticos) en avisos de BBVA', () => {
  it.each(['Spotify P4AB9FAC94', 'GOOGLE *YouTubePre', 'MICROSOFT*XBOX GAM', 'NETFLIX.COM', 'ANTHROPIC* CLAUDE'])(
    '%s -> 1 cuota confirmada',
    async (comercio) => {
      await procesar(bbvaCon('sub', { comercio }))
      expect(activas()).toHaveLength(1)
      expect(activas()[0]).toMatchObject({ descripcion: comercio, cuotas: 1, cuotas_confirmadas: true })
    }
  )

  it('un comercio que no es suscripción sigue con las cuotas sin confirmar', async () => {
    await procesar(bbvaCon('no-sub', { comercio: 'DISCO SM 004' }))
    expect(activas()[0]).toMatchObject({ cuotas: 1, cuotas_confirmadas: false })
  })
})

describe('criterios de aceptación', () => {
  it('1. BBVA (#1) y después Prisma (#2) -> una compra en 3 cuotas confirmadas con el comercio completo', async () => {
    await procesar(MAIL.bbva1)
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toMatchObject({ cuotas: 1, cuotas_confirmadas: false, descripcion: 'MERPAGO*MERCADOLIB' })

    await procesar(MAIL.prisma2)
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toMatchObject({
      tarjeta: 'Visa BBVA',
      monto: 59000,
      moneda: 'ARS',
      cuotas: 3,
      cuotas_confirmadas: true,
      descripcion: 'MERPAGO*MERCADOLIBRE',
      origen: 'email',
    })
    expect(store.notificaciones.map((n) => n.compra_id)).toEqual([activas()[0].id, activas()[0].id])
  })

  it('2. Prisma (#2) y después BBVA (#1) -> el mismo resultado final', async () => {
    await procesar(MAIL.prisma2)
    await procesar(MAIL.bbva1)
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toMatchObject({
      tarjeta: 'Visa BBVA',
      cuotas: 3,
      cuotas_confirmadas: true,
      descripcion: 'MERPAGO*MERCADOLIBRE',
    })
    expect(store.notificaciones.every((n) => n.estado === 'vinculada')).toBe(true)
  })

  it('3. BBVA (#3) solo -> Mastercard BBVA, $94.000, 1 cuota sin confirmar', async () => {
    await procesar(MAIL.bbva3)
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toMatchObject({
      tarjeta: 'Mastercard BBVA',
      monto: 94000,
      moneda: 'ARS',
      cuotas: 1,
      cuotas_confirmadas: false,
      fecha: '2026-12-05',
    })
  })

  it('4. Prisma débito automático en dólares (#4) -> compra en USD igual a una cargada a mano', async () => {
    await procesar(MAIL.prisma4)
    expect(activas()).toHaveLength(1)
    const c = activas()[0]
    // Misma representación que la carga manual en dólares: moneda 'USD', monto en dólares, 1 pago, sin tasa.
    expect(c).toMatchObject({ tarjeta: 'Visa BBVA', moneda: 'USD', monto: 3.19, cuotas: 1, tasa: 0, cuotas_confirmadas: true })
    // Entra a los acumulados igual que una manual: el valor de la cuota es el monto en dólares.
    expect(calcularValorCuota(c.monto, c.cuotas, c.tasa)).toBe(3.19)
    const manual = compraManual({ moneda: 'USD', monto: 3.19 })
    for (const campo of Object.keys(manual)) expect(c).toHaveProperty(campo)
  })

  it('5. reenviar cualquier mail no cambia nada', async () => {
    for (const m of [MAIL.bbva1, MAIL.prisma2, MAIL.bbva3, MAIL.prisma4]) await procesar(m)
    const antes = JSON.stringify({ compras: store.compras, notificaciones: store.notificaciones })
    for (const m of [MAIL.prisma4, MAIL.bbva3, MAIL.prisma2, MAIL.bbva1]) {
      const r = await procesar(m)
      expect(r.accion.tipo).toBe('ya_procesado')
    }
    expect(JSON.stringify({ compras: store.compras, notificaciones: store.notificaciones })).toBe(antes)
    expect(activas()).toHaveLength(3)
  })

  it('6. dos avisos BBVA distintos con la misma clave -> dos compras (y Prisma se aparea con una sola)', async () => {
    await procesar(MAIL.bbva1)
    await procesar({ ...MAIL.bbva1, message_id: 'bbva-1-bis', date_iso: '2026-12-06T21:10:00.000Z' })
    expect(activas()).toHaveLength(2)

    await procesar(MAIL.prisma2) // 17:46: desempata por hora con el primero (17:46), no con el segundo (18:10)
    expect(activas()).toHaveLength(2)
    expect(activas().map((c) => c.cuotas).sort()).toEqual([1, 3])
    const primera = store.notificaciones.find((n) => n.gmail_message_id === 'bbva-1')!.compra_id
    expect(activas().find((c) => c.id === primera)!.cuotas).toBe(3)
  })

  it('6b. dos avisos Prisma con la misma clave tampoco se fusionan', async () => {
    await procesar(MAIL.prisma2)
    await procesar({ ...MAIL.prisma2, message_id: 'prisma-2-bis' })
    expect(activas()).toHaveLength(2)
  })

  it('7. compra manual preexistente con misma tarjeta, fecha y monto -> se vincula sin duplicar ni pisar campos', async () => {
    const manual = compraManual({})
    store.compras.push({ ...manual })
    await procesar(MAIL.bbva1)
    await procesar(MAIL.prisma2) // la otra fuente se aparea con la misma compra
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toEqual(manual)
    expect(store.notificaciones.map((n) => n.compra_id)).toEqual(['manual-1', 'manual-1'])
  })

  it('7b. compra manual sin tarjeta también se vincula', async () => {
    store.compras.push(compraManual({ tarjeta: null }))
    await procesar(MAIL.bbva1)
    expect(activas()).toHaveLength(1)
    expect(activas()[0].id).toBe('manual-1')
  })

  it('7c. más de una compra manual candidata -> se vincula a una sola, sin crear otra', async () => {
    store.compras.push(compraManual({ id: 'manual-1' }), compraManual({ id: 'manual-2' }))
    await procesar(MAIL.bbva1)
    expect(activas()).toHaveLength(2)
    expect(activas().every((c) => c.origen === 'manual' && !c.posible_duplicado)).toBe(true)
    expect(store.notificaciones[0].compra_id).toBe('manual-1')
  })

  it('7d. una compra manual de OTRA tarjeta no es candidata', async () => {
    store.compras.push(compraManual({ tarjeta: 'Mastercard BNA' }))
    await procesar(MAIL.bbva1)
    expect(activas()).toHaveLength(2)
  })

  it('7e. la que coincide en más datos gana, aunque haya otra candidata', async () => {
    store.compras.push(
      compraManual({ id: 'a-solo-monto-fecha', descripcion: 'Farmacia' }),
      compraManual({ id: 'b-todo', descripcion: 'Mercado Libre' })
    )
    await procesar(MAIL.bbva1)
    expect(store.notificaciones[0].compra_id).toBe('b-todo')
  })

  it('8. compra editada a mano -> un aviso posterior no cambia ningún campo', async () => {
    await procesar(MAIL.bbva1)
    const c = activas()[0]
    Object.assign(c, { editado_manual: true, descripcion: 'Zapatillas', cuotas: 6, cuotas_confirmadas: true })
    const antes = { ...c }
    await procesar(MAIL.prisma2)
    expect(activas()).toHaveLength(1)
    expect(activas()[0]).toEqual(antes)
  })

  it('9. compra borrada -> un aviso posterior del mismo consumo no la revive ni la duplica', async () => {
    await procesar(MAIL.bbva1)
    store.compras[0].deleted = 1
    const r = await procesar(MAIL.prisma2)
    expect(r.accion.tipo).toBe('ignorar_borrada')
    expect(store.compras).toHaveLength(1)
    expect(store.compras[0].deleted).toBe(1)
    expect(store.notificaciones.find((n) => n.gmail_message_id === 'prisma-2')!.estado).toBe('ignorada')
  })

  it('10. últimos 4 sin alias -> compra con tarjeta vacía y aviso en estado sin_tarjeta', async () => {
    store.alias.delete('7934')
    await procesar(MAIL.prisma4)
    expect(activas()[0]).toMatchObject({ tarjeta: null, tarjeta_last4: '7934' })
    expect(store.notificaciones[0].estado).toBe('sin_tarjeta')
    // Al asignar el alias, un trigger de la base completa la tarjeta (ver migracion_avisos_gmail.sql).
  })

  describe('12. mismo consumo = coinciden al menos 2 de 3 (comercio, fecha, monto)', () => {
    it('comercio + fecha + monto, con descripción escrita a mano', async () => {
      store.compras.push(compraManual({ descripcion: 'Mercado Libre' }))
      const r = await procesar(MAIL.bbva1)
      expect(r.accion).toMatchObject({ tipo: 'vincular', compra_id: 'manual-1' })
      expect(activas()).toHaveLength(1)
    })

    it('fecha + monto, con una descripción que no se parece', async () => {
      store.compras.push(compraManual({ descripcion: 'Regalo cumpleaños' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(1)
    })

    it('comercio + fecha, con otro monto -> vincula y no cambia el monto cargado', async () => {
      store.compras.push(compraManual({ monto: 58500 }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(1)
      expect(activas()[0].monto).toBe(58500)
    })

    it('comercio + monto con 2 días de diferencia -> vincula', async () => {
      store.compras.push(compraManual({ fecha: '2026-12-04' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(1)
    })

    it('comercio + monto con 5 días de diferencia -> son compras distintas', async () => {
      store.compras.push(compraManual({ fecha: '2026-12-01' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('una suscripción del mes anterior (mismo comercio y monto) no se toma como el mismo consumo', async () => {
      store.compras.push(compraManual({ fecha: '2026-11-06' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('solo 1 de 3 (mismo monto, otro comercio, otro día) -> compra nueva', async () => {
      store.compras.push(compraManual({ descripcion: 'Farmacia', fecha: '2026-12-05' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('en otra moneda el monto no cuenta', async () => {
      store.compras.push(compraManual({ descripcion: 'Farmacia', moneda: 'USD', monto: 59000 }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('tarjeta distinta -> no se vincula aunque coincida todo', async () => {
      store.compras.push(compraManual({ tarjeta: 'Mastercard BBVA' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('otros últimos 4 que la compra ya conoce -> no se vincula', async () => {
      store.compras.push(compraManual({ tarjeta: null, tarjeta_last4: '7934' }))
      await procesar(MAIL.bbva1)
      expect(activas()).toHaveLength(2)
    })

    it('BBVA y Prisma con distinto monto (comercio + fecha) -> una sola compra con las cuotas de Prisma', async () => {
      await procesar(MAIL.bbva1)
      await procesar(prismaCon('prisma-otro-monto', { monto: '59.010,00' }))
      expect(activas()).toHaveLength(1)
      expect(activas()[0]).toMatchObject({ cuotas: 3, cuotas_confirmadas: true, monto: 59000 })
    })

    it('dos avisos BBVA de otro comercio el mismo día y monto siguen siendo dos compras', async () => {
      await procesar(MAIL.bbva1)
      await procesar(bbvaCon('bbva-otro', { comercio: 'FARMACITY' }))
      expect(activas()).toHaveLength(2)
    })

    it('BBVA de otro comercio el mismo día y monto que una compra de Prisma -> se vincula (fecha + monto)', async () => {
      await procesar(MAIL.prisma2)
      const r = await procesar(bbvaCon('bbva-x', { comercio: 'OTRO COMERCIO' }))
      expect(r.accion.tipo).toBe('vincular')
      expect(activas()).toHaveLength(1)
    })
  })

  describe('11. avisos que no son consumos de crédito aprobados -> no se crea nada, quedan registrados', () => {
    it('BBVA con tarjeta de débito', async () => {
      const msg = { ...MAIL.bbva1, message_id: 'deb', html: MAIL.bbva1.html.replace('tarjeta de cr&eacute;dito Visa', 'tarjeta de d&eacute;bito Visa') }
      const r = await procesar(msg)
      expect(r.accion).toMatchObject({ tipo: 'registrado_sin_compra', estado: 'ignorada' })
      expect(store.compras).toHaveLength(0)
      expect(store.notificaciones[0]).toMatchObject({ estado: 'ignorada', tarjeta_last4: '7942', monto: 59000 })
    })

    it('Prisma con consumo rechazado', async () => {
      const msg = {
        ...MAIL.prisma2,
        message_id: 'rech',
        html: MAIL.prisma2.html.replace('Aviso de consumo autorizado', 'Aviso de consumo rechazado'),
      }
      await procesar(msg)
      expect(store.compras).toHaveLength(0)
      expect(store.notificaciones[0].estado).toBe('ignorada')
    })

    it('plantilla desconocida', async () => {
      await procesar({ ...MAIL.bbva1, message_id: 'raro', html: '<p>Hola, esto es otra cosa</p>' })
      await procesar({ ...MAIL.prisma2, message_id: 'raro-2', html: '<p>Aviso de cambio de domicilio</p>' })
      expect(store.compras).toHaveLength(0)
      expect(store.notificaciones.map((n) => n.estado)).toEqual(['error', 'error'])
    })

    it('remitente no permitido: ni siquiera se registra', async () => {
      const r = await procesar({ ...MAIL.bbva1, message_id: 'spam', from: 'avisos-bbva-ar@bbva.com.falso.net' })
      expect(r.accion.tipo).toBe('remitente_no_permitido')
      expect(store.notificaciones).toHaveLength(0)
    })
  })

  it('dry run: decide sin escribir nada', async () => {
    const r = await procesarMensaje(store, MAIL.bbva1, ctx, true)
    expect(r.accion.tipo).toBe('crear_compra')
    expect(store.compras).toHaveLength(0)
    expect(store.notificaciones).toHaveLength(0)
  })

  it('si falla la escritura de la compra, el mail queda libre para reintentar', async () => {
    store.insertarCompra = async () => {
      throw new Error('sin conexión')
    }
    await expect(procesar(MAIL.bbva1)).rejects.toThrow('sin conexión')
    expect(store.notificaciones).toHaveLength(0)
  })
})
