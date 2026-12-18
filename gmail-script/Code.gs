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
 *   WALLET_SENDERS (optional) comma-separated mailboxes allowed to send wallet PDF
 *                  reports (e.g. your own and your partner's). Empty = wallet PDFs off.
 *                  See docs/billeteras.md.
 *
 * No marca los mails con etiquetas: Gmail agrupa en un mismo hilo los avisos con
 * igual asunto, y una etiqueta a nivel hilo ocultaría los mails nuevos. En su
 * lugar busca por ventana de tiempo (desde la última corrida OK, menos 1 hora de
 * solape). Que un mismo mail se mande dos veces no es problema: la base lo
 * descarta por su message_id.
 */

var CONSULTA_REMITENTES =
  '{from:avisos-bbva-ar@bbva.com from:alertas@infomistarjetas.com from:alertas@misconsultas.com.ar} ' +
  '{subject:"Compra aprobada" subject:"Novedades de tus transacciones" subject:"Aviso de consumo con tarjeta"}'
var REMITENTES = ['avisos-bbva-ar@bbva.com', 'alertas@infomistarjetas.com', 'alertas@misconsultas.com.ar']
var TAMANIO_LOTE = 25
var SOLAPE_SEGUNDOS = 60 * 60
var MAX_IDS_RECORDADOS = 200
var PROP_ULTIMO_OK = 'ULTIMO_OK_EPOCH'
var PROP_IDS = 'IDS_ENVIADOS'
// Wallet PDF reports: one attachment per request (PDFs travel as base64).
var PROP_WALLET_IDS = 'WALLET_IDS_SENT'
var MAX_PDF_BYTES = 5 * 1024 * 1024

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

/**
 * Manual run: sends the card notices of the last 24 hours, even if they are older
 * than the last run. Notices already processed are never duplicated. It does
 * not move the last-run mark and does not send wallet PDFs. The result is logged.
 */
function procesarUltimas24Horas() {
  var lock = LockService.getScriptLock()
  if (!lock.tryLock(10 * 1000)) {
    Logger.log('Ya hay una corrida en curso; probá de nuevo en un minuto.')
    return
  }
  try {
    correr_(leerConfig_().dryRun, Math.floor(Date.now() / 1000) - 24 * 60 * 60)
  } finally {
    lock.releaseLock()
  }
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
    walletSenders: (props.getProperty('WALLET_SENDERS') || '')
      .split(',')
      .map(function (s) { return s.trim().toLowerCase() })
      .filter(function (s) { return s.indexOf('@') > 0 }),
  }
}

