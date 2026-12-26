/**
 * 팀 매니저 사이트 — 구글 시트 연결용 Apps Script (FC 꼬레아 · ARVO FC 공용)
 *
 * 하는 일
 *  - 사이트가 시트 데이터를 읽고(load) 저장할 수 있게 웹 앱 주소를 열어 줌
 *    (보통은 바뀐 줄·칸만 고치는 부분 저장(patch), 가져오기처럼 큰 변경은 전체 저장(save))
 *  - 보기는 링크만 있으면 누구나, 수정은 운영진 코드(EDIT_KEY)가 있어야 함
 *    (보기에도 코드를 걸고 싶으면 스크립트 속성에 VIEW_KEY를 추가)
 *  - 경기 단체사진은 구글 드라이브의 '<시트 이름> 단체사진' 폴더에 저장 (올리기·지우기는 운영진 코드가 있어야 함)
 *  - 시트를 직접 고치면 버전(rev)이 올라가서, 사이트가 오래된 데이터로 덮어쓰지 못하게 막음
 *
 * 설치 순서 요약:
 *  1) 시트에서 확장 프로그램 → Apps Script → 이 파일 내용을 붙여넣고 저장
 *  2) 함수 목록에서 setup 실행 (처음에 권한 승인) → 실행 로그에 운영진 코드가 나옴
 *  3) 배포 → 새 배포 → 웹 앱, 실행 사용자: 나, 액세스 권한: 모든 사용자 → 나온 /exec 주소를 config.js에 넣기
 *  코드를 고친 뒤에는 배포 관리 → 수정(연필) → 새 버전으로 다시 배포해야 반영돼요.
 */

const TAB = { players: '선수', matches: '경기', att: '출석', lineups: '스쿼드', teams: '상대팀', meta: '설정' };

const B4 = ['LB', 'LCB', 'RCB', 'RB', 'GK'], B3 = ['LCB', 'CB', 'RCB', 'GK'];
const FORMS = {
  '4231': { name: '4-2-3-1', keys: ['ST', 'LW', 'RW', 'CAM', 'LDM', 'RDM'].concat(B4) },
  '433': { name: '4-3-3', keys: ['ST', 'LW', 'RW', 'LCM', 'RCM', 'CDM'].concat(B4) },
  '442': { name: '4-4-2', keys: ['LS', 'RS', 'LM', 'LCM', 'RCM', 'RM'].concat(B4) },
  '4411': { name: '4-4-1-1', keys: ['ST', 'SS', 'LM', 'LCM', 'RCM', 'RM'].concat(B4) },
  '4141': { name: '4-1-4-1', keys: ['ST', 'LM', 'LCM', 'RCM', 'RM', 'CDM'].concat(B4) },
  '4312': { name: '4-3-1-2', keys: ['LS', 'RS', 'CAM', 'LCM', 'RCM', 'CDM'].concat(B4) },
  '343': { name: '3-4-3', keys: ['ST', 'LW', 'RW', 'LWB', 'LCM', 'RCM', 'RWB'].concat(B3) },
  '352': { name: '3-5-2', keys: ['LS', 'RS', 'LWB', 'LCM', 'RCM', 'RWB', 'CDM'].concat(B3) },
  '3412': { name: '3-4-1-2', keys: ['LS', 'RS', 'CAM', 'LWB', 'LCM', 'RCM', 'RWB'].concat(B3) },
  '532': { name: '5-3-2', keys: ['LS', 'RS', 'LCM', 'CM', 'RCM', 'LWB', 'LCB', 'CB', 'RCB', 'RWB', 'GK'] }
};
// 예전에 다른 이름으로 저장한 자리 (4-2-3-1의 두 명은 예전엔 LCM·RCM이었음)
const SLOT_ALIAS = { '4231': { LCM: 'LDM', RCM: 'RDM' } };
function slotKey_(f, k) { return (SLOT_ALIAS[f] && SLOT_ALIAS[f][k]) || k; }
// 선수 포지션 코드. 예전 시트의 '공격/미드/수비/키퍼'도 읽을 수 있게 맞춰 둠
const POS_CODES = ['ST', 'LW', 'RW', 'CAM', 'LM', 'RM', 'CM', 'CDM', 'LB', 'CB', 'RB', 'GK'];
const OLD_POS = { '공격': 'ST', '미드': 'CM', '수비': 'CB', '키퍼': 'GK', '골키퍼': 'GK', FW: 'ST', MF: 'CM', DF: 'CB' };
const TYPE_KO = { member: '회원', merc: '용병' };

/* ------------------------------------------------------------------ 웹 앱 */

function doGet() {
  return json_({ ok: true, msg: '팀 매니저 API가 동작 중이에요.' });
}

