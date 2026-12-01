"use strict";
/* =====================================================================
   BEARBEITEN: Wer in konfig.js unter „bearbeiter“ steht, darf in allen
   Themen Aufgaben ändern, ausblenden und neu anlegen, direkt in der App.

   Wie es funktioniert:
     - Die Lernstoff-Dateien bleiben unverändert. Jede Änderung ist eine
       Korrektur in Firebase unter korrekturen/<Kurs-Ort>/<Schlüssel>,
       verschlüsselt mit dem Kurs-Schlüssel wie die hochgeladenen Themen.
     - Schlüssel einer Korrektur ist die Kennung der Original-Aufgabe
       („bwl4:1x2y3z“). Die geänderte Aufgabe behält diese Kennung, damit
       Lernstand und Sterne erhalten bleiben, auch wenn sich die Frage ändert.
     - Neue Aufgaben haben Schlüssel „neu-…“ und gehören zu einem Kapitel.
     - Beim Start (vor bereiteLernstoffAuf) werden alle Korrekturen geladen
       und auf LERNSTOFF angewendet. Sie gelten damit für alle im Kurs.
     - „Original wiederherstellen“ löscht nur die Korrektur.

   Firebase-Regeln, innerhalb von "rules" neben "themen" einfügen; <KURS-ORT>
   wie bei den Themen, <KENNUNG> je Bearbeiter (mehrere mit || verbinden):
     "korrekturen": {
       "<KURS-ORT>": {
         ".read": true,
         "$id": {
           ".write": "auth != null && (auth.uid === '<KENNUNG>')",
           ".validate": "$id.matches(/^[a-z0-9:_-]{3,80}$/) && newData.hasChildren(['von', 'zeit', 'iv', 'daten']) && newData.child('von').val() === auth.uid && newData.child('zeit').val() === now && newData.child('iv').isString() && newData.child('iv').val().length <= 32 && newData.child('daten').isString() && newData.child('daten').val().length <= 20000",
           "$feld": { ".validate": "$feld === 'von' || $feld === 'zeit' || $feld === 'iv' || $feld === 'daten'" }
         }
       }
     }
   ===================================================================== */

const KORREKTUREN = {};                      // Schlüssel → {kapitel, aufgabe} oder {kapitel, geloescht:true}
const AUFGABEN_ROH = {};                     // Kapitel-Kennung → [{schluessel, original}] in der Reihenfolge der Datei
const istBearbeiter = () => !!(G.konto && Array.isArray(RL.bearbeiter) && RL.bearbeiter.includes(G.konto.uid) && hochladenAn());
const korrekturPfad = id => RL.datenbank.replace(/\/+$/, "") + "/korrekturen/" + encodeURIComponent(kursOrt) + (id ? "/" + encodeURIComponent(id) : "") + ".json";

/* Kennung einer Aufgabe wie in lernstoff.js. */
function aufgabenKennung(a){ try { return a.kennung || kurzschluessel(a.typ + "|" + frageText(a)); } catch (e) { return ""; } }

/* ---------- Laden und Anwenden (beim Start) ---------- */

async function korrekturenLaden(){
  if (!hochladenAn()) return;
  let roh;
  try { roh = await Promise.race([anfrage(korrekturPfad()), new Promise((_, nein) => setTimeout(() => nein(new Error("Zeit")), 4000))]) || {}; }
  catch (e) { roh = {}; }
  for (const [id, e] of Object.entries(roh)){
    if (!e || typeof e.iv !== "string" || typeof e.daten !== "string") continue;
    try { const inhalt = await entschluessle({iv:e.iv, daten:e.daten}, zugangSchluessel); if (inhalt && typeof inhalt.kapitel === "string") KORREKTUREN[id] = inhalt; } catch (f) {}
  }
  korrekturenAnwenden();
}
/* Merkt sich die Originale und ersetzt in LERNSTOFF geänderte, ausgeblendete und neue Aufgaben. */
function korrekturenAnwenden(){
  for (const thema of LERNSTOFF){
    for (const k of (thema && Array.isArray(thema.kapitel) ? thema.kapitel : [])){
      if (!k || !Array.isArray(k.aufgaben) || typeof k.id !== "string") continue;
      const roh = AUFGABEN_ROH[k.id] = k.aufgaben.map(a => ({schluessel:k.id + ":" + aufgabenKennung(a), original:a}));
      const neu = [];
      for (const r of roh){
        const kor = KORREKTUREN[r.schluessel];
        if (!kor) neu.push(r.original);
        else if (!kor.geloescht && kor.aufgabe) neu.push(Object.assign({}, kor.aufgabe, {kennung:r.schluessel.slice(k.id.length + 1)}));
      }
      for (const [schluessel, kor] of Object.entries(KORREKTUREN))
        if (schluessel.startsWith("neu-") && kor.kapitel === k.id && !kor.geloescht && kor.aufgabe) neu.push(Object.assign({}, kor.aufgabe, {kennung:schluessel}));
      k.aufgaben = neu;
    }
  }
}