function correr_(dryRun, forcedSince) {
  var cfg = leerConfig_()
  var inicio = Math.floor(Date.now() / 1000)
  var ultimoOk = parseInt(cfg.props.getProperty(PROP_ULTIMO_OK) || '0', 10)
  var desde = forcedSince || (ultimoOk > 0 ? ultimoOk - SOLAPE_SEGUNDOS : inicio - cfg.backfillDias * 24 * 60 * 60)

  var recordados = JSON.parse(cfg.props.getProperty(PROP_IDS) || '[]')
  var yaEnviado = {}
  recordados.forEach(function (id) { yaEnviado[id] = true })

  var mensajes = buscarMensajes_(desde)
    .filter(function (m) { return dryRun || !yaEnviado[m.message_id] })
  Logger.log('Ventana desde ' + new Date(desde * 1000).toISOString() + ': ' + mensajes.length + ' mail(s) para enviar' + (dryRun ? ' (DRY RUN)' : '') + '.')

  for (var i = 0; i < mensajes.length; i += TAMANIO_LOTE) {
    var lote = mensajes.slice(i, i + TAMANIO_LOTE)
    var respuesta = enviar_(cfg, lote, dryRun)
    if (dryRun || forcedSince) Logger.log(JSON.stringify(respuesta.resultados, null, 2))
    if (dryRun) {
      continue
    }
    lote.forEach(function (m) { recordados.push(m.message_id) })
  }

  if (!dryRun) {
    if (recordados.length > MAX_IDS_RECORDADOS) recordados = recordados.slice(-MAX_IDS_RECORDADOS)
    cfg.props.setProperty(PROP_IDS, JSON.stringify(recordados))
  }

  if (forcedSince) return // manual run: no wallet PDFs and the mark is not moved
  sendWalletPdfs_(cfg, desde, dryRun)

  if (dryRun) return // en dry run no se avanza la marca: la corrida real va a mirar la misma ventana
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

// ---------------------------------------------------------------------------
// Wallet PDF reports (Naranja X, ...). Hard filter here: the sender is in
// WALLET_SENDERS and the mail has a PDF attachment. Which wallet it is (if any)
// is decided by the Edge Function from the PDF content, never by the subject.
// ---------------------------------------------------------------------------

/** Sends the PDF attachments received since `since` (epoch seconds) from the allowed senders. */
function sendWalletPdfs_(cfg, since, dryRun) {
  if (cfg.walletSenders.length === 0) return
  var remembered = JSON.parse(cfg.props.getProperty(PROP_WALLET_IDS) || '[]')
  var alreadySent = {}
  remembered.forEach(function (k) { alreadySent[k] = true })

  var attachments = findWalletPdfs_(cfg.walletSenders, since).filter(function (a) {
    return dryRun || !alreadySent[a.message_id + '#' + a.adjunto_indice]
  })
  Logger.log('Wallet PDFs to send' + (dryRun ? ' (DRY RUN)' : '') + ': ' + attachments.length + '.')

  attachments.forEach(function (a) {
    var answer = sendBatch_(cfg, { adjuntos: [a] }, dryRun)
    // Only the outcome is logged (state, wallet, period, counts), never the PDF content.
    Logger.log(JSON.stringify(answer.resultados))
    if (!dryRun) {
      remembered.push(a.message_id + '#' + a.adjunto_indice)
      if (remembered.length > MAX_IDS_RECORDADOS) remembered = remembered.slice(-MAX_IDS_RECORDADOS)
      cfg.props.setProperty(PROP_WALLET_IDS, JSON.stringify(remembered))
    }
  })
}

/** PDF attachments from the allowed senders received since `since`, oldest first. */
function findWalletPdfs_(senders, since) {
  var query = '{' + senders.map(function (s) { return 'from:' + s }).join(' ') + '} has:attachment filename:pdf after:' + since
  var out = []
  var seen = {}
  var page = 50
  for (var start = 0; ; start += page) {
    var threads = GmailApp.search(query, start, page)
    threads.forEach(function (thread) {
      thread.getMessages().forEach(function (msg) {
        var date = msg.getDate()
        if (date.getTime() / 1000 < since) return
        var id = msg.getId()
        if (seen[id]) return
        seen[id] = true
        var from = msg.getFrom()
        var address = (from.match(/<([^>]+)>/) || [null, from])[1].trim().toLowerCase()
        if (senders.indexOf(address) < 0) return
        msg.getAttachments({ includeInlineImages: false }).forEach(function (att, index) {
          var name = att.getName() || ''
          var isPdf = att.getContentType() === 'application/pdf' || /\.pdf$/i.test(name)
          if (!isPdf || att.getSize() > MAX_PDF_BYTES) return
          out.push({
            message_id: id,
            adjunto_indice: index,
            from: from,
            subject: msg.getSubject(),
            date_iso: date.toISOString(),
            nombre_archivo: name,
            pdf_base64: Utilities.base64Encode(att.getBytes()),
          })
        })
      })
    })
    if (threads.length < page) break
  }
  out.sort(function (a, b) { return a.date_iso < b.date_iso ? -1 : a.date_iso > b.date_iso ? 1 : 0 })
  return out
}

/** Posts a JSON body to the Edge Function; throws on non-2xx so the run is retried. */
function sendBatch_(cfg, body, dryRun) {
  var url = cfg.url + (dryRun ? (cfg.url.indexOf('?') >= 0 ? '&' : '?') + 'dry_run=1' : '')
  var resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': cfg.secreto },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  })
  var code = resp.getResponseCode()
  var text = resp.getContentText()
  if (code < 200 || code >= 300) throw new Error('Edge Function answered ' + code + ': ' + text.slice(0, 500))
  return JSON.parse(text)
}
