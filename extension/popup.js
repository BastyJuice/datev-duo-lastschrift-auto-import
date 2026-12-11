const $ = id => document.getElementById(id);

chrome.storage.local.get(['enabled', 'status']).then(s => {
  $('enabled').checked = s.enabled === true;
  $('status').textContent = s.status || 'Bereit';
});
$('enabled').onchange = () => chrome.storage.local.set({ enabled: $('enabled').checked });

for (const cmd of ['now', 'dry', 'diag']) {
  $(cmd).onclick = async () => {
    $('status').textContent = 'Bitte warten …';
    try { $('status').textContent = await chrome.runtime.sendMessage({ cmd }); }
    catch (e) { $('status').textContent = 'Fehler: ' + e.message; }
  };
}
