// PASIEKA v11.0 - ALERTY, DASHBOARD, MIODOBRANIE W ARKUSZU, OPALITKI MATEK, DYKTOWANIE GŁOSOWE, CZERW NIE WIEM

const DEFAULT_WEBHOOK = 'https://script.google.com/macros/s/AKfycbzPnyxsCd1qtle4cQWaH7b4xVmm7fTic2Cd0A2N4hdMQxlKKDbICO51-rblndVwrFEvGQ/exec';

let lastActiveHiveTab = 'tab-dom';
let currentTodoFilter = 'ALL'; // 'ALL' | 'PENDING' | 'DONE'
let pendingSyncRetry = false;
let activeRecognition = null;
let activeMicBtn = null;

let state = {
  inspections: [],
  feedings: [],
  treatments: [],
  izos: [],
  harvests: [],
  syncPendingCount: 0,
  isSyncing: false
};

let sortConfig = {
  inspections: { key: 'timestamp', dir: 'desc' },
  feedings: { key: 'timestamp', dir: 'desc' },
  treatments: { key: 'timestamp', dir: 'desc' },
  izos: { key: 'timestamp', dir: 'desc' },
  harvests: { key: 'timestamp', dir: 'desc' }
};

const TYPES = ['inspection', 'feeding', 'treatment', 'izo', 'harvest'];

const OPALITEK_COLORS = {
  '': { label: 'Brak koloru', hex: 'transparent', border: '#9ca3af' },
  'bialy': { label: '⚪ Biały (1/6)', hex: '#ffffff', border: '#374151' },
  'zolty': { label: '🟡 Żółty (2/7)', hex: '#facc15', border: '#854d0e' },
  'czerwony': { label: '🔴 Czerwony (3/8)', hex: '#ef4444', border: '#991b1b' },
  'zielony': { label: '🟢 Zielony (4/9)', hex: '#22c55e', border: '#166534' },
  'niebieski': { label: '🔵 Niebieski (5/0)', hex: '#3b82f6', border: '#1e40af' }
};

function getWebhookUrl() {
  try {
    const custom = localStorage.getItem('gsheet_webhook');
    return (custom && custom.trim() !== '') ? custom.trim() : DEFAULT_WEBHOOK;
  } catch (e) {
    return DEFAULT_WEBHOOK;
  }
}

function getCurrentLocalISO() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

async function forceHardResetCache() {
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (let r of regs) await r.unregister();
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      for (let k of keys) await caches.delete(k);
    }
    showToast("Pamięć cache wyczyszczona! Przeładowuję...", "success");
    setTimeout(() => window.location.reload(true), 700);
  } catch (e) {
    window.location.reload(true);
  }
}

// ==========================================
// DYKTOWANIE GŁOSOWE (SpeechRecognition API)
// ==========================================
function startVoiceDictation(targetId, btnEl) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showToast("Twoja przeglądarka nie obsługuje dyktowania głosowego (użyj Chrome/Brave/Safari).", "warning");
    return;
  }

  // Jeśli już nagrywa - zatrzymaj
  if (activeRecognition) {
    try { activeRecognition.stop(); } catch (e) {}
    if (activeMicBtn === btnEl) {
      resetMicButton();
      return;
    }
    resetMicButton();
  }

  const inputEl = document.getElementById(targetId);
  if (!inputEl) return;

  const recognition = new SpeechRecognition();
  recognition.lang = 'pl-PL';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  activeRecognition = recognition;
  activeMicBtn = btnEl;

  if (btnEl) {
    btnEl.classList.add('recording');
    btnEl.innerHTML = '🔴<span>Mów...</span>';
  }

  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript.trim();
    if (transcript) {
      const current = inputEl.value.trim();
      inputEl.value = current ? `${current} ${transcript}` : transcript;
      showToast("Dodano notatkę głosową 🎤", "success");
    }
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed') {
      showToast("Brak zgody na mikrofon! Włącz dostęp w przeglądarce.", "error");
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      showToast("Błąd mikrofonu: " + event.error, "warning");
    }
    resetMicButton();
  };

  recognition.onend = () => {
    resetMicButton();
  };

  try {
    recognition.start();
  } catch (err) {
    resetMicButton();
  }
}

function resetMicButton() {
  if (activeMicBtn) {
    activeMicBtn.classList.remove('recording');
    activeMicBtn.innerHTML = '🎤<span>Dyktuj</span>';
  }
  activeRecognition = null;
  activeMicBtn = null;
}

// ==========================================
// RAMKI CZERWIU - OPCJA NIE WIEM
// ==========================================
function toggleBroodUnknown() {
  const cb = document.getElementById('ramki-czerwiu-unknown');
  const numInput = document.getElementById('ramki-czerwiu');
  const lbl = document.getElementById('brood-unknown-label');
  if (!cb || !numInput) return;

  if (cb.checked) {
    numInput.disabled = true;
    numInput.style.opacity = '0.45';
    if (lbl) lbl.classList.add('active');
  } else {
    numInput.disabled = false;
    numInput.style.opacity = '1';
    if (!numInput.value) numInput.value = '4';
    if (lbl) lbl.classList.remove('active');
  }
}

// ==========================================
// ROZPOZNAWANIE REKORDÓW SPECJALNYCH
// ==========================================
function isStandaloneNote(rec) {
  if (!rec) return false;
  return String(rec.rodzina) === 'NOTATKA_ZROBIC' || String(rec.id).startsWith('todo_');
}

function isQueenRecord(rec) {
  if (!rec) return false;
  return String(rec.rodzina) === 'OPIS_MATKI' || String(rec.id).startsWith('queen_hive_');
}

function isSystemInspectionRecord(rec) {
  return isStandaloneNote(rec) || isQueenRecord(rec);
}

function getTodoTargetLabel(rec) {
  if (!rec) return '🏠 Ul 1';
  if (!isStandaloneNote(rec)) {
    return `🏠 Ul ${rec.hiveNum} (Przegląd)`;
  }
  const scope = String(rec.matka || '').trim().toUpperCase();
  if (scope === 'CAŁA PASIEKA' || String(rec.hiveNum) === '99') return '🐝 Cała Pasieka (1-18)';
  if (scope === 'PASIEKA DOM' || String(rec.hiveNum) === '91') return '🏡 Pasieka DOM (1-6)';
  if (scope === 'PASIEKA ZBIÓR' || String(rec.hiveNum) === '92') return '🌾 Pasieka ZBIÓR (7-12)';
  if (scope === 'PASIEKA LAS' || String(rec.hiveNum) === '93') return '🌲 Pasieka LAS (13-18)';
  if (scope.startsWith('UL ')) return `🏠 ${scope}`;
  return `🏠 Ul ${rec.hiveNum}`;
}

function formatHarvestScope(val) {
  const s = String(val || '').trim();
  if (!s) return '🐝 Cała Pasieka';
  if (/^\d+$/.test(s)) return `Ul ${s}`;
  return s;
}

function cleanTodoText(str) {
  return String(str || '').replace(/^\[X\]\s*/i, '').trim();
}

function isDateString(val) {
  if (val === null || val === undefined || val === '') return false;
  if (val instanceof Date) return true;
  const s = String(val).trim();
  if (/^\d{1,3}$/.test(s)) {
    const num = Number(s);
    if (num >= 1 && num <= 100) return false;
  }
  if (/\d{4}[-/.]\d{1,2}/.test(s) || /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(s) || s.includes('T') || s.includes('GMT')) {
    return true;
  }
  const d = new Date(s);
  return !isNaN(d.getTime());
}

function isHiveNum(val) {
  if (val === null || val === undefined || val === '') return false;
  const s = String(val).trim();
  const n = parseInt(s, 10);
  return !isNaN(n) && n >= 1 && n <= 100 && !s.includes('-') && !s.includes(':') && !s.includes('T') && !s.includes('GMT') && !s.includes('.');
}

function formatToPLDate(val) {
  if (!val) return '';
  let str = String(val).trim();
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(str)) return str;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    let parts = str.split('-');
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  let d = new Date(str);
  if (isNaN(d.getTime())) return str;
  let dd = String(d.getDate()).padStart(2, '0');
  let mm = String(d.getMonth() + 1).padStart(2, '0');
  let yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function formatForDateInput(val) {
  if (!val) return '';
  let str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(str)) {
    let parts = str.split('.');
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  let d = new Date(str);
  if (isNaN(d.getTime())) return '';
  let dd = String(d.getDate()).padStart(2, '0');
  let mm = String(d.getMonth() + 1).padStart(2, '0');
  let yyyy = d.getFullYear();
  return `${yyyy}-${mm}-${dd}`;
}

