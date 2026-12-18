import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { MensajeEntrante } from '../../supabase/functions/_shared/unificarAviso'

// Fixtures saneados (cuerpo HTML decodificado, sin headers, titulares anónimos).
const dir = fileURLToPath(new URL('../../fixtures/avisos/', import.meta.url))
const html = (archivo: string) => readFileSync(dir + archivo, 'utf8')

const BBVA = 'avisos-bbva-ar@bbva.com'
const PRISMA = 'alertas@infomistarjetas.com'
const BNA = 'alertas@misconsultas.com.ar'

/** Los 4 ejemplos reales (3 consumos distintos: #1 y #2 son el mismo). */
export const MAIL = {
  bbva1: {
    message_id: 'bbva-1',
    from: BBVA,
    subject: 'Compra aprobada',
    date_iso: '2026-12-06T20:46:39.000Z',
    html: html('bbva-visa-7942-mercadolibre.html'),
  },
  prisma2: {
    message_id: 'prisma-2',
    from: PRISMA,
    subject: 'Novedades de tus transacciones',
    date_iso: '2026-12-06T20:46:37.000Z',
    html: html('prisma-consumo-7942-3-cuotas.html'),
  },
  bbva3: {
    message_id: 'bbva-3',
    from: BBVA,
    subject: 'Compra aprobada',
    date_iso: '2026-12-05T15:30:41.000Z',
    html: html('bbva-mastercard-9864-museo-boca.html'),
  },
  prisma4: {
    message_id: 'prisma-4',
    from: PRISMA,
    subject: 'Novedades de tus transacciones',
    date_iso: '2026-12-05T21:43:13.000Z',
    html: html('prisma-debito-7934-usd.html'),
  },
  bna5: {
    message_id: 'bna-5',
    from: BNA,
    subject: 'Aviso de consumo con tarjeta',
    date_iso: '2026-12-18T16:43:08.000Z',
    html: html('bna-mastercard-9573-magic-unicenter.html'),
  },
} satisfies Record<string, MensajeEntrante>
