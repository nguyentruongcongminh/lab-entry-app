'use strict';
/* Test logic nghiệp vụ (config + store) bằng Node:  node tests/logic.test.js */
const assert = require('node:assert');
const { LAB_CONFIG, getTestType } = require('../config.js');
const LabStore = require('../store.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('PASS  ' + name);
}

const D = (s) => new Date(s);

/* ---------- Cấu hình 9 loại xét nghiệm (v118: 3 loại KSK riêng) ---------- */
test('config có đúng 9 loại xét nghiệm, id không trùng', () => {
  assert.strictEqual(LAB_CONFIG.testTypes.length, 9);
  const ids = LAB_CONFIG.testTypes.map((t) => t.id);
  assert.strictEqual(new Set(ids).size, 9);
  ['Cạo tìm nấm', 'Soi nhuộm mực tàu DNT', 'Soi tinh thể dịch', 'Soi tươi huyết trắng', 'Máu ẩn', 'SP', 'KSK nước tiểu', 'KSK máu ống SH-MD', 'KSK ống CTM']
    .forEach((n) => assert.ok(LAB_CONFIG.testTypes.some((t) => t.name === n), n));
});

test('Soi tươi huyết trắng có đủ 9 trường đúng dạng', () => {
  const t = getTestType('soi-tuoi-huyet-trang');
  assert.strictEqual(t.fields.length, 9);
  const byKey = Object.fromEntries(t.fields.map((f) => [f.key, f]));
  assert.deepStrictEqual(byKey.nam.levels, ['(+)', '(++)', '(+++)']);
  assert.deepStrictEqual(byKey.tapTrung.levels, ['(+)', '(++)', '(+++)']);
  assert.deepStrictEqual(byKey.trichomonas.levels, ['(+)', '(++)', '(+++)']);
  assert.deepStrictEqual(byKey.hongCau.levels, ['(+)', '(++)', '(+++)']);
  assert.deepStrictEqual(byKey.clueCell.levels, ['(+)']);
  assert.deepStrictEqual(byKey.lactobacilli.levels, ['(+)', '(++)']);
  assert.strictEqual(byKey.bachCau.type, 'text');
  assert.strictEqual(byKey.teBao.type, 'text');
  assert.strictEqual(byKey.khac.type, 'text');
});

test('SP có 4 trường: 2 chips 3 mức + Ký sinh trùng + Khác', () => {
  const t = getTestType('sp');
  assert.strictEqual(t.fields.length, 4);
  const byKey = Object.fromEntries(t.fields.map((f) => [f.key, f]));
  assert.deepStrictEqual(byKey.hongCau.levels, ['(+)', '(++)', '(+++)']);
  assert.deepStrictEqual(byKey.bachCau.levels, ['(+)', '(++)', '(+++)']);
  assert.strictEqual(byKey.kySinhTrung.type, 'text');
  assert.strictEqual(byKey.khac.type, 'text');
});

test('3 loại đơn + Máu ẩn: mỗi loại 1 trường Kết quả dạng text', () => {
  ['cao-tim-nam', 'soi-muc-tau-dnt', 'soi-tinh-the-dich', 'mau-an'].forEach((id) => {
    const t = getTestType(id);
    assert.strictEqual(t.fields.length, 1, id);
    assert.strictEqual(t.fields[0].key, 'ketQua');
    assert.strictEqual(t.fields[0].type, 'text');
  });
});

/* ---------- Kiểm tra hợp lệ ---------- */
test('thiếu ID Xét Nghiệm -> không cho lưu', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: '   ', typeId: 'sp', results: {} });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.length >= 1);
  assert.strictEqual(s.getAll().length, 0);
});

test('loại xét nghiệm không tồn tại -> không cho lưu', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: '2611041000', typeId: 'khong-co', results: {} });
  assert.strictEqual(r.ok, false);
});

/* ---------- Thêm + lưu trữ bền ---------- */
test('thêm kết quả và đọc lại từ storage (mô phỏng tải lại trang)', () => {
  const storage = LabStore.memoryStorage();
  const s1 = LabStore.createStore(storage, getTestType);
  const r = s1.add({ testId: '2611041225', typeId: 'soi-tuoi-huyet-trang', results: { nam: '(++)' } }, D('2026-11-04T07:52:00'));
  assert.strictEqual(r.ok, true);
  const s2 = LabStore.createStore(storage, getTestType);
  assert.strictEqual(s2.getAll().length, 1);
  assert.strictEqual(s2.getAll()[0].testId, '2611041225');
  assert.strictEqual(s2.getAll()[0].results.nam, '(++)');
});

/* ---------- Trạng thái (đặc tả F5) ---------- */
test('chưa nhập trường kết quả nào -> Chưa kết quả (ghi chú không tính)', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'A1', typeId: 'sp', results: { hongCau: '', kySinhTrung: '  ' }, note: 'có ghi chú' });
  assert.strictEqual(s.statusOf(r.record), 'no-result');
});

test('có kết quả, chưa phát hành -> Chờ phát hành', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'A2', typeId: 'sp', results: { hongCau: '(+)' } });
  assert.strictEqual(s.statusOf(r.record), 'pending-release');
});

test('có kết quả + ngày giờ phát hành -> Đã phát hành', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'A3', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, releaseAt: '2026-11-04T09:00:00.000Z' });
  assert.strictEqual(s.statusOf(r.record), 'released');
});

