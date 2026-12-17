/* MLBB TOP - Backup, aggiornamento delle statistiche, avvio dell'app e service worker */
/* ---------- backup: un file JSON con tutto ciò che l'app salva sul dispositivo ---------- */
function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || "null") } catch (e) { return null } }
function exportBackup() {
  var data = { app: "mlbb-top", v: SAVE_V, at: new Date().toISOString(), S: S, live: lsGet(KEY.live), prev: lsGet(KEY.prev), shot: SHOT || null };
  var blob = new Blob([JSON.stringify(data)], { type: "application/json" }), a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "mlbb-top-backup-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove() }, 1000);
  toast("Backup esportato: conserva il file per ripristinare i dati.", "ok")
}
function importBackup(file) {
  var r = new FileReader();
  r.onload = function () {
    var d; try { d = JSON.parse(r.result) } catch (e) { d = null }
    if (!d || d.app !== "mlbb-top" || !d.S || typeof d.S !== "object") { toast("File non valido: non è un backup di MLBB TOP.", "err"); return }
    ask("Ripristinare il backup del " + new Date(d.at).toLocaleDateString("it-IT") + "?", { text: "I dati attuali verranno sostituiti.", ok: "Ripristina", danger: 1 }, function () { restore(d) })
  };
  var restore = function (d) {
    try {
      localStorage.setItem(KEY.s, JSON.stringify(d.S));
      if (d.live) localStorage.setItem(KEY.live, JSON.stringify(d.live)); else localStorage.removeItem(KEY.live);
      if (d.prev) localStorage.setItem(KEY.prev, JSON.stringify(d.prev)); else localStorage.removeItem(KEY.prev);
    } catch (e) { toast("Memoria del dispositivo piena: backup non ripristinato.", "err"); return }
    shotSet(typeof d.shot === "string" && /^data:image\//.test(d.shot) ? d.shot : null).catch(function () { }).then(function () { location.reload() })
  };
  r.onerror = function () { toast("Impossibile leggere il file.", "err") };
  r.readAsText(file)
}
/* scarica le 3 classifiche (tutti, mitico, gloria); cb(LV o null, classifiche fallite) */
function fetchLive(cb) {
  var ks = [["all", "all"], ["myth", "mythic"], ["glory", "glory"]], out = {}, n = 0, fail = 0, nw = {};
  ks.forEach(function (k) {
    fetch("https://arena.rone.dev/api/heroes/rank?days=7&rank=" + k[1] + "&size=200").then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json() }).then(function (d) { if (!d || !d.data || !Array.isArray(d.data.records)) throw new Error("risposta non valida"); d.data.records.forEach(function (r) { var x = r.data, h = ID2[x.main_heroid];
      if (!h && x.main_heroid) { var md = (x.main_hero && x.main_hero.data) || {}; nw[x.main_heroid] = { n: typeof md.name === "string" && md.name.trim() ? md.name.trim() : null, img: typeof md.head === "string" ? md.head : "" }; h = addNewHero(x.main_heroid, nw[x.main_heroid]) }
      if (!h) return; (out[h] = out[h] || {})[k[0]] = [+(x.main_hero_win_rate * 100).toFixed(2), +(x.main_hero_appearance_rate * 100).toFixed(2), +(x.main_hero_ban_rate * 100).toFixed(2)] }) }).catch(function () { fail++ }).then(function () {
      if (++n < 3) return;
      if (!Object.keys(out).length) { cb(null, fail); return }
      var LV = { rk: out, date: today(), t: Date.now(), nw: nw };
      /* la classifica in uso diventa quella "precedente" per le tendenze, ma solo se è di un altro giorno */
      if (META.date !== LV.date) { var old = {}; NAMES.forEach(function (h) { if (HX[h] && HX[h].rk) old[h] = HX[h].rk }); PREV = { rk: old, date: META.date }; try { localStorage.setItem(KEY.prev, JSON.stringify(PREV)) } catch (e) { } }
      try { localStorage.setItem(KEY.live, JSON.stringify(LV)) } catch (e) { }
      applyLive(LV); calcMeta(); cb(LV, fail)
    })
  })
}
function today() { return new Date().toLocaleDateString("it-IT") }
/* ---------- counter: una richiesta per eroe, una alla volta (la fonte ammette 50 richieste ogni 10 secondi) ---------- */
var CT_RANK = { all: "all", myth: "mythic", glory: "glory" }, ctBusy = false;
/* la fonte dà la variazione dell'eroe richiesto: in sub_hero_last va peggio (quindi sono i suoi counter), in sub_hero va meglio.
   Il segno si inverte: "by" = chi lo countera (positivo), "vs" = chi è counterato da lui (negativo) */
