import { describe, expect, it } from 'vitest'
import {
  comerciosCompatibles,
  fuenteDeRemitente,
  htmlATexto,
  parseAvisoTarjeta,
  parseMontoArgentino,
  comerciosSimilares,
  fixNoticeYear,
} from '../../supabase/functions/_shared/parseAvisoTarjeta'
import { MAIL } from './fixtures'

describe('parseMontoArgentino', () => {
  it.each([
    ['59.000,00', 59000],
    ['3,19', 3.19],
    ['1.234.567,89', 1234567.89],
    ['94000,00', 94000],
    ['', null],
  ])('%s -> %s', (texto, esperado) => {
    expect(parseMontoArgentino(texto)).toBe(esperado)
  })
})

describe('utilidades', () => {
  it('reconoce los remitentes, con o sin nombre visible', () => {
    expect(fuenteDeRemitente('avisos-bbva-ar@bbva.com')).toBe('bbva')
    expect(fuenteDeRemitente('BBVA <AVISOS-BBVA-AR@bbva.com>')).toBe('bbva')
    expect(fuenteDeRemitente('Payway <alertas@infomistarjetas.com>')).toBe('prisma')
    expect(fuenteDeRemitente('alguien@otro.com')).toBeNull()
  })

  it('pasa HTML mal formado a texto con entidades decodificadas', () => {
    expect(htmlATexto('<p>Cr&eacute;dito <span>sin cerrar <b>U$S</b>&nbsp; 3,19')).toBe('Crédito sin cerrar U$S 3,19')
  })

  it('compara comercios por prefijo, ignorando mayúsculas y símbolos', () => {
    expect(comerciosCompatibles('MERPAGO*MERCADOLIB', 'MERPAGO*MERCADOLIBRE')).toBe(true)
    expect(comerciosCompatibles('Google *YouTube', 'GOOGLE*YOUTUBE PREMIUM')).toBe(true)
    expect(comerciosCompatibles('SHELL', 'YPF')).toBe(false)
  })
})

describe('formato BBVA', () => {
  it('#1 Visa 7942: fecha y comercio del cuerpo, hora del header en UTC-3, sin cuotas', () => {
    const a = parseAvisoTarjeta(MAIL.bbva1)!
    expect(a).toMatchObject({
      fuente: 'bbva',
      tipo_aviso: 'consumo',
      resultado: 'ok',
      tarjeta_last4: '7942',
      marca: 'Visa',
      titular: 'TITULAR B',
      comercio: 'MERPAGO*MERCADOLIB',
      fecha: '2026-12-06',
      hora: '17:46',
      moneda: 'ARS',
      monto: 59000,
      cuotas: null,
    })
  })

  it('#3 Mastercard 9864', () => {
    const a = parseAvisoTarjeta(MAIL.bbva3)!
    expect(a).toMatchObject({
      resultado: 'ok',
      tarjeta_last4: '9864',
      marca: 'Mastercard',
      comercio: 'MUSEO BOCA JUNIORS',
      fecha: '2026-12-05',
      hora: '12:30',
      moneda: 'ARS',
      monto: 94000,
      cuotas: null,
    })
  })

  it('tarjeta del titular: "con tu tarjeta ... terminada en NNNN." sin "a nombre de"', () => {
    // Variante real: así llegan los avisos de las tarjetas titulares (no adicionales).
    const html = MAIL.bbva1.html.replace(
      'un pago con <strong>la tarjeta de cr&eacute;dito Visa terminada en 7942, </strong>a nombre de <strong>TITULAR B.</strong>',
      'un pago con <strong>tu tarjeta de cr&eacute;dito Visa terminada en 7959.</strong>'
    )
    expect(html).not.toBe(MAIL.bbva1.html)
    const a = parseAvisoTarjeta({ ...MAIL.bbva1, html })!
    expect(a).toMatchObject({
      resultado: 'ok',
      tarjeta_last4: '7959',
      marca: 'Visa',
      titular: null,
      comercio: 'MERPAGO*MERCADOLIB',
      fecha: '2026-12-06',
      moneda: 'ARS',
      monto: 59000,
    })
  })

  it('tarjeta del titular con un espacio antes del punto ("terminada en 7959 .")', () => {
    // Real variant (MINISO notice, 18/12/2026).
    const html = MAIL.bbva1.html.replace(
      'un pago con <strong>la tarjeta de cr&eacute;dito Visa terminada en 7942, </strong>a nombre de <strong>TITULAR B.</strong>',
      'un pago con <strong>tu tarjeta de cr&eacute;dito Visa terminada en 7959 </strong>.'
    )
    expect(html).not.toBe(MAIL.bbva1.html)
    expect(parseAvisoTarjeta({ ...MAIL.bbva1, html })).toMatchObject({
      resultado: 'ok', tarjeta_last4: '7959', titular: null, comercio: 'MERPAGO*MERCADOLIB', fecha: '2026-12-06', monto: 59000,
    })
  })

  it('tarjeta del titular con importe en dólares', () => {
    const html = MAIL.bbva1.html
      .replace(
        'un pago con <strong>la tarjeta de cr&eacute;dito Visa terminada en 7942, </strong>a nombre de <strong>TITULAR B.</strong>',
        'un pago con <strong>tu tarjeta de cr&eacute;dito Mastercard terminada en 2274.</strong>'
      )
      .replace('ARS 59.000,00', 'USD 20,00')
    expect(parseAvisoTarjeta({ ...MAIL.bbva1, html })).toMatchObject({
      resultado: 'ok', tarjeta_last4: '2274', marca: 'Mastercard', moneda: 'USD', monto: 20,
    })
  })

  it('importe 0 (peaje, validación de tarjeta): se registra como ignorado, no es una compra', () => {
    const a = parseAvisoTarjeta({ ...MAIL.bbva1, html: MAIL.bbva1.html.replace('ARS 59.000,00', 'ARS 0,00') })!
    expect(a).toMatchObject({ resultado: 'ignorada', monto: 0, tarjeta_last4: '7942', fecha: '2026-12-06' })
    expect(a.motivo).toMatch(/importe 0/)
  })

  it('importe en dólares (prefijo USD)', () => {
    const a = parseAvisoTarjeta({ ...MAIL.bbva1, html: MAIL.bbva1.html.replace('ARS 59.000,00', 'USD 20,00') })!
    expect(a).toMatchObject({ resultado: 'ok', moneda: 'USD', monto: 20 })
  })
})