/* ---------- Speichern ---------- */

async function korrekturSpeichern(schluessel, inhalt){
  const paket = await themaVerschluesseln(inhalt), ausweis = await kontoAusweis();
  await anfrage(korrekturPfad(schluessel) + "?auth=" + encodeURIComponent(ausweis), {method:"PUT", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({von:G.konto.uid, zeit:{".sv":"timestamp"}, iv:paket.iv, daten:paket.daten})});
  KORREKTUREN[schluessel] = inhalt;
}
async function korrekturLoeschen(schluessel){
  const ausweis = await kontoAusweis();
  await anfrage(korrekturPfad(schluessel) + "?auth=" + encodeURIComponent(ausweis), {method:"DELETE"});
  delete KORREKTUREN[schluessel];
}

/* ---------- Formular: Aufgabe als einfache Textfelder ---------- */

const TYP_NAMEN = {wahl:"Auswahl", wahrfalsch:"Wahr oder falsch", luecke:"Lückentext", gruppen:"Einsortieren", reihenfolge:"Reihenfolge", paare:"Zuordnen", eingabe:"Eingabe", schema:"Tabelle", erklaeren:"Erklären"};
/* Je Typ die Felder: f = Feld der Aufgabe, art = wie es als Text aussieht. */
const FELDER = {
  wahl:        [["frage", "Frage"], ["antworten", "Antworten, eine pro Zeile, die richtige zuerst", "zeilen"]],
  wahrfalsch:  [["frage", "Aussage"], ["stimmt", "Die Aussage …", "janein"]],
  luecke:      [["text", "Text, Lücken in {geschweiften Klammern}"], ["falsch", "Ablenker, einer pro Zeile", "zeilen"]],
  gruppen:     [["frage", "Frage"], ["gruppen", "Je Zeile eine Gruppe: Name: Begriff; Begriff; …", "gruppen"]],
  reihenfolge: [["frage", "Frage"], ["schritte", "Schritte in der richtigen Reihenfolge, einer pro Zeile", "zeilen"]],
  paare:       [["frage", "Frage"], ["paare", "Je Zeile ein Paar: links = rechts", "paare"]],
  eingabe:     [["frage", "Frage"], ["text", "Richtige Antworten, eine pro Zeile (leer, wenn eine Zahl gefragt ist)", "zeilen"], ["zahl", "Zahl als Lösung", "zahl"], ["einheit", "Einheit (z. B. €)"], ["toleranz", "Erlaubte Abweichung", "zahl"]],
  schema:      [["frage", "Frage"], ["zeilen", "Tabelle: je Zeile die Zellen mit | getrennt, Lücken mit ? davor", "tabelle"], ["falsch", "Ablenker, einer pro Zeile", "zeilen"]],
  erklaeren:   [["frage", "Frage"], ["punkte", "Je Zeile ein Kernpunkt = stichwort|synonym", "punkte"]]
};
const zeilenAus = t => String(t || "").split("\n").map(z => z.trim()).filter(Boolean);
function alsText(a, f, art){
  const v = a[f];
  if (art === "zeilen") return (v || []).join("\n");
  if (art === "gruppen") return Object.entries(v || {}).map(([g, w]) => g + ": " + w.join("; ")).join("\n");
  if (art === "paare") return (v || []).map(p => p[0] + " = " + p[1]).join("\n");
  if (art === "tabelle") return (v || []).map(z => z.join(" | ")).join("\n");
  if (art === "punkte") return (a.punkte || []).map((p, i) => p + (a.worte && a.worte[i] ? " = " + a.worte[i] : "")).join("\n");
  if (art === "zahl") return v == null ? "" : komma(v);
  return v == null ? "" : String(v);
}
function ausText(typ, werte, alt){
  const a = Object.assign({}, alt, {typ}); delete a.id;
  for (const [f, , art] of FELDER[typ]){
    const t = werte[f];
    if (art === "zeilen") a[f] = zeilenAus(t);
    else if (art === "janein") a[f] = t === "ja";
    else if (art === "gruppen"){ a[f] = {}; for (const z of zeilenAus(t)){ const i = z.indexOf(":"); if (i > 0) a[f][z.slice(0, i).trim()] = z.slice(i + 1).split(";").map(x => x.trim()).filter(Boolean); } }
    else if (art === "paare") a[f] = zeilenAus(t).map(z => { const i = z.indexOf("="); return i > 0 ? [z.slice(0, i).trim(), z.slice(i + 1).trim()] : [z, ""]; });
    else if (art === "tabelle") a[f] = zeilenAus(t).map(z => z.split("|").map(c => c.trim()));
    else if (art === "punkte"){ const zs = zeilenAus(t).map(z => { const i = z.indexOf("="); return i > 0 ? [z.slice(0, i).trim(), z.slice(i + 1).trim()] : [z, ""]; });
      a.punkte = zs.map(z => z[0]); if (zs.every(z => z[1])) a.worte = zs.map(z => z[1]); else delete a.worte; }
    else if (art === "zahl"){ const s = String(t || "").trim().replace(",", "."); if (s === "") delete a[f]; else a[f] = parseFloat(s); }
    else { const s = String(t || "").trim(); if (s) a[f] = s; else delete a[f]; }
  }
  if (typ === "eingabe"){ if (a.text && a.text.length) { delete a.zahl; delete a.einheit; delete a.toleranz; } else delete a.text; }
  const erkl = String(werte.erklaerung || "").trim(); if (typ !== "erklaeren"){ if (erkl) a.erklaerung = erkl; else delete a.erklaerung; }
  return a;
}
const VORLAGEN = {wahl:{typ:"wahl", frage:"", antworten:[]}, wahrfalsch:{typ:"wahrfalsch", frage:"", stimmt:true}, luecke:{typ:"luecke", text:"", falsch:[]},
  gruppen:{typ:"gruppen", frage:"", gruppen:{}}, reihenfolge:{typ:"reihenfolge", frage:"", schritte:[]}, paare:{typ:"paare", frage:"", paare:[]},
  eingabe:{typ:"eingabe", frage:"", text:[]}, schema:{typ:"schema", frage:"", zeilen:[], falsch:[]}, erklaeren:{typ:"erklaeren", frage:"", punkte:[]}};

