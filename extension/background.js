// DATEV SEPA-Import: lädt SEPA-XML-Dateien in "Bank > Zahlungen" hoch und
// speichert sie als Zahlungsauftrag. Sendet nie etwas an die Bank: vor dem letzten
// Klick muss "Zahlungsauftrag speichern" ausgewählt sein, sonst wird abgebrochen.
const HOST = 'local.datev_sepa_import';
const DATEV_TABS = 'https://*.apps.datev.de/*';
const bankUrl = () => 'https://duo-apphost.apps.datev.de/app/1040?beraterId=' + cfg.beraterId + '&mandantId=' + cfg.mandantId;
const LOGIN_PAUSE = 15 * 60 * 1000;   // nach fehlender Anmeldung so lange keinen Tab mehr öffnen
const ICON = 'icon128.png';
let busy = false;
let cfg = { inbox: '', beraterId: '', mandantId: '' };   // kommt aus config.json

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function native(msg) {
  const r = await chrome.runtime.sendNativeMessage(HOST, msg);
  if (!r || !r.ok) throw new Error((r && r.error) || 'Keine Antwort vom PowerShell-Teil');
  return r;
}

async function loadConfig() {
  cfg = (await native({ cmd: 'config' })).config;
}

async function report(text, notify) {
  const line = new Date().toLocaleString('de-DE') + ' – ' + text;
  const { status } = await chrome.storage.local.get('status');
  await chrome.storage.local.set({ status: line });
  // Gleiche Meldung nicht jede Minute wiederholen
  const same = status && status.split(' – ').slice(1).join(' – ') === text;
  if (!same) {
    const { enabled } = await chrome.storage.local.get('enabled');
    try { await native({ cmd: 'log', text: text + ' [Auto-Import ' + (enabled === true ? 'ein' : 'aus') + ']' }); } catch (e) { /* Protokoll ist nur Zusatz */ }
  }
  if (notify && !same) chrome.notifications.create({ type: 'basic', iconUrl: ICON, title: 'SEPA-Import', message: text });
  return line;
}

// ---- Läuft in der DATEV-Seite (muss in sich abgeschlossen sein) ----

