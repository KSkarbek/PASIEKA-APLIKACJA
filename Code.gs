// PASIEKA v11.0 - ZOPTYMALIZOWANY SKRYPT GOOGLE APPS SCRIPT
// Obsługuje: inspections, feedings, treatments, izos, harvests + LockService + dynamiczne kolumny

const SHEET_NAMES = {
  inspection: 'inspections',
  feeding: 'feedings',
  treatment: 'treatments',
  izo: 'izos',
  harvest: 'harvests'
};

const COLS = {
  inspections: ['id', 'timestamp', 'hiveNum', 'rodzina', 'matka', 'jaja', 'ramkiCzerwiu', 'pokarm', 'polkorpus', 'dzialania', 'przyszleDzialania', 'updatedAt'],
  feedings: ['id', 'timestamp', 'hiveNum', 'kgCukru', 'uwagi', 'updatedAt'],
  treatments: ['id', 'timestamp', 'hiveNum', 'preparat', 'uwagi', 'updatedAt'],
  izos: ['id', 'timestamp', 'hiveNum', 'izoType', 'ramka', 'kiedyLeczyc', 'updatedAt'],
  harvests: ['id', 'timestamp', 'hiveNum', 'pozytek', 'ramki', 'kgMiodu', 'uwagi', 'updatedAt']
};

function resolveSheetName(type, localType) {
  const raw = String(type || localType || '').trim();
  if (!raw) return null;
  if (COLS[raw]) return raw;
  if (SHEET_NAMES[raw]) return SHEET_NAMES[raw];
  if (COLS[raw + 's']) return raw + 's';
  return null;
}

function getOrCreateSheet(ss, sheetName) {
  let sheet = ss.getSheetByName(sheetName);
  const expectedCols = COLS[sheetName];
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(expectedCols);
    return sheet;
  }
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    sheet.appendRow(expectedCols);
  } else {
    const currentHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    const missingCols = expectedCols.filter(c => !currentHeaders.includes(c));
    if (missingCols.length > 0) {
      sheet.getRange(1, lastCol + 1, 1, missingCols.length).setValues([missingCols]);
    }
  }
  return sheet;
}

function doGet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const result = {};

  Object.keys(COLS).forEach(sName => {
    const sheet = getOrCreateSheet(ss, sName);
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) {
      result[sName] = [];
      return;
    }
    const headers = data[0].map(String);
    result[sName] = data.slice(1).map(row => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = row[idx]; });
      return obj;
    }).filter(obj => obj.id !== '' && obj.id !== undefined);
  });

  return respond(result);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const body = JSON.parse(e.postData.contents || '{}');
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // 1. Zapis wsadowy (batch_upsert)
    if (body.action === 'batch_upsert' && Array.isArray(body.changes)) {
      const grouped = {};
      body.changes.forEach(ch => {
        if (!ch || !ch.data || !ch.data.id) return;
        const sName = resolveSheetName(ch.type, ch.localType);
        if (!sName) return;
        if (!grouped[sName]) grouped[sName] = [];
        grouped[sName].push(ch);
      });

      const counts = { upserted: 0, deleted: 0 };
      Object.keys(grouped).forEach(sName => {
        const sheet = getOrCreateSheet(ss, sName);
        const res = processSheetChanges(sheet, grouped[sName]);
        counts.upserted += res.upserted;
        counts.deleted += res.deleted;
      });

      return respond({ status: 'success', message: 'Zaktualizowano wsadowo', counts });
    }

    // 2. Pojedyncze usunięcie
    if (body.action === 'delete') {
      const sName = resolveSheetName(body.type, body.localType);
      if (sName && body.id) {
        const sheet = getOrCreateSheet(ss, sName);
        processSheetChanges(sheet, [{ deleted: true, data: { id: body.id } }]);
      }
      return respond({ status: 'success', message: 'Usunięto' });
    }

    // 3. Pojedynczy zapis
    const sName = resolveSheetName(body.type, body.localType);
    if (!sName || !body.id) {
      return respond({ status: 'error', message: 'Nieznany typ lub brak ID' });
    }
    const sheet = getOrCreateSheet(ss, sName);
    processSheetChanges(sheet, [{ deleted: false, data: body }]);
    return respond({ status: 'success', message: 'Zapisano' });

  } catch (error) {
    return respond({ status: 'error', message: error.toString() });
  } finally {
    lock.releaseLock();
  }
}

function processSheetChanges(sheet, changes) {
  let values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const idColIndex = Math.max(0, headers.indexOf('id'));
  let upserted = 0;
  let deleted = 0;

  const idToRow = new Map();
  for (let i = 1; i < values.length; i++) {
    const idVal = String(values[i][idColIndex]).trim();
    if (idVal) idToRow.set(idVal, i + 1);
  }

  const rowsToDelete = [];
  const rowsToAppend = [];

  changes.forEach(ch => {
    const idStr = String(ch.data.id).trim();
    if (ch.deleted) {
      if (idToRow.has(idStr)) {
        rowsToDelete.push(idToRow.get(idStr));
        idToRow.delete(idStr);
        deleted++;
      }
    } else {
      const rowData = headers.map(h => (ch.data[h] !== undefined && ch.data[h] !== null ? ch.data[h] : ''));
      if (idToRow.has(idStr)) {
        const rowNum = idToRow.get(idStr);
        sheet.getRange(rowNum, 1, 1, headers.length).setValues([rowData]);
      } else {
        rowsToAppend.push(rowData);
      }
      upserted++;
    }
  });

  if (rowsToAppend.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, headers.length).setValues(rowsToAppend);
  }

  if (rowsToDelete.length > 0) {
    rowsToDelete.sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
  }

  return { upserted, deleted };
}

function respond(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
