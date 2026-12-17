'use strict';
/* Test logic thuần bộ phân tích giọng nói (voice-core.js): node tests/voice-core.test.js */
const assert = require('node:assert');
const { LAB_CONFIG, getTestType } = require('../config.js');
const LabStore = require('../store.js');
const VC = require('../voice-core.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('PASS  ' + name);
}

const TEST_TYPES = LAB_CONFIG.testTypes;

/* 1. Chuyển chữ số tiếng Việt + tách ID */
test('spokenDigitsToNumberString & extractSampleIdQuery: 4 số, 10 số, biến thể tư/lăm/mốt/linh, không làm hỏng cụm kết quả', () => {
  assert.strictEqual(VC.extractSampleIdQuery('bốn bảy ba tư'), '4734');
  assert.strictEqual(VC.extractSampleIdQuery('không tám một hai'), '0812');
  assert.strictEqual(VC.extractSampleIdQuery('mẫu không linh năm mốt'), '0051');
  assert.strictEqual(VC.extractSampleIdQuery('hai sáu một hai một bảy bốn bảy ba tư'), '2612174734');
  assert.strictEqual(VC.extractSampleIdQuery('nhập kết quả 4 7 3 4'), '4734');
  assert.strictEqual(VC.extractSampleIdQuery('mở mẫu B24-0008458'), 'B24-0008458');
  assert.strictEqual(VC.extractSampleIdQuery('nhập B24 0008458 âm tính'), 'B24-0008458');
  assert.strictEqual(VC.extractSampleIdQuery('tìm 261217-4734'), '2612174734');

  /* Không làm hỏng các cụm số trong kết quả/bộ lọc */
  const keepPlus = VC.spokenDigitsToNumberString('nấm hai cộng tạp trùng một cộng ba cộng');
  assert.ok(keepPlus.includes('nấm') && keepPlus.includes('hai cộng') && keepPlus.includes('một cộng') && keepPlus.includes('ba cộng'), keepPlus);
  const keepRange = VC.spokenDigitsToNumberString('bạch cầu năm đến mười trên quang trường');
  assert.ok(keepRange.includes('năm đến mười'), keepRange);
  assert.strictEqual(VC.spokenDigitsToNumberString('lọc bảy ngày'), 'lọc bảy ngày');
});

/* 2. Khớp loại xét nghiệm mặc định + tự tạo */
test('matchTestType: khớp loại mặc định và loại tự tạo động', () => {
  assert.strictEqual(VC.matchTestType('nhập máu ẩn 4734', TEST_TYPES).id, 'mau-an');
  assert.strictEqual(VC.matchTestType('nhập lô soi tươi huyết trắng', TEST_TYPES).id, 'soi-tuoi-huyet-trang');
  assert.strictEqual(VC.matchTestType('ksk nước tiểu 4734', TEST_TYPES).id, 'ksk-nuoc-tieu');
  assert.strictEqual(VC.matchTestType('sinh hóa miễn dịch 1234', TEST_TYPES).id, 'ksk-shmd');
  assert.strictEqual(VC.matchTestType('công thức máu 1234', TEST_TYPES).id, 'ksk-ctm');
  assert.strictEqual(VC.matchTestType('dnt 4734 âm tính', TEST_TYPES).id, 'soi-muc-tau-dnt');

  const customTypes = TEST_TYPES.concat([{ id: 'soi-phan-kst', name: 'Soi phân tìm KST', fields: [{ key: 'ketQua', label: 'Kết quả', type: 'text' }] }]);
  assert.strictEqual(VC.matchTestType('nhập lô soi phân tìm kst', customTypes).id, 'soi-phan-kst');

  /* Phân loại danh mục 1 trường vs >= 2 trường kết quả */
  ['cao-tim-nam', 'soi-muc-tau-dnt', 'soi-tinh-the-dich', 'mau-an', 'ksk-nuoc-tieu', 'ksk-shmd', 'ksk-ctm'].forEach((id) => {
    const t = getTestType(id);
    assert.strictEqual(VC.isMultiFieldTestType(t), false, id + ' là loại 1 trường');
    assert.strictEqual(VC.isVoiceResultEntrySupported(t), true, id + ' hỗ trợ nhập giọng nói');
  });
  assert.strictEqual(VC.isVoiceResultEntrySupported(customTypes[customTypes.length - 1]), true);
  assert.strictEqual(VC.isMultiFieldTestType(getTestType('soi-tuoi-huyet-trang')), true);
  assert.strictEqual(VC.isMultiFieldTestType(getTestType('sp')), true);
  assert.strictEqual(VC.isVoiceResultEntrySupported(getTestType('sp')), false);
  const customMulti = { id: 'custom-2f', name: 'Xét nghiệm 2 chỉ số', fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'B', type: 'text' }] };
  assert.strictEqual(VC.isMultiFieldTestType(customMulti), true);
  assert.strictEqual(VC.isVoiceResultEntrySupported(customMulti), false);
});

