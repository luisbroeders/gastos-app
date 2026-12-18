# Carga automática de billeteras digitales (Naranja X)

Los reportes en PDF de **Naranja X** ("Movimientos del mes de tu cuenta") que te mandás por mail se
leen solos y sus operaciones se cargan como movimientos. Usa el mismo script de Gmail y la misma Edge
Function que los avisos de tarjeta ([avisos-gmail.md](avisos-gmail.md)): no hay otro script ni otro
secret.

## Cómo funciona

1. Bajás el reporte desde la app de Naranja X y te lo mandás por mail (o te lo manda tu pareja).
2. El script de Gmail busca mails **de las casillas permitidas** (`WALLET_SENDERS`) **con un PDF adjunto**
   y manda cada PDF a la Edge Function `ingest-tarjeta-email`.
3. La función identifica la billetera **por el contenido** del PDF (no por el asunto ni el nombre del
   archivo), lo lee y lo valida. **Si algo no cierra, no se carga nada.** Los controles son:
   - La suma de ingresos y la de egresos coinciden con los totales del reporte (así se sabe que se
     leyeron todas las filas).
   - Todas las filas tienen fecha, número de operación y monto.

   Los saldos ("Dinero a la fecha" y el saldo final) **no se validan**: Naranja X a veces los
   imprime corridos (por ejemplo, una retención pendiente baja el saldo de las filas siguientes)
   aunque los movimientos estén bien. Si una operación es ingreso o egreso se sabe por su
   descripción (rendimiento, transferencia recibida o enviada, pago con QR).

   Si un reporte falló y se corrige el lector, se puede volver a subir el mismo PDF: la importación
   con error se reemplaza.
4. Cada operación recibe una decisión:

   | Decisión | Qué es |
   |---|---|
   | **Cargada** | Pagos con QR y transferencias a terceros (gastos), transferencias recibidas de terceros (ingresos) y rendimientos |
   | **Vinculada** | Ya la habías cargado a mano: mismo tipo, mismo monto exacto y fecha ±2 días, con un único candidato. No se duplica |
   | **Propia** | Transferencia desde o hacia un **titular propio**. No se carga. Se ve en "Ignoradas (propias)" con el botón **Cargar igual** |
   | **Revisar** | Operación desconocida o transferencia sin nombre |

5. Los **rendimientos diarios** se suman en **un ingreso por cuenta y por mes**, con el nombre del
   titular ("Rendimientos Naranja X - Luis", categoría *Rendimientos / Inversiones*). Cada reporte nuevo
   del mismo mes actualiza ese ingreso.
   - El titular de cada cuenta se toma del encabezado del primer reporte (el primer nombre) y se puede
     cambiar en el Dashboard, en la lista de cuentas. Al cambiarlo se renombran también los rendimientos
     ya cargados de esa cuenta, salvo los que editaste o borraste.
   - Sin titular, el ingreso lleva los últimos 4 dígitos de la cuenta ("Rendimientos Naranja X ···2017").
6. La **categoría** se elige en este orden:
   1. La regla de la contraparte.
   2. La del movimiento manual parecido.
   3. Las palabras clave.
   4. *Sin categoría*, con la marca **Por categorizar**.

### Reportes repetidos

- El reporte es "del mes en curso": podés mandarlo varias veces en el mes. Cada operación se identifica
  por billetera, cuenta y número de operación, así que **solo se procesan las nuevas**.
- El mismo PDF dos veces se reconoce por su hash y no se procesa de nuevo.
- Un movimiento importado que borraste **no vuelve**.
- Uno que editaste **no se toca** (incluido el ingreso mensual de rendimientos).
- Si había **más de un** movimiento manual parecido, se carga igual con la marca **¿Duplicado?** para
  que lo revises.

### Modo de prueba

Cada cuenta empieza **en prueba**: cada reporte queda como *En prueba* con la vista previa de qué se
cargaría, y no se carga nada hasta que tocás **Confirmar y cargar** (o **Descartar**). Cuando el resultado
te convenza, activá **Automática** en la cuenta: desde ahí los reportes se cargan solos.