function parsePLDateToObj(val) {
  if (!val) return null;
  const iso = formatForDateInput(val);
  if (!iso) return null;
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function normalizeRecord(type, row) {
  if (!row || typeof row !== 'object') return null;
  let id = row.id ? String(row.id).trim() : '';
  if (!id) return null;

  // Dla miodobrania hiveNum może być tekstem (np. "CAŁA PASIEKA", "PASIEKA DOM" lub numerem "1")
  if (type === 'harvest') {
    let d = new Date(row.timestamp);
    let finalTimestamp = (!isNaN(d.getTime())) ? d.toISOString() : new Date().toISOString();
    return {
      id: id,
      hiveNum: String(row.hiveNum || 'CAŁA PASIEKA').trim(),
      timestamp: finalTimestamp,
      pozytek: String(row.pozytek || ''),
      ramki: String(row.ramki !== undefined && row.ramki !== '' ? row.ramki : '0'),
      kgMiodu: String(row.kgMiodu !== undefined && row.kgMiodu !== '' ? row.kgMiodu : '0'),
      uwagi: String(row.uwagi || ''),
      updatedAt: row.updatedAt ? String(row.updatedAt) : Date.now().toString(),
      syncStatus: 'synced'
    };
  }

  let rawHive = row.hiveNum;
  let rawTime = row.timestamp;
  let hiveNum = null;
  let timestampStr = null;

  if (isDateString(rawHive) && isHiveNum(rawTime)) {
    hiveNum = parseInt(rawTime, 10);
    timestampStr = rawHive;
  } else if (isHiveNum(rawHive) && isDateString(rawTime)) {
    hiveNum = parseInt(rawHive, 10);
    timestampStr = rawTime;
  } else if (isHiveNum(rawHive)) {
    hiveNum = parseInt(rawHive, 10);
    timestampStr = rawTime;
  } else if (isHiveNum(rawTime)) {
    hiveNum = parseInt(rawTime, 10);
    timestampStr = rawHive;
  }

  if (!hiveNum || isNaN(hiveNum) || hiveNum < 1 || hiveNum > 100) {
    if (id.startsWith('queen_hive_')) {
      hiveNum = parseInt(id.replace('queen_hive_', ''), 10) || 1;
    } else if (id.startsWith('todo_') || String(row.rodzina) === 'NOTATKA_ZROBIC') {
      hiveNum = 1;
    } else {
      return null;
    }
  }

  let d = new Date(timestampStr);
  let finalTimestamp = (!isNaN(d.getTime())) ? d.toISOString() : new Date().toISOString();

  let normalized = {
    id: id,
    hiveNum: String(hiveNum),
    timestamp: finalTimestamp,
    updatedAt: row.updatedAt ? String(row.updatedAt) : Date.now().toString(),
    syncStatus: 'synced'
  };

  if (type === 'inspection') {
    normalized.rodzina = row.rodzina !== undefined ? String(row.rodzina) : '';
    normalized.matka = row.matka !== undefined ? String(row.matka) : '';
    normalized.jaja = row.jaja !== undefined ? String(row.jaja) : '';
    normalized.ramkiCzerwiu = row.ramkiCzerwiu !== undefined ? String(row.ramkiCzerwiu) : '0';
    normalized.pokarm = row.pokarm !== undefined ? String(row.pokarm) : '';
    normalized.polkorpus = row.polkorpus !== undefined ? String(row.polkorpus) : '0';
    normalized.dzialania = row.dzialania !== undefined ? String(row.dzialania) : '';
    normalized.przyszleDzialania = row.przyszleDzialania !== undefined ? String(row.przyszleDzialania) : '';
  } else if (type === 'feeding') {
    normalized.kgCukru = String(row.kgCukru || '0');
    normalized.uwagi = String(row.uwagi || '');
  } else if (type === 'treatment') {
    normalized.preparat = String(row.preparat || '');
    normalized.uwagi = String(row.uwagi || '');
  } else if (type === 'izo') {
    normalized.izoType = String(row.izoType || 'IZO-pocz');
    normalized.ramka = String(row.ramka || '1');
    normalized.kiedyLeczyc = formatToPLDate(row.kiedyLeczyc);
  }
  return normalized;
}

// ==========================================
// SYNCHRONICZNA PAMIĘĆ LOCALSTORAGE
// ==========================================
function getLocalRecords(type) {
  const storeName = type + 's';
  try {
    const raw = JSON.parse(localStorage.getItem('pasieka_' + storeName) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    return [];
  }
}

function saveLocalRecordsAll(type, items) {
  const storeName = type + 's';
  state[storeName] = items;
  try {
    localStorage.setItem('pasieka_' + storeName, JSON.stringify(items));
  } catch (e) {
    console.error("Błąd zapisu localStorage:", e);
  }
}

function saveLocalRecord(type, record) {
  const items = getLocalRecords(type);
  const idx = items.findIndex(i => i.id === record.id);
  if (idx >= 0) items[idx] = record;
  else items.push(record);
  saveLocalRecordsAll(type, items);
}

function deleteLocalRecordPermanent(type, id) {
  const items = getLocalRecords(type).filter(i => i.id !== id);
  saveLocalRecordsAll(type, items);
}

function mergeInspectionSafely(localItem, remoteItem) {
  const merged = { ...remoteItem, syncStatus: 'synced' };
  if (localItem && cleanTodoText(localItem.przyszleDzialania) && !cleanTodoText(remoteItem.przyszleDzialania)) {
    merged.przyszleDzialania = localItem.przyszleDzialania;
  }
  return merged;
}

// ==========================================
// INICJALIZACJA APLIKACJI
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initHives();
  initForms();
  initTodoForm();
  initHarvestForm();
  initNetworkListeners();

  const syncBtn = document.getElementById('btn-sync-now');
  if (syncBtn) syncBtn.addEventListener('click', () => syncData(true));
  const headerSyncBtn = document.getElementById('btn-header-sync');
  if (headerSyncBtn) headerSyncBtn.addEventListener('click', () => syncData(true));

  const btnSaveWebhook = document.getElementById('btn-save-webhook');
  if (btnSaveWebhook) {
    btnSaveWebhook.addEventListener('click', () => {
      const urlInput = document.getElementById('input-webhook-url');
      if (urlInput && urlInput.value) {
        try { localStorage.setItem('gsheet_webhook', urlInput.value.trim()); } catch (e) {}
        showToast("Zapisano adres Webhooka! Synchronizuję...", "success");
        syncData(true);
      }
    });
  }

  const inputWebhook = document.getElementById('input-webhook-url');
  if (inputWebhook) inputWebhook.value = getWebhookUrl();

  const izoDateInput = document.getElementById('input-izo-date');
  if (izoDateInput) {
    izoDateInput.addEventListener('change', (e) => updateIzoLeczenieDate(e.target.value));
    izoDateInput.addEventListener('input', (e) => updateIzoLeczenieDate(e.target.value));
  }

  window.addEventListener('beforeunload', (e) => {
    if (state.syncPendingCount > 0 && navigator.onLine) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  loadStateFromLocal();
  syncData(false);
  console.log("PASIEKA v11.0 załadowana poprawnie!");
});

function loadStateFromLocal() {
  TYPES.forEach(t => {
    state[t + 's'] = getLocalRecords(t);
  });
  updatePendingCount();
  renderGlobalTables();
  renderTodos();
  updateHiveCards();
  renderDashboardAndSummary();
  updateSyncUI();
}

function updatePendingCount() {
  let count = 0;
  TYPES.forEach(t => {
    state[t + 's'].forEach(r => { if (r.syncStatus && r.syncStatus !== 'synced') count++; });
  });
  state.syncPendingCount = count;
}

function initNetworkListeners() {
  window.addEventListener('online', () => {
    updateSyncUI();
    showToast("Połączono z siecią 🟢 Synchronizuję...", "info");
    syncData(false);
  });
  window.addEventListener('offline', () => {
    updateSyncUI();
    showToast("Tryb Offline 🟠 Dane zapisywane lokalnie.", "warning");
  });
}

function updateSyncUI() {
  const badge = document.getElementById('sync-status-badge');
  if (!badge) return;
  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    badge.className = 'sync-badge offline';
    badge.innerHTML = '⚠️ Brak Webhooka';
    return;
  }
  if (state.isSyncing) {
    badge.className = 'sync-badge syncing';
    badge.innerHTML = '🔄 Synchronizacja...';
  } else if (!navigator.onLine) {
    badge.className = 'sync-badge offline';
    badge.innerHTML = `🟠 Offline ${state.syncPendingCount > 0 ? '(' + state.syncPendingCount + ')' : ''}`;
  } else if (state.syncPendingCount > 0) {
    badge.className = 'sync-badge pending';
    badge.innerHTML = `🟠 Do wysłania (${state.syncPendingCount})`;
  } else {
    badge.className = 'sync-badge synced';
    badge.innerHTML = '🟢 Połączono';
  }
}

// ==========================================
// SYNCHRONIZACJA AUTOMATYCZNA Z GOOGLE SHEETS
// ==========================================
async function syncData(userTriggered = false) {
  if (state.isSyncing) {
    pendingSyncRetry = true;
    return;
  }
  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    updateSyncUI();
    if (userTriggered) showToast("Brak linku Webhooka! Wklej go w Ustawieniach.", "error");
    return;
  }
  if (!navigator.onLine) {
    if (userTriggered) showToast("Brak internetu. Dane czekają w pamięci urządzenia.", "warning");
    return;
  }

  state.isSyncing = true;
  pendingSyncRetry = false;
  updateSyncUI();

  try {
    const changesToUpload = [];
    TYPES.forEach(t => {
      const pluralType = t + 's';
      state[pluralType].forEach(r => {
        if (r.syncStatus && r.syncStatus !== 'synced') {
          changesToUpload.push({
            localType: t,
            type: pluralType,
            deleted: r.syncStatus === 'pending_delete',
            data: { ...r, syncStatus: undefined }
          });
        }
      });
    });

    if (changesToUpload.length > 0) {
      const batchResp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'batch_upsert', changes: changesToUpload })
      });
      const batchJson = await batchResp.json();
      if (batchJson && batchJson.status === 'success') {
        changesToUpload.forEach(change => {
          if (change.deleted) {
            deleteLocalRecordPermanent(change.localType, change.data.id);
          } else {
            const rec = getLocalRecords(change.localType).find(r => r.id === change.data.id);
            if (rec && rec.updatedAt === change.data.updatedAt) {
              rec.syncStatus = 'synced';
              saveLocalRecord(change.localType, rec);
            }
          }
        });
      }
    }

    const sep = webhookUrl.includes('?') ? '&' : '?';
    const response = await fetch(`${webhookUrl}${sep}_t=${Date.now()}`, { cache: 'no-store' });
    const res = await response.json();

    if (res && typeof res === 'object') {
      TYPES.forEach(t => {
        const storeName = t + 's';
        const rawRemoteList = Array.isArray(res[storeName]) ? res[storeName] : [];
        const remoteList = rawRemoteList.map(r => normalizeRecord(t, r)).filter(Boolean);
        const remoteIds = new Set(remoteList.map(r => r.id));

        const localList = getLocalRecords(t);
        const localMap = new Map(localList.map(item => [item.id, item]));

        remoteList.forEach(remoteItem => {
          const localItem = localMap.get(remoteItem.id);
          if (!localItem) {
            saveLocalRecord(t, { ...remoteItem, syncStatus: 'synced' });
          } else if (localItem.syncStatus === 'synced') {
            const merged = (t === 'inspection') ? mergeInspectionSafely(localItem, remoteItem) : { ...remoteItem, syncStatus: 'synced' };
            saveLocalRecord(t, merged);
          } else {
            const localTime = parseInt(localItem.updatedAt || '0', 10);
            const remoteTime = parseInt(remoteItem.updatedAt || '0', 10);
            if (remoteTime > localTime) {
              const merged = (t === 'inspection') ? mergeInspectionSafely(localItem, remoteItem) : { ...remoteItem, syncStatus: 'synced' };
              saveLocalRecord(t, merged);
            }
          }
        });

        localList.forEach(localItem => {
          if (localItem.syncStatus === 'synced' && !remoteIds.has(localItem.id)) {
            deleteLocalRecordPermanent(t, localItem.id);
          }
        });
      });

      loadStateFromLocal();
      if (userTriggered) showToast("Synchronizacja ukończona pomyślnie! 🐝", "success");
    }
  } catch (err) {
    console.error("Błąd synchronizacji:", err);
    if (userTriggered) showToast("Błąd połączenia z Arkuszem Google. Sprawdź Tarcze Brave!", "error");
  } finally {
    state.isSyncing = false;
    updatePendingCount();
    updateSyncUI();
    if (pendingSyncRetry) {
      pendingSyncRetry = false;
      setTimeout(() => syncData(false), 300);
    }
  }
}