/* 3. Phân tích trường chips / text / tick cho loại 1 trường & chặn loại >= 2 trường */
test('parseFieldValue & parseResultPayload: loại 1 trường & KSK tick chạy đúng; từ chối danh mục >= 2 trường', () => {
  const mauAn = getTestType('mau-an');
  const pNeg = VC.parseResultPayload('Âm tính', mauAn);
  assert.strictEqual(pNeg.ok, true);
  assert.strictEqual(pNeg.results.ketQua, 'Âm tính');

  const pPos = VC.parseResultPayload('Dương tính yếu', mauAn);
  assert.strictEqual(pPos.ok, true);
  assert.strictEqual(pPos.results.ketQua, '(+/-)');

  const pRange = VC.parseResultPayload('năm đến mười trên quang trường ghi chú mẫu ít khẩn', mauAn);
  assert.strictEqual(pRange.ok, true, pRange.message);
  assert.strictEqual(pRange.results.ketQua, '5-10/QT');
  assert.strictEqual(pRange.note, 'Mẫu ít');
  assert.strictEqual(pRange.urgent, true);

  const patched = VC.parseResultPayload('đổi kết quả thành dương tính, bỏ khẩn', mauAn, pRange);
  assert.strictEqual(patched.ok, true);
  assert.strictEqual(patched.results.ketQua, 'Dương tính');
  assert.strictEqual(patched.urgent, false);

  const ht = getTestType('soi-tuoi-huyet-trang');
  const sp = getTestType('sp');
  const custom2f = { id: 'custom-2f', name: 'Loại 2 trường', fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'B', type: 'chips', levels: ['(+)'] }] };

  /* Mọi loại >= 2 trường đều bị từ chối khi phân tích nhập KQ bằng giọng nói */
  const bHt = VC.parseResultPayload('nấm hai cộng, bạch cầu năm đến mười trên quang trường', ht);
  assert.strictEqual(bHt.ok, false);
  assert.strictEqual(bHt.blockedMultiField, true);

  const bSp = VC.parseResultPayload('âm tính', sp);
  assert.strictEqual(bSp.ok, false);
  assert.strictEqual(bSp.blockedMultiField, true);

  const bCustom = VC.parseResultPayload('a dương tính', custom2f);
  assert.strictEqual(bCustom.ok, false);
  assert.strictEqual(bCustom.blockedMultiField, true);

  /* parseFieldValue đơn lẻ vẫn hỗ trợ kiểm tra mức chips hợp lệ/không hợp lệ */
  assert.strictEqual(VC.parseFieldValue('hai cộng', ht.fields[0]).value, '(++)');
  assert.strictEqual(VC.parseFieldValue('hai cộng', ht.fields[6]).ok, false);

  /* KSK tick */
  const ksk = getTestType('ksk-nuoc-tieu');
  assert.strictEqual(VC.parseResultPayload('âm tính', ksk).ok, false);
  const pKsk = VC.parseResultPayload('đã có kết quả', ksk);
  assert.strictEqual(pKsk.ok, true);
  assert.strictEqual(pKsk.results.nt, 'Đã có KQ');
});

