# Gastos Familia

App para registrar gastos e ingresos familiares desde el celular, con:
- **Backend + base de datos**: Supabase (Postgres gratis)
- **Frontend**: PWA (React + Vite) — se instala en el celular como una app, sin pasar por las tiendas de apps
- **Offline-first**: podés cargar un gasto sin señal; se guarda en el celular (IndexedDB) y se sincroniza solo cuando vuelve la conexión
- **Multi-usuario**: vos e Inés ven y cargan los mismos movimientos
- **Tarjetas de crédito**: compras en cuotas, acumulado por ciclo y revisión del resumen del banco (PDF)
- **Carga automática desde Gmail**: los mails de aviso de consumo (BBVA, Prisma/Payway y Mastercard de Banco Nación) crean las compras solos
- **Billeteras digitales**: los reportes PDF de Naranja X que te mandás por mail se cargan como movimientos, sin duplicar lo que ya cargaste a mano

Costo: **$0**, usando los planes free de Supabase y Vercel (alcanzan de sobra para uso familiar).

---

## 1) Crear el proyecto en Supabase (backend + DB)

1. Andá a https://supabase.com → creá una cuenta gratis → "New project".
2. Cuando esté listo, andá a **SQL Editor** → pegá el contenido de `supabase/schema.sql` → **Run**.
   Esto crea todas las tablas (`households`, `profiles`, `movimientos`, `categorias`,
   `compras_tarjeta`, `tarjetas_cierres`, `revisiones_tarjeta`) y las políticas de seguridad
   (cada household solo ve sus propios datos).

   > **Si ya tenías una instalación anterior**, no hace falta volver a correr `schema.sql`:
   > corré solo los archivos `supabase/migracion_*.sql` que te falten. Cada uno agrega una
   > tabla o columna sin tocar los datos que ya tenés.
3. Andá a **Authentication → Users → Add user** y creá dos usuarios (uno para vos, uno para Inés)
   con email + contraseña. Anotá el `UUID` de cada uno (aparece en la lista de usuarios).
4. Volvé al **SQL Editor** y corré (reemplazando los UUID):
   ```sql
   insert into households (name, saldo_inicial, saldo_inicial_fecha)
   values ('Familia Broeders', 0, current_date)
   returning id;
   -- copiá el id que te devuelve, y usalo abajo:

   insert into profiles (id, household_id, display_name) values
     ('<uuid-usuario-luis>', '<uuid-household>', 'Luis'),
     ('<uuid-usuario-ines>', '<uuid-household>', 'Inés');
   ```
   Si querés arrancar con el saldo actual de tu cuenta (en vez de 0), poné ese valor en `saldo_inicial`
   junto con la fecha desde la que vale (por ejemplo, hoy).
5. Andá a **Project Settings → API** y copiá:
   - `Project URL`
   - `anon public key`

## 2) Configurar la app

```bash
cd gastos-app
npm install
cp .env.example .env.local
```

Editá `.env.local` con los valores del paso anterior:
```
VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
VITE_SUPABASE_ANON_KEY=tu-anon-key
```

Probalo local:
```bash
npm run dev
```

## 3) Deploy gratis (Vercel)

1. Subí esta carpeta a un repo de GitHub (puede ser privado).
2. Andá a https://vercel.com → "Add New Project" → importá el repo.
3. En **Environment Variables**, cargá `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.
4. Deploy. Te da una URL tipo `https://gastos-familia.vercel.app`.

## 4) Instalar en el celular

Abrí la URL de Vercel desde Chrome (Android) o Safari (iPhone):
- **Android**: menú (⋮) → "Agregar a pantalla de inicio" / "Instalar app".
- **iPhone**: botón compartir → "Agregar a pantalla de inicio".

Queda como un ícono más, se abre sin barra de navegador, y funciona sin conexión.

---

## Cómo funciona el offline

- Cada movimiento se guarda primero en el celular (IndexedDB, vía Dexie), así que el formulario
  nunca depende de tener señal.
- Cada 30 segundos, y apenas detecta que volvió la conexión, la app sube lo pendiente a Supabase
  y trae los movimientos nuevos que haya cargado el otro usuario.
- El saldo y los totales se calculan siempre localmente a partir de esos datos, así que se ven
  actualizados incluso sin conexión.

