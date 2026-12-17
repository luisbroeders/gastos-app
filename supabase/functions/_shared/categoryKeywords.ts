// Keywords (lowercase, no accents) used to guess a category from free text.
// Shared by the app (voice input, src/textParser.ts) and the Edge Functions
// (wallet imports), so it lives here and src/categories.ts re-exports it.
export const CATEGORY_KEYWORDS: Record<string, string[]> = {
  'Supermercado': ['supermercado', 'super', 'coto', 'carrefour', 'dia', 'jumbo', 'disco', 'vea', 'changuito'],
  'Almacén / Verdulería / Carnicería': [
    'almacen', 'verduleria', 'verduras', 'carniceria', 'carnicero', 'carne', 'pollo', 'fiambreria',
    'pescaderia', 'polleria', 'rotiseria', 'dietetica', 'granja', 'huevos',
  ],
  'Panadería': ['panaderia', 'panadero', 'facturas', 'pan', 'medialunas'],
  'Restaurantes / Delivery': [
    'restaurante', 'restaurant', 'delivery', 'pedidos ya', 'rappi', 'comida', 'almuerzo',
    'cena', 'pizza', 'sushi', 'hamburguesa', 'parrilla', 'bar', 'bares',
  ],
  'Cafetería': ['cafe', 'cafeteria', 'capuccino', 'medialuna'],
  'Auto / Nafta / Cochera': ['nafta', 'combustible', 'ypf', 'shell', 'axion', 'cochera', 'estacionamiento', 'peaje', 'lavadero', 'gomeria', 'service auto'],
  'Transporte (Uber/Taxi/SUBE)': ['uber', 'taxi', 'cabify', 'sube', 'colectivo', 'subte', 'tren'],
  'Servicios (luz, gas, agua, internet)': ['edenor', 'naturgy', 'aysa', 'luz', 'gas', 'agua', 'internet', 'wifi', 'fibertel', 'telecentro'],
  'Celular': ['celular', 'movistar', 'personal', 'claro', 'recarga'],
  'Expensas / Municipal / ARBA': ['expensas', 'municipal', 'arba', 'afip', 'consorcio', 'rentas'],
  'Colegio / Educación': ['colegio', 'escuela', 'cuota colegio', 'utiles', 'curso', 'universidad'],
  'Salud (farmacia, médicos, psicóloga)': ['farmacia', 'medico', 'medica', 'psicologa', 'psicologo', 'dentista', 'odontologo', 'obra social', 'swiss medical'],
  'Gimnasio / Deportes / Pilates': ['gimnasio', 'gym', 'pilates', 'padel', 'futbol', 'natacion', 'deportes'],
  'Indumentaria / Calzado': ['ropa', 'indumentaria', 'zapatillas', 'calzado', 'zara', 'nike', 'adidas'],
  'Peluquería / Estética': ['peluqueria', 'peluquera', 'manicura', 'estetica', 'corte de pelo'],
  'Regalos': ['regalo', 'cumpleanos', 'cumple'],
  'Viajes': ['viaje', 'hotel', 'pasaje', 'vuelo', 'aerolineas'],
  'Salidas / Entretenimiento': ['cine', 'teatro', 'recital', 'entrada', 'salida', 'boliche'],
  'Hogar / Ferretería': ['ferreteria', 'hogar', 'decoracion', 'muebles'],
  'Impuestos': ['impuesto', 'iva', 'ganancias', 'monotributo', 'iibb'],
  'Tarjetas de crédito': ['tarjeta', 'visa', 'mastercard', 'resumen'],
  'Sueldo': ['sueldo', 'salario', 'aguinaldo'],
  'Rendimientos / Inversiones': ['rendimiento', 'inversion', 'plazo fijo', 'dolar', 'dolares', 'cripto'],
  'Devoluciones / Reintegros': ['devolucion', 'reintegro'],
  'Préstamos Inés': ['prestamo ines', 'prestamos ines', 'prestamo a ines', 'prestamo caro'],
}
