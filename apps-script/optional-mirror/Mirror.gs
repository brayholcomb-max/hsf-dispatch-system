/**
 * HSF OPERATIONS BACKUP — the readable mirror.
 *
 * Pulls a safe export from HSF every 30 minutes and rewrites four tabs in a
 * Google Sheet you own. Purely a backup view: nothing here is read back, and it
 * never touches the raw order sheets.
 *
 * IF THE REFRESH FAILS the old data stays exactly where it is and the header
 * says how stale it is. A blank tab would be worse than an old one.
 */

var HSF_MIRROR_ENDPOINT = 'https://sop-20i.pages.dev/api/operator/mirror-export';

/** Create the backup spreadsheet once, then store its id. */
function createBackupSheet() {
  var ss = SpreadsheetApp.create('HSF Operations Backup');
  ['ACTIVE ORDERS', 'COMPLETED ORDERS', 'MONEY / REVENUE', 'REVIEWS / THANK-YOUS', 'SYNC STATUS'].forEach(function (name, i) {
    if (i === 0) ss.getSheets()[0].setName(name);
    else ss.insertSheet(name);
  });
  PropertiesService.getScriptProperties().setProperty('HSF_MIRROR_SHEET_ID', ss.getId());
  Logger.log('Created: ' + ss.getUrl());
  return ss.getUrl();
}

function installMirrorTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'refreshMirror') ScriptApp.deleteTrigger(existing[i]);
  }
  ScriptApp.newTrigger('refreshMirror').timeBased().everyMinutes(30).create();
  Logger.log('Mirror refresh installed: every 30 minutes.');
}

function refreshMirror() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('HSF_MIRROR_SHEET_ID');
  var secret = props.getProperty('HSF_BRIDGE_SECRET');
  if (!sheetId) throw new Error('Run createBackupSheet() first.');
  if (!secret) throw new Error('No bridge secret stored. Run setUpSecret() first.');

  var res = UrlFetchApp.fetch(HSF_MIRROR_ENDPOINT, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + secret },
    muteHttpExceptions: true
  });

  var ss = SpreadsheetApp.openById(sheetId);

  if (res.getResponseCode() !== 200) {
    /* Leave every row alone and mark the whole thing stale. */
    markStale(ss, 'Refresh failed (' + res.getResponseCode() + ')');
    throw new Error('Mirror refresh failed: ' + res.getResponseCode());
  }

  var data = JSON.parse(res.getContentText());
  var when = data.generated_at;

  writeTab(ss, 'ACTIVE ORDERS', data.tabs.ACTIVE_ORDERS, when);
  writeTab(ss, 'COMPLETED ORDERS', data.tabs.COMPLETED_ORDERS, when);
  writeTab(ss, 'MONEY / REVENUE', data.tabs.MONEY, when);
  if (data.tabs.REVIEWS) writeTab(ss, 'REVIEWS / THANK-YOUS', data.tabs.REVIEWS, when);
  writeTab(ss, 'SYNC STATUS', data.tabs.SYNC_STATUS, when);
  Logger.log('Mirror refreshed at ' + when);
}

function writeTab(ss, name, tab, when) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  sheet.getRange(1, 1).setValue('HSF backup — refreshed ' + when + ' — read only, not the live system');
  sheet.getRange(2, 1, 1, tab.headers.length).setValues([tab.headers]).setFontWeight('bold');
  if (tab.rows.length) {
    sheet.getRange(3, 1, tab.rows.length, tab.headers.length).setValues(tab.rows);
  }
  sheet.setFrozenRows(2);
}

function markStale(ss, why) {
  ss.getSheets().forEach(function (sheet) {
    var cell = sheet.getRange(1, 1);
    var current = String(cell.getValue() || '');
    cell.setValue('STALE — LAST UPDATED ' + current.replace(/^.*refreshed /, '').replace(/ —.*$/, '') +
      ' — ' + why);
  });
}
