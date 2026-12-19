# Carga automática de compras desde los avisos de Gmail

Cuando BBVA, Prisma/Payway o la Mastercard de Banco Nación (MisConsultas,
`alertas@misconsultas.com.ar`) mandan un mail de aviso de consumo, la app crea la compra con
tarjeta sola. Funciona así:

```
Gmail ──(cada 5 min)──> Google Apps Script ──POST──> Supabase Edge Function ──> compras_tarjeta
       gmail-script/Code.gs                  ingest-tarjeta-email             (llega a los celulares por el sync)
```

- **Apps Script** corre gratis en tu cuenta de Google y lee tus mails. No hace falta un proyecto de
  Google Cloud ni verificar nada.
- La **Edge Function** lee cada mail, lo une con su "gemelo" de la otra fuente (el mismo consumo
  puede llegar por BBVA y por Prisma) y crea o actualiza la compra. Se autentica con un secreto
  compartido.
- Cada mail queda registrado en `notificaciones_tarjeta`. Lo que no se pudo cargar aparece en
  **Tarjeta → Avisos**.

Todos los comandos son para **PowerShell**, en la carpeta del proyecto.

---

## 0) Antes de empezar

- Node LTS instalado. Probalo con `node --version`.
- Acceso de administrador al proyecto de Supabase **Gastos-App**.
- Saber qué cuenta de Google recibe los avisos.

Los comandos de Supabase se corren con `npx supabase ...`, así que no hace falta instalar la CLI.
La primera vez, `npx` pregunta si querés descargarla: respondé `y`.

## 1) Correr la migración

Corré la migración **antes** de publicar la versión nueva de la app. La app sube los campos nuevos
de las compras, y si las columnas no existen, Supabase las rechaza.

1. Abrí Supabase → **SQL Editor** → **New query**.
2. Si todavía no lo hiciste, pegá y corré `supabase/migracion_moneda_compras.sql` (columna `moneda`).
3. Pegá y corré `supabase/migracion_avisos_gmail.sql`. Hace todo esto:
   - suma a `compras_tarjeta` las columnas `origen`, `cuotas_confirmadas`, `editado_manual`,
     `tarjeta_last4` y `posible_duplicado`;
   - crea las tablas `tarjetas_alias` y `notificaciones_tarjeta`, con sus permisos;
   - crea el trigger que completa la tarjeta de las compras cuando asignás un alias;
   - carga los alias iniciales: `7942` y `7934` → Visa BBVA, `9864` → Mastercard BBVA.

   Para los avisos de Banco Nación, corré también `supabase/migracion_avisos_bna.sql` (suma la fuente
   `bna`) y asigná la terminación de la tarjeta a **Mastercard BNA** en el Dashboard.
4. Verificá los alias:
   ```sql
   select last4, tarjeta from tarjetas_alias where deleted = 0 order by last4;
   ```
5. Anotá el id del household, porque lo vas a necesitar en el paso 3:
   ```sql
   select id, name from households;
   ```

Podés correr la migración más de una vez sin problema.

## 2) Generar el secreto compartido

El secreto se guarda en Supabase y en Apps Script, y nunca va al repo:

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secreto = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
$secreto
```

Copialo a un lugar seguro, por ejemplo tu gestor de contraseñas.

## 3) Desplegar la Edge Function

```powershell
# Abre el navegador para iniciar sesión en Supabase (una sola vez por máquina).
npx supabase login

# Vincula esta carpeta con el proyecto. El "project ref" es la parte de la URL de Supabase
# antes de .supabase.co. Si pide la contraseña de la base, podés dejarla vacía (Enter):
# para desplegar funciones no hace falta.
npx supabase link --project-ref <project-ref>

# Guarda los secrets de la función (reemplazá el uuid por el id del paso 1.5).
npx supabase secrets set INGEST_SECRET=$secreto INGEST_HOUSEHOLD_ID=<uuid-del-household>