### Privacidad

- **El PDF no se guarda.** Se lee en memoria y se descarta.
- Se guardan su hash (para detectar repetidos), los **últimos 4 dígitos** de la cuenta y las
  operaciones leídas: fecha, número, descripción, contraparte y monto.
- **Nunca** se guardan el CBU, el número de cuenta completo, el CUIL ni el domicilio.
- Los logs no incluyen datos del PDF.

## Instalación

1. **Migración**: en Supabase → SQL Editor, corré `supabase/migracion_billeteras.sql` y después
   `supabase/migracion_billeteras_titular.sql`.
   - Hacelo **antes** de publicar la versión nueva de la app.
   - También siembra los titulares propios.
2. **Edge Function**: volvé a desplegar `ingest-tarjeta-email`, ahora con los archivos de
   `_shared/billeteras/`:
   ```powershell
   npx supabase functions deploy ingest-tarjeta-email --no-verify-jwt
   ```
3. **Script de Gmail**:
   - Copiá el `gmail-script/Code.gs` nuevo a tu proyecto de Apps Script.
   - Agregá la propiedad `WALLET_SENDERS` con las casillas que pueden mandar reportes, separadas por coma
     (por ejemplo `vos@gmail.com,pareja@gmail.com`). Si la dejás vacía, los PDFs se ignoran.
   - La primera vez, Apps Script pide permiso de nuevo para leer adjuntos.
4. Probá con **`probarDryRun`**: el registro muestra, por cada PDF, la billetera, el período y cuántas
   operaciones irían a cada decisión, sin escribir nada.

## En la app (Dashboard)

- **Billeteras digitales**:
  - Las cuentas, cada una con el interruptor *En prueba / Automática* y el **último reporte procesado**.
  - Los reportes recibidos, con su estado y el detalle de operaciones por decisión.
  - **Subir PDF**, para cargar un reporte a mano sin pasar por el mail.
- **Por categorizar**: lista de los movimientos importados sin categoría, para elegirla en lote.
  - Con *Recordar para la misma contraparte*, la próxima vez se categorizan solos.
- **Titulares propios**: las personas cuyas transferencias son entre cuentas propias.
  - Se reconocen aunque el banco recorte o invierta el nombre ("BROEDERS LUIS MANUE").
  - El titular del reporte siempre cuenta como propio.
- **Reglas por contraparte**: qué categoría recibe cada contraparte. Se aprenden solas al vincular o al
  categorizar en lote.

En la lista de movimientos, los importados muestran **Importado**, y según el caso **Por categorizar** o
**¿Duplicado?**. El botón *Por categorizar (N)* filtra la lista. Editar un movimiento lo marca como
editado a mano: las importaciones no lo vuelven a tocar.

## Limitaciones

- **Cuentas en dólares**: no se leen. Del reporte solo se toma la cuenta en pesos; el bloque de la
  cuenta en dólares se saltea entero (no se valida ni se registra). Los dólares se siguen manejando
  solo en las compras con tarjeta de crédito.
- **Mercado Pago**: todavía no. El registro de adaptadores (`supabase/functions/_shared/billeteras/index.ts`)
  está preparado para sumarlo: se escribe un adaptador con `detect()` y `parse()`, con su fixture y
  sus tests.

## Desarrollo

- **Parser y validaciones**: `supabase/functions/_shared/billeteras/naranjax.ts`.
- **Titulares propios**: `ownership.ts`.
- **Decisiones, vínculos, categorías y rendimientos**: `walletImport.ts`.
- **Tests**: `tests/billeteras/`. El fixture `fixtures/billeteras/naranjax-202612.txt` es solo el texto
  extraído y saneado (sin CUIL, CBU, número de cuenta ni domicilio, y con números de operación
  ficticios). Los PDFs originales van en `fixtures/raw/`, que está en `.gitignore`.
- El texto del fixture tiene una línea por renglón del PDF, con las celdas separadas por `" | "`. Así lo
  produce `pdfToLines()`.