function ctRows(list, sign) {
  return (Array.isArray(list) ? list : []).map(function (s) { return [ID2[s.heroid], +(-s.increase_win_rate * 100).toFixed(2)] })
    .filter(function (r) { return r[0] && r[1] * sign > 0 })
}
function ctCount(rk) { var d = ctLoad()[rk] || {}; return Object.keys(d).length }
function ctDate(rk) { var d = ctLoad()[rk] || {}, best = 0, txt = ""; Object.keys(d).forEach(function (h) { if (d[h].at > best) { best = d[h].at; txt = d[h].t } }); return txt }
/* scarica i counter degli eroi non ancora aggiornati oggi; cb(aggiornati, interrotto) */
function fetchCounters(cb) {
  if (ctBusy) return;
  var rk = CT_RANK[S.rk] ? S.rk : "all", have = ctLoad()[rk] || {};
  var list = NAMES.filter(function (h) { return HX[h] && HX[h].id && !(have[h] && have[h].t === today()) });
  if (!list.length) { if (cb) cb(0, false); return }
  ctBusy = true;
  var i = 0, got = {}, n = 0, streak = 0;
  var store = function () {
    var c = ctLoad(); c[rk] = Object.assign(c[rk] || {}, got);
    try { localStorage.setItem(KEY.ct, JSON.stringify(c)) } catch (e) { }
  };
  var end = function (stopped) {
    store(); ctBusy = false;
    if (stopped) try { localStorage.setItem(KEY.ctTry, String(Date.now())) } catch (e) { }
    applyCounters(); if (n) refreshView(); if (cb) cb(n, stopped);
    if (!stopped && rk !== S.rk) autoCounters()
  };
  (function next() {
    if (i >= list.length) return end(false);
    var h = list[i++];
    fetch("https://arena.rone.dev/api/heroes/" + HX[h].id + "/counters?days=7&rank=" + CT_RANK[rk]).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json() }).then(function (d) {
      var x = d && d.data && d.data.records && d.data.records[0] && d.data.records[0].data;
      if (!x || !Array.isArray(x.sub_hero) || !Array.isArray(x.sub_hero_last)) throw new Error("risposta non valida");
      var by = ctRows(x.sub_hero_last, 1), vs = ctRows(x.sub_hero, -1);
      if (by.length || vs.length) { got[h] = { by: by, vs: vs, t: today(), at: Date.now() }; n++ }
      streak = 0
    }).catch(function () { streak++ }).then(function () {
      if (streak >= 5) return end(true);
      if (n && i % 20 === 0) store();
      setTimeout(next, 250)
    })
  })()
}
function autoCounters() {
  if (S.autoLive === false || !navigator.onLine) return;
  var last = 0; try { last = +localStorage.getItem(KEY.ctTry) || 0 } catch (e) { }
  if (Date.now() - last < 3 * 3600e3) return;
  fetchCounters()
}
/* ridisegna la schermata senza disturbare chi sta scrivendo, ha una scheda aperta o sta facendo il quiz */
function refreshView() {
  var a = document.activeElement; if ((a && a.tagName === "INPUT") || $("sheet").classList.contains("show") || cur === "quiz") return;
  var y = $("v-" + cur).scrollTop; rerender(); $("v-" + cur).scrollTop = y
}
function liveUpdate(btn) {
  fetchCounters(function (n, stopped) {
    if (stopped) toast("Counter non aggiornati del tutto: riprova più tardi.", "err"); else if (n) toast("Counter aggiornati.", "ok")
  });
  btn.disabled = true; btn.textContent = "...";
  fetchLive(function (LV, fail) {
    if (!LV) { btn.disabled = false; btn.textContent = "Riprova"; toast("Aggiornamento non riuscito: controlla la connessione e riprova.", "err"); return }
    rerender(); if (fail) toast("Aggiornamento parziale: classifiche non scaricate " + fail + " su 3, le altre sono aggiornate."); else toast("Statistiche aggiornate.", "ok")
  })
}
/* aggiornamento automatico: una volta al giorno, in silenzio, solo se c'è internet (al massimo un tentativo ogni 3 ore) */
function autoLive() {
  autoCounters();
  if (S.autoLive === false || !navigator.onLine || (META.live && META.date === today())) return;
  var last = 0; try { last = +localStorage.getItem(KEY.liveTry) || 0 } catch (e) { }
  if (Date.now() - last < 3 * 3600e3) return;
  try { localStorage.setItem(KEY.liveTry, String(Date.now())) } catch (e) { }
  fetchLive(function (LV) {
    if (!LV) return;
    refreshView()
  })
}
function setAct() { var a = S.avatar && H[S.avatar] ? S.avatar : null; if (a) { $("act").innerHTML = tile(a, "xs"); $("act").setAttribute("aria-label", "Profilo") } }
/* temi: "lod" e le fazioni usano la stessa base (classe lod) più i propri colori (th-...) */
var FACTIONS = ["moniyan", "abyss", "eruditio", "cadia", "vale"];
function applyTheme() {
  var b = document.body.classList, fac = FACTIONS.indexOf(S.theme) > -1;
  b.toggle("hc", S.theme === "hc"); b.toggle("lod", S.theme === "lod" || fac);
  FACTIONS.forEach(function (f) { b.toggle("th-" + f, S.theme === f) })
}
applyTheme(); setAct(); go(loadShared() ? "draft" : S.onb ? "home" : "start", true); setTimeout(autoLive, 1500); window.addEventListener("online", autoLive);
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () { }) });    }