function pageAct(action, arg) {
  const SAVE = 'Zahlungsauftrag speichern';
  const vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const label = e => [e.title, e.getAttribute('aria-label'), e.getAttribute('alt')].filter(Boolean).join(' ');
  const tech = e => [label(e), e.id, e.getAttribute('class'), e.tagName === 'IMG' ? e.getAttribute('src') : ''].filter(Boolean).join(' ');
  const innermost = l => l.filter(e => !l.some(o => o !== e && e.contains(o)));
  const all = s => [...document.querySelectorAll(s)];
  const text = document.body ? document.body.innerText || '' : '';
  const byText = t => innermost(all('button,a,input,span,div,td').filter(e => vis(e) && (e.innerText || e.value || '').trim() === t));

  // In der Bank-Seite steckt auch der (unbeteiligte) Sachkonten-Import
  const files = all('input[type=file]').filter(e => !/SachKonto/i.test(e.id));
  let step = '';
  if (/Der Zahlungsauftrag wurde gespeichert/.test(text)) step = 'done';
  else if (/Übertragung an Kreditinstitut/.test(text)) step = 'form';
  else if (/um den gewünschten Zahlungsauftrag zu übernehmen/.test(text)) step = 'review';
  else if (/Bitte wählen Sie eine Datei aus/.test(text) && files.length) step = 'choose';

  const imports = all('#dialogZahlungen_importPayment_button').filter(vis);
  const selects = all('select').filter(s => s.id === 'zb2ComboUebertragung' && vis(s) && [...s.options].some(o => o.text.trim() === SAVE));

  if (action === 'probe') {
    return {
      list: /Zahlungen ausgewählt/.test(text),
      step, imports: imports.length,
      ref: (text.match(/Referenz-Nr\.:\s*(\d+)/) || [])[1] || '',
      messages: step === 'done' ? [] : text.split('\n').map(s => s.trim())
        .filter(s => s.length < 250 && /fehler|ungültig|abgelehnt|nicht möglich/i.test(s)).slice(0, 5)
    };
  }
  if (action === 'openList') {
    const link = document.getElementById('buttonDirectLinkListItem_Zahlungen');
    if (!link || !vis(link)) return { error: 'Link "Zahlungen" nicht sichtbar' };
    link.click();
    return { done: true };
  }
  if (action === 'openImport') {
    if (imports.length !== 1) return { error: 'Import-Schaltfläche nicht eindeutig gefunden (' + imports.length + ')' };
    imports[0].click();
    return { done: true };
  }
  if (action === 'setFile') {
    if (step !== 'choose' || files.length !== 1) return { error: 'Dateifeld nicht eindeutig' };
    const bytes = Uint8Array.from(atob(arg.data), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], arg.name, { type: 'text/xml' }));
    files[0].files = dt.files;
    files[0].dispatchEvent(new Event('input', { bubbles: true }));
    files[0].dispatchEvent(new Event('change', { bubbles: true }));
    return files[0].files.length === 1 ? { done: true } : { error: 'Datei wurde nicht angenommen' };
  }
  if (action === 'upload') {
    const b = byText('Übernehmen');
    if (step !== 'choose' || b.length !== 1) return { error: 'Übernehmen (Dateiauswahl) nicht eindeutig' };
    if (files.length !== 1 || files[0].files.length !== 1 || files[0].files[0].name !== arg.name) return { error: 'Falsche Datei im Dialog' };
    b[0].click();
    return { done: true };
  }
  if (action === 'review') {
    if (step !== 'review') return { error: 'Kontrollansicht nicht gefunden' };
    // Unabhängig vom Tabellenaufbau: sichtbare Texte der Zeile in Lesereihenfolge
    const texts = root => {
      const out = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.data.trim();
        if (t && vis(n.parentElement)) out.push({ t, e: n.parentElement });
      }
      return out;
    };
    const marks = texts(document.body).filter(x => x.t === 'EUR');
    if (marks.length !== 1) return { retry: marks.length === 0, error: 'Genau ein Zahlungsauftrag erwartet, gefunden: ' + marks.length };
    let row = marks[0].e;
    while (row && !/SEPA-/.test(row.innerText)) row = row.parentElement;
    if (!row) return { error: 'Zeile des Zahlungsauftrags nicht gefunden' };
    const c = texts(row).map(x => x.t);
    const i = c.indexOf('EUR');
    const sum = Number((c[i - 1] || '').replace(/\./g, '').replace(',', '.')).toFixed(2);
    const count = Number(c[i + 1]);
    if (!c.includes('SEPA-Lastschrift')) return { error: 'Auftrag ist keine SEPA-Lastschrift' };
    if (sum !== arg.sum || count !== arg.count) return { error: 'Abweichung: DATEV zeigt ' + count + ' / ' + sum + ', XML hat ' + arg.count + ' / ' + arg.sum };
    const icon = innermost([...row.querySelectorAll('a,input,button,img,svg,[onclick]')].filter(vis))
      .filter(e => !(e.innerText || '').trim());
    if (icon.length !== 1) return { error: 'Haken-Symbol nicht eindeutig (' + icon.length + ')' };
    icon[0].click();
    return { done: true };
  }
  if (action === 'chooseSave') {
    if (step !== 'form' || selects.length !== 1) return { error: 'Auswahl "Übertragung an Kreditinstitut" nicht eindeutig' };
    const s = selects[0];
    if (s.selectedOptions[0].text.trim() !== SAVE) {
      s.value = [...s.options].find(o => o.text.trim() === SAVE).value;
      s.dispatchEvent(new Event('input', { bubbles: true }));
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { done: true };
  }
  if (action === 'save') {
    // Bei "senden" zeigt DATEV "Weiter", nur bei "speichern" zeigt es "Übernehmen"
    const ok = document.getElementById('zusammenfassenId_UEBERNEHMEN');
    const next = document.getElementById('zusammenfassenId_WEITER');
    if (step !== 'form' || selects.length !== 1) return { error: 'Formular nicht eindeutig (Schritt ' + step + ', Auswahlfelder ' + selects.length + ')' };
    if (selects[0].selectedOptions.length !== 1 || selects[0].selectedOptions[0].text.trim() !== SAVE) return { retry: true, error: '"' + SAVE + '" ist nicht ausgewählt' };
    if (!ok || !vis(ok) || !next || vis(next)) return { retry: true, error: 'DATEV hat nicht auf "Übernehmen" umgeschaltet' };
    if (arg.check) return { done: true };
    ok.click();
    return { done: true };
  }
  if (action === 'diag') {
    // Nur Bedienelemente, keine Tabelleninhalte (Namen, IBANs, Beträge)
    const els = all('button,a,input,select,form,iframe,img,[role=button],[title],[onclick]')
      .filter(e => !e.closest('tbody') || e.matches('input[type=file],button') || /import/i.test(tech(e))).slice(0, 400);
    return {
      url: location.origin + location.pathname, step, imports: imports.length,
      selects: step ? all('select').map(s => ({ id: s.id, name: s.name, vis: vis(s), onchange: s.getAttribute('onchange'), options: [...s.options].map(o => (o.selected ? '* ' : '') + o.text.trim().replace(/\d/g, '9')) })) : undefined,
      buttons: step ? all('*').filter(e => /^Übernehmen$/.test((e.innerText || e.value || '').trim())).map(e => ({ tag: e.tagName, id: e.id, vis: vis(e) })) : undefined,
      elements: els.map(e => ({
        tag: e.tagName, id: e.id, name: e.getAttribute('name'), type: e.getAttribute('type'), cls: String(e.getAttribute('class') || '').slice(0, 80),
        label: label(e).slice(0, 60), text: e.matches('button,a,[role=button]') ? (e.innerText || '').trim().slice(0, 40) : '',
        src: e.tagName === 'IFRAME' ? (e.src || '').split(/[?#]/)[0] : undefined,
        img: e.tagName === 'IMG' ? (e.getAttribute('src') || '').split('?')[0].split('/').pop().slice(0, 60) : '', vis: vis(e)
      }))
    };
  }
}

// ---- Ablaufsteuerung ----

async function inPage(tabId, action, arg, frameId) {
  const target = frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] };
  // Schlafende Tabs antworten nie, deshalb mit Zeitlimit
  const res = await Promise.race([
    chrome.scripting.executeScript({ target, func: pageAct, args: [action, arg === undefined ? null : arg] }),
    sleep(15000).then(() => { throw new Error('DATEV-Seite antwortet nicht'); })
  ]);
  return res.filter(r => r.result).map(r => ({ frameId: r.frameId, ...r.result }));
}

