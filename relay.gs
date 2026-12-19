/* ===== Glyco Direct : relais LibreLinkUp (Google Apps Script) =====
   Ce petit script lit ta dernière glycémie sur LibreLinkUp et la renvoie à l'appli.
   Il tourne dans TON compte Google. Non officiel : Abbott peut le bloquer à tout moment.
   Ne remplace JAMAIS l'appli FreeStyle LibreLink et ses alarmes. */

// ========= À REMPLIR (entre les guillemets) =========
var EMAIL = 'ton-email-librelinkup@exemple.com';
var PASSWORD = 'ton-mot-de-passe-librelinkup';
var SECRET = '__SECRET__';          // déjà rempli par l'appli, ne pas changer
var LLU_VERSION = '4.16.0';         // à augmenter si LibreLinkUp refuse la connexion
// ====================================================

function doGet(e) {
  var out;
  try {
    if (!e || !e.parameter || e.parameter.k !== SECRET) throw new Error('Code secret incorrect');
    out = getData_();
  } catch (err) {
    out = { ok: false, error: String(err && err.message ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function getData_() {
  var s = session_(false);
  var res = call_(s, 'get', '/llu/connections');
  if (res.code === 401) { s = session_(true); res = call_(s, 'get', '/llu/connections'); }
  var j = parse_(res);
  if (!j.data || !j.data.length) throw new Error("Aucun partage LibreLinkUp : dans LibreLink, partage ta glycémie avec ton compte LibreLinkUp, puis accepte l'invitation.");
  var c = j.data[0];
  var res2 = call_(s, 'get', '/llu/connections/' + c.patientId + '/graph');
  var g = parse_(res2);
  var conn = (g.data && g.data.connection) || c;
  var m = conn.glucoseMeasurement || c.glucoseMeasurement;
  if (!m) throw new Error('Pas encore de mesure : vérifie que le capteur est actif.');
  var graph = [];
  var arr = (g.data && g.data.graphData) || [];
  for (var i = 0; i < arr.length; i++) {
    var t = parseTime_(arr[i].FactoryTimestamp);
    var v = arr[i].ValueInMgPerDl;
    if (t && v) graph.push({ t: t, v: v });
  }
  return {
    ok: true,
    value: m.ValueInMgPerDl,
    trend: m.TrendArrow || 0,
    ts: parseTime_(m.FactoryTimestamp),
    isHigh: !!m.isHigh,
    isLow: !!m.isLow,
    targetLow: conn.targetLow || null,
    targetHigh: conn.targetHigh || null,
    name: conn.firstName || '',
    graph: graph,
    fetchedAt: new Date().toISOString()
  };
}

function host_() {
  return CacheService.getScriptCache().get('host') || 'https://api.libreview.io';
}

function headers_(tok, acct) {
  var h = { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Cache-Control': 'no-cache', 'product': 'llu.android', 'version': LLU_VERSION };
  if (tok) { h['Authorization'] = 'Bearer ' + tok; h['account-id'] = sha256_(acct); }
  return h;
}

function call_(s, method, path) {
  var r = UrlFetchApp.fetch(s.host + path, { method: method, headers: headers_(s.tok, s.acct), muteHttpExceptions: true });
  return { code: r.getResponseCode(), text: r.getContentText() };
}

function parse_(res) {
  if (res.code === 429) throw new Error('Trop de demandes : attends quelques minutes.');
  if (res.code >= 400) throw new Error('LibreLinkUp a répondu ' + res.code);
  var j;
  try { j = JSON.parse(res.text); } catch (e) { throw new Error('Réponse LibreLinkUp illisible'); }
  return j;
}

function session_(force) {
  var cache = CacheService.getScriptCache();
  if (!force) {
    var tok = cache.get('tok'), acct = cache.get('acct');
    if (tok && acct) return { host: host_(), tok: tok, acct: acct };
  }
  var host = 'https://api.libreview.io';
  for (var round = 0; round < 3; round++) {
    var r = UrlFetchApp.fetch(host + '/llu/auth/login', {
      method: 'post', headers: headers_(null, null), contentType: 'application/json',
      payload: JSON.stringify({ email: EMAIL, password: PASSWORD }), muteHttpExceptions: true
    });
    if (r.getResponseCode() === 429) throw new Error('Trop de connexions : attends quelques minutes.');
    var j;
    try { j = JSON.parse(r.getContentText()); } catch (e) { throw new Error('Connexion LibreLinkUp illisible (code ' + r.getResponseCode() + ')'); }
    if (j.data && j.data.redirect && j.data.region) { host = 'https://api-' + j.data.region + '.libreview.io'; continue; }
    if (j.status === 2) throw new Error('E-mail ou mot de passe LibreLinkUp incorrect');
    if (j.status === 4 || (j.data && j.data.step)) throw new Error("LibreLinkUp demande d'accepter de nouvelles conditions : ouvre l'appli LibreLinkUp sur ton téléphone et accepte-les.");
    if (j.status !== 0 || !j.data || !j.data.authTicket) throw new Error('Connexion refusée par LibreLinkUp (version ' + LLU_VERSION + ' trop ancienne ?)');
    cache.put('tok', j.data.authTicket.token, 21000);
    cache.put('acct', j.data.user.id, 21000);
    cache.put('host', host, 21000);
    return { host: host, tok: j.data.authTicket.token, acct: j.data.user.id };
  }
  throw new Error('Trop de redirections LibreLinkUp');
}

function sha256_(str) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  var s = '';
  for (var i = 0; i < b.length; i++) { var v = (b[i] < 0 ? b[i] + 256 : b[i]).toString(16); s += (v.length === 1 ? '0' : '') + v; }
  return s;
}

// "12/19/2026 2:45:03 PM" (heure UTC) -> "2026-12-19T14:45:03.000Z"
function parseTime_(str) {
  if (!str) return null;
  var m = String(str).match(/(\d+)\/(\d+)\/(\d+),?\s+(\d+):(\d+)(?::(\d+))?\s*([AaPp][Mm])?/);
  if (!m) return null;
  var mo = +m[1], d = +m[2], y = +m[3], h = +m[4], mi = +m[5], se = +(m[6] || 0);
  if (m[7]) { var pm = m[7].toLowerCase() === 'pm'; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  return new Date(Date.UTC(y, mo - 1, d, h, mi, se)).toISOString();
}