/* ---------- Sửa / Xóa ---------- */
test('sửa kết quả làm đổi trạng thái; điền phát hành thì rời nhóm chờ', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'A4', typeId: 'mau-an', results: {} });
  assert.strictEqual(s.statusOf(r.record), 'no-result');
  const u1 = s.update(r.record.uid, { results: { ketQua: 'Dương tính' } });
  assert.strictEqual(u1.ok, true);
  assert.strictEqual(s.statusOf(u1.record), 'pending-release');
  const u2 = s.update(r.record.uid, { releaseAt: '2026-11-04T10:00:00.000Z' });
  assert.strictEqual(s.statusOf(u2.record), 'released');
  const bad = s.update('uid-khong-ton-tai', { results: {} });
  assert.strictEqual(bad.ok, false);
});

test('sửa mà xóa trắng ID -> bị chặn; xóa bản ghi hoạt động đúng', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'A5', typeId: 'sp', results: { bachCau: '(+)' } });
  const bad = s.update(r.record.uid, { testId: ' ' });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(s.remove('khong-co'), false);
  assert.strictEqual(s.remove(r.record.uid), true);
  assert.strictEqual(s.getAll().length, 0);
});

/* ---------- Lọc / tìm kiếm ---------- */
test('lọc theo ID (một phần, không phân biệt hoa thường), loại, trạng thái, ngày', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  s.add({ testId: '2611041225', typeId: 'soi-tuoi-huyet-trang', results: { nam: '(+)' } }, D('2026-11-04T07:52:00'));
  s.add({ testId: '2611041050', typeId: 'soi-tuoi-huyet-trang', results: {} }, D('2026-11-04T07:55:00'));
  s.add({ testId: '2611041238', typeId: 'sp', results: { hongCau: '(+++)' }, releaseAt: '2026-11-04T08:30:00.000Z' }, D('2026-11-04T07:58:00'));
  s.add({ testId: '2611039999', typeId: 'sp', results: { khac: 'x' } }, D('2026-11-03T15:00:00'));

  assert.strictEqual(s.filter(null, { query: '41225' }).length, 1);
  assert.strictEqual(s.filter(null, { query: '261104' }).length, 3);
  assert.strictEqual(s.filter(null, { typeId: 'sp' }).length, 2);
  assert.strictEqual(s.filter(null, { status: 'no-result' }).length, 1);
  assert.strictEqual(s.filter(null, { status: 'pending-release' }).length, 2);
  assert.strictEqual(s.filter(null, { status: 'released' }).length, 1);
  assert.strictEqual(s.filter(null, { from: '2026-11-04', to: '2026-11-04' }).length, 3);
  assert.strictEqual(s.filter(null, { from: '2026-11-03', to: '2026-11-03' }).length, 1);
  assert.strictEqual(s.filter(null, { typeId: 'sp', from: '2026-11-04', to: '2026-11-04' }).length, 1);
});

test('lọc theo khoảng giờ nhận mẫu / có kết quả / phát hành + mẫu hẹn lại (v90)', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  /* A: nhận 07:30, có KQ 08:15, phát hành 09:00 */
  s.add({ testId: 'H1', typeId: 'sp', results: { hongCau: '(+)' }, resultAt: '2026-11-04T08:15:00', releaseAt: '2026-11-04T09:00:00' }, D('2026-11-04T07:30:00'));
  /* B: nhận 23:30 (ca đêm), có KQ 23:50, chưa phát hành */
  s.add({ testId: 'H2', typeId: 'sp', results: { hongCau: '(++)' }, resultAt: '2026-11-04T23:50:00' }, D('2026-11-04T23:30:00'));
  /* C: nhận 12:00, chưa có kết quả */
  s.add({ testId: 'H3', typeId: 'sp', results: {} }, D('2026-11-04T12:00:00'));
  /* E: mẫu hẹn lại, nhận 08:00 */
  const e = s.add({ testId: 'H4', typeId: 'sp', results: {} }, D('2026-11-04T08:00:00'));
  s.update(e.record.uid, { deferReason: 'hut-mau', deferNote: '', deferAt: '2026-11-04T08:05:00' });

  const ids = (c) => s.filter(null, c).map((r) => r.testId).sort().join(',');
  assert.strictEqual(ids({ recvFrom: '07:00', recvTo: '09:00' }), 'H1,H4');
  assert.strictEqual(ids({ recvFrom: '22:00', recvTo: '06:00' }), 'H2');      // khoảng qua nửa đêm (ca đêm)
  assert.strictEqual(ids({ recvFrom: '12:00' }), 'H2,H3');                    // chỉ đặt giờ từ
  assert.strictEqual(ids({ resultFrom: '08:00', resultTo: '09:00' }), 'H1');  // C chưa có KQ -> bị loại
  assert.strictEqual(ids({ relFrom: '08:30', relTo: '09:30' }), 'H1');
  assert.strictEqual(ids({ relFrom: '00:00', relTo: '23:59' }), 'H1');       // chưa phát hành -> bị loại
  assert.strictEqual(ids({ defer: 'only' }), 'H4');
  assert.strictEqual(ids({ defer: 'none' }), 'H1,H2,H3');
  assert.strictEqual(ids({}), 'H1,H2,H3,H4');                                 // không đặt gì = tất cả
});