/* ---------- Ansichten ---------- */

/* Liste aller Aufgaben eines Kapitels mit Bearbeiten, Ausblenden, Wiederherstellen und „Neue Aufgabe“. */
function aufgabenBearbeiten(k, meldung){
  beginne("bearbeiten"); tagPruefen();
  const roh = AUFGABEN_ROH[k.id] || [];
  const neue = Object.entries(KORREKTUREN).filter(([s, kor]) => s.startsWith("neu-") && kor.kapitel === k.id);
  const status = h("p", {class:"einstieg klein", role:"status"}, meldung || "");
  const arbeit = async (knopf, was) => { knopf.disabled = true; try { await was(); aufgabenBearbeiten(k, "Gespeichert. Gilt für alle, sobald die App neu geladen wird."); }
    catch (e) { knopf.disabled = false; status.textContent = e.status === 401 || e.status === 403 ? "Abgelehnt: Deine Kennung steht noch nicht in den Firebase-Regeln." : "Speichern hat nicht geklappt. Bist du online?"; } };
  const zeile = (schluessel, aufgabe, art) => {
    const kor = KORREKTUREN[schluessel], weg = kor && kor.geloescht, zeigen = kor && kor.aufgabe ? kor.aufgabe : aufgabe;
    const marke = art === "neu" ? (weg ? "neu, ausgeblendet" : "neu") : weg ? "ausgeblendet" : kor ? "geändert" : "";
    const knoepfe = [h("button", {class:"knopf klein", type:"button", onclick:() => aufgabeFormular(k, schluessel, zeigen, art === "neu")}, "Bearbeiten")];
    if (!weg) knoepfe.push(h("button", {class:"knopf klein", type:"button", onclick:e => arbeit(e.currentTarget, () => korrekturSpeichern(schluessel, {kapitel:k.id, geloescht:true, aufgabe:art === "neu" ? zeigen : undefined}))}, "Ausblenden"));
    if (kor && art !== "neu") knoepfe.push(h("button", {class:"knopf klein", type:"button", onclick:e => arbeit(e.currentTarget, () => korrekturLoeschen(schluessel))}, "Original wiederherstellen"));
    if (weg && art === "neu") knoepfe.push(h("button", {class:"knopf klein", type:"button", onclick:e => arbeit(e.currentTarget, () => korrekturSpeichern(schluessel, {kapitel:k.id, aufgabe:zeigen}))}, "Einblenden"));
    return h("li", {class:"bearbeitzeile" + (weg ? " weg" : "")},
      h("p", null, h("span", {class:"leise klein"}, (TYP_NAMEN[zeigen.typ] || zeigen.typ) + (marke ? " · " + marke : "")), h("br"), frageText(zeigen) || "(ohne Frage)"),
      h("div", {class:"aktionen"}, knoepfe));
  };
  rahmen("angriff", h("div", {class:"ladenkopf"}, h("button", {class:"knopf klein", type:"button", onclick:angriffsKarte}, "Zurück"), h("h1", {class:"seitentitel"}, "Bearbeiten")),
    h("p", {class:"einstieg"}, k.titel + ": " + roh.length + " Aufgaben" + (neue.length ? ", " + neue.length + " neu" : "") + "."), status,
    h("div", {class:"aktionen"}, h("button", {class:"knopf gelb", type:"button", onclick:() => aufgabeFormular(k, "neu-" + neueThemaId(), null, true)}, "+ Neue Aufgabe"),
      h("button", {class:"knopf", type:"button", onclick:() => location.reload()}, "Neu laden")),
    h("section", {class:"karte"}, h("ul", {class:"bearbeitliste"}, roh.map(r => zeile(r.schluessel, r.original, "alt")), neue.map(([s, kor]) => zeile(s, kor.aufgabe || {typ:"wahl"}, "neu")))));
}
/* Das Formular für eine Aufgabe als Baustein. Bei einer neuen Aufgabe ist der Typ wählbar.
   gespeichert(neu) wird nach erfolgreichem Speichern aufgerufen. */
