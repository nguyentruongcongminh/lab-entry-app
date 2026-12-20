'use strict';
/* Test đầu-cuối UI điều khiển & nhập kết quả bằng giọng nói (jsdom mock LabSttNative + LabTtsNative) */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

let passed = 0;
const failures = [];
let chain = Promise.resolve();
function test(name, fn) {
  chain = chain.then(async () => {
    try {
      await fn();
      passed += 1;
      console.log('PASS  ' + name);
    } catch (e) {
      failures.push(name);
      console.error('FAIL  ' + name + ': ' + (e && e.message ? e.message : e));
    }
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shimStorage = (w, seed) => {
  const data = new Map(Object.entries(seed || {}));
  Object.defineProperty(w, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => { data.set(k, String(v)); },
      removeItem: (k) => { data.delete(k); },
      clear: () => data.clear(),
      key: (i) => ([...data.keys()][i] ?? null),
      get length() { return data.size; },
    },
  });
};

async function createVoiceDom(htmlFile, withStt) {
  const htmlPath = path.join(__dirname, '..', htmlFile);
  const htmlText = fs.readFileSync(htmlPath, 'utf8').replace(/\?v=\d+/g, '');
  const state = {
    ttsCalls: [],
    sttStarts: 0,
    sttCancels: 0,
    sttGen: 0,
    sttListening: false,
  };

  const dom = new JSDOM(htmlText, {
    url: 'file://' + htmlPath,
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(w) {
      shimStorage(w, {
        'labentry.staff.v1': JSON.stringify([{ name: 'KTV Voice', salt: 'sv', pinHash: 'hv' }]),
        'labentry.operator.v1': 'KTV Voice',
      });
      w.alert = () => {};
      w.confirm = () => true;
      w.scrollTo = () => {};
      w.print = () => {};
      w.LabAlarmNative = { syncAll: () => 'OK', dismissAlarm: () => {}, consumePendingAlarmTap: () => '', openExactAlarmSettings: () => {} };
      w.LabTtsNative = {
        isAvailable: () => true,
        speak: (txt) => { state.ttsCalls.push({ kind: 'speak', text: txt }); return 'OK'; },
        speakSegments: (j) => { state.ttsCalls.push({ kind: 'segs', list: JSON.parse(j) }); return 'OK'; },
        speakSegmentsTracked: (j, token, boost) => {
          state.ttsCalls.push({ kind: 'tracked', list: JSON.parse(j), token, boost });
          return 'OK';
        },
        stop: () => { state.ttsCalls.push({ kind: 'stop' }); },
      };
      if (withStt) {
        w.LabSttNative = {
          isAvailable: () => true,
          hasPermission: () => true,
          start: () => {
            state.sttStarts += 1;
            state.sttGen += 1;
            state.sttListening = true;
            return 'OK';
          },
          stop: () => { state.sttListening = false; },
          cancel: () => { state.sttCancels += 1; state.sttListening = false; },
        };
      }
    },
  });

  const { window: w } = dom;
  const d = w.document;
  for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);
  assert.ok(d.getElementById('select-type').options.length > 0, 'app khởi tạo xong');

  const finishLastTts = () => {
    const last = [...state.ttsCalls].reverse().find((c) => c.kind === 'tracked');
    if (last) {
      w.__onNativeTtsEvent(last.token, last.list.length - 1, 'done');
    }
  };
  const speakUtterance = (text, alternatives) => {
    state.sttListening = false;
    w.__onNativeSttEvent(JSON.stringify({
      type: 'final',
      text,
      alternatives: alternatives || [text],
      gen: state.sttGen,
    }));
  };

  return { dom, w, d, $: (id) => d.getElementById(id), ev: (expr) => w.eval(expr), state, finishLastTts, speakUtterance };
}