/* ---------- Chặn trùng ID + loại XN ---------- */
test('cùng ID + cùng loại XN -> báo Đã tồn tại, không cho nhập', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r1 = s.add({ testId: '2611041225', typeId: 'sp', results: { hongCau: '(+)' } });
  assert.strictEqual(r1.ok, true);
  const r2 = s.add({ testId: '2611041225', typeId: 'sp', results: { hongCau: '(++)' } });
  assert.strictEqual(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.includes('Đã tồn tại')));
  assert.strictEqual(s.getAll().length, 1);
  assert.ok(s.findDuplicate({ testId: '2611041225', typeId: 'sp' }));
  assert.strictEqual(s.findDuplicate({ testId: '2611041225', typeId: 'mau-an' }), null);
});

test('cùng ID nhưng khác loại XN -> vẫn nhập được; khác ID cùng loại -> được', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  assert.strictEqual(s.add({ testId: 'X1', typeId: 'sp', results: {} }).ok, true);
  assert.strictEqual(s.add({ testId: 'X1', typeId: 'mau-an', results: {} }).ok, true);
  assert.strictEqual(s.add({ testId: 'X2', typeId: 'sp', results: {} }).ok, true);
  assert.strictEqual(s.getAll().length, 3);
});

/* ---------- v119: gần trùng (khác đúng 1 ký tự) — dấu hiệu OCR đọc nhầm ---------- */
test('findNearDuplicate: khác đúng 1 ký tự + cùng loại -> trúng; các trường hợp còn lại -> null', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  assert.strictEqual(s.add({ testId: '2611264734', typeId: 'sp', results: {} }).ok, true);
  /* ca thực tế 26/11/2026: OCR đọc 2611264734 thành 2511264734 (sai 1 số) */
  const near = s.findNearDuplicate({ testId: '2511264734', typeId: 'sp' });
  assert.ok(near && near.testId === '2611264734', 'khác 1 ký tự cùng loại phải báo gần trùng');
  assert.strictEqual(s.findNearDuplicate({ testId: '2611264734', typeId: 'sp' }), null, 'trùng khớp hoàn toàn là việc của findDuplicate, không phải gần trùng');
  assert.strictEqual(s.findNearDuplicate({ testId: '2511264700', typeId: 'sp' }), null, 'khác 3 ký tự thì không phải gần trùng');
  assert.strictEqual(s.findNearDuplicate({ testId: '251126473', typeId: 'sp' }), null, 'khác độ dài thì không phải gần trùng');
  assert.strictEqual(s.findNearDuplicate({ testId: '2511264734', typeId: 'mau-an' }), null, 'khác loại XN thì không phải gần trùng (cùng ID khác loại vẫn hợp lệ)');
  assert.strictEqual(s.findNearDuplicate({ testId: '', typeId: 'sp' }), null, 'ID rỗng -> null');
});

test('sửa: đổi sang ID+loại đã có của bản ghi khác -> bị chặn; sửa chính bản ghi đó -> được', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const a = s.add({ testId: 'Y1', typeId: 'sp', results: {} }).record;
  const b = s.add({ testId: 'Y2', typeId: 'mau-an', results: {} }).record;
  const clash = s.update(b.uid, { testId: 'Y1', typeId: 'sp' });
  assert.strictEqual(clash.ok, false);
  const self = s.update(a.uid, { results: { hongCau: '(+++)' } });
  assert.strictEqual(self.ok, true);
  assert.strictEqual(s.statusOf(self.record), 'pending-release');
});

test('timerEndsAt (đồng hồ bấm giờ): lưu khi thêm, giữ nguyên khi sửa trường khác, xóa khi đặt null', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const ends = new Date(Date.now() + 20 * 60000).toISOString();
  const a = s.add({ testId: 'T1', typeId: 'mau-an', results: {}, timerEndsAt: ends });
  assert.ok(a.ok);
  assert.strictEqual(a.record.timerEndsAt, ends);
  const u = s.update(a.record.uid, { note: 'ghi chú' });
  assert.ok(u.ok);
  assert.strictEqual(u.record.timerEndsAt, ends, 'sửa trường khác không được làm mất đồng hồ');
  const c = s.update(a.record.uid, { timerEndsAt: null });
  assert.ok(c.ok);
  assert.strictEqual(c.record.timerEndsAt, null);
});

/* ---------- Thống kê thời gian trả kết quả (F10) ---------- */
test('tatStats: chỉ tính mẫu đã phát hành, cho trung bình/min/max đúng; rỗng thì count 0', () => {
  const t0 = '2026-11-04T08:00:00.000Z';
  const plus = (iso, min) => new Date(new Date(iso).getTime() + min * 60000).toISOString();
  const stats = LabStore.tatStats([
    { createdAt: t0, releaseAt: plus(t0, 30) },
    { createdAt: t0, releaseAt: plus(t0, 90) },
    { createdAt: t0, releaseAt: null },
    { createdAt: t0, releaseAt: plus(t0, -5) },
  ]);
  assert.strictEqual(stats.count, 2);
  assert.strictEqual(stats.avgMinutes, 60);
  assert.strictEqual(stats.minMinutes, 30);
  assert.strictEqual(stats.maxMinutes, 90);
  assert.deepStrictEqual(LabStore.tatStats([]), { count: 0, avgMinutes: null, minMinutes: null, maxMinutes: null });
});