function formularBauen(kapitelId, schluessel, aufgabe, istNeu, gespeichert){
  let typ = aufgabe ? aufgabe.typ : "wahl";
  const box = h("div"), fehler = h("p", {class:"pruefbericht schlecht", hidden:true, role:"alert"});
  const json = !FELDER[typ];                                                   // seltene Typen (Wahrheitstabelle, Schalter …): als JSON
  const felder = {};
  const male = () => {
    for (const f of Object.keys(felder)) delete felder[f];
    const a = aufgabe && aufgabe.typ === typ ? aufgabe : VORLAGEN[typ];
    const teile = [];
    if (json){ felder.json = h("textarea", {class:"freitext", rows:"10", "aria-label":"Aufgabe als JSON"}); const kopie = Object.assign({}, aufgabe); delete kopie.id; delete kopie.kennung; felder.json.value = JSON.stringify(kopie, null, 1); teile.push(h("label", {class:"leise klein"}, "Aufgabe (JSON)", felder.json)); }
    else for (const [f, label, art] of FELDER[typ]){
      const gross = /^(zeilen|gruppen|paare|tabelle|punkte)$/.test(art || "") || f === "frage" || (f === "text" && typ === "luecke");
      const el = art === "janein" ? h("select", {class:"namensfeld"}, h("option", {value:"ja"}, "stimmt"), h("option", {value:"nein"}, "stimmt nicht"))
        : gross ? h("textarea", {class:"freitext", rows:f === "frage" || f === "text" ? "3" : "5"}) : h("input", {class:"namensfeld", type:"text"});
      if (art === "janein") el.value = a.stimmt === false ? "nein" : "ja"; else el.value = alsText(a, f, art);
      felder[f] = el; teile.push(h("label", {class:"leise klein"}, label, el));
    }
    if (!json && typ !== "erklaeren"){ felder.erklaerung = h("textarea", {class:"freitext", rows:"2"}); felder.erklaerung.value = a.erklaerung || ""; teile.push(h("label", {class:"leise klein"}, "Erklärung nach der Antwort", felder.erklaerung)); }
    box.replaceChildren(...teile);
  };
  const typWahl = istNeu ? h("select", {class:"namensfeld", "aria-label":"Aufgabentyp"}, Object.entries(TYP_NAMEN).map(([t, n]) => h("option", {value:t}, n))) : null;
  if (typWahl){ typWahl.value = typ; typWahl.addEventListener("change", () => { typ = typWahl.value; male(); }); }
  const zeigeFehler = text => { fehler.hidden = false; fehler.textContent = text; };
  const speichern = h("button", {class:"knopf haupt gross", type:"button", onclick:async () => {
    let neu;
    try { neu = json ? JSON.parse(felder.json.value) : ausText(typ, Object.fromEntries(Object.entries(felder).map(([f, el]) => [f, el.value])), aufgabe && aufgabe.typ === typ ? aufgabe : {}); }
    catch (e) { zeigeFehler("Das JSON ist nicht gültig."); return; }
    delete neu.id; delete neu.kennung;
    let gut = false; try { gut = !!AUFGABE_VOLLSTAENDIG[neu.typ] && AUFGABE_VOLLSTAENDIG[neu.typ](neu); } catch (e) {}
    if (!gut){ zeigeFehler("So ist die Aufgabe nicht vollständig. Prüfe die Felder (z. B. mindestens zwei Antworten, Lücken in {Klammern}, Tabellenlücken mit ?)."); return; }
    speichern.disabled = true;
    try { await korrekturSpeichern(schluessel, {kapitel:kapitelId, aufgabe:neu}); gespeichert(neu); }
    catch (e) { speichern.disabled = false; zeigeFehler(e.status === 401 || e.status === 403 ? "Abgelehnt: Deine Kennung steht noch nicht in den Firebase-Regeln." : "Speichern hat nicht geklappt. Bist du online?"); }
  }}, "Speichern");
  male();
  return h("div", {class:"hochladen"}, typWahl ? h("label", {class:"leise klein"}, "Typ", typWahl) : h("p", {class:"leise klein"}, TYP_NAMEN[typ] || typ), box, fehler,
    h("div", {class:"aktionen"}, speichern));
}
/* Formular als eigene Seite (aus der Liste „Aufgaben bearbeiten“). */
function aufgabeFormular(k, schluessel, aufgabe, istNeu){
  beginne("bearbeiten"); tagPruefen();
  rahmen("angriff", h("div", {class:"ladenkopf"}, h("button", {class:"knopf klein", type:"button", onclick:() => aufgabenBearbeiten(k)}, "Zurück"), h("h1", {class:"seitentitel"}, istNeu ? "Neue Aufgabe" : "Aufgabe bearbeiten")),
    h("p", {class:"einstieg"}, k.titel),
    h("section", {class:"karte"}, formularBauen(k.id, schluessel, aufgabe, istNeu, () => aufgabenBearbeiten(k, "Gespeichert. Gilt für alle, sobald die App neu geladen wird."))));
}