/* 4. Quy tắc Âm tính thuần (tự lưu sau 3s vs bắt nói Lưu) */
test('isPureNegativeDraft: true chỉ khi loại 1 trường âm tính sạch, không ghi chú, không khẩn, không phải tick/nhiều trường', () => {
  const mauAn = getTestType('mau-an');
  const sp = getTestType('sp');
  const ht = getTestType('soi-tuoi-huyet-trang');
  const ksk = getTestType('ksk-nuoc-tieu');
  const custom2f = { id: 'custom-2f', name: 'Loại 2 trường', fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'B', type: 'text' }] };

  assert.strictEqual(VC.isPureNegativeDraft({ results: { ketQua: 'Âm tính' }, note: '', urgent: false }, mauAn), true);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { ketQua: 'Âm tính' }, note: 'có nhầy', urgent: false }, mauAn), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { ketQua: 'Âm tính' }, note: '', urgent: true }, mauAn), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { ketQua: 'Dương tính' }, note: '', urgent: false }, mauAn), false);

  assert.strictEqual(VC.isPureNegativeDraft({ results: { hongCau: '', bachCau: '', kySinhTrung: 'Âm tính', khac: '' }, note: '', urgent: false }, sp), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { bachCau: 'Âm tính' }, note: '', urgent: false }, ht), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { a: 'Âm tính', b: 'Âm tính' }, note: '', urgent: false }, custom2f), false);

  assert.strictEqual(VC.isPureNegativeDraft({ results: { nt: 'Đã có KQ' }, note: '', urgent: false }, ksk), false);
});

/* 5. Phân giải ID + chặn sửa KQ/hẹn lại/từ chối */
test('resolveSampleForVoice: 4 số cuối ưu tiên hôm nay, báo trùng loại và chặn mẫu đã có KQ/từ chối/hẹn lại', () => {
  const store = LabStore.createStore(null, getTestType);
  const today = new Date();
  const yest = new Date(today.getTime() - 2 * 86400000);
  const p2 = (n) => String(n).padStart(2, '0');
  const tdPfx = String(today.getFullYear()).slice(-2) + p2(today.getMonth() + 1) + p2(today.getDate());
  const ysPfx = String(yest.getFullYear()).slice(-2) + p2(yest.getMonth() + 1) + p2(yest.getDate());

  const rPast = store.add({ testId: ysPfx + '4734', typeId: 'mau-an' }, yest).record;
  const rToday1 = store.add({ testId: tdPfx + '4734', typeId: 'mau-an' }, today).record;
  /* Cùng 4 số cuối 4734 ở 2 ngày -> ưu tiên hôm nay */
  const resToday = VC.resolveSampleForVoice('4734', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today });
  assert.strictEqual(resToday.status, 'found');
  assert.strictEqual(resToday.record.uid, rToday1.uid);

  /* Thêm mẫu KSK cùng ID hôm nay -> trùng (ambiguous) */
  const rToday2 = store.add({ testId: tdPfx + '4734', typeId: 'ksk-nuoc-tieu' }, today).record;
  const resAmb = VC.resolveSampleForVoice('4734', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today });
  assert.strictEqual(resAmb.status, 'ambiguous');
  assert.strictEqual(resAmb.records.length, 2);

  /* Chỉ rõ loại KSK -> tìm đúng mẫu */
  const resTyped = VC.resolveSampleForVoice('4734', 'ksk-nuoc-tieu', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today });
  assert.strictEqual(resTyped.status, 'found');
  assert.strictEqual(resTyped.record.uid, rToday2.uid);

  /* Mẫu đã có kết quả -> blocked_has_result */
  store.update(rToday1.uid, { results: { ketQua: 'Âm tính' } });
  const resDone = VC.resolveSampleForVoice('4734', 'mau-an', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today });
  assert.strictEqual(resDone.status, 'blocked_has_result');

  /* Mẫu bị từ chối & mẫu hẹn lại -> chặn */
  store.update(rToday2.uid, { rejectReason: 'khong-dat', rejectAt: today.toISOString() });
  assert.strictEqual(VC.resolveSampleForVoice('4734', 'ksk-nuoc-tieu', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today }).status, 'blocked_rejected');

  store.update(rPast.uid, { deferReason: 'hut-mau', deferAt: today.toISOString() });
  assert.strictEqual(VC.resolveSampleForVoice(ysPfx + '4734', 'mau-an', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today }).status, 'blocked_deferred');

  /* Mẫu thuộc danh mục >= 2 trường -> chặn khi mode entry, nhưng vẫn mở tìm được khi mode lookup */
  store.add({ testId: tdPfx + '5555', typeId: 'sp' }, today);
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today, getTestType }).status, 'blocked_multi_field');
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'lookup', nowDate: today, getTestType }).status, 'found');

  /* Nhiều mẫu trùng mã đều là nhiều trường -> blocked_multi_field */
  store.add({ testId: tdPfx + '5555', typeId: 'soi-tuoi-huyet-trang' }, today);
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today, getTestType }).status, 'blocked_multi_field');

  /* Trùng mã giữa 1 trường và nhiều trường -> vẫn ambiguous để tránh nhận nhầm mẫu */
  store.add({ testId: tdPfx + '5555', typeId: 'mau-an' }, today);
  const resMixed = VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today, getTestType });
  assert.strictEqual(resMixed.status, 'ambiguous');
  assert.strictEqual(resMixed.records.length, 3);
});