/* ---------- Sao lưu / phục hồi (F8) ---------- */
test('sao lưu: xuất JSON rồi phục hồi vào kho trống cho lại đúng dữ liệu (kể cả hẹn giờ + phát hành)', () => {
  const s1 = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const ends = new Date(Date.now() + 20 * 60000).toISOString();
  s1.add({ testId: 'BK1', typeId: 'mau-an', results: {}, timerEndsAt: ends });
  s1.add({ testId: 'BK2', typeId: 'sp', results: { hongCau: '(+)' }, releaseAt: '2026-11-04T09:00:00.000Z' });
  const text = s1.exportBackup(D('2026-11-04T10:00:00+07:00'));
  const meta = JSON.parse(text);
  assert.strictEqual(meta.app, 'LabEntry');
  assert.strictEqual(meta.records.length, 2);
  const s2 = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const res = s2.importBackup(text);
  assert.strictEqual(res.count, 2);
  const all = s2.getAll();
  const bk1 = all.find((r) => r.testId === 'BK1');
  const bk2 = all.find((r) => r.testId === 'BK2');
  assert.strictEqual(bk1.timerEndsAt, ends, 'hẹn giờ phải còn nguyên sau phục hồi');
  assert.strictEqual(bk2.results.hongCau, '(+)');
  assert.strictEqual(s2.statusOf(bk2), 'released');
});

test('phục hồi THAY TOÀN BỘ dữ liệu hiện tại, không trộn với dữ liệu cũ', () => {
  const sA = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  sA.add({ testId: 'A-ONLY', typeId: 'sp', results: {} });
  const backup = sA.exportBackup();
  const sB = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  sB.add({ testId: 'B-OLD', typeId: 'sp', results: {} });
  sB.importBackup(backup);
  assert.deepStrictEqual(sB.getAll().map((r) => r.testId), ['A-ONLY'], 'dữ liệu cũ B-OLD phải bị thay hẳn');
});

test('file sao lưu hỏng/không hợp lệ bị từ chối và dữ liệu hiện tại không đổi', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  s.add({ testId: 'KEEP', typeId: 'sp', results: {} });
  assert.throws(() => s.importBackup('{khong phai json'), /JSON/);
  assert.throws(() => s.importBackup(JSON.stringify({ records: [{ testId: 'X', typeId: 'loai-la' }] })), /loại xét nghiệm không hợp lệ/);
  assert.throws(() => s.importBackup(JSON.stringify({ records: [
    { testId: 'DUP', typeId: 'sp', results: {} },
    { testId: 'DUP', typeId: 'sp', results: {} },
  ] })), /trùng ID/);
  assert.throws(() => s.importBackup(JSON.stringify({ foo: 1 })), /danh sách bản ghi/);
  assert.deepStrictEqual(s.getAll().map((r) => r.testId), ['KEEP'], 'phục hồi thất bại không được đụng vào dữ liệu hiện tại');
});

test('gộp dữ liệu: chỉ thêm mẫu chưa có, mẫu trùng ID + loại bị bỏ qua, bản ghi trên máy giữ nguyên', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  s.add({ testId: 'M1', typeId: 'sp', results: { hongCau: '(+)' } });
  const other = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  other.add({ testId: 'M1', typeId: 'sp', results: {} });
  other.add({ testId: 'M2', typeId: 'sp', results: {} });
  other.add({ testId: 'M1', typeId: 'mau-an', results: {} });
  const res = s.mergeBackup(other.exportBackup());
  assert.deepStrictEqual(res, { added: 2, skipped: 1 });
  assert.strictEqual(s.getAll().length, 3);
  const m1 = s.getAll().find((r) => r.testId === 'M1' && r.typeId === 'sp');
  assert.strictEqual(m1.results.hongCau, '(+)', 'bản ghi đang có trên máy không được bị bản trong file đè khi gộp');
});

test('gộp dữ liệu: file hỏng bị từ chối và dữ liệu hiện tại không đổi', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  s.add({ testId: 'KEEP2', typeId: 'sp', results: {} });
  assert.throws(() => s.mergeBackup('{hỏng'));
  assert.deepStrictEqual(s.getAll().map((r) => r.testId), ['KEEP2']);
});