// ==========================================
// ALERTY ULA I PODSUMOWANIA SEZONU (DASHBOARD)
// ==========================================
function getHiveSugarTotal(hiveNum) {
  return (state.feedings || [])
    .filter(f => f.syncStatus !== 'pending_delete' && String(f.hiveNum) === String(hiveNum))
    .reduce((sum, f) => sum + (parseFloat(String(f.kgCukru || '0').replace(',', '.')) || 0), 0);
}

function getHiveAlerts(hiveNum) {
  const alerts = [];

  // 1. Sprawdź ostatni przegląd (Matka: NIE, Pokarm: BRAK)
  const hiveInsp = (state.inspections || [])
    .filter(r => String(r.hiveNum) === String(hiveNum) && r.syncStatus !== 'pending_delete' && !isSystemInspectionRecord(r))
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  if (hiveInsp.length > 0) {
    const last = hiveInsp[0];
    if (String(last.matka).toUpperCase() === 'NIE') alerts.push('BRAK MATKI');
    if (String(last.pokarm).toUpperCase() === 'BRAK') alerts.push('BRAK POKARMU');
  }

  // 2. Sprawdź termin leczenia po IZO (<= 3 dni do terminu lub do 7 dni po terminie, jeśli jeszcze nie leczono po IZO)
  const hiveIzos = (state.izos || [])
    .filter(r => String(r.hiveNum) === String(hiveNum) && r.syncStatus !== 'pending_delete' && r.kiedyLeczyc)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  if (hiveIzos.length > 0) {
    const latestIzo = hiveIzos[0];
    if (String(latestIzo.izoType) !== 'IZO-koniec') {
      const targetDate = parsePLDateToObj(latestIzo.kiedyLeczyc);
      if (targetDate) {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const diffDays = Math.round((targetDate - today) / (1000 * 60 * 60 * 24));

        // Sprawdź czy było już leczenie po dacie założenia IZO
        const izoStartTime = new Date(latestIzo.timestamp).getTime();
        const treatedAfterIzo = (state.treatments || []).some(t =>
          t.syncStatus !== 'pending_delete' &&
          String(t.hiveNum) === String(hiveNum) &&
          new Date(t.timestamp).getTime() >= izoStartTime
        );

        if (!treatedAfterIzo && diffDays <= 3 && diffDays >= -7) {
          if (diffDays > 0) alerts.push(`IZO za ${diffDays} dni!`);
          else if (diffDays === 0) alerts.push('IZO: LECZYĆ DZIŚ!');
          else alerts.push(`IZO: ${Math.abs(diffDays)} dni po terminie!`);
        }
      }
    }
  }

  return alerts;
}

function renderDashboardAndSummary() {
  // Suma cukru
  let totalSugar = 0;
  const sugarPerHive = [];
  for (let i = 1; i <= 18; i++) {
    const s = getHiveSugarTotal(i);
    totalSugar += s;
    sugarPerHive.push({ hive: i, kg: s });
  }
  const avgSugar = totalSugar / 18;

  // Suma miodu
  const activeHarvests = (state.harvests || []).filter(h => h.syncStatus !== 'pending_delete');
  const totalHoney = activeHarvests.reduce((sum, h) => sum + (parseFloat(String(h.kgMiodu || '0').replace(',', '.')) || 0), 0);
  const totalFrames = activeHarvests.reduce((sum, h) => sum + (parseInt(h.ramki || '0', 10) || 0), 0);

  // Alerty
  let alertHives = [];
  for (let i = 1; i <= 18; i++) {
    const a = getHiveAlerts(i);
    if (a.length > 0) alertHives.push(`Ul ${i}`);
  }

  // Górny pasek podsumowania
  const stripSugar = document.getElementById('strip-sugar');
  const stripHoney = document.getElementById('strip-honey');
  const stripAlerts = document.getElementById('strip-alerts');
  if (stripSugar) stripSugar.innerText = `${totalSugar.toFixed(1)} kg`;
  if (stripHoney) stripHoney.innerText = `${totalHoney.toFixed(1)} kg`;
  if (stripAlerts) {
    stripAlerts.innerText = alertHives.length;
    stripAlerts.style.color = alertHives.length > 0 ? '#dc2626' : '#059669';
  }

  // Kafelki Dashboard w zakładce Arkusz
  const dashSugar = document.getElementById('dash-total-sugar');
  const dashAvg = document.getElementById('dash-avg-sugar');
  const dashHoney = document.getElementById('dash-total-honey');
  const dashFrames = document.getElementById('dash-total-frames');
  const dashAlerts = document.getElementById('dash-total-alerts');
  const dashAlertDetails = document.getElementById('dash-alert-details');

  if (dashSugar) dashSugar.innerText = `${totalSugar.toFixed(1)} kg`;
  if (dashAvg) dashAvg.innerText = `Średnio: ${avgSugar.toFixed(1)} kg/ul`;
  if (dashHoney) dashHoney.innerText = `${totalHoney.toFixed(1)} kg`;
  if (dashFrames) dashFrames.innerText = `${totalFrames} ramek (${activeHarvests.length} zbiorów)`;
  if (dashAlerts) dashAlerts.innerText = `${alertHives.length} uli`;
  if (dashAlertDetails) {
    dashAlertDetails.innerText = alertHives.length > 0 ? alertHives.join(', ') : 'Wszystko w porządku ✅';
  }

  // Wykres słupkowy cukru na ul
  const chartBox = document.getElementById('dash-sugar-chart');
  if (chartBox) {
    const maxKg = Math.max(1, ...sugarPerHive.map(x => x.kg));
    chartBox.innerHTML = sugarPerHive.map(item => {
      const pct = Math.round((item.kg / maxKg) * 100);
      return `
        <div class="sugar-bar-row">
          <div class="sugar-bar-label">Ul ${item.hive}</div>
          <div class="sugar-bar-track"><div class="sugar-bar-fill" style="width:${pct}%"></div></div>
          <div class="sugar-bar-val">${item.kg.toFixed(1)} kg</div>
        </div>`;
    }).join('');
  }
}

// ==========================================
// MODUŁ MIODOBRANIA (W ZAKŁADCE ARKUSZ)
// ==========================================
function setPozytek(name) {
  const input = document.getElementById('input-harvest-pozytek');
  if (input) input.value = name;
}

function initHarvestForm() {
  const form = document.getElementById('harvest-form');
  const dateInput = document.getElementById('input-harvest-date');
  if (dateInput && !dateInput.value) dateInput.value = getCurrentLocalISO();
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const isEdit = !!form.dataset.editId;
    const recordId = isEdit ? form.dataset.editId : 'harv_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

    const hiveVal = document.getElementById('select-harvest-hive')?.value || 'CAŁA PASIEKA';
    const dateVal = document.getElementById('input-harvest-date')?.value || getCurrentLocalISO();
    const pozytekVal = (document.getElementById('input-harvest-pozytek')?.value || '').trim();
    const ramkiVal = document.getElementById('input-harvest-ramki')?.value || '0';
    const kgVal = document.getElementById('input-harvest-kg')?.value || '0';
    const notesVal = (document.getElementById('input-harvest-notes')?.value || '').trim();

    if (!pozytekVal) {
      showToast("Wpisz rodzaj pożytku!", "warning");
      return;
    }

    const payload = {
      id: recordId,
      timestamp: new Date(dateVal).toISOString(),
      hiveNum: String(hiveVal),
      pozytek: pozytekVal,
      ramki: String(ramkiVal),
      kgMiodu: String(kgVal),
      uwagi: notesVal,
      updatedAt: Date.now().toString(),
      syncStatus: 'pending_save'
    };

    saveLocalRecord('harvest', payload);
    loadStateFromLocal();
    resetHarvestForm();
    showToast(isEdit ? "Zaktualizowano miodobranie! 🍯" : "Zapisano zbiór miodu! 🍯", "success");
    if (navigator.onLine) syncData(false);
  });
}

