/**
 * Gastos Familia — envío de avisos de consumo con tarjeta desde Gmail.
 *
 * Se pega en un proyecto de https://script.google.com creado con la cuenta de
 * Gmail que recibe los avisos (ver docs/avisos-gmail.md). Cada 5 minutos busca
 * los mails de aviso y los manda a la Edge Function `ingest-tarjeta-email`,
 * que crea las compras en la app.
 *
 * Script Properties (Configuración del proyecto -> Propiedades de la secuencia de comandos):
 *   INGEST_URL     https://<proyecto>.supabase.co/functions/v1/ingest-tarjeta-email
 *   INGEST_SECRET  el mismo valor que el secret INGEST_SECRET de Supabase
 *   BACKFILL_DAYS  (opcional) días hacia atrás en la primera corrida. Por defecto 7.
 *   DRY_RUN        (opcional) "1" = la función solo informa qué haría, sin escribir.
 *
 * No marca los mails con etiquetas: Gmail agrupa en un mismo hilo los avisos con
 * igual asunto, y una etiqueta a nivel hilo ocultaría los mails nuevos. En su
 * lugar busca por ventana de tiempo (desde la última corrida OK, menos 1 hora de
 * solape). Que un mismo mail se mande dos veces no es problema: la base lo
 * descarta por su message_id.
 */

var CONSULTA_REMITENTES =
  '{from:avisos-bbva-ar@bbva.com from:alertas@infomistarjetas.com} ' +
  '{subject:"Compra aprobada" subject:"Novedades de tus transacciones"}'
var REMITENTES = ['avisos-bbva-ar@bbva.com', 'alertas@infomistarjetas.com']
var TAMANIO_LOTE = 25
var SOLAPE_SEGUNDOS = 60 * 60
var MAX_IDS_RECORDADOS = 200
var PROP_ULTIMO_OK = 'ULTIMO_OK_EPOCH'
var PROP_IDS = 'IDS_ENVIADOS'

/** Corrida principal (la ejecuta el trigger cada 5 minutos). */
function procesarAvisos() {
  var lock = LockService.getScriptLock()
  if (!lock.tryLock(10 * 1000)) {
    Logger.log('Ya hay una corrida en curso; se saltea esta.')
    return
  }
  try {
    correr_(leerConfig_().dryRun)
  } finally {
    lock.releaseLock()
  }
}

/** Prueba manual: manda los mails de la ventana actual en modo dry run y muestra el resultado en el registro. */
function probarDryRun() {
  correr_(true)
}

/** Crea el trigger de cada 5 minutos (borra antes los anteriores de esta función). */
function instalarTrigger() {
  desinstalarTrigger()
  ScriptApp.newTrigger('procesarAvisos').timeBased().everyMinutes(5).create()
  Logger.log('Trigger instalado: procesarAvisos cada 5 minutos.')
}

/** Apaga el envío automático. */
function desinstalarTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'procesarAvisos') ScriptApp.deleteTrigger(t)
  })
  Logger.log('Triggers de procesarAvisos eliminados.')
}

/** Olvida hasta dónde se procesó: la próxima corrida vuelve a mirar BACKFILL_DAYS hacia atrás. */
function reiniciarMarca() {
  var props = PropertiesService.getScriptProperties()
  props.deleteProperty(PROP_ULTIMO_OK)
  props.deleteProperty(PROP_IDS)
  Logger.log('Marca reiniciada.')
}

// ---------------------------------------------------------------------------

function leerConfig_() {
  var props = PropertiesService.getScriptProperties()
  var url = props.getProperty('INGEST_URL')
  var secreto = props.getProperty('INGEST_SECRET')
  if (!url || !secreto) throw new Error('Faltan las propiedades INGEST_URL o INGEST_SECRET.')
  var dias = parseInt(props.getProperty('BACKFILL_DAYS') || '7', 10)
  return {
    props: props,
    url: url,
    secreto: secreto,
    backfillDias: isNaN(dias) || dias < 0 ? 7 : dias,
    dryRun: props.getProperty('DRY_RUN') === '1',
  }
}