test('dấu KTV (v27): add/update lưu 3 tên; file sao lưu CŨ không có dấu thì phục hồi cho dấu rỗng, file MỚI giữ nguyên dấu', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'KTV1', typeId: 'sp', results: {}, receiver: 'Nguyễn Văn A' });
  assert.strictEqual(r.record.receiver, 'Nguyễn Văn A');
  assert.strictEqual(r.record.performer, '', 'chưa truyền thì dấu là chuỗi rỗng');
  const u = s.update(r.record.uid, { performer: 'Lê Thị Bình', releaser: 'Phạm Văn Cường' });
  assert.strictEqual(u.record.performer, 'Lê Thị Bình');
  assert.strictEqual(u.record.receiver, 'Nguyễn Văn A', 'update không truyền receiver thì giữ nguyên');
  const parsed = s.parseBackup(s.exportBackup());
  assert.strictEqual(parsed.records[0].releaser, 'Phạm Văn Cường', 'dấu đi theo file sao lưu');
  const oldFile = JSON.stringify({ app: 'LabEntry', version: 1, records: [{ uid: 'x1', testId: 'OLD1', typeId: 'sp', results: {}, note: '', releaseAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  const parsedOld = s.parseBackup(oldFile);
  assert.strictEqual(parsedOld.records[0].receiver, '', 'file cũ thiếu dấu -> mặc định rỗng, không lỗi');
  assert.strictEqual(parsedOld.records[0].performer, '');
  assert.strictEqual(parsedOld.records[0].releaser, '');
});

test('mẫu khẩn STAT (F24): add lưu cờ urgent; update không truyền thì giữ cờ, truyền thì đổi; sao lưu mang theo cờ, file cũ thiếu cờ -> false', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r1 = s.add({ testId: 'STAT1', typeId: 'sp', results: {}, urgent: true });
  assert.strictEqual(r1.record.urgent, true);
  const r2 = s.add({ testId: 'STAT2', typeId: 'sp', results: {} });
  assert.strictEqual(r2.record.urgent, false, 'không truyền urgent -> mặc định false');
  const u1 = s.update(r1.record.uid, { note: 'sửa ghi chú' });
  assert.strictEqual(u1.record.urgent, true, 'update không truyền urgent thì giữ nguyên cờ');
  const u2 = s.update(r1.record.uid, { urgent: false });
  assert.strictEqual(u2.record.urgent, false, 'update truyền urgent=false thì bỏ khẩn');
  const u3 = s.update(r2.record.uid, { urgent: true });
  assert.strictEqual(u3.record.urgent, true, 'update truyền urgent=true thì bật khẩn');
  const parsed = s.parseBackup(s.exportBackup());
  assert.strictEqual(parsed.records.find((x) => x.testId === 'STAT2').urgent, true, 'cờ khẩn đi theo file sao lưu');
  const oldFile = JSON.stringify({ app: 'LabEntry', version: 1, records: [{ uid: 'x9', testId: 'OLD9', typeId: 'sp', results: {}, note: '', releaseAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  assert.strictEqual(s.parseBackup(oldFile).records[0].urgent, false, 'file cũ thiếu cờ -> urgent=false, không lỗi');
});

test('mẫu hẹn lại (F37): add mặc định không hẹn; update đặt/giữ dấu hẹn; sao lưu mang theo, lý do lạ -> rỗng, file cũ -> không hẹn', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r1 = s.add({ testId: 'HEN1', typeId: 'sp', results: {} });
  assert.strictEqual(r1.record.deferReason, '', 'không truyền -> mặc định không hẹn lại');
  assert.strictEqual(r1.record.deferNote, '');
  assert.strictEqual(r1.record.deferAt, null);
  const at = new Date().toISOString();
  const u1 = s.update(r1.record.uid, { deferReason: 'hut-mau', deferNote: 'thiếu mẫu', deferAt: at });
  assert.strictEqual(u1.record.deferReason, 'hut-mau', 'update đặt được lý do hẹn');
  assert.strictEqual(u1.record.deferNote, 'thiếu mẫu');
  assert.strictEqual(u1.record.deferAt, at);
  const u2 = s.update(r1.record.uid, { note: 'sửa ghi chú khác' });
  assert.strictEqual(u2.record.deferReason, 'hut-mau', 'update không truyền thì giữ nguyên dấu hẹn');
  const u3 = s.update(r1.record.uid, { deferReason: '', deferNote: '', deferAt: null });
  assert.strictEqual(u3.record.deferReason, '', 'truyền rỗng thì bỏ hẹn');
  s.update(r1.record.uid, { deferReason: 'khong-dat', deferNote: 'lấy lại', deferAt: at });
  const parsed = s.parseBackup(s.exportBackup());
  assert.strictEqual(parsed.records[0].deferReason, 'khong-dat', 'dấu hẹn đi theo file sao lưu');
  assert.strictEqual(parsed.records[0].deferNote, 'lấy lại');
  const badFile = JSON.stringify({ app: 'LabEntry', version: 1, records: [{ uid: 'x7', testId: 'HENX', typeId: 'sp', results: {}, deferReason: 'ly-do-la', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  assert.strictEqual(s.parseBackup(badFile).records[0].deferReason, '', 'lý do lạ trong file -> coi như không hẹn, không lỗi');
  const oldFile = JSON.stringify({ app: 'LabEntry', version: 1, records: [{ uid: 'x8', testId: 'HENOLD', typeId: 'sp', results: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  assert.strictEqual(s.parseBackup(oldFile).records[0].deferReason, '', 'file cũ không có trường hẹn -> không hẹn');
});

test('giờ lưu kết quả (F38): add có kết quả thì đóng dấu, chưa có thì null; update có kết quả cập nhật dấu, xóa hết kết quả thì xóa dấu, không đụng kết quả thì giữ; sao lưu mang theo, file cũ -> null', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r0 = s.add({ testId: 'KQ0', typeId: 'sp', results: {} });
  assert.strictEqual(r0.record.resultAt, null, 'tạo mới chưa có kết quả -> resultAt null');
  const r1 = s.add({ testId: 'KQ1', typeId: 'sp', results: { hongCau: '1+' } });
  assert.ok(r1.record.resultAt, 'tạo mới đã có kết quả -> đóng dấu giờ lưu');
  const stamp1 = r1.record.resultAt;
  const u1 = s.update(r1.record.uid, { note: 'sửa ghi chú, không đụng kết quả' });
  assert.strictEqual(u1.record.resultAt, stamp1, 'update không truyền results -> giữ nguyên dấu giờ');
  const u2 = s.update(r1.record.uid, { results: { hongCau: '2+' } });
  assert.ok(u2.record.resultAt >= stamp1, 'update CÓ kết quả -> dấu giờ được cập nhật');
  const u3 = s.update(r1.record.uid, { results: {} });
  assert.strictEqual(u3.record.resultAt, null, 'xóa hết kết quả -> xóa dấu giờ');
  s.update(r1.record.uid, { results: { bachCau: '3+' } });
  const parsed = s.parseBackup(s.exportBackup());
  const rec = parsed.records.find((r) => r.testId === 'KQ1');
  assert.ok(rec.resultAt, 'dấu giờ lưu kết quả đi theo file sao lưu');
  assert.strictEqual(rec.resultAt, s.getByUid(r1.record.uid).resultAt);
  const oldFile = JSON.stringify({ app: 'LabEntry', version: 1, records: [{ uid: 'x9', testId: 'KQOLD', typeId: 'sp', results: { hongCau: '1+' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  assert.strictEqual(s.parseBackup(oldFile).records[0].resultAt, null, 'file cũ không có trường -> resultAt null (in sổ để trống giờ thực hiện)');
});
/* ---------- Đồng bộ LAN (v87): móc của kho dữ liệu + SHA-256 ---------- */
test('v87: SHA-256 thuần JS giống hệt crypto của Node (kể cả ranh giới đệm 55/56/63/64 byte, tiếng Việt, chuỗi dài)', () => {
  const nodeCrypto = require('node:crypto');
  const cases = ['', 'a', 'abc', 'muối:123456', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(63), 'x'.repeat(64), 'x'.repeat(119), 'x'.repeat(5000), 'Tiếng Việt có dấu ✓ 🧪'];
  cases.forEach((t) => assert.strictEqual(LabStore.sha256Hex(t), nodeCrypto.createHash('sha256').update(t, 'utf8').digest('hex'), 'độ dài ' + t.length));
});

test('v87: onChange báo đúng create/update/delete (trước/sau), không báo khi thao tác bị từ chối; applyRemote/removeLocal KHÔNG báo', () => {
  const events = [];
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType, { onChange: (e) => events.push(e) });
  const r = s.add({ testId: 'EV1', typeId: 'sp', results: {} }, D('2026-11-13T08:00:00Z'));
  s.update(r.record.uid, { note: 'n' });
  assert.deepStrictEqual(events.map((e) => e.kind), ['create', 'update']);
  assert.strictEqual(events[1].before.note, '');
  assert.strictEqual(events[1].after.note, 'n');
  assert.ok(!s.add({ testId: 'EV1', typeId: 'sp', results: {} }).ok, 'trùng bị từ chối');
  assert.strictEqual(events.length, 2, 'thao tác bị từ chối không phát sự kiện');
  s.applyRemote([Object.assign({}, s.getByUid(r.record.uid), { rv: 5, note: 'từ máy chủ' })]);
  assert.strictEqual(s.getByUid(r.record.uid).note, 'từ máy chủ');
  assert.strictEqual(s.getByUid(r.record.uid).rv, 5);
  s.applyRemote([{ uid: 'moi1', testId: 'EV2', typeId: 'sp', results: {}, rv: 1, createdAt: '2026-11-13T08:00:00Z', updatedAt: '2026-11-13T08:00:00Z' }]);
  assert.strictEqual(s.getAll().length, 2, 'applyRemote thêm bản ghi mới (không kiểm tra trùng cục bộ)');
  s.applyRemote([{ uid: 'moi1', deleted: true }]);
  assert.strictEqual(s.getAll().length, 1);
  s.removeLocal(r.record.uid);
  assert.strictEqual(s.getAll().length, 0);
  assert.strictEqual(events.length, 2, 'dữ liệu từ máy chủ không bị gửi ngược lại');
  s.remove('khong-co');
  assert.strictEqual(events.length, 2);
});

test('v87: remove báo delete kèm bản ghi trước khi xóa; mergeBackup báo create cho từng mẫu thêm; clearSyncMeta xóa rv/seq', () => {
  const events = [];
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType, { onChange: (e) => events.push(e) });
  const r = s.add({ testId: 'EV3', typeId: 'sp', results: {} });
  s.remove(r.record.uid);
  assert.strictEqual(events[events.length - 1].kind, 'delete');
  assert.strictEqual(events[events.length - 1].before.testId, 'EV3');
  const file = JSON.stringify({ records: [{ uid: 'f1', testId: 'F1', typeId: 'sp', results: {} }, { uid: 'f2', testId: 'F2', typeId: 'sp', results: {} }] });
  events.length = 0;
  s.mergeBackup(file);
  assert.deepStrictEqual(events.map((e) => e.kind), ['create', 'create']);
  s.applyRemote([Object.assign({}, s.getByUid('f1'), { rv: 3, seq: 9 })]);
  s.clearSyncMeta();
  assert.ok(s.getAll().every((x) => x.rv === undefined && x.seq === undefined));
});

/* ---------- v117/v118: KSK 3 danh mục riêng + mẫu từ chối + chuyển đổi SP → KSK ---------- */
test('v118: KSK là 3 loại hệ thống RIÊNG (NT / SH-MD / CTM), mỗi loại đúng 1 trường tick', () => {
  const cases = [
    ['ksk-nuoc-tieu', 'KSK nước tiểu', 'nt'],
    ['ksk-shmd', 'KSK máu ống SH-MD', 'shmd'],
    ['ksk-ctm', 'KSK ống CTM', 'ctm'],
  ];
  cases.forEach(([id, name, key]) => {
    const t = getTestType(id);
    assert.ok(t, 'có loại ' + id);
    assert.strictEqual(t.name, name);
    assert.strictEqual(t.builtin, true);
    assert.ok(!t.composite, id + ' không còn là loại gói');
    assert.deepStrictEqual(t.fields.map((f) => f.key), [key]);
    assert.strictEqual(t.fields[0].type, 'tick');
  });
});

test('v118: loại tick — chưa tick là chưa kết quả, tick "Đã có KQ" là chờ phát hành, bỏ tick quay lại', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'KSK1', typeId: 'ksk-nuoc-tieu', results: {} }, D('2026-11-24T02:00:00.000Z'));
  assert.strictEqual(s.hasResult(r.record), false);
  assert.strictEqual(s.statusOf(r.record), 'no-result');
  assert.strictEqual(r.record.resultAt, null);
  const u1 = s.update(r.record.uid, { results: { nt: 'Đã có KQ' } }, D('2026-11-24T03:00:00.000Z'));
  assert.strictEqual(s.hasResult(u1.record), true, 'tick là có kết quả');
  assert.strictEqual(s.statusOf(u1.record), 'pending-release');
  assert.strictEqual(u1.record.resultAt, '2026-11-24T03:00:00.000Z');
  const u2 = s.update(r.record.uid, { releaseAt: '2026-11-24T04:00:00.000Z' });
  assert.strictEqual(s.statusOf(u2.record), 'released');
  const u3 = s.update(r.record.uid, { results: { nt: '' } }, D('2026-11-24T05:00:00.000Z'));
  assert.strictEqual(s.statusOf(u3.record), 'no-result', 'bỏ tick -> quay về chưa kết quả');
  assert.strictEqual(u3.record.resultAt, null);
});

test('v118: cùng ID nhận được ở CẢ 3 danh mục KSK khác nhau; chỉ trùng ID + trùng loại mới bị chặn', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const id = '2611234968';
  const a = s.add({ testId: id, typeId: 'ksk-nuoc-tieu', results: {} });
  const b = s.add({ testId: id, typeId: 'ksk-shmd', results: {} });
  const c = s.add({ testId: id, typeId: 'ksk-ctm', results: {} });
  assert.ok(a.ok && b.ok && c.ok, '3 danh mục khác nhau cùng ID đều nhận được');
  assert.strictEqual(s.getAll().length, 3);
  const dup = s.add({ testId: id, typeId: 'ksk-shmd', results: {} });
  assert.strictEqual(dup.ok, false, 'trùng ID + trùng loại bị chặn');
  assert.ok(s.findDuplicate({ testId: id, typeId: 'ksk-ctm' }), 'findDuplicate theo cặp ID + loại');
  assert.strictEqual(s.findDuplicate({ testId: id, typeId: 'sp' }), null, 'khác loại thì không tính trùng');
});

test('v117: loại thường không đổi ngữ nghĩa — 1 trường có giá trị là có kết quả', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: 'SP1', typeId: 'sp', results: { kySinhTrung: 'Âm tính' } });
  assert.strictEqual(s.hasResult(r.record), true);
  assert.strictEqual(s.statusOf(r.record), 'pending-release');
});

test('v117: mẫu từ chối — add mặc định không từ chối; update đặt/giữ dấu; lọc only/none', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const a = s.add({ testId: 'RJ1', typeId: 'sp', results: {} });
  const b = s.add({ testId: 'RJ2', typeId: 'sp', results: {} });
  assert.strictEqual(a.record.rejectReason, '');
  assert.strictEqual(a.record.rejectNote, '');
  assert.strictEqual(a.record.rejectAt, null);
  const u = s.update(a.record.uid, { rejectReason: 'khong-dat', rejectNote: 'ống vỡ', rejectAt: '2026-11-24T02:00:00.000Z' });
  assert.strictEqual(u.record.rejectReason, 'khong-dat');
  assert.strictEqual(u.record.rejectNote, 'ống vỡ');
  const u2 = s.update(a.record.uid, { note: 'sửa ghi chú' });
  assert.strictEqual(u2.record.rejectReason, 'khong-dat', 'update không truyền -> giữ nguyên dấu từ chối');
  const ids = (c) => s.filter(null, c).map((r) => r.testId).join(',');
  assert.strictEqual(ids({ reject: 'only' }), 'RJ1');
  assert.strictEqual(ids({ reject: 'none' }), 'RJ2');
  assert.strictEqual(ids({}), 'RJ1,RJ2');
  const u3 = s.update(a.record.uid, { rejectReason: '', rejectNote: '', rejectAt: null });
  assert.strictEqual(u3.record.rejectReason, '', 'bỏ từ chối được');
  assert.strictEqual(ids({ reject: 'only' }), '');
});

test('v117: dấu từ chối đi theo sao lưu; lý do lạ -> rỗng; file cũ không có trường -> mặc định không từ chối', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const file = JSON.stringify({ records: [
    { uid: 'x1', testId: 'BK1', typeId: 'sp', results: {}, rejectReason: 'khong-du-mau', rejectNote: 'hụt', rejectAt: '2026-11-24T02:00:00.000Z', createdAt: '2026-11-24T01:00:00.000Z' },
    { uid: 'x2', testId: 'BK2', typeId: 'sp', results: {}, rejectReason: 'ly-do-la', createdAt: '2026-11-24T01:00:00.000Z' },
    { uid: 'x3', testId: 'BK3', typeId: 'sp', results: {}, createdAt: '2026-11-24T01:00:00.000Z' },
  ] });
  const parsed = s.parseBackup(file);
  assert.strictEqual(parsed.records[0].rejectReason, 'khong-du-mau');
  assert.strictEqual(parsed.records[0].rejectNote, 'hụt');
  assert.strictEqual(parsed.records[0].rejectAt, '2026-11-24T02:00:00.000Z');
  assert.strictEqual(parsed.records[1].rejectReason, '', 'lý do lạ bị loại');
  assert.strictEqual(parsed.records[2].rejectReason, '');
  assert.strictEqual(parsed.records[2].rejectAt, null);
});

test('v117: chuyển đổi SP -> KSK ở tầng store — đổi loại + xóa kết quả đỡ + gỡ phát hành, giữ ID/giờ nhận/người nhận', () => {
  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const r = s.add({ testId: '2611234968', typeId: 'sp', results: { kySinhTrung: 'Âm tính' }, receiver: 'NTCM', performer: 'NTCM' }, D('2026-11-23T09:51:54.000Z'));
  s.update(r.record.uid, { releaseAt: '2026-11-23T11:29:00.000Z', releaser: 'NTCM' });
  assert.strictEqual(s.statusOf(s.getByUid(r.record.uid)), 'released');
  const cv = s.update(r.record.uid, {
    typeId: 'ksk-nuoc-tieu', results: {}, releaseAt: null, releaser: '', performer: '',
    timerEndsAt: null, deferReason: '', deferNote: '', deferAt: null, rejectReason: '', rejectNote: '', rejectAt: null,
  });
  assert.strictEqual(cv.ok, true);
  assert.strictEqual(cv.record.typeId, 'ksk-nuoc-tieu');
  assert.deepStrictEqual(cv.record.results, {});
  assert.strictEqual(cv.record.releaseAt, null);
  assert.strictEqual(cv.record.resultAt, null);
  assert.strictEqual(cv.record.receiver, 'NTCM', 'giữ người nhận');
  assert.strictEqual(cv.record.createdAt, '2026-11-23T09:51:54.000Z', 'giữ giờ nhận');
  assert.strictEqual(s.statusOf(cv.record), 'no-result', 'về trạng thái chưa kết quả để làm quy trình KSK');
});

test('v123: sửa chính tả nhãn Lactobacilli (giữ key), parseBackup đọc file sao lưu máy chủ & báo lỗi đầy bộ nhớ', () => {
  const ht = getTestType('soi-tuoi-huyet-trang');
  const fLac = ht.fields.find((f) => f.key === 'lactobacilli');
  assert.ok(fLac && fLac.label === 'Lactobacilli', 'nhãn hiển thị là Lactobacilli và giữ nguyên key');

  const s = LabStore.createStore(LabStore.memoryStorage(), getTestType);
  const srvBackup = JSON.stringify({
    app: 'LabEntry',
    kind: 'labentry-server-backup',
    exportedAt: '2026-12-01T10:00:00.000Z',
    state: {
      records: {
        u1: { uid: 'u1', testId: 'SRV-1', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, createdAt: '2026-12-01T08:00:00.000Z' },
        u2: { uid: 'u2', testId: 'SRV-DEL', typeId: 'cao-tim-nam', deleted: true, createdAt: '2026-12-01T08:05:00.000Z' },
      },
    },
  });
  const parsed = s.parseBackup(srvBackup);
  assert.strictEqual(parsed.records.length, 1, 'chỉ phục hồi bản ghi sống, bỏ bia mộ deleted');
  assert.strictEqual(parsed.records[0].testId, 'SRV-1');

  let storageErrCount = 0;
  const fullStorage = {
    getItem: () => null,
    setItem: () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; },
  };
  const sFull = LabStore.createStore(fullStorage, getTestType, { onStorageError: () => { storageErrCount += 1; } });
  const rFull = sFull.add({ testId: 'FULL-1', typeId: 'cao-tim-nam', results: {} });
  assert.strictEqual(rFull.ok, false, 'khi đầy bộ nhớ add phải trả ok:false thay vì mất ngầm');
  assert.strictEqual(storageErrCount, 1, 'phải gọi onStorageError để cảnh báo người dùng');
  assert.strictEqual(sFull.getAll().length, 0, 'không giữ bản ghi ma trong bộ nhớ khi lưu đĩa thất bại');
});

console.log('\nTỔNG: ' + passed + ' test logic đạt, 0 lỗi.');