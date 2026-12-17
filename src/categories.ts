// Categorías por defecto, agrupadas a partir de las ~200 variantes sueltas
// que aparecían en la planilla original (se consolidaron duplicados y
// gastos puntuales quedan como "Detalle" dentro de una categoría general).
// Orden: alfabético (con "Sin categoría" incluida en su lugar alfabético).
const CATEGORIAS_SIN_ORDENAR: string[] = [
  'Supermercado',
  'Almacén / Verdulería / Carnicería',
  'Panadería',
  'Restaurantes / Delivery',
  'Cafetería',
  'Auto / Nafta / Cochera',
  'Transporte (Uber/Taxi/SUBE)',
  'Servicios (luz, gas, agua, internet)',
  'Celular',
  'Expensas / Municipal / ARBA',
  'Colegio / Educación',
  'Salud (farmacia, médicos, psicóloga)',
  'Gimnasio / Deportes / Pilates',
  'Indumentaria / Calzado',
  'Peluquería / Estética',
  'Regalos',
  'Viajes',
  'Salidas / Entretenimiento',
  'Hogar / Ferretería',
  'Impuestos',
  'Tarjetas de crédito',
  'Sueldo',
  'Rendimientos / Inversiones',
  'Devoluciones / Reintegros',
  'Préstamos Inés',
  'Otros',
  'Sin categoría',
]

export const DEFAULT_CATEGORIES: string[] = [...CATEGORIAS_SIN_ORDENAR].sort((a, b) =>
  a.localeCompare(b, 'es', { sensitivity: 'base' })
)

// Formas de pago para gastos (campo opcional). Ordenadas alfabéticamente.
const FORMAS_PAGO_SIN_ORDENAR = [
  'Efectivo',
  'Billetera Digital',
  'Débito',
  'Transferencia',
  'Mastercard MeLi',
  'Mastercard BNA',
  'Mastercard BBVA',
  'Visa BBVA',
]
export const FORMAS_PAGO: string[] = [...FORMAS_PAGO_SIN_ORDENAR].sort((a, b) =>
  a.localeCompare(b, 'es', { sensitivity: 'base' })
)

// Tarjetas para compras a crédito (campo opcional). Ordenadas alfabéticamente.
const TARJETAS_SIN_ORDENAR = ['Visa BBVA', 'Mastercard BBVA', 'Mastercard MP Luis', 'Mastercard MP Euge', 'Mastercard BNA']
export const TARJETAS: string[] = [...TARJETAS_SIN_ORDENAR].sort((a, b) =>
  a.localeCompare(b, 'es', { sensitivity: 'base' })
)

// Category keywords live in the code shared with the Edge Functions.
export { CATEGORY_KEYWORDS } from '../supabase/functions/_shared/categoryKeywords'