/* ---------- Direkt im Spiel: die gerade gezeigte Aufgabe bearbeiten ---------- */

/* Aus der Kennung „kapitel:kennung“ den Schlüssel der Korrektur. Neue Aufgaben haben „kapitel:neu-…“, ihr Schlüssel ist „neu-…“. */
function korrekturOrt(a){
  const i = a && a.id ? a.id.indexOf(":") : -1; if (i < 1) return null;
  const kapitel = a.id.slice(0, i), kennung = a.id.slice(i + 1);
  return {kapitel, schluessel:kennung.startsWith("neu-") ? kennung : a.id};
}
const imSpielBearbeitbar = a => istBearbeiter() && a && a.typ !== "rechnen" && !!korrekturOrt(a);
/* Übernimmt eine Änderung sofort in die laufende Sitzung (für alle anderen gilt sie nach dem Neuladen). */
function aufgabeErsetzen(a, neu){
  const id = a.id;
  for (const f of Object.keys(a)) if (f !== "id") delete a[f];
  Object.assign(a, neu, {id});
}
/* Knopf auf der Fragekarte: Fenster mit Formular. danach() zeichnet die Karte neu. */
function bearbeitKnopf(a, danach){
  if (!imSpielBearbeitbar(a)) return null;
  return h("button", {class:"textknopf bearbeitknopf", type:"button", onclick:() => {
    const ort = korrekturOrt(a), status = h("p", {class:"leise klein", role:"status"});
    const ausblenden = h("button", {class:"knopf klein", type:"button", onclick:async () => {
      if (!confirm("Diese Aufgabe für alle ausblenden?")) return;
      ausblenden.disabled = true;
      try { await korrekturSpeichern(ort.schluessel, {kapitel:ort.kapitel, geloescht:true, aufgabe:ort.schluessel.startsWith("neu-") ? a : undefined}); status.textContent = "Ausgeblendet. Ab dem nächsten Laden ist sie für alle weg."; }
      catch (e) { ausblenden.disabled = false; status.textContent = e.status === 401 || e.status === 403 ? "Abgelehnt: Deine Kennung steht noch nicht in den Firebase-Regeln." : "Hat nicht geklappt. Bist du online?"; }
    }}, "Aufgabe ausblenden");
    const zu = fenster(h("h2", {class:"fenstertitel"}, "Aufgabe bearbeiten"),
      formularBauen(ort.kapitel, ort.schluessel, a, false, neu => { aufgabeErsetzen(a, neu); zu(); if (danach) danach(); }),
      status, h("div", {class:"aktionen mitte"}, ausblenden, h("button", {class:"knopf klein", type:"button", onclick:() => zu()}, "Abbrechen")));
  }}, "✎ Bearbeiten");
}