describe('formato Prisma', () => {
  it('#2 consumo autorizado en 3 cuotas', () => {
    const a = parseAvisoTarjeta(MAIL.prisma2)!
    expect(a).toMatchObject({
      fuente: 'prisma',
      tipo_aviso: 'consumo',
      resultado: 'ok',
      tarjeta_last4: '7942',
      titular: 'TITULAR B',
      comercio: 'MERPAGO*MERCADOLIBRE',
      fecha: '2026-12-06',
      hora: '17:46',
      moneda: 'ARS',
      monto: 59000,
      cuotas: 3,
    })
  })

  it('#4 débito automático en dólares, 1 cuota, comercio con relleno conservado en comercio_raw', () => {
    const a = parseAvisoTarjeta(MAIL.prisma4)!
    expect(a).toMatchObject({
      tipo_aviso: 'debito_automatico',
      resultado: 'ok',
      tarjeta_last4: '7934',
      titular: 'TITULAR C',
      comercio: 'GOOGLE *YouTube',
      fecha: '2026-12-05',
      hora: '18:43',
      moneda: 'USD',
      monto: 3.19,
      cuotas: 1,
    })
    expect(a.comercio_raw!.startsWith('GOOGLE *YouTube')).toBe(true)
  })

  it('importe 0: se registra como ignorado, no es una compra', () => {
    const a = parseAvisoTarjeta({ ...MAIL.prisma2, html: MAIL.prisma2.html.replace('59.000,00', '0,00') })!
    expect(a).toMatchObject({ resultado: 'ignorada', monto: 0, tarjeta_last4: '7942' })
    expect(a.motivo).toMatch(/importe 0/)
  })

  it.each(['US$', 'USD'])('acepta %s como dólares', (simbolo) => {
    const a = parseAvisoTarjeta({ ...MAIL.prisma4, html: MAIL.prisma4.html.replace('U$S', simbolo) })!
    expect(a).toMatchObject({ resultado: 'ok', moneda: 'USD', monto: 3.19 })
  })
})

describe('fixNoticeYear', () => {
  it('deja la fecha si está cerca de la del mail (también entre años)', () => {
    expect(fixNoticeYear('2026-12-18', '2026-12-18T16:43:08.000Z')).toBe('2026-12-18')
    expect(fixNoticeYear('2026-12-31', '2027-01-01T12:00:00.000Z')).toBe('2026-12-31')
    expect(fixNoticeYear('2026-12-15', '2026-12-18T12:00:00.000Z')).toBe('2026-12-15')
  })

  it('corrige el año cuando el día y el mes coinciden con el mail', () => {
    expect(fixNoticeYear('2025-12-18', '2026-12-19T00:33:49.000Z')).toBe('2026-12-18')
    expect(fixNoticeYear('2026-12-31', '2026-01-01T12:00:00.000Z')).toBe('2025-12-31')
  })

  it('no inventa nada si la fecha no se parece a la del mail', () => {
    expect(fixNoticeYear('2026-06-10', '2026-12-18T12:00:00.000Z')).toBe('2026-06-10')
  })
})