async function act(tabId, action, arg, frameId) {
  const [r] = await inPage(tabId, action, arg, frameId);
  if (!r || r.error) throw new Error((r && r.error) || 'DATEV-Seite nicht erreichbar');
}

const STEP_NAMES = { choose: 'Dateiauswahl', review: 'Kontrollansicht', form: 'Formular', done: 'Speicherbestätigung' };

// Führt eine Aktion im Dialog aus. Tauscht DATEV den Dialog währenddessen aus, wird er neu
// gesucht. Nur für Schritte VOR dem Speichern, dort ist eine Wiederholung ungefährlich.
async function inDialog(tabId, step, action, arg, seconds) {
  for (let i = 0; ; i++) {
    const dlg = await waitStep(tabId, step, seconds);
    let r;
    try {
      [r] = await inPage(tabId, action, arg, dlg.frameId);
      if (!r) r = { retry: true, error: 'DATEV-Seite nicht erreichbar' };
    } catch (e) {
      r = { retry: true, error: e.message };
    }
    if (r.done) return dlg;
    if (!r.retry || i >= 10) throw new Error(STEP_NAMES[step] + ': ' + r.error);
    await sleep(1000);
  }
}

// Wartet, bis genau ein Frame den gewünschten Schritt zeigt, und liefert ihn
async function waitStep(tabId, step, seconds) {
  let messages = [];
  for (let i = 0; i < seconds * 5; i++) {
    if (i) await sleep(200);
    let p;
    try { p = await inPage(tabId, 'probe'); } catch (e) { messages = [e.message]; continue; }  // Seite lädt gerade um
    const hit = p.filter(x => x.step === step);
    if (hit.length === 1) return hit[0];
    messages = p.flatMap(x => x.messages);
  }
  throw new Error(STEP_NAMES[step] + ' nicht erschienen' + (step === 'done' ? '' : ' - falls der Dialog blockiert ist, bitte bei DATEV ab- und neu anmelden') + '. ' + messages.join(' | '));
}

function rightClient(url) {
  try {
    const u = new URL(url);
    return u.pathname === '/app/1040' && u.searchParams.get('beraterId') === cfg.beraterId && u.searchParams.get('mandantId') === cfg.mandantId;
  } catch { return false; }
}

async function checkClient(tabId) {
  const t = await chrome.tabs.get(tabId);
  if (!rightClient(t.url)) throw new Error('Falsches Unternehmen oder falsche DATEV-Seite');
}

