/*  Kassa – automatische Tests (Unit + End-to-End)
 *  Läuft mit dem echten kassa.html im Chromium (Playwright).
 *
 *  Start:   node tests/kassa.test.mjs
 *  Voraussetzung: Playwright + Chromium installiert (siehe tests/README.md).
 *
 *  Es werden KEINE echten Kassendaten verändert – jeder Test nutzt einen
 *  frischen, isolierten Browser-Kontext (eigener localStorage).
 */
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
import fs from 'fs';

const require = createRequire(import.meta.url);
// Playwright aus lokaler oder globaler Installation laden
let chromium;
for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
  try { ({ chromium } = require(p)); break; } catch (e) {}
}
if (!chromium) { console.error('Playwright nicht gefunden – siehe tests/README.md'); process.exit(2); }

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(path.resolve(__dirname, '..', 'kassa.html')).href;

let pass = 0, fail = 0;
const eq = (a, b, msg) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A === B) { pass++; /*console.log('ok  '+msg);*/ }
  else { fail++; console.error(`FAIL: ${msg}\n      erwartet ${B}, war ${A}`); }
};
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('FAIL: ' + msg); } };
const group = m => console.log('\n— ' + m);

// Dialog-Steuerung (prompt/confirm/alert) pro Seite
function attachDialogs(page) {
  const state = { prompt: '', cancel: false, confirm: true, messages: [] };
  page.on('dialog', async d => {
    state.messages.push(d.message());
    if (d.type() === 'prompt') { state.cancel ? await d.dismiss() : await d.accept(state.prompt); }
    else if (d.type() === 'confirm') { state.confirm ? await d.accept() : await d.dismiss(); }
    else await d.accept();
  });
  return state;
}

async function freshPage(browser, club) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const dlg = attachDialogs(page);
  await page.goto(FILE);
  if (club === 'fsgl') {
    await page.evaluate(() => localStorage.setItem('kassa_club', 'fsgl'));
    await page.reload();
  }
  await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
  return { ctx, page, errors, dlg };
}
// internen Zustand zurücksetzen (ohne echte Reset-Buttons)
const resetState = page => page.evaluate(() => {
  const K = window.KASSA;
  K.cart = {}; K.pfandBack = 0; K.day = K.leer(); K.archive = []; K.counter = {}; K.imported = { devices: {} };
  K.render(); K.updateCounter();
});