/* 6. Hàng rào cấm cứng (Allowlist) */
test('detectForbiddenCommand & parseVoiceCommand: khóa cứng danh mục, sửa KQ, xóa, hẹn lại, từ chối, in và quản trị', () => {
  const blockedPhrases = [
    'tạo loại xét nghiệm mới',
    'xóa danh mục xét nghiệm',
    'khôi phục danh mục mặc định',
    'hẹn lại mẫu 4734',
    'bỏ hẹn lại mẫu 4734',
    'từ chối mẫu 4734',
    'bỏ từ chối 4734',
    'sửa kết quả 4734',
    'xóa mẫu 4734',
    'xóa khay hiện tại',
    'hủy mẫu trong khay',
    'hủy phát hành mẫu 4734',
    'in kết quả pdf',
    'xuất csv',
    'mở tùy chỉnh bản in',
    'đặt lại mã pin',
    'mở khóa màn hình',
    'thêm ktv mới',
    'sao lưu dữ liệu',
    'phục hồi dữ liệu',
    'cấu hình đồng bộ lan',
    'chuyển đổi sp sang ksk',
  ];
  blockedPhrases.forEach((phrase) => {
    const cmd = VC.parseVoiceCommand(phrase, { testTypes: TEST_TYPES });
    assert.strictEqual(cmd.intent, 'forbidden', 'Phải chặn cứng: ' + phrase);
  });

  /* Mở xem trang hẹn lại / từ chối (chỉ đọc) vẫn được phép */
  assert.strictEqual(VC.parseVoiceCommand('mở mẫu hẹn lại', { testTypes: TEST_TYPES }).intent, 'nav');
  assert.strictEqual(VC.parseVoiceCommand('mở mẫu từ chối', { testTypes: TEST_TYPES }).target, 'rejected');
});