async function readFile(f) {
  let bin = '', offset = 0, total = 1;
  while (offset < total) {
    const r = await native({ cmd: 'read', name: f.name, hash: f.hash, offset });
    bin += atob(r.data); offset = r.next; total = r.total;
  }
  return btoa(bin);
}

// Nach einem Problem nicht jede Minute neu versuchen
async function stop(text) {
  const { enabled } = await chrome.storage.local.get('enabled');
  await chrome.storage.local.set({ enabled: false });
  return report(text + (enabled ? ' – Auto-Import ausgeschaltet.' : ''), true);
}

class LoginError extends Error {}

// Öffnet Bank > Zahlungen in einem eigenen Tab im Hintergrund
async function openOwnTab() {
  const { id: tabId } = await chrome.tabs.create({ url: bankUrl(), active: false });
  try {
    await chrome.tabs.update(tabId, { autoDiscardable: false });
    let lastClick = -20;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      const ok = rightClient((await chrome.tabs.get(tabId)).url);
      if (!ok) {
        if (i > 40) throw new LoginError('Bitte bei DATEV neu anmelden, dann geht der Import weiter');
        continue;                           // Weiterleitungen beim Laden
      }
      let p;
      try { p = await inPage(tabId, 'probe'); } catch (e) { continue; }
      const l = p.filter(x => x.list && x.imports === 1);
      if (l.length === 1) {
        await sleep(1500);
        return { tabId, frameId: l[0].frameId };
      }
      if (i - lastClick >= 20) {
        try { if ((await inPage(tabId, 'openList')).some(x => x.done)) lastClick = i; } catch (e) { /* lädt noch */ }
      }
    }
    throw new Error('Bank > Zahlungen konnte nicht geöffnet werden');
  } catch (e) {
    if (!(e instanceof LoginError)) await snapshot(tabId);
    await closeTab(tabId);
    throw e;
  }
}

async function closeTab(tabId) {
  try { await chrome.tabs.remove(tabId); } catch (e) { /* schon zu */ }
}

async function run(dryRun, manual) {
  if (busy) return 'Läuft bereits';
  busy = true;
  try {
    const tabs = await chrome.tabs.query({ url: DATEV_TABS });
    if (!tabs.length) return await report('DATEV ist nicht geöffnet', false);
    const { retryAt } = await chrome.storage.local.get('retryAt');
    if (!manual && retryAt && Date.now() < retryAt) return 'Wartet auf neue DATEV-Anmeldung';

    await loadConfig();
    const { files } = await native({ cmd: 'list' });
    const bad = files.find(f => f.status !== 'ready');
    // Der Probelauf speichert nichts und darf deshalb auch bereits importierte Dateien nehmen
    const file = files.find(f => f.status === 'ready') || (dryRun && files.find(f => f.status === 'blocked'));
    if (!file) return await report(bad ? bad.name + ': ' + bad.error : 'Keine neue XML in ' + cfg.inbox, !!bad);

    // Nicht dazwischenfunken, wenn der Benutzer selbst gerade einen Zahlungsdialog offen hat
    for (const t of tabs.filter(t => rightClient(t.url) && !t.discarded && !t.frozen)) {
      let p = [];
      try { p = await inPage(t.id, 'probe'); } catch (e) { /* Tab reagiert nicht */ }
      if (p.some(x => x.step)) return await report(file.name + ' wartet, bis der offene Zahlungsdialog in DATEV geschlossen ist', true);
    }

    const own = await openOwnTab();
    let result;
    try {
      result = await importFile(own.tabId, own.frameId, file, dryRun);
    } catch (e) {
      await snapshot(own.tabId);
      await closeTab(own.tabId);            // bis hierher wurde sicher nichts gespeichert
      throw e;
    }
    if (result.close) await closeTab(own.tabId);
    await chrome.storage.local.set({ retryAt: 0 });
    return result.text;
  } catch (e) {
    if (e instanceof LoginError) {
      await chrome.storage.local.set({ retryAt: Date.now() + LOGIN_PAUSE });
      return await report(e.message, true);
    }
    return await stop('Fehler: ' + e.message);
  } finally {
    busy = false;
  }
}

// Seitenaufbau für die Fehlersuche sichern, darf den Ablauf nie stören
async function snapshot(tabId) {
  try { await native({ cmd: 'diag', data: await inPage(tabId, 'diag') }); } catch (e) { /* egal */ }
}

