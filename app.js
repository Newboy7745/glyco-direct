/* Glyco Direct — second écran de glycémie (lecture via LibreLinkUp), avec voix. Ne remplace jamais FreeStyle LibreLink. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } };
  const CFG_KEY = 'glycodirect.cfg', LAST_KEY = 'glycodirect.last';
  const DEFAULTS = { relay: '', secret: '', unit: 'mgdl', low: 70, high: 230, speakOnOpen: true, alerts: true, rate: 1, demo: false, wake: true };
  let cfg = Object.assign({}, DEFAULTS);
  try { Object.assign(cfg, JSON.parse(LS(CFG_KEY) || '{}')); } catch (e) { /* ignore */ }
  const saveCfg = () => LS(CFG_KEY, JSON.stringify(cfg));

  const S = { reading: null, status: 'idle', err: '', heard: '', listening: false, speaking: false, now: Date.now(), busy: false, firstDone: false, alertAt: 0, alertZone: '' };
  try { const l = JSON.parse(LS(LAST_KEY) || 'null'); if (l && l.value) S.reading = l; } catch (e) { /* ignore */ }

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const TREND = { 1: ['⬇️', 'en baisse rapide'], 2: ['↘️', 'en baisse'], 3: ['➡️', 'stable'], 4: ['↗️', 'en hausse'], 5: ['⬆️', 'en hausse rapide'] };

  /* ---------- unités ---------- */
  function show(v) { if (v == null) return '–'; if (cfg.unit === 'gl') return (v / 100).toFixed(2).replace('.', ','); if (cfg.unit === 'mmol') return (v / 18.016).toFixed(1).replace('.', ','); return String(Math.round(v)); }
  const unitLabel = () => (cfg.unit === 'gl' ? 'g/L' : cfg.unit === 'mmol' ? 'mmol/L' : 'mg/dL');
  const unitSpoken = () => (cfg.unit === 'gl' ? 'gramme par litre' : cfg.unit === 'mmol' ? 'millimoles par litre' : '');
  const spokenNum = (v) => show(v);

  /* ---------- zones et âge ---------- */
  const ageMin = (r) => (r && r.ts ? Math.max(0, Math.floor((S.now - r.ts) / 60000)) : null);
  function zoneOf(v) { if (v == null) return 'none'; if (v < cfg.low) return 'bad'; if (v > cfg.high) return 'warn'; return 'good'; }
  const ZTXT = { bad: 'Basse', warn: 'Haute', good: 'Dans tes seuils', none: 'Pas de valeur' };

  /* ---------- récupération des données ---------- */
  function demoReading() {
    const now = Date.now(); const f = (t) => 140 + 70 * Math.sin(t / 5400000) + 25 * Math.sin(t / 1500000 + 1);
    const graph = []; for (let t = now - 12 * 3600000; t <= now - 60000; t += 300000) graph.push({ t, v: Math.round(f(t)) });
    const v = Math.round(f(now - 60000)), pv = f(now - 360000);
    const d = v - pv; const trend = d < -12 ? 1 : d < -4 ? 2 : d < 4 ? 3 : d < 12 ? 4 : 5;
    return { value: v, trend, ts: now - 60000, graph, demo: true };
  }
  async function fetchReading() {
    if (cfg.demo) { S.reading = demoReading(); S.status = 'ok'; S.err = ''; return; }
    if (!cfg.relay) { S.status = 'setup'; return; }
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 25000);
    try {
      const url = cfg.relay + (cfg.relay.indexOf('?') >= 0 ? '&' : '?') + 'k=' + encodeURIComponent(cfg.secret) + '&_=' + Date.now();
      const res = await fetch(url, { cache: 'no-store', signal: ctl.signal });
      if (!res.ok) throw new Error('Le relais a répondu ' + res.status);
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || 'Réponse inattendue');
      S.reading = { value: j.value, trend: j.trend, ts: j.ts ? Date.parse(j.ts) : null, graph: (j.graph || []).map((p) => ({ t: Date.parse(p.t), v: p.v })).filter((p) => p.t && p.v), demo: false };
      S.status = 'ok'; S.err = ''; LS(LAST_KEY, JSON.stringify(S.reading));
    } catch (e) {
      S.status = 'error';
      S.err = e && e.name === 'AbortError' ? 'Pas de réponse du relais (trop long).' : (e && e.message === 'Failed to fetch' ? 'Pas de connexion ou relais introuvable.' : (e && e.message) || 'Erreur');
    } finally { clearTimeout(to); }
  }
  async function refresh(force) {
    if (S.busy) return; S.busy = true; S.now = Date.now(); render();
    await fetchReading(); S.busy = false; S.now = Date.now(); render(); checkAlert();
    if (!S.firstDone) { S.firstDone = true; if (cfg.speakOnOpen && S.status === 'ok') speakReading(); }
    return force;
  }

  /* ---------- voix ---------- */
  function frVoice() { const v = (window.speechSynthesis && speechSynthesis.getVoices()) || []; return v.find((x) => /^fr[-_]FR/i.test(x.lang)) || v.find((x) => /^fr/i.test(x.lang)) || null; }
  function sayText(r) {
    if (!r || r.value == null) return "Je n'ai pas de valeur pour le moment. Regarde ton capteur avec FreeStyle LibreLink.";
    const m = ageMin(r); const z = zoneOf(r.value); const tr = TREND[r.trend] ? ', ' + TREND[r.trend][1] : '';
    const val = spokenNum(r.value) + (unitSpoken() ? ' ' + unitSpoken() : '');
    const when = m == null ? '' : m < 1 ? " Mesure à l'instant." : ' Mesure d\'il y a ' + m + ' minute' + (m > 1 ? 's' : '') + '.';
    if (m != null && m >= 10) return 'Attention, la dernière valeur date de ' + m + ' minutes. Elle était de ' + val + tr + '. Vérifie avec ton capteur dans FreeStyle LibreLink.';
    if (z === 'bad') return 'Attention, glycémie basse : ' + val + tr + '.' + when;
    if (z === 'warn') return 'Attention, glycémie haute : ' + val + tr + '.' + when;
    return 'Ta glycémie est de ' + val + tr + '.' + when;
  }
  let pendingSpeech = null, speakSeq = 0, lastSpoke = 0, lastTrigger = 0;
  const keep = []; // on garde l'énoncé en mémoire : sinon Chrome peut ne jamais dire « terminé » et l'écoute resterait bloquée
  const LISTEN_MSG = 'Je t\'écoute… dis « glycémie ».';
  function speak(text) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) { resolve(false); return; }
      const id = ++speakSeq; const t0 = Date.now();
      const u = new SpeechSynthesisUtterance(text); u.lang = 'fr-FR'; u.rate = cfg.rate; const v = frVoice(); if (v) u.voice = v;
      keep.push(u); if (keep.length > 5) keep.shift();
      let done = false, started = false, watch = null;
      const fin = (ok, why) => {
        if (done) return; done = true; clearInterval(watch);
        if (id === speakSeq) { S.speaking = false; lastSpoke = Date.now(); resumeListen(); }
        if (!ok && why === 'not-allowed' && id === speakSeq) { pendingSpeech = text; $('#tapSpeak').hidden = false; }
        resolve(ok);
      };
      u.onstart = () => { started = true; };
      u.onend = () => fin(true);
      u.onerror = (ev) => { const er = ev && ev.error; if (er === 'canceled' || er === 'interrupted') fin(true); else fin(false, er); };
      S.speaking = true; pauseListen();
      try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      setTimeout(() => { if (done) return; try { speechSynthesis.speak(u); } catch (e) { fin(false); } }, 120);
      // gardien : si le navigateur ne signale jamais la fin, on la détecte nous-mêmes
      watch = setInterval(() => {
        const busy = speechSynthesis.speaking || speechSynthesis.pending; const el = Date.now() - t0;
        if (!busy && el > 1800) fin(started, started ? undefined : 'not-allowed');
        else if (el > 40000) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } fin(true); }
      }, 400);
    });
  }
  function speakReading() { return speak(sayText(S.reading)); }
  $('#tapBtn').addEventListener('click', () => { $('#tapSpeak').hidden = true; const t = pendingSpeech; pendingSpeech = null; speak(t || sayText(S.reading)); });

  /* ---------- écoute vocale (appli ouverte) ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, wake = null, paused = false, recRunning = false, watchT = null;
  function startListen() {
    if (!SR) { toast("Ton navigateur ne gère pas l'écoute. Utilise Chrome."); return; }
    S.listening = true; S.heard = LISTEN_MSG; render(); lockScreen(); makeRec();
    clearInterval(watchT); // gardien : relance l'écoute si elle s'est arrêtée toute seule
    watchT = setInterval(() => { if (S.listening && !paused && !S.speaking && !recRunning) makeRec(); }, 1500);
  }
  function makeRec() {
    try { if (rec) { rec.onend = null; rec.onerror = null; rec.onresult = null; rec.abort(); } } catch (e) { /* ignore */ }
    recRunning = false;
    rec = new SR(); rec.lang = 'fr-FR'; rec.continuous = true; rec.interimResults = false;
    rec.onstart = () => { recRunning = true; };
    rec.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) onHeard(e.results[i][0].transcript); };
    rec.onerror = (ev) => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { stopListen(); toast('Micro refusé : autorise-le dans les réglages du site.'); } else if (ev.error !== 'no-speech' && ev.error !== 'aborted' && S.listening && !S.speaking) { S.heard = '⚠️ Micro : ' + ev.error + ' (je réessaie)'; render(); } };
    rec.onend = () => { recRunning = false; setTimeout(() => { if (S.listening && !paused && !S.speaking && !recRunning) makeRec(); }, 300); };
    try { rec.start(); } catch (e) { recRunning = false; }
  }
  function stopListen() { S.listening = false; clearInterval(watchT); try { if (rec) { rec.onend = null; rec.onerror = null; rec.onresult = null; rec.abort(); } } catch (e) { /* ignore */ } rec = null; recRunning = false; S.heard = ''; releaseScreen(); render(); }
  function pauseListen() { paused = true; recRunning = false; try { if (rec) rec.abort(); } catch (e) { /* ignore */ } if (S.listening) { S.heard = '🔊 Je parle…'; render(); } }
  function resumeListen() {
    paused = false;
    if (S.listening) { S.heard = LISTEN_MSG; render(); setTimeout(() => { if (S.listening && !paused && !S.speaking) makeRec(); }, 350); }
  }
  async function onHeard(t) {
    const now = Date.now();
    if (S.speaking || now - lastSpoke < 1200) return; // on ignore l'écho de sa propre voix
    S.heard = '« ' + t.trim() + ' »'; render();
    const n = norm(t);
    if (/(arrete|stop|tais.?toi|silence)/.test(n)) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } return; }
    if (/(glyc|glucos|sucre|taux|combien|repete|encore|dis.?moi|ca en est ou)/.test(n)) {
      if (now - lastTrigger < 1500) return; lastTrigger = now;
      await refresh(true); speakReading();
    }
  }
  async function lockScreen() { try { if (cfg.wake && 'wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) { wake = null; } }
  function releaseScreen() { try { if (wake) wake.release(); } catch (e) { /* ignore */ } wake = null; }

  /* ---------- alertes (appli ouverte uniquement) ---------- */
  function checkAlert() {
    const r = S.reading; if (!cfg.alerts || !r || S.status !== 'ok' || document.hidden) return;
    const m = ageMin(r); if (m != null && m >= 10) return;
    const z = zoneOf(r.value); if (z !== 'bad' && z !== 'warn') { S.alertZone = ''; return; }
    const now = Date.now(); if (S.alertZone === z && now - S.alertAt < 10 * 60000) return;
    S.alertZone = z; S.alertAt = now;
    try { if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]); } catch (e) { /* ignore */ }
    speakReading();
  }

  /* ---------- interface ---------- */
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3000); }

  function chart(r) {
    const W = 560, H = 230, L = 46, R = 14, T = 14, B = 30; const now = S.now; const t0 = now - 12 * 3600000;
    const pts = (r.graph || []).filter((p) => p.t >= t0);
    if (r.ts && r.value) pts.push({ t: r.ts, v: r.value });
    if (pts.length < 2) return '<p class="muted">Pas encore assez de points pour la courbe.</p>';
    const maxv = Math.max(...pts.map((p) => p.v), cfg.high + 20); const y0 = 40, y1 = Math.ceil(maxv / 20) * 20;
    const X = (t) => L + (t - t0) / (now - t0) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    let g = '<rect x="' + L + '" y="' + Y(cfg.high).toFixed(1) + '" width="' + (W - L - R) + '" height="' + (Y(cfg.low) - Y(cfg.high)).toFixed(1) + '" fill="#18a564" opacity=".13"/>';
    g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(cfg.low).toFixed(1) + '" y2="' + Y(cfg.low).toFixed(1) + '" stroke="#e5484d" stroke-dasharray="6 5" stroke-width="2"/><line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(cfg.high).toFixed(1) + '" y2="' + Y(cfg.high).toFixed(1) + '" stroke="#ff9a3c" stroke-dasharray="6 5" stroke-width="2"/>';
    g += '<text x="' + (L - 6) + '" y="' + (Y(cfg.low) + 5).toFixed(1) + '" font-size="15" text-anchor="end" fill="#c9302f" font-weight="700">' + show(cfg.low) + '</text><text x="' + (L - 6) + '" y="' + (Y(cfg.high) + 5).toFixed(1) + '" font-size="15" text-anchor="end" fill="#c9701a" font-weight="700">' + show(cfg.high) + '</text>';
    [[-12, '−12 h'], [-6, '−6 h'], [0, 'maint.']].forEach(([h, l]) => { const x = X(now + h * 3600000); g += '<text x="' + Math.min(W - R, Math.max(L, x)).toFixed(1) + '" y="' + (H - 8) + '" font-size="15" fill="#5d6890" text-anchor="' + (h === 0 ? 'end' : h === -12 ? 'start' : 'middle') + '">' + l + '</text>'; });
    pts.sort((a, b) => a.t - b.t);
    const path = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join('');
    const last = pts[pts.length - 1]; const zc = { good: '#18a564', warn: '#ff9a3c', bad: '#e5484d', none: '#9aa5c4' }[zoneOf(last.v)];
    g += '<path d="' + path + '" fill="none" stroke="#7a5cf0" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/><circle cx="' + X(last.t).toFixed(1) + '" cy="' + Y(last.v).toFixed(1) + '" r="8" fill="' + zc + '" stroke="#fff" stroke-width="3"/>';
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Glycémie sur 12 heures">' + g + '</svg>';
  }
  function statsHtml(r) {
    const t0 = S.now - 12 * 3600000; const vs = (r.graph || []).filter((p) => p.t >= t0).map((p) => p.v); if (r.value) vs.push(r.value);
    if (vs.length < 2) return '';
    const mn = Math.min(...vs), mx = Math.max(...vs), av = vs.reduce((a, b) => a + b, 0) / vs.length, inr = Math.round(100 * vs.filter((v) => v >= cfg.low && v <= cfg.high).length / vs.length);
    return '<div class="stats"><div><b>' + show(mn) + '</b>mini</div><div><b>' + show(mx) + '</b>maxi</div><div><b>' + show(av) + '</b>moyenne</div><div><b>' + inr + ' %</b>dans tes seuils</div></div>';
  }

  const INST_KEY = 'glycodirect.installed';
  const standalone = () => ['standalone', 'minimal-ui', 'window-controls-overlay'].some((m) => window.matchMedia('(display-mode: ' + m + ')').matches) || navigator.standalone === true;
  if (standalone()) LS(INST_KEY, '1');
  const installed = () => standalone() || LS(INST_KEY) === '1';
  try { if (navigator.getInstalledRelatedApps) navigator.getInstalledRelatedApps().then((a) => { if (a && a.length) { LS(INST_KEY, '1'); render(); } }).catch(() => {}); } catch (e) { /* ignore */ }
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; LS(INST_KEY, null); render(); });
  window.addEventListener('appinstalled', () => { deferred = null; LS(INST_KEY, '1'); toast('Application installée !'); render(); });
  async function install() {
    if (deferred) { deferred.prompt(); try { await deferred.userChoice; } catch (e) { /* ignore */ } deferred = null; render(); return; }
    sheet('<h2>Télécharger l\'application</h2><ol class="steps"><li>Ouvre le menu <b>⋮</b> de Chrome (en haut à droite).</li><li>Touche <b>« Installer l\'application »</b> ou <b>« Ajouter à l\'écran d\'accueil »</b>.</li><li>Valide : l\'icône apparaît avec tes autres applis.</li></ol><button class="btn" data-act="close">OK</button>');
  }
  async function share() {
    const data = { title: 'Glyco Direct', text: 'Second écran de glycémie avec la voix.', url: location.href.split('#')[0] };
    try { if (navigator.share) { await navigator.share(data); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(data.url); toast('Lien copié'); } catch (e) { toast(data.url); }
  }
  const installBtns = () => (installed() ? '<div class="row2" style="grid-template-columns:1fr"><button class="install share" data-act="share"><svg viewBox="0 0 24 24"><path d="M18 16a3 3 0 0 0-2.1.9L8.9 12.8a3 3 0 0 0 0-1.6l7-4.1A3 3 0 1 0 15 5a3 3 0 0 0 .1.8L8 9.9a3 3 0 1 0 0 4.2l7.1 4.2A3 3 0 1 0 18 16z"/></svg>Partager</button></div>' : '<div class="row2"><button class="install" data-act="install"><svg viewBox="0 0 24 24"><path d="M5 20h14v-2H5zM19 9h-4V3H9v6H5l7 7z"/></svg>Télécharger l\'application</button><button class="install share" data-act="share"><svg viewBox="0 0 24 24"><path d="M18 16a3 3 0 0 0-2.1.9L8.9 12.8a3 3 0 0 0 0-1.6l7-4.1A3 3 0 1 0 15 5a3 3 0 0 0 .1.8L8 9.9a3 3 0 1 0 0 4.2l7.1 4.2A3 3 0 1 0 18 16z"/></svg>Partager</button></div>');

  function render() {
    const r = S.reading; const m = ageMin(r); const connected = cfg.demo || !!cfg.relay;
    // pastille d'état
    const live = $('#live');
    if (!connected) { live.className = 'pill'; live.textContent = 'Non connecté'; }
    else if (S.status === 'error') { live.className = 'pill ko'; live.textContent = 'Hors ligne'; }
    else if (r && m != null && m >= 10) { live.className = 'pill old'; live.textContent = 'Ancien · ' + m + ' min'; }
    else if (r) { live.className = 'pill ok'; live.textContent = (r.demo ? 'Démo · ' : 'En direct · ') + (m == null ? '' : m < 1 ? 'à l\'instant' : m + ' min'); }
    else { live.className = 'pill'; live.textContent = S.busy ? 'Connexion…' : '…'; }

    const main = $('#main');
    if (!connected) {
      main.innerHTML = '<section class="hero"><img src="img/wave.webp" alt=""><div class="reading zone-none empty"><div class="val">Salut !</div><p class="muted" style="margin-top:8px">Branche-moi à ta glycémie pour l\'entendre à la voix, sans scanner.</p></div></section>' +
        '<div class="mics"><button class="mic m-speak" data-act="setup"><i>🔌</i><span>Connecter LibreLinkUp<small>Guide pas à pas, environ 10 minutes</small></span></button><button class="mic m-listen" data-act="demo"><i>🧪</i><span>Voir le mode démo<small>Fausses valeurs, juste pour essayer</small></span></button></div>' + installBtns();
      return;
    }
    const zone = r && r.value != null ? zoneOf(r.value) : 'none';
    const stale = m != null && m >= 10;
    const pose = S.listening ? 'ear' : (!r || stale) ? 'think' : zone === 'good' ? (r.value >= cfg.low + 20 ? 'cool' : 'thumbs') : 'oops';
    const arrow = r && TREND[r.trend] ? TREND[r.trend][0] : '';
    let h = '';
    if (S.status === 'error') h += '<div class="alert amber">📡 ' + esc(S.err) + (r ? ' Dernière valeur connue ci-dessous.' : '') + '</div>';
    if (r && !stale && zone === 'bad') h += '<div class="alert">⚠️ Glycémie basse : vérifie tout de suite avec FreeStyle LibreLink.</div>';
    if (r && !stale && zone === 'warn') h += '<div class="alert amber">⚠️ Glycémie haute : vérifie avec LibreLink.</div>';
    if (stale) h += '<div class="alert amber">⏱️ Valeur de il y a ' + m + ' min : ne te fie pas à ce chiffre, regarde LibreLink.</div>';
    h += '<section class="hero' + (S.listening ? ' listen' : '') + '"><img src="img/' + pose + '.webp" alt=""><div class="reading zone-' + (stale ? 'none' : zone) + (r ? '' : ' empty') + '">' + (r && r.demo ? '<span class="demo">DÉMO</span>' : '') +
      (r ? '<div class="val"><span>' + show(r.value) + '</span><span class="arrow">' + arrow + '</span></div><div class="unit">' + unitLabel() + (TREND[r.trend] ? ' · ' + TREND[r.trend][1] : '') + '</div><span class="zone">' + (stale ? 'Valeur ancienne' : ZTXT[zone]) + '</span><div class="age ' + (m >= 20 ? 'vold' : m >= 10 ? 'old' : '') + '">' + (m == null ? '' : m < 1 ? 'Mesuré à l\'instant' : 'Mesuré il y a ' + m + ' min') + '</div>'
        : '<div class="val">' + (S.busy ? '…' : '–') + '</div><p class="muted">' + (S.busy ? 'Je cherche ta glycémie…' : 'Pas de valeur pour le moment.') + '</p>') + '</div></section>';
    h += '<div class="mics"><button class="mic m-speak" data-act="speak"><i>🔊</i><span>Dis-moi ma glycémie<small>Lecture à voix haute, tout de suite</small></span></button>' +
      '<button class="mic m-listen' + (S.listening ? ' on' : '') + '" data-act="listen"><i>' + (S.listening ? '⏹️' : '🎤') + '</i><span>' + (S.listening ? 'J\'écoute… (touche pour arrêter)' : 'Écoute active') + '<small>' + (S.listening ? 'Dis « glycémie » pour l\'entendre' : 'Dis « glycémie » sans toucher l\'écran') + '</small></span></button></div>';
    h += '<div class="heard">' + esc(S.heard) + '</div>';
    if (r) h += '<div class="panel"><h2>12 dernières heures</h2>' + chart(r) + statsHtml(r) + '</div>';
    h += '<button class="btn violet small" data-act="refresh" style="justify-self:center;align-self:center">🔄 Actualiser</button>' + installBtns();
    main.innerHTML = h;
  }

  /* ---------- fiches ---------- */
  function sheet(html, mount) {
    const root = $('#sheetRoot'); root.innerHTML = '<div class="sheet" id="sh"><div role="dialog" aria-modal="true">' + html + '</div></div>';
    const sh = $('#sh'); sh.addEventListener('click', (e) => { if (e.target === sh) closeSheet(); }); if (mount) mount(sh.firstElementChild);
  }
  const closeSheet = () => { $('#sheetRoot').innerHTML = ''; };
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  const rnd = () => { const a = new Uint8Array(16); crypto.getRandomValues(a); return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join(''); };

  async function openSetup() {
    if (!cfg.secret) { cfg.secret = rnd(); saveCfg(); }
    let code = '';
    try { code = (await (await fetch('relay.gs')).text()).replace('__SECRET__', cfg.secret); } catch (e) { code = '// Impossible de charger le script : ouvre l\'appli en ligne une fois.'; }
    sheet('<h2>Connecter LibreLinkUp</h2><div class="help">Pourquoi ? Abbott n\'offre pas d\'accès direct. LibreLinkUp (l\'appli « suiveur ») permet de partager ta glycémie avec un autre compte, et un mini-relais gratuit dans ton compte Google la remet à cette appli. <b>Non officiel : ça peut s\'arrêter un jour.</b></div>' +
      '<div class="stepcard"><h3><i>1</i>Partager depuis LibreLink</h3><ol class="steps"><li>Dans <b>FreeStyle LibreLink</b> : menu ☰ → <b>Partager</b> (ou « Applications connectées ») → <b>LibreLinkUp</b>.</li><li>Touche <b>Ajouter une connexion</b> et entre <b>une autre adresse e-mail à toi</b> (différente de celle de ton compte LibreLink).</li></ol></div>' +
      '<div class="stepcard"><h3><i>2</i>Créer le compte LibreLinkUp</h3><ol class="steps"><li>Installe <b>LibreLinkUp</b> (Play Store), crée un compte avec cet e-mail et accepte l\'invitation.</li><li>Vérifie que ta glycémie s\'y affiche. Si l\'appli demande d\'accepter des conditions, accepte-les.</li></ol></div>' +
      '<div class="stepcard"><h3><i>3</i>Créer le relais Google (gratuit)</h3><ol class="steps"><li>Ouvre <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com</a> (connecté à ton compte Google) → <b>Nouveau projet</b>.</li><li>Efface tout le texte, puis colle le code ci-dessous : <button class="btn small violet" data-act="copyCode">📋 Copier le code</button></li><li>Dans les 2 premières lignes, remplace l\'e-mail et le mot de passe <b>de ton compte LibreLinkUp</b>. Enregistre (💾).</li><li><b>Déployer</b> → <b>Nouveau déploiement</b> → type <b>Application Web</b> → exécuter en tant que <b>Moi</b> → accès <b>Tout le monde</b> → Déployer. Autorise l\'accès quand Google le demande (« Paramètres avancés » → continuer).</li><li>Copie l\'<b>URL de l\'application Web</b> (elle finit par <i>/exec</i>).</li></ol><pre class="code" id="codeBox">' + esc(code) + '</pre></div>' +
      '<div class="stepcard"><h3><i>4</i>Coller l\'adresse ici</h3><label>URL du relais<input type="url" id="relayIn" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(cfg.relay) + '"></label><div class="btns"><button class="btn violet" data-act="saveRelay">Enregistrer et tester</button><button class="btn ghost" data-act="close">Plus tard</button></div><div id="setMsg" class="msg"></div></div>', (box) => { box._code = code; });
  }
  async function saveRelay() {
    const v = $('#relayIn').value.trim(); const msg = $('#setMsg');
    if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(v)) { msg.className = 'msg ko'; msg.textContent = 'Colle l\'adresse complète qui commence par https://script.google.com/…'; return; }
    cfg.relay = v; cfg.demo = false; saveCfg(); msg.className = 'msg'; msg.textContent = 'Test en cours…';
    await fetchReading(); S.now = Date.now();
    if (S.status === 'ok') { msg.className = 'msg ok'; msg.textContent = '✓ Connecté ! Valeur reçue : ' + show(S.reading.value) + ' ' + unitLabel(); render(); setTimeout(closeSheet, 1400); }
    else { msg.className = 'msg ko'; msg.textContent = S.err + ' Vérifie le déploiement (accès « Tout le monde ») et tes identifiants LibreLinkUp.'; render(); }
  }
  function openSettings() {
    const opt = (v, l) => '<option value="' + v + '"' + (cfg.unit === v ? ' selected' : '') + '>' + l + '</option>';
    sheet('<h2>Réglages</h2>' +
      '<div class="g2"><label>Unité<select id="sUnit">' + opt('mgdl', 'mg/dL') + opt('gl', 'g/L') + opt('mmol', 'mmol/L') + '</select></label><label>Vitesse de la voix<select id="sRate"><option value="0.85"' + (cfg.rate === 0.85 ? ' selected' : '') + '>Lente</option><option value="1"' + (cfg.rate === 1 ? ' selected' : '') + '>Normale</option><option value="1.2"' + (cfg.rate === 1.2 ? ' selected' : '') + '>Rapide</option></select></label></div>' +
      '<div class="g2"><label>Seuil bas (mg/dL)<input type="text" inputmode="numeric" id="sLow" value="' + cfg.low + '"></label><label>Seuil haut (mg/dL)<input type="text" inputmode="numeric" id="sHigh" value="' + cfg.high + '"></label></div>' +
      '<p class="muted">Mets les mêmes seuils que tes alarmes LibreLink (70 et 230 chez toi).</p>' +
      '<label class="row"><span>Parler dès l\'ouverture de l\'appli</span><input type="checkbox" id="sOpen"' + (cfg.speakOnOpen ? ' checked' : '') + '></label>' +
      '<label class="row"><span>Prévenir à la voix (basse / haute) quand l\'appli est ouverte</span><input type="checkbox" id="sAlerts"' + (cfg.alerts ? ' checked' : '') + '></label>' +
      '<label class="row"><span>Garder l\'écran allumé pendant l\'écoute</span><input type="checkbox" id="sWake"' + (cfg.wake ? ' checked' : '') + '></label>' +
      '<div class="btns"><button class="btn small violet" data-act="testVoice">🔊 Tester la voix</button><button class="btn small ghost" data-act="setup">🔌 Connexion LibreLinkUp</button><button class="btn small ghost" data-act="voiceHelp">🗣️ Commande vocale</button><button class="btn small ghost" data-act="demo">' + (cfg.demo ? 'Quitter la démo' : '🧪 Mode démo') + '</button></div>' +
      installBtns() +
      '<div class="help">Glyco Direct n\'est pas un dispositif médical, n\'est pas relié officiellement à Abbott, et ne remplace pas les alarmes de FreeStyle LibreLink. Ne l\'utilise jamais seul pour décider d\'une dose ou d\'un traitement.</div>' +
      '<div class="btns"><button class="btn" data-act="saveSettings">Enregistrer</button><button class="btn ghost" data-act="close">Fermer</button></div>');
  }
  function openVoiceHelp() {
    sheet('<h2>Parler à ton téléphone</h2><div class="stepcard"><h3><i>1</i>Ouvrir l\'appli à la voix</h3><p class="muted">Installe l\'appli sur l\'écran d\'accueil, puis dis <b>« Ok Google, ouvre Glyco Direct »</b> (ou <b>« Dis Bixby, ouvre Glyco Direct »</b>). Avec le réglage « Parler dès l\'ouverture », elle lit ta glycémie toute seule.</p></div>' +
      '<div class="stepcard"><h3><i>2</i>Une phrase plus courte (Samsung)</h3><p class="muted">Dans les réglages de Bixby, cherche <b>Commandes rapides</b> : crée la phrase « ma glycémie » qui ouvre Glyco Direct. Si le menu est différent sur ton téléphone, garde simplement « ouvre Glyco Direct ».</p></div>' +
      '<div class="stepcard"><h3><i>3</i>Appli déjà ouverte</h3><p class="muted">Touche <b>Écoute active</b> puis dis « glycémie » : l\'écran reste allumé et l\'appli répond à chaque fois. Pour arrêter la voix, dis « stop ».</p></div>' +
      '<div class="help">Si la voix ne part pas toute seule à l\'ouverture (Android bloque parfois le son sans toucher), un gros bouton « Touche pour entendre » apparaît. Dans la voiture, teste d\'abord à l\'arrêt : l\'ouverture d\'applis dépend de ton autoradio.</div><button class="btn" data-act="close">Compris</button>');
  }

  /* ---------- événements ---------- */
  document.addEventListener('click', async (e) => {
    const g = e.target.closest('#gear'); if (g) { openSettings(); return; }
    const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act;
    if (a === 'close') closeSheet();
    else if (a === 'install') install();
    else if (a === 'share') share();
    else if (a === 'setup') openSetup();
    else if (a === 'voiceHelp') openVoiceHelp();
    else if (a === 'demo') { cfg.demo = !cfg.demo; saveCfg(); closeSheet(); S.reading = cfg.demo ? demoReading() : (cfg.relay ? S.reading : null); S.status = cfg.demo ? 'ok' : (cfg.relay ? S.status : 'setup'); S.firstDone = true; render(); if (!cfg.demo && cfg.relay) refresh(); }
    else if (a === 'speak') { if (!S.reading) await refresh(); speakReading(); }
    else if (a === 'listen') { if (S.listening) stopListen(); else startListen(); }
    else if (a === 'refresh') refresh(true);
    else if (a === 'testVoice') speak('Bonjour ! Voici la voix de Glyco Direct. Ta glycémie sera lue comme ça.');
    else if (a === 'copyCode') { const code = $('#sheetRoot .sheet > div')._code || ''; try { await navigator.clipboard.writeText(code); toast('Code copié ✓'); } catch (err) { const pre = $('#codeBox'); const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('Sélectionné : copie-le à la main'); } }
    else if (a === 'saveRelay') saveRelay();
    else if (a === 'saveSettings') {
      const low = parseInt($('#sLow').value, 10), high = parseInt($('#sHigh').value, 10);
      if (!(low >= 40 && low <= 120) || !(high >= 120 && high <= 400) || low >= high) { toast('Seuils incohérents (bas 40–120, haut 120–400)'); return; }
      cfg.unit = $('#sUnit').value; cfg.rate = parseFloat($('#sRate').value) || 1; cfg.low = low; cfg.high = high;
      cfg.speakOnOpen = $('#sOpen').checked; cfg.alerts = $('#sAlerts').checked; cfg.wake = $('#sWake').checked; saveCfg(); closeSheet(); render(); toast('Réglages enregistrés');
    }
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) { S.now = Date.now(); if (S.listening) lockScreen(); if (cfg.relay || cfg.demo) refresh(); } });
  setInterval(() => { S.now = Date.now(); if (!document.hidden) render(); }, 15000);
  setInterval(() => { if (!document.hidden && (cfg.relay || cfg.demo)) refresh(); }, 60000);
  if ('speechSynthesis' in window) { try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => {}; } catch (e) { /* ignore */ } }
  if ('serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  render();
  if (cfg.relay || cfg.demo) refresh(); else S.firstDone = true;
  window.__glyco = { S, cfg, render, refresh };
})();
