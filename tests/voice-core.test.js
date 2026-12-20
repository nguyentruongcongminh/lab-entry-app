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
  assert.strictEqual(VC.isVoiceResultEntrySupported(getTestType('sp')), true);
  const customMulti = { id: 'custom-2f', name: 'Xét nghiệm 2 chỉ số', fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'B', type: 'text' }] };
  assert.strictEqual(VC.isMultiFieldTestType(customMulti), true);
  assert.strictEqual(VC.isVoiceResultEntrySupported(customMulti), true);
});

/* 3. Phân tích trường chips / text / tick cho loại 1 trường & chặn loại >= 2 trường */
test('parseFieldValue & parseResultPayload: sửa lỗi +, lỗi chính tả STT, hỗ trợ cả 1 trường & nhiều trường (số 1..N, fuzzy, ngoại lệ, partial commit)', () => {
  const mauAn = getTestType('mau-an');
  const pNeg = VC.parseResultPayload('Âm tính', mauAn);
  assert.strictEqual(pNeg.ok, true);
  assert.strictEqual(pNeg.results.ketQua, 'Âm tính');

  const pTypo = VC.parseResultPayload('âm tín', mauAn);
  assert.strictEqual(pTypo.ok, true);
  assert.strictEqual(pTypo.results.ketQua, 'Âm tính');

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

  /* Sửa bug parsePlusLevel cho dạng 1+, 2+, 3+, "một công" */
  assert.strictEqual(VC.parseFieldValue('1+', ht.fields[0]).value, '(+)');
  assert.strictEqual(VC.parseFieldValue('2+', ht.fields[0]).value, '(++)');
  assert.strictEqual(VC.parseFieldValue('3+', ht.fields[0]).value, '(+++)');
  assert.strictEqual(VC.parseFieldValue('hai cộng', ht.fields[0]).value, '(++)');
  assert.strictEqual(VC.parseFieldValue('một công', ht.fields[0]).value, '(+)');
  assert.strictEqual(VC.parseFieldValue('hai cộng', ht.fields[6]).ok, false);

  /* Extract ID: dấu chấm/gạch và đọc ghép 2 chữ số */
  assert.strictEqual(VC.extractSampleIdQuery('47.34'), '4734');
  assert.strictEqual(VC.extractSampleIdQuery('47-34'), '4734');
  assert.strictEqual(VC.extractSampleIdQuery('bốn mươi bảy ba mươi tư'), '4734');
  const pDot = VC.parseVoiceCommand('nhập máu ẩn 47.34 âm tính', { testTypes: TEST_TYPES });
  assert.strictEqual(pDot.sampleId, '4734');
  assert.strictEqual(pDot.inlineResultText, 'âm tính');

  /* Nhiều trường: đọc dồn, đánh số 1..N, khớp mờ ngữ âm */
  const pHt = VC.parseResultPayload('nấm 2+, bạch cầu năm đến mười trên quang trường, mục 7 một cộng', ht);
  assert.strictEqual(pHt.ok, true, pHt.message);
  assert.strictEqual(pHt.results.nam, '(++)');
  assert.strictEqual(pHt.results.bachCau, '5-10/QT');
  assert.strictEqual(pHt.results.clueCell, '(+)');

  const pFuzzy = VC.parseResultPayload('tập trùng hai cộng, cờ lưu seo một cộng', ht);
  assert.strictEqual(pFuzzy.ok, true, pFuzzy.message);
  assert.strictEqual(pFuzzy.results.tapTrung, '(++)');
  assert.strictEqual(pFuzzy.results.clueCell, '(+)');

  /* Partial commit: 1 chỉ số sai mức vẫn giữ các chỉ số đúng */
  const pPartial = VC.parseResultPayload('nấm 2+, clue cell ba cộng', ht);
  assert.strictEqual(pPartial.ok, true);
  assert.strictEqual(pPartial.partial, true);
  assert.strictEqual(pPartial.results.nam, '(++)');
  assert.ok(pPartial.warnings.length >= 1);

  /* SP hỗ trợ nút nhanh "Tất cả âm tính" và câu ngoại lệ */
  const pSpNeg = VC.parseResultPayload('tất cả âm tính', sp);
  assert.strictEqual(pSpNeg.ok, true);
  assert.strictEqual(pSpNeg.explicitAllNegative, true);
  assert.strictEqual(pSpNeg.results.kySinhTrung, 'Âm tính');

  const pSpExc = VC.parseResultPayload('tất cả âm tính trừ hồng cầu hai cộng', sp);
  assert.strictEqual(pSpExc.ok, true);
  assert.strictEqual(pSpExc.explicitAllNegative, false);
  assert.strictEqual(pSpExc.results.hongCau, '(++)');
  assert.strictEqual(pSpExc.results.kySinhTrung, 'Âm tính');

  const pCustom = VC.parseResultPayload('mục 1 dương tính, mục 2 một cộng', custom2f);
  assert.strictEqual(pCustom.ok, true);
  assert.strictEqual(pCustom.results.a, 'Dương tính');
  assert.strictEqual(pCustom.results.b, '(+)');

  /* KSK tick */
  const ksk = getTestType('ksk-nuoc-tieu');
  assert.strictEqual(VC.parseResultPayload('âm tính', ksk).ok, false);
  const pKsk = VC.parseResultPayload('đã có kết quả', ksk);
  assert.strictEqual(pKsk.ok, true);
  assert.strictEqual(pKsk.results.nt, 'Đã có KQ');
});