function resetHarvestForm() {
  const form = document.getElementById('harvest-form');
  if (form) delete form.dataset.editId;
  const title = document.getElementById('harvest-form-title');
  if (title) title.innerText = '🍯 Miodobranie – Dodaj Zbiór';
  const btn = document.getElementById('btn-submit-harvest');
  if (btn) btn.innerHTML = '💾 ZAPISZ ZBIÓR MIODU';
  const cancelBtn = document.getElementById('btn-cancel-harvest-edit');
  if (cancelBtn) cancelBtn.classList.add('hidden');
  const p = document.getElementById('input-harvest-pozytek'); if (p) p.value = '';
  const r = document.getElementById('input-harvest-ramki'); if (r) r.value = '10';
  const k = document.getElementById('input-harvest-kg'); if (k) k.value = '15.0';
  const n = document.getElementById('input-harvest-notes'); if (n) n.value = '';
  const d = document.getElementById('input-harvest-date'); if (d) d.value = getCurrentLocalISO();
}

function editHarvestRecord(id) {
  const rec = state.harvests.find(r => r.id === id);
  if (!rec) return;

  const sheetBtn = document.querySelector('.tab-btn[data-tab="tab-sheet"]');
  if (sheetBtn && !sheetBtn.classList.contains('active')) sheetBtn.click();

  const form = document.getElementById('harvest-form');
  if (form) form.dataset.editId = id;
  const title = document.getElementById('harvest-form-title');
  if (title) title.innerText = '✏️ Edycja Miodobrania';
  const btn = document.getElementById('btn-submit-harvest');
  if (btn) btn.innerHTML = '💾 ZAKTUALIZUJ ZBIÓR';
  const cancelBtn = document.getElementById('btn-cancel-harvest-edit');
  if (cancelBtn) cancelBtn.classList.remove('hidden');

  const sel = document.getElementById('select-harvest-hive');
  if (sel) sel.value = String(rec.hiveNum || 'CAŁA PASIEKA');

  const tzOffset = new Date().getTimezoneOffset() * 60000;
  let parsedDate = new Date(rec.timestamp);
  if (isNaN(parsedDate.getTime())) parsedDate = new Date();
  const dInput = document.getElementById('input-harvest-date');
  if (dInput) dInput.value = (new Date(parsedDate - tzOffset)).toISOString().slice(0, 16);

  const p = document.getElementById('input-harvest-pozytek'); if (p) p.value = rec.pozytek || '';
  const r = document.getElementById('input-harvest-ramki'); if (r) r.value = rec.ramki || '0';
  const k = document.getElementById('input-harvest-kg'); if (k) k.value = rec.kgMiodu || '0';
  const n = document.getElementById('input-harvest-notes'); if (n) n.value = rec.uwagi || '';

  if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ==========================================
// ZAKŁADKA ZADANIA (FORMULARZ I LISTA)
// ==========================================
function toggleTodoScopeSelect() {
  const scopeRadio = document.querySelector('input[name="todoScopeType"]:checked');
  const pasiekaBox = document.getElementById('todo-scope-pasieka-box');
  const hiveBox = document.getElementById('todo-scope-hive-box');
  if (!scopeRadio || !pasiekaBox || !hiveBox) return;

  if (scopeRadio.value === 'UL') {
    pasiekaBox.classList.add('hidden');
    hiveBox.classList.remove('hidden');
  } else {
    pasiekaBox.classList.remove('hidden');
    hiveBox.classList.add('hidden');
  }
}

function setTodoFilter(mode) {
  currentTodoFilter = mode;
  const btnAll = document.getElementById('filter-btn-all');
  const btnPending = document.getElementById('filter-btn-pending');
  const btnDone = document.getElementById('filter-btn-done');

  if (btnAll) btnAll.style.opacity = mode === 'ALL' ? '1' : '0.65';
  if (btnPending) btnPending.style.opacity = mode === 'PENDING' ? '1' : '0.65';
  if (btnDone) btnDone.style.opacity = mode === 'DONE' ? '1' : '0.65';
  renderTodos();
}

function initTodoForm() {
  const form = document.getElementById('todo-form');
  const dateInput = document.getElementById('input-todo-date');
  if (dateInput && !dateInput.value) dateInput.value = getCurrentLocalISO();
  toggleTodoScopeSelect();
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const isEdit = !!form.dataset.editId;
    const recordId = isEdit ? form.dataset.editId : 'todo_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

    const scopeType = document.querySelector('input[name="todoScopeType"]:checked')?.value || 'PASIEKA';
    const pasiekaVal = document.getElementById('select-todo-pasieka')?.value || 'CAŁA PASIEKA';
    const hiveVal = document.getElementById('select-todo-hive')?.value || '1';
    const dateVal = document.getElementById('input-todo-date')?.value || getCurrentLocalISO();
    const textVal = cleanTodoText(document.getElementById('input-todo-text')?.value || '');
    const initStatus = document.querySelector('input[name="todoInitStatus"]:checked')?.value || 'TODO';

    if (!textVal) {
      showToast("Wpisz treść zadania!", "warning");
      return;
    }

    const isDone = (initStatus === 'DONE');
    let safeHiveNum = '1';
    let scopeLabel = 'CAŁA PASIEKA';

    if (scopeType === 'UL') {
      safeHiveNum = String(hiveVal);
      scopeLabel = `UL ${hiveVal}`;
    } else {
      scopeLabel = pasiekaVal;
      if (pasiekaVal === 'PASIEKA DOM') safeHiveNum = '1';
      else if (pasiekaVal === 'PASIEKA ZBIÓR') safeHiveNum = '7';
      else if (pasiekaVal === 'PASIEKA LAS') safeHiveNum = '13';
      else safeHiveNum = '1';
    }

    const payload = {
      id: recordId,
      timestamp: new Date(dateVal).toISOString(),
      hiveNum: String(safeHiveNum),
      rodzina: 'NOTATKA_ZROBIC',
      matka: scopeLabel,
      jaja: 'TAK',
      ramkiCzerwiu: '0',
      pokarm: 'OK',
      polkorpus: '0',
      dzialania: isDone ? 'WYKONANE' : 'DO ZROBIENIA',
      przyszleDzialania: isDone ? `[X] ${textVal}` : textVal,
      updatedAt: Date.now().toString(),
      syncStatus: 'pending_save'
    };

    saveLocalRecord('inspection', payload);
    loadStateFromLocal();
    resetTodoForm();
    showToast(isEdit ? "Zaktualizowano zadanie!" : "Zapisano zadanie!", "success");

    if (navigator.onLine) syncData(false);
  });
}

function resetTodoForm() {
  const form = document.getElementById('todo-form');
  if (form) delete form.dataset.editId;
  const title = document.getElementById('todo-form-title');
  if (title) title.innerText = '➕ Dodaj Zadanie / Notatkę';
  const btn = document.getElementById('btn-submit-todo');
  if (btn) btn.innerHTML = '💾 ZAPISZ ZADANIE I SYNCHRONIZUJ';
  const cancelBtn = document.getElementById('btn-cancel-todo-edit');
  if (cancelBtn) cancelBtn.classList.add('hidden');
  const textInput = document.getElementById('input-todo-text');
  if (textInput) textInput.value = '';

  const radioPasieka = document.querySelector('input[name="todoScopeType"][value="PASIEKA"]');
  if (radioPasieka) radioPasieka.checked = true;
  toggleTodoScopeSelect();

  const pasiekaSelect = document.getElementById('select-todo-pasieka');
  if (pasiekaSelect) pasiekaSelect.value = 'CAŁA PASIEKA';
  const hiveSelect = document.getElementById('select-todo-hive');
  if (hiveSelect) hiveSelect.value = '1';
  const statusTodo = document.querySelector('input[name="todoInitStatus"][value="TODO"]');
  if (statusTodo) statusTodo.checked = true;
  const dateInput = document.getElementById('input-todo-date');
  if (dateInput) dateInput.value = getCurrentLocalISO();
}