# Despliega la función. --no-verify-jwt: no pide el login de un usuario de la app,
# porque se autentica con el header x-ingest-secret.
npx supabase functions deploy ingest-tarjeta-email --no-verify-jwt
```

La URL de la función queda así:
`https://<project-ref>.supabase.co/functions/v1/ingest-tarjeta-email`.

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` los pone Supabase solo: no los cargues.

### Probarla desde la PC, sin escribir nada

Mandale uno de los fixtures en modo `dry_run=1`:

```powershell
$url = 'https://<project-ref>.supabase.co/functions/v1/ingest-tarjeta-email'
# Con .NET y no con Get-Content: en Windows PowerShell 5.1, Get-Content le agrega propiedades
# ocultas al texto y ConvertTo-Json manda "html" como objeto (la función responde 400).
$html = [System.IO.File]::ReadAllText("$PWD\fixtures\avisos\bbva-visa-7942-mercadolibre.html", [System.Text.Encoding]::UTF8)
$json = @{ mensajes = @(@{
  message_id = 'prueba-manual-1'
  from       = 'avisos-bbva-ar@bbva.com'
  subject    = 'Compra aprobada'
  date_iso   = '2026-12-06T20:46:39Z'
  html       = $html
}) } | ConvertTo-Json -Depth 5
try {
  Invoke-RestMethod -Method Post -Uri "$url`?dry_run=1" `
    -Headers @{ 'x-ingest-secret' = $secreto.Trim() } `
    -ContentType 'application/json; charset=utf-8' `
    -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) | ConvertTo-Json -Depth 6
} catch {
  # Muestra el mensaje de la función (PowerShell 5.1 solo dice "Solicitud incorrecta").
  $r = $_.Exception.Response
  "HTTP $([int]$r.StatusCode)"
  (New-Object System.IO.StreamReader($r.GetResponseStream())).ReadToEnd()
}
```

Tiene que responder `"dry_run": true` y un resultado con `"accion": "crear_compra"`, la tarjeta
Visa BBVA y $59.000. Si ya cargaste esa compra a mano, dice `"vincular"`. Si el secreto está mal,
responde `401`.

## 4) Crear el script en Google Apps Script

1. En el navegador, entrá a https://script.google.com **con la cuenta de Gmail que recibe los
   avisos**. Mirá el avatar de arriba a la derecha. Si tenés varias cuentas abiertas, cambiá a la
   correcta desde ese menú: la URL pasa a tener `/u/1/`, `/u/2/`, etc.
2. **Nuevo proyecto**. Ponele de nombre "Gastos - avisos de tarjeta".
3. Borrá el contenido de `Código.gs` y pegá todo `gmail-script/Code.gs`. Guardá con Ctrl+S.
4. Andá a **Configuración del proyecto** (el engranaje) → **Propiedades de la secuencia de
   comandos** → **Agregar propiedad**, y cargá:

   | Propiedad | Valor |
   |---|---|
   | `INGEST_URL` | `https://<project-ref>.supabase.co/functions/v1/ingest-tarjeta-email` |
   | `INGEST_SECRET` | el `$secreto` del paso 2 |
   | `BACKFILL_DAYS` | `7` |
   | `DRY_RUN` | `1` (modo prueba: no escribe nada) |

## 5) Primera prueba con tus mails (dry run)

1. En el editor, elegí la función **`probarDryRun`** en el desplegable de arriba y tocá **Ejecutar**.
2. La primera vez Google pide permisos:
   - **Revisar permisos** → elegí tu cuenta.
   - Va a decir "Google no verificó esta app", porque el script es tuyo. Tocá **Configuración
     avanzada** → **Ir a Gastos - avisos de tarjeta (no seguro)**.
   - Aceptá los permisos de **leer tus mails** y **conectarse a un servicio externo**. El script
     solo lee y no modifica nada en Gmail.
3. Abajo, en **Registro de ejecución**, vas a ver cuántos mails encontró en los últimos 7 días y,
   para cada uno, qué haría la función: `crear_compra`, `vincular` (une un aviso con su gemelo o
   con una compra que cargaste a mano), `registrado_sin_compra`, etc.

Revisá que no aparezcan compras duplicadas de cosas que ya cargaste a mano. Una compra manual se
vincula sola si es de la misma tarjeta (o la dejaste vacía) y coinciden al menos 2 de 3: comercio,
fecha y monto (ver "Reglas que aplica la función").

## 6) Activarlo

1. En **Propiedades de la secuencia de comandos**, cambiá `DRY_RUN` a `0`, o borrala.
2. Elegí **`procesarAvisos`** y tocá **Ejecutar** una vez. Esto procesa de verdad los últimos 7 días.
3. Abrí la app → **Tarjeta**:
   - en **Compras**, las compras nuevas tienen el ícono de un sobre;
   - en **Avisos**, debería decir "Último aviso procesado: …" y figurar lo que quedó por revisar.
4. Elegí **`instalarTrigger`** y tocá **Ejecutar**. Desde ahora corre solo cada 5 minutos. Lo podés
   ver en **Activadores** (el reloj de la izquierda).

## Apagarlo si algo sale mal

- **Cortar el envío:** ejecutá **`desinstalarTrigger`** en Apps Script. No llega nada más.
- **Volver a modo prueba:** poné `DRY_RUN` en `1`.
- **Deshacer las compras creadas por avisos** (opcional, desde el SQL Editor). Las borra con
  borrado lógico, así que desaparecen también de los celulares:
  ```sql
  -- Primero miralas:
  select fecha, descripcion, monto, moneda, tarjeta from compras_tarjeta
   where origen = 'email' and deleted = 0 order by fecha desc;
  -- Y si querés borrarlas:
  update compras_tarjeta set deleted = 1, updated_at = now()
   where origen = 'email' and deleted = 0 and editado_manual = false;
  ```
  Los avisos ya procesados no se vuelven a procesar. Si después querés reprocesarlos, borrá también
  sus filas de `notificaciones_tarjeta` y ejecutá **`reiniciarMarca`** en Apps Script.
- **Un aviso quedó afuera de la ventana** (por ejemplo, llegó antes de activar un remitente nuevo):
  ejecutá **`procesarUltimas24Horas`** en Apps Script. Manda los avisos de las últimas 24 horas,
  muestra el resultado en el registro y no mueve la marca. Los que ya estaban procesados no se
  duplican.

## Cómo saber si sigue funcionando

- **Tarjeta → Avisos** muestra "Último aviso procesado". Si pasan más de 48 horas sin avisos, el
  texto se pone amarillo.
- En Apps Script, **Ejecuciones** muestra cada corrida y sus errores. Si la función responde algo
  que no es 2xx, el script no avanza y lo reintenta en la próxima corrida.
- En Supabase, **Edge Functions → ingest-tarjeta-email → Logs**.

## Reglas que aplica la función

- Solo crea compras de **tarjeta de crédito** con consumo **autorizado o aprobado**. Los avisos de
  débito, rechazo, anulación, devolución o con una plantilla desconocida quedan en
  **Avisos por revisar**, sin crear nada.
- **Sin duplicados:** un aviso es el mismo consumo que una compra existente (creada por el aviso
  de la otra fuente o cargada a mano) si se cumplen todas estas condiciones:
  - **misma tarjeta:** los mismos últimos 4, o la tarjeta del alias; también sirve una compra sin
    tarjeta;
  - coinciden **al menos 2 de 3**:
    - **comercio/descripción**, parecidos: "MERPAGO*MERCADOLIB" ~ "Mercado Libre", pero
      "MERPAGO*CARREFOUR" no ~ "MERPAGO*SHELL";
    - **fecha**, el mismo día sin importar la hora;
    - **monto**, en la misma moneda, con hasta $1 o US$ 0,01 de diferencia;
  - las fechas están a **3 días o menos**. Así, una suscripción no se confunde con la del mes
    anterior.

  En ese caso el aviso se vincula a la compra y no crea otra. Si hay varias candidatas, gana la que
  coincide en más datos y después la más cercana en hora, fecha y monto. Funciona sin importar el
  orden en que lleguen BBVA y Prisma. Dos avisos de la **misma** fuente son siempre dos compras
  distintas.
- BBVA no informa cuotas: la compra queda con la marca "¿cuotas?" hasta que llega el aviso de Prisma
  o la editás. Banco Nación sí las informa ("Cantidad cuotas").
- Excepción: las suscripciones y servicios digitales (Spotify, YouTube/Google, Netflix, Disney, HBO,
  Amazon Prime, Apple, Microsoft/Xbox, Anthropic, OpenAI, etc.) entran siempre en **1 cuota
  confirmada**. La lista está en `SUBSCRIPTION_MERCHANTS`, en
  `supabase/functions/_shared/unificarAviso.ts`; para sumar un servicio hay que agregarlo ahí y
  volver a desplegar la función.
- Banco Nación manda un solo aviso por consumo (no tiene gemelo). Solo se carga el tipo de movimiento
  **COMPRA** con estado **APROBADA**; una anulación o un rechazo se registran sin crear nada, y otro
  tipo de movimiento queda en **Tarjeta → Avisos** para revisar. Una compra cargada a mano nunca se modifica: el aviso solo se vincula.
- Si editaste una compra, los avisos posteriores no la modifican. Si la borraste, no la vuelven a
  crear.
- Las compras en **dólares** (`U$S`, `US$`, `USD`) se cargan igual que una compra en dólares hecha
  a mano: en dólares, en 1 pago y sin convertir.
- Si una terminación no tiene alias, la compra queda sin tarjeta. Para asignarla, usá
  **Tarjeta → Avisos** o el **Dashboard**: se completan solas todas las compras con esa terminación.

## Tests

El parser y la unificación están en `supabase/functions/_shared/` (TypeScript sin Deno). Se prueban
con los fixtures saneados de `fixtures/avisos/`:

```powershell
npm test             # Vitest
npm run test:tipos   # chequeo de tipos del código compartido
```

Los `.eml` originales van en `fixtures/raw/`, que está en `.gitignore` porque tienen datos personales.