test('parseGuidedFieldUtterance, detectUrgentPartialCommand & selectBestCandidate (v133)', () => {
  const ht = getTestType('soi-tuoi-huyet-trang');
  assert.deepStrictEqual(VC.parseGuidedFieldUtterance('hai cộng', ht.fields[0], ht, { results: {} }), { kind: 'set_current', fieldKey: 'nam', value: '(++)' });
  assert.strictEqual(VC.parseGuidedFieldUtterance('âm', ht.fields[2], ht, { results: {} }).value, '');
  assert.strictEqual(VC.parseGuidedFieldUtterance('qua', ht.fields[0], ht, { results: {} }).kind, 'guided_skip');
  assert.strictEqual(VC.parseGuidedFieldUtterance('quay lại', ht.fields[1], ht, { results: {} }).kind, 'guided_prev');
  assert.strictEqual(VC.parseGuidedFieldUtterance('còn lại âm tính', ht.fields[2], ht, { results: {} }).kind, 'guided_finish');
  const patchOther = VC.parseGuidedFieldUtterance('sửa nấm một cộng', ht.fields[2], ht, { results: {} });
  assert.strictEqual(patchOther.kind, 'patch_other');
  assert.strictEqual(patchOther.parsed.results.nam, '(+)');

  /* Fast Partial Barge-in: chỉ lệnh dừng an toàn */
  assert.strictEqual(VC.detectUrgentPartialCommand('dừng lại', { countdownActive: true }).intent, 'countdown_abort');
  assert.strictEqual(VC.detectUrgentPartialCommand('sửa', { countdownActive: true }).intent, 'countdown_edit');
  assert.strictEqual(VC.detectUrgentPartialCommand('tiếp', { voiceReleaseActive: true }), null);
  assert.strictEqual(VC.detectUrgentPartialCommand('tạm dừng', { voiceReleaseActive: true }).intent, 'vr_pause');

  /* N-best reranking */
  const picked = VC.selectBestCandidate(['lệnh linh tinh', 'nhập máu ẩn 4734 âm tính'], [0.9, 0.7], { testTypes: TEST_TYPES }, {
    resolveSample: (id) => (id === '4734' ? { status: 'found' } : { status: 'not_found' }),
  });
  assert.strictEqual(picked.cmd.intent, 'start_voice_entry');
  assert.strictEqual(picked.cmd.sampleId, '4734');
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

  /* Quy tắc A4: SP (có quick Âm tính) chỉ true khi explicitAllNegative === true và khớp mẫu sạch */
  assert.strictEqual(VC.isPureNegativeDraft({ results: { hongCau: '', bachCau: '', kySinhTrung: 'Âm tính', khac: '' }, note: '', urgent: false, explicitAllNegative: true }, sp), true);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { hongCau: '', bachCau: '', kySinhTrung: 'Âm tính', khac: '' }, note: '', urgent: false, explicitAllNegative: false }, sp), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { hongCau: '(+)', bachCau: '', kySinhTrung: 'Âm tính', khac: '' }, note: '', urgent: false, explicitAllNegative: true }, sp), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { hongCau: '', bachCau: '', kySinhTrung: 'Âm tính', khac: '' }, note: 'ghi chú', urgent: false, explicitAllNegative: true }, sp), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { bachCau: 'Âm tính' }, note: '', urgent: false, explicitAllNegative: true }, ht), false);
  assert.strictEqual(VC.isPureNegativeDraft({ results: { a: 'Âm tính', b: 'Âm tính' }, note: '', urgent: false, explicitAllNegative: true }, custom2f), false);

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

  /* Mẫu thuộc danh mục >= 2 trường -> v133 mở lại nhập giọng nói */
  store.add({ testId: tdPfx + '5555', typeId: 'sp' }, today);
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today, getTestType }).status, 'found');
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'lookup', nowDate: today, getTestType }).status, 'found');

  /* Nhiều mẫu trùng mã -> ambiguous để chọn loại */
  store.add({ testId: tdPfx + '5555', typeId: 'soi-tuoi-huyet-trang' }, today);
  assert.strictEqual(VC.resolveSampleForVoice('5555', '', store.getAll(), store.statusOf, { mode: 'entry', nowDate: today, getTestType }).status, 'ambiguous');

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