function editStandaloneTodo(id) {
  const rec = state.inspections.find(r => r.id === id);
  if (!rec) return;

  const todoTabBtn = document.querySelector('.tab-btn[data-tab="tab-todo"]');
  if (todoTabBtn && !todoTabBtn.classList.contains('active')) todoTabBtn.click();

  const form = document.getElementById('todo-form');
  if (form) form.dataset.editId = id;
  const title = document.getElementById('todo-form-title');
  if (title) title.innerText = '✏️ Edycja Zadania / Notatki';
  const btn = document.getElementById('btn-submit-todo');
  if (btn) btn.innerHTML = '💾 ZAKTUALIZUJ ZADANIE';
  const cancelBtn = document.getElementById('btn-cancel-todo-edit');
  if (cancelBtn) cancelBtn.classList.remove('hidden');

  const scope = String(rec.matka || '').trim().toUpperCase();
  if (['CAŁA PASIEKA', 'PASIEKA DOM', 'PASIEKA ZBIÓR', 'PASIEKA LAS'].includes(scope)) {
    const rPas = document.querySelector('input[name="todoScopeType"][value="PASIEKA"]');
    if (rPas) rPas.checked = true;
    toggleTodoScopeSelect();
    const selPas = document.getElementById('select-todo-pasieka');
    if (selPas) selPas.value = scope;
  } else {
    const rUl = document.querySelector('input[name="todoScopeType"][value="UL"]');
    if (rUl) rUl.checked = true;
    toggleTodoScopeSelect();
    const selHive = document.getElementById('select-todo-hive');
    if (selHive) selHive.value = String(rec.hiveNum || '1');
  }

  const doneNow = isTodoDone(rec);
  const statusRadio = document.querySelector(`input[name="todoInitStatus"][value="${doneNow ? 'DONE' : 'TODO'}"]`);
  if (statusRadio) statusRadio.checked = true;

  const tzOffset = new Date().getTimezoneOffset() * 60000;
  let parsedDate = new Date(rec.timestamp);
  if (isNaN(parsedDate.getTime())) parsedDate = new Date();
  const dateInput = document.getElementById('input-todo-date');
  if (dateInput) dateInput.value = (new Date(parsedDate - tzOffset)).toISOString().slice(0, 16);

  const textInput = document.getElementById('input-todo-text');
  if (textInput) textInput.value = cleanTodoText(rec.przyszleDzialania);

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function isTodoDone(recordOrId) {
  let rec = typeof recordOrId === 'object' ? recordOrId : state.inspections.find(r => r.id === recordOrId);
  if (!rec) return false;
  if (String(rec.przyszleDzialania || '').trim().toUpperCase().startsWith('[X]')) return true;
  if (isStandaloneNote(rec) && rec.dzialania === 'WYKONANE') return true;
  return false;
}

function toggleTodo(id) {
  const rec = state.inspections.find(r => r.id === id);
  if (!rec) return;

  const newDone = !isTodoDone(rec);
  const cleanText = cleanTodoText(rec.przyszleDzialania);

  rec.przyszleDzialania = newDone ? `[X] ${cleanText}` : cleanText;
  if (isStandaloneNote(rec)) {
    rec.dzialania = newDone ? 'WYKONANE' : 'DO ZROBIENIA';
  }
  rec.updatedAt = Date.now().toString();
  rec.syncStatus = 'pending_save';

  saveLocalRecord('inspection', rec);
  loadStateFromLocal();
  showToast(newDone ? "Oznaczono jako WYKONANE ✅" : "Oznaczono jako DO ZROBIENIA ⏳", "info");
  if (navigator.onLine) syncData(false);
}

function buildTodoItemHTML(t) {
  const isDone = isTodoDone(t);
  const standalone = isStandaloneNote(t);
  const strike = isDone ? 'text-decoration: line-through; color: #6b7280;' : '';
  const boxMark = isDone ? '✓' : '&nbsp;';
  const boxStyle = isDone
    ? 'background:#059669; color:white; border:2px solid #047857;'
    : 'background:white; color:#111827; border:2px solid #d97706;';

  const targetBadgeLabel = getTodoTargetLabel(t);
  const isWholeApiary = standalone && String(t.matka || '').toUpperCase().includes('PASIEKA');
  const badgeColor = isWholeApiary
    ? 'background:#d1fae5; color:#065f46; border:1px solid #34d399;'
    : 'background:#fef3c7; color:#92400e; border:1px solid #f59e0b;';
  const typeLabel = standalone ? '📝 Niezależna notatka' : '📋 Z przeglądu';
  const statusBadge = isDone
    ? '<span style="background:#059669; color:#fff; padding:2px 8px; border-radius:4px; font-size:0.75rem; font-weight:bold;">✅ WYKONANE</span>'
    : '<span style="background:#f59e0b; color:#fff; padding:2px 8px; border-radius:4px; font-size:0.75rem; font-weight:bold;">⏳ DO ZROBIENIA</span>';
  const textClean = cleanTodoText(t.przyszleDzialania);

  return `<li style="padding: 12px 14px; border: 1px solid ${isDone ? '#a7f3d0' : '#fde68a'}; display:flex; align-items:center; gap:12px; background:${isDone ? '#f0fdf4' : '#fffbeb'}; margin-bottom:8px; border-radius:8px; flex-wrap:wrap;">
    <button type="button" onclick="toggleTodo('${t.id}')" style="width:36px; height:36px; font-weight:900; font-size:1.15rem; border-radius:6px; cursor:pointer; display:flex; align-items:center; justify-content:center; ${boxStyle}" title="Zmień status">
      ${boxMark}
    </button>
    <div style="flex:1; min-width:200px;">
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
        ${statusBadge}
        <span style="${badgeColor} padding:2px 8px; border-radius:6px; font-weight:bold; font-size:0.85rem;">${targetBadgeLabel}</span>
        <span style="font-size:0.78rem; color:#374151; background:#e5e7eb; padding:2px 6px; border-radius:4px;">${typeLabel}</span>
        <small style="color:#4b5563; font-weight:bold;">📅 ${fd(t.timestamp)} ${t.syncStatus === 'pending_save' ? '🟠' : ''}</small>
      </div>
      <div style="font-weight:700; font-size:1.02rem; word-break:break-word; ${strike}">${textClean}</div>
    </div>
    <div style="display:flex; gap:6px; align-items:center;">
      <button type="button" onclick="toggleTodo('${t.id}')" class="btn-small" style="background:${isDone ? '#f59e0b' : '#059669'}; color:white; font-weight:bold;">
        ${isDone ? '↩ Cofnij' : '✓ Wykonane'}
      </button>
      <button type="button" onclick="editRecord('${t.id}', 'inspection')" class="btn-small" title="Edytuj">✏️</button>
      <button type="button" onclick="deleteRecord('${t.id}', 'inspection')" class="btn-small" style="background:#dc2626; color:white;" title="Usuń">🗑️</button>
    </div>
  </li>`;
}

function renderTodos() {
  const ulMain = document.getElementById('todo-list-main');
  if (!ulMain) return;

  const allTodos = state.inspections.filter(i => {
    if (i.syncStatus === 'pending_delete') return false;
    if (isQueenRecord(i)) return false;
    const val = cleanTodoText(i.przyszleDzialania);
    const lower = val.toLowerCase();
    return val.length > 0 && !['0', 'brak', 'brak planów', 'brak planu', 'brak uwag', 'brak dzialan', 'brak działań', 'nie', '-'].includes(lower);
  });

  const pendingList = allTodos.filter(t => !isTodoDone(t));
  const doneList = allTodos.filter(t => isTodoDone(t));

  const cAll = document.getElementById('count-todo-all');
  const cPend = document.getElementById('count-todo-pending');
  const cDone = document.getElementById('count-todo-done');
  if (cAll) cAll.innerText = allTodos.length;
  if (cPend) cPend.innerText = pendingList.length;
  if (cDone) cDone.innerText = doneList.length;

  let displayList = allTodos;
  if (currentTodoFilter === 'PENDING') displayList = pendingList;
  else if (currentTodoFilter === 'DONE') displayList = doneList;

  displayList = displayList.slice().sort((a, b) => {
    const dA = isTodoDone(a) ? 1 : 0;
    const dB = isTodoDone(b) ? 1 : 0;
    if (dA !== dB) return dA - dB;
    return new Date(b.timestamp) - new Date(a.timestamp);
  });

  if (displayList.length === 0) {
    ulMain.innerHTML = '<li style="padding:14px; color:#6b7280; font-style:italic;">Brak zadań w tym widoku.</li>';
  } else {
    ulMain.innerHTML = displayList.map(t => buildTodoItemHTML(t)).join('');
  }
}

// ==========================================
// FORMULARZE PRZEGLĄDÓW, KARMIENIA, LECZENIA, IZO
// ==========================================
function initForms() {
  ['inspection', 'feeding', 'treatment', 'izo'].forEach(type => {
    const form = document.getElementById(`${type}-form`);
    if (!form) return;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const formEl = e.target;
      const isEdit = !!formEl.dataset.editId;
      const recordId = isEdit ? formEl.dataset.editId : 'rec_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
      const currentHive = document.getElementById(`select-${type === 'inspection' ? '' : type + '-'}hive`).value;
      const currentDateVal = document.getElementById(`input-${type === 'inspection' ? '' : type + '-'}date`).value;

      let payload = {
        id: recordId,
        timestamp: new Date(currentDateVal).toISOString(),
        hiveNum: String(currentHive),
        updatedAt: Date.now().toString(),
        syncStatus: 'pending_save'
      };

      if (type === 'inspection') {
        let rawPlan = document.getElementById('input-przyszle-dzialania')?.value || '';
        if (isEdit) {
          const prevRec = state.inspections.find(r => r.id === recordId);
          if (prevRec && isTodoDone(prevRec) && rawPlan.trim() !== '' && !rawPlan.trim().toUpperCase().startsWith('[X]')) {
            rawPlan = `[X] ${cleanTodoText(rawPlan)}`;
          }
        }
        const broodUnknown = document.getElementById('ramki-czerwiu-unknown')?.checked;
        const broodVal = broodUnknown ? 'NIE WIEM' : (document.getElementById('ramki-czerwiu')?.value || '0');

        payload = {
          ...payload,
          matka: document.querySelector('input[name="matka"]:checked')?.value || '',
          jaja: document.querySelector('input[name="jaja"]:checked')?.value || '',
          pokarm: document.querySelector('input[name="pokarm"]:checked')?.value || '',
          ramkiCzerwiu: broodVal,
          rodzina: document.querySelector('input[name="rodzina"]:checked')?.value || '',
          polkorpus: document.querySelector('input[name="polkorpus"]:checked')?.value || '0',
          dzialania: document.getElementById('input-dzialania')?.value || '',
          przyszleDzialania: rawPlan
        };
      } else if (type === 'feeding') {
        payload = { ...payload, kgCukru: document.getElementById('input-feeding-kg')?.value || '0', uwagi: document.getElementById('input-feeding-notes')?.value || '' };
      } else if (type === 'treatment') {
        payload = { ...payload, preparat: document.getElementById('input-treatment-preparat')?.value || '', uwagi: document.getElementById('input-treatment-notes')?.value || '' };
      } else if (type === 'izo') {
        let wyliczonaData = document.getElementById('input-izo-kiedy-leczyc')?.value;
        if (!wyliczonaData && currentDateVal) {
          updateIzoLeczenieDate(currentDateVal);
          wyliczonaData = document.getElementById('input-izo-kiedy-leczyc')?.value;
        }
        payload = {
          ...payload,
          izoType: document.querySelector('input[name="izoType"]:checked')?.value || 'IZO-pocz',
          ramka: document.getElementById('input-izo-ramka')?.value || '1',
          kiedyLeczyc: formatToPLDate(wyliczonaData)
        };
      }

      saveLocalRecord(type, payload);
      loadStateFromLocal();
      showToast(isEdit ? "Zaktualizowano wpis!" : "Zapisano wpis w pasiece!", "success");

      delete formEl.dataset.editId;
      const btn = formEl.querySelector('button[type="submit"]');
      if (btn) btn.innerHTML = btn.innerHTML.replace('ZAKTUALIZUJ', 'ZAPISZ');

      openForm(type, currentHive);
      if (navigator.onLine) syncData(false);
    });
  });
}