function doPost(e) {
  let p = {};
  try {
    p = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_json' });
  }
  const props = PropertiesService.getScriptProperties();
  const VIEW = props.getProperty('VIEW_KEY') || '';
  const EDIT = props.getProperty('EDIT_KEY') || '';
  const key = String(p.key || '');
  const canEdit = EDIT !== '' && key === EDIT;
  const canView = canEdit || VIEW === '' || key === VIEW;

  try {
    if (p.action === 'load') {
      if (!canView) return json_({ ok: false, error: 'auth' });
      return json_({ ok: true, canEdit: canEdit, rev: getRev_(), state: canEdit ? readState_() : forGuest_(readState_()), photos: photoIndex_(), ver: 3 });   // ver 2: 출생연도 열을 앎, 3: 임시 스쿼드(temp)를 앎
    }
    if (p.action === 'temp') return json_(tempAction_(p));   // 임시 스쿼드는 코드 없이 보고 고침
    if (p.action === 'photo') {
      if (!canView) return json_({ ok: false, error: 'auth' });
      return json_(photoAction_(p, canEdit));
    }
    if (p.action === 'videos') {
      if (!canView) return json_({ ok: false, error: 'auth' });
      return json_(videosAction_(p, canEdit));
    }
    if (p.action === 'save') {
      if (!canEdit) return json_({ ok: false, error: 'auth' });
      const lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try {
        const rev = getRev_();
        if (String(p.rev) !== String(rev)) {
          return json_({ ok: false, error: 'conflict', canEdit: true, rev: rev, state: readState_() });
        }
        writeState_(p.state);
        return json_({ ok: true, rev: setRev_(rev + 1) });
      } finally {
        lock.releaseLock();
      }
    }
    if (p.action === 'patch') {
      if (!canEdit) return json_({ ok: false, error: 'auth' });
      if (!Array.isArray(p.ops)) return json_({ ok: false, error: 'bad_ops' });
      const lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try {
        const rev = getRev_();
        applyOps_(p.ops);
        const nrev = setRev_(rev + 1);
        // 그사이 다른 곳(다른 운영진·시트 직접 수정)에서 바뀐 게 있으면 최신 전체 데이터를 같이 보냄
        if (String(p.rev) !== String(rev)) return json_({ ok: true, rev: nrev, state: readState_() });
        return json_({ ok: true, rev: nrev });
      } finally {
        lock.releaseLock();
      }
    }
    return json_({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** 시트를 사람이 직접 고치면 버전을 올림 (스크립트가 쓴 변경에는 실행되지 않음) */
function onEdit(e) {
  try {
    const name = e.range.getSheet().getName();
    if (name === TAB.meta) return;
    if (Object.keys(TAB).map(function (k) { return TAB[k]; }).indexOf(name) < 0) return;
    setRev_(getRev_() + 1);
  } catch (err) {}
}

/** 처음 한 번 실행: 탭 만들기 + 운영진 코드 만들기 */
function setup() {
  Object.keys(TAB).forEach(function (k) { sheet_(TAB[k]); });
  const m = getMeta_();
  if (!('rev' in m)) setMeta_('rev', 0);
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('EDIT_KEY')) props.setProperty('EDIT_KEY', 'admin' + randomCode_(8));
  Logger.log('운영진 코드(수정): ' + props.getProperty('EDIT_KEY'));
  Logger.log(props.getProperty('VIEW_KEY') ? '보기 코드: ' + props.getProperty('VIEW_KEY') : '보기는 코드 없이 링크만 있으면 돼요.');
  Logger.log('코드를 바꾸려면 프로젝트 설정 → 스크립트 속성에서 EDIT_KEY 값을 고치세요. 보기에도 코드를 걸려면 VIEW_KEY를 추가하세요.');
}

/** 설치 확인용: 시트를 읽어서 요약을 로그로 보여 줌 */
function testRead() {
  const s = readState_();
  Logger.log('선수 %s명, 경기 %s개, 출석 날짜 %s개, 스쿼드 있는 경기 %s개',
    s.players.length, s.matches.length, Object.keys(s.att).length,
    s.matches.filter(function (m) { return m.lineup; }).length);
}

/* ------------------------------------------------------------------ 경기 영상 (유튜브 채널) */
// 사이트 '영상' 탭의 '새 영상 확인' 버튼을 누르면(영상 탭을 열 때도 한 시간에 한 번) 채널 피드를 읽어서
// '영상' 탭에 새 영상을 위에 더함. 피드에는 최근 15개만 나오니 영상을 올린 뒤 버튼을 눌러 주면 빠짐없이 쌓여요.
// '영상' 탭에서 제목을 직접 고치면(날짜 오타 등) 사이트는 고친 제목으로 경기와 맞춰요.
// 처음 쓸 때는 함수 목록에서 authorizeVideos를 한 번 실행해서 유튜브 읽기 권한을 승인해 주세요.
const VIDEO_TAB = '영상';
const VIDEO_HEAD = ['영상ID', '제목', '올린 시각'];

// 코드 없이 보는 사람에게는 상대팀 연락처를 보내지 않음
function forGuest_(s) {
  Object.keys((s && s.teams) || {}).forEach(function (n) { s.teams[n].phone = ''; });
  return s;
}
/** 임시 스쿼드 메이커: '상대팀' 탭의 (임시 스쿼드) 줄 메모 칸 하나만 읽고 씀. 링크를 아는 사람은 누구나 쓸 수 있어서 이 줄 말고는 아무것도 건드리지 않음.
 *  memo가 없으면 읽기만. was는 마지막으로 받은 내용이고, 그사이 바뀌었으면 conflict와 지금 내용을 돌려줌 */
const TEMP_ROW = '(임시 스쿼드)', TEMP_MAX = 20000;
function tempAction_(p) {
  const read = function () {
    const sh = sheet_(TAB.teams), r = keyRows_(sh)[TEMP_ROW];
    return r ? str_(sh.getRange(r, HEAD.teams.indexOf('메모') + 1, 1, 1).getDisplayValues()[0][0]) : '';
  };
  if (p.memo == null) return { ok: true, t: read() };
  const txt = String(p.memo);
  if (txt.length > TEMP_MAX) return { ok: false, error: 'too_long' };
  let o = null;
  try { o = JSON.parse(txt); } catch (err) {}
  if (!o || !Array.isArray(o.players) || o.players.length > 60 || !o.draft || typeof o.draft !== 'object') return { ok: false, error: 'bad_temp' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const cur = read();
    if (cur !== str_(p.was)) return { ok: false, error: 'conflict', t: cur };
    const out = JSON.stringify({ v: 1, players: o.players, draft: o.draft });
    patchRows_(TAB.teams, 'teams', [{ key: TEMP_ROW, row: teamRow_(TEMP_ROW, { memo: out }) }]);
    SpreadsheetApp.flush();
    return { ok: true, t: out };
  } finally {
    lock.releaseLock();
  }
}

function videosAction_(p, canEdit) {
  const res = { ok: true };
  if (p.refresh) {
    const ch = String(p.channel || '');
    if (!/^UC[\w-]{22}$/.test(ch)) return { ok: false, error: 'bad_channel' };
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const m = getMeta_();
      // 처음 확인한 채널만 받음 (다른 채널로 바꾸는 건 운영진 코드가 있을 때만)
      if (m.yt_channel && m.yt_channel !== ch && !canEdit) return { ok: false, error: 'channel_mismatch' };
      const now = Date.now(), last = Date.parse(m.yt_checked || '') || 0;
      const gap = p.refresh === 'now' ? 20 * 1000 : 60 * 60 * 1000;   // 버튼은 20초, 자동 확인은 한 시간에 한 번
      if (now - last >= gap) {
        try {
          res.added = fetchVideos_(ch);
          if (m.yt_channel !== ch) setMeta_('yt_channel', ch);
          m.yt_checked = new Date(now).toISOString();
          setMeta_('yt_checked', m.yt_checked);
        } catch (err) {
          res.fetchError = String((err && err.message) || err);
        }
      } else {
        res.skipped = true;
      }
      res.checked = m.yt_checked || '';
    } finally {
      lock.releaseLock();
    }
  } else {
    res.checked = getMeta_().yt_checked || '';
  }
  res.videos = readVideos_();
  return res;
}

function fetchVideos_(ch) {
  const r = UrlFetchApp.fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(ch), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('유튜브 응답 ' + r.getResponseCode());
  const root = XmlService.parse(r.getContentText()).getRootElement();
  const atom = XmlService.getNamespace('http://www.w3.org/2005/Atom');
  const yt = XmlService.getNamespace('yt', 'http://www.youtube.com/xml/schemas/2015');
  const have = {};
  readVideos_().forEach(function (v) { have[v.id] = 1; });
  const rows = [];
  root.getChildren('entry', atom).forEach(function (e) {
    const id = String(e.getChildText('videoId', yt) || '').trim();
    if (!id || have[id]) return;
    have[id] = 1;
    rows.push([id, String(e.getChildText('title', atom) || '').trim(), String(e.getChildText('published', atom) || '').trim()]);
  });
  if (!rows.length) return 0;
  rows.sort(function (a, b) { return a[2] < b[2] ? 1 : a[2] > b[2] ? -1 : 0; });   // 최신이 위로
  const sh = videoSheet_();
  sh.insertRowsAfter(1, rows.length);
  sh.getRange(2, 1, rows.length, 3).setNumberFormat('@').setValues(rows);
  return rows.length;
}

function videoSheet_() {
  const sh = sheet_(VIDEO_TAB);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, VIDEO_HEAD.length).setValues([VIDEO_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function readVideos_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(VIDEO_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getDisplayValues()
    .filter(function (r) { return String(r[0]).trim() !== ''; })
    .map(function (r) { return { id: String(r[0]).trim(), t: String(r[1]).trim(), p: String(r[2]).trim() }; });
}

/** 영상 기능을 처음 쓸 때 한 번 실행: 유튜브 읽기 권한 승인 + 연결 확인 */
function authorizeVideos() {
  const r = UrlFetchApp.fetch('https://www.youtube.com/feeds/videos.xml?channel_id=UCvEGqI2lj6TGLcyIFcg-tyw', { muteHttpExceptions: true });
  Logger.log('유튜브 읽기 확인: 응답 ' + r.getResponseCode() + ' (200이면 정상)');
}

/* ------------------------------------------------------------------ 경기 단체사진 (구글 드라이브) */
// 운영진이 사이트에서 올린 사진을 드라이브 폴더에 저장하고, '사진' 탭에 어느 경기 사진인지 적어 둠.
// 파일은 드라이브에서 비공개로 남고, 사이트가 이 스크립트를 통해서만 읽어 감.
// 처음 쓸 때는 함수 목록에서 authorizePhotos를 한 번 실행해서 드라이브 권한을 승인한 뒤 다시 배포해 주세요.
const PHOTO_TAB = '사진';
const PHOTO_HEAD = ['경기ID', '사진 파일', '사람 분리 파일', '사람 위치', '올린 시각'];

function photoRows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(PHOTO_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues().map(function (r, i) {
    return { row: i + 2, id: String(r[0]).trim(), jpg: String(r[1]).trim(), mask: String(r[2]).trim(), box: String(r[3]).trim(), at: String(r[4]).trim() };
  }).filter(function (r) { return r.id !== ''; });
}

/** 사진이 있는 경기 목록: { 경기ID: 올린 시각 } */
function photoIndex_() {
  const o = {};
  try { photoRows_().forEach(function (r) { if (r.jpg) o[r.id] = r.at || '1'; }); } catch (e) {}
  return o;
}

function photoFolder_() {
  const id = getMeta_()['사진 폴더'];
  if (id) {
    try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {}
  }
  const f = DriveApp.createFolder(SpreadsheetApp.getActive().getName() + ' 단체사진');
  setMeta_('사진 폴더', f.getId());
  return f;
}

function trashFile_(id) {
  if (!id) return;
  try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {}
}

function photoAction_(p, canEdit) {
  const id = String(p.id || '').trim(), op = String(p.op || 'get');
  if (!id || id.length > 80) return { ok: false, error: 'bad_id' };
  if (op === 'get') {
    const r = photoRows_().filter(function (x) { return x.id === id; })[0];
    if (!r || !r.jpg) return { ok: true, photo: null };
    const read = function (f) { return Utilities.base64Encode(DriveApp.getFileById(f).getBlob().getBytes()); };
    let jpg = '', mask = '';
    try { const f = DriveApp.getFileById(r.jpg); if (f.isTrashed()) return { ok: true, photo: null }; } catch (e) {
      if (/권한|permission|authori/i.test(String(e))) throw e;
      return { ok: true, photo: null };     // 드라이브에서 직접 지운 경우
    }
    jpg = read(r.jpg);
    if (r.mask) { try { mask = read(r.mask); } catch (e) {} }
    let box = null;
    try { box = JSON.parse(r.box); } catch (e) {}
    return { ok: true, photo: { jpg: jpg, mask: box ? mask : '', box: box, at: r.at } };
  }
  if (!canEdit) return { ok: false, error: 'auth' };
  if (op !== 'put' && op !== 'del') return { ok: false, error: 'bad_op' };

  let jb = null, mb = null, box = '';
  if (op === 'put') {
    const j = String(p.jpg || ''), k = String(p.mask || '');
    if (!j || j.length > 4000000 || k.length > 1000000) return { ok: false, error: 'photo_size' };
    jb = Utilities.base64Decode(j);
    if ((jb[0] & 255) !== 255 || (jb[1] & 255) !== 216) return { ok: false, error: 'photo_type' };   // JPEG만
    if (k && Array.isArray(p.box) && p.box.length === 4 && p.box.every(function (v) { return typeof v === 'number' && isFinite(v); })) {
      mb = Utilities.base64Decode(k);
      if ((mb[0] & 255) !== 255 || (mb[1] & 255) !== 216) mb = null; else box = JSON.stringify(p.box);
    }
    if (readState_().matches.every(function (m) { return String(m.id) !== id; })) return { ok: false, error: 'no_match' };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const old = photoRows_().filter(function (x) { return x.id === id; });
    const sh = sheet_(PHOTO_TAB);
    if (op === 'put') {
      const name = (String(p.name || '').replace(/[\\\/:*?"<>|\r\n]/g, ' ').trim() || id).slice(0, 80);
      const dir = photoFolder_();
      const f = dir.createFile(Utilities.newBlob(jb, 'image/jpeg', name + '.jpg'));
      const g = mb ? dir.createFile(Utilities.newBlob(mb, 'image/jpeg', name + ' (사람 분리).jpg')) : null;
      const row = [id, f.getId(), g ? g.getId() : '', box, new Date().toISOString()];
      if (sh.getLastRow() === 0) {
        sh.getRange(1, 1, 1, PHOTO_HEAD.length).setValues([PHOTO_HEAD]).setFontWeight('bold');
        sh.setFrozenRows(1);
      }
      if (old.length) sh.getRange(old[0].row, 1, 1, 5).setNumberFormat('@').setValues([row]);
      else { sh.insertRowsAfter(1, 1); sh.getRange(2, 1, 1, 5).setNumberFormat('@').setValues([row]); }
    } else {
      old.slice().sort(function (a, b) { return b.row - a.row; }).forEach(function (r) { sh.deleteRow(r.row); });
    }
    // 바뀐 예전 파일은 드라이브 휴지통으로 (잘못 지웠으면 거기서 되살릴 수 있음)
    old.forEach(function (r) { trashFile_(r.jpg); trashFile_(r.mask); });
    return { ok: true, photos: photoIndex_() };
  } finally {
    lock.releaseLock();
  }
}

/** 단체사진 기능을 처음 쓸 때 한 번 실행: 드라이브 권한 승인 + 폴더 만들기 */
function authorizePhotos() {
  const f = photoFolder_();
  Logger.log('준비됐어요. 사진은 드라이브의 "' + f.getName() + '" 폴더에 저장돼요. 이제 배포 관리에서 새 버전으로 다시 배포해 주세요.');
}

function randomCode_(n) {
  const c = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += c.charAt(Math.floor(Math.random() * c.length));
  return s;
}

/* ------------------------------------------------------------------ 시트 입출력 */

function sheet_(name) {
  const ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function getMeta_() {
  const v = sheet_(TAB.meta).getDataRange().getDisplayValues();
  const m = {};
  v.forEach(function (r) { if (String(r[0]).trim() !== '') m[String(r[0]).trim()] = r[1]; });
  return m;
}

function setMeta_(k, val) {
  const sh = sheet_(TAB.meta);
  const v = sh.getDataRange().getValues();
  for (let i = 0; i < v.length; i++) {
    if (String(v[i][0]).trim() === k) {
      sh.getRange(i + 1, 2).setNumberFormat('@').setValue(val);
      return;
    }
  }
  if (sh.getLastRow() === 0) sh.appendRow(['항목', '값']);
  sh.appendRow([k, '']);
  sh.getRange(sh.getLastRow(), 2).setNumberFormat('@').setValue(val);
}

function getRev_() {
  return Number(getMeta_().rev) || 0;
}

function setRev_(n) {
  setMeta_('rev', String(n));
  // 저장 시각 기록은 실패해도 저장 자체는 성공으로 처리 (시트 시간대가 비어 있으면 서울 시간으로)
  try {
    let tz = '';
    try { tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone(); } catch (e) {}
    if (!tz) tz = Session.getScriptTimeZone() || 'Asia/Seoul';
    setMeta_('마지막 저장', Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'));
  } catch (e) {}
  return n;
}

function readState_() {
  const ss = SpreadsheetApp.getActive();
  const t = {};
  Object.keys(TAB).forEach(function (k) {
    const sh = ss.getSheetByName(TAB[k]);
    // 화면에 보이는 값 그대로 읽음 (날짜·시간이 자동 변환돼 있어도 아래에서 다시 맞춤)
    t[k] = sh && sh.getLastRow() > 0 ? sh.getDataRange().getDisplayValues() : [];
  });
  return tablesToState(t);
}

function writeState_(st) {
  if (!st || st.v !== 1 || !Array.isArray(st.players) || !Array.isArray(st.matches)) throw new Error('잘못된 데이터');
  const t = stateToTables(st);
  // 포지션 칸: 예전 드롭다운(공격/미드/수비/키퍼)을 지우고 포지션 코드 목록으로 바꿈
  const ps = sheet_(TAB.players);
  ps.getRange(1, 3, ps.getMaxRows(), 1).clearDataValidations();
  writeTable_(TAB.players, t.players, TEXT_COLS.players);
  ps.getRange(2, 3, Math.max(ps.getMaxRows() - 1, 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(POS_CODES, true).setAllowInvalid(true).build());
  writeTable_(TAB.matches, t.matches, TEXT_COLS.matches);
  writeTable_(TAB.att, t.att, 'header');
  // 포메이션 칸(5열)은 '4-3-3'이 날짜로 바뀌지 않게 텍스트로
  writeTable_(TAB.lineups, t.lineups, TEXT_COLS.lineups);
  writeTable_(TAB.teams, t.teams, TEXT_COLS.teams);
  setMeta_('draft', t.draft);
}

/** 표 하나를 통째로 다시 씀. 서식(색, 너비)은 그대로 두고 값만 바꿈 */
function writeTable_(name, values, textCols) {
  const sh = sheet_(name);
  const w = Math.max.apply(null, values.map(function (r) { return r.length; }).concat([1]));
  const rows = values.map(function (r) { const x = r.slice(); while (x.length < w) x.push(''); return x; });
  const lr = sh.getLastRow(), lc = sh.getLastColumn();
  if (lr > 0 && lc > 0) sh.getRange(1, 1, lr, lc).clearContent();
  if (sh.getMaxColumns() < w) sh.insertColumnsAfter(sh.getMaxColumns(), w - sh.getMaxColumns());
  // 날짜·시간 칸이 날짜형으로 자동 변환되지 않도록 일반 텍스트 서식
  if (textCols === 'header') {
    sh.getRange(1, 1, 1, w).setNumberFormat('@');
  } else {
    if (sh.getMaxRows() < rows.length + 300) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 300 - sh.getMaxRows());
    textCols.forEach(function (c) { sh.getRange(1, c, rows.length + 300, 1).setNumberFormat('@'); });
  }
  sh.getRange(1, 1, rows.length, w).setValues(rows);
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, w).setFontWeight('bold');
}

/* ------------------------------------------------------------------ 부분 저장 (바뀐 줄·칸만 고침)
 * ops: [{t:'player', name, p|del}, {t:'match', id, m|del}, {t:'team', name, x|del},
 *       {t:'att', d, n, v}, {t:'attDate', d, del?}, {t:'draft', v}]
 * 같은 줄을 여러 사람이 동시에 고치면 나중에 저장한 쪽이 남음 */
function applyOps_(ops) {
  const by = function (t) { return ops.filter(function (o) { return o && o.t === t; }); };
  const pl = by('player'), ma = by('match'), te = by('team');
  if (pl.length) patchRows_(TAB.players, 'players', pl.map(function (o) { return { key: o.name, del: !!o.del, row: o.del ? null : playerRow_(o.p) }; }));
  if (ma.length) {
    patchRows_(TAB.matches, 'matches', ma.map(function (o) { return { key: o.id, del: !!o.del, row: o.del ? null : matchRow_(o.m) }; }));
    // 스쿼드는 그 경기 줄을 지우고 새로 씀
    replaceLineups_(ma.map(function (o) { return o.id; }), ma.filter(function (o) { return !o.del; }).map(function (o) { return lineupRows_(o.m); }));
  }
  if (te.length) patchRows_(TAB.teams, 'teams', te.map(function (o) { return { key: o.name, del: !!o.del, row: o.del ? null : teamRow_(o.name, o.x) }; }));
  const at = by('att'), ad = by('attDate');
  if (at.length || ad.length) patchAtt_(at, ad);
  by('draft').forEach(function (o) { setMeta_('draft', JSON.stringify(o.v == null ? null : o.v)); });
}

function ensureHead_(sh, head) {
  // 빈 탭이거나 머리글이 모자라면(예: 예전 시트에 '등번호' 열이 없음) 머리글을 채움
  if (sh.getLastRow() === 0 || sh.getLastColumn() < head.length) {
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, head.length).setFontWeight('bold');
  }
}

function keyRows_(sh) {
  const map = {}, lr = sh.getLastRow();
  if (lr < 2) return map;
  sh.getRange(2, 1, lr - 1, 1).getDisplayValues().forEach(function (r, i) {
    const k = str_(r[0]);
    if (k && !(k in map)) map[k] = i + 2;
  });
  return map;
}

/** 시트는 '고정되지 않은 줄을 전부 지우기'를 막아서, 지우기 전에 빈 줄을 넉넉히 둠 */
function spareRows_(sh) {
  if (sh.getMaxRows() < sh.getLastRow() + 20) sh.insertRowsAfter(sh.getMaxRows(), sh.getLastRow() + 20 - sh.getMaxRows());
}

function writeRow_(sh, r, row, textCols) {
  textCols.forEach(function (c) { if (c <= row.length) sh.getRange(r, c).setNumberFormat('@'); });
  sh.getRange(r, 1, 1, row.length).setValues([row]);
}

function patchRows_(name, kind, items) {
  const sh = sheet_(name);
  ensureHead_(sh, HEAD[kind]);
  const at = keyRows_(sh), dels = [];
  let next = sh.getLastRow() + 1;
  items.forEach(function (it) {
    const r = at[it.key];
    if (it.del) { if (r) dels.push(r); return; }
    if (r) writeRow_(sh, r, it.row, TEXT_COLS[kind]);
    else { writeRow_(sh, next, it.row, TEXT_COLS[kind]); at[it.key] = next; next++; }
  });
  if (dels.length) spareRows_(sh);
  dels.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
}

function replaceLineups_(ids, rowsList) {
  const sh = sheet_(TAB.lineups);
  ensureHead_(sh, HEAD.lineups);
  const want = {}, lr = sh.getLastRow();
  ids.forEach(function (id) { want[id] = 1; });
  if (lr >= 2) {
    spareRows_(sh);
    const col = sh.getRange(2, 1, lr - 1, 1).getDisplayValues();
    // 연속된 줄은 한 번에 지움 (아래쪽부터)
    let i = col.length - 1;
    while (i >= 0) {
      if (want[str_(col[i][0])]) {
        let j = i;
        while (j - 1 >= 0 && want[str_(col[j - 1][0])]) j--;
        sh.deleteRows(j + 2, i - j + 1);
        i = j - 1;
      } else i--;
    }
  }
  const rows = [].concat.apply([], rowsList);
  if (!rows.length) return;
  const start = sh.getLastRow() + 1;
  TEXT_COLS.lineups.forEach(function (c) { sh.getRange(start, c, rows.length, 1).setNumberFormat('@'); });
  sh.getRange(start, 1, rows.length, HEAD.lineups.length).setValues(rows);
}

function patchAtt_(cells, dateOps) {
  const sh = sheet_(TAB.att);
  if (sh.getLastRow() === 0) { sh.getRange(1, 1).setValue('이름'); sh.setFrozenRows(1); sh.getRange(1, 1).setFontWeight('bold'); }
  const readHead = function () {
    const lc = Math.max(sh.getLastColumn(), 1);
    return sh.getRange(1, 1, 1, lc).getDisplayValues()[0].map(function (h, j) { return j === 0 ? '' : normDate_(h); });
  };
  let head = readHead();
  // 새 날짜 열: 날짜 순서에 맞는 자리에 끼워 넣음
  const need = {};
  dateOps.forEach(function (o) { if (!o.del) need[o.d] = 1; });
  cells.forEach(function (o) { if (o.v) need[o.d] = 1; });
  Object.keys(need).sort().forEach(function (d) {
    if (head.indexOf(d) >= 0) return;
    let pos = head.length + 1;
    for (let j = 1; j < head.length; j++) if (head[j] && head[j] > d) { pos = j + 1; break; }
    if (pos <= head.length) sh.insertColumnBefore(pos);
    sh.getRange(1, pos).setNumberFormat('@').setValue(d);
    head = readHead();
  });
  // 칸 값
  if (cells.length) {
    const lr = sh.getLastRow(), rowOf = {};
    if (lr >= 2) sh.getRange(2, 1, lr - 1, 1).getDisplayValues().forEach(function (r, i) { const n = str_(r[0]); if (n && !(n in rowOf)) rowOf[n] = i + 2; });
    let next = Math.max(lr, 1) + 1;
    cells.forEach(function (o) {
      const c = head.indexOf(o.d) + 1;
      if (c < 2) return;
      let r = rowOf[o.n];
      if (!r) { if (!o.v) return; r = next++; rowOf[o.n] = r; sh.getRange(r, 1).setValue(o.n); }
      sh.getRange(r, c).setValue(o.v || '');
    });
  }
  // 지운 날짜 열 (오른쪽부터)
  dateOps.filter(function (o) { return o.del; }).map(function (o) { return head.indexOf(o.d) + 1; })
    .filter(function (c) { return c >= 2; }).sort(function (a, b) { return b - a; })
    .forEach(function (c) { sh.deleteColumn(c); });
}

/* ------------------------------------------------------------------ 변환 (시트 표 ↔ 사이트 데이터)
 * 아래 함수들은 시트 서비스를 쓰지 않아서 따로 테스트할 수 있어요. */

function str_(v) { return String(v == null ? '' : v).trim(); }
function pad_(n) { return ('0' + Number(n)).slice(-2); }

/** '2026-10-03', '2026. 10. 3', '2026/10/3', '10/3'(올해) → '2026-10-03' */
function normDate_(v) {
  const x = str_(v);
  if (!x) return '';
  let m = x.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) return m[1] + '-' + pad_(m[2]) + '-' + pad_(m[3]);
  m = x.match(/^(\d{1,2})\s*[\/.]\s*(\d{1,2})\.?$/);
  if (m) return new Date().getFullYear() + '-' + pad_(m[1]) + '-' + pad_(m[2]);
  return '';
}

/** '10-12'를 입력했는데 날짜(2026. 10. 12)로 바뀐 경우 원래 글자로 되돌림 */
function normTime_(v) {
  const x = str_(v);
  const m = x.match(/^\d{4}\D+(\d{1,2})\D+(\d{1,2})\D*$/);
  if (m) return Number(m[1]) + '-' + Number(m[2]);
  return x;
}

function normAtt_(v) {
  const x = str_(v);
  if (/^[oO○◯]$/.test(x)) return 'O';
  if (/^[xX×✕]$/.test(x)) return 'X';
  return x;
}

function posKey_(v) {
  const x = str_(v);
  if (POS_CODES.indexOf(x.toUpperCase()) >= 0) return x.toUpperCase();
  return OLD_POS[x] || OLD_POS[x.toUpperCase()] || '';
}

/** 'LB, CDM' → ['LB', 'CDM'] (개수 제한은 사이트에서 정함) */
function subsKey_(v, main) {
  const out = [];
  str_(v).split(/[,\s\/·]+/).forEach(function (x) {
    const k = posKey_(x);
    if (k && k !== main && out.indexOf(k) < 0) out.push(k);
  });
  return out;
}

/** 포메이션 칸 → 키. '4-3-3'이 날짜(예: 2003. 4. 3)로 바뀌어 있어도 그 쿼터의 자리 이름으로 되살림 */
function pickForm_(raw, keys) {
  const fits = function (f) { return !!FORMS[f] && keys.every(function (k) { return FORMS[f].keys.indexOf(slotKey_(f, k)) >= 0; }); };
  const direct = formKey_(raw);
  if (direct && fits(direct)) return direct;
  const x = str_(raw), cands = [];
  let m = x.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) { const y = Number(m[1]) % 100, a = Number(m[2]), b = Number(m[3]); cands.push('' + a + b + y, '' + y + a + b, '' + b + a + y); }
  m = x.match(/^(\d{1,2})\D+(\d{1,2})\D+(\d{2,4})$/);
  if (m) { const a = Number(m[1]), b = Number(m[2]), y = Number(m[3]) % 100; cands.push('' + a + b + y, '' + b + a + y, '' + y + a + b); }
  for (let i = 0; i < cands.length; i++) if (fits(cands[i])) return cands[i];
  return direct;
}

function formKey_(v) {
  const k = str_(v).replace(/\D/g, '');
  return FORMS[k] ? k : '';
}

/** '김태민 2, 정재민 1' → {김태민: 2, 정재민: 1} */
function parseCounts_(v) {
  const o = {};
  str_(v).split(/[,\n·]/).forEach(function (x) {
    const m = x.trim().match(/^(.+?)\s*(\d+)?$/);
    if (!m) return;
    const n = m[1].trim();
    if (!n) return;
    o[n] = (o[n] || 0) + (m[2] ? Number(m[2]) : 1);
  });
  return o;
}

function countsText_(o) {
  return Object.keys(o || {}).map(function (n) { return n + ' ' + o[n]; }).join(', ');
}

function result_(m) {
  if (m.gf == null || m.ga == null || m.gf === '' || m.ga === '') return '예정';
  return +m.gf > +m.ga ? '승' : +m.gf < +m.ga ? '패' : '무';
}

function tablesToState(t) {
  const body = function (a) {
    return (a || []).slice(1).filter(function (r) { return r.some(function (c) { return str_(c) !== ''; }); });
  };

  const players = body(t.players).map(function (r) {
    const pos = posKey_(r[2]);
    return { name: str_(r[0]), type: str_(r[1]) === '용병' ? 'merc' : 'member', pos: pos, subs: subsKey_(r[4], pos), memo: str_(r[3]), num: str_(r[5]), born: bornKey_(r[6]) };
  }).filter(function (p) { return p.name; });

  const matches = [];
  (t.matches || []).slice(1).forEach(function (r, i) {
    if (!r.some(function (c) { return str_(c) !== ''; })) return;
    const date = normDate_(r[1]);
    if (!date) return;
    const gf = str_(r[5]), ga = str_(r[6]);
    matches.push({
      id: str_(r[0]) || ('r' + (i + 2) + '-' + date),
      date: date, time: normTime_(r[2]), venue: str_(r[3]), opp: str_(r[4]),
      gf: gf === '' || isNaN(Number(gf)) ? null : Number(gf),
      ga: ga === '' || isNaN(Number(ga)) ? null : Number(ga),
      goals: parseCounts_(r[8]), assists: parseCounts_(r[9]), lineup: null
    });
  });

  const att = {};
  const A = t.att || [];
  if (A.length) {
    const head = A[0].map(function (h, j) { return j === 0 ? '' : normDate_(h); });
    head.forEach(function (d) { if (d) att[d] = att[d] || {}; });
    A.slice(1).forEach(function (r) {
      const n = str_(r[0]);
      if (!n) return;
      head.forEach(function (d, j) {
        if (!d) return;
        const v = normAtt_(r[j]);
        if (v) att[d][n] = v;
      });
    });
  }

  const byId = {};
  matches.forEach(function (m) { byId[m.id] = m; });
  // 경기·쿼터별로 줄을 모은 뒤 포메이션을 정함
  const groups = {}, order = [];
  body(t.lineups).forEach(function (r) {
    const m = byId[str_(r[0])];
    const q = parseInt(str_(r[3]), 10) - 1;
    if (!m || !(q >= 0 && q < 4)) return;
    const tag = m.id + '#' + q;
    if (!groups[tag]) { groups[tag] = { m: m, q: q, raw: str_(r[4]), rows: [] }; order.push(tag); }
    groups[tag].rows.push([str_(r[5]).toUpperCase(), str_(r[6])]);
  });
  order.forEach(function (tag) {
    const g = groups[tag];
    const f = pickForm_(g.raw, g.rows.map(function (x) { return x[0]; }));
    if (!f) return;
    if (!g.m.lineup) g.m.lineup = [0, 1, 2, 3].map(function () { return { f: '4231', s: FORMS['4231'].keys.map(function () { return []; }) }; });
    const Q = { f: f, s: FORMS[f].keys.map(function () { return []; }) };
    g.rows.forEach(function (x) {
      const i = FORMS[f].keys.indexOf(slotKey_(f, x[0]));
      if (i >= 0) Q.s[i] = x[1] ? x[1].split('/').map(function (y) { return y.trim(); }).filter(String).slice(0, 2) : [];
    });
    g.m.lineup[g.q] = Q;
  });

  const teams = {};
  body(t.teams).forEach(function (r) {
    const n = str_(r[0]);
    if (n) teams[n] = { age: str_(r[1]), kit: str_(r[2]), phone: str_(r[3]), memo: str_(r[4]) };
  });

  const meta = {};
  (t.meta || []).forEach(function (r) { if (str_(r[0])) meta[str_(r[0])] = r[1]; });
  let draft = null;
  try { draft = JSON.parse(meta.draft || 'null'); } catch (err) { draft = null; }

  // 출석표에만 있는 이름은 회원으로 추가
  const known = {};
  players.forEach(function (p) { known[p.name] = 1; });
  Object.keys(att).sort().forEach(function (d) {
    Object.keys(att[d]).forEach(function (n) {
      if (!known[n]) { known[n] = 1; players.push({ name: n, type: 'member', pos: '', subs: [], memo: '', num: '', born: '' }); }
    });
  });

  return { v: 1, players: players, att: att, matches: matches, teams: teams, draft: draft };
}

const HEAD = {
  players: ['이름', '구분', '주포지션', '메모', '부포지션', '등번호', '출생연도'],
  matches: ['ID', '일자', '시간', '구장', '상대', '득점', '실점', '결과', '득점자', '어시스트'],
  lineups: ['경기ID', '일자', '상대', '쿼터', '포메이션', '자리', '선수'],
  teams: ['팀', '연령대', '유니폼', '연락처', '메모']
};
// 날짜·시간·포메이션처럼 구글 시트가 날짜로 바꿔 버릴 수 있는 열 (1부터)
const TEXT_COLS = { players: [6, 7], matches: [2, 3], lineups: [2, 5], teams: [4] };

function playerRow_(p) {
  return [p.name, TYPE_KO[p.type] || '회원', p.pos || '', p.memo || '', (p.subs || []).join(', '), p.num == null ? '' : String(p.num), bornKey_(p.born)];
}
/** 출생연도는 두 자리로: 1996 → 96, 0 → 00 */
function bornKey_(v) {
  const d = str_(v).replace(/[^0-9]/g, '');
  return d === '' ? '' : ('0' + d).slice(-2);
}
function matchRow_(m) {
  return [m.id, m.date, String(m.time || ''), m.venue || '', m.opp || '',
    m.gf == null ? '' : m.gf, m.ga == null ? '' : m.ga, result_(m), countsText_(m.goals), countsText_(m.assists)];
}
function lineupRows_(m) {
  const out = [];
  if (!m.lineup) return out;
  m.lineup.forEach(function (Q, qi) {
    const F = FORMS[Q.f] || FORMS['4231'];
    F.keys.forEach(function (k, i) {
      out.push([m.id, m.date, m.opp || '', (qi + 1) + 'Q', F.name, k, ((Q.s && Q.s[i]) || []).join('/')]);
    });
  });
  return out;
}
function teamRow_(n, x) {
  x = x || {};
  return [n, x.age || '', x.kit || '', x.phone || '', x.memo || ''];
}

function stateToTables(st) {
  const players = [HEAD.players].concat(st.players.map(playerRow_));

  const ms = st.matches.slice().sort(function (a, b) {
    return (String(a.date) + ' ' + String(a.time || '')).localeCompare(String(b.date) + ' ' + String(b.time || ''));
  });
  const matches = [HEAD.matches].concat(ms.map(matchRow_));

  const dates = Object.keys(st.att || {}).sort();
  const names = st.players.filter(function (p) { return p.type !== 'merc'; }).map(function (p) { return p.name; });
  dates.forEach(function (d) {
    Object.keys(st.att[d]).forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); });
  });
  const att = [['이름'].concat(dates)].concat(names.map(function (n) {
    return [n].concat(dates.map(function (d) { return st.att[d][n] || ''; }));
  }));

  let lineups = [HEAD.lineups];
  ms.forEach(function (m) { lineups = lineups.concat(lineupRows_(m)); });

  const teams = [HEAD.teams].concat(Object.keys(st.teams || {}).sort().map(function (n) { return teamRow_(n, st.teams[n]); }));

  return { players: players, matches: matches, att: att, lineups: lineups, teams: teams, draft: JSON.stringify(st.draft || null) };
}