(async () => {
  const today = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const tdPrefix = String(today.getFullYear()).slice(-2) + p2(today.getMonth() + 1) + p2(today.getDate());

  test('không có STT -> voice-fab ẩn, voiceSupported false, 0 .mic-btn', async () => {
    const app = await createVoiceDom('index.html', false);
    assert.strictEqual(app.ev('voiceSupported()'), false);
    assert.ok(app.$('voice-fab').classList.contains('hidden'));
    assert.strictEqual(app.d.querySelectorAll('.mic-btn').length, 0);
    app.dom.window.close();
  });

  test('có LabSttNative -> hiện voice-fab, khóa màn hình tự ngắt mic & ẩn UI, mở khóa hiện lại', async () => {
    const app = await createVoiceDom('index.html', true);
    assert.strictEqual(app.ev('voiceSupported()'), true);
    assert.ok(!app.$('voice-fab').classList.contains('hidden'), 'voice-fab hiện khi có LabSttNative và đã đăng nhập KTV');

    app.$('voice-fab').click();
    assert.ok(!app.$('voice-sheet').classList.contains('hidden'), 'bấm mic mở voice-sheet');
    assert.strictEqual(app.state.sttStarts, 1);

    /* Khóa màn hình -> hủy mic & ẩn voice-fab + đóng sheet */
    app.ev("setOperator('')");
    assert.ok(app.state.sttCancels >= 1, 'khóa màn hình phải hủy STT ngay');
    assert.ok(app.$('voice-fab').classList.contains('hidden'), 'khi khóa ẩn voice-fab');
    assert.ok(app.$('voice-sheet').classList.contains('hidden'), 'khi khóa đóng voice-sheet');

    app.ev("setOperator('KTV Voice')");
    assert.ok(!app.$('voice-fab').classList.contains('hidden'), 'mở khóa hiện lại voice-fab');
    app.dom.window.close();
  });

  test('bán song công Half-Duplex: TTS phát hủy STT đang mở, TTS xong chờ 300ms mới mở lại mic trong phiên rảnh tay', async () => {
    const app = await createVoiceDom('index.html', true);
    const id1 = tdPrefix + '1111';
    app.ev("store.add({ testId: '" + id1 + "', typeId: 'mau-an', results: { ketQua: 'Âm tính' } })");
    app.ev('openVoiceRelease()');
    assert.ok(!app.$('view-voicerelease').classList.contains('hidden'));

    app.$('btn-vr-play').click();
    const startsBefore = app.state.sttStarts;
    app.finishLastTts(); /* đọc xong mẫu -> pha countdown */
    assert.strictEqual(app.state.sttStarts, startsBefore, 'chưa bật mic ngay lập tức trước 300ms');
    await sleep(360);
    assert.strictEqual(app.state.sttStarts, startsBefore + 1, 'sau 300ms tự mở mic nghe khẩu lệnh');

    /* Giả lập TTS cảnh báo đột xuất phát -> phải hủy mic đang nghe ngay */
    const cancelsBefore = app.state.sttCancels;
    app.ev("speakText('Cảnh báo thử')");
    assert.strictEqual(app.state.sttCancels, cancelsBefore + 1, 'TTS bắt đầu phát phải hủy STT ngay');

    app.dom.window.close();
  });

  test('Voice Release 2 chiều: Tiếp, Đọc lại ID, Hoàn tác, Bỏ qua bằng giọng nói', async () => {
    const app = await createVoiceDom('index.html', true);
    const r1 = app.ev("store.add({ testId: '" + tdPrefix + "2001', typeId: 'mau-an', results: { ketQua: 'Âm tính' } }).record");
    const r2 = app.ev("store.add({ testId: '" + tdPrefix + "2002', typeId: 'mau-an', results: { ketQua: 'Dương tính' } }).record");

    app.ev('openVoiceRelease()');
    app.$('btn-vr-play').click();
    app.finishLastTts();
    await sleep(350);

    /* Nói Tiếp -> phát hành r1 và đọc r2 */
    app.speakUtterance('tiếp');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r1.uid + "'))"), 'released');
    assert.strictEqual(app.$('vr-progress').textContent, '2/2');

    /* Nói Hoàn tác -> trả r1 về Chờ phát hành và quay lại đúng mẫu r1 */
    app.speakUtterance('hoàn tác');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r1.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("vrAdvanceValidIndex().uid"), r1.uid);

    /* Nói Đọc lại ID -> gọi TTS đọc lại ID r1 */
    const trackedBefore = app.state.ttsCalls.filter((c) => c.kind === 'tracked').length;
    app.speakUtterance('đọc lại ID');
    assert.strictEqual(app.state.ttsCalls.filter((c) => c.kind === 'tracked').length, trackedBefore + 1);
    app.finishLastTts();
    await sleep(350);

    /* Nói Bỏ qua -> giữ r1 Chờ PH, chuyển sang r2 -> nói Phát hành */
    app.speakUtterance('bỏ qua');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r1.uid + "'))"), 'pending-release');
    app.finishLastTts();
    await sleep(350);
    app.speakUtterance('phát hành');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r2.uid + "'))"), 'released');

    app.dom.window.close();
  });

  test('điều hướng, tra cứu, hỏi thống kê, lọc & tìm vị trí khay bằng giọng nói', async () => {
    const app = await createVoiceDom('index.html', true);
    app.ev("store.add({ testId: '" + tdPrefix + "3001', typeId: 'mau-an' })");
    app.ev("const tr = LabTrayCore.createTray({ label: 'NT' }); trays.push(tr.tray); LabTrayCore.placeSample(trays, tr.tray.code, '" + tdPrefix + "3001', { by: 'KTV Voice' }); saveTrays();");

    app.$('voice-fab').click();
    app.speakUtterance('mở bàn giao ca');
    assert.ok(!app.$('view-handover').classList.contains('hidden'));

    app.$('voice-fab').click();
    app.speakUtterance('còn bao nhiêu mẫu chưa kết quả');
    assert.ok(app.$('voice-feedback').textContent.includes('1 mẫu'), app.$('voice-feedback').textContent);

    app.speakUtterance('lọc chưa kết quả');
    assert.ok(!app.$('view-export').classList.contains('hidden'));
    assert.strictEqual(app.$('f-status').value, 'no-result');

    app.$('voice-fab').click();
    app.speakUtterance('tìm 3001 ở khay nào');
    assert.ok(!app.$('view-tray').classList.contains('hidden'), 'tìm thấy khay phải mở thẳng màn hình khay');
    assert.ok(app.$('voice-feedback').textContent.includes('H1-C1'), app.$('voice-feedback').textContent);

    app.dom.window.close();
  });

  test('nhập kết quả Âm tính thuần: nói Dừng chặn tự lưu; để hết 3 giây tự lưu + ghi nhật ký [Giọng nói]', async () => {
    const app = await createVoiceDom('index.html', true);
    const r = app.ev("store.add({ testId: '" + tdPrefix + "4734', typeId: 'mau-an' }).record");

    /* Nhánh 1: Nói gộp âm tính thuần rồi nói Dừng -> không tự lưu */
    app.$('voice-fab').click();
    app.speakUtterance('nhập máu ẩn 4734 âm tính');
    assert.ok(!app.$('voice-draft-box').classList.contains('hidden'));
    assert.ok(app.$('voice-draft-badge').textContent.includes('tự lưu sau 3 giây'));
    app.finishLastTts(); /* đọc lại xong -> bật đếm ngược 3 giây */
    await sleep(250);
    assert.ok(!app.$('voice-cd-wrap').classList.contains('hidden'), 'thanh đếm ngược 3s phải hiện');

    app.speakUtterance('dừng');
    assert.ok(app.$('voice-cd-wrap').classList.contains('hidden'), 'nói Dừng phải tắt đếm ngược');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r.uid + "'))"), 'no-result', 'nói Dừng thì chưa được lưu');

    /* Nhánh 2: Cho đọc lại rồi hết 3 giây tự lưu */
    app.finishLastTts();
    app.speakUtterance('đọc lại');
    app.finishLastTts();
    await sleep(3250);

    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r.uid + "'))"), 'pending-release', 'hết 3s phải tự lưu mẫu âm tính thuần');
    assert.strictEqual(app.ev("store.getByUid('" + r.uid + "').results.ketQua"), 'Âm tính');
    const lastAudit = app.ev('auditLog[auditLog.length - 1]');
    assert.strictEqual(lastAudit.action, 'save');
    assert.ok(lastAudit.detail.includes('[Giọng nói]'), lastAudit.detail);

    /* Sau khi đã lưu -> không được sửa lại kết quả bằng giọng nói */
    app.$('voice-fab').click();
    app.speakUtterance('nhập kết quả 4734');
    assert.ok(app.$('voice-feedback').textContent.includes('đã có kết quả'), app.$('voice-feedback').textContent);
    assert.ok(app.$('voice-draft-box').classList.contains('hidden'), 'mẫu đã có kết quả không mở nháp sửa bằng giọng nói');

    app.dom.window.close();
  });

  test('nhập kết quả dương tính/định lượng (1 trường) & KSK tick: KHÔNG tự lưu sau 3s, chỉ lưu khi nói Lưu', async () => {
    const app = await createVoiceDom('index.html', true);
    const rSingle = app.ev("store.add({ testId: '" + tdPrefix + "5001', typeId: 'mau-an' }).record");
    const rKsk = app.ev("store.add({ testId: '" + tdPrefix + "5002', typeId: 'ksk-nuoc-tieu' }).record");

    /* Loại 1 trường kết quả định lượng/dương tính */
    app.$('voice-fab').click();
    app.speakUtterance('nhập kết quả 5001');
    app.finishLastTts();
    app.speakUtterance('dương tính');
    assert.ok(app.$('voice-draft-badge').textContent.includes('Cần xác nhận'));
    app.finishLastTts();
    await sleep(3200);
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rSingle.uid + "'))"), 'no-result', 'dương tính tuyệt đối KHÔNG tự lưu sau 3s');

    app.speakUtterance('sửa lại');
    app.finishLastTts();
    app.speakUtterance('năm đến mười trên quang trường');
    app.finishLastTts();
    app.speakUtterance('lưu');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rSingle.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("store.getByUid('" + rSingle.uid + "').results.ketQua"), '5-10/QT');

    /* KSK tick cũng KHÔNG tự lưu */
    app.$('voice-fab').click();
    app.speakUtterance('nhập 5002 đã có kết quả');
    app.finishLastTts();
    await sleep(3200);
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rKsk.uid + "'))"), 'no-result', 'KSK tick KHÔNG tự lưu');
    app.speakUtterance('lưu');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rKsk.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("store.getByUid('" + rKsk.uid + "').results.nt"), 'Đã có KQ');

    app.dom.window.close();
  });

  test('nhập kết quả nhiều trường Hybrid (v133): đọc tự do nhiều lượt + partial commit, hỏi từng trường, chạm sửa trực tiếp, SP tất cả âm tính tự lưu 3s & fast partial barge-in', async () => {
    const app = await createVoiceDom('index.html', true);
    const rHt = app.ev("store.add({ testId: '" + tdPrefix + "5101', typeId: 'soi-tuoi-huyet-trang' }).record");
    const rSp1 = app.ev("store.add({ testId: '" + tdPrefix + "5102', typeId: 'sp' }).record");
    const rSp2 = app.ev("store.add({ testId: '" + tdPrefix + "5103', typeId: 'sp' }).record");
    const rHt2 = app.ev("store.add({ testId: '" + tdPrefix + "5104', typeId: 'soi-tuoi-huyet-trang' }).record");

    /* 1. Chế độ Đọc tự do nhiều lượt trên Soi tươi 9 trường */
    app.$('voice-fab').click();
    app.speakUtterance('nhập kết quả 5101');
    assert.ok(!app.$('voice-draft-box').classList.contains('hidden'));
    assert.ok(!app.$('voice-mode-bar').classList.contains('hidden'), 'loại nhiều trường phải hiện thanh chọn chế độ');
    app.finishLastTts();

    /* Lượt 1: đọc 2 chỉ số -> micro-confirm, chưa đọc tổng, chưa tự lưu */
    app.speakUtterance('nấm 2+, tạp trùng một cộng');
    assert.ok(app.$('voice-feedback').textContent.includes('Nấm'), app.$('voice-feedback').textContent);
    assert.ok(app.ev("LabVoiceCtrl._getState().draftState.results.nam") === '(++)');
    assert.ok(app.ev("LabVoiceCtrl._getState().draftState.results.tapTrung") === '(+)');
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.reviewed"), false);
    app.finishLastTts();

    /* Lượt 2: partial commit (bạch cầu đúng, clue cell sai mức ba cộng) */
    app.speakUtterance('bạch cầu năm đến mười trên quang trường, clue cell ba cộng');
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.results.bachCau"), '5-10/QT');
    assert.ok(app.$('voice-feedback').textContent.includes('Chưa rõ'), app.$('voice-feedback').textContent);
    app.finishLastTts();

    /* Chạm trực tiếp nút chip Clue cell (+) ngay trên thẻ nháp */
    const clueBtn = app.d.querySelector('[data-vd-chip="clueCell"][data-vd-val="(+)"]');
    assert.ok(clueBtn, 'phải có chip chạm trực tiếp cho Clue cell');
    clueBtn.click();
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.results.clueCell"), '(+)');

    /* Nói Xong -> Readback tổng -> chưa lưu; nói Lưu -> mới lưu */
    app.speakUtterance('xong');
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.reviewed"), true);
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rHt.uid + "'))"), 'no-result');
    app.finishLastTts();
    app.speakUtterance('lưu');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rHt.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("store.getByUid('" + rHt.uid + "').results.clueCell"), '(+)');

    /* 2. Chế độ Hỏi từng trường (Guided) */
    app.$('voice-fab').click();
    app.speakUtterance('nhập kết quả 5104');
    app.finishLastTts();
    app.speakUtterance('hỏi từng trường');
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.entryMode"), 'guided');
    app.finishLastTts();
    app.speakUtterance('hai cộng'); /* Nấm */
    app.finishLastTts();
    app.speakUtterance('âm'); /* Tạp trùng */
    app.finishLastTts();
    app.speakUtterance('qua'); /* Trichomonas */
    app.finishLastTts();
    app.speakUtterance('xong');
    assert.strictEqual(app.ev("LabVoiceCtrl._getState().draftState.reviewed"), true);
    app.finishLastTts();
    app.speakUtterance('lưu');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rHt2.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("store.getByUid('" + rHt2.uid + "').results.nam"), '(++)');

    /* 3. SP nói rõ "tất cả âm tính" -> đếm ngược 3s tự lưu + test Fast Partial Barge-in */
    app.$('voice-fab').click();
    app.speakUtterance('nhập sp 5102 tất cả âm tính');
    assert.ok(app.$('voice-draft-badge').textContent.includes('tự lưu sau 3 giây'), app.$('voice-draft-badge').textContent);
    app.finishLastTts();
    await sleep(220);
    assert.ok(!app.$('voice-cd-wrap').classList.contains('hidden'), 'đếm ngược 3s phải bật cho SP tất cả âm tính');
    /* Partial "dừng" cắt ngay trước khi có final */
    app.w.__onNativeSttEvent(JSON.stringify({ type: 'partial', text: 'dừng', gen: app.state.sttGen }));
    assert.ok(app.$('voice-cd-wrap').classList.contains('hidden'), 'partial dừng phải hủy đếm ngược ngay');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rSp1.uid + "'))"), 'no-result');
    app.$('btn-voice-cancel').click();

    /* SP nhập lô tất cả âm tính -> để hết 3s tự lưu và chuyển sang rSp2 */
    app.$('voice-fab').click();
    app.speakUtterance('nhập lô sp');
    app.finishLastTts();
    app.speakUtterance('tất cả âm tính');
    app.finishLastTts();
    await sleep(3250);
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rSp1.uid + "'))"), 'pending-release');
    assert.strictEqual(app.$('voice-draft-id').textContent, rSp2.testId, 'lưu xong mẫu SP 1 phải tự sang mẫu SP 2');
    app.$('btn-voice-cancel').click();

    /* 4. Form nhập lẻ & Batch Card đều có nút .mic-btn cho cả loại >= 2 trường */
    app.ev("openForm('" + rHt.uid + "')");
    assert.ok(app.$('fields-container').querySelectorAll('.mic-btn').length >= 1, 'Soi tươi 9 trường có nút mic ở các ô chữ');
    app.ev("openForm('" + rSp2.uid + "')");
    assert.ok(app.$('fields-container').querySelectorAll('.mic-btn').length >= 1, 'SP 4 trường có nút mic ở các ô chữ');
    app.$('btn-cancel').click();

    app.ev("Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 });");
    app.ev("openBatch(); loadBatchType('sp'); renderBatch();");
    assert.ok(app.$('batch-card').querySelectorAll('.mic-btn').length >= 1, 'Batch Card loại SP có nút mic');
    app.$('btn-batch-back').click();

    /* 5. N-best alternatives cứu candidate 0 sai */
    const rMauAn = app.ev("store.add({ testId: '" + tdPrefix + "5105', typeId: 'mau-an' }).record");
    app.$('voice-fab').click();
    app.speakUtterance('xyz abc', ['xyz abc', 'nhập máu ẩn 5105 âm tính']);
    assert.strictEqual(app.$('voice-draft-id').textContent, rMauAn.testId);
    app.$('btn-voice-cancel').click();

    /* 6. Voice Release vẫn phát hành mẫu nhiều trường bình thường */
    app.ev("voiceReleaseOpts.typeId = 'sp';");
    app.ev('openVoiceRelease()');
    app.$('btn-vr-play').click();
    app.finishLastTts();
    await sleep(350);
    app.speakUtterance('tiếp');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rSp1.uid + "'))"), 'released');

    app.dom.window.close();
  });

  test('trùng nhiều loại cùng ID -> hỏi chọn số 1/2; bảo vệ LAN nếu máy khác cập nhật trước khi lưu', async () => {
    const app = await createVoiceDom('index.html', true);
    const rA = app.ev("store.add({ testId: '" + tdPrefix + "6001', typeId: 'mau-an' }).record");
    const rB = app.ev("store.add({ testId: '" + tdPrefix + "6001', typeId: 'cao-tim-nam' }).record");

    app.$('voice-fab').click();
    app.speakUtterance('nhập kết quả 6001');
    assert.ok(!app.$('voice-pick-box').classList.contains('hidden'));
    app.finishLastTts();
    app.speakUtterance('số 2');
    assert.ok(app.$('voice-pick-box').classList.contains('hidden'));
    assert.strictEqual(app.$('voice-draft-type').textContent, 'Cạo tìm nấm');

    /* Đọc dương tính rồi giả lập máy khác đã cập nhật rB trước khi KTV nói Lưu */
    app.finishLastTts();
    app.speakUtterance('dương tính');
    app.finishLastTts();
    app.ev("store.update('" + rB.uid + "', { results: { ketQua: 'Âm tính' } })");
    app.speakUtterance('lưu');
    assert.ok(app.$('voice-feedback').textContent.includes('máy khác'), 'phải chặn ghi đè khi máy khác đã cập nhật');
    assert.strictEqual(app.ev("store.getByUid('" + rB.uid + "').results.ketQua"), 'Âm tính');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + rA.uid + "'))"), 'no-result');

    app.dom.window.close();
  });

  test('nhập lô rảnh tay: đi tuần tự các mẫu chưa kết quả của loại đã chọn', async () => {
    const app = await createVoiceDom('index.html', true);
    const r1 = app.ev("store.add({ testId: '" + tdPrefix + "7001', typeId: 'mau-an' }).record");
    const r2 = app.ev("store.add({ testId: '" + tdPrefix + "7002', typeId: 'mau-an' }).record");

    app.$('voice-fab').click();
    app.speakUtterance('nhập lô máu ẩn');
    assert.strictEqual(app.$('voice-draft-id').textContent, r1.testId);
    app.finishLastTts();
    app.speakUtterance('dương tính');
    app.finishLastTts();
    app.speakUtterance('lưu');

    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r1.uid + "'))"), 'pending-release');
    assert.strictEqual(app.$('voice-draft-id').textContent, r2.testId, 'sau khi lưu mẫu 1 tự mở mẫu 2 trong lô');
    app.finishLastTts();
    app.speakUtterance('bỏ qua');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r2.uid + "'))"), 'no-result');
    assert.ok(app.$('voice-feedback').textContent.includes('xong'), app.$('voice-feedback').textContent);

    app.dom.window.close();
  });

  test('cấm cứng: Hẹn lại, Từ chối, Xóa, In, Danh mục, Quản trị không làm đổi dữ liệu', async () => {
    const app = await createVoiceDom('index.html', true);
    const r = app.ev("store.add({ testId: '" + tdPrefix + "8001', typeId: 'mau-an', results: { ketQua: 'Âm tính' } }).record");
    const blocked = [
      'hẹn lại mẫu 8001',
      'từ chối mẫu 8001',
      'xóa mẫu 8001',
      'in kết quả',
      'tạo loại xét nghiệm mới',
      'mở tùy chỉnh bản in',
      'sao lưu dữ liệu',
    ];
    blocked.forEach((cmd) => {
      app.$('voice-fab').click();
      app.speakUtterance(cmd);
      assert.ok(app.$('voice-feedback').textContent.includes('khóa') || app.$('voice-feedback').textContent.includes('bấm tay'), 'Phải báo khóa: ' + cmd);
    });
    const rec = app.ev("store.getByUid('" + r.uid + "')");
    assert.strictEqual(rec.deferReason, '');
    assert.strictEqual(rec.rejectReason, '');
    assert.strictEqual(app.ev('store.getAll().length'), 1);

    app.dom.window.close();
  });

  test('bản build 1 file lab-entry-single.html tích hợp đầy đủ voice-core & voice-ctrl', async () => {
    const app = await createVoiceDom('lab-entry-single.html', true);
    const r = app.ev("store.add({ testId: '" + tdPrefix + "9001', typeId: 'mau-an' }).record");
    app.$('voice-fab').click();
    app.speakUtterance('nhập máu ẩn 9001 dương tính');
    app.finishLastTts();
    app.speakUtterance('lưu');
    assert.strictEqual(app.ev("store.statusOf(store.getByUid('" + r.uid + "'))"), 'pending-release');
    assert.strictEqual(app.ev("store.getByUid('" + r.uid + "').results.ketQua"), 'Dương tính');
    app.dom.window.close();
  });

  await chain;
  if (failures.length) {
    console.error('\nCÁC TEST LỖI (' + failures.length + '): ' + failures.join(' | '));
    process.exit(1);
  }
  console.log('\nTỔNG: ' + passed + ' test UI voice đạt, 0 lỗi.');
  process.exit(0);
})().catch((e) => {
  console.error('UI VOICE TEST FAILED:', e);
  process.exit(1);
});