function deleteRecord(id, type, currentHiveNum = null) {
  if (!confirm("Na pewno usunąć ten wpis?")) return;
  const storeName = type + 's';
  const item = state[storeName].find(r => r.id === id);
  if (item) {
    const hiveToRefresh = currentHiveNum || item.hiveNum;
    item.syncStatus = 'pending_delete';
    item.updatedAt = Date.now().toString();
    saveLocalRecord(type, item);
    loadStateFromLocal();
    if (type !== 'harvest' && hiveToRefresh && parseInt(hiveToRefresh, 10) <= 18) renderLocalHistory(type, hiveToRefresh);
    showToast("Wpis usunięty.", "warning");
    if (navigator.onLine) syncData(false);
  }
}

function editRecord(id, type) {
  if (type === 'harvest') {
    editHarvestRecord(id);
    return;
  }

  const record = state[type + 's'].find(r => r.id === id);
  if (!record) return;

  if (type === 'inspection' && isStandaloneNote(record)) {
    editStandaloneTodo(id);
    return;
  }

  openForm(type, record.hiveNum);
  const form = document.getElementById(`${type}-form`);
  if (form) form.dataset.editId = id;
  const btn = document.getElementById(`btn-submit-${type}`);
  if (btn) btn.innerHTML = btn.innerHTML.replace('ZAPISZ', 'ZAKTUALIZUJ');

  const tzOffset = new Date().getTimezoneOffset() * 60000;
  let parsedDate = new Date(record.timestamp);
  if (isNaN(parsedDate.getTime())) parsedDate = new Date();
  const localISOTime = (new Date(parsedDate - tzOffset)).toISOString().slice(0, 16);
  const dateInput = document.getElementById(`input-${type === 'inspection' ? '' : type + '-'}date`);
  if (dateInput) dateInput.value = localISOTime;

  if (type === 'inspection') {
    const m = document.querySelector(`input[name="matka"][value="${record.matka}"]`); if (m) m.checked = true;
    const j = document.querySelector(`input[name="jaja"][value="${record.jaja}"]`); if (j) j.checked = true;
    const p = document.querySelector(`input[name="pokarm"][value="${record.pokarm}"]`); if (p) p.checked = true;

    const cbUnknown = document.getElementById('ramki-czerwiu-unknown');
    const rc = document.getElementById('ramki-czerwiu');
    if (String(record.ramkiCzerwiu).toUpperCase() === 'NIE WIEM') {
      if (cbUnknown) cbUnknown.checked = true;
      toggleBroodUnknown();
    } else {
      if (cbUnknown) cbUnknown.checked = false;
      toggleBroodUnknown();
      if (rc) rc.value = record.ramkiCzerwiu;
    }

    const rodz = document.querySelector(`input[name="rodzina"][value="${record.rodzina}"]`); if (rodz) rodz.checked = true;
    const polk = document.querySelector(`input[name="polkorpus"][value="${record.polkorpus}"]`); if (polk) polk.checked = true;
    const dzial = document.getElementById('input-dzialania'); if (dzial) dzial.value = record.dzialania;
    const przyszl = document.getElementById('input-przyszle-dzialania'); if (przyszl) przyszl.value = cleanTodoText(record.przyszleDzialania);
  } else if (type === 'feeding') {
    const kg = document.getElementById('input-feeding-kg'); if (kg) kg.value = record.kgCukru;
    const uwagi = document.getElementById('input-feeding-notes'); if (uwagi) uwagi.value = record.uwagi;
  } else if (type === 'treatment') {
    const prep = document.getElementById('input-treatment-preparat'); if (prep) prep.value = record.preparat;
    const uwagi = document.getElementById('input-treatment-notes'); if (uwagi) uwagi.value = record.uwagi;
  } else if (type === 'izo') {
    const izoT = document.querySelector(`input[name="izoType"][value="${record.izoType}"]`); if (izoT) izoT.checked = true;
    const ramka = document.getElementById('input-izo-ramka'); if (ramka) ramka.value = record.ramka;
    const kiedy = document.getElementById('input-izo-kiedy-leczyc');
    if (kiedy) {
      const formatted = formatForDateInput(record.kiedyLeczyc);
      if (formatted) kiedy.value = formatted;
      else updateIzoLeczenieDate(localISOTime);
    }
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ==========================================
// NAWIGACJA, ULE I GENEALOGIA MATEK (OPALITEK + DATA)
// ==========================================
function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.tab-btn, .tab-content').forEach(el => el.classList.remove('active'));
      const targetBtn = e.currentTarget;
      targetBtn.classList.add('active');
      const targetTabId = targetBtn.dataset.tab;
      if (['tab-dom', 'tab-zbior', 'tab-las'].includes(targetTabId)) lastActiveHiveTab = targetTabId;
      const tabContent = document.getElementById(targetTabId);
      if (tabContent) tabContent.classList.add('active');
      if (targetTabId === 'tab-todo') {
        const dateInput = document.getElementById('input-todo-date');
        const form = document.getElementById('todo-form');
        if (dateInput && form && !form.dataset.editId) dateInput.value = getCurrentLocalISO();
        renderTodos();
      }
      if (targetTabId === 'tab-sheet') {
        const hDate = document.getElementById('input-harvest-date');
        const hForm = document.getElementById('harvest-form');
        if (hDate && hForm && !hForm.dataset.editId) hDate.value = getCurrentLocalISO();
        renderDashboardAndSummary();
        renderGlobalTables();
      }
    });
  });
}

function goBackToHives() {
  const targetBtn = document.querySelector(`.tab-btn[data-tab="${lastActiveHiveTab}"]`) || document.querySelector('.tab-btn[data-tab="tab-dom"]');
  if (targetBtn) targetBtn.click();
}