- Arriba de todo se muestra la fecha de la última sincronización y un botón para sincronizar a mano.
- Lo que todavía no se subió aparece marcado con ⏳.
- Editar y borrar también funcionan offline. Los borrados son "lógicos" (el registro se marca como
  borrado y así desaparece también en el celular del otro). Si dos personas editan lo mismo a la
  vez, queda la última edición.

## Funciones

La app tiene cuatro pestañas en la barra de abajo.

### Movimientos
- **Saldo actual**: saldo inicial del household + ingresos − gastos.
- **Carga de gastos e ingresos**: fecha, categoría, detalle, monto y forma de pago (opcional, solo
  para gastos: efectivo, débito, transferencia, billetera digital o alguna de las tarjetas).
- **Carga por voz**: dictás algo como "supermercado coto 45 mil" y la app completa el monto y sugiere
  la categoría por palabras clave. Entiende montos dichos en números o en palabras ("cuarenta y
  cinco mil"). Necesita conexión porque usa el reconocimiento de voz del navegador.
- **Listado por mes** con el total de cada mes.
- **Editar y borrar** movimientos ya cargados.
- **Búsqueda**: por texto (categoría, detalle, forma de pago), por monto (`15000`, `15.000`,
  `15.000,50`) o por fecha (`2026-10`, `23/10`, `23/10/2026`). No distingue mayúsculas ni tildes.

### Gráficos
- **Ingresos vs. gastos por mes**, con la opción de excluir categorías del gráfico.

### Tarjeta
Las compras con tarjeta se registran aparte y **no descuentan del saldo**: se pagan después, con el
resumen.

- **Compras**: descripción, fecha, monto, moneda (**pesos o dólares**), tarjeta, cantidad de cuotas
  y tasa anual (TNA). Con tasa, cada cuota se calcula como (monto + monto × tasa × cuotas/12) / cuotas.
  Las compras en dólares van en un solo pago (sin cuotas ni tasa). Se pueden editar, borrar y buscar.
- **Fechas de cierre por tarjeta**: para cada tarjeta se cargan el cierre anterior y el próximo.
  Con eso la app calcula el **acumulado del ciclo actual** de cada tarjeta, contando la cuota que
  le toca a cada compra en ese ciclo. Los ciclos pasados y futuros se estiman con la duración del
  ciclo actual. Pesos y dólares se acumulan por separado (no se convierten).
- **Revisión de resúmenes**: subís el PDF del resumen del banco (por ahora se reconocen los formatos
  de **BBVA**, Visa y Mastercard, y de **Banco Nación**, Mastercard). La app detecta el formato
  sola y sugiere la tarjeta. El PDF se lee en el propio celular y no se sube a ningún lado:
  solo se guardan los consumos extraídos. Si el PDF tiene contraseña, la app la pide.
  - Los **débitos automáticos** (seguros, peajes, clubes, etc.) se toman como cargos, igual que
    los impuestos: se suman al total pero no se cruzan con las compras. En Nación vienen en su
    propia sección; en BBVA no están rotulados y se reconocen por el cupón `000001`.
  - Cada consumo del resumen se cruza con las compras cargadas en la app. Para que coincidan tienen
    que cumplir 2 de 3 condiciones: comercio parecido, misma fecha y mismo importe (±1). En las
    compras en cuotas se compara la cuota que corresponde a ese resumen. Las compras en dólares se
    comparan con la columna Dólares del resumen.
  - Lo que no coincide queda en **"A revisar"**: consumos del banco que no cargaste y compras
    cargadas que no figuran en el resumen. Desde ahí podés confirmar a mano o editar la compra.
  - Desde la revisión podés actualizar las fechas de cierre de la tarjeta con las del resumen.
  - Hay una revisión por tarjeta y por resumen. El cruce se recalcula en vivo, así que si corregís
    una compra, la revisión se actualiza sola.

- **Avisos por mail (carga automática)**: un script de Google Apps Script lee los mails de aviso de
  consumo de BBVA, de Prisma/Payway y de la Mastercard de Banco Nación, y los manda a una Edge Function de Supabase, que crea las compras
  solas (llegan a los celulares por el sync). La instalación paso a paso está en
  [docs/avisos-gmail.md](docs/avisos-gmail.md).
  - Las compras que llegan por mail tienen el ícono de un sobre. Igual que las manuales, **no
    descuentan del saldo** y entran en el acumulado del ciclo.
  - **Los avisos no duplican gastos.** Un aviso es el mismo consumo que una compra existente si
    coinciden **al menos 2 de 3**: comercio/descripción (parecidos), fecha (el día, sin la hora) y
    monto, con las fechas a 3 días o menos y la misma tarjeta (o la compra sin tarjeta). En ese caso
    el aviso se vincula a esa compra en vez de crear otra: sirve para el aviso gemelo de la otra
    fuente (BBVA y Prisma, en cualquier orden) y para lo que ya cargaste a mano. Dos avisos de la
    misma fuente son siempre dos compras distintas.
  - BBVA no informa cuotas: hasta que llega el aviso de Prisma, la compra muestra **"¿cuotas?"**
    (tocala para confirmarlas).
  - Las compras que editaste o borraste no se tocan. Los avisos de débito, rechazo o con un formato
    desconocido no crean nada.
  - **Tarjeta → Avisos** muestra los avisos por revisar (tarjeta sin asignar, no se pudo leer,
    ignorados), con el texto del mail y las acciones asignar tarjeta, crear compra a mano y descartar.
    También muestra las compras donde el banco informa otra cantidad de cuotas ("aplicar"), y la fecha
    del último aviso procesado. Necesita conexión.

### Dashboard
Cada sección se abre y se cierra tocando su título, y la app recuerda cuáles dejaste abiertas.
Por categorizar y Billeteras digitales arrancan abiertas y muestran cuántos pendientes tienen; las
de configuración (Categorías, Tarjetas, Titulares, Reglas) arrancan cerradas.

- **Billeteras digitales**: reportes PDF de Naranja X recibidos por mail (o subidos a mano). Cada
  cuenta arranca **en prueba**: los reportes esperan tu confirmación hasta que activás la carga
  automática. Las transferencias entre **titulares propios** no se cargan, lo que ya cargaste a
  mano se vincula en vez de duplicarse, y los rendimientos se suman en un ingreso por cuenta y por mes, con el nombre del titular. El PDF
  no se guarda. Guía: [docs/billeteras.md](docs/billeteras.md).
- **Por categorizar**: los movimientos importados sin categoría, para categorizarlos en lote (y
  opcionalmente recordar la categoría de cada contraparte).
- **Titulares propios** y **Reglas por contraparte**: ABM de quiénes son cuentas propias y de qué
  categoría recibe cada contraparte.
- **Tarjetas de los avisos por mail**: qué tarjeta corresponde a cada terminación (últimos 4
  dígitos). Al cargar una, se completan las compras que llegaron sin tarjeta.
- **Categorías (ABM)**: alta, renombrado y baja de categorías, compartidas entre los usuarios del
  household. Borrar una categoría no modifica los movimientos que ya la usan. Si todavía no hay
  ninguna categoría sincronizada, se usa la lista por defecto de `src/categories.ts`.

### Configuración fija en el código
En `src/categories.ts` están las **formas de pago**, las **tarjetas** y las **categorías por defecto**.
Las **palabras clave** que se usan para sugerir la categoría están en
`supabase/functions/_shared/categoryKeywords.ts` (las comparte la Edge Function).

## Pendiente (ideas para más adelante)
- Pagos fijos recurrentes / próximos vencimientos
- Seguimiento de ahorros por cuenta/billetera
- Reportes de Mercado Pago (el registro de adaptadores de billeteras ya está preparado) y
  cuentas en dólares de las billeteras (hoy se saltean)
- Gráficos por categoría
- Lectura de resúmenes de otros bancos además de BBVA y Banco Nación
- Administrar formas de pago y tarjetas desde la app
- Que la revisión de resúmenes PDF corrija las cuotas de las compras que llegaron por mail sin cuotas
  confirmadas (`cuotas_confirmadas = false`), usando la marca de cuota del resumen (ej. "C.02/03")
- Carga automática de compras con tarjeta de **débito** desde los avisos (hoy se registran como
  ignoradas)

## Tests

```bash
npm test             # Vitest: avisos por mail y reportes de billeteras (fixtures en fixtures/avisos/ y fixtures/billeteras/)
npm run test:tipos   # chequeo de tipos del código compartido con la Edge Function
```

## Estructura del proyecto

```
gastos-app/
  src/
    App.tsx                  # login, carga de perfil/household, pestañas y loop de sync
    main.tsx                 # punto de entrada de React
    supabaseClient.ts        # cliente de Supabase
    db.ts                    # base local IndexedDB (Dexie): fuente de verdad de la UI
    sync.ts                  # push/pull con Supabase + funciones para guardar/editar/borrar
    types.ts                 # tipos de datos (Movimiento, CompraTarjeta, RevisionTarjeta, ...)
    categories.ts            # categorías, formas de pago, tarjetas y palabras clave
    textParser.ts            # interpretación de montos y texto libre (voz y carga manual)
    useVoiceInput.ts         # hook de reconocimiento de voz (Web Speech API)
    buscar.ts                # búsqueda por texto, monto y fecha
    formato.ts               # formato de pesos, dólares y fechas
    cicloTarjeta.ts          # ciclos de tarjeta y valor de las cuotas
    resumenTarjeta.ts        # lectura del PDF (pdf.js) y parsers de BBVA y Banco Nación
    conciliacion.ts          # cruce entre el resumen y las compras cargadas
    avisos.ts                # lectura online de los avisos por mail (notificaciones_tarjeta)
    billeteras.ts            # importaciones de billeteras: lectura online y acciones (Edge Function)
    styles.css
    components/
      Login.tsx
      SyncStatus.tsx             # última sincronización + botón de sincronizar
      SaldoActual.tsx
      ExpenseForm.tsx            # carga de movimientos (manual o por voz)
      FechaSelector.tsx
      MovementList.tsx           # listado mensual + búsqueda
      EditMovimientoModal.tsx
      BuscadorLista.tsx          # campo de búsqueda reutilizable
      IngresosVsGastosChart.tsx  # gráfico (se carga recién al abrir la pestaña)
      TarjetaSection.tsx         # pestaña Tarjeta: Compras / Revisión de resúmenes / Avisos
      ComprasTarjeta.tsx         # compras, fechas de cierre y acumulado por ciclo
      EditCompraTarjetaModal.tsx
      RevisionesTarjeta.tsx      # listado de revisiones
      NuevaRevision.tsx          # subir y leer el PDF de un resumen
      RevisionDetalle.tsx        # "A revisar" / "Coincidencias" de una revisión
      CategoriasAdmin.tsx        # ABM de categorías (pestaña Dashboard)
      AliasTarjetasAdmin.tsx     # últimos 4 dígitos -> tarjeta (pestaña Dashboard)
      AvisosPorRevisar.tsx       # avisos por mail a revisar (pestaña Tarjeta -> Avisos)
      WalletImports.tsx          # billeteras: cuentas, reportes, operaciones, subir PDF (Dashboard)
      BatchCategorize.tsx        # movimientos importados por categorizar (Dashboard)
      CollapsibleSection.tsx     # sección colapsable del Dashboard (recuerda si está abierta)
      OwnHoldersAdmin.tsx        # ABM de titulares propios (Dashboard)
      CounterpartyRulesAdmin.tsx # ABM de reglas por contraparte (Dashboard)
  supabase/
    schema.sql                   # esquema completo + RLS (instalación nueva)
    migracion_*.sql              # migraciones para instalaciones existentes
    reemplazar_con_julio_2026.sql  # script puntual de carga de datos
    config.toml                  # config mínima de la CLI (verify_jwt = false de la función)
    functions/
      ingest-tarjeta-email/      # Edge Function: avisos de Gmail, PDFs de billeteras (wallet.ts) y acciones de la app
      _shared/                   # parser y unificación de avisos (TypeScript puro, testeado)
        billeteras/              # adaptadores de billeteras (Naranja X), validaciones y decisiones
  gmail-script/Code.gs           # script de Google Apps Script (se copia a script.google.com)
  docs/avisos-gmail.md           # guía de instalación de la carga automática
  docs/billeteras.md             # guía de la carga de reportes de billeteras
  tests/avisos/, tests/billeteras/  # tests de Vitest
  fixtures/avisos/               # mails de ejemplo saneados (fixtures/raw/ está en .gitignore)
  fixtures/billeteras/           # texto saneado de reportes de billeteras
  public/icons/                  # íconos de la PWA
```

> La lectura de PDF (pdf.js) no se incluye en la instalación inicial de la PWA: se descarga la
> primera vez que usás "Revisión de resúmenes" y después queda en caché.