describe('formato BNA (MisConsultas)', () => {
  const variant = (from: string, to: string) => ({ ...MAIL.bna5, html: MAIL.bna5.html.replace(from, to) })

  it('reconoce el remitente', () => {
    expect(fuenteDeRemitente('alertas@misconsultas.com.ar <alertas@misconsultas.com.ar>')).toBe('bna')
  })

  it('#5 compra aprobada en 1 cuota, con fecha, hora y tarjeta del cuerpo', () => {
    const a = parseAvisoTarjeta(MAIL.bna5)!
    expect(a).toMatchObject({
      fuente: 'bna',
      tipo_aviso: 'consumo',
      resultado: 'ok',
      tarjeta_last4: '9573',
      marca: 'Mastercard',
      titular: 'TITULAR A',
      comercio: 'MAGIC UNICENTER',
      fecha: '2026-12-18',
      hora: '13:43',
      moneda: 'ARS',
      monto: 21800,
      cuotas: 1,
    })
    expect(a.comercio_raw).toBe('MAGIC UNICENTER       ')
  })

  it('año equivocado en el cuerpo ("18/12/2025" en un mail del 18/12/2026): se toma el del mail', () => {
    // Real case: SHELL UGARTE notice of 18/12/2026, 21:33 (00:33 UTC of the 19th).
    const a = parseAvisoTarjeta({ ...variant('18/12/2026', '18/12/2025'), date_iso: '2026-12-19T00:33:49.000Z' })!
    expect(a).toMatchObject({ resultado: 'ok', fecha: '2026-12-18' })
  })

  it('cuotas, montos grandes y comercios con asterisco', () => {
    const html = MAIL.bna5.html
      .replace('<b>01</b>', '<b>12</b>')
      .replace('21.800,00', '4.490.578,00')
      .replace('MAGIC UNICENTER       ', 'MERPAGO*INGACOTPINTUR ')
    const a = parseAvisoTarjeta({ ...MAIL.bna5, html })!
    expect(a).toMatchObject({ resultado: 'ok', cuotas: 12, monto: 4490578, comercio: 'MERPAGO*INGACOTPINTUR' })
  })

  it.each(['DOLARES', 'DÓLARES', 'USD'])('moneda %s: dólares', (moneda) => {
    expect(parseAvisoTarjeta(variant('<b>PESOS</b>', `<b>${moneda}</b>`))).toMatchObject({ resultado: 'ok', moneda: 'USD' })
  })

  it('un movimiento no aprobado se registra como ignorado', () => {
    const a = parseAvisoTarjeta(variant('<b>APROBADA</b>', '<b>RECHAZADA</b>'))!
    expect(a).toMatchObject({ resultado: 'ignorada', tipo_aviso: 'consumo' })
    expect(a.motivo).toMatch(/RECHAZADA/)
  })

  it('una anulación se ignora; otro tipo desconocido queda como error para revisar', () => {
    expect(parseAvisoTarjeta(variant('<b>COMPRA</b>', '<b>ANULACION</b>'))).toMatchObject({ resultado: 'ignorada', tipo_aviso: 'otro' })
    expect(parseAvisoTarjeta(variant('<b>COMPRA</b>', '<b>ADELANTO EN EFECTIVO</b>'))).toMatchObject({ resultado: 'error', tipo_aviso: 'otro' })
  })

  it('importe 0: se registra como ignorado, no es una compra', () => {
    expect(parseAvisoTarjeta(variant('21.800,00', '0,00'))).toMatchObject({ resultado: 'ignorada', monto: 0 })
  })

  it('el orden de los campos no importa', () => {
    const html = MAIL.bna5.html.replace(
      /(<li type="disc">&nbsp;Comercio:[^\n]*\n)([\s\S]*?)(<li type="disc">&nbsp;Hora:)/,
      '$2$1$3',
    )
    expect(html).not.toBe(MAIL.bna5.html)
    expect(parseAvisoTarjeta({ ...MAIL.bna5, html })).toMatchObject({ resultado: 'ok', comercio: 'MAGIC UNICENTER', monto: 21800 })
  })
})

describe('comerciosSimilares', () => {
  it.each([
    ['MERPAGO*MERCADOLIB', 'MERPAGO*MERCADOLIBRE', true],
    ['MERPAGO*MERCADOLIB', 'Mercado Libre', true],
    ['NETFLIX.COM', 'Netflix', true],
    ['MUSEO DE LA PASION BOQUENSE', 'Museo Boca', true],
    ['MERPAGO*CARREFOUR', 'MERPAGO*SHELL', false],
    ['DLO*SPOTIFY', 'DLO*GOOGLE', false],
    ['FARMACITY', 'Supermercado', false],
    ['MERPAGO*MERCADOLIB', '', false],
  ])('%s ~ %s -> %s', (a, b, esperado) => {
    expect(comerciosSimilares(a, b)).toBe(esperado)
  })
})