(async () => {
  const browser = await chromium.launch();

  // ================= 1. Cent-Konvertierung & Euro-Format ==================
  {
    group('Cent-Konvertierung & Euro-Format');
    const { ctx, page } = await freshPage(browser, 'scl');
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      const ci = s => { const v = K.centsFromInput(s); return Number.isNaN(v) ? 'NaN' : v; };
      return {
        e0: K.eur(0), e150: K.eur(150), e1234: K.eur(1234), e5: K.eur(5),
        e99: K.eur(99), e100: K.eur(100), eneg: K.eur(-200),
        c1: ci('12,50'), c2: ci('12.5'), c3: ci('0'), c4: ci(''), c5: ci('abc'),
        c6: ci('-5'), c7: ci('3,999'), c8: ci(' 7 '), c9: ci('0,50')
      };
    });
    eq(r.e0, '0,00 €', 'eur(0)');
    eq(r.e150, '1,50 €', 'eur(150)');
    eq(r.e1234, '12,34 €', 'eur(1234)');
    eq(r.e5, '0,05 €', 'eur(5)');
    eq(r.e99, '0,99 €', 'eur(99)');
    eq(r.e100, '1,00 €', 'eur(100)');
    eq(r.eneg, '−2,00 €', 'eur(-200) negativ');
    eq(r.c1, 1250, 'centsFromInput 12,50');
    eq(r.c2, 1250, 'centsFromInput 12.5');
    eq(r.c3, 0, 'centsFromInput 0');
    eq(r.c4, 'NaN', 'centsFromInput leer -> NaN');
    eq(r.c5, 'NaN', 'centsFromInput abc -> NaN');
    eq(r.c6, -500, 'centsFromInput -5');
    eq(r.c7, 400, 'centsFromInput 3,999 rundet');
    eq(r.c8, 700, 'centsFromInput mit Leerzeichen');
    eq(r.c9, 50, 'centsFromInput 0,50');
    await ctx.close();
  }

  // ================= 2. Warenkorb, Pfand, Summen (SCL) ====================
  {
    group('Warenkorb / Pfand / Summen (SCL)');
    const { ctx, page } = await freshPage(browser, 'scl');
    const t = await page.evaluate(() => {
      const K = window.KASSA, out = {};
      const set = c => { K.cart = c; };
      set({ bier50: 2 });               out.zweiBier = K.totals();             // 2×4,50 + 2×2 Pfand
      set({ schlipf: 1 });            out.schlipfNurWare = K.totals();        // Speise ohne Pfand
      set({ schlipf: 1, bier50: 1 });    out.gemischt = K.totals();
      set({ bier50: 1000 });            out.gross = K.totals();               // sehr große Menge
      set({ bier50: 2 }); K.pfandBack = 1; out.mitRetour = K.totals();       // 1 Becher zurück
      K.pfandBack = 0;
      return out;
    });
    eq(t.zweiBier, { wareC: 900, pfandC: 400, totalC: 1300 }, '2× Bier 0,5 = 13,00 €');
    eq(t.schlipfNurWare, { wareC: 900, pfandC: 0, totalC: 900 }, 'Schlipfkrapfen ohne Pfand');
    eq(t.gemischt, { wareC: 1350, pfandC: 200, totalC: 1550 }, 'Speise+Getränk');
    eq(t.gross, { wareC: 450000, pfandC: 200000, totalC: 650000 }, '1000× Bier exakt');
    eq(t.mitRetour, { wareC: 900, pfandC: 200, totalC: 1100 }, '2× Bier − 1 Becher retour');
    await ctx.close();
  }

  // ================= 3. SCL-Preise (0,50-Beträge, Schlipfkrapfen 9€) ======
  {
    group('SCL-Artikel & 0,50-Beträge');
    const { ctx, page } = await freshPage(browser, 'scl');
    const t = await page.evaluate(() => {
      const K = window.KASSA, out = {};
      K.cart = { schlipf: 1 };  out.schlipf = K.totals();     // 9,00 ohne Pfand
      K.cart = { soda: 3 };     out.soda = K.totals();        // 0,50 ohne Pfand
      K.cart = { bier50: 1, soda: 1 }; out.mix = K.totals();  // 4,50+2 Pfand + 0,50
      K.cart = { sommerbowl: 2 }; out.bowl = K.totals();      // 4,50 + 2 Pfand je Becher
      K.cart = {};
      return { out, items: K.MENU.length, name: K.CLUBCFG.name, bowl: K.byId('sommerbowl') };
    });
    eq(t.out.schlipf, { wareC: 900, pfandC: 0, totalC: 900 }, 'Schlipfkrapfen 9,00 €');
    eq(t.out.soda, { wareC: 150, pfandC: 0, totalC: 150 }, '3× Soda 0,50 = 1,50 €');
    eq(t.out.mix, { wareC: 500, pfandC: 200, totalC: 700 }, 'Bier + Soda-Aufpreis');
    eq(t.out.bowl, { wareC: 900, pfandC: 400, totalC: 1300 }, '2× SommerBowl 4,50 € + Pfand = 13,00 €');
    ok(t.bowl && t.bowl.name === 'SommerBowl' && t.bowl.c === 450 && t.bowl.pfand === true && t.bowl.cat === 'getraenke',
       'SommerBowl: 4,50 € Getränk mit Pfand vorhanden');
    eq(t.items, 14, 'SCL hat 14 Artikel (inkl. SommerBowl)');
    eq(t.name, 'SCL', 'SCL-Name korrekt');
    await ctx.close();
  }

  // ================= 4. Verkauf buchen + Doppelklick-Schutz ================
  {
    group('Verkauf buchen / Doppelklick-Schutz / zu wenig gegeben');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    // (a) leere Bestellung bucht nicht
    let s = await page.evaluate(() => { document.getElementById('btnNew').click(); return window.KASSA.day.count; });
    eq(s, 0, 'leere Bestellung wird nicht gebucht');
    // (b) normaler Verkauf bucht genau 1×
    s = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 2 }; K.render();
      document.getElementById('btnNew').click();
      return { count: K.day.count, ware: K.day.ware, pfandOut: K.day.pfandOut, items: K.day.items, cartLeer: Object.keys(K.cart).length };
    });
    eq(s.count, 1, 'ein Verkauf gebucht');
    eq(s.ware, 900, 'Ware 9,00 € gebucht');
    eq(s.pfandOut, 400, 'Pfand 4,00 € gebucht');
    eq(s.items, { bier50: 2 }, 'Artikelmenge gebucht');
    eq(s.cartLeer, 0, 'Warenkorb nach Buchung leer');
    // (c) Doppelklick bucht nur 1×
    s = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier30: 1 }; K.render();
      const b = document.getElementById('btnNew'); b.click(); b.click(); b.click();
      return K.day.count;
    });
    eq(s, 2, 'Doppel-/Dreifachklick bucht nur einen weiteren Verkauf');
    // (d) zu wenig gegeben -> Warnung, keine Buchung
    dlg.messages.length = 0;
    s = await page.evaluate(async () => {
      const K = window.KASSA; K.cart = { bier50: 1 }; K.render();            // 6,50 €
      document.getElementById('given').value = '5';
      document.getElementById('given').dispatchEvent(new Event('input'));
      document.getElementById('btnNew').click();
      return { count: K.day.count, cart: Object.keys(K.cart).length };
    });
    eq(s.count, 2, 'zu wenig gegeben -> kein weiterer Verkauf gebucht');
    eq(s.cart, 1, 'Warenkorb bleibt bei zu wenig Geld erhalten');
    ok(dlg.messages.some(m => /zu wenig/i.test(m)), 'Warnung "zu wenig gegeben" erscheint');
    // (e) leeres Gegeben-Feld erlaubt Buchung
    s = await page.evaluate(() => {
      const K = window.KASSA; document.getElementById('given').value = '';
      document.getElementById('given').dispatchEvent(new Event('input'));
      document.getElementById('btnNew').click();
      return K.day.count;
    });
    eq(s, 3, 'leeres Gegeben-Feld -> Buchung erlaubt');
    await ctx.close();
  }

  // ================= 5. Rückgeld =========================================
  {
    group('Rückgeld / Gegeben');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const rd = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 2 }; K.render();  // 13,00
      const g = document.getElementById('given'), out = document.getElementById('retOut');
      const setGiven = v => { g.value = v; g.dispatchEvent(new Event('input')); return out.textContent.replace(/\s+/g, ' ').trim(); };
      return { genug: setGiven('20'), knapp: setGiven('10'), exakt: setGiven('13'), leer: setGiven(''), negativ: setGiven('-5') };
    });
    ok(/Rückgeld/.test(rd.genug) && /7,00/.test(rd.genug), 'Rückgeld 7,00 € bei 20 gegeben');
    ok(/fehlen/.test(rd.knapp) && /3,00/.test(rd.knapp), 'zeigt "fehlen 3,00 €" bei 10 gegeben');
    ok(/Rückgeld/.test(rd.exakt) && /0,00/.test(rd.exakt), 'Rückgeld 0,00 € bei exakt');
    eq(rd.leer, '', 'leeres Feld zeigt kein Rückgeld');
    eq(rd.negativ, '', 'negative Eingabe zeigt kein Rückgeld');
    await ctx.close();
  }

  // ================= 6. Quick-Cash-Tasten (aufaddieren, C) ================
  {
    group('Schnelltasten Gegeben (1,2,5,10,20,50,100 & C)');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const r = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 1 }; K.render();
      const g = document.getElementById('given');
      const tap = v => document.querySelector(`.quickcash [data-cash="${v}"]`).click();
      g.value = ''; g.dispatchEvent(new Event('input'));
      tap('20'); tap('10'); tap('2');            // 32 €
      const after = g.value;
      document.querySelector('.quickcash .qc-clear').click();
      return { after, cleared: g.value };
    });
    eq(r.after, '32', 'Schnelltasten addieren 20+10+2 = 32');
    eq(r.cleared, '', 'C löscht das Feld');
    await ctx.close();
  }

  // ================= 7. Tagesstatistik / PIN / Verkäufe-Semantik ==========
  {
    group('Tagesstatistik, PIN & Verkäufe-Bedeutung');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    // 2 Kassenvorgänge mit zusammen 3 Artikeln
    await page.evaluate(() => {
      const K = window.KASSA;
      K.cart = { bier50: 2 }; document.getElementById('btnNew').click();  // 1 Vorgang, 2 Artikel
      K.cart = { schlipf: 1 }; document.getElementById('btnNew').click(); // 1 Vorgang, 1 Artikel
    });
    // falscher PIN
    dlg.prompt = '0000'; dlg.messages.length = 0;
    await page.click('#btnTag');
    ok(dlg.messages.some(m => /Falscher PIN/i.test(m)), 'falscher PIN wird abgelehnt');
    ok(!(await page.evaluate(() => document.getElementById('modal').classList.contains('open'))), 'Modal bleibt bei falschem PIN zu');
    // alter Standard-PIN 1234 gilt nicht mehr
    dlg.prompt = '1234'; dlg.messages.length = 0;
    await page.click('#btnTag');
    ok(dlg.messages.some(m => /Falscher PIN/i.test(m)), 'alter PIN 1234 wird abgelehnt');
    // richtiger PIN mit Leerzeichen (Handy-Tastatur)
    dlg.prompt = ' 1610 ';
    await page.click('#btnTag');
    const st = await page.evaluate(() => ({
      open: document.getElementById('modal').classList.contains('open'),
      count: document.getElementById('dCount').textContent,
      ware: document.getElementById('dWare').textContent
    }));
    ok(st.open, 'richtiger PIN 1610 (auch mit Leerzeichen) öffnet Auswertung');
    eq(st.count, '2', '"Verkäufe" = 2 Vorgänge (nicht 3 Artikel)');
    eq(st.ware.replace(/\s/g, ''), '18,00€', 'Umsatz Ware 18,00 € (2×4,50 + 9,00)');
    await ctx.close();
  }

  // ================= 8. Becher noch draußen darf nicht negativ sein =======
  {
    group('"Becher noch draußen" nicht negativ');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.prompt = '1610';
    const cups = await page.evaluate(() => {
      const K = window.KASSA;
      K.day = Object.assign(K.leer(), { ware: 450, pfandOut: 200, pfandBack: 600, count: 1, items: { bier50: 1 } });
      K.saveDay(); K.showDay();
      return document.getElementById('dCups').textContent;
    });
    eq(cups.trim(), '0 Becher', 'mehr Becher zurück als raus -> "0 Becher" statt negativ');
    await ctx.close();
  }

  // ================= 9. Tag abschließen ===================================
  {
    group('Tag abschließen');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.confirm = true; dlg.prompt = '1610';
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      K.day.startCash = 10000;                                   // 100 € Wechselgeld
      K.cart = { bier50: 1 }; document.getElementById('btnNew').click();
      document.getElementById('btnCloseDay').click();            // archivieren
      return { arch: K.archive.length, count: K.day.count, start: K.day.startCash, gesamtCount: K.gesamt().count };
    });
    eq(r.arch, 1, 'genau ein Tag archiviert');
    eq(r.count, 0, 'neuer Tag beginnt bei 0 Verkäufen');
    eq(r.start, 10000, 'Wechselgeld wird auf neuen Tag übernommen');
    eq(r.gesamtCount, 1, 'Gesamtstatistik bleibt erhalten');
    await ctx.close();
  }

  // ================= 10. Alter FSGL-Eintrag startet trotzdem SCL ==========
  {
    group('Alter FSGL-localStorage startet direkt die SCL-Kasse');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true;
    await resetState(page);
    await page.evaluate(() => { const K = window.KASSA; K.cart = { bier50: 3 }; document.getElementById('btnNew').click(); });
    await page.evaluate(() => localStorage.setItem('kassa_club', 'fsgl'));
    await page.reload();
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const stale = await page.evaluate(() => ({
      picker: !!document.getElementById('picker'),
      club: localStorage.getItem('kassa_club'),
      name: window.KASSA.CLUBCFG.name,
      ware: window.KASSA.gesamt().ware,
      count: window.KASSA.gesamt().count,
      menuKey: localStorage.getItem('kassa_tag2_scl') != null
    }));
    eq(stale.picker, false, 'kein Vereins-/Code-Overlay mehr');
    eq(stale.club, 'scl', 'alter FSGL-Eintrag wird auf scl gesetzt');
    eq(stale.name, 'SCL', 'Kasse startet als SCL');
    eq(stale.ware, 1350, 'SCL-Daten bleiben erhalten (3× Bier = 13,50 €)');
    eq(stale.count, 1, 'SCL-Verkäufe bleiben erhalten');
    ok(stale.menuKey, 'SCL-Schlüssel kassa_tag2_scl bleibt in Gebrauch');
    await ctx.close();
  }

  // ================= 11. Speichern & Wiederherstellen (Reload) ============
  {
    group('Warenkorb nach Neuladen wiederherstellen');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    await page.evaluate(() => { const K = window.KASSA; K.cart = { bier50: 2, schlipf: 1 }; K.pfandBack = 1; K.render(); });
    await page.reload(); await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const r = await page.evaluate(() => ({ cart: window.KASSA.cart, pb: window.KASSA.pfandBack }));
    eq(r.cart, { bier50: 2, schlipf: 1 }, 'offener Warenkorb nach Reload wiederhergestellt');
    eq(r.pb, 1, 'Becher-Retour nach Reload wiederhergestellt');
    await ctx.close();
  }

  // ================= 12. Beschädigte gespeicherte Daten ===================
  {
    group('Beschädigte localStorage-Daten');
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    attachDialogs(page);
    await page.goto(FILE);
    await page.evaluate(() => {
      localStorage.setItem('kassa_club', 'scl');
      localStorage.setItem('kassa2_scl', '{ kaputt');
      localStorage.setItem('kassa_tag2_scl', '"nicht-objekt"');
      localStorage.setItem('kassa_fest2_scl', '{"nicht":"array"}');
      localStorage.setItem('kassa_cnt_scl', '[1,2,3]');
    });
    await page.reload();
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const r = await page.evaluate(() => ({ cart: window.KASSA.cart, day: window.KASSA.day, arch: window.KASSA.archive }));
    eq(errors.length, 0, 'keine unbehandelten Fehler trotz kaputter Daten');
    eq(r.cart, {}, 'kaputter Warenkorb -> leer');
    eq(r.day.ware, 0, 'kaputte Tagesdaten -> 0');
    ok(Array.isArray(r.arch) && r.arch.length === 0, 'kaputtes Archiv -> leeres Array');
    await ctx.close();
  }

  // ================= 13. QR Encode/Decode + Bericht-Anzeige ===============
  {
    group('QR Encode/Decode & Bericht');
    const { ctx, page } = await freshPage(browser, 'scl');
    const rt = await page.evaluate(() => {
      const K = window.KASSA;
      const obj = { v: 2, club: 'SCL', t: '30.07.2026', w: 12345, po: 200, pb: 0, c: 7, it: [{ n: 'Prosecco Öäü ß €', q: 3 }], days: [{ s: 'x', cash: 12545, n: 7 }] };
      const enc = K.b64urlEncode(JSON.stringify(obj));
      const dec = JSON.parse(K.b64urlDecode(enc));
      return { same: JSON.stringify(obj) === JSON.stringify(dec), enc, umlaut: dec.it[0].n };
    });
    ok(rt.same, 'QR-Payload Encode->Decode identisch');
    eq(rt.umlaut, 'Prosecco Öäü ß €', 'Umlaute/Sonderzeichen bleiben erhalten');
    await ctx.close();
    // Bericht per #r= in FRISCHEM Kontext (ohne Vereinswahl) öffnen
    const rctx = await browser.newContext();
    const rpage = await rctx.newPage();
    attachDialogs(rpage);
    await rpage.goto(FILE + '#r=' + rt.enc);
    await rpage.waitForFunction(() => document.getElementById('report').classList.contains('open'));
    const rep = await rpage.evaluate(() => ({
      open: document.getElementById('report').classList.contains('open'),
      src: (document.getElementById('reportImg').src || '').slice(0, 22),
      picker: !!document.getElementById('picker'),
      kassa: !!window.KASSA
    }));
    ok(rep.open, 'QR-Bericht öffnet sich ohne Kassenstart');
    eq(rep.src, 'data:image/png;base64,', 'Bericht als PNG-Bild erzeugt');
    ok(!rep.picker && !rep.kassa, 'im Bericht-Modus keine Kassenoberfläche');
    await rctx.close();
  }

  // ================= 14. Kaputte/ leere QR-URL -> kein Blackout ===========
  {
    group('Beschädigte QR-URL blockiert nicht');
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    attachDialogs(page);
    await page.goto(FILE + '#r=####kaputt####');
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const r = await page.evaluate(() => ({
      picker: !!document.getElementById('picker'),
      report: document.getElementById('report').classList.contains('open'),
      kassa: !!window.KASSA
    }));
    eq(errors.length, 0, 'kaputte QR-URL wirft keinen Fehler');
    ok(r.kassa && !r.report && !r.picker, 'kaputte QR-URL -> Kasse startet direkt statt leerer Seite');
    await ctx.close();
  }

  // ================= 15. Long-Press = +5, kein Extra +1 ===================
  {
    group('Lange drücken = +5 (kein zusätzliches +1)');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const btn = await page.$('button.item[data-id="bier50"]');
    const box = await btn.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(680);           // > 550 ms -> Langdruck
    await page.mouse.up();
    let five = await page.evaluate(() => window.KASSA.cart.bier50 || 0);
    eq(five, 5, 'Langdruck bucht genau +5');
    // schnelles 3× Tippen = +3
    await resetState(page);
    await btn.click(); await btn.click(); await btn.click();
    const three = await page.evaluate(() => window.KASSA.cart.bier50 || 0);
    eq(three, 3, 'schnelles 3× Tippen = +3 (kein Doppelzählen)');
    await ctx.close();
  }

  // ================= 16. Artikel im Warenkorb +/- und entfernen ===========
  {
    group('Bestellliste +/- und Entfernen bei 0');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const r = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 1 }; K.render();
      document.querySelector('#order [data-a="bier50"]').click();  // +1 -> 2
      document.querySelector('#order [data-a="bier50"]').click();  // +1 -> 3
      const nach3 = K.cart.bier50;
      document.querySelector('#order [data-d="bier50"]').click();  // -1 -> 2
      const nach2 = K.cart.bier50;
      // bis 0 -> Artikel verschwindet
      document.querySelector('#order [data-d="bier50"]').click();
      document.querySelector('#order [data-d="bier50"]').click();
      return { nach3, nach2, weg: (K.cart.bier50 === undefined), empty: document.querySelector('#order .empty') !== null };
    });
    eq(r.nach3, 3, '+ in der Liste erhöht'); eq(r.nach2, 2, '− in der Liste verringert');
    ok(r.weg, 'Artikel bei Menge 0 entfernt'); ok(r.empty, 'leere Bestellung zeigt Hinweis');
    await ctx.close();
  }

  // ================= 17. Start ohne Code, Tagessumme mit 1610 =============
  {
    group('Start ohne Code-Abfrage, Tagessumme fragt 1610');
    const { ctx, page, dlg } = await freshPage(browser, null);
    const start = await page.evaluate(() => ({
      picker: !!document.getElementById('picker'),
      kassa: !!window.KASSA,
      name: window.KASSA && window.KASSA.CLUBCFG.name,
      club: localStorage.getItem('kassa_club'),
      items: document.querySelectorAll('button.item').length
    }));
    eq(start.picker, false, 'kein Start-Overlay');
    ok(start.kassa, 'Kasse startet ohne Code');
    eq(start.name, 'SCL', 'SCL ist aktiv');
    eq(start.club, 'scl', 'kassa_club wird auf scl gesetzt');
    ok(start.items >= 14, 'SCL-Artikel sind sofort sichtbar');
    ok(!dlg.messages.some(m => /Code eingeben/i.test(m)), 'beim Start keine Code-Abfrage');
    dlg.prompt = '0000'; dlg.messages.length = 0;
    await page.click('#btnTag');
    ok(dlg.messages.some(m => /PIN für Auswertung/i.test(m)), 'Tagessumme fragt nach dem PIN');
    ok(dlg.messages.some(m => /Falscher PIN/i.test(m)), 'falscher Tagessumme-PIN wird abgelehnt');
    dlg.prompt = ' 1610 ';
    await page.click('#btnTag');
    ok(await page.evaluate(() => document.getElementById('modal').classList.contains('open')), 'PIN 1610 öffnet Tagessumme');
    await ctx.close();
  }

  // ================= 18. 2-Tablet-Zusammenführung (Merge) =================
  {
    group('SCL 2-Tablet-Zusammenführung');
    // 2. Tablet erzeugt Merge-Payload
    const t2 = await freshPage(browser, 'scl');
    const mergeHash = await t2.page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 1 }; document.getElementById('btnNew').click();
      K.cart = { schlipf: 1 }; document.getElementById('btnNew').click();
      const g = K.gesamt();
      const p = { v: 3, club: 'SCL', dev: K.DEVID, t: '30.07.2026', w: g.ware, po: g.pfandOut, pb: g.pfandBack, c: g.count };
      return '#m=' + K.b64urlEncode(JSON.stringify(p));
    });
    const dev2 = await t2.page.evaluate(() => window.KASSA.DEVID);
    await t2.ctx.close();
    // Haupt-Tablet
    const main = await freshPage(browser, 'scl');
    main.dlg.prompt = '1610';
    const res = await main.page.evaluate(hash => {
      const K = window.KASSA; K.cart = { bier50: 1 }; document.getElementById('btnNew').click(); // 6,50
      location.hash = hash.slice(1);
      K.handleMergeUrl();
      K.showDay();
      return {
        imp: K.impCount(),
        title: document.getElementById('bothTitle').textContent,
        main: document.getElementById('bMain').textContent.replace(/\s/g, ''),
        other: document.getElementById('bOther').textContent.replace(/\s/g, ''),
        total: document.getElementById('bCash').textContent.replace(/\s/g, ''),
        visible: document.getElementById('bothBox').style.display !== 'none'
      };
    }, mergeHash);
    ok(res.visible, 'Gesamt-Box sichtbar nach Merge');
    eq(res.imp, 1, 'ein fremdes Tablet übernommen');
    ok(/SCL gesamt/.test(res.title), 'Titel "SCL gesamt"');
    eq(res.main, '6,50€', 'Haupt-Tablet 6,50 €');
    eq(res.other, '15,50€', '2. Tablet 15,50 €');
    eq(res.total, '22,00€', 'Gesamt beide 22,00 €');
    // Re-Scan zählt nicht doppelt
    const re = await main.page.evaluate(hash => {
      const K = window.KASSA; location.hash = hash.slice(1); K.handleMergeUrl(); K.showDay();
      return { imp: K.impCount(), total: document.getElementById('bCash').textContent.replace(/\s/g, '') };
    }, mergeHash);
    eq(re.imp, 1, 'Re-Scan: kein zweites Tablet');
    eq(re.total, '22,00€', 'Re-Scan: Summe bleibt 22,00 €');
    await main.ctx.close();
  }

  // ================= 19. QR erzeugen + Fallback auf PNG ===================
  {
    group('QR-Statistik erzeugen & Fallback');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.prompt = '1610';
    await page.evaluate(() => { const K = window.KASSA; K.cart = { bier50: 3 }; document.getElementById('btnNew').click(); });
    // normaler QR
    await page.click('#btnTag');
    await page.click('#btnSend');
    const qr = await page.evaluate(() => ({
      open: document.getElementById('qrmodal').classList.contains('open'),
      svg: !!document.querySelector('#qrbox svg')
    }));
    ok(qr.open, 'QR-Fenster öffnet sich');
    ok(qr.svg, 'QR-Code als SVG erzeugt');
    // Fallback: qrcode-Bibliothek "fehlt" -> Angebot, Bild direkt anzuzeigen
    dlg.confirm = true;
    const fb = await page.evaluate(() => {
      document.getElementById('qrmodal').classList.remove('open');
      window.qrcode = undefined;                       // Bibliothek simuliert fehlend
      window.KASSA.makeTransfer();                      // ruft intern showQr -> false -> Fallback
      return document.getElementById('report').classList.contains('open');
    });
    ok(fb, 'ohne QR-Bibliothek: Statistik wird als Bild (PNG) angeboten – kein Datenverlust');
    await ctx.close();
  }

  // ================= 20. Speicherfehler wird sichtbar gewarnt =============
  {
    group('Speicherfehler -> sichtbare Warnung (nicht still ignoriert)');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.messages.length = 0;
    const warned = await page.evaluate(() => {
      // Speichern scheitern lassen (Prototyp-Methode ersetzen -> simuliert vollen Speicher)
      Storage.prototype.setItem = function () { throw new Error('QuotaExceeded'); };
      const K = window.KASSA; K.cart = { bier50: 1 }; K.render();  // render -> save -> store -> Fehler
      return true;
    });
    ok(warned, 'Render mit fehlgeschlagenem Speichern stürzt nicht ab');
    ok(dlg.messages.some(m => /nicht.*gespeichert|ACHTUNG/i.test(m)), 'klare Warnung bei fehlgeschlagenem Speichern');
    await ctx.close();
  }

  // ================= 21. Editor: Karte & Namen bearbeiten =================
  {
    group('Editor – Artikel/Preise/Vereinsname bearbeiten');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true; dlg.prompt = '1610';
    await page.evaluate(() => { window.KASSA.resetMenu(); window.KASSA.rebuildCard(); });

    // (a) Neues Getränk hinzufügen
    let r = await page.evaluate(() => {
      document.getElementById('btnEdit').click();
      document.querySelector('#admin .ed-add[data-cat="getraenke"]').click();
      const rows = document.querySelectorAll('#edGetraenke .edrow');
      const row = rows[rows.length - 1];
      row.querySelector('.ed-name').value = 'Testbowl';
      row.querySelector('.ed-price').value = '5';
      // Pfand ist bei neuem Getränk standardmäßig an
      document.getElementById('edSave').click();
      const K = window.KASSA;
      const it = K.MENU.find(m => m.name === 'Testbowl');
      const btn = !!document.querySelector('button.item .name');
      let total = null;
      if (it) { K.cart = { [it.id]: 1 }; total = K.totals(); K.cart = {}; }
      return { found: !!it, c: it && it.c, pfand: it && it.pfand, cat: it && it.cat, total,
        inGrid: Array.from(document.querySelectorAll('#gridGetraenke .name')).some(n => n.textContent === 'Testbowl') };
    });
    ok(r.found, 'neues Getränk gespeichert'); eq(r.c, 500, 'Preis 5,00 € übernommen');
    eq(r.pfand, true, 'neues Getränk hat Pfand'); eq(r.cat, 'getraenke', 'Kategorie Getränk');
    ok(r.inGrid, 'neues Getränk erscheint im Raster');
    eq(r.total, { wareC: 500, pfandC: 200, totalC: 700 }, 'verkaufbar: 5,00 € + 2 € Pfand = 7,00 €');

    // (b) Preis eines bestehenden Artikels ändern
    r = await page.evaluate(() => {
      document.getElementById('btnEdit').click();
      const row = document.querySelector('#edSpeisen .edrow');            // erste Speise (Schlipfkrapfen)
      const id = row.dataset.id;
      row.querySelector('.ed-price').value = '10';
      document.getElementById('edSave').click();
      return { id, c: window.KASSA.byId(window.KASSA.MENU.find(m => m.cat === 'speisen').id).c };
    });
    eq(r.c, 1000, 'geänderter Preis 10,00 € wirksam');

    // (c) Vereinsname ändern
    r = await page.evaluate(() => {
      document.getElementById('btnEdit').click();
      document.getElementById('edClubName').value = 'Testverein';
      document.getElementById('edSave').click();
      return { name: window.KASSA.clubName(), header: document.getElementById('clubName').textContent,
        qrClub: window.KASSA.statsPayload().club };
    });
    eq(r.name, 'Testverein', 'Vereinsname geändert');
    eq(r.header, 'Testverein', 'Kopfzeile zeigt neuen Namen');
    eq(r.qrClub, 'Testverein', 'QR-Statistik nutzt neuen Namen');
    await ctx.close();
  }

  // ================= 22. Editor: Löschen, Historie, Reset, Persistenz =====
  {
    group('Editor – Löschen/Historie/Reset/Persistenz');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true; dlg.prompt = '1610';
    await page.evaluate(() => { window.KASSA.resetMenu(); window.KASSA.rebuildCard(); window.KASSA.day = window.KASSA.leer(); window.KASSA.archive = []; });

    // Artikel verkaufen, dann löschen -> Historie zeigt den Namen weiter
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      const bl = K.MENU.find(m => m.id === 'prosecco');          // Prosecco
      const soldName = bl.name;
      K.cart = { prosecco: 2 }; document.getElementById('btnNew').click();   // verkauft
      // löschen
      document.getElementById('btnEdit').click();
      const row = document.querySelector('#edGetraenke .edrow[data-id="prosecco"]');
      row.querySelector('.ed-del').click();
      document.getElementById('edSave').click();
      const stillInMenu = !!K.byId('prosecco');
      const histName = K.itemName('prosecco');
      // Statistik zeigt den gelöschten Artikel noch
      K.showDay();
      const inStats = Array.from(document.querySelectorAll('#dItems .ir span'))
        .some(s => s.textContent === soldName);
      return { stillInMenu, histName, soldName, inStats };
    });
    eq(r.stillInMenu, false, 'gelöschter Artikel ist aus der Karte weg');
    eq(r.histName, r.soldName, 'Name bleibt für die Historie erhalten');
    ok(r.inStats, 'verkaufter, dann gelöschter Artikel erscheint weiter in der Statistik');

    // Reset auf Standard
    const rr = await page.evaluate(() => {
      document.getElementById('btnEdit').click();
      document.getElementById('edReset').click();     // confirm -> accept
      document.getElementById('edCancel').click();
      return { len: window.KASSA.MENU.length, hasBl: !!window.KASSA.byId('prosecco') };
    });
    eq(rr.len, 14, 'Reset stellt SCL-Standard (14 Artikel) wieder her');
    ok(rr.hasBl, 'Standard-Artikel nach Reset wieder da');

    // Persistenz: Custom-Karte übersteht Neuladen
    await page.evaluate(() => {
      const K = window.KASSA;
      document.getElementById('btnEdit').click();
      document.querySelector('#admin .ed-add[data-cat="speisen"]').click();
      const rows = document.querySelectorAll('#edSpeisen .edrow');
      const row = rows[rows.length - 1];
      row.querySelector('.ed-name').value = 'Pommes';
      row.querySelector('.ed-price').value = '3.5';
      document.getElementById('edSave').click();
    });
    await page.reload(); await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const pers = await page.evaluate(() => { const p = window.KASSA.MENU.find(m => m.name === 'Pommes'); return p ? p.c : null; });
    eq(pers, 350, 'bearbeitete Karte bleibt nach Neuladen erhalten (Pommes 3,50 €)');
    await ctx.close();
  }

  // ================= 23. Sicherheit: Artikelname wird escaped (kein XSS) ==
  {
    group('Sicherheit – Artikelname wird escaped');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true; dlg.prompt = '1610';
    await page.evaluate(() => { window.KASSA.resetMenu(); window.KASSA.rebuildCard(); });
    const r = await page.evaluate(() => {
      document.getElementById('btnEdit').click();
      document.querySelector('#admin .ed-add[data-cat="getraenke"]').click();
      const rows = document.querySelectorAll('#edGetraenke .edrow');
      const row = rows[rows.length - 1];
      const payload = '<img src=x onerror=1>';
      row.querySelector('.ed-name').value = payload;
      row.querySelector('.ed-price').value = '1';
      document.getElementById('edSave').click();
      // In keinem Raster darf ein echtes <img> injiziert worden sein
      const injected = document.querySelector('#gridGetraenke .name img');
      const textShown = Array.from(document.querySelectorAll('#gridGetraenke .name'))
        .some(n => n.textContent === payload);
      return { injected: !!injected, textShown };
    });
    eq(r.injected, false, 'kein echtes <img> durch Artikelname injiziert (XSS verhindert)');
    ok(r.textShown, 'Sonderzeichen werden als Text angezeigt');
    await ctx.close();
  }

  // ================= 24. Veranstaltungsname (Standard, custom, QR, Dateiname)
  {
    group('Veranstaltungsname – Standard, Custom, QR, Dateiname');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true; dlg.prompt = '1610';
    const def = await page.evaluate(() => ({
      name: window.KASSA.eventName(),
      header: document.getElementById('eventName').textContent,
      slug: window.KASSA.eventSlug(window.KASSA.eventName()),
      file: window.KASSA.reportDownloadName({}),
      payloadEv: window.KASSA.statsPayload().ev,
      fallback: window.KASSA.payloadEventName({ v:2 }),
      fallbackFile: window.KASSA.reportDownloadName({ v:2, club:'SCL' }),
      testinfo: document.querySelector('.testinfo').textContent
    }));
    eq(def.name, 'Dreikönigsmarkt Lienz', 'Standard-Veranstaltungsname');
    eq(def.header, 'Dreikönigsmarkt Lienz', 'Kopfzeile zeigt Standard-Veranstaltung');
    eq(def.slug, 'dreikoenigsmarkt-lienz', 'Slug aus Standardname');
    eq(def.file, 'dreikoenigsmarkt-lienz-statistik.png', 'Standard-Dateiname');
    eq(def.payloadEv, 'Dreikönigsmarkt Lienz', 'QR-Payload enthält Standard-Veranstaltung');
    eq(def.fallback, 'Dreikönigsmarkt Lienz', 'ältere QR-Codes ohne ev -> Fallback');
    eq(def.fallbackFile, 'dreikoenigsmarkt-lienz-statistik.png', 'älterer QR -> Fallback-Dateiname');
    ok(/10\.01\.2027/.test(def.testinfo), 'Testphase-Hinweis aktualisiert');

    const custom = await page.evaluate(() => {
      document.getElementById('btnTag').click();
      document.getElementById('btnEdit').click();
      document.getElementById('edEventName').value = 'Adventmarkt Lienz';
      document.getElementById('edSave').click();
      return {
        name: window.KASSA.eventName(),
        header: document.getElementById('eventName').textContent,
        stored: JSON.parse(localStorage.getItem('kassa_ename_scl')),
        payloadEv: window.KASSA.statsPayload().ev,
        file: window.KASSA.reportDownloadName(window.KASSA.statsPayload()),
        slug: window.KASSA.eventSlug('Adventmarkt Lienz')
      };
    });
    eq(custom.name, 'Adventmarkt Lienz', 'eigener Veranstaltungsname gespeichert');
    eq(custom.header, 'Adventmarkt Lienz', 'Kopfzeile zeigt eigenen Namen');
    eq(custom.stored, 'Adventmarkt Lienz', 'localStorage kassa_ename_scl');
    eq(custom.payloadEv, 'Adventmarkt Lienz', 'QR-Payload nutzt eigenen Namen');
    eq(custom.file, 'adventmarkt-lienz-statistik.png', 'Dateiname aus eigenem Namen');
    eq(custom.slug, 'adventmarkt-lienz', 'Slug aus eigenem Namen');
    await ctx.close();
  }

  // ================= 25. Eigenes Logo speichern / zurücksetzen =============
  {
    group('Logo – Standard, Custom, Reset, Vereinstrennung');
    const { ctx, page } = await freshPage(browser, 'scl');
    const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const a = await page.evaluate((logo) => {
      const K = window.KASSA;
      const def = K.eventLogoSrc();
      K.saveEventLogo(logo);
      return {
        def,
        custom: K.eventLogoSrc(),
        stored: JSON.parse(localStorage.getItem('kassa_logo_scl')),
        header: document.querySelector('header .logo').getAttribute('src'),
        radius: getComputedStyle(document.querySelector('header .logo')).borderRadius,
        shadow: getComputedStyle(document.querySelector('header .logo')).boxShadow
      };
    }, tiny);
    eq(a.def, 'dreikoenigsmarkt-logo.png', 'Standardlogo ist das Dreikönigsmarkt-Emblem');
    eq(a.custom, tiny, 'eigenes Logo wird verwendet');
    eq(a.stored, tiny, 'eigenes Logo liegt in localStorage');
    eq(a.header, tiny, 'Kopfzeile zeigt eigenes Logo');
    ok(a.radius === '50%' || parseFloat(a.radius) >= 50, 'Logo wird kreisrund dargestellt');
    ok(a.shadow && a.shadow !== 'none', 'Logo hat einen dezenten hellen Ring');

    const rst = await page.evaluate(() => {
      window.KASSA.resetEventLogo();
      return {
        src: window.KASSA.eventLogoSrc(),
        stored: localStorage.getItem('kassa_logo_scl'),
        header: document.querySelector('header .logo').getAttribute('src')
      };
    });
    eq(rst.src, 'dreikoenigsmarkt-logo.png', 'Reset stellt Standardlogo wieder her');
    eq(rst.stored, null, 'Reset löscht gespeichertes Logo');
    eq(rst.header, 'dreikoenigsmarkt-logo.png', 'Kopfzeile nach Reset wieder Standardlogo');

    await page.evaluate((logo) => {
      window.KASSA.saveEventLogo(logo);
      localStorage.setItem('kassa_logo_fsgl', JSON.stringify(logo));
    }, tiny);
    await page.reload(); await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const scl = await page.evaluate(() => ({ src: window.KASSA.eventLogoSrc(), stored: JSON.parse(localStorage.getItem('kassa_logo_scl')) }));
    eq(scl.src, tiny, 'eigenes SCL-Logo bleibt nach Reload erhalten');
    eq(scl.stored, tiny, 'SCL-Logo liegt weiter in localStorage');
    await ctx.close();
  }

  // ================= 26. Deutscher Speisekarten-OCR-Parser =================
  {
    group('OCR-Parser – Preise, Größen, Rubriken, Pfand');
    const { ctx, page } = await freshPage(browser, 'scl');
    const parsed = await page.evaluate(() => {
      const P = window.KASSA.parseMenuOcr;
      const one = t => P(t);
      return {
        euroKomma: one('Glühwein 4,50 €'),
        euroPrefix: one('Chilli € 8,50'),
        euroDot: one('Cola 4.50'),
        dash: one('Breze 4,-'),
        dash2: one('Krapfen 4,--'),
        eurWort: one('Punsch 4,50 EUR'),
        leaders: one('Glühwein ........ 4,50'),
        size30: one('Bier 0,3 l 3,50 €'),
        size50: one('Radler 0,5 l ........ 4,50'),
        size25: one('Wein 0,25l 3,00'),
        shot: one('Schnaps 2 cl 2,50 €'),
        shot4: one('Obstler 4cl 3,-'),
        sections: one('Speisen\nBauernwurst 7,00\nGetränke\nMineral 0,3 l 3,00 €'),
        headers: one('Küche\nGulasch 8,50\nHeißgetränke\nJagatee 4,00\nAlkoholfrei\nSaft 2,50\nBier\nRadler 4,-'),
        foodKw: one('Käsekrainer 5,50\nPommes 3,00\nTirtln 4,50'),
        drinkKw: one('Kaffee 2,50\nKakao 2,80\nProsecco 4,00'),
        noise: one('Seite 1\nAlle Preise inkl. MwSt.\n----\n'),
        multiline: one('Glühwein\n4,50 €'),
        mixed: one('SPEISEN\nChili sin carne ........ € 8,50\nGETRÄNKE\nGlühwein 0,2 l ........ 4,50\nSchnaps 2cl ........ 2,50')
      };
    });
    const find = (arr, name) => (arr||[]).find(x => x.name.toLowerCase().indexOf(name.toLowerCase())>=0);

    ok(parsed.euroKomma.length===1 && parsed.euroKomma[0].c===450, 'Preis 4,50 € -> 450 Cent');
    eq(parsed.euroKomma[0].cat, 'getraenke', 'Glühwein -> Getränk');
    eq(parsed.euroKomma[0].pfand, true, 'Glühwein hat Pfand');

    ok(parsed.euroPrefix.length===1 && parsed.euroPrefix[0].c===850, 'Preis € 8,50 -> 850 Cent');
    eq(parsed.euroPrefix[0].cat, 'speisen', 'Chilli -> Speise');
    eq(parsed.euroPrefix[0].pfand, false, 'Speise ohne Pfand');

    ok(parsed.euroDot.length===1 && parsed.euroDot[0].c===450, 'Preis 4.50 -> 450 Cent');
    ok(parsed.dash.length===1 && parsed.dash[0].c===400, 'Preis 4,- -> 400 Cent');
    ok(parsed.dash2.length===1 && parsed.dash2[0].c===400, 'Preis 4,-- -> 400 Cent');
    ok(parsed.eurWort.length===1 && parsed.eurWort[0].c===450, 'Preis 4,50 EUR -> 450 Cent');
    ok(parsed.leaders.length===1 && /glühwein/i.test(parsed.leaders[0].name) && parsed.leaders[0].c===450, 'Punktlinien vor dem Preis');

    ok(parsed.size30.length===1 && parsed.size30[0].c===350, '0,3 l wird nicht als Preis gelesen');
    ok(/0,3/.test(parsed.size30[0].name), 'Größe 0,3 l bleibt im Namen');
    ok(parsed.size50.length===1 && parsed.size50[0].c===450, '0,5 l wird nicht als Preis gelesen');
    ok(parsed.size25.length===1 && parsed.size25[0].c===300, '0,25l wird nicht als Preis gelesen');

    ok(parsed.shot.length===1 && parsed.shot[0].c===250 && parsed.shot[0].pfand===false, '2 cl Schnaps ohne Pfand');
    ok(parsed.shot4.length===1 && parsed.shot4[0].c===300 && parsed.shot4[0].cat==='getraenke' && parsed.shot4[0].pfand===false, '4cl Shot ohne Pfand');

    eq(parsed.sections.length, 2, 'Rubriken Speisen/Getränke liefern 2 Artikel');
    eq(find(parsed.sections, 'wurst').cat, 'speisen', 'nach Speisen-Header -> Speise');
    eq(find(parsed.sections, 'mineral').cat, 'getraenke', 'nach Getränke-Header -> Getränk');
    eq(find(parsed.sections, 'mineral').pfand, true, 'Mineral mit Pfand');

    ok(find(parsed.headers, 'gulasch') && find(parsed.headers, 'gulasch').cat==='speisen', 'Küche-Header -> Speise');
    ok(find(parsed.headers, 'jagatee') && find(parsed.headers, 'jagatee').cat==='getraenke', 'Heißgetränke-Header');
    ok(find(parsed.headers, 'saft') && find(parsed.headers, 'saft').cat==='getraenke', 'Alkoholfrei-Header');
    ok(find(parsed.headers, 'radler') && find(parsed.headers, 'radler').c===400, 'Bier-Header + 4,-');

    ok(find(parsed.foodKw, 'krainer') && find(parsed.foodKw, 'krainer').cat==='speisen', 'Wurst-Keyword -> Speise');
    ok(find(parsed.foodKw, 'pommes') && find(parsed.foodKw, 'pommes').pfand===false, 'Pommes ohne Pfand');
    ok(find(parsed.foodKw, 'tirtl') && find(parsed.foodKw, 'tirtl').cat==='speisen', 'Tirtln -> Speise');

    ok(find(parsed.drinkKw, 'kaffee') && find(parsed.drinkKw, 'kaffee').cat==='getraenke', 'Kaffee -> Getränk');
    ok(find(parsed.drinkKw, 'kakao') && find(parsed.drinkKw, 'kakao').pfand===true, 'Kakao mit Pfand');
    ok(find(parsed.drinkKw, 'prosecco') && find(parsed.drinkKw, 'prosecco').cat==='getraenke', 'Prosecco -> Getränk');

    eq(parsed.noise.length, 0, 'Rauschzeilen ohne Preis werden ignoriert');
    ok(parsed.multiline.length===1 && parsed.multiline[0].c===450, 'Name und Preis auf zwei Zeilen');

    eq(parsed.mixed.length, 3, 'gemischte Karte: 3 Artikel');
    eq(find(parsed.mixed, 'chili').c, 850, 'Chili € 8,50');
    eq(find(parsed.mixed, 'glühwein').cat, 'getraenke', 'Glühwein in Getränke-Rubrik');
    eq(find(parsed.mixed, 'schnaps').pfand, false, 'Schnaps in gemischter Karte ohne Pfand');
    await ctx.close();
  }

  // ================= 27. App-Name, Manifest, Service Worker ===============
  {
    group('App-Name, Manifest & Service Worker');
    const { ctx, page } = await freshPage(browser, 'scl');
    const ui = await page.evaluate(() => ({
      title: document.title,
      h1: document.querySelector('header h1').childNodes[0].textContent.trim(),
      apple: document.querySelector('meta[name="apple-mobile-web-app-title"]').content,
      appName: document.querySelector('meta[name="application-name"]').content,
      eventField: !!document.getElementById('edEventName'),
      pin: window.KASSA.DEFAULT_PIN
    }));
    eq(ui.title, 'Dreikönigsmarkt Kassa', 'Dokumenttitel');
    eq(ui.h1, 'Dreikönigsmarkt Kassa', 'Kopfzeile h1');
    eq(ui.apple, 'Dreikönigsmarkt Kassa', 'Apple-Web-App-Titel');
    eq(ui.appName, 'Dreikönigsmarkt Kassa', 'application-name');
    ok(ui.eventField, 'Veranstaltung (Anzeige) bleibt editierbar');
    eq(ui.pin, '1610', 'Standard-PIN ist 1610');
    await ctx.close();

    const root = path.resolve(__dirname, '..');
    const man = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    eq(man.name, 'Dreikönigsmarkt Kassa', 'manifest name');
    eq(man.short_name, 'Dreikönigsmarkt Kassa', 'manifest short_name');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    ok(/kassa-v13/.test(sw), 'Service Worker Cache kassa-v13');
    ok(/skipWaiting/.test(sw) && /clients\.claim/.test(sw), 'SW aktiviert Updates sofort');
    const assets = [...sw.matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
    ok(assets.length >= 8, 'SW listet Cache-Dateien');
    for (const a of assets) ok(fs.existsSync(path.join(root, a)), 'SW-Asset existiert: ' + a);
  }

  // ================= 28. Komma-Preise, Gegeben, gelöschter Warenkorb ======
  {
    group('Komma-Preise, Gegeben mit Komma, gelöschter Artikel im Warenkorb');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    dlg.confirm = true; dlg.prompt = '1610';
    await page.evaluate(() => { window.KASSA.resetMenu(); window.KASSA.rebuildCard(); });
    const comma = await page.evaluate(() => {
      const K = window.KASSA;
      const ci = s => { const v = K.centsFromInput(s); return Number.isNaN(v) ? 'NaN' : v; };
      return { a: ci('4,50'), b: ci('4,50 €'), c: ci('1.234,50') };
    });
    eq(comma.a, 450, 'centsFromInput 4,50');
    eq(comma.b, 450, 'centsFromInput 4,50 €');
    eq(comma.c, 123450, 'centsFromInput 1.234,50');

    const given = await page.evaluate(() => {
      const K = window.KASSA; K.cart = { bier50: 2 }; K.render();  // 13,00
      const g = document.getElementById('given'), out = document.getElementById('retOut');
      g.value = '20,00'; g.dispatchEvent(new Event('input'));
      return out.textContent.replace(/\s+/g, ' ').trim();
    });
    ok(/Rückgeld/.test(given) && /7,00/.test(given), 'Gegeben 20,00 mit Komma -> Rückgeld 7,00 €');

    const added = await page.evaluate(() => {
      document.getElementById('btnTag').click();
      document.getElementById('btnEdit').click();
      document.querySelector('#admin .ed-add[data-cat="getraenke"]').click();
      const rows = document.querySelectorAll('#edGetraenke .edrow');
      const row = rows[rows.length - 1];
      row.querySelector('.ed-name').value = 'KommaTrunk';
      row.querySelector('.ed-price').value = '4,50';
      document.getElementById('edSave').click();
      const it = window.KASSA.MENU.find(m => m.name === 'KommaTrunk');
      return it ? it.c : null;
    });
    eq(added, 450, 'Editor akzeptiert Preis 4,50 mit Komma');

    const gone = await page.evaluate(() => {
      const K = window.KASSA;
      const it = K.MENU.find(m => m.name === 'KommaTrunk');
      K.cart = { [it.id]: 2 }; K.render();
      document.getElementById('btnEdit').click();
      const row = Array.from(document.querySelectorAll('#edGetraenke .edrow'))
        .find(r => r.querySelector('.ed-name').value === 'KommaTrunk');
      row.querySelector('.ed-del').click();
      document.getElementById('edSave').click();
      return { cart: K.cart, crashed: false, total: K.totals() };
    });
    eq(gone.cart, {}, 'gelöschter Artikel verschwindet aus dem Warenkorb');
    eq(gone.total.totalC, 0, 'Summe nach Löschen ohne Absturz');
    await ctx.close();
  }

  // ================= 29. Kaputte Karte / PIN-Migration / Club-Codes =======
  {
    group('Kaputte Speisekarte, PIN-Migration, SCL-Code 1610');
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    attachDialogs(page);
    await page.goto(FILE);
    await page.evaluate(() => {
      localStorage.setItem('kassa_club', 'scl');
      localStorage.setItem('kassa_menu_scl', '{ kaputt');
      localStorage.setItem('kassa_pin', '1234');
      localStorage.setItem('kassa_ename_scl', '"Adventmarkt Lienz"');
    });
    await page.reload();
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const r = await page.evaluate(() => ({
      items: window.KASSA.MENU.length,
      event: window.KASSA.eventName(),
      pin: window.KASSA.DEFAULT_PIN,
      storedPin: localStorage.getItem('kassa_pin'),
      club: localStorage.getItem('kassa_club')
    }));
    eq(errors.length, 0, 'kaputte Speisekarte wirft keinen Fehler');
    eq(r.items, 14, 'kaputte Speisekarte -> SCL-Standard');
    eq(r.event, 'Adventmarkt Lienz', 'eigener Veranstaltungsname bleibt erhalten');
    eq(r.storedPin, '1610', 'alter Standard-PIN 1234 wird auf 1610 migriert');
    eq(r.club, 'scl', 'Kasse bleibt auf SCL-Schlüsseln');
    await ctx.close();
  }

  // ================= 30. Editor-Modal auf kleinem Display =================
  {
    group('Editor-Modal: Speichern bleibt auf kleinem Handy erreichbar');
    const ctx = await browser.newContext({ viewport: { width: 390, height: 667 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    const dlg = attachDialogs(page);
    dlg.prompt = '1610'; dlg.confirm = true;
    await page.goto(FILE);
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    await page.click('#btnTag');
    await page.click('#btnEdit');
    const vis = await page.evaluate(() => {
      const save = document.getElementById('edSave');
      save.scrollIntoView({ block: 'nearest' });
      const r = save.getBoundingClientRect();
      const sheet = document.querySelector('#admin .sheet');
      return {
        open: document.getElementById('admin').classList.contains('open'),
        saveVisible: r.bottom > 0 && r.top < window.innerHeight && r.height > 0,
        sheetScroll: sheet.scrollHeight >= sheet.clientHeight,
        overflow: getComputedStyle(sheet).overflowY
      };
    });
    ok(vis.open, 'Editor öffnet auf Handy');
    ok(vis.saveVisible, 'Speichern-Knopf liegt im sichtbaren Bereich bzw. ist scrollbar');
    ok(vis.overflow === 'auto' || vis.overflow === 'scroll', 'Editor-Sheet scrollt auf kleinem Display');
    eq(errors.length, 0, 'keine Konsolenfehler im Editor auf Handy');
    await ctx.close();
  }

  // ================= 31. Datum-Helfer & Jahreswechsel =====================
  {
    group('Datum-Helfer, Label und Jahreswechsel');
    const { ctx, page } = await freshPage(browser, 'scl');
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      return {
        iso: K.localIsoDate(new Date(2026, 11, 28, 23, 59, 0)),
        label: K.germanDateLabel('2026-12-28'),
        fromFull: K.inferIsoFromStart('28.12.2026', new Date(2026, 11, 28)),
        fromShortToday: K.inferIsoFromStart('28.12., 14:30', new Date(2026, 11, 28, 16, 0, 0)),
        wrap: K.inferIsoFromStart('28.12., 14:30', new Date(2027, 0, 2, 10, 0, 0)),
        isoStart: K.inferIsoFromStart('2026-12-28T18:00:00', new Date(2026, 11, 28)),
        empty: K.inferIsoFromStart('', new Date(2026, 11, 28)),
        activity: K.dayHasActivity({ count:0, ware:0, pfandOut:0, pfandBack:200 }),
        idle: K.dayHasActivity({ count:0, ware:0, pfandOut:0, pfandBack:0, startCash:5000 })
      };
    });
    eq(r.iso, '2026-12-28', 'lokales ISO-Datum 28.12.2026');
    eq(r.label, '28.12.2026', 'deutsches Datumslabel');
    eq(r.fromFull, '2026-12-28', 'Start 28.12.2026 -> 2026-12-28');
    eq(r.fromShortToday, '2026-12-28', 'Start ohne Jahr am selben Tag');
    eq(r.wrap, '2026-12-28', '28.12. ohne Jahr im Januar -> Vorjahr');
    eq(r.isoStart, '2026-12-28', 'ISO-Start wird erkannt');
    eq(r.empty, '', 'leerer Start -> kein Datum');
    ok(r.activity, 'Pfand zurück zählt als Tagesaktivität');
    ok(!r.idle, 'nur Wechselgeld ist keine Verkaufsaktivität');
    await ctx.close();
  }

  // ================= 32. Automatischer Tageswechsel =======================
  {
    group('Automatischer Tageswechsel über Mitternacht');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      K.archive = [];
      K.day = Object.assign(K.leer(new Date(2026, 11, 28)), {
        date:'2026-12-28', start:'28.12.2026', ware:900, pfandOut:400, pfandBack:0,
        count:1, items:{ bier50:2 }, startCash:8000
      });
      K.counter = { bier50: 2 };
      K.counterDate = '2026-12-28';
      K.saveDay(); K.saveFest(); K.saveCounter();
      const rolled = K.ensureCurrentDay(new Date(2026, 11, 29, 0, 5, 0));
      return {
        rolled: rolled.rolled,
        today: rolled.today,
        dayDate: K.day.date,
        dayCount: K.day.count,
        dayWare: K.day.ware,
        dayCash: K.day.startCash,
        archiveLen: K.archive.length,
        archDate: K.archive[0] && K.archive[0].date,
        archStart: K.archive[0] && K.archive[0].start,
        archWare: K.archive[0] && K.archive[0].ware,
        archCount: K.archive[0] && K.archive[0].count,
        archItems: K.archive[0] && K.archive[0].items,
        counter: K.counter,
        counterDate: K.counterDate,
        header: document.getElementById('dcount').textContent
      };
    });
    ok(r.rolled, 'ensureCurrentDay meldet Rollover');
    eq(r.today, '2026-12-29', 'neuer Kalendertag 29.12.2026');
    eq(r.dayDate, '2026-12-29', 'laufender Tag ist der neue Kalendertag');
    eq(r.dayCount, 0, 'neuer Tag startet bei 0 Verkäufen');
    eq(r.dayWare, 0, 'neuer Tag startet bei 0 Ware');
    eq(r.dayCash, 0, 'automatischer Wechsel setzt Wechselgeld auf 0');
    eq(r.archiveLen, 1, 'Vortag wurde archiviert');
    eq(r.archDate, '2026-12-28', 'Archiv trägt ISO-Datum');
    eq(r.archStart, '28.12.2026', 'Archiv trägt deutsches Datum');
    eq(r.archWare, 900, 'archivierte Ware bleibt erhalten');
    eq(r.archCount, 1, 'archivierte Vorgänge bleiben erhalten');
    eq(r.archItems, { bier50: 2 }, 'archivierte Artikel bleiben erhalten');
    eq(r.counter, {}, 'Kopf-Zähler nach Mitternacht leer');
    eq(r.counterDate, '2026-12-29', 'Zähler-Datum folgt dem neuen Tag');
    ok(/Zähler bei 0/.test(r.header), 'Kopfzeile zeigt Zähler bei 0');
    await ctx.close();
  }

  // ================= 33. Mehrere Tage inkl. Jahreswechsel =================
  {
    group('Mehrfach-Rollover 28.12. → 29.12. → 30.12. → 01.01.');
    const { ctx, page } = await freshPage(browser, 'scl');
    await resetState(page);
    const r = await page.evaluate(() => {
      const K = window.KASSA;
      const sell = (iso, qty) => {
        const [y,m,d] = iso.split('-').map(Number);
        K.ensureCurrentDay(new Date(y, m-1, d, 12, 0, 0));
        const item = K.byId('bier50');
        K.day.ware += item.c * qty;
        K.day.pfandOut += 200 * qty;
        K.day.count += 1;
        K.day.items.bier50 = (K.day.items.bier50 || 0) + qty;
        K.counter.bier50 = (K.counter.bier50 || 0) + qty;
        K.counterDate = K.day.date;
      };
      K.archive = [];
      K.day = K.leer(new Date(2026, 11, 28));
      K.day.start = '28.12.2026';
      K.counter = {}; K.counterDate = '2026-12-28';
      sell('2026-12-28', 1);          // 6,50 €
      sell('2026-12-29', 2);          // 13,00 €
      sell('2026-12-30', 1);
      const beforeNy = { archive: K.archive.length, day: K.day.date, count: K.day.count };
      K.ensureCurrentDay(new Date(2027, 0, 1, 0, 1, 0));
      sell('2027-01-01', 1);
      return {
        beforeNy,
        archiveDates: K.archive.map(d => d.date),
        archiveStarts: K.archive.map(d => d.start),
        archiveCash: K.archive.map(d => K.cashOf(d)),
        dayDate: K.day.date,
        dayCount: K.day.count,
        dayCash: K.cashOf(K.day),
        counter: K.counter,
        gesamt: K.gesamt().count
      };
    });
    eq(r.beforeNy.archive, 2, 'vor Neujahr sind 28. und 29. archiviert');
    eq(r.beforeNy.day, '2026-12-30', 'am 30.12. läuft der 30.12.');
    eq(r.archiveDates, ['2026-12-28','2026-12-29','2026-12-30'], 'drei Tage vor dem Jahreswechsel archiviert');
    eq(r.archiveStarts, ['28.12.2026','29.12.2026','30.12.2026'], 'deutsche Datumslabels über den Jahreswechsel');
    eq(r.archiveCash, [650, 1300, 650], 'Tagessummen bleiben je Datum erhalten');
    eq(r.dayDate, '2027-01-01', 'nach Mitternacht ist der 01.01.2027 aktiv');
    eq(r.dayCount, 1, 'am Neujahrstag kann wieder verkauft werden');
    eq(r.dayCash, 650, 'Tagessumme am 01.01.2027');
    eq(r.counter, { bier50: 1 }, 'Zähler am 01.01. zählt nur den neuen Tag');
    eq(r.gesamt, 4, 'Gesamtzählung über alle Tage bleibt 4');
    await ctx.close();
  }

  // ================= 34. Migration ohne date-Feld =========================
  {
    group('Migration: heutige Live-Daten ohne date-Feld bleiben erhalten');
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    attachDialogs(page);
    await page.goto(FILE);
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const today = await page.evaluate(() => {
      const iso = window.KASSA.localIsoDate();
      const label = window.KASSA.germanDateLabel(iso);
      localStorage.setItem('kassa_club', 'scl');
      localStorage.setItem('kassa_tag2_scl', JSON.stringify({
        ware: 900, pfandOut: 400, pfandBack: 0, count: 1,
        items: { bier50: 2 }, start: label, startCash: 5000
      }));
      localStorage.setItem('kassa_cnt_scl', JSON.stringify({ bier50: 2 }));
      localStorage.removeItem('kassa_counter_date_scl');
      return { iso, label };
    });
    await page.reload();
    await page.waitForFunction(() => window.KASSA && window.KASSA.CLUBCFG);
    const r = await page.evaluate(() => ({
      date: window.KASSA.day.date,
      ware: window.KASSA.day.ware,
      count: window.KASSA.day.count,
      items: window.KASSA.day.items,
      startCash: window.KASSA.day.startCash,
      counter: window.KASSA.counter,
      stored: JSON.parse(localStorage.getItem('kassa_tag2_scl')),
      header: document.getElementById('dcount').textContent
    }));
    eq(errors.length, 0, 'Migration wirft keinen Fehler');
    eq(r.date, today.iso, 'fehlendes date-Feld wird auf heute gesetzt');
    eq(r.ware, 900, 'heutige Ware bleibt nach Migration erhalten');
    eq(r.count, 1, 'heutige Verkäufe bleiben erhalten');
    eq(r.items, { bier50: 2 }, 'heutige Artikel bleiben erhalten');
    eq(r.startCash, 5000, 'Wechselgeld bleibt erhalten');
    eq(r.counter, { bier50: 2 }, 'heutiger Kopf-Zähler bleibt erhalten');
    eq(r.stored.date, today.iso, 'migriertes date-Feld wird gespeichert');
    ok(/Bier/.test(r.header) && /×2/.test(r.header), 'Zähler-Chips bleiben nach Migration sichtbar');

    const short = await page.evaluate((iso) => {
      const K = window.KASSA;
      const [y,m,d] = iso.split('-');
      return K.inferIsoFromStart(d + '.' + m + '., 14:30', new Date(+y, +m-1, +d, 16, 0, 0));
    }, today.iso);
    eq(short, today.iso, 'kurzer Start ohne Jahr am heutigen Markttag bleibt heute');
    await ctx.close();
  }

  // ================= 35. Tagessumme, QR-Payload, Canvas, AirDrop ==========
  {
    group('Mehrtages-Übersicht in Tagessumme, QR und AirDrop');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.prompt = '1610';
    const built = await page.evaluate(() => {
      const K = window.KASSA;
      K.archive = [
        Object.assign(K.leer(new Date(2026, 11, 28)), { date:'2026-12-28', start:'28.12.2026', ware:900, pfandOut:400, count:1, items:{ bier50:2 } }),
        Object.assign(K.leer(new Date(2026, 11, 29)), { date:'2026-12-29', start:'29.12.2026', ware:450, pfandOut:200, count:1, items:{ bier50:1 } })
      ];
      K.day = Object.assign(K.leer(), {
        date: K.localIsoDate(), start: K.germanDateLabel(K.localIsoDate()),
        ware:1350, pfandOut:400, count:2, items:{ bier50:3 }
      });
      K.saveFest(); K.saveDay();
      const p = K.buildReportPayload();
      const canvas = K.renderReportCanvas(p);
      const legacy = K.renderReportCanvas({ v:2, club:'SCL', t:'30.07.2026', w:1000, po:200, pb:0, c:3, it:[{n:'Bier', q:1}], days:[{ s:'x', cash:1200, n:3 }] });
      return {
        days: p.days,
        cash: p.w + p.po - p.pb,
        text: (canvas._reportText || []).join('\n'),
        legacyText: (legacy._reportText || []).join('\n'),
        png: canvas.toDataURL('image/png').slice(0, 22),
        todayLabel: K.germanDateLabel(K.localIsoDate())
      };
    });
    eq(built.days.length, 3, 'Payload enthält zwei Archivtage plus heute');
    eq(built.days[0].s, '28.12.2026', 'erster Tag 28.12.2026');
    eq(built.days[1].s, '29.12.2026', 'zweiter Tag 29.12.2026');
    eq(built.days[2].s, built.todayLabel, 'heutiges Datum im Payload');
    eq(built.days[0].cash, 1300, 'Tagessumme 28.12. = 13,00 €');
    eq(built.days[0].w, 900, 'Ware 28.12. im Payload');
    eq(built.days[0].c, 1, 'Vorgänge 28.12. im Payload');
    eq(built.days[2].cash, 1750, 'heutige Tagessumme 17,50 €');
    ok(/28\.12\.2026/.test(built.text) && /29\.12\.2026/.test(built.text) && built.text.indexOf(built.todayLabel) >= 0,
      'Canvas zeigt jedes Datum');
    ok(/Gesamt \(alle Tage\)/.test(built.text), 'Canvas zeigt Gesamt (alle Tage)');
    ok(/13,00 €/.test(built.text) && /6,50 €/.test(built.text) && /17,50 €/.test(built.text),
      'Canvas zeigt die Tagessummen in Euro');
    ok(/x/.test(built.legacyText) && /12,00 €/.test(built.legacyText) && /Gesamt \(alle Tage\)/.test(built.legacyText),
      'ältere v2-QR-Tage ohne Datum bleiben lesbar');
    eq(built.png, 'data:image/png;base64,', 'Bericht bleibt ein PNG');

    await page.click('#btnTag');
    const ui = await page.evaluate(() => ({
      days: document.getElementById('dDays').innerText,
      share: !!document.getElementById('btnShare'),
      qr: !!document.getElementById('btnSend'),
      shareLabel: document.getElementById('btnShare').textContent
    }));
    ok(/28\.12\.2026/.test(ui.days) && /29\.12\.2026/.test(ui.days), 'Tagessumme listet die Datumstage');
    ok(/heute/.test(ui.days), 'heutiger Tag ist als heute markiert');
    ok(/Gesamt \(alle Tage\)/.test(ui.days), 'Tagessumme zeigt Gesamt (alle Tage)');
    ok(ui.share && ui.qr, 'AirDrop- und QR-Knopf stehen gemeinsam in der Tagessumme');
    ok(/AirDrop/.test(ui.shareLabel), 'AirDrop-Knopf ist klar beschriftet');

    const shareFallback = await page.evaluate(async () => {
      const r = await window.KASSA.shareReport();
      return {
        r,
        reportOpen: document.getElementById('report').classList.contains('open'),
        src: (document.getElementById('reportImg').src || '').slice(0, 22)
      };
    });
    ok(shareFallback.r && shareFallback.r.ok && shareFallback.r.fallback, 'ohne Share-API: PNG-Vorschau als Fallback');
    ok(shareFallback.reportOpen, 'Fallback öffnet die Berichtsvorschau');
    eq(shareFallback.src, 'data:image/png;base64,', 'Fallback zeigt dasselbe PNG');

    const shared = await page.evaluate(async () => {
      document.getElementById('report').classList.remove('open');
      let captured = null;
      navigator.canShare = () => true;
      navigator.share = async (data) => { captured = { files: (data.files||[]).length, title: data.title, text: data.text, type: data.files && data.files[0] && data.files[0].type }; };
      const r = await window.KASSA.shareReport();
      return { r, captured };
    });
    ok(shared.r && shared.r.shared, 'Share-API wird für AirDrop/Teilen genutzt');
    eq(shared.captured && shared.captured.files, 1, 'genau eine PNG-Datei wird geteilt');
    eq(shared.captured && shared.captured.type, 'image/png', 'geteilte Datei ist PNG');
    ok(shared.captured && /Statistik/.test(shared.captured.title || ''), 'Share-Titel enthält Statistik');
    await ctx.close();
  }

  // ================= 36. Gleicher Kalendertag schließt nicht automatisch ==
  {
    group('Gleicher Kalendertag: kein Reset, manueller Abschluss bleibt möglich');
    const { ctx, page, dlg } = await freshPage(browser, 'scl');
    await resetState(page);
    dlg.confirm = true; dlg.prompt = '1610';
    const same = await page.evaluate(() => {
      const K = window.KASSA;
      K.cart = { bier50: 1 }; document.getElementById('btnNew').click();
      const before = { count: K.day.count, date: K.day.date, counter: Object.assign({}, K.counter) };
      const rolled = K.ensureCurrentDay(new Date());
      return { before, rolled: rolled.rolled, after: K.day.count, counter: K.counter };
    });
    eq(same.rolled, false, 'gleicher Kalendertag löst keinen Rollover aus');
    eq(same.after, 1, 'Verkauf bleibt am selben Tag erhalten');
    ok(same.counter.bier50 === 1, 'Zähler bleibt am selben Tag erhalten');

    await page.click('#btnTag');
    const closed = await page.evaluate(() => {
      document.getElementById('btnCloseDay').click();
      const K = window.KASSA;
      return {
        arch: K.archive.length,
        archDate: K.archive[0] && K.archive[0].date,
        count: K.day.count,
        counter: K.counter,
        startCashKept: true
      };
    });
    eq(closed.arch, 1, 'manueller Abschluss archiviert den Tag');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(closed.archDate || ''), 'manueller Abschluss speichert das Datum');
    eq(closed.count, 0, 'nach manuellem Abschluss startet der Tag bei 0');
    eq(closed.counter, {}, 'nach manuellem Abschluss ist der Zähler 0');
    await ctx.close();
  }

  // ================= 37. Screen Wake Lock =================================
  {
    group('Screen Wake Lock – anfordern, neu holen, stiller Fallback');
    const { ctx, page, errors } = await freshPage(browser, 'scl');
    ok(await page.evaluate(() => typeof window.KASSA.ensureWake === 'function' && typeof window.KASSA.wakeLockHeld === 'function'),
      'ensureWake ist für Tests erreichbar');

    const available = await page.evaluate(async () => {
      const install = () => {
        window.__wakeCalls = [];
        window.__wakeSentinel = null;
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
          request: async (type) => {
            window.__wakeCalls.push(type);
            window.__wakeSentinel = {
              released: false,
              _listeners: {},
              addEventListener(ev, fn){ this._listeners[ev] = fn; },
              release(){
                this.released = true;
                try{ this._listeners.release && this._listeners.release(); }catch(e){}
              }
            };
            return window.__wakeSentinel;
          }
        }});
      };
      if (window.__wakeSentinel) try{ window.__wakeSentinel.release(); }catch(e){}
      install();
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await window.KASSA.ensureWake();
      return { calls: window.__wakeCalls.slice(), held: window.KASSA.wakeLockHeld(), type: window.__wakeCalls[0] };
    });
    eq(available.type, 'screen', 'Wake Lock wird als screen angefordert');
    ok(available.calls.length >= 1, 'Wake Lock wird angefordert, wenn die API da ist');
    ok(available.held, 'aktiver Wake Lock gilt als gehalten');

    const vis = await page.evaluate(async () => {
      const dropHeld = async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        if (window.__wakeSentinel) try{ window.__wakeSentinel.release(); }catch(e){}
        await new Promise(r => setTimeout(r, 20));
      };
      await dropHeld();
      window.__wakeCalls = [];
      window.__wakeSentinel = null;
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
        request: async (type) => {
          window.__wakeCalls.push(type);
          window.__wakeSentinel = {
            released: false,
            _listeners: {},
            addEventListener(ev, fn){ this._listeners[ev] = fn; },
            release(){
              this.released = true;
              try{ this._listeners.release && this._listeners.release(); }catch(e){}
            }
          };
          return window.__wakeSentinel;
        }
      }});
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await window.KASSA.ensureWake();
      const start = window.__wakeCalls.length;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      if (window.__wakeSentinel) window.__wakeSentinel.release();
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(r => setTimeout(r, 20));
      const afterHide = window.__wakeCalls.length;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(r => setTimeout(r, 30));
      return { start, afterHide, afterShow: window.__wakeCalls.length, held: window.KASSA.wakeLockHeld() };
    });
    eq(vis.afterHide, vis.start, 'im Hintergrund wird der Wake Lock nicht neu angefordert');
    ok(vis.afterShow > vis.afterHide, 'beim Sichtbarwerden wird der Wake Lock erneut angefordert');
    ok(vis.held, 'nach dem Sichtbarwerden ist der Wake Lock wieder aktiv');

    const hiddenNoReq = await page.evaluate(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      if (window.__wakeSentinel) try{ window.__wakeSentinel.release(); }catch(e){}
      await new Promise(r => setTimeout(r, 20));
      window.__wakeCalls = [];
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
        request: async (type) => {
          window.__wakeCalls.push(type);
          return { released:false, addEventListener(){} };
        }
      }});
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      await new Promise(r => setTimeout(r, 20));
      window.__wakeCalls = [];
      await window.KASSA.ensureWake();
      return window.__wakeCalls.length;
    });
    eq(hiddenNoReq, 0, 'im Hintergrund wird kein Wake Lock angefordert');

    const unsupported = await page.evaluate(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      if (window.__wakeSentinel) try{ window.__wakeSentinel.release(); }catch(e){}
      await new Promise(r => setTimeout(r, 20));
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
      let threw = false;
      try { await window.KASSA.ensureWake(); } catch(e){ threw = true; }
      return { threw, held: window.KASSA.wakeLockHeld() };
    });
    eq(unsupported.threw, false, 'fehlende Wake-Lock-API wirft nicht');
    eq(unsupported.held, false, 'ohne API bleibt kein Lock aktiv');

    const rejected = await page.evaluate(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      if (window.__wakeSentinel) try{ window.__wakeSentinel.release(); }catch(e){}
      await new Promise(r => setTimeout(r, 20));
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
        request: async () => { throw new DOMException('Wake Lock was denied', 'NotAllowedError'); }
      }});
      let threw = false;
      try { await window.KASSA.ensureWake(); } catch(e){ threw = true; }
      const items = document.querySelectorAll('button.item').length;
      return { threw, items, kassa: !!window.KASSA.CLUBCFG };
    });
    eq(rejected.threw, false, 'abgelehnter Wake Lock wirft nicht');
    ok(rejected.items >= 14 && rejected.kassa, 'Kasse läuft nach abgelehntem Wake Lock normal weiter');
    eq(errors.length, 0, 'Wake-Lock-Pfad erzeugt keine Seitenfehler');
    await ctx.close();
  }

  // ================= Ergebnis =============================================
  await browser.close();
  console.log(`\n==================  ${pass} bestanden · ${fail} fehlgeschlagen  ==================`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('Testlauf abgestürzt:', e); process.exit(2); });