function goToHistory(pluralType) {
  const sheetBtn = document.querySelector('.tab-btn[data-tab="tab-sheet"]');
  if (sheetBtn) sheetBtn.click();
  setTimeout(() => {
    const wrapper = document.getElementById(`wrapper-${pluralType}-table`);
    if (wrapper) wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 100);
}

function getQueenData(hiveNum) {
  const rec = (state.inspections || []).find(r => r.id === `queen_hive_${hiveNum}` && r.syncStatus !== 'pending_delete');
  let note = '';
  let color = '';
  let date = '';

  if (rec) {
    note = rec.dzialania || '';
    color = OPALITEK_COLORS[rec.matka] ? rec.matka : '';
    date = (rec.jaja && /^\d{4}-\d{2}-\d{2}$/.test(String(rec.jaja))) ? String(rec.jaja) : '';
  } else {
    try {
      note = localStorage.getItem(`pasieka_queen_${hiveNum}`) || '';
      color = localStorage.getItem(`pasieka_queen_color_${hiveNum}`) || '';
      date = localStorage.getItem(`pasieka_queen_date_${hiveNum}`) || '';
    } catch (e) {}
  }
  return { note, color, date };
}

function saveQueenNote(hiveNum) {
  const input = document.getElementById(`queen-note-${hiveNum}`);
  const colorSel = document.getElementById(`queen-color-${hiveNum}`);
  const dateInp = document.getElementById(`queen-date-${hiveNum}`);
  if (!input) return;

  const noteText = input.value.trim();
  const colorVal = colorSel ? colorSel.value : '';
  const dateVal = dateInp ? dateInp.value : '';
  const recordId = `queen_hive_${hiveNum}`;

  try {
    localStorage.setItem(`pasieka_queen_${hiveNum}`, noteText);
    localStorage.setItem(`pasieka_queen_color_${hiveNum}`, colorVal);
    localStorage.setItem(`pasieka_queen_date_${hiveNum}`, dateVal);
  } catch (e) {}

  const payload = {
    id: recordId,
    timestamp: new Date().toISOString(),
    hiveNum: String(hiveNum),
    rodzina: 'OPIS_MATKI',
    matka: colorVal || 'TAK',
    jaja: dateVal || 'TAK',
    ramkiCzerwiu: '0',
    pokarm: 'OK',
    polkorpus: '0',
    dzialania: noteText,
    przyszleDzialania: '',
    updatedAt: Date.now().toString(),
    syncStatus: 'pending_save'
  };

  saveLocalRecord('inspection', payload);
  loadStateFromLocal();
  showToast(`Zapisano dane matki Ula ${hiveNum} 👑`, 'success');
  if (navigator.onLine) syncData(false);
}

function initHives() {
  const colorOptionsHtml = Object.entries(OPALITEK_COLORS)
    .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
    .join('');

  const renderGrid = (start, end, gridId) => {
    const grid = document.getElementById(gridId);
    if (!grid) return;
    let html = '';
    for (let i = start; i <= end; i++) {
      const q = getQueenData(i);
      const safeNote = q.note.replace(/"/g, '&quot;');
      const colInfo = OPALITEK_COLORS[q.color] || OPALITEK_COLORS[''];
      html += `
        <div class="hive-card" id="hive-card-${i}">
          <div id="hive-alert-banner-${i}" class="hive-alert-banner hidden"></div>
          <div class="hive-card-top">
            <div class="hive-number-prominent">Ul ${i}</div>
            <div class="queen-note-box">
              <span id="queen-dot-${i}" class="opalitek-dot" style="background:${colInfo.hex}; border-color:${colInfo.border};" title="Kolor opalitka"></span>
              <input type="text" id="queen-note-${i}" value="${safeNote}" placeholder="Matka (np. Krainka 25)" onchange="saveQueenNote(${i})">
              <button type="button" class="btn-queen-save" onclick="saveQueenNote(${i})" title="Zapisz dane matki">💾</button>
            </div>
          </div>
          <div class="queen-meta-row">
            <select id="queen-color-${i}" class="queen-select-mini" onchange="saveQueenNote(${i})" title="Kolor opalitka">
              ${colorOptionsHtml}
            </select>
            <input type="date" id="queen-date-${i}" class="queen-date-mini" value="${q.date}" onchange="saveQueenNote(${i})" title="Data poddania / unasiennienia matki">
          </div>
          <div style="margin-top:6px;">
            <span id="hive-sugar-badge-${i}" class="hive-sugar-badge">🍚 0.0 kg cukru</span>
          </div>
          <div id="hive-desc-${i}" style="margin: 6px 0 8px 0; min-height: 4.5rem;">
            <span style="color:#9ca3af; font-style:italic; font-size:0.85rem;">Brak historii przeglądów</span>
          </div>
          <div style="display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap;">
            <button type="button" class="btn-small" style="flex:1;" onclick="openForm('inspection', ${i})">📋 Przegląd</button>
            <button type="button" class="btn-small" style="flex:1;" onclick="openForm('feeding', ${i})">🍯 Pokarm</button>
            <button type="button" class="btn-small" style="flex:1;" onclick="openForm('treatment', ${i})">💉 Lek</button>
            <button type="button" class="btn-small" style="flex:1;" onclick="openForm('izo', ${i})">🗃️ IZO</button>
          </div>
        </div>`;
    }
    grid.innerHTML = html;
  };
  renderGrid(1, 6, 'hives-grid-dom');
  renderGrid(7, 12, 'hives-grid-zbior');
  renderGrid(13, 18, 'hives-grid-las');
}

function updateHiveCards() {
  for (let i = 1; i <= 18; i++) {
    const q = getQueenData(i);
    const qInput = document.getElementById(`queen-note-${i}`);
    if (qInput && document.activeElement !== qInput) qInput.value = q.note;

    const qColor = document.getElementById(`queen-color-${i}`);
    if (qColor && document.activeElement !== qColor) qColor.value = q.color;

    const qDate = document.getElementById(`queen-date-${i}`);
    if (qDate && document.activeElement !== qDate) qDate.value = q.date;

    const qDot = document.getElementById(`queen-dot-${i}`);
    if (qDot) {
      const colInfo = OPALITEK_COLORS[q.color] || OPALITEK_COLORS[''];
      qDot.style.background = colInfo.hex;
      qDot.style.borderColor = colInfo.border;
    }

    // Suma cukru na kafelku ula
    const sugarTotal = getHiveSugarTotal(i);
    const sugarBadge = document.getElementById(`hive-sugar-badge-${i}`);
    if (sugarBadge) {
      sugarBadge.innerText = `🍚 ${sugarTotal.toFixed(1)} kg cukru`;
    }

    // Alerty na kafelku ula
    const alerts = getHiveAlerts(i);
    const cardEl = document.getElementById(`hive-card-${i}`);
    const bannerEl = document.getElementById(`hive-alert-banner-${i}`);
    if (cardEl && bannerEl) {
      if (alerts.length > 0) {
        cardEl.classList.add('hive-alert');
        bannerEl.classList.remove('hidden');
        bannerEl.innerHTML = `⚠️ ${alerts.join(' • ')}`;
      } else {
        cardEl.classList.remove('hive-alert');
        bannerEl.classList.add('hidden');
        bannerEl.innerHTML = '';
      }
    }

    let descDiv = document.getElementById(`hive-desc-${i}`);
    if (!descDiv) continue;
    let hiveInspections = state.inspections
      .filter(r => String(r.hiveNum) === String(i) && r.syncStatus !== 'pending_delete' && !isSystemInspectionRecord(r))
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    if (hiveInspections.length > 0) {
      let last = hiveInspections[0];
      const planClean = cleanTodoText(last.przyszleDzialania);
      const planDone = isTodoDone(last);
      const broodDisplay = String(last.ramkiCzerwiu).toUpperCase() === 'NIE WIEM' ? 'NIE WIEM' : `${last.ramkiCzerwiu || '0'} r.`;
      descDiv.innerHTML = `
        <div class="hive-last-inspection">
          <div class="hive-last-header">
            <span class="hive-last-date">📅 ${fd(last.timestamp)}</span>
            <span class="hive-last-rodzina">${last.rodzina || 'Średnia'}</span>
          </div>
          <div class="hive-last-grid">
            <div>👑 Matka: <b>${last.matka || '-'}</b></div>
            <div>🥚 Jaja: <b>${last.jaja || '-'}</b></div>
            <div>🪮 Czerw: <b>${broodDisplay}</b></div>
            <div>🍯 Pokarm: <b>${last.pokarm || '-'}</b></div>
            <div>📦 Nadstawki: <b>${last.polkorpus || '0'}</b></div>
          </div>
          ${last.dzialania ? `<div class="hive-last-dzialania">🛠️ <b>Działania:</b> ${last.dzialania}</div>` : ''}
          ${planClean && planClean !== '0' && planClean.toLowerCase() !== 'brak' ? `<div class="hive-last-plan" style="${planDone ? 'text-decoration:line-through; opacity:0.75;' : ''}">📋 <b>Plan:</b> ${planClean} ${planDone ? '✅' : ''}</div>` : ''}
        </div>`;
    } else {
      descDiv.innerHTML = `<span style="color:#9ca3af; font-style:italic; font-size:0.85rem;">Brak historii przeglądów</span>`;
    }
  }
}

function openForm(type, hiveNum) {
  document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
  let tabContent = document.getElementById(`tab-${type}`);
  if (tabContent) tabContent.classList.add('active');

  const nowStr = getCurrentLocalISO();
  const selectHive = document.getElementById(`select-${type === 'inspection' ? '' : type + '-'}hive`);
  if (selectHive) {
    let optionsHtml = '';
    for (let u = 1; u <= 18; u++) {
      optionsHtml += `<option value="${u}" ${String(u) === String(hiveNum) ? 'selected' : ''}>Ul ${u}</option>`;
    }
    selectHive.innerHTML = optionsHtml;
    selectHive.onchange = (e) => renderLocalHistory(type, e.target.value);
  }

  const inputDate = document.getElementById(`input-${type === 'inspection' ? '' : type + '-'}date`);
  if (inputDate) inputDate.value = nowStr;
  if (type === 'izo') updateIzoLeczenieDate(nowStr);

  if (type === 'inspection') {
    const cbUnknown = document.getElementById('ramki-czerwiu-unknown');
    if (cbUnknown) cbUnknown.checked = false;
    toggleBroodUnknown();
  }

  const form = document.getElementById(`${type}-form`);
  if (form) delete form.dataset.editId;
  const btn = document.getElementById(`btn-submit-${type}`);
  if (btn) btn.innerHTML = btn.innerHTML.replace('ZAKTUALIZUJ', 'ZAPISZ');

  renderLocalHistory(type, hiveNum);
}

function updateIzoLeczenieDate(sourceDateStr) {
  if (!sourceDateStr) return;
  let d = new Date(sourceDateStr);
  if (!isNaN(d.getTime())) {
    d.setDate(d.getDate() + 24);
    const el = document.getElementById('input-izo-kiedy-leczyc');
    if (el) {
      el.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
}

function fd(d) {
  if (!d) return '';
  const dateObj = new Date(d);
  if (isNaN(dateObj.getTime())) return String(d);
  return dateObj.toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
}

// ==========================================
// TABELE GLOBALNE I HISTORIA LOKALNA
// ==========================================
function sortTableBy(pluralType, key) {
  const current = sortConfig[pluralType];
  if (current.key === key) current.dir = current.dir === 'asc' ? 'desc' : 'asc';
  else { current.key = key; current.dir = 'asc'; }
  renderGlobalTables();
}

function getSortedRecords(pluralType) {
  const cfg = sortConfig[pluralType];
  let list = (state[pluralType] || []).filter(r => r.syncStatus !== 'pending_delete');
  if (pluralType === 'inspections') list = list.filter(r => !isSystemInspectionRecord(r));
  return list.sort((a, b) => {
    let valA = a[cfg.key], valB = b[cfg.key];
    if (cfg.key === 'timestamp') {
      valA = new Date(valA || 0).getTime();
      valB = new Date(valB || 0).getTime();
    } else if (['hiveNum', 'ramkiCzerwiu', 'polkorpus', 'kgCukru', 'ramka', 'ramki', 'kgMiodu'].includes(cfg.key)) {
      const nA = parseFloat(valA), nB = parseFloat(valB);
      if (!isNaN(nA) && !isNaN(nB)) { valA = nA; valB = nB; }
      else { valA = String(valA || '').toLowerCase(); valB = String(valB || '').toLowerCase(); }
    } else {
      valA = String(valA || '').toLowerCase();
      valB = String(valB || '').toLowerCase();
    }
    if (valA < valB) return cfg.dir === 'asc' ? -1 : 1;
    if (valA > valB) return cfg.dir === 'asc' ? 1 : -1;
    return 0;
  });
}

function renderSortableHeader(pluralType, columns) {
  const thead = document.getElementById(`head-${pluralType}`);
  if (!thead) return;
  const cfg = sortConfig[pluralType];
  thead.innerHTML = `<tr>${columns.map(col => {
    if (!col.key) return `<th>${col.label}</th>`;
    const arrow = cfg.key === col.key ? (cfg.dir === 'asc' ? ' ▲' : ' ▼') : ' ↕';
    return `<th class="sortable" onclick="sortTableBy('${pluralType}', '${col.key}')">${col.label}<span style="font-size:0.75rem; color:#d97706;">${arrow}</span></th>`;
  }).join('')}</tr>`;
}

function renderGlobalTables() {
  renderSortableHeader('inspections', [
    { key: 'timestamp', label: 'Data i Czas' }, { key: 'hiveNum', label: 'Ul' },
    { key: 'rodzina', label: 'Rodzina' }, { key: 'matka', label: 'Matka' },
    { key: 'jaja', label: 'Jaja' }, { key: 'ramkiCzerwiu', label: 'Czerw' },
    { key: 'pokarm', label: 'Pokarm' }, { key: 'polkorpus', label: 'Nadstawki' },
    { key: 'dzialania', label: 'Wykonane Działania' }, { key: 'przyszleDzialania', label: 'Plan' },
    { key: null, label: 'Akcje' }
  ]);
  renderSortableHeader('feedings', [
    { key: 'timestamp', label: 'Data i Czas' }, { key: 'hiveNum', label: 'Ul' },
    { key: 'kgCukru', label: 'Ilość (kg)' }, { key: 'uwagi', label: 'Uwagi / Syrop' },
    { key: null, label: 'Akcje' }
  ]);
  renderSortableHeader('harvests', [
    { key: 'timestamp', label: 'Data' }, { key: 'hiveNum', label: 'Ul / Pasieka' },
    { key: 'pozytek', label: 'Pożytek' }, { key: 'ramki', label: 'Ramki' },
    { key: 'kgMiodu', label: 'Miód (kg)' }, { key: 'uwagi', label: 'Uwagi' },
    { key: null, label: 'Akcje' }
  ]);
  renderSortableHeader('treatments', [
    { key: 'timestamp', label: 'Data i Czas' }, { key: 'hiveNum', label: 'Ul' },
    { key: 'preparat', label: 'Preparat / Metoda' }, { key: 'uwagi', label: 'Dawka / Uwagi' },
    { key: null, label: 'Akcje' }
  ]);
  renderSortableHeader('izos', [
    { key: 'timestamp', label: 'Data i Czas' }, { key: 'hiveNum', label: 'Ul' },
    { key: 'izoType', label: 'Operacja (IZO)' }, { key: 'ramka', label: 'Po ramce' },
    { key: 'kiedyLeczyc', label: 'Kiedy Leczyć' }, { key: null, label: 'Akcje' }
  ]);

  const tbodyInsp = document.getElementById('sheet-tbody');
  if (tbodyInsp) tbodyInsp.innerHTML = getSortedRecords('inspections').map(r => `
    <tr>
      <td>${fd(r.timestamp)} ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
      <td><b>Ul ${r.hiveNum}</b></td><td>${r.rodzina || ''}</td><td>${r.matka || ''}</td>
      <td>${r.jaja || ''}</td><td>${r.ramkiCzerwiu || '0'}</td><td>${r.pokarm || ''}</td>
      <td>${r.polkorpus || '0'}</td><td>${r.dzialania || ''}</td>
      <td>${cleanTodoText(r.przyszleDzialania) || ''} ${isTodoDone(r) && cleanTodoText(r.przyszleDzialania) ? '✅' : ''}</td>
      <td>
        <button type="button" onclick="editRecord('${r.id}', 'inspection')" class="btn-small">✏️</button>
        <button type="button" onclick="deleteRecord('${r.id}', 'inspection')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button>
      </td>
    </tr>`).join('');

  const tbodyFeed = document.getElementById('feedings-tbody');
  if (tbodyFeed) tbodyFeed.innerHTML = getSortedRecords('feedings').map(r => `
    <tr>
      <td>${fd(r.timestamp)} ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
      <td><b>Ul ${r.hiveNum}</b></td><td><b>${r.kgCukru || '0'} kg</b></td><td>${r.uwagi || ''}</td>
      <td>
        <button type="button" onclick="editRecord('${r.id}', 'feeding')" class="btn-small">✏️</button>
        <button type="button" onclick="deleteRecord('${r.id}', 'feeding')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button>
      </td>
    </tr>`).join('');

  const tbodyHarv = document.getElementById('harvests-tbody');
  if (tbodyHarv) {
    const harvList = getSortedRecords('harvests');
    tbodyHarv.innerHTML = harvList.length === 0
      ? '<tr><td colspan="7" style="text-align:center; color:#6b7280; font-style:italic;">Brak zapisanych miodobrań.</td></tr>'
      : harvList.map(r => `
      <tr>
        <td>${fd(r.timestamp)} ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
        <td><b>${formatHarvestScope(r.hiveNum)}</b></td>
        <td>${r.pozytek || ''}</td>
        <td>${r.ramki || '0'}</td>
        <td><b>${r.kgMiodu || '0'} kg</b></td>
        <td>${r.uwagi || ''}</td>
        <td>
          <button type="button" onclick="editRecord('${r.id}', 'harvest')" class="btn-small">✏️</button>
          <button type="button" onclick="deleteRecord('${r.id}', 'harvest')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button>
        </td>
      </tr>`).join('');
  }

  const tbodyTreat = document.getElementById('treatments-tbody');
  if (tbodyTreat) tbodyTreat.innerHTML = getSortedRecords('treatments').map(r => `
    <tr>
      <td>${fd(r.timestamp)} ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
      <td><b>Ul ${r.hiveNum}</b></td><td><b>${r.preparat || ''}</b></td><td>${r.uwagi || ''}</td>
      <td>
        <button type="button" onclick="editRecord('${r.id}', 'treatment')" class="btn-small">✏️</button>
        <button type="button" onclick="deleteRecord('${r.id}', 'treatment')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button>
      </td>
    </tr>`).join('');

  const tbodyIzo = document.getElementById('izos-tbody');
  if (tbodyIzo) tbodyIzo.innerHTML = getSortedRecords('izos').map(r => `
    <tr>
      <td>${fd(r.timestamp)} ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
      <td><b>Ul ${r.hiveNum}</b></td><td><b>${r.izoType || ''}</b></td><td>Ramka: ${r.ramka || ''}</td>
      <td style="color:#dc2626; font-weight:bold;">${formatToPLDate(r.kiedyLeczyc) || ''}</td>
      <td>
        <button type="button" onclick="editRecord('${r.id}', 'izo')" class="btn-small">✏️</button>
        <button type="button" onclick="deleteRecord('${r.id}', 'izo')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button>
      </td>
    </tr>`).join('');
}

function renderLocalHistory(type, hiveNum) {
  const container = document.getElementById(`local-${type}-history`);
  if (!container) return;
  let data = (state[type + 's'] || [])
    .filter(d => String(d.hiveNum) === String(hiveNum) && d.syncStatus !== 'pending_delete' && !(type === 'inspection' && isSystemInspectionRecord(d)))
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  if (data.length === 0) {
    container.innerHTML = `<p style="padding:10px; color:#6b7280; font-style:italic;">Brak wcześniejszych wpisów dla Ula ${hiveNum}.</p>`;
    return;
  }

  if (type === 'inspection') {
    container.innerHTML = `<div class="table-scroll-container"><table class="data-table"><thead><tr><th>Data</th><th>Rodzina</th><th>Matka</th><th>Jaja</th><th>Czerw</th><th>Pokarm</th><th>Nadstawki</th><th>Działania</th><th>Plan</th><th>Akcje</th></tr></thead><tbody>${data.map(r => `
      <tr>
        <td><b>${fd(r.timestamp)}</b> ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
        <td>${r.rodzina || '-'}</td><td>${r.matka || '-'}</td><td>${r.jaja || '-'}</td>
        <td><b>${r.ramkiCzerwiu || '0'}</b></td><td>${r.pokarm || '-'}</td><td>${r.polkorpus || '0'}</td>
        <td>${r.dzialania || '-'}</td><td>${cleanTodoText(r.przyszleDzialania) || '-'} ${isTodoDone(r) && cleanTodoText(r.przyszleDzialania) ? '✅' : ''}</td>
        <td><button type="button" onclick="editRecord('${r.id}', 'inspection')" class="btn-small">✏️</button> <button type="button" onclick="deleteRecord('${r.id}', 'inspection', '${hiveNum}')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  } else if (type === 'feeding') {
    container.innerHTML = `<div class="table-scroll-container"><table class="data-table"><thead><tr><th>Data</th><th>Ul</th><th>Ilość (kg)</th><th>Uwagi</th><th>Akcje</th></tr></thead><tbody>${data.map(r => `
      <tr>
        <td><b>${fd(r.timestamp)}</b> ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
        <td>Ul ${r.hiveNum}</td><td><b>${r.kgCukru || '0'} kg</b></td><td>${r.uwagi || '-'}</td>
        <td><button type="button" onclick="editRecord('${r.id}', 'feeding')" class="btn-small">✏️</button> <button type="button" onclick="deleteRecord('${r.id}', 'feeding', '${hiveNum}')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  } else if (type === 'treatment') {
    container.innerHTML = `<div class="table-scroll-container"><table class="data-table"><thead><tr><th>Data</th><th>Ul</th><th>Preparat</th><th>Uwagi</th><th>Akcje</th></tr></thead><tbody>${data.map(r => `
      <tr>
        <td><b>${fd(r.timestamp)}</b> ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
        <td>Ul ${r.hiveNum}</td><td><b>${r.preparat || '-'}</b></td><td>${r.uwagi || '-'}</td>
        <td><button type="button" onclick="editRecord('${r.id}', 'treatment')" class="btn-small">✏️</button> <button type="button" onclick="deleteRecord('${r.id}', 'treatment', '${hiveNum}')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  } else if (type === 'izo') {
    container.innerHTML = `<div class="table-scroll-container"><table class="data-table"><thead><tr><th>Data</th><th>Ul</th><th>Operacja</th><th>Po ramce</th><th>Kiedy leczyć</th><th>Akcje</th></tr></thead><tbody>${data.map(r => `
      <tr>
        <td><b>${fd(r.timestamp)}</b> ${r.syncStatus === 'pending_save' ? '🟠' : ''}</td>
        <td>Ul ${r.hiveNum}</td><td><b>${r.izoType || '-'}</b></td><td>Ramka ${r.ramka || '-'}</td>
        <td style="color:#dc2626; font-weight:bold;">${formatToPLDate(r.kiedyLeczyc) || '-'}</td>
        <td><button type="button" onclick="editRecord('${r.id}', 'izo')" class="btn-small">✏️</button> <button type="button" onclick="deleteRecord('${r.id}', 'izo', '${hiveNum}')" class="btn-small" style="background:#dc2626; color:white;">🗑️</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }
}

function showToast(msg, type = 'info') {
  let toastContainer = document.getElementById('toast-container');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerText = msg;
  toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 400);
  }, 3000);
}