function correr_(dryRun) {
  var cfg = leerConfig_()
  var inicio = Math.floor(Date.now() / 1000)
  var ultimoOk = parseInt(cfg.props.getProperty(PROP_ULTIMO_OK) || '0', 10)
  var desde = ultimoOk > 0 ? ultimoOk - SOLAPE_SEGUNDOS : inicio - cfg.backfillDias * 24 * 60 * 60

  var recordados = JSON.parse(cfg.props.getProperty(PROP_IDS) || '[]')
  var yaEnviado = {}
  recordados.forEach(function (id) { yaEnviado[id] = true })

  var mensajes = buscarMensajes_(desde)
    .filter(function (m) { return dryRun || !yaEnviado[m.message_id] })
  Logger.log('Ventana desde ' + new Date(desde * 1000).toISOString() + ': ' + mensajes.length + ' mail(s) para enviar' + (dryRun ? ' (DRY RUN)' : '') + '.')

  for (var i = 0; i < mensajes.length; i += TAMANIO_LOTE) {
    var lote = mensajes.slice(i, i + TAMANIO_LOTE)
    var respuesta = enviar_(cfg, lote, dryRun)
    if (dryRun) {
      Logger.log(JSON.stringify(respuesta.resultados, null, 2))
      continue
    }
    lote.forEach(function (m) { recordados.push(m.message_id) })
  }

  if (dryRun) return // en dry run no se avanza la marca: la corrida real va a mirar la misma ventana
  if (recordados.length > MAX_IDS_RECORDADOS) recordados = recordados.slice(-MAX_IDS_RECORDADOS)
  cfg.props.setProperty(PROP_IDS, JSON.stringify(recordados))
  cfg.props.setProperty(PROP_ULTIMO_OK, String(inicio))
}

/** Mensajes de aviso recibidos desde `desde` (epoch en segundos), del más viejo al más nuevo. */
function buscarMensajes_(desde) {
  var consulta = CONSULTA_REMITENTES + ' after:' + desde
  var salida = []
  var vistos = {}
  var pagina = 100
  for (var inicio = 0; ; inicio += pagina) {
    var hilos = GmailApp.search(consulta, inicio, pagina)
    hilos.forEach(function (hilo) {
      // Un hilo puede tener avisos viejos: se filtra cada mensaje por fecha y remitente.
      hilo.getMessages().forEach(function (msg) {
        var fecha = msg.getDate()
        if (fecha.getTime() / 1000 < desde) return
        var id = msg.getId()
        if (vistos[id]) return
        var from = msg.getFrom()
        var correo = (from.match(/<([^>]+)>/) || [null, from])[1].trim().toLowerCase()
        if (REMITENTES.indexOf(correo) < 0) return
        vistos[id] = true
        salida.push({
          message_id: id,
          from: from,
          subject: msg.getSubject(),
          date_iso: fecha.toISOString(),
          html: msg.getBody(),
        })
      })
    })
    if (hilos.length < pagina) break
  }
  salida.sort(function (a, b) { return a.date_iso < b.date_iso ? -1 : a.date_iso > b.date_iso ? 1 : 0 })
  return salida
}

/** Manda un lote a la Edge Function. Si no responde 2xx, corta la corrida (se reintenta en la próxima). */
function enviar_(cfg, lote, dryRun) {
  var url = cfg.url + (dryRun ? (cfg.url.indexOf('?') >= 0 ? '&' : '?') + 'dry_run=1' : '')
  var resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': cfg.secreto },
    payload: JSON.stringify({ mensajes: lote }),
    muteHttpExceptions: true,
  })
  var codigo = resp.getResponseCode()
  var texto = resp.getContentText()
  if (codigo < 200 || codigo >= 300) {
    throw new Error('La Edge Function respondió ' + codigo + ': ' + texto.slice(0, 1000))
  }
  return JSON.parse(texto)
}