async function importFile(tabId, listFrame, file, dryRun) {
  const id = { name: file.name, hash: file.hash };
  const info = file.name + ' (' + file.count + ' Lastschriften, ' + file.sum + ' EUR)';
  const data = await readFile(file);

  await checkClient(tabId);
  await act(tabId, 'openImport', null, listFrame);
  await inDialog(tabId, 'choose', 'setFile', { name: file.name, data }, 20);
  await sleep(300);
  await inDialog(tabId, 'choose', 'upload', { name: file.name }, 10);
  await inDialog(tabId, 'review', 'review', { sum: file.sum, count: file.count }, 60);
  let dlg;
  // DATEV setzt beim Fertigladen seine Vorauswahl ("PIN/TAN senden") noch einmal, deshalb
  // nachstellen, bis "speichern" hält. Springt es erst beim Klick zurück, wird nicht geklickt:
  // die Seite prüft die Auswahl im selben Moment noch einmal.
  let saved = false, problem = '';
  for (let round = 0; round < 5 && !saved; round++) {
    let stable = 0;
    for (let i = 0; i < 40 && stable < 2; i++) {
      dlg = await waitStep(tabId, 'form', 30);
      try {
        let [r] = await inPage(tabId, 'save', { check: true }, dlg.frameId);
        if (r && r.done) {
          stable++;
        } else {
          stable = 0;
          problem = (r && r.error) || 'DATEV-Seite nicht erreichbar';
          [r] = await inPage(tabId, 'chooseSave', null, dlg.frameId);
          if (r && r.error) problem = r.error;
        }
      } catch (e) {
        stable = 0;
        problem = e.message;                // Formular wurde gerade ausgetauscht
      }
      if (stable < 2) await sleep(250);
    }
    if (stable < 2) throw new Error(problem);
    if (dryRun) return { close: true, text: await report('Probelauf OK: ' + info + ' geprüft, NICHT gespeichert.', true) };

    await checkClient(tabId);
    await native({ cmd: 'begin', ...id });  // ab hier wird diese Datei nie automatisch wiederholt
    let clicked;
    try {
      [clicked] = await inPage(tabId, 'save', { check: false }, dlg.frameId);
    } catch (e) {
      clicked = null;                       // unbekannt, ob geklickt wurde
    }
    if (clicked && clicked.error) {         // sicher nicht geklickt
      await native({ cmd: 'release', ...id, text: clicked.error });
      problem = clicked.error;
    } else {
      saved = true;
    }
  }
  if (!saved) throw new Error(problem);
  try {
    dlg = await waitStep(tabId, 'done', 60);
  } catch (e) {
    await native({ cmd: 'unclear', ...id, text: e.message });
    // Tab bleibt zur Kontrolle offen
    return { close: false, text: await stop('Ergebnis unklar: ' + info + '. Bitte in DATEV prüfen') };
  }
  let note = '';
  try { await native({ cmd: 'archive', ...id, text: 'DATEV-Referenz ' + dlg.ref }); }
  catch (e) { note = ' ACHTUNG, XML nicht archiviert: ' + e.message; }   // bleibt gegen Doppelimport gesperrt
  return { close: true, text: await report('Gespeichert: ' + info + ', DATEV-Referenz ' + dlg.ref + '. Bitte in DATEV an die Bank senden.' + note, true) };
}

async function diagnose() {
  await loadConfig();
  const tabs = (await chrome.tabs.query({ url: DATEV_TABS })).filter(t => rightClient(t.url));
  if (!tabs.length) return await report('DATEV Bank ist nicht geöffnet', false);
  const data = await inPage(tabs[0].id, 'diag');
  const r = await native({ cmd: 'diag', data });
  return 'Diagnose gespeichert: ' + r.target;
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const job = m.cmd === 'diag' ? diagnose() : m.cmd === 'dry' ? run(true, true) : m.cmd === 'now' ? run(false, true) : null;
  if (!job) return;
  job.then(reply, e => reply('Fehler: ' + e.message));
  return true;
});

async function ensureAlarm() {
  if (!await chrome.alarms.get('poll')) await chrome.alarms.create('poll', { periodInMinutes: 1 });
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
async function autoRun() {
  const { enabled } = await chrome.storage.local.get('enabled');
  if (enabled === true) await run(false);
}
chrome.alarms.onAlarm.addListener(autoRun);
// Beim Einschalten sofort loslegen, nicht erst nach einer Minute
chrome.storage.onChanged.addListener(c => { if (c.enabled && c.enabled.newValue === true) { ensureAlarm(); autoRun(); } });