/* 7. Parse lệnh theo ngữ cảnh: Voice Release, Draft, Countdown, Disambiguate, Global */
test('parseVoiceCommand: đủ ngữ cảnh Voice Release 2 chiều, Draft, Đếm ngược 3s, Nhập gộp và Điều hướng', () => {
  /* Voice Release 2 chiều */
  assert.strictEqual(VC.parseVoiceCommand('tiếp', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_release_next');
  assert.strictEqual(VC.parseVoiceCommand('phát hành và tiếp', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_release_next');
  assert.strictEqual(VC.parseVoiceCommand('đọc lại ID', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_replay_id');
  assert.strictEqual(VC.parseVoiceCommand('đọc lại mẫu', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_replay');
  assert.strictEqual(VC.parseVoiceCommand('bỏ qua', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_skip');
  assert.strictEqual(VC.parseVoiceCommand('hoàn tác', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_undo');
  assert.strictEqual(VC.parseVoiceCommand('tạm dừng', { voiceReleaseActive: true, testTypes: TEST_TYPES }).intent, 'vr_pause');

  /* Đếm ngược 3s âm tính thuần */
  assert.strictEqual(VC.parseVoiceCommand('dừng', { draftActive: true, countdownActive: true, testTypes: TEST_TYPES }).intent, 'countdown_abort');
  assert.strictEqual(VC.parseVoiceCommand('sửa lại', { draftActive: true, countdownActive: true, testTypes: TEST_TYPES }).intent, 'countdown_edit');
  assert.strictEqual(VC.parseVoiceCommand('lưu ngay', { draftActive: true, countdownActive: true, testTypes: TEST_TYPES }).intent, 'countdown_commit_now');

  /* Bản nháp */
  assert.strictEqual(VC.parseVoiceCommand('lưu', { draftActive: true, testTypes: TEST_TYPES }).intent, 'draft_save');
  assert.strictEqual(VC.parseVoiceCommand('hủy', { draftActive: true, testTypes: TEST_TYPES }).intent, 'draft_cancel');
  assert.strictEqual(VC.parseVoiceCommand('bỏ qua', { draftActive: true, batchVoiceActive: true, testTypes: TEST_TYPES }).intent, 'batch_skip');
  assert.strictEqual(VC.parseVoiceCommand('nấm ba cộng', { draftActive: true, testTypes: TEST_TYPES }).intent, 'draft_patch');
  assert.strictEqual(VC.parseVoiceCommand('xóa kết quả', { draftActive: true, testTypes: TEST_TYPES }).intent, 'draft_patch');
  assert.strictEqual(VC.parseVoiceCommand('xóa mẫu', { draftActive: true, testTypes: TEST_TYPES }).intent, 'forbidden');

  /* Chọn mẫu trùng */
  assert.deepStrictEqual(VC.parseVoiceCommand('số 2', { disambiguateCount: 2, testTypes: TEST_TYPES }), { intent: 'disambiguate_pick', index: 1, raw: 'số 2' });
  assert.strictEqual(VC.parseVoiceCommand('ksk nước tiểu', { disambiguateCount: 2, testTypes: TEST_TYPES }).typeId, 'ksk-nuoc-tieu');

  /* Câu gộp nhập kết quả */
  const cInline = VC.parseVoiceCommand('nhập máu ẩn bốn bảy ba tư âm tính', { testTypes: TEST_TYPES });
  assert.strictEqual(cInline.intent, 'start_voice_entry');
  assert.strictEqual(cInline.sampleId, '4734');
  assert.strictEqual(cInline.typeId, 'mau-an');
  assert.strictEqual(cInline.inlineResultText, 'âm tính');

  const cInline2 = VC.parseVoiceCommand('4734 soi tươi nấm hai cộng bạch cầu năm đến mười trên quang trường', { testTypes: TEST_TYPES });
  assert.strictEqual(cInline2.intent, 'start_voice_entry');
  assert.strictEqual(cInline2.sampleId, '4734');
  assert.strictEqual(cInline2.typeId, 'soi-tuoi-huyet-trang');
  assert.ok(cInline2.inlineResultText.includes('nấm hai cộng'), cInline2.inlineResultText);

  /* Nhập lô, khay, thống kê, lọc, điều hướng */
  const cBatch = VC.parseVoiceCommand('nhập lô soi tươi huyết trắng', { testTypes: TEST_TYPES });
  assert.strictEqual(cBatch.intent, 'start_batch_voice');
  assert.strictEqual(cBatch.typeId, 'soi-tuoi-huyet-trang');

  assert.deepStrictEqual(VC.parseVoiceCommand('tìm 4734 ở khay nào', { testTypes: TEST_TYPES }), { intent: 'find_tray_sample', sampleId: '4734', raw: 'tìm 4734 ở khay nào' });
  assert.strictEqual(VC.parseVoiceCommand('còn bao nhiêu mẫu chưa kết quả', { testTypes: TEST_TYPES }).metric, 'no-result');
  assert.strictEqual(VC.parseVoiceCommand('lọc hôm qua', { testTypes: TEST_TYPES }).range, 'yesterday');
  assert.strictEqual(VC.parseVoiceCommand('bật chế độ tối', { testTypes: TEST_TYPES }).dark, true);
  assert.strictEqual(VC.parseVoiceCommand('mở bàn giao ca', { testTypes: TEST_TYPES }).target, 'handover');
});

console.log('\nTỔNG: ' + passed + ' test voice-core đạt, 0 lỗi.');
