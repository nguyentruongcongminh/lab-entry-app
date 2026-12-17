'use strict';
/* Test giao diện thật bằng jsdom: nạp index.html + 3 file JS, thao tác như người dùng.
   Chạy: node tests/ui.test.js  (cần jsdom: npm install --prefix tests jsdom) */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

let passed = 0;
const failures = [];
/* Runner nối tiếp (rà soát v41): mỗi test phải CHẠY XONG (kể cả phần bất đồng bộ)
   mới tới test tiếp theo, và lỗi được ghi nhận thay vì nuốt mất. Trước đây test()
   gọi fn() mà không chờ nên mọi khẳng định nằm sau điểm await đầu tiên của các
   test async (đặc biệt là các luồng PIN) chưa từng thực sự chạy. */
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
const todayCode = (tail, hyphen) => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return String(d.getFullYear()).slice(-2) + p(d.getMonth() + 1) + p(d.getDate()) + (hyphen ? '-' : '') + tail;
};

(async () => {
  const htmlPath = path.join(__dirname, '..', 'lab-entry-single.html');
  /* jsdom coi file:// là origin mờ nên localStorage gốc bị chặn (SecurityError) —
     thay bằng bản nhớ tạm trong bộ nhớ để app chạy đúng như trên trình duyệt thật,
     đồng thời gieo sẵn dữ liệu qua beforeParse */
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
  /* Bỏ hậu tố ?v=N ở địa chỉ file khi nạp vào jsdom (bản thật trên web giữ nguyên để chống cache cũ) */
  const htmlText = fs.readFileSync(htmlPath, 'utf8').replace(/\?v=\d+/g, '');
  const dom = new JSDOM(htmlText, {
    url: 'file://' + htmlPath,
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    /* v41 (F22): cổng KTV trực áp dụng toàn cục — gieo sẵn một KTV đang trực
       trước khi app chạy, để các test thao tác dữ liệu không bị chặn */
    beforeParse(w) {
      shimStorage(w, {
        'labentry.staff.v1': JSON.stringify([{ name: 'KTV Kiểm Tra', salt: 'test', pinHash: 'testhash' }]),
        'labentry.operator.v1': 'KTV Kiểm Tra',
      });
    },
  });
  const { window } = dom;
  const { document } = window;
  /* Chờ app khởi tạo xong thật rồi mới test: các file JS ngoài nạp bất đồng bộ,
     chờ tới khi dropdown loại XN có options (dấu hiệu init đã chạy). */
  for (let i = 0; i < 60 && document.getElementById('select-type').options.length === 0; i++) await sleep(50);
  assert.ok(document.getElementById('select-type').options.length > 0, 'app phải khởi tạo xong trước khi test');
  window.confirm = () => true;
  window.scrollTo = () => {};

  /* Phiên riêng cho test F22: gieo sẵn KTV + người trực qua beforeParse và chờ
     app khởi tạo xong ở cấp IIFE, để thân test chạy hoàn toàn đồng bộ (không qua
     hộp thoại PIN bất đồng bộ) */
  const dom2 = new JSDOM(htmlText, {
    url: 'file://' + htmlPath,
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(w) {
      shimStorage(w, {
        'labentry.staff.v1': JSON.stringify([{ name: 'KTV Nhật Ký', salt: 's', pinHash: 'h' }]),
        'labentry.operator.v1': 'KTV Nhật Ký',
      });
    },
  });
  const w2 = dom2.window;
  const d2 = w2.document;
  for (let i = 0; i < 60 && d2.getElementById('select-type').options.length === 0; i++) await sleep(50);
  w2.confirm = () => true;
  w2.scrollTo = () => {};
  const $2 = (id) => d2.getElementById(id);
  const setInput2 = (el, v) => { el.value = v; el.dispatchEvent(new w2.Event('input', { bubbles: true })); };
  const visible2 = (el) => !el.classList.contains('hidden');

  /* Phiên riêng cho test F24 (v43): KTV + người trực gieo sẵn như dom2, trạng thái
     sạch hoàn toàn để kiểm chứng nhắc sao lưu / khẩn / bàn giao / tự khóa / đọc to / quét tìm */
  const dom3 = new JSDOM(htmlText, {
    url: 'file://' + htmlPath,
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(w) {
      shimStorage(w, {
        'labentry.staff.v1': JSON.stringify([{ name: 'KTV V43', salt: 's', pinHash: 'h' }]),
        'labentry.operator.v1': 'KTV V43',
      });
    },
  });
  const w3 = dom3.window;
  /* jsdom 30 không còn cho đặt userAgent qua tùy chọn khởi tạo — ghi đè trực tiếp
     để phiên này đóng vai điện thoại Android (từ v45 nút nhắc Lịch chỉ hiện trên di động) */
  try {
    Object.defineProperty(w3.navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (Linux; Android 14; SM-S948B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0',
    });
  } catch (e) { /* không ghi đè được thì test F25 sẽ bắt lỗi ở assert cổng thiết bị */ }
  const d3 = w3.document;
  for (let i = 0; i < 60 && d3.getElementById('select-type').options.length === 0; i++) await sleep(50);
  w3.confirm = () => true;
  w3.scrollTo = () => {};
  const $3 = (id) => d3.getElementById(id);
  const setInput3 = (el, v) => { el.value = v; el.dispatchEvent(new w3.Event('input', { bubbles: true })); };
  const setSelect3 = (el, v) => { el.value = v; el.dispatchEvent(new w3.Event('change', { bubbles: true })); };
  const visible3 = (el) => !el.classList.contains('hidden');
  const $ = (id) => document.getElementById(id);
  const visible = (el) => !el.classList.contains('hidden');
  const setInput = (el, v) => { el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const setSelect = (el, v) => { el.value = v; el.dispatchEvent(new window.Event('change', { bubbles: true })); };
  /* Điền PIN vào hộp thoại của app và chờ đóng (định nghĩa TRONG khối này để dùng
     đúng $/setInput cục bộ — bản ở đầu file trước đây tham chiếu ngoài phạm vi
     nên mọi lời gọi đều văng ReferenceError và phần test sau đó không chạy) */
  const nhapPinVao = async (pin) => {
    for (let i = 0; i < 60 && $('pin-modal').classList.contains('hidden'); i++) await sleep(20);
    assert.ok(!$('pin-modal').classList.contains('hidden'), 'phải hiện hộp thoại nhập PIN');
    setInput($('pin-input'), pin);
    $('btn-pin-ok').click();
    for (let i = 0; i < 60 && !$('pin-modal').classList.contains('hidden'); i++) await sleep(20);
    assert.ok($('pin-modal').classList.contains('hidden'), 'nhập đúng PIN thì hộp thoại phải đóng');
  };

  test('trang nạp xong: tab Hôm nay hiện, danh sách rỗng báo "Không có kết quả"', () => {
    assert.ok(visible($('view-today')));
    assert.ok(visible($('empty-today')));
    assert.strictEqual($('list-today').children.length, 0);
    assert.strictEqual(window.eval('LAB_CONFIG.testTypes.length'), 9);
  });

  test('mở form thêm mới: form hiện, thanh điều hướng ẩn, loại mặc định có 1 trường text', () => {
    $('fab-add').click();
    assert.ok(visible($('view-form')));
    assert.strictEqual($('bottom-nav').style.display, 'none');
    assert.strictEqual($('fields-container').querySelectorAll('[data-field]').length, 1);
    assert.ok($('created-display').textContent.length >= 19);
  });

  test('lưu khi thiếu ID -> báo lỗi, không rời form (tiêu chí 2)', () => {
    $('btn-save').click();
    assert.ok(visible($('form-error')));
    assert.ok(visible($('view-form')));
  });

  test('nhập Cạo tìm nấm đầy đủ -> lưu, hiện ở danh sách hôm nay, trạng thái Chờ phát hành (tiêu chí 4)', () => {
    setInput($('input-testid'), '2611041225');
    setInput($('fields-container').querySelector('[data-field="ketQua"]'), 'Soi thấy sợi nấm');
    $('btn-save').click();
    /* F25 (v45): thêm mẫu MỚI xong tự chuyển sang tab Quản lý — về tab Hôm nay mới kiểm danh sách */
    assert.ok(visible($('view-manage')), 'thêm mẫu mới xong phải tự chuyển sang tab Quản lý (F25)');
    document.querySelector('[data-view="today"]').click();
    const items = $('list-today').children;
    assert.strictEqual(items.length, 1);
    assert.ok(items[0].textContent.includes('2611041225'));
    assert.ok(items[0].textContent.includes('Cạo tìm nấm'));
    assert.ok(items[0].textContent.includes('Chờ phát hành'));
  });

  test('đổi loại XN -> bộ trường đổi đúng; chip (+)/(++)/(+++) chọn/đổi/bỏ chọn được (tiêu chí 1, 3)', () => {
    $('fab-add').click();
    setSelect($('select-type'), 'soi-tuoi-huyet-trang');
    assert.strictEqual($('fields-container').querySelectorAll('.form-row').length, 9);
    const chip = (val) => $('fields-container').querySelector('[data-chip="nam"][data-value="' + val + '"]');
    chip('(++)').click();
    assert.ok(chip('(++)').classList.contains('selected'));
    chip('(++)').click(); // bấm lại -> bỏ chọn
    assert.ok(!chip('(++)').classList.contains('selected'));
    chip('(++)').click();
    chip('(+)').click(); // đổi mức
    assert.ok(chip('(+)').classList.contains('selected'));
    assert.ok(!chip('(++)').classList.contains('selected'));
    setInput($('input-testid'), '2611041050');
    setInput($('fields-container').querySelector('[data-field="bachCau"]'), '5-10/HPF');
    $('btn-save').click();
    assert.strictEqual($('list-today').children.length, 2);
  });

  test('tạo SP không nhập kết quả -> trạng thái Chưa kết quả, nằm ở tab Quản lý nhóm Chưa kết quả (tiêu chí 6)', () => {
    $('fab-add').click();
    setSelect($('select-type'), 'sp');
    setInput($('input-testid'), '2611041238');
    $('btn-save').click();
    const items = $('list-today').children;
    assert.strictEqual(items.length, 3);
    assert.ok([...items].some((li) => li.textContent.includes('2611041238') && li.textContent.includes('Chưa kết quả')));
    document.querySelector('[data-view="manage"]').click();
    assert.ok([...$('list-noresult').children].some((li) => li.textContent.includes('2611041238')));
    assert.strictEqual($('list-pending').children.length, 2);
  });

  test('sửa kết quả + điền ngày giờ phát hành -> Đã phát hành, rời nhóm Chờ phát hành (tiêu chí 5, 6)', () => {
    document.querySelector('[data-view="today"]').click();
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611041225'));
    li.querySelector('[data-action="edit"]').click();
    assert.ok(visible($('view-form')));
    assert.strictEqual($('input-testid').value, '2611041225');
    $('input-release').value = '2026-11-04T09:30';
    $('btn-save').click();
    const li2 = [...$('list-today').children].find((x) => x.textContent.includes('2611041225'));
    assert.ok(li2.textContent.includes('Đã phát hành'));
    document.querySelector('[data-view="manage"]').click();
    assert.strictEqual($('list-pending').children.length, 1);
  });

  test('tìm kiếm theo ID lọc đúng danh sách (tiêu chí 7)', () => {
    document.querySelector('[data-view="today"]').click();
    $('btn-search').click();
    setInput($('input-search'), '41050');
    assert.strictEqual($('list-today').children.length, 1);
    assert.ok($('list-today').children[0].textContent.includes('2611041050'));
    $('btn-search-close').click();
    assert.strictEqual($('list-today').children.length, 3);
    $('btn-refresh').click();
    assert.strictEqual($('list-today').children.length, 3);
  });

  test('chế độ chọn nhiều: tick chọn, đếm đúng, xóa đã chọn (tiêu chí 5)', () => {
    $('btn-select').click();
    const cb = $('list-today').querySelector('[data-select]');
    assert.ok(cb, 'có checkbox khi bật chọn nhiều');
    cb.click();
    assert.ok($('selected-count').textContent.includes('1'));
    $('btn-delete-selected').click();
    assert.strictEqual($('list-today').children.length, 2);
    assert.ok($('select-bar').classList.contains('hidden'));
  });

  test('xóa từng dòng bằng nút thùng rác (tiêu chí 5)', () => {
    // (Bản ghi SP 2611041238 đã bị xóa ở test chọn nhiều phía trên — danh sách xếp mới nhất lên đầu.)
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611041050'));
    li.querySelector('[data-action="delete"]').click();
    assert.strictEqual($('list-today').children.length, 1);
  });

  test('tab Lọc & Xuất PDF: lọc theo trạng thái + bảng in khớp số dòng (tiêu chí 8)', () => {
    // Sau các test xóa phía trên, hôm nay còn 1 bản ghi: SP 2611041238 (Chưa kết quả).
    // (Danh sách hôm nay xếp cũ -> mới nên chọn nhiều đã xóa bản ghi cũ nhất 2611041225.)
    document.querySelector('[data-view="export"]').click();
    assert.strictEqual($('list-export').children.length, 1); // còn 1 bản ghi hôm nay, mặc định lọc hôm nay
    assert.strictEqual($('print-area').querySelectorAll('tbody tr').length, 1);
    setSelect($('f-status'), 'released');
    $('btn-apply-filter').click();
    assert.strictEqual($('list-export').children.length, 0);
    assert.ok(visible($('empty-export')));
    assert.strictEqual($('print-area').querySelector('tbody').innerHTML, '');
    setSelect($('f-status'), 'no-result');
    $('btn-apply-filter').click();
    assert.strictEqual($('list-export').children.length, 1);
    assert.ok($('export-count').textContent.includes('1'));
  });

  test('bảng in: trường chip không chọn hiện "Âm tính" (tiêu chí 8)', () => {
    setSelect($('f-status'), 'no-result');
    setSelect($('f-type'), '');
    $('btn-apply-filter').click();
    const html = $('print-area').querySelector('tbody').innerHTML;
    assert.ok(html.includes('2611041238'));
    assert.ok(html.includes('Hồng cầu: Âm tính'));
    assert.ok(html.includes('Bạch cầu: Âm tính'));
  });

  test('bảng in Soi tươi huyết trắng: trường chip bỏ trống hiện "Âm tính", trường đã chọn hiện đúng mức', () => {
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    setSelect($('select-type'), 'soi-tuoi-huyet-trang');
    setInput($('input-testid'), '2611041999');
    $('fields-container').querySelector('[data-chip="trichomonas"][data-value="(+)"]').click();
    $('btn-save').click();
    document.querySelector('[data-view="export"]').click();
    setSelect($('f-type'), 'soi-tuoi-huyet-trang');
    setSelect($('f-status'), '');
    $('btn-apply-filter').click();
    const html = $('print-area').querySelector('tbody').innerHTML;
    assert.ok(html.includes('Nấm: Âm tính'), 'Nấm bỏ trống -> Âm tính');
    assert.ok(html.includes('Clue cell: Âm tính'), 'Clue cell bỏ trống -> Âm tính');
    assert.ok(html.includes('Trichomonas: (+)'), 'Trichomonas hiện đúng mức đã chọn');
  });

  test('nút quét mã: trình duyệt không hỗ trợ -> báo rõ, không treo app', async () => {
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    $('btn-scan').click();
    await sleep(30);
    assert.ok(visible($('scanner-modal')));
    assert.ok($('scanner-msg').textContent.includes('không hỗ trợ'));
    $('btn-scanner-close').click();
    assert.ok(!visible($('scanner-modal')));
    $('btn-cancel').click();
    assert.ok(visible($('view-today')));
  });

  test('nhập trùng ID + loại XN qua form -> báo Đã tồn tại, không thêm bản ghi', () => {
    document.querySelector('[data-view="today"]').click();
    const before = $('list-today').children.length;
    $('fab-add').click();
    setSelect($('select-type'), 'soi-tuoi-huyet-trang'); // ID 2611041999 đã có loại này (thêm ở test bảng in)
    setInput($('input-testid'), '2611041999');
    $('btn-save').click();
    assert.ok(visible($('view-form')), 'vẫn ở form, không cho lưu');
    assert.ok($('form-error').textContent.includes('Đã tồn tại'));
    $('btn-cancel').click();
    assert.strictEqual($('list-today').children.length, before);
  });

  test('nhóm Chưa kết quả xếp theo giờ nhận: nhập trước lên đầu, nhập sau xuống cuối', async () => {
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    setSelect($('select-type'), 'sp');
    setInput($('input-testid'), '2611042001');
    $('btn-save').click();
    await sleep(40); // lệch thời điểm tạo để thứ tự giờ rõ ràng
    $('fab-add').click();
    setSelect($('select-type'), 'sp');
    setInput($('input-testid'), '2611042002');
    $('btn-save').click();
    document.querySelector('[data-view="manage"]').click();
    const rows = [...$('list-noresult').children];
    assert.strictEqual(rows.length, 3); // SP 2611041238 (tạo sớm hơn) + 2001 + 2002
    assert.ok(rows[0].textContent.includes('2611041238'), 'ID nhận sớm nhất ở đầu danh sách');
    const i1 = rows.findIndex((r) => r.textContent.includes('2611042001'));
    const i2 = rows.findIndex((r) => r.textContent.includes('2611042002'));
    assert.ok(i1 >= 0 && i2 > i1, 'ID nhập trước nằm trên ID nhập sau');
  });

  test('bấm trực tiếp vào dòng/ID không mở sửa — chỉ nút bút mới mở được form sửa', () => {
    document.querySelector('[data-view="today"]').click();
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611041999'));
    li.querySelector('.record-id').click();
    assert.ok(!visible($('view-form')), 'bấm vào ID không được mở form');
    li.querySelector('.record-main').click();
    assert.ok(!visible($('view-form')), 'bấm vào dòng không được mở form');
    li.querySelector('[data-action="edit"]').click();
    assert.ok(visible($('view-form')), 'nút bút mở form sửa');
    assert.strictEqual($('input-testid').value, '2611041999');
    $('btn-cancel').click();
    assert.ok(visible($('view-today')));
  });

  test('nút Xem lớn: chỉ hiện khi đã có kết quả; tóm tắt hiện đúng nội dung, chữ to dễ chép', () => {
    document.querySelector('[data-view="today"]').click();
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611041999'));
    const viewBtn = li.querySelector('[data-action="view"]');
    assert.ok(viewBtn && viewBtn.classList.contains('view-btn'), 'bản ghi có kết quả có nút Xem lớn');
    viewBtn.click();
    assert.ok(visible($('summary-modal')));
    assert.strictEqual($('sum-id').textContent, '2611041999');
    assert.ok($('sum-type').textContent.includes('Soi tươi huyết trắng'));
    const fields = $('sum-fields').textContent;
    assert.ok(fields.includes('Trichomonas') && fields.includes('(+)'), 'hiện đúng mức đã chọn');
    assert.ok(fields.includes('Nấm') && fields.includes('Âm tính'), 'trường bỏ trống hiện Âm tính');
    assert.ok($('sum-release').textContent.includes('Chưa phát hành'));
    assert.ok(visible($('btn-summary-release')), 'đang chờ phát hành: trang Xem có luôn nút Phát hành');
    $('btn-summary-close').click();
    assert.ok(!visible($('summary-modal')));
    document.querySelector('[data-view="manage"]').click();
    const noRes = [...$('list-noresult').children].find((x) => x.textContent.includes('2611042001'));
    assert.strictEqual(noRes.querySelector('[data-action="view"]'), null, 'chưa có kết quả thì không có nút Xem');
    document.querySelector('[data-view="today"]').click();
  });

  test('Phát hành: từ trang Xem và từ nút trên dòng — đều ngay lập tức, KHÔNG hỏi lại', () => {
    let confirmCalls = 0;
    window.confirm = () => { confirmCalls += 1; return true; };
    /* (a) Phát hành ngay trong trang Xem tóm tắt */
    document.querySelector('[data-view="today"]').click();
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611041999'));
    assert.ok(li.querySelector('[data-action="release"]'), 'bản ghi chờ phát hành có nút phát hành trên dòng');
    li.querySelector('[data-action="view"]').click();
    assert.ok(visible($('summary-modal')));
    assert.ok(visible($('btn-summary-release')), 'trang Xem có nút Phát hành khi đang chờ phát hành');
    $('btn-summary-release').click();
    assert.strictEqual(confirmCalls, 0, 'phát hành từ trang Xem không hỏi lại');
    assert.ok(!visible($('summary-modal')), 'phát hành xong trang Xem phải TỰ THOÁT về danh sách — không cần bấm Đóng (v26)');
    const li2 = [...$('list-today').children].find((x) => x.textContent.includes('2611041999'));
    assert.ok(li2.textContent.includes('Đã phát hành'));
    assert.strictEqual(li2.querySelector('[data-action="release"]'), null, 'đã phát hành thì mất nút trên dòng');
    document.querySelector('[data-view="manage"]').click();
    assert.strictEqual($('list-pending').children.length, 0, 'rời nhóm Chờ phát hành');
    const noRes = [...$('list-noresult').children].find((x) => x.textContent.includes('2611042001'));
    assert.strictEqual(noRes.querySelector('[data-action="release"]'), null, 'chưa có kết quả thì không có nút phát hành');
    /* (b) Phát hành từ nút trên dòng cho một bản ghi mới */
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    setSelect($('select-type'), 'sp');
    setInput($('input-testid'), '2611042600');
    setInput($('fields-container').querySelector('[data-field="kySinhTrung"]'), 'Không thấy');
    $('btn-save').click();
    /* F25: thêm mới xong đang ở tab Quản lý — phát hành từ nút trên dòng của nhóm Chờ phát hành */
    const liB = [...$('list-pending').children].find((x) => x.textContent.includes('2611042600'));
    const relBtn = liB.querySelector('[data-action="release"]');
    assert.ok(relBtn, 'bản ghi mới chờ phát hành có nút phát hành');
    relBtn.click();
    assert.strictEqual(confirmCalls, 0, 'phát hành từ nút trên dòng cũng không hỏi lại');
    assert.ok(![...$('list-pending').children].some((x) => x.textContent.includes('2611042600')), 'phát hành xong phải rời nhóm Chờ phát hành');
    document.querySelector('[data-view="today"]').click();
    const liB2 = [...$('list-today').children].find((x) => x.textContent.includes('2611042600'));
    assert.ok(liB2.textContent.includes('Đã phát hành'));
  });

  test('quét liên tục từ tab Hôm nay: chỉ quét camera (không còn ô nhập tay), KHÔNG khóa loại — đổi loại giữa phiên được, trùng thì bỏ qua', () => {
    document.querySelector('[data-view="today"]').click();
    const before = $('list-today').children.length;
    $('btn-scan-today').click();
    assert.ok(visible($('scanner-modal')));
    assert.ok($('scanner-manual').classList.contains('hidden'), 'chế độ liên tục không hiện ô nhập tay + nút Nhận mẫu');
    assert.strictEqual(window.getComputedStyle($('scanner-manual')).display, 'none', 'ô nhập tay phải thật sự không hiển thị khi tính cả CSS');
    assert.ok(!$('scanner-type-select').disabled, 'chưa quét mã nào: loại còn đổi được');
    setSelect($('scanner-type-select'), 'sp');
    assert.strictEqual(typeof window.acceptScanCode, 'function');
    const scan = (code) => window.acceptScanCode(code); // đúng hàm vòng lặp camera gọi khi phát hiện mã
    scan('2611043001');
    assert.ok($('scanner-count').textContent.includes('1'));
    assert.strictEqual($('session-list').children.length, 1);
    assert.strictEqual($('scanner-list'), null, 'v116: panel quét không còn khối danh sách ở cuối panel');
    assert.ok(!$('scanner-type-select').disabled, 'sau mã đầu tiên: loại vẫn KHÔNG bị khóa, đổi được giữa phiên');
    scan('2611043001'); // trùng ID + loại
    assert.ok($('scanner-msg').textContent.includes('Đã tồn tại'));
    assert.ok($('scanner-count').textContent.includes('1'), 'trùng không tính thêm');
    /* Đổi loại giữa phiên rồi bắn tiếp: mẫu mới phải mang loại vừa đổi */
    setSelect($('scanner-type-select'), 'mau-an');
    scan('2611043004');
    assert.ok($('scanner-count').textContent.includes('2'));
    /* v116: danh sách phiên ở màn hình riêng, thứ tự NHẬN TRƯỚC Ở TRÊN —
       mẫu SP nhận đầu ở dòng 1, mẫu Máu ẩn vừa đổi loại ở dòng 2 */
    assert.ok($('session-list').children[0].textContent.includes('2611043001'), 'dòng đầu là mẫu nhận trước');
    assert.ok($('session-list').children[1].textContent.includes('Máu ẩn'), 'dòng mẫu trong phiên hiện đúng loại vừa đổi');
    setSelect($('scanner-type-select'), 'sp');
    scan('2611043002');
    assert.ok($('scanner-count').textContent.includes('3'));
    assert.ok($('session-list').children[2].textContent.includes('2611043002'), 'mẫu nhận sau nối tiếp ở dưới cùng');
    $('btn-scanner-close').click(); // người dùng chủ động dừng
    assert.ok(!visible($('scanner-modal')));
    assert.strictEqual($('list-today').children.length, before + 3);
    const rows = [...$('list-today').children];
    const i1 = rows.findIndex((r) => r.textContent.includes('2611043001'));
    const i4 = rows.findIndex((r) => r.textContent.includes('2611043004'));
    const i2 = rows.findIndex((r) => r.textContent.includes('2611043002'));
    assert.ok(i1 >= 0 && i4 > i1 && i2 > i4, 'mẫu nhận trước nằm trên mẫu nhận sau');
    assert.ok(rows[i1].textContent.includes('Chưa kết quả'));
    assert.ok(rows[i4].textContent.includes('Máu ẩn'), 'mẫu bắn sau khi đổi loại mang loại Máu ẩn');
    assert.ok(rows[i1].textContent.includes('SP'), 'mẫu bắn trước vẫn giữ loại SP');
  });

  test('cổng định dạng mã nhận dạng (v102): chỉ nhận mã hồ sơ / 10 số / 4 số khi có cờ recognized; mã lạ bị bỏ qua, không nhập', () => {
    assert.strictEqual(typeof window.isAllowedScanCode, 'function');
    assert.strictEqual(window.isAllowedScanCode('2611192995'), true, '10 chữ số');
    assert.strictEqual(window.isAllowedScanCode('B24-0008458'), true, 'mã hồ sơ');
    assert.strictEqual(window.isAllowedScanCode('4561'), true, '4 chữ số');
    assert.strictEqual(window.isAllowedScanCode('12345'), false, '5 chữ số bị chặn');
    assert.strictEqual(window.isAllowedScanCode('261119299'), false, '9 chữ số bị chặn');
    assert.strictEqual(window.isAllowedScanCode('B24-000845'), false, 'mã hồ sơ thiếu số bị chặn');
    assert.strictEqual(window.isAllowedScanCode('WEDGE001'), false);
    assert.strictEqual(window.normalizeScanCode(' b24 – 0008458 '), 'B24-0008458', 'chuẩn hoá: hoa/thường + dấu gạch dài + khoảng trắng');
    assert.strictEqual(window.normalizeScanCode('26111 92995'), '2611192995');
    /* Rút mã từ văn bản OCR */
    assert.strictEqual(typeof window.extractCodeFromOcrText, 'function');
    assert.strictEqual(window.extractCodeFromOcrText('SOI TUOI HUYET TRANG\n2611192995\n'), '2611192995');
    assert.strictEqual(window.extractCodeFromOcrText('Ma ho so: B24 - 0008458'), 'B24-0008458', 'OCR tách dấu gạch kèm khoảng trắng');
    assert.strictEqual(window.extractCodeFromOcrText('B24 0008458'), 'B24-0008458', 'OCR tách 2 token, ghép bằng dấu gạch');
    assert.strictEqual(window.extractCodeFromOcrText('26111 92995'), '2611192995', 'OCR tách giữa mã 10 số');
    assert.strictEqual(window.extractCodeFromOcrText('Nam 2026 - mau 2611192995'), '2611192995', 'ưu tiên mã 10 số hơn số 4 chữ số đứng trước trong văn bản');
    assert.strictEqual(window.extractCodeFromOcrText('chi co so la 12345 o day'), '', 'không có mã hợp lệ thì trả rỗng');
    /* Qua acceptScanCode với cờ recognized (đúng đường camera/OCR gọi) */
    document.querySelector('[data-view="today"]').click();
    $('btn-scan-today').click();
    assert.ok(visible($('scanner-modal')));
    setSelect($('scanner-type-select'), 'sp');
    assert.strictEqual(window.acceptScanCode('12345', { recognized: true }), false, 'mã lạ bị cổng chặn');
    assert.ok($('scanner-msg').textContent.includes('Bỏ qua mã'));
    assert.strictEqual($('session-list').children.length, 0, 'mã lạ không được nhập');
    assert.strictEqual(window.acceptScanCode('b24-0008458', { recognized: true }), true, 'mã hồ sơ chữ thường (OCR) vẫn nhận sau chuẩn hoá');
    assert.strictEqual($('session-list').children.length, 1);
    assert.ok($('session-list').textContent.includes('B24-0008458'));
    /* Không có cờ recognized (nhập tay / máy quét phím): giữ nguyên hành vi cũ, không qua cổng */
    assert.strictEqual(window.acceptScanCode('NHAP-TAY-001'), true);
    assert.strictEqual($('session-list').children.length, 2);
    $('btn-scanner-close').click();
  });

  test('v103: chưa đăng nhập thì khóa xem kết quả; không được xóa user của người khác — chỉ xóa được chính mình', async () => {
    const dom103 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Một', salt: 's1', pinHash: 'h1' }, { name: 'KTV Hai', salt: 's2', pinHash: 'h2' }]) }); } });
    const w103 = dom103.window;
    const d103 = w103.document;
    await new Promise((res) => { if (d103.readyState === 'complete') res(); else w103.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const ov103 = d103.getElementById('lock-overlay');
    assert.ok(ov103, 'có màn hình khóa');
    assert.ok(!ov103.classList.contains('hidden'), 'chưa đăng nhập KTV nào → màn hình khóa phải hiện, che kết quả');
    assert.ok([...d103.getElementById('lock-operator-select').options].some((o) => o.value === 'KTV Hai'), 'ô chọn KTV trên màn hình khóa có đủ danh sách');
    /* Đăng nhập (gán trực tiếp như các test F35) → khóa mở */
    w103.eval("currentOperator = 'KTV Một'");
    w103.eval('renderOperatorControls()');
    assert.ok(ov103.classList.contains('hidden'), 'đã đăng nhập → màn hình khóa ẩn, xem được kết quả');
    /* Xóa user của người khác → bị chặn */
    w103.eval('openStaffDialog()');
    const delOther = d103.querySelector('[data-staff-del="KTV Hai"]');
    assert.ok(delOther, 'có nút xóa KTV Hai');
    delOther.click();
    assert.strictEqual(w103.eval('staffList.length'), 2, 'xóa user người khác phải bị chặn — danh sách nguyên vẹn');
    assert.ok(w103.eval("staffList.some((s) => s.name === 'KTV Hai')"), 'KTV Hai vẫn còn');
    /* Xóa chính mình → được, đồng thời đăng xuất và khóa lại */
    const delSelf = d103.querySelector('[data-staff-del="KTV Một"]');
    delSelf.click();
    assert.strictEqual(w103.eval('staffList.length'), 1, 'xóa chính mình thì được');
    assert.strictEqual(w103.eval('currentOperator'), '', 'xóa chính mình xong thì không còn KTV trực');
    assert.ok(!ov103.classList.contains('hidden'), 'đã đăng xuất → màn hình khóa hiện lại');
    w103.close();
  });

  test('máy quét cầm tay: chuỗi gõ nhanh + Enter trong màn hình quét được nhận như camera; gõ chậm thì không nhận', () => {
    document.querySelector('[data-view="today"]').click();
    $('btn-scan-today').click();
    assert.ok(visible($('scanner-modal')));
    setSelect($('scanner-type-select'), 'sp');
    assert.strictEqual(typeof window.wedgeKey, 'function');
    let t = 1000;
    'WEDGE001'.split('').forEach((ch) => { window.wedgeKey(ch, t); t += 10; });
    assert.strictEqual(window.wedgeKey('Enter', t + 10), true, 'gõ nhanh kiểu máy quét + Enter phải được nhận là một mã');
    assert.ok($('scanner-count').textContent.includes('1'));
    assert.ok($('session-list').textContent.includes('WEDGE001'));
    let t2 = 5000;
    'SLOW0001'.split('').forEach((ch) => { window.wedgeKey(ch, t2); t2 += 300; });
    assert.strictEqual(window.wedgeKey('Enter', t2 + 10), false, 'gõ chậm kiểu người gõ tay không được tính là mã quét');
    assert.ok($('scanner-count').textContent.includes('1'), 'phiên vẫn chỉ có 1 mẫu');
    $('btn-scanner-close').click();
    assert.ok([...$('list-today').children].some((x) => x.textContent.includes('WEDGE001')), 'mẫu từ máy quét cầm tay phải vào danh sách Hôm nay');
  });

  test('quét từ form SỬA: chế độ 1 mã — điền vào ô ID, tự đóng, không tạo bản ghi mới', () => {
    const before = $('list-today').children.length;
    const li = [...$('list-today').children].find((x) => x.textContent.includes('2611043001'));
    li.querySelector('[data-action="edit"]').click();
    assert.ok(visible($('view-form')));
    $('btn-scan').click();
    assert.ok(visible($('scanner-modal')));
    assert.ok(!$('scanner-manual').classList.contains('hidden'), 'chế độ 1 mã vẫn còn ô nhập tay dự phòng');
    assert.notStrictEqual(window.getComputedStyle($('scanner-manual')).display, 'none');
    $('scanner-input').value = '8888';
    $('btn-scanner-add').click();
    assert.ok(!visible($('scanner-modal')), 'nhận 1 mã xong tự đóng');
    assert.strictEqual($('input-testid').value, '8888');
    $('btn-cancel').click();
    assert.strictEqual($('list-today').children.length, before, 'không tạo thêm bản ghi');
  });

  test('lưu kết quả khi đang ở tab Quản lý: giữ nguyên tab Quản lý, không nhảy về tab đầu', () => {
    document.querySelector('[data-view="manage"]').click();
    const li = [...$('list-noresult').children].find((x) => x.textContent.includes('2611043001'));
    li.querySelector('[data-action="edit"]').click();
    assert.ok(visible($('view-form')));
    setInput($('fields-container').querySelector('[data-field="kySinhTrung"]'), 'Không thấy KST');
    $('btn-save').click();
    assert.ok(visible($('view-manage')), 'sau khi lưu vẫn ở tab Quản lý');
    assert.ok(!visible($('view-today')), 'không bị nhảy về tab Hôm nay');
    const pend = [...$('list-pending').children].find((x) => x.textContent.includes('2611043001'));
    assert.ok(pend, 'mẫu vừa nhập kết quả đã sang nhóm Chờ phát hành của tab Quản lý');
  });

  test('nhận mẫu từ nút + rồi bắn mã xong: tự chuyển sang tab Quản lý, không ở lại tab Hôm nay', () => {
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    assert.ok(visible($('view-form')));
    $('btn-scan').click();
    assert.ok(visible($('scanner-modal')));
    setSelect($('scanner-type-select'), 'sp');
    window.acceptScanCode('2611043003'); // đúng hàm vòng lặp camera gọi
    assert.ok($('scanner-count').textContent.includes('1'));
    $('btn-scanner-close').click(); // Dừng quét
    assert.ok(visible($('view-manage')), 'sau khi bắn nhận xong phải ở tab Quản lý');
    assert.ok(!visible($('view-today')), 'không giữ ở tab Kết quả hôm nay');
    const row = [...$('list-noresult').children].find((x) => x.textContent.includes('2611043003'));
    assert.ok(row, 'mẫu vừa nhận nằm trong nhóm Chưa kết quả của tab Quản lý');
  });

  test('tab Quản lý cũng có nút + thêm mới như tab Hôm nay; tab Lọc và form thì không', () => {
    document.querySelector('[data-view="manage"]').click();
    assert.ok(!($('fab-add').classList.contains('hidden')), 'ở Quản lý: nút + hiện');
    assert.notStrictEqual(window.getComputedStyle($('fab-add')).display, 'none');
    $('fab-add').click();
    assert.ok(visible($('view-form')), 'bấm + ở Quản lý mở được form thêm mới');
    assert.ok($('fab-add').classList.contains('hidden'), 'trong form: nút + ẩn');
    $('btn-cancel').click();
    assert.ok(visible($('view-manage')), 'hủy form quay lại Quản lý');
    document.querySelector('[data-view="export"]').click();
    assert.ok($('fab-add').classList.contains('hidden'), 'ở tab Lọc & Xuất: nút + ẩn');
    document.querySelector('[data-view="today"]').click();
    assert.ok(!($('fab-add').classList.contains('hidden')), 'ở Hôm nay: nút + hiện');
    assert.strictEqual(window.getComputedStyle($('fab-add')).width, '48px', 'nút + đã thu nhỏ còn 48px');
    assert.strictEqual(window.getComputedStyle($('list-today')).paddingBottom, '148px', 'cuối danh sách có khoảng trống để dòng cuối không bị nút + che');
  });

  test('thống kê tab Quản lý khớp danh sách; mẫu chờ quá 60 phút bị tô đỏ; tiếng bíp an toàn khi máy không có âm thanh', () => {
    assert.strictEqual(typeof window.beepOk, 'function');
    window.beepOk(); window.beepErr(); // jsdom không có AudioContext: không được văng lỗi
    document.querySelector('[data-view="manage"]').click();
    assert.strictEqual(Number($('stat-noresult').textContent), $('list-noresult').children.length, 'số Chưa kết quả khớp danh sách');
    assert.strictEqual(Number($('stat-pending').textContent), $('list-pending').children.length, 'số Chờ phát hành khớp danh sách');
    assert.ok(Number($('stat-received').textContent) >= $('list-today').children.length);
    /* Tạo một mẫu đã nhận cách đây 90 phút mà chưa có kết quả */
    const added = window.eval("store.add({ testId: '261104OLD1', typeId: 'sp', results: {} }, new Date(Date.now() - 90 * 60000))");
    assert.ok(added && added.ok);
    document.querySelector('[data-view="today"]').click();
    document.querySelector('[data-view="manage"]').click();
    const oldRow = [...$('list-noresult').children].find((x) => x.textContent.includes('261104OLD1'));
    assert.ok(oldRow.classList.contains('overdue'), 'mẫu chờ 90 phút phải bị tô đỏ cảnh báo');
    assert.ok(oldRow.textContent.includes('Đã chờ'), 'hiện rõ thời gian đã chờ');
    const freshRow = [...$('list-noresult').children].find((x) => x.textContent.includes('2611043003'));
    assert.ok(freshRow && !freshRow.classList.contains('overdue'), 'mẫu mới nhận không bị cảnh báo');
    assert.strictEqual(Number($('stat-noresult').textContent), $('list-noresult').children.length, 'thống kê cập nhật khớp sau khi thêm mẫu cũ');
  });

  test('tab Quản lý: nhóm Chưa kết quả nằm TRÊN, Chờ phát hành nằm DƯỚI (v21); khoảng trống chống che nút + dời sang danh sách cuối mới', () => {
    document.querySelector('[data-view="manage"]').click();
    const titles = [...document.querySelectorAll('#view-manage .group-title')].map((h) => h.textContent.trim());
    assert.deepStrictEqual(titles, ['Chưa kết quả', 'Chờ phát hành'], 'thứ tự nhóm phải là Chưa kết quả trước, Chờ phát hành sau');
    assert.strictEqual(window.getComputedStyle($('list-pending')).paddingBottom, '148px', 'danh sách cuối (Chờ phát hành) phải có khoảng trống để dòng cuối không bị nút + che');
    assert.strictEqual(window.getComputedStyle($('list-noresult')).paddingBottom, '148px', 'từ v23 mỗi khung hiện riêng một mình nên danh sách Chưa kết quả cũng cần khoảng trống này khi nó là khung đang hiện');
  });

  test('tab Quản lý: mặc định chỉ hiện khung Chưa kết quả; bấm nút chuyển mới hiện khung Chờ phát hành, số đếm trên nút khớp danh sách (v23)', () => {
    document.querySelector('[data-view="manage"]').click();
    assert.ok(!$('group-noresult').classList.contains('hidden'), 'mặc định hiện khung Chưa kết quả');
    assert.ok($('group-pending').classList.contains('hidden'), 'mặc định ẩn khung Chờ phát hành');
    assert.ok($('btn-panel-noresult').classList.contains('active'), 'nút Chưa kết quả ở trạng thái đang chọn');
    assert.strictEqual(Number($('count-noresult').textContent), $('list-noresult').children.length, 'số đếm nút Chưa kết quả khớp danh sách');
    assert.strictEqual(Number($('count-pending').textContent), $('list-pending').children.length, 'số đếm nút Chờ phát hành khớp danh sách');
    $('btn-panel-pending').click();
    assert.ok($('group-noresult').classList.contains('hidden'), 'sau khi chuyển: ẩn Chưa kết quả');
    assert.ok(!$('group-pending').classList.contains('hidden'), 'sau khi chuyển: hiện Chờ phát hành');
    assert.ok($('btn-panel-pending').classList.contains('active'));
    $('btn-panel-noresult').click();
    assert.ok(!$('group-noresult').classList.contains('hidden'), 'chuyển ngược lại được');
    assert.ok($('group-pending').classList.contains('hidden'));
  });

  test('PWA: trang khai manifest + theme-color; manifest hợp lệ, có icon 192/512/maskable; sw.js đúng phiên bản v131 và precache đúng URL ?v=131 (v24)', () => {
    const link = document.querySelector('link[rel="manifest"]');
    assert.ok(link, 'phải có thẻ link manifest');
    assert.strictEqual(link.getAttribute('href'), 'manifest.webmanifest');
    const vp = document.querySelector('meta[name="viewport"]');
    assert.ok(vp && vp.getAttribute('content').includes('interactive-widget=resizes-content'), 'viewport phải khai interactive-widget=resizes-content (v66: vùng hiển thị co theo bàn phím)');
    const theme = document.querySelector('meta[name="theme-color"]');
    assert.ok(theme && theme.getAttribute('content') === '#1e88e5', 'phải có theme-color #1e88e5');
    assert.ok(document.querySelector('link[rel="apple-touch-icon"]'), 'phải có apple-touch-icon cho iOS');
    const root = path.join(__dirname, '..');
    const man = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
    assert.strictEqual(man.short_name, 'LabEntry');
    assert.strictEqual(man.display, 'standalone');
    assert.strictEqual(man.theme_color, '#1e88e5');
    const sizes = man.icons.map((i) => i.sizes);
    assert.ok(sizes.includes('192x192') && sizes.includes('512x512'), 'manifest phải có icon 192 và 512');
    assert.ok(man.icons.some((i) => i.purpose === 'maskable'), 'manifest phải có icon maskable');
    for (const ic of man.icons) assert.ok(fs.existsSync(path.join(root, ic.src)), 'thiếu file icon ' + ic.src);
    assert.ok(fs.existsSync(path.join(root, 'apple-touch-icon.png')), 'thiếu apple-touch-icon.png');
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    assert.ok(sw.includes("const VERSION = 'v131'"), 'sw.js phải gắn VERSION v131');
    for (const a of ['styles.css?v=131', 'print.css?v=131', 'config.js?v=131', 'store.js?v=131', 'sync-core.js?v=131', 'tray-core.js?v=131', 'sync.js?v=131', 'mascot.js?v=131', 'voice-core.js?v=131', 'app.js?v=131', 'voice-ctrl.js?v=131', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png']) {
      assert.ok(sw.includes(a), 'sw.js phải precache ' + a);
    }
    assert.ok(sw.includes('skipWaiting') && sw.includes('clients.claim'), 'sw.js phải kích hoạt bản mới ngay');
    /* v48: .mic-wrap phải có flex:1 + min-width:0 — thiếu thì nhãn trường kết quả bị
       ép còn bề rộng một từ trong form nhập (lỗi bố cục vỏ APK, jsdom không tự thấy) */
    const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
    const micRule = css.match(/\.mic-wrap\s*\{[^}]*\}/);
    assert.ok(micRule && micRule[0].includes('flex: 1') && micRule[0].includes('min-width: 0'),
      'styles.css: .mic-wrap phải khai flex: 1 và min-width: 0 (v48)');
    /* v118 (Minh: "gom lại chỉ 1 hàng chức năng"): hàng nút tab Quản lý đúng 4 cột 1 hàng */
    const maRule = css.match(/\.manage-actions\s*\{[^}]*\}/);
    assert.ok(maRule && maRule[0].includes('grid-template-columns: repeat(4, 1fr)'),
      'styles.css: .manage-actions phải là lưới 4 cột (1 hàng duy nhất)');
    const apSelRule = css.match(/\.appear-row select\s*\{[^}]*\}/);
    assert.ok(apSelRule && apSelRule[0].includes('max-width: 100%'), 'styles.css: .appear-row select phải giới hạn max-width: 100% (v126)');
    const apStackRule = css.match(/\.appear-row-stack\s*\{[^}]*\}/);
    assert.ok(apStackRule && apStackRule[0].includes('flex-direction: column'), 'styles.css: .appear-row-stack phải xếp dọc (v126)');
    const apStackSelRule = css.match(/\.appear-row-stack select\s*\{[^}]*\}/);
    assert.ok(apStackSelRule && apStackSelRule[0].includes('width: 100%'), 'styles.css: .appear-row-stack select phải width: 100% (v126)');
    const scanSel = document.getElementById('scan-date-check');
    assert.ok(scanSel && scanSel.closest('label').classList.contains('appear-row-stack'), '#scan-date-check phải dùng .appear-row-stack để không tràn màn hình Android');
    /* v67 F34: ảnh chữ ký trong ô ký tên phải bị giới hạn chiều cao */
    const sigRule = css.match(/\.sh-sig-img\s*\{[^}]*\}/);
    assert.ok(sigRule && sigRule[0].includes('max-height: 56px'), 'styles.css: .sh-sig-img phải có max-height 56px (F34)');
  });

  test('nút nhập kết quả nhanh: loại có mẫu thì hiện hàng nút gọn, bấm là điền cả bộ kết quả nhưng KHÔNG tự lưu; loại chưa có mẫu thì không hiện hàng nút (v25)', () => {
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    /* Loại mặc định Cạo tìm nấm có sẵn nút "Âm tính" từ config */
    const qbtns = $('fields-container').querySelectorAll('[data-quick]');
    assert.ok(qbtns.length >= 1, 'loại Cạo tìm nấm phải có nút nhập nhanh mặc định');
    assert.strictEqual(qbtns[0].textContent, 'Âm tính');
    qbtns[0].click();
    assert.strictEqual($('fields-container').querySelector('[data-field="ketQua"]').value, 'Âm tính', 'bấm nút là điền ngay vào trường kết quả');
    assert.ok(visible($('view-form')), 'điền xong vẫn ở form nhập — không tự lưu');
    /* Soi tươi huyết trắng chưa có mẫu mặc định -> không hiện hàng nút */
    setSelect($('select-type'), 'soi-tuoi-huyet-trang');
    assert.strictEqual($('fields-container').querySelectorAll('[data-quick]').length, 0, 'loại chưa định nghĩa nút thì không hiện hàng nhập nhanh');
    /* SP: mẫu Âm tính điền Ký sinh trùng = "Âm tính" và bỏ chọn mọi chip đang chọn */
    setSelect($('select-type'), 'sp');
    $('fields-container').querySelector('[data-chip="hongCau"][data-value="(++)"]').click();
    assert.ok($('fields-container').querySelector('[data-chip="hongCau"][data-value="(++)"]').classList.contains('selected'));
    $('fields-container').querySelector('[data-quick="0"]').click();
    assert.strictEqual($('fields-container').querySelector('[data-field="kySinhTrung"]').value, 'Âm tính');
    assert.ok(!$('fields-container').querySelector('[data-chip="hongCau"]').classList.contains('selected'), 'chip phải bị bỏ chọn theo mẫu');
    $('btn-cancel').click();
  });

  test('quản lý loại: tự thêm nút nhập nhanh cho một loại (chọn mức chip trong thẻ sửa) rồi dùng được ngay trong form nhập (v25)', () => {
    document.querySelector('[data-view="manage"]').click();
    $('btn-types').click();
    const li = [...$('types-list').children].find((x) => x.querySelector('.type-name').textContent === 'Soi tươi huyết trắng');
    assert.ok(li);
    li.querySelector('[data-tedit]').click();
    assert.ok(visible($('view-typeform')));
    $('btn-tf-add-quick').click();
    const card = $('tf-quicks').querySelector('.tf-quick');
    assert.ok(card, 'phải thêm được thẻ nút nhập nhanh');
    setInput(card.querySelector('.tq-label'), 'Nấm nhẹ');
    const chipSel = card.querySelector('select.tq-val[data-qfield="nam"]');
    assert.ok(chipSel, 'trường dạng chip phải có ô chọn mức trong thẻ nút');
    setSelect(chipSel, '(+)');
    $('btn-tf-save').click();
    assert.ok(visible($('view-types')), 'lưu xong quay về danh sách loại');
    const li2 = [...$('types-list').children].find((x) => x.querySelector('.type-name').textContent === 'Soi tươi huyết trắng');
    assert.ok(li2.textContent.includes('nút nhập nhanh'), 'danh sách loại phải hiện số nút nhập nhanh của loại');
    $('btn-types-back').click();
    $('fab-add').click();
    setSelect($('select-type'), 'soi-tuoi-huyet-trang');
    const qb = $('fields-container').querySelector('[data-quick="0"]');
    assert.ok(qb && qb.textContent === 'Nấm nhẹ', 'nút vừa tạo phải hiện trong form nhập của đúng loại đó');
    qb.click();
    assert.ok($('fields-container').querySelector('[data-chip="nam"][data-value="(+)"]').classList.contains('selected'), 'bấm nút phải chọn chip Nấm ở mức (+)');
    $('btn-cancel').click();
  });

  test('tab Quản lý: đang xem khung Chờ phát hành mà quét nhận mẫu mới thì tự chuyển sang khung Chưa kết quả, mẫu mới hiện ngay (v25)', () => {
    document.querySelector('[data-view="manage"]').click();
    $('btn-panel-pending').click();
    assert.ok(!$('group-pending').classList.contains('hidden'), 'đang ở khung Chờ phát hành');
    assert.ok($('group-noresult').classList.contains('hidden'));
    $('fab-add').click();
    $('btn-scan').click();
    assert.ok(visible($('scanner-modal')), 'mở được màn hình quét từ form thêm mới');
    setSelect($('scanner-type-select'), 'cao-tim-nam');
    assert.strictEqual(window.acceptScanCode('V25-SCAN-1'), true, 'nhận mã mới phải thành công');
    $('btn-scanner-close').click();
    assert.ok(visible($('view-manage')), 'dừng quét xong quay về tab Quản lý');
    assert.ok(!$('group-noresult').classList.contains('hidden'), 'khung Chưa kết quả phải tự hiện sau khi nhận mẫu mới');
    assert.ok($('group-pending').classList.contains('hidden'), 'khung Chờ phát hành phải ẩn đi');
    assert.ok([...$('list-noresult').children].some((x) => x.textContent.includes('V25-SCAN-1')), 'mẫu vừa quét phải nằm trong danh sách Chưa kết quả');
  });

  test('bấm giờ Máu ẩn: mỗi ID một đồng hồ riêng — bắt đầu, hủy, tới giờ báo đỏ và mở thẳng form nhập', () => {
    document.querySelector('[data-view="manage"]').click();
    const addMauAn = (id) => {
      $('fab-add').click();
      setSelect($('select-type'), 'mau-an');
      setInput($('input-testid'), id);
      $('btn-save').click(); // không điền kết quả -> Chưa kết quả; lưu xong ở lại Quản lý
      assert.ok(visible($('view-manage')));
    };
    addMauAn('2611042700');
    addMauAn('2611042701');
    const findRow = (id) => [...$('list-noresult').children].find((x) => x.textContent.includes(id));
    /* Loại không có waitMinutes (SP) thì không có nút bấm giờ */
    assert.strictEqual(findRow('2611043003').querySelector('[data-action="timer"]'), null);
    const rowA = findRow('2611042700');
    const btnA = rowA.querySelector('[data-action="timer"]');
    assert.ok(btnA && btnA.textContent.includes('Bấm giờ'));
    const uidA = btnA.dataset.uid;
    btnA.click(); // bắt đầu đếm cho 2700
    const running = findRow('2611042700').querySelector('[data-action="timer"]');
    assert.ok(running.classList.contains('running'), 'đang đếm: nút chuyển trạng thái running');
    assert.ok(/^\d+:\d{2}$/.test(running.querySelector('[data-countdown]').textContent), 'hiện đếm ngược dạng phút:giây');
    /* 2701 vẫn chưa bấm — đồng hồ độc lập từng ID */
    assert.ok(findRow('2611042701').querySelector('[data-action="timer"]').textContent.includes('Bấm giờ'));
    findRow('2611042700').querySelector('[data-action="timer"]').click(); // hủy
    assert.ok(findRow('2611042700').querySelector('[data-action="timer"]').textContent.includes('Bấm giờ'), 'bấm lần nữa là hủy bấm giờ');
    /* Bấm lại rồi ép tới giờ, gọi timerTick để kiểm tra đường báo tới hạn */
    findRow('2611042700').querySelector('[data-action="timer"]').click();
    window.eval("store.update('" + uidA + "', { timerEndsAt: new Date(Date.now() - 5000).toISOString() })");
    window.timerTick();
    const dueRow = findRow('2611042700');
    assert.ok(dueRow.classList.contains('timer-due'), 'tới giờ: dòng mẫu sáng đỏ cảnh báo');
    const dueBtn = dueRow.querySelector('[data-action="timer"]');
    assert.ok(dueBtn.classList.contains('due') && dueBtn.textContent.includes('Nhập KQ ngay'));
    dueBtn.click(); // mở thẳng form nhập kết quả của chính mẫu đó
    assert.ok(visible($('view-form')));
    assert.strictEqual($('input-testid').value, '2611042700');
    setInput($('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $('btn-save').click();
    assert.ok(visible($('view-manage')));
    const pend = [...$('list-pending').children].find((x) => x.textContent.includes('2611042700'));
    assert.ok(pend, 'nhập kết quả xong mẫu sang nhóm Chờ phát hành');
  });

  test('danh mục tự tạo: thêm loại xét nghiệm mới ngay trong app rồi nhập kết quả cho loại đó được luôn', () => {
    window.alert = () => {};
    document.querySelector('[data-view="manage"]').click();
    $('btn-types').click();
    assert.ok(visible($('view-types')));
    assert.strictEqual($('types-list').children.length, 9, 'ban đầu là 9 loại mặc định (v118: 3 loại KSK riêng)');
    $('btn-type-add').click();
    assert.ok(visible($('view-typeform')));
    const stackRow = $('btn-tf-add-field').closest('.form-row');
    assert.strictEqual(window.getComputedStyle(stackRow).flexDirection, 'column', 'hàng "Các trường kết quả" phải xếp dọc — xếp ngang chung với nhãn là nguyên nhân tràn màn hình (v20)');
    assert.strictEqual(window.getComputedStyle($('btn-tf-add-field')).borderStyle, 'dashed', 'nút thêm trường dùng nét đứt kiểu nút thêm chuẩn');
    assert.strictEqual(window.getComputedStyle($('tf-wait')).flexGrow, '1', 'ô số phút bấm giờ phải dùng cùng kiểu flex với các ô nhập khác');
    setInput($('tf-name'), 'Soi phân tìm KST');
    setInput($('tf-fields').querySelector('.tf-flabel'), 'Kết quả');
    $('btn-tf-save').click();
    assert.ok(visible($('view-types')), 'lưu xong quay về danh sách loại');
    assert.strictEqual($('types-list').children.length, 10); /* 9 mặc định (v118) + 1 loại tự thêm */
    assert.ok($('types-list').textContent.includes('Soi phân tìm KST'));
    $('btn-types-back').click();
    $('fab-add').click();
    const opt = [...$('select-type').options].find((o) => o.textContent === 'Soi phân tìm KST');
    assert.ok(opt, 'loại mới phải có trong ô chọn loại của form nhập');
    setSelect($('select-type'), opt.value);
    setInput($('input-testid'), 'F1-0001');
    const resInput = $('fields-container').querySelector('[data-field]');
    assert.ok(resInput, 'loại mới có ô nhập kết quả');
    setInput(resInput, 'Âm tính');
    $('btn-save').click();
    assert.ok([...$('list-pending').children].some((x) => x.textContent.includes('F1-0001')), 'bản ghi thuộc loại tự thêm phải lưu và hiện ở Chờ phát hành');
  });

  test('danh mục tự tạo: không xóa được loại đang có bản ghi; chưa khôi phục mặc định khi còn bản ghi thuộc loại tự thêm', () => {
    document.querySelector('[data-view="manage"]').click();
    $('btn-types').click();
    const before = $('types-list').children.length;
    const spLi = [...$('types-list').children].find((li) => li.querySelector('.type-name').textContent === 'SP');
    assert.ok(spLi);
    spLi.querySelector('[data-tdel]').click(); // SP đang có nhiều bản ghi -> alert chặn
    assert.strictEqual($('types-list').children.length, before, 'loại đang có bản ghi không được bị xóa');
    $('btn-types-reset').click(); // còn F1-0001 thuộc loại tự thêm -> alert chặn
    assert.ok([...$('types-list').children].some((li) => li.querySelector('.type-name').textContent === 'Soi phân tìm KST'), 'loại tự thêm vẫn còn sau khi khôi phục mặc định bị chặn');
    assert.strictEqual(window.validateTypeDefs(window.getTestTypes()).length, 0, 'danh mục hiện hành phải hợp lệ');
    assert.ok(window.validateTypeDefs([]).length > 0, 'danh mục rỗng phải bị coi là không hợp lệ');
  });

  test('nhập giọng nói: trình duyệt không hỗ trợ thì tính năng tự ẩn + báo rõ, không văng lỗi (đường hỗ trợ cần Chrome thật)', () => {
    assert.strictEqual(typeof window.startVoiceInput, 'function');
    assert.strictEqual(window.voiceSupported(), false, 'môi trường test không có SpeechRecognition');
    document.querySelector('[data-view="today"]').click();
    $('fab-add').click();
    assert.ok(visible($('view-form')));
    assert.strictEqual(document.querySelectorAll('.mic-btn').length, 0, 'không hỗ trợ giọng nói thì không hiện nút micro nào');
    assert.strictEqual(window.startVoiceInput($('input-note'), null), false, 'gọi nhập giọng nói khi không hỗ trợ phải trả về false thay vì văng lỗi');
    $('btn-cancel').click();
  });

  test('xuất CSV + thống kê TAT: tab Lọc & Xuất hiện dòng thời gian trả kết quả; buildCsv có BOM, tách cột bằng ";", tính đúng số phút', () => {
    document.querySelector('[data-view="export"]').click();
    assert.ok($('btn-export-csv'), 'có nút Xuất CSV');
    $('btn-apply-filter').click();
    assert.ok($('export-stats').textContent.includes('Đã phát hành'), 'có dòng thống kê phát hành: ' + $('export-stats').textContent);
    assert.ok($('export-stats').textContent.includes('Thời gian trả kết quả'), 'có thống kê thời gian trả kết quả');
    assert.strictEqual(typeof window.buildCsv, 'function');
    const t0 = new Date();
    const csv = window.buildCsv([{
      testId: 'CSV-1', typeId: 'sp', results: { hongCau: '(+)' }, note: 'ghi;chu',
      createdAt: t0.toISOString(), releaseAt: new Date(t0.getTime() + 30 * 60000).toISOString(),
    }]);
    assert.strictEqual(csv.charCodeAt(0), 0xFEFF, 'CSV bắt đầu bằng BOM để Excel đọc đúng tiếng Việt');
    assert.ok(csv.includes('CSV-1'));
    assert.ok(csv.includes('Đã phát hành'));
    assert.ok(csv.includes(';30'), 'cột thời gian trả kết quả = 30 phút');
    assert.ok(csv.includes('"ghi;chu"'), 'ô chứa dấu ; phải được bọc ngoặc kép');
    $('btn-export-csv').click(); // không được văng lỗi trong môi trường test
  });

  test('gộp dữ liệu từ file: thêm mẫu chưa có, gộp lại file cũ không tạo bản sao trùng', () => {
    assert.ok($('btn-backup-merge'), 'có nút Gộp dữ liệu từ file');
    const nowIso = new Date().toISOString();
    const fileJson = JSON.stringify({
      app: 'LabEntry', version: 1, exportedAt: nowIso,
      records: [{ uid: 'mg-1', testId: 'MERGE-0001', typeId: 'sp', results: {}, note: '', releaseAt: null, timerEndsAt: null, createdAt: nowIso, updatedAt: nowIso }],
    });
    const oldConfirm = window.confirm;
    window.confirm = () => true;
    const okMerge = window.importBackupText(fileJson, 'merge');
    window.confirm = oldConfirm;
    assert.strictEqual(okMerge, true);
    document.querySelector('[data-view="today"]').click();
    assert.ok([...$('list-today').children].some((x) => x.textContent.includes('MERGE-0001')), 'mẫu mới trong file phải được gộp vào danh sách');
    const countAfterFirst = $('list-today').children.length;
    window.confirm = () => true;
    window.importBackupText(fileJson, 'merge');
    window.confirm = oldConfirm;
    document.querySelector('[data-view="today"]').click();
    assert.strictEqual($('list-today').children.length, countAfterFirst, 'gộp lại cùng một file không được tạo bản sao trùng');
  });

  test('KTV (v27): chọn KTV trực -> quét nhận đóng dấu người nhận; lưu kết quả đóng dấu người thực hiện; sửa kết quả thì người thực hiện đổi sang người trực đang sửa; phát hành đóng dấu người phát hành; hủy phát hành xóa dấu', async () => {
    /* Dựng danh sách KTV qua hộp thoại quản lý */
    document.querySelector('[data-view="today"]').click();
    $('btn-staff-manage').click();
    assert.ok(visible($('staff-modal')));
    setInput($('input-staff-name'), 'Nguyễn Văn A');
    setInput($('input-staff-pin'), '111111');
    setInput($('input-staff-pin2'), '111111');
    $('btn-staff-add').click();
    await sleep(80);
    setInput($('input-staff-name'), 'Lê Thị Bình');
    setInput($('input-staff-pin'), '222222');
    setInput($('input-staff-pin2'), '222222');
    $('btn-staff-add').click();
    await sleep(80);
    assert.strictEqual($('staff-list').children.length, 3); /* 2 người của test này + KTV Kiểm Tra dựng sẵn từ v41 */
    $('btn-staff-close').click();
    /* A trực: quét nhận một mẫu */
    setSelect($('operator-select'), 'Nguyễn Văn A');
    await nhapPinVao('111111');
    assert.strictEqual($('scanner-operator-select').value, 'Nguyễn Văn A', 'ô KTV ở màn quét phải đồng bộ với KTV trực');
    $('btn-scan-today').click();
    setSelect($('scanner-type-select'), 'cao-tim-nam');
    assert.strictEqual(window.acceptScanCode('V27-0001'), true);
    $('btn-scanner-close').click();
    const row = [...$('list-today').children].find((x) => x.textContent.includes('V27-0001'));
    assert.ok(row);
    /* Mẫu chưa có kết quả thì chưa có nút Xem — kiểm dấu người nhận qua form sửa */
    row.querySelector('[data-action="edit"]').click();
    assert.strictEqual($('input-receiver').value, 'Nguyễn Văn A', 'quét nhận phải đóng dấu KTV nhận = người trực lúc quét');
    /* Đổi sang B trực, nhập kết quả rồi lưu: người thực hiện = B */
    $('btn-cancel').click();
    setSelect($('operator-select'), 'Lê Thị Bình');
    await nhapPinVao('222222');
    row.querySelector('[data-action="edit"]').click();
    setInput($('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    assert.strictEqual($('input-performer').value, 'Lê Thị Bình', 'vừa sửa kết quả thì ô người thực hiện tự chuyển sang người trực');
    $('btn-save').click();
    /* F25: sau khi nhận mẫu, app ở tab Quản lý; sửa xong vẫn ở Quản lý — mẫu đã có kết quả nằm ở nhóm Chờ phát hành */
    const row2 = [...$('list-pending').children].find((x) => x.textContent.includes('V27-0001'));
    row2.querySelector('[data-action="view"]').click();
    assert.ok(visible($('summary-modal')));
    assert.ok(visible($('sum-staff')), 'trang Xem phải hiện khối KTV khi đã có dấu');
    assert.strictEqual($('sum-receiver').textContent, 'Nguyễn Văn A');
    assert.strictEqual($('sum-performer').textContent, 'Lê Thị Bình');
    /* B phát hành ngay trong Xem -> tự thoát (v26) + đóng dấu người phát hành = B */
    $('btn-summary-release').click();
    assert.ok(!visible($('summary-modal')), 'phát hành xong Xem tự thoát');
    document.querySelector('[data-view="today"]').click(); /* về Hôm nay để danh sách được dựng lại rồi mới mở Xem kiểm dấu */
    const row3 = [...$('list-today').children].find((x) => x.textContent.includes('V27-0001'));
    row3.querySelector('[data-action="view"]').click();
    assert.strictEqual($('sum-releaser').textContent, 'Lê Thị Bình', 'phát hành phải đóng dấu KTV phát hành = người trực lúc phát hành');
    assert.ok(visible($('btn-summary-unrelease')), 'đã phát hành thì Xem có nút Hủy phát hành');
    /* Hủy phát hành: quay về Chờ phát hành, dấu phát hành bị xóa */
    $('btn-summary-unrelease').click();
    assert.ok(!visible($('summary-modal')), 'hủy phát hành xong Xem tự thoát');
    document.querySelector('[data-view="manage"]').click();
    $('btn-panel-pending').click();
    assert.ok([...$('list-pending').children].some((x) => x.textContent.includes('V27-0001')), 'hủy phát hành xong mẫu quay về nhóm Chờ phát hành');
    /* A trực lại, sửa kết quả -> người thực hiện đổi sang A (yêu cầu của Minh) */
    document.querySelector('[data-view="today"]').click();
    setSelect($('operator-select'), 'Nguyễn Văn A');
    await nhapPinVao('111111');
    const row4 = [...$('list-today').children].find((x) => x.textContent.includes('V27-0001'));
    row4.querySelector('[data-action="edit"]').click();
    setInput($('fields-container').querySelector('[data-field="ketQua"]'), 'Có sợi nấm');
    $('btn-save').click();
    const row5 = [...$('list-today').children].find((x) => x.textContent.includes('V27-0001'));
    row5.querySelector('[data-action="view"]').click();
    assert.strictEqual($('sum-performer').textContent, 'Nguyễn Văn A', 'sửa kết quả thì KTV thực hiện phải đổi sang người trực đang sửa');
    assert.strictEqual($('sum-releaser').textContent, '—', 'dấu phát hành đã bị xóa khi hủy phát hành');
    $('btn-summary-close').click();
  });

  test('PIN của KTV (v32): đổi KTV trực phải nhập đúng PIN — sai thì báo lỗi và hủy thì không đổi; đúng mới đổi; file sao lưu không chứa PIN dạng gốc, chỉ có băm', async () => {
    document.querySelector('[data-view="today"]').click();
    assert.strictEqual($('operator-select').value, 'Nguyễn Văn A');
    /* Sai PIN: hộp thoại báo lỗi và còn mở; hủy thì KTV trực giữ nguyên */
    setSelect($('operator-select'), 'Lê Thị Bình');
    for (let i = 0; i < 60 && $('pin-modal').classList.contains('hidden'); i++) await sleep(20);
    assert.ok(!$('pin-modal').classList.contains('hidden'), 'đổi KTV trực phải hiện hộp thoại PIN');
    setInput($('pin-input'), '999999');
    $('btn-pin-ok').click();
    await sleep(100);
    assert.ok(!$('pin-modal').classList.contains('hidden'), 'sai PIN thì hộp thoại còn mở để nhập lại');
    assert.ok(visible($('pin-error')), 'sai PIN phải hiện thông báo lỗi');
    $('btn-pin-cancel').click();
    await sleep(60);
    assert.strictEqual($('operator-select').value, 'Nguyễn Văn A', 'hủy nhập PIN thì KTV trực giữ nguyên');
    /* Đúng PIN: đổi được, ô ở màn quét đồng bộ */
    setSelect($('operator-select'), 'Lê Thị Bình');
    await nhapPinVao('222222');
    assert.strictEqual($('operator-select').value, 'Lê Thị Bình');
    assert.strictEqual($('scanner-operator-select').value, 'Lê Thị Bình', 'đổi trực có PIN xong, ô ở màn quét phải đồng bộ');
    /* File sao lưu: PIN chỉ ở dạng băm, không lộ dạng gốc */
    document.querySelector('[data-view="export"]').click();
    let captured = null;
    const origDl = window.downloadTextFile;
    window.downloadTextFile = (name, text) => { captured = text; };
    $('btn-backup-export').click();
    window.downloadTextFile = origDl;
    assert.ok(captured && !captured.includes('222222') && !captured.includes('111111'), 'file sao lưu TUYỆT ĐỐI không chứa PIN dạng gốc');
    const parsedFile = JSON.parse(captured);
    const binh = parsedFile.staff.find((x) => (typeof x === 'string' ? x : x.name) === 'Lê Thị Bình');
    assert.ok(binh && typeof binh.pinHash === 'string' && binh.pinHash.length >= 16, 'danh sách KTV trong file phải mang băm PIN thay cho PIN gốc');
    /* Đổi về A để các test sau giữ nguyên trạng thái */
    document.querySelector('[data-view="today"]').click();
    setSelect($('operator-select'), 'Nguyễn Văn A');
    await nhapPinVao('111111');
    assert.strictEqual($('operator-select').value, 'Nguyễn Văn A');
  });

  test('tùy chỉnh bản in (v27): mặc định đúng 7 cột cũ; bật cột KTV thì xem trước và vùng in thật đều có; ghi tên đơn vị hiện ở đầu trang; khôi phục mặc định đưa mọi thứ về cũ', () => {
    document.querySelector('[data-view="export"]').click();
    const defHeads = [...$('print-area').querySelectorAll('thead th')].map((th) => th.textContent);
    assert.deepStrictEqual(defHeads, ['STT', 'ID Xét Nghiệm', 'Loại xét nghiệm', 'Kết quả', 'Ghi chú', 'Ngày giờ nhập', 'Ngày giờ phát hành'], 'bố cục mặc định phải y như bản in trước đây');
    $('btn-printcfg').click();
    assert.ok(visible($('view-printcfg')));
    assert.ok($('pcfg-preview').textContent.includes('2611050001'), 'xem trước phải có dữ liệu mẫu');
    assert.ok(!$('pcfg-preview').textContent.includes('KTV nhận'), 'cột KTV mặc định tắt nên chưa hiện');
    /* Bật 3 cột KTV (hàng theo thứ tự registry: receiver/performer/releaser ở cuối;
       v77 chèn cột "Ngày giờ có kết quả" sau cột nhập nên registry có 13 cột) */
    const colRows = $('pcfg-columns').children;
    assert.strictEqual(colRows.length, 13, 'phải có đủ 13 cột để tùy chỉnh');
    colRows[10].querySelector('.pc-visible').click();
    colRows[11].querySelector('.pc-visible').click();
    colRows[12].querySelector('.pc-visible').click();
    assert.ok($('pcfg-preview').textContent.includes('KTV nhận'), 'xem trước phải hiện cột KTV sau khi bật');
    assert.ok($('pcfg-preview').textContent.includes('Trần Văn An'), 'xem trước phải hiện tên KTV mẫu ở cột KTV');
    setInput($('pcfg-org'), 'TRUNG TÂM XÉT NGHIỆM MẪU');
    assert.ok($('pcfg-preview').textContent.includes('TRUNG TÂM XÉT NGHIỆM MẪU'), 'tên đơn vị phải hiện ở đầu trang xem trước');
    $('btn-pcfg-back').click();
    assert.ok(visible($('view-export')));
    const heads2 = [...$('print-area').querySelectorAll('thead th')].map((th) => th.textContent);
    assert.ok(heads2.includes('KTV nhận') && heads2.includes('KTV thực hiện') && heads2.includes('KTV phát hành'), 'vùng in thật phải có 3 cột KTV sau khi bật');
    assert.ok($('print-area').textContent.includes('TRUNG TÂM XÉT NGHIỆM MẪU'), 'vùng in thật phải có đầu trang đơn vị');
    /* Khôi phục mặc định */
    $('btn-printcfg').click();
    $('btn-pcfg-reset').click();
    assert.strictEqual($('pcfg-org').value, '', 'khôi phục mặc định phải xóa tên đơn vị');
    assert.ok(!$('pcfg-preview').textContent.includes('KTV nhận'), 'khôi phục mặc định phải tắt lại cột KTV');
    $('btn-pcfg-back').click();
  });

  test('ngắt trang bản in (v38): bảng có tfoot đóng khung với colspan bằng số cột; CSS khai thead/tfoot lặp và chống cắt đôi dòng', () => {
    document.querySelector('[data-view="export"]').click();
    const thCount = $('print-area').querySelectorAll('thead th').length;
    const footTd = $('print-area').querySelector('tfoot .sh-close td');
    assert.ok(footTd, 'bảng in phải có dòng tfoot đóng khung (.sh-close)');
    assert.strictEqual(Number(footTd.getAttribute('colspan')), thCount, 'colspan của dòng đóng phải bằng số cột đang in');
    const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    assert.ok(css.includes('table-footer-group'), 'CSS phải khai tfoot lặp cuối mỗi trang');
    assert.ok(css.includes('table-header-group'), 'CSS phải khai thead lặp đầu mỗi trang');
    assert.ok(css.includes('break-inside: avoid'), 'CSS phải chống cắt đôi một dòng mẫu qua hai trang');
  });

  test('phụ đề khoảng ngày trên bản in (v39): ngày lọc yyyy-mm-dd phải in ra dd/mm/yyyy kiểu Việt Nam', () => {
    document.querySelector('[data-view="export"]').click();
    setInput($('f-from'), '2026-11-05');
    setInput($('f-to'), '2026-11-05');
    $('btn-apply-filter').click(); /* app chỉ áp lọc khi bấm nút (trước đây test đậu nhờ ngày chạy trùng ngày kỳ vọng) */
    const sub = $('print-area').querySelector('.sh-subtitle');
    assert.ok(sub, 'bản in phải có phụ đề khoảng ngày khi đã đặt lọc ngày');
    assert.strictEqual(sub.textContent, '(05/11/2026 đến 05/11/2026)');
  });

  test('bản in đợt 2 (v28): tách mỗi trường thành cột riêng + phân nhóm theo loại + sọc xen kẽ + màu nền tiêu đề đậm', () => {
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    /* Tách cột: nhãn trường của Soi tươi và SP thành cột riêng trong xem trước */
    setSelect($('pcfg-resultsmode'), 'split');
    const heads = [...$('pcfg-preview').querySelectorAll('thead th')].map((th) => th.textContent);
    assert.ok(heads.includes('Trichomonas'), 'chế độ tách cột phải có cột Trichomonas');
    assert.ok(heads.includes('Nấm'), 'chế độ tách cột phải có cột Nấm của Soi tươi');
    assert.strictEqual(heads.filter((h) => h === 'Kết quả').length, 1, 'nhiều loại cùng có trường "Kết quả" thì gộp chung 1 cột');
    assert.ok($('pcfg-preview').textContent.includes('(+)'), 'ô Trichomonas của mẫu soi tươi hiện mức đã chọn');
    /* Phân nhóm theo loại: 3 mẫu thuộc 3 loại -> 3 dòng nhóm */
    setSelect($('pcfg-groupby'), 'type');
    const groups = $('pcfg-preview').querySelectorAll('.sh-group');
    assert.strictEqual(groups.length, 3, 'phải có 3 dòng phân nhóm theo loại');
    assert.ok([...groups].some((g) => g.textContent.includes('Soi tươi huyết trắng')));
    /* Sọc xen kẽ + màu tiêu đề */
    $('pcfg-zebra').click();
    let sheet = $('pcfg-preview').querySelector('.sheet');
    assert.ok(sheet.classList.contains('zebra'), 'bật sọc thì tờ có lớp zebra');
    assert.ok($('pcfg-preview').querySelectorAll('tbody tr.alt').length >= 1, 'phải có dòng được tô sọc');
    setSelect($('pcfg-headercolor'), '#1e88e5');
    sheet = $('pcfg-preview').querySelector('.sheet');
    assert.ok(sheet.classList.contains('hc-dark'), 'màu xanh đậm thì hàng tiêu đề chữ trắng');
    assert.ok(sheet.getAttribute('style').includes('--sh-head:#1e88e5'), 'biến màu tiêu đề phải mang màu đã chọn');
    /* Dọn về mặc định cho các test sau */
    $('btn-pcfg-reset').click();
    sheet = $('pcfg-preview').querySelector('.sheet');
    assert.ok(!sheet.classList.contains('zebra'), 'khôi phục mặc định phải tắt sọc');
    $('btn-pcfg-back').click();
  });

  test('mẫu bố cục + sao lưu kèm bố cục (v28): lưu mẫu rồi áp dụng lại được; file sao lưu mang theo bố cục, phục hồi là áp dụng', () => {
    window.prompt = () => 'Mẫu T28';
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    setInput($('pcfg-title'), 'BANG KQ T28');
    $('btn-preset-save').click();
    assert.ok([...$('pcfg-preset').options].some((o) => o.value === 'Mẫu T28'), 'mẫu vừa lưu phải có trong danh sách mẫu');
    /* Đổi cấu hình đi chỗ khác rồi áp dụng mẫu -> quay lại đúng cấu hình đã lưu */
    $('btn-pcfg-reset').click();
    assert.strictEqual($('pcfg-title').value, 'Danh sách kết quả xét nghiệm', 'reset đưa tiêu đề về mặc định');
    setSelect($('pcfg-preset'), 'Mẫu T28');
    $('btn-preset-apply').click();
    assert.strictEqual($('pcfg-title').value, 'BANG KQ T28', 'áp dụng mẫu phải khôi phục tiêu đề đã lưu');
    /* Sao lưu: file JSON phải kèm printLayout; phục hồi file đó áp dụng luôn bố cục */
    $('btn-pcfg-back').click();
    let captured = null;
    const origDl = window.downloadTextFile;
    window.downloadTextFile = (name, text) => { captured = text; };
    $('btn-backup-export').click();
    window.downloadTextFile = origDl;
    assert.ok(captured, 'phải bắt được nội dung file sao lưu');
    const parsedFile = JSON.parse(captured);
    assert.ok(parsedFile.printLayout && parsedFile.printLayout.title === 'BANG KQ T28', 'file sao lưu phải kèm bố cục bản in');
    $('btn-printcfg').click();
    $('btn-pcfg-reset').click();
    assert.strictEqual($('pcfg-title').value, 'Danh sách kết quả xét nghiệm');
    $('btn-pcfg-back').click();
    const okImp = window.importBackupText(captured);
    assert.strictEqual(okImp, true, 'phục hồi file vừa sao lưu phải thành công');
    document.querySelector('[data-view="export"]').click();
    assert.ok($('print-area').textContent.includes('BANG KQ T28'), 'sau phục hồi, vùng in thật phải dùng bố cục trong file');
    /* Dọn bố cục về mặc định cho các test sau */
    $('btn-printcfg').click();
    $('btn-pcfg-reset').click();
    $('btn-pcfg-back').click();
  });

  test('phiếu Sổ theo dõi tôn trọng tùy chỉnh (v99): khối chữ ký + dòng TAT + màu tiêu đề hiện trên tờ Sổ', () => {
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    setSelect($('pcfg-style'), 'ledger');
    if (!$('pcfg-sig1-on').checked) $('pcfg-sig1-on').click();
    setInput($('pcfg-sig1-title'), 'BAC SI PHU TRACH T99');
    if (!$('pcfg-tat').checked) $('pcfg-tat').click();
    setSelect($('pcfg-headercolor'), '#1e88e5');
    const sheet = $('pcfg-preview').querySelector('.sheet.ledger');
    assert.ok(sheet, 'xem trước phải là tờ Sổ theo dõi');
    assert.ok($('pcfg-preview').querySelector('.sh-sigs'), 'tờ Sổ phải có khối chữ ký (.sh-sigs) như kiểu Danh sách');
    assert.ok($('pcfg-preview').textContent.includes('BAC SI PHU TRACH T99'), 'chức danh chữ ký đã bật phải in trên tờ Sổ');
    assert.ok($('pcfg-preview').querySelector('.sh-tat'), 'tờ Sổ phải có dòng thống kê TAT khi bật');
    assert.ok(sheet.classList.contains('hc-dark'), 'màu tiêu đề xanh đậm -> tờ Sổ mang lớp hc-dark');
    assert.ok((sheet.getAttribute('style') || '').includes('--sh-head:#1e88e5'), 'tờ Sổ mang đúng màu tiêu đề đã chọn');
    /* Dọn về mặc định cho các test sau */
    $('btn-pcfg-reset').click();
    $('btn-pcfg-back').click();
  });

  test('mục Cột sửa theo kiểu phiếu đang chọn (v101): chọn Sổ thì sửa bộ cột Sổ, cột Danh sách không đổi', () => {
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    setSelect($('pcfg-style'), 'ledger');
    const rows = document.querySelectorAll('#pcfg-columns .pcfg-col');
    assert.strictEqual(rows.length, 12, 'kiểu Sổ có 12 cột cấu hình riêng');
    assert.strictEqual($('pcfg-columns-for').textContent, 'Sổ theo dõi', 'mục Cột ghi rõ đang sửa cho kiểu Sổ');
    const firstLabel = rows[0].querySelector('.pc-label');
    assert.strictEqual(firstLabel.value, 'SID', 'cột đầu tiên của Sổ là SID');
    setInput(firstLabel, 'MA MAU UI V101');
    const saved = JSON.parse(window.localStorage.getItem('labentry.print.v1'));
    assert.strictEqual(saved.ledgerColumns[0].label, 'MA MAU UI V101', 'tên cột Sổ đã sửa được lưu vào ledgerColumns');
    assert.ok($('pcfg-preview').textContent.includes('MA MAU UI V101'), 'xem trước tờ Sổ dùng tên cột mới');
    setSelect($('pcfg-style'), 'list');
    const listRows = document.querySelectorAll('#pcfg-columns .pcfg-col');
    assert.strictEqual(listRows[0].querySelector('.pc-label').value, 'STT', 'cột Danh sách không bị đụng khi sửa cột Sổ');
    /* Dọn về mặc định cho các test sau */
    $('btn-pcfg-reset').click();
    $('btn-pcfg-back').click();
  });

  test('khối chữ ký sau khi áp dụng mẫu (v98): sửa chữ ký sau "Dùng mẫu" phải vào cài đặt đã lưu + hiện ở xem trước', () => {
    window.prompt = () => 'Mẫu T98';
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    $('btn-preset-save').click();
    assert.ok([...$('pcfg-preset').options].some((o) => o.value === 'Mẫu T98'), 'mẫu T98 phải có trong danh sách mẫu');
    setSelect($('pcfg-preset'), 'Mẫu T98');
    $('btn-preset-apply').click();
    /* Sửa khối chữ ký 1 SAU khi áp dụng mẫu — trước v98 handler giữ object chữ ký
       của printSettings cũ nên sửa xong bản in không đổi (Minh báo 2026-11-18) */
    if (!$('pcfg-sig1-on').checked) $('pcfg-sig1-on').click();
    setInput($('pcfg-sig1-title'), 'BAC SI PHU TRACH T98');
    setInput($('pcfg-sig1-name'), 'Ten Ky T98');
    setSelect($('pcfg-sig1-align'), 'right');
    const savedSig = JSON.parse(window.localStorage.getItem('labentry.print.v1')).sigs[0];
    assert.strictEqual(savedSig.on, true, 'bật khối chữ ký sau áp dụng mẫu phải được lưu');
    assert.strictEqual(savedSig.title, 'BAC SI PHU TRACH T98', 'tiêu đề khối chữ ký sau áp dụng mẫu phải được lưu');
    assert.strictEqual(savedSig.name, 'Ten Ky T98', 'họ tên khối chữ ký sau áp dụng mẫu phải được lưu');
    assert.strictEqual(savedSig.align, 'right', 'căn lề khối chữ ký sau áp dụng mẫu phải được lưu');
    assert.ok($('pcfg-preview').textContent.includes('BAC SI PHU TRACH T98'), 'xem trước phải hiện tiêu đề khối chữ ký vừa sửa');
    assert.ok($('pcfg-preview').textContent.includes('Ten Ky T98'), 'xem trước phải hiện họ tên khối chữ ký vừa sửa');
    /* Dọn: xóa mẫu T98, khôi phục mặc định */
    setSelect($('pcfg-preset'), 'Mẫu T98');
    $('btn-preset-del').click();
    $('btn-pcfg-reset').click();
    $('btn-pcfg-back').click();
  });

  test('phân nhóm theo loại (v29): mẫu cùng loại nằm xen kẽ trong danh sách vẫn gom về đúng một nhóm', () => {
    const settings = window.normalizePrintSettings(null);
    settings.groupBy = 'type';
    const now = Date.now();
    const iso = (m) => new Date(now - m * 60000).toISOString();
    const base = { note: '', releaseAt: null, receiver: '', performer: '', releaser: '', timerEndsAt: null };
    const recs = [
      Object.assign({}, base, { uid: 'g1', testId: 'G-A1', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, createdAt: iso(30), updatedAt: iso(30) }),
      Object.assign({}, base, { uid: 'g2', testId: 'G-B1', typeId: 'mau-an', results: { ketQua: 'Âm tính' }, createdAt: iso(20), updatedAt: iso(20) }),
      Object.assign({}, base, { uid: 'g3', testId: 'G-A2', typeId: 'cao-tim-nam', results: {}, createdAt: iso(10), updatedAt: iso(10) }),
    ];
    const div = document.createElement('div');
    div.innerHTML = window.renderSheet(settings, recs, {});
    const groups = div.querySelectorAll('.sh-group');
    assert.strictEqual(groups.length, 2, '2 loại xen kẽ nhau phải cho đúng 2 dòng nhóm, không tách trùng');
    const dataRows = [...div.querySelectorAll('tbody tr')].filter((tr) => !tr.classList.contains('sh-group'));
    assert.deepStrictEqual(dataRows.map((tr) => tr.children[1].textContent), ['G-A1', 'G-A2', 'G-B1'], 'hai mẫu Cạo tìm nấm phải nằm cạnh nhau trong cùng một nhóm');
  });

  test('sao lưu trọn gói (v30): file kèm danh sách KTV + KTV trực + mẫu bố cục; phục hồi dùng theo file; gộp chỉ thêm phần chưa có và không đổi KTV trực', async () => {
    document.querySelector('[data-view="today"]').click();
    setSelect($('operator-select'), 'Nguyễn Văn A');
    await nhapPinVao('111111'); /* đổi trực phải qua PIN thì KTV trực mới thật sự là A (trước đây thiếu bước này mà không lộ vì test chưa từng chạy hết) */
    /* Chụp file sao lưu hiện tại (đã có 2 KTV + mẫu "Mẫu T28" từ các test trước) */
    document.querySelector('[data-view="export"]').click();
    let captured = null;
    const origDl = window.downloadTextFile;
    window.downloadTextFile = (name, text) => { captured = text; };
    $('btn-backup-export').click();
    window.downloadTextFile = origDl;
    const parsedFile = JSON.parse(captured);
    assert.ok(Array.isArray(parsedFile.staff) && parsedFile.staff.some((x) => (typeof x === 'string' ? x : x.name) === 'Lê Thị Bình'), 'file phải kèm danh sách KTV');
    assert.strictEqual(parsedFile.operator, 'Nguyễn Văn A', 'file phải kèm KTV trực đang chọn');
    assert.ok(Array.isArray(parsedFile.printPresets) && parsedFile.printPresets.some((p) => p.name === 'Mẫu T28'), 'file phải kèm thư viện mẫu bố cục');
    /* Làm lệch trạng thái máy: xóa 1 KTV, bỏ KTV trực, xóa 1 mẫu bố cục */
    const mutate = async () => {
      document.querySelector('[data-view="today"]').click();
      /* v103: chỉ xóa được user của chính mình — muốn làm lệch bằng cách xóa
         Bình thì phải đăng nhập bằng Bình (PIN 222222) rồi tự xóa */
      setSelect($('operator-select'), 'Lê Thị Bình');
      await nhapPinVao('222222');
      $('btn-staff-manage').click();
      const del = $('staff-list').querySelector('[data-staff-del="Lê Thị Bình"]');
      if (del) del.click();
      $('btn-staff-close').click();
      document.querySelector('[data-view="export"]').click();
      $('btn-printcfg').click();
      if ([...$('pcfg-preset').options].some((o) => o.value === 'Mẫu T28')) {
        setSelect($('pcfg-preset'), 'Mẫu T28');
        $('btn-preset-del').click();
      }
      $('btn-pcfg-back').click();
    };
    await mutate();
    document.querySelector('[data-view="today"]').click();
    $('btn-staff-manage').click();
    assert.strictEqual($('staff-list').children.length, 2, 'sau khi xóa Bình chỉ còn A và KTV Kiểm Tra (v41)');
    $('btn-staff-close').click();
    /* PHỤC HỒI: danh sách KTV + KTV trực + mẫu quay lại đúng theo file */
    assert.strictEqual(window.importBackupText(captured), true);
    assert.strictEqual($('operator-select').value, '', 'phục hồi phải đặt KTV trực về "chưa chọn" — không nhận KTV trực từ file (v34)');
    $('btn-staff-manage').click();
    assert.strictEqual($('staff-list').children.length, 3, 'phục hồi phải khôi phục đủ KTV trong file (A, Bình và KTV Kiểm Tra gieo sẵn từ v41)');
    $('btn-staff-close').click();
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    assert.ok([...$('pcfg-preset').options].some((o) => o.value === 'Mẫu T28'), 'phục hồi phải khôi phục mẫu bố cục');
    $('btn-pcfg-back').click();
    /* GỘP: thêm lại phần thiếu nhưng KHÔNG đổi KTV trực của máy */
    await mutate();
    document.querySelector('[data-view="today"]').click();
    setSelect($('operator-select'), '');
    assert.strictEqual(window.importBackupText(captured, 'merge'), true);
    assert.strictEqual($('operator-select').value, '', 'gộp dữ liệu không được đổi KTV trực của máy');
    $('btn-staff-manage').click();
    assert.strictEqual($('staff-list').children.length, 3, 'gộp phải thêm lại KTV còn thiếu (A, Bình và KTV Kiểm Tra gieo sẵn từ v41)');
    $('btn-staff-close').click();
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    assert.ok([...$('pcfg-preset').options].some((o) => o.value === 'Mẫu T28'), 'gộp phải thêm lại mẫu bố cục còn thiếu');
    $('btn-pcfg-back').click();
    document.querySelector('[data-view="today"]').click();
    setSelect($('operator-select'), 'Nguyễn Văn A');
    await nhapPinVao('111111');
  });

  test('sao lưu kèm danh mục: file sao lưu có "types" thì phục hồi áp dụng cả danh mục của file (chạy trước test sao lưu cuối)', () => {
    const extra = { id: 'xn-file', name: 'XN Từ File', fields: [{ key: 'ketQua', label: 'Kết quả', type: 'text' }] };
    const types = window.getTestTypes().concat([extra]);
    const nowIso = new Date().toISOString();
    const fileJson = JSON.stringify({
      app: 'LabEntry', version: 1, exportedAt: nowIso, types,
      records: [{ uid: 'ft-1', testId: 'FILE-0001', typeId: 'xn-file', results: { ketQua: 'Dương tính' }, note: '', releaseAt: null, timerEndsAt: null, createdAt: nowIso, updatedAt: nowIso }],
    });
    const oldConfirm = window.confirm;
    window.confirm = () => true;
    const okImp = window.importBackupText(fileJson);
    window.confirm = oldConfirm;
    assert.strictEqual(okImp, true);
    assert.ok(window.getTestType('xn-file'), 'loại trong file sao lưu phải được áp dụng trên máy này');
    document.querySelector('[data-view="today"]').click();
    assert.ok([...$('list-today').children].some((x) => x.textContent.includes('FILE-0001')), 'bản ghi thuộc loại trong file phải hiện lên được');
  });

  test('sao lưu & phục hồi: có đủ nút ở tab Lọc & Xuất; nhập file hợp lệ thay dữ liệu và hiện lên danh sách; file hỏng bị từ chối (test này chạy cuối vì nó thay toàn bộ dữ liệu)', () => {
    document.querySelector('[data-view="export"]').click();
    assert.ok($('btn-backup-export'), 'có nút Tải file sao lưu');
    assert.ok($('btn-backup-import'), 'có nút Phục hồi từ file');
    assert.ok($('backup-file'), 'có ô chọn file sao lưu');
    assert.strictEqual(typeof window.importBackupText, 'function');
    const backupJson = JSON.stringify({
      app: 'LabEntry', kind: 'labentry-backup', version: 1, exportedAt: new Date().toISOString(),
      records: [{ uid: 'bk-uid-1', testId: 'BK-0001', typeId: 'sp', results: { hongCau: '(+)' }, note: '', releaseAt: null, timerEndsAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    });
    const oldConfirm = window.confirm;
    window.confirm = () => true;
    const okImport = window.importBackupText(backupJson);
    window.confirm = oldConfirm;
    assert.strictEqual(okImport, true, 'nhập file hợp lệ + đồng ý ghi đè -> phục hồi thành công');
    document.querySelector('[data-view="today"]').click();
    const todayRow = (id) => [...$('list-today').children].find((x) => x.textContent.includes(id));
    assert.ok(todayRow('BK-0001'), 'bản ghi vừa phục hồi phải hiện ở danh sách Hôm nay');
    assert.strictEqual(window.importBackupText('{khong phai json'), false, 'file hỏng phải bị từ chối');
    assert.ok(todayRow('BK-0001'), 'phục hồi hỏng không làm mất dữ liệu vừa phục hồi');
  });

  test('đầu trang 3 vùng + khối tài liệu + mã vạch Code128 (v40 F21)', () => {
    document.querySelector('[data-view="export"]').click();
    $('btn-printcfg').click();
    setSelect($('pcfg-header-layout'), 'grid3');
    setSelect($('pcfg-right-zone'), 'doc');
    assert.ok(!$('pcfg-doc-block').classList.contains('hidden'), 'chọn khối tài liệu thì khối chỉnh sửa phải hiện');
    assert.ok($('pcfg-logo2-block').classList.contains('hidden'), 'khối ảnh thứ hai phải ẩn khi đang chọn khối tài liệu');
    setInput($('pcfg-doc1-value'), 'BM.04/QTXN');
    setInput($('pcfg-doc2-value'), '02');
    $('pcfg-doc-barcode').click();
    let head = $('pcfg-preview').querySelector('.sh-header');
    assert.ok(head && head.classList.contains('grid3'), 'xem trước phải dùng bố cục grid3');
    const box = $('pcfg-preview').querySelector('.sh-docbox');
    assert.ok(box, 'phải có khối tài liệu ở góc phải');
    assert.ok(box.textContent.includes('Mã tài liệu') && box.textContent.includes('BM.04/QTXN'), 'khối phải hiện mã tài liệu đã nhập');
    assert.ok(box.textContent.includes('Lần ban hành') && box.textContent.includes('02'), 'khối phải hiện lần ban hành đã nhập');
    const cv = box.querySelector('canvas.sh-barcode');
    assert.ok(cv, 'phải có canvas mã vạch dưới khối');
    assert.strictEqual(cv.getAttribute('data-text'), 'BM.04/QTXN', 'mã vạch phải mã hóa đúng mã tài liệu');
    /* Bộ mã hóa Code128: 1 ký tự = start(11) + dữ liệu(11) + kiểm tra(11) + dừng(13) + 2 vùng lặng(20) = 66 module */
    assert.strictEqual(window.code128Pattern('A').length, 66);
    assert.ok(window.code128Pattern('BM.04/QTXN').length > 66);
    assert.strictEqual(window.code128Pattern(''), '');
    /* Kiểu căn giữa + vị trí logo "theo bố cục": header phải là center */
    setSelect($('pcfg-header-layout'), 'center');
    setSelect($('pcfg-logo-pos'), 'auto');
    head = $('pcfg-preview').querySelector('.sh-header');
    assert.ok(head.classList.contains('center'), 'kiểu căn giữa thì header phải mang lớp center');
    /* Chuẩn hóa cấu hình hỏng */
    const bad = window.normalizePrintSettings({ docRows: 'x', rightZone: 'zzz', headerLayout: 'grid3', logoPos: 'auto' });
    assert.strictEqual(bad.docRows.length, 5, 'docRows hỏng phải khôi phục đủ 5 dòng mặc định');
    assert.strictEqual(bad.rightZone, 'none');
    assert.strictEqual(bad.headerLayout, 'grid3');
    assert.strictEqual(bad.docRows[0].label, 'Mã tài liệu');
    /* Dọn về mặc định cho các test sau */
    setSelect($('pcfg-header-layout'), 'side');
    setSelect($('pcfg-right-zone'), 'none');
    setInput($('pcfg-doc1-value'), '');
    setInput($('pcfg-doc2-value'), '');
    if ($('pcfg-doc-barcode').checked) $('pcfg-doc-barcode').click();
  });


  test('báo động mẫu tới giờ: banner hiện kể cả ở tab khác, bấm banner mở form, nhập kết quả thì tắt (v42 F23)', () => {
    /* Tạo một mẫu rồi đặt hẹn giờ đã quá hạn ngay (qua store, như dữ liệu thật) */
    $2('fab-add').click();
    setInput2($2('input-testid'), 'TIMER-001');
    $2('btn-save').click();
    const uid = w2.eval("store.getAll().find((r) => r.testId === 'TIMER-001').uid");
    assert.ok(uid, 'phải tạo được mẫu TIMER-001');
    w2.eval("store.update('" + uid + "', { timerEndsAt: new Date(Date.now() - 60000).toISOString() })");
    /* Đang ở tab Lọc & Xuất (mẫu không hề hiển thị) mà vẫn phải báo — đúng lỗi bản cũ */
    d2.querySelector('[data-view="export"]').click();
    w2.eval('timerTick()');
    assert.ok(visible2($2('alarm-banner')), 'mẫu tới giờ phải hiện banner kể cả khi đang ở tab khác');
    assert.ok($2('alarm-banner').textContent.includes('TIMER-001'), 'banner phải ghi rõ ID mẫu tới giờ');
    /* Bấm banner -> mở form của mẫu; mẫu đang được xử lý thì banner ẩn */
    $2('alarm-banner').click();
    assert.ok(visible2($2('view-form')), 'bấm banner phải mở form nhập của mẫu tới giờ');
    w2.eval('timerTick()');
    assert.ok(!visible2($2('alarm-banner')), 'mẫu đang mở trong form thì banner phải ẩn');
    /* Nhập kết quả -> hẹn giờ tự xóa -> banner tắt hẳn */
    setInput2($2('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $2('btn-save').click();
    w2.eval('timerTick()');
    assert.ok(!visible2($2('alarm-banner')), 'nhập kết quả xong banner phải tắt');
    d2.querySelector('[data-view="today"]').click();
  });

  test('cổng KTV trực + nhật ký kiểm toán + log mang theo sao lưu (v41 F22)', () => {
    const auditNow = () => JSON.parse(w2.localStorage.getItem('labentry.audit.v1') || '[]');
    const recsNow = () => JSON.parse(w2.localStorage.getItem('labentry.records.v1') || '[]');
    const rowOf = (id) => [...$2('list-today').children].find((x) => x.textContent.includes(id));
    assert.strictEqual($2('operator-select').value, 'KTV Nhật Ký', 'phiên riêng phải có sẵn người trực');
    /* Nhận mẫu bằng form + sửa kết quả + phát hành khi đang trực: đều vào log */
    $2('fab-add').click();
    setInput2($2('input-testid'), 'AUDIT-001');
    setInput2($2('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $2('btn-save').click();
    assert.ok(rowOf('AUDIT-001'), 'đang trực thì thêm mẫu phải được');
    rowOf('AUDIT-001').querySelector('[data-action="edit"]').click();
    setInput2($2('fields-container').querySelector('[data-field="ketQua"]'), 'Dương tính');
    $2('btn-save').click();
    rowOf('AUDIT-001').querySelector('[data-action="release"]').click();
    let entries = auditNow().filter((e) => e.testId === 'AUDIT-001');
    assert.deepStrictEqual(entries.map((e) => e.action), ['receive', 'save', 'release'], 'log phải có đủ nhận mẫu -> sửa kết quả -> phát hành');
    assert.ok(entries.every((e) => e.actor === 'KTV Nhật Ký'), 'mọi dòng log phải ghi người trực lúc thao tác');
    assert.ok(entries[1].detail.includes('Kết quả: Âm tính → Dương tính'), 'dòng sửa kết quả phải ghi chi tiết cũ → mới, nhận: ' + entries[1].detail);
    /* Quét nhận mẫu khi đang trực */
    w2.eval("scannerState = { source: 'camera', single: false, count: 0, lastCode: '', lastAt: 0 }");
    $2('scanner-type-select').value = 'cao-tim-nam';
    assert.strictEqual(w2.acceptScanCode('AUDIT-SCAN'), true, 'đang trực thì quét nhận mẫu phải được');
    const scanEntry = auditNow().find((e) => e.testId === 'AUDIT-SCAN');
    assert.ok(scanEntry && scanEntry.action === 'receive' && scanEntry.actor === 'KTV Nhật Ký', 'quét nhận mẫu phải vào log');
    /* Xóa mẫu khi đang trực: vào log kèm nội dung đã xóa */
    $2('fab-add').click();
    setInput2($2('input-testid'), 'AUDIT-DEL');
    setInput2($2('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $2('btn-save').click();
    rowOf('AUDIT-DEL').querySelector('[data-action="delete"]').click();
    assert.ok(!recsNow().some((r) => r.testId === 'AUDIT-DEL'), 'đang trực thì xóa phải được');
    const delEntry = auditNow().find((e) => e.testId === 'AUDIT-DEL' && e.action === 'delete');
    assert.ok(delEntry && delEntry.detail.includes('Kết quả: Âm tính'), 'dòng xóa phải kèm nội dung kết quả đã xóa');
    /* Mẫu thứ hai để dành kiểm tra cổng lúc không có người trực */
    $2('fab-add').click();
    setInput2($2('input-testid'), 'AUDIT-002');
    setInput2($2('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $2('btn-save').click();
    assert.ok(rowOf('AUDIT-002'));
    /* Trang xem nhật ký */
    d2.querySelector('[data-view="manage"]').click();
    $2('btn-audit').click();
    assert.ok(visible2($2('view-audit')), 'nút Nhật ký phải mở được trang nhật ký');
    assert.ok($2('audit-list').textContent.includes('AUDIT-001') && $2('audit-list').textContent.includes('Phát hành'));
    $2('btn-audit-back').click();
    /* Sao lưu: file xuất phải kèm auditLog */
    const obj = w2.exportBackupFile();
    assert.ok(Array.isArray(obj.auditLog) && obj.auditLog.some((e) => e.testId === 'AUDIT-001'), 'file sao lưu xuất ra phải mang theo nhật ký');
    /* Phục hồi: log bị thay bằng log trong file + thêm dòng restore; KTV trực đặt lại chưa chọn */
    const fake1 = { id: 'fake-1', at: new Date().toISOString(), action: 'receive', actor: 'Người Cũ', testId: 'FAKE-001', typeId: '', detail: 'dòng giả trong file' };
    assert.strictEqual(w2.importBackupText(JSON.stringify(Object.assign({}, obj, { auditLog: [fake1] })), 'replace'), true);
    entries = auditNow();
    assert.ok(entries.some((e) => e.id === 'fake-1'), 'phục hồi phải lấy nhật ký trong file');
    assert.ok(!entries.some((e) => e.testId === 'AUDIT-001'), 'phục hồi phải thay hẳn nhật ký cũ');
    assert.ok(entries.some((e) => e.action === 'restore'), 'phục hồi phải tự ghi dòng restore');
    assert.strictEqual($2('operator-select').value, '', 'phục hồi xong KTV trực phải về chưa chọn');
    /* Gộp: hợp nhất theo id, gộp lại không trùng */
    const fake2 = { id: 'fake-2', at: new Date().toISOString(), action: 'delete', actor: 'Người Cũ', testId: 'FAKE-002', typeId: '', detail: 'dòng giả 2' };
    const mergeJson = JSON.stringify({ app: 'LabEntry', kind: 'labentry-backup', version: 1, exportedAt: new Date().toISOString(), records: [], auditLog: [fake2] });
    assert.strictEqual(w2.importBackupText(mergeJson, 'merge'), true);
    assert.strictEqual(w2.importBackupText(mergeJson, 'merge'), true);
    entries = auditNow();
    assert.strictEqual(entries.filter((e) => e.id === 'fake-2').length, 1, 'gộp hai lần cùng một file không được trùng dòng log');
    assert.ok(entries.some((e) => e.id === 'fake-1') && entries.some((e) => e.action === 'merge'), 'gộp phải giữ log cũ và ghi dòng merge');
    /* CỔNG: đang không có người trực — lưu form, phát hành, xóa, quét đều bị chặn và không ghi log */
    const logLenBefore = auditNow().length;
    d2.querySelector('[data-view="today"]').click();
    const row1 = rowOf('AUDIT-001');
    assert.ok(row1, 'mẫu AUDIT-001 phải còn sau phục hồi');
    row1.querySelector('[data-action="edit"]').click();
    $2('btn-save').click();
    assert.ok(visible2($2('view-form')), 'chưa có người trực: lưu form phải bị chặn, không rời form');
    assert.ok($2('form-error').textContent.includes('Chưa chọn KTV trực'), 'phải báo rõ lý do chưa chọn KTV trực');
    d2.querySelector('[data-view="today"]').click();
    const row2 = rowOf('AUDIT-002');
    row2.querySelector('[data-action="release"]').click();
    assert.strictEqual(recsNow().find((r) => r.testId === 'AUDIT-002').releaseAt, null, 'chưa có người trực: phát hành phải bị chặn');
    row2.querySelector('[data-action="delete"]').click();
    assert.ok(recsNow().some((r) => r.testId === 'AUDIT-002'), 'chưa có người trực: xóa phải bị chặn');
    assert.strictEqual(w2.acceptScanCode('AUDIT-003'), false, 'chưa có người trực: quét nhận mẫu phải bị chặn');
    assert.ok(!recsNow().some((r) => r.testId === 'AUDIT-003'), 'mẫu bị chặn không được tạo');
    assert.strictEqual(auditNow().length, logLenBefore, 'thao tác bị chặn không được ghi log');
    w2.close();
  });

  test('gói ca trực F24: nhắc sao lưu, mẫu khẩn, bàn giao ca, tự khóa, đọc to, quét tìm (v43)', () => {
    const recs3 = () => JSON.parse(w3.localStorage.getItem('labentry.records.v1') || '[]');
    const rowOf3 = (id) => [...$3('list-today').children].find((x) => x.textContent.includes(id));
    assert.strictEqual($3('operator-select').value, 'KTV V43', 'phiên F24 phải có sẵn người trực');

    /* --- 1) Nhắc sao lưu: chưa có dữ liệu thì không nhắc; có dữ liệu + chưa từng sao lưu thì nhắc --- */
    w3.eval('renderBackupNag()');
    assert.ok(!visible3($3('backup-banner')), 'chưa có bản ghi nào thì không hiện thanh nhắc sao lưu');
    $3('fab-add').click();
    setInput3($3('input-testid'), 'V43-BK1');
    $3('btn-save').click();
    w3.eval('renderBackupNag()');
    assert.ok(visible3($3('backup-banner')), 'có dữ liệu mà chưa từng sao lưu thì phải nhắc');
    assert.ok($3('backup-banner-text').textContent.includes('Chưa từng sao lưu'));
    assert.ok($3('backup-last').textContent.includes('chưa từng xuất file sao lưu'), 'thẻ sao lưu phải báo chưa từng sao lưu');
    /* Xuất sao lưu -> tắt nhắc + ghi lần sao lưu gần nhất */
    w3.eval('exportBackupFile()');
    assert.ok(!visible3($3('backup-banner')), 'vừa sao lưu xong thì thanh nhắc phải tắt');
    assert.ok($3('backup-last').textContent.includes('Sao lưu gần nhất'), 'thẻ sao lưu phải hiện lần sao lưu gần nhất');
    const meta1 = JSON.parse(w3.localStorage.getItem('labentry.meta.v1'));
    assert.ok(meta1 && typeof meta1.lastBackupAt === 'string', 'meta phải lưu lastBackupAt sau khi xuất sao lưu');
    /* Giả lập đã 4 ngày chưa sao lưu -> nhắc lại; bấm "Để mai nhắc lại" -> ẩn trong hôm nay */
    w3.eval("appMeta.lastBackupAt = new Date(Date.now() - 4 * 86400000).toISOString(); saveMeta(); renderBackupNag();");
    assert.ok(visible3($3('backup-banner')), 'quá 3 ngày chưa sao lưu thì phải nhắc lại');
    assert.ok($3('backup-banner-text').textContent.includes('4 ngày'));
    $3('btn-backup-later').click();
    assert.ok(!visible3($3('backup-banner')), 'bấm "Để mai nhắc lại" thì ẩn trong hôm nay');
    w3.eval("appMeta.backupNagUntil = ''; appMeta.lastBackupAt = new Date().toISOString(); saveMeta(); lastNagRendered = null; renderBackupNag();");
    assert.ok(!visible3($3('backup-banner')), 'mới sao lưu hôm nay thì không nhắc');

    /* --- 4) Mẫu khẩn: lưu cờ qua form, nhãn KHẨN; thứ tự theo tiếp nhận (v50: khẩn không nhảy đầu) --- */
    $3('fab-add').click();
    setInput3($3('input-testid'), 'V43-THUONG');
    $3('btn-save').click();
    $3('fab-add').click();
    setInput3($3('input-testid'), 'V43-KHAN');
    $3('input-urgent').click();
    setInput3($3('fields-container').querySelector('[data-field="ketQua"]'), 'Âm tính');
    $3('btn-save').click();
    assert.strictEqual(recs3().find((r) => r.testId === 'V43-KHAN').urgent, true, 'ô tích khẩn trong form phải lưu cờ urgent');
    assert.strictEqual(recs3().find((r) => r.testId === 'V43-THUONG').urgent, false);
    const idsToday = [...$3('list-today').children].map((x) => x.textContent);
    const iThuong = idsToday.findIndex((t) => t.includes('V43-THUONG'));
    const iKhan = idsToday.findIndex((t) => t.includes('V43-KHAN'));
    assert.ok(iThuong >= 0 && iKhan > iThuong, 'v50: danh sách Hôm nay theo thứ tự tiếp nhận — mẫu khẩn nhận sau phải xếp sau mẫu thường nhận trước, không nhảy lên đầu');
    assert.ok(idsToday[iKhan].includes('KHẨN'), 'dòng mẫu khẩn phải có nhãn KHẨN');
    assert.ok(rowOf3('V43-KHAN').className.includes('urgent'), 'dòng mẫu khẩn phải có lớp urgent (viền/nền đỏ)');
    /* Trang Xem hiện nhãn KHẨN */
    rowOf3('V43-KHAN').querySelector('[data-action="view"]').click();
    assert.ok(visible3($3('summary-modal')));
    assert.ok(!$3('sum-urgent').classList.contains('hidden'), 'trang Xem phải hiện nhãn KHẨN cho mẫu khẩn');
    $3('btn-summary-close').click();
    /* Bỏ khẩn qua form -> nhật ký ghi nhận thay đổi cờ */
    rowOf3('V43-KHAN').querySelector('[data-action="edit"]').click();
    assert.strictEqual($3('input-urgent').checked, true, 'mở form sửa phải tích sẵn ô khẩn theo dữ liệu');
    $3('input-urgent').click();
    $3('btn-save').click();
    assert.strictEqual(recs3().find((r) => r.testId === 'V43-KHAN').urgent, false, 'bỏ tích trong form phải tắt cờ khẩn');
    const audit3 = () => JSON.parse(w3.localStorage.getItem('labentry.audit.v1') || '[]');
    assert.ok(audit3().some((e) => e.testId === 'V43-KHAN' && e.action === 'save' && e.detail.includes('Mẫu khẩn: Có → Không')), 'đổi cờ khẩn phải vào nhật ký');
    /* Bật lại khẩn để các bước sau (bàn giao) kiểm chứng nhãn + nhóm */
    w3.eval("store.update(store.getAll().find((r) => r.testId === 'V43-KHAN').uid, { urgent: true })");
    w3.eval('renderToday()');

    /* --- 3) Bàn giao ca: gồm cả mẫu tồn từ hôm qua, khẩn đầu nhóm, nội dung chữ đầy đủ --- */
    w3.eval("store.add({ testId: 'V43-TON', typeId: 'cao-tim-nam', results: {} }, new Date(Date.now() - 26 * 3600000))");
    d3.querySelector('[data-view="manage"]').click();
    $3('btn-handover').click();
    assert.ok(visible3($3('view-handover')), 'nút Bàn giao ca phải mở trang bàn giao');
    assert.ok($3('handover-counts').textContent.includes('Tổng bàn giao: 4'), 'bàn giao phải đếm đủ 4 mẫu chưa xong, nhận: ' + $3('handover-counts').textContent);
    const nrIds = [...$3('handover-list-noresult').children].map((x) => x.textContent);
    assert.strictEqual(nrIds.length, 3, 'nhóm Chưa kết quả phải có 3 mẫu (BK1, THUONG, TON)');
    assert.ok(nrIds[0].includes('V43-KHAN') === false && nrIds.every((t) => !t.includes('V43-KHAN')), 'mẫu đã có kết quả không nằm ở nhóm Chưa kết quả');
    const pendIds = [...$3('handover-list-pending').children].map((x) => x.textContent);
    assert.strictEqual(pendIds.length, 1, 'nhóm Chờ phát hành phải có 1 mẫu');
    assert.ok(pendIds[0].includes('V43-KHAN') && pendIds[0].includes('KHẨN'), 'mẫu khẩn phải ở nhóm Chờ phát hành kèm nhãn KHẨN');
    const htext = $3('handover-text').value;
    ['V43-BK1', 'V43-THUONG', 'V43-TON', 'V43-KHAN', 'BÀN GIAO CA', 'CHƯA KẾT QUẢ (3)', 'CHỜ PHÁT HÀNH (1)', '🔴 KHẨN'].forEach((s) =>
      assert.ok(htext.includes(s), 'nội dung bàn giao dạng chữ phải chứa: ' + s));
    $3('btn-handover-print').click(); /* không được văng lỗi dù jsdom không in thật */
    $3('btn-handover-back').click();
    assert.ok(visible3($3('view-manage')), 'quay lại từ bàn giao phải về tab Quản lý');

    /* --- 5) Tự khóa KTV trực: quá hạn không thao tác thì khóa + ghi log; modal Xem tự đóng & khóa; chỉ hộp thoại thao tác (PIN/quét) mới hoãn khóa --- */
    d3.querySelector('[data-view="today"]').click();
    w3.eval('appMeta.autoLockMin = 1; saveMeta(); lastActivityAt = Date.now() - 2 * 60000; timerTick();');
    assert.strictEqual($3('operator-select').value, '', 'quá 1 phút không thao tác (ngưỡng đặt 1 phút) thì KTV trực phải bị tự khóa');
    assert.ok(audit3().some((e) => e.action === 'operator' && e.detail.includes('Tự khóa người trực')), 'tự khóa phải ghi nhật ký operator');
    w3.eval("setOperator('KTV V43'); openSummary(store.getAll().find((r) => r.testId === 'V43-KHAN').uid); lastActivityAt = Date.now() - 2 * 60000; timerTick();");
    assert.strictEqual($3('operator-select').value, '', 'đang mở hộp thoại Xem quá giờ tự khóa vẫn phải đóng Xem và tự khóa (v123)');
    assert.ok($3('summary-modal').classList.contains('hidden'), 'hộp thoại Xem phải tự đóng khi tự khóa');
    w3.eval("setOperator('KTV V43'); d_pin = document.getElementById('pin-modal'); d_pin.classList.remove('hidden'); lastActivityAt = Date.now() - 2 * 60000; timerTick();");
    assert.strictEqual($3('operator-select').value, 'KTV V43', 'đang mở hộp thoại nhập PIN thì không được tự khóa giữa chừng');
    w3.eval("document.getElementById('pin-modal').classList.add('hidden'); appMeta.autoLockMin = 10; saveMeta(); lastActivityAt = Date.now();");

    /* --- 5b) v82: mốc thao tác được LƯU xuống máy + khóa ngay khi mở lại app nếu mốc đã quá hạn --- */
    const persistedAct = w3.eval('lastActPersistedAt = 0; noteActivity(); JSON.parse(localStorage.getItem("labentry.meta.v1")).lastActAt');
    assert.ok(typeof persistedAct === 'number' && Math.abs(Date.now() - persistedAct) < 5000, 'noteActivity phải lưu mốc thao tác xuống localStorage (meta.lastActAt)');
    w3.eval("setOperator('KTV V43'); appMeta.autoLockMin = 10; appMeta.lastActAt = Date.now() - 11 * 60000; saveMeta(); restoreActivityClock();");
    assert.strictEqual($3('operator-select').value, '', 'mở lại app với mốc thao tác quá hạn (11 phút > ngưỡng 10) thì phải khóa ngay');
    w3.eval("setOperator('KTV V43'); appMeta.lastActAt = Date.now(); restoreActivityClock();");
    assert.strictEqual($3('operator-select').value, 'KTV V43', 'mốc thao tác còn tươi thì mở app không khóa');
    w3.eval('lastActivityAt = Date.now();');

    /* --- 6) Đọc to mã mẫu khi tới giờ --- */
    const spoken = [];
    Object.defineProperty(w3, 'speechSynthesis', {
      configurable: true,
      value: { cancel() {}, speak(u) { spoken.push(u.text); } },
    });
    w3.SpeechSynthesisUtterance = function (t) { this.text = t; };
    $3('chk-speak-due').click();
    assert.strictEqual(JSON.parse(w3.localStorage.getItem('labentry.meta.v1')).speakDue, true, 'bật công tắc đọc to phải lưu vào meta');
    const docUid = w3.eval("store.add({ testId: 'V43-DOC', typeId: 'mau-an', results: {} }).record.uid");
    w3.eval("store.update('" + docUid + "', { timerEndsAt: new Date(Date.now() - 30000).toISOString() })");
    w3.eval('timerTick()');
    assert.ok(spoken.some((t) => t.includes('V43-DOC')), 'mẫu tới giờ phải được đọc to mã, đã đọc: ' + JSON.stringify(spoken));
    const spokenCount = spoken.length;
    w3.eval('timerTick()');
    assert.strictEqual(spoken.length, spokenCount, 'cùng một đợt hẹn giờ chỉ đọc một lần');

    /* --- 7) Quét tìm mẫu: thấy thì mở đúng mẫu, không thấy thì báo lỗi và giữ quét mở --- */
    $3('btn-scan-find').click();
    assert.ok(visible3($3('scanner-modal')), 'nút quét ở Quản lý phải mở màn hình quét');
    assert.ok($3('scanner-title').textContent.includes('Quét tìm mẫu'));
    assert.strictEqual(w3.acceptScanCode('V43-THUONG'), true, 'quét đúng ID đang có phải nhận');
    assert.ok(!visible3($3('scanner-modal')), 'tìm thấy mẫu thì màn hình quét phải đóng');
    assert.ok(visible3($3('view-form')), 'mẫu chưa có kết quả: quét tìm phải mở form nhập');
    assert.strictEqual($3('input-testid').value, 'V43-THUONG', 'form mở ra phải đúng mẫu vừa quét');
    d3.querySelector('[data-view="manage"]').click();
    $3('btn-scan-find').click();
    assert.strictEqual(w3.acceptScanCode('V43-KHAN'), true);
    assert.ok(visible3($3('summary-modal')), 'mẫu đã có kết quả: quét tìm phải mở trang Xem');
    $3('btn-summary-close').click();
    $3('btn-scan-find').click();
    assert.strictEqual(w3.acceptScanCode('KHONG-CO-123'), false, 'quét ID không có phải bị từ chối');
    assert.ok(visible3($3('scanner-modal')), 'không tìm thấy thì màn hình quét phải còn mở để quét lại');
    assert.ok($3('scanner-msg').textContent.includes('Không tìm thấy mẫu'), 'phải báo rõ không tìm thấy');
    $3('btn-scanner-close').click();
    /* dom3 được đóng ở cuối test F25 (v45) ngay bên dưới */
  });

  test('nhắc qua Lịch + nhận mẫu mới tự chuyển tab Quản lý (v45 F25)', () => {
    /* Trạng thái thừa hưởng từ test F24: người trực KTV V43 đang chọn */
    d3.querySelector('[data-view="today"]').click();
    /* Thêm mẫu Máu ẩn qua form từ tab Hôm nay -> lưu xong rơi vào Quản lý, khung Chưa kết quả */
    $3('fab-add').click();
    setSelect3($3('select-type'), 'mau-an');
    setInput3($3('input-testid'), 'V44-LICH');
    $3('btn-save').click();
    assert.ok(visible3($3('view-manage')), 'thêm mẫu mới từ tab Hôm nay: lưu xong phải ở tab Quản lý');
    assert.ok(visible3($3('group-noresult')), 'phải mở khung Chưa kết quả');
    const rowOfM = () => [...$3('list-noresult').children].find((x) => x.textContent.includes('V44-LICH'));
    assert.ok(rowOfM(), 'mẫu mới phải nằm trong nhóm Chưa kết quả');
    /* Chưa bấm giờ -> không có nút nhắc Lịch; bấm giờ -> nút xuất hiện */
    assert.ok(!rowOfM().querySelector('[data-action="calremind"]'), 'chưa bấm giờ thì không có nút nhắc Lịch');
    rowOfM().querySelector('[data-action="timer"]').click();
    const calBtn = rowOfM().querySelector('[data-action="calremind"]');
    assert.ok(calBtn, 'đang đếm ngược thì phải có nút 🔔 Lịch');
    /* Nội dung .ics: DTSTART đúng mốc hẹn giờ theo UTC, có VALARM tại giờ, UID theo uid bản ghi */
    const rec = JSON.parse(w3.localStorage.getItem('labentry.records.v1')).find((r) => r.testId === 'V44-LICH');
    assert.ok(rec.timerEndsAt, 'mẫu phải đang có hẹn giờ');
    const ics = w3.eval("buildCalendarIcs(store.getAll().find((r) => r.testId === 'V44-LICH'))");
    const expectStart = w3.eval("icsUtc('" + rec.timerEndsAt + "')");
    assert.ok(ics.includes('DTSTART:' + expectStart), 'DTSTART phải đúng timerEndsAt theo UTC, nhận: ' + expectStart);
    assert.ok(ics.includes('BEGIN:VALARM') && ics.includes('TRIGGER:-PT0M'), '.ics phải có chuông báo đúng thời điểm tới giờ');
    assert.ok(ics.includes('SUMMARY:') && ics.includes('V44-LICH'), '.ics phải ghi rõ ID mẫu');
    assert.ok(ics.includes('UID:' + rec.uid + '-'), 'UID phải bắt đầu bằng uid của bản ghi');
    calBtn.click(); /* bấm tải file: môi trường test nuốt phần tải, chỉ cần không văng lỗi */
    /* v45: sau khi tải, hướng dẫn cài lịch hiện bằng hộp thoại CỐ ĐỊNH (không phải toast tự tắt) */
    assert.ok(visible3($3('cal-guide-modal')), 'bấm nút Lịch xong phải hiện hộp thoại hướng dẫn và giữ nguyên');
    assert.strictEqual($3('cal-guide-id').textContent, 'V44-LICH', 'hộp thoại phải ghi đúng ID mẫu');
    assert.ok($3('cal-guide-file').textContent.includes('labentry-nhac-V44-LICH.ics'), 'hộp thoại phải ghi tên file cần mở');
    $3('btn-cal-guide-close').click();
    assert.ok(!visible3($3('cal-guide-modal')), 'chỉ đóng khi người dùng bấm nút Đóng');
    /* v45: cổng thiết bị — di động thì có nhắc Lịch, PC (UA để bàn của phiên chính) thì không */
    assert.strictEqual(w3.eval('calRemindAvailable()'), true, 'UA Android phải được tính là di động');
    assert.strictEqual(window.eval('calRemindAvailable()'), false, 'UA để bàn (PC) thì tính năng nhắc Lịch phải tắt');
    /* Hủy bấm giờ -> nút Lịch biến mất */
    rowOfM().querySelector('[data-action="timer"]').click();
    assert.ok(!rowOfM().querySelector('[data-action="calremind"]'), 'hủy bấm giờ thì nút nhắc Lịch phải mất');
    /* Quét nhận mẫu từ tab Hôm nay -> đóng phiên là ở Quản lý (trước F25: ở lại tab Hôm nay) */
    d3.querySelector('[data-view="today"]').click();
    $3('btn-scan-today').click();
    assert.ok(visible3($3('scanner-modal')));
    $3('scanner-type-select').value = 'cao-tim-nam';
    assert.strictEqual(w3.acceptScanCode('V44-QUET'), true);
    $3('btn-scanner-close').click();
    assert.ok(visible3($3('view-manage')), 'quét nhận mẫu từ tab Hôm nay: đóng phiên phải ở tab Quản lý');
    assert.ok(visible3($3('group-noresult')), 'khung Chưa kết quả phải đang mở');
    assert.ok([...$3('list-noresult').children].some((x) => x.textContent.includes('V44-QUET')), 'mẫu quét phải nằm trong nhóm Chưa kết quả');
    w3.close();
  });

  test('báo thức native trong vỏ app: đồng bộ đúng danh sách đang đếm giờ — Android (v46 F26) + iOS (v47)', async () => {
    /* Phiên riêng dom4: gieo KTV + người trực; cầu nối LabAlarmNative là stub ghi lại lời gọi */
    const dom4 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV V46', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV V46',
        });
      },
    });
    const w4 = dom4.window;
    const d4 = w4.document;
    const $4 = (id) => d4.getElementById(id);
    await new Promise((res) => w4.addEventListener('load', res));
    /* Chưa có cầu nối (như trên trình duyệt): gọi đồng bộ không được văng lỗi */
    w4.eval('syncNativeAlarms()');
    const calls = [];
    let confirmCount = 0;
    w4.confirm = () => { confirmCount++; return false; };
    w4.LabAlarmNative = {
      syncAll(json) { calls.push(json); return w4.__alarmMode || 'OK'; },
      openExactAlarmSettings() { calls.push('OPEN_SETTINGS'); },
    };
    const uid = w4.eval("store.add({ testId: 'V46-APK', typeId: 'mau-an', results: {}, receiver: 'KTV V46' }).record.uid");
    w4.eval('toggleTimer("' + uid + '")');
    assert.ok(calls.length >= 1, 'bấm giờ phải gọi sang cầu nối native');
    let payload = JSON.parse(calls[calls.length - 1]);
    assert.strictEqual(payload.length, 1, 'phải có đúng 1 mẫu đang đếm giờ');
    assert.strictEqual(payload[0].id, uid, 'báo thức phải gắn đúng uid bản ghi');
    assert.ok(payload[0].at > Date.now() && payload[0].at <= Date.now() + 21 * 60000, 'mốc báo phải là timerEndsAt trong tương lai');
    assert.ok(payload[0].label.includes('V46-APK') && payload[0].label.includes('Máu ẩn'), 'nhãn báo thức phải có ID mẫu + tên xét nghiệm');
    /* Hủy bấm giờ -> danh sách gửi sang native rỗng */
    w4.eval('toggleTimer("' + uid + '")');
    payload = JSON.parse(calls[calls.length - 1]);
    assert.strictEqual(payload.length, 0, 'hủy bấm giờ thì native không còn báo thức nào');
    /* Bấm giờ lại rồi nhập kết quả qua form -> mẫu có kết quả không còn trong danh sách báo */
    w4.eval('toggleTimer("' + uid + '")');
    payload = JSON.parse(calls[calls.length - 1]);
    assert.strictEqual(payload.length, 1);
    w4.eval('openForm("' + uid + '")');
    w4.eval('formState.results = { ketQua: "Âm tính" }');
    $4('btn-save').click();
    payload = JSON.parse(calls[calls.length - 1]);
    assert.strictEqual(payload.length, 0, 'nhập kết quả xong thì báo thức native phải được hủy');
    /* NO_EXACT: hỏi mở Cài đặt đúng 1 lần trong phiên */
    const uid2 = w4.eval("store.add({ testId: 'V46-EXACT', typeId: 'mau-an', results: {}, receiver: 'KTV V46' }).record.uid");
    w4.__alarmMode = 'NO_EXACT';
    w4.eval('toggleTimer("' + uid2 + '")');
    assert.strictEqual(confirmCount, 1, 'thiếu quyền báo chính xác: phải hỏi người dùng 1 lần');
    w4.eval('syncNativeAlarms()');
    assert.strictEqual(confirmCount, 1, 'đã hỏi rồi thì không hỏi lại trong cùng phiên');
    /* v47 — đường iOS: gỡ cầu nối Android, gắn webkit.messageHandlers.labAlarm (stub ghi lời gọi).
       Danh sách gửi sang iOS phải giống hệt danh sách của Android, qua postMessage một chiều. */
    const androidCallsBefore = calls.length;
    w4.eval('window.LabAlarmNative = undefined');
    const iosCalls = [];
    w4.webkit = { messageHandlers: { labAlarm: { postMessage(json) { iosCalls.push(json); } } } };
    const uid3 = w4.eval("store.add({ testId: 'V47-IOS', typeId: 'mau-an', results: {}, receiver: 'KTV V46' }).record.uid");
    w4.eval('toggleTimer("' + uid3 + '")');
    assert.strictEqual(calls.length, androidCallsBefore, 'đường iOS không được gọi cầu nối Android');
    assert.ok(iosCalls.length >= 1, 'bấm giờ trong vỏ iOS phải postMessage sang native');
    let iosPayload = JSON.parse(iosCalls[iosCalls.length - 1]);
    const mine = iosPayload.filter((p) => p.id === uid3);
    assert.strictEqual(mine.length, 1, 'danh sách iOS phải chứa mẫu vừa bấm giờ');
    assert.ok(mine[0].at > Date.now() && mine[0].label.includes('V47-IOS') && mine[0].label.includes('Máu ẩn'),
      'phần tử iOS phải có mốc giờ tương lai + nhãn ID — tên xét nghiệm');
    /* Hủy bấm giờ -> phần tử biến mất khỏi danh sách iOS */
    w4.eval('toggleTimer("' + uid3 + '")');
    iosPayload = JSON.parse(iosCalls[iosCalls.length - 1]);
    assert.ok(!iosPayload.some((p) => p.id === uid3), 'hủy bấm giờ thì iOS phải hủy thông báo tương ứng');
    w4.close();
  });

  test('nhập kết quả theo lô: đúng thứ tự nhận mẫu; bảng (PC) + thẻ (điện thoại) cùng lưu đúng (v49 F27)', async () => {
    /* Phiên riêng dom5: gieo KTV + người trực */
    const dom5 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV Lô', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV Lô',
        });
      },
    });
    const w5 = dom5.window;
    const d5 = w5.document;
    const $5 = (id) => d5.getElementById(id);
    await new Promise((res) => w5.addEventListener('load', res));
    const now = Date.now();
    /* Thêm ngược thứ tự nhận: XN-L01 thêm trước nhưng giờ nhận SAU XN-L02.
       Lô phải xếp theo giờ nhận (nhận trước nhập trước), không theo thứ tự thêm. */
    const u1 = w5.eval("store.add({ testId: 'XN-L01', typeId: 'mau-an', results: {} }, new Date(" + (now - 10 * 60000) + ")).record.uid");
    const u2 = w5.eval("store.add({ testId: 'XN-L02', typeId: 'mau-an', results: {} }, new Date(" + (now - 20 * 60000) + ")).record.uid");
    w5.eval("store.add({ testId: 'XN-L03', typeId: 'mau-an', results: {} }, new Date(" + (now - 5 * 60000) + "))");
    const u4 = w5.eval("store.add({ testId: 'XN-L04', typeId: 'soi-tuoi-huyet-trang', results: {}, urgent: true }, new Date(" + (now - 8 * 60000) + ")).record.uid");
    w5.eval("store.add({ testId: 'XN-L00', typeId: 'mau-an', results: { ketQua: 'Âm tính' } }, new Date(" + (now - 30 * 60000) + "))");
    /* Mở lô: mặc định loại Máu ẩn (3 mẫu chờ > 1 của Soi tươi) */
    w5.eval('openBatch()');
    assert.ok(!$5('view-batch').classList.contains('hidden'), 'màn hình lô phải hiện');
    assert.strictEqual(w5.eval('batchState.typeId'), 'mau-an', 'mặc định phải chọn loại nhiều mẫu chờ nhất');
    assert.deepStrictEqual([...d5.querySelectorAll('#batch-grid-wrap .bid')].map((e) => e.textContent),
      ['XN-L02', 'XN-L01', 'XN-L03'],
      'thứ tự lô phải theo giờ nhận (kèm mẫu đã có kết quả XN-L00 không được xuất hiện)');
    /* Dạng bảng: gõ kết quả cho XN-L02 rồi lưu */
    const inp = d5.querySelector('[data-btext="' + u2 + '|ketQua"]');
    inp.value = 'Âm tính';
    inp.dispatchEvent(new w5.Event('input', { bubbles: true }));
    $5('btn-batch-save').click();
    assert.strictEqual(w5.eval('store.statusOf(store.getByUid("' + u2 + '"))'), 'pending-release',
      'lưu lô xong mẫu phải chuyển chờ phát hành');
    assert.strictEqual(w5.eval('store.getByUid("' + u2 + '").performer'), 'KTV Lô',
      'lưu lô phải đóng dấu KTV thực hiện = người trực');
    assert.ok(w5.eval('auditLog.some((e) => e.action === "save" && e.testId === "XN-L02")'),
      'lưu lô phải ghi nhật ký save cho mẫu');
    assert.deepStrictEqual([...d5.querySelectorAll('#batch-grid-wrap .bid')].map((e) => e.textContent),
      ['XN-L01', 'XN-L03'], 'mẫu đã lưu phải rời khỏi lô');
    /* Đổi sang Soi tươi: chọn chips một ô, ô khác chọn rồi xóa bằng "Âm tính cả cột" */
    $5('batch-type').value = 'soi-tuoi-huyet-trang';
    $5('batch-type').dispatchEvent(new w5.Event('change', { bubbles: true }));
    d5.querySelector('[data-bchip="' + u4 + '|nam|(++)"]').click();
    d5.querySelector('[data-bchip="' + u4 + '|trichomonas|(+)"]').click();
    d5.querySelector('[data-bcol="trichomonas"]').click();
    $5('btn-batch-save').click();
    const rec4 = w5.eval('store.getByUid("' + u4 + '")');
    assert.strictEqual(rec4.results.nam, '(++)', 'ô chips đã chọn phải được lưu');
    assert.ok(!rec4.results.trichomonas, '"Âm tính cả cột" phải xóa giá trị của cột');
    assert.strictEqual(w5.eval('store.statusOf(store.getByUid("' + u4 + '"))'), 'pending-release');
    /* Dạng thẻ ở bề rộng điện thoại: quay lại Máu ẩn, ép bề rộng 400px */
    $5('batch-type').value = 'mau-an';
    $5('batch-type').dispatchEvent(new w5.Event('change', { bubbles: true }));
    Object.defineProperty(w5, 'innerWidth', { value: 400, configurable: true });
    w5.eval('renderBatch()');
    assert.ok(!$5('batch-card-wrap').classList.contains('hidden'), 'màn hình hẹp phải hiện dạng thẻ');
    assert.ok($5('batch-grid-wrap').classList.contains('hidden'), 'màn hình hẹp không hiện dạng bảng');
    assert.deepStrictEqual([...d5.querySelectorAll('[data-bpill]')].map((e) => e.textContent.replace(' · KHẨN', '')),
      ['XN-L01', 'XN-L03'], 'thanh chọn mẫu phải giữ đúng thứ tự nhận');
    assert.ok($5('batch-card').textContent.includes('XN-L01'), 'thẻ phải mở ở mẫu đầu lô');
    const cardInp = d5.querySelector('#batch-card [data-bfield="ketQua"]');
    /* v66: ở bề rộng điện thoại, focus vào ô chữ thì app tự cuộn ô vào tầm
       nhìn (chống bàn phím che) — jsdom không có scrollIntoView nên thay
       bằng hàm ghi nhận lời gọi */
    let scrolledEl = null;
    cardInp.scrollIntoView = function () { scrolledEl = this; };
    cardInp.focus();
    cardInp.dispatchEvent(new w5.Event('focusin', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    assert.strictEqual(scrolledEl, cardInp, 'focus vào ô nhập ở dạng thẻ phải kích hoạt tự cuộn ô vào tầm nhìn');
    cardInp.value = 'Dương tính';
    cardInp.dispatchEvent(new w5.Event('input', { bubbles: true }));
    /* v65: chuyển mẫu ở dạng thẻ có cơ chế tự cuộn lên đầu + đưa viên ID
       vào tầm nhìn — chạy không lỗi cả trong jsdom (không có layout) */
    w5.eval('batchScrollToCurrent()');
    $5('btn-batch-next').click();
    assert.strictEqual(w5.eval('store.statusOf(store.getByUid("' + u1 + '"))'), 'pending-release',
      'nút "mẫu tiếp theo" phải lưu mẫu vừa nhập');
    assert.ok($5('batch-card').textContent.includes('XN-L03'), 'sau khi lưu phải chuyển sang mẫu tiếp theo trong lô');
    $5('btn-batch-next').click(); /* mẫu cuối: lưu & xong -> về Quản lý */
    assert.ok(!$5('view-manage').classList.contains('hidden'), 'hết lô phải quay về tab Quản lý');
    w5.close();
  });

  test('xuất file trong vỏ app: đi qua cầu nối file, chỉ ghi nhận sao lưu khi ghi được (v52 F28)', async () => {
    /* Phiên riêng dom6: gieo KTV + người trực */
    const dom6 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV File', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV File',
        });
      },
    });
    const w6 = dom6.window;
    await new Promise((res) => w6.addEventListener('load', res));
    w6.eval("store.add({ testId: 'XN-F28', typeId: 'mau-an', results: {} })");
    const saved = [];
    w6.LabFileNative = { saveFile(name, text) { saved.push([name, text]); return 'OK'; } };
    w6.eval('exportBackupFile()');
    assert.strictEqual(saved.length, 1, 'trong vỏ app, xuất sao lưu phải đi qua cầu nối file native');
    assert.ok(/^labentry-sao-luu-.*\.json$/.test(saved[0][0]), 'tên file sao lưu phải đúng mẫu labentry-sao-luu-*.json');
    assert.strictEqual(JSON.parse(saved[0][1]).records.length, 1, 'nội dung file phải chứa đúng bản ghi đã gieo');
    assert.ok(w6.eval('appMeta.lastBackupAt'), 'ghi được file thì mới ghi nhận lần sao lưu gần nhất');
    /* Cầu nối báo lỗi -> không ghi nhận sao lưu (không còn "thành công giả" như tới v51) */
    w6.eval("appMeta.lastBackupAt = ''; saveMeta();");
    w6.LabFileNative = { saveFile() { return 'ERR'; } };
    w6.eval('exportBackupFile()');
    assert.strictEqual(w6.eval('appMeta.lastBackupAt'), '', 'ghi file thất bại thì không được ghi nhận đã sao lưu');
    /* Không cầu nối + không ở trong vỏ app -> kênh tải thường của trình duyệt */
    delete w6.LabFileNative;
    assert.strictEqual(w6.eval("downloadTextFile('a.txt', 'x')"), 'download');
    w6.close();
  });

  test('in trong vỏ app: Xuất PDF và in bàn giao gọi cầu nối in native (v53 F29)', async () => {
    const dom7 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV In', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV In',
        });
      },
    });
    const w7 = dom7.window;
    const d7 = w7.document;
    const $7 = (id) => d7.getElementById(id);
    await new Promise((res) => w7.addEventListener('load', res));
    w7.eval("store.add({ testId: 'XN-F29', typeId: 'mau-an', results: { ketQua: 'Âm tính' } })");
    let prints = 0;
    w7.LabFileNative = { saveFile() { return 'OK'; }, print() { prints++; } };
    $7('btn-print').click();
    assert.strictEqual(prints, 1, 'trong vỏ app, nút Xuất PDF phải gọi in native chứ window.print() của WebView là hàm rỗng');
    assert.ok(d7.getElementById('print-area').innerHTML.includes('XN-F29'), 'trước khi in, tờ kết quả phải đã dựng vào #print-area');
    w7.eval('printHandover()');
    assert.strictEqual(prints, 2, 'in tờ bàn giao cũng phải đi qua cầu nối in');
    delete w7.LabFileNative; /* ngoài vỏ app: rơi về window.print thường, không lỗi */
    $7('btn-print').click();
    w7.close();
  });

  test('in bàn giao trong vỏ app: sự kiện in bất đồng bộ không ghi đè tờ bàn giao bằng tờ kết quả (v54 F30)', async () => {
    const dom8 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV Giao', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV Giao',
        });
      },
    });
    const w8 = dom8.window;
    const d8 = w8.document;
    await new Promise((res) => w8.addEventListener('load', res));
    w8.eval("store.add({ testId: 'XN-F30', typeId: 'mau-an', results: {} })"); /* chưa có kết quả -> nằm trong tờ bàn giao */
    let prints = 0;
    w8.LabFileNative = { saveFile() { return 'OK'; }, print() { prints++; } };
    w8.eval('applyExport()'); /* tờ kết quả vào #print-area trước, như lúc đang ở tab Lọc & Xuất */
    assert.ok(d8.getElementById('print-area').innerHTML.includes('Danh sách kết quả xét nghiệm'), 'điều kiện đầu: #print-area là tờ kết quả');
    w8.eval('printHandover()');
    assert.strictEqual(prints, 1, 'in bàn giao phải gọi cầu nối in');
    const hoHtml = () => d8.getElementById('print-area').innerHTML;
    assert.ok(hoHtml().includes('DANH SÁCH BÀN GIAO CA'), 'sau khi bấm in bàn giao, #print-area phải là tờ bàn giao');
    /* Adapter in của Android bắn beforeprint/afterprint bất đồng bộ và có thể
       nhiều lượt — không lượt nào được phép đổi nội dung tờ đang in */
    w8.dispatchEvent(new w8.Event('beforeprint'));
    assert.ok(hoHtml().includes('DANH SÁCH BÀN GIAO CA'), 'beforeprint không được ghi đè tờ bàn giao bằng tờ kết quả');
    w8.dispatchEvent(new w8.Event('afterprint'));
    assert.ok(hoHtml().includes('DANH SÁCH BÀN GIAO CA'), 'afterprint trong vỏ app không được khôi phục tờ kết quả (lỗi Minh gặp 2026-11-08)');
    assert.ok(!hoHtml().includes('Danh sách kết quả xét nghiệm'), '#print-area không được chứa tờ kết quả khi đang in bàn giao');
    /* In kết quả ngay sau đó vẫn ra đúng tờ kết quả */
    d8.getElementById('btn-print').click();
    assert.strictEqual(prints, 2);
    assert.ok(hoHtml().includes('Danh sách kết quả xét nghiệm'), 'in kết quả sau in bàn giao phải ra tờ kết quả');
    w8.close();
  });

  test('Bot: trạng thái theo ca (êm/chờ/vội/quá giờ/quá tải), cài đặt + ảnh riêng chỉ máy này (v55 F31, bong bóng 5 giây v56; tên gọi Bot từ v95)', async () => {
    const dom9 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV Vật', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV Vật',
        });
      },
    });
    const w9 = dom9.window;
    const d9 = w9.document;
    await new Promise((res) => w9.addEventListener('load', res));
    const box = d9.getElementById('mascot'), img = d9.getElementById('mascot-img'),
      bubble = d9.getElementById('mascot-bubble'), badge = d9.getElementById('mascot-badge');
    const state = () => w9.eval('computeMascotState(Date.now()).state');
    const upd = () => w9.eval('updateMascot()');

    /* Ca êm: không còn mẫu chưa kết quả */
    upd();
    assert.ok(!box.classList.contains('hidden'), 'linh vật hiện ở tab chính');
    assert.strictEqual(box.dataset.state, 'calm');
    assert.strictEqual(bubble.textContent.trim(), 'Hết mẫu rồi!', 'bong bóng ca êm: Hết mẫu rồi! (v72)');
    assert.strictEqual(box.parentElement, d9.body, 'linh vật là con trực tiếp của body nên print.css tự loại khỏi bản in');
    assert.ok(w9.eval("typeof LABENTRY_MASCOTS === 'object' && LABENTRY_MASCOTS.calm.indexOf('data:image/webp') === 0"), 'ảnh mặc định nhúng sẵn trong mascot.js');
    assert.ok((img.getAttribute('src') || '').indexOf('data:image/webp') === 0, 'đang hiển thị ảnh mặc định');

    /* Đang chờ: mẫu hẹn giờ còn 12 phút */
    const uid = w9.eval("store.add({ testId: 'XN-VAT1', typeId: 'mau-an', results: {} }).record.uid");
    w9.eval("store.update('" + uid + "', { timerEndsAt: new Date(Date.now() + 12 * 60000).toISOString() })");
    upd();
    assert.strictEqual(state(), 'waiting');
    assert.ok(bubble.textContent.includes('XN-VAT1') && bubble.textContent.includes('còn 12 phút'), 'waiting: nêu ID + thời gian còn. Thực tế: ' + bubble.textContent);

    /* Vội: còn ~3,5 phút -> bong bóng gồm ID + loại XN + còn 4 phút, huy hiệu ! */
    w9.eval("store.update('" + uid + "', { timerEndsAt: new Date(Date.now() + 3.5 * 60000).toISOString() })");
    upd();
    assert.strictEqual(state(), 'hurried');
    assert.ok(bubble.textContent.includes('XN-VAT1') && bubble.textContent.includes('Máu ẩn') && bubble.textContent.includes('còn 4 phút'), 'hurried: ID + loại + còn 4 phút. Thực tế: ' + bubble.textContent);
    assert.strictEqual(badge.textContent, '!');

    /* v65: khoảng lặng lặp câu nói nới lên 3 phút; đổi số phút đếm ngược
       KHÔNG tính là tình huống mới nên không bật lại bong bóng */
    assert.strictEqual(w9.eval('MASCOT_RESHOW_MS'), 180000, 'khoảng lặng lặp câu nói là 3 phút');
    w9.eval('mascotBubbleUntil = Date.now() - 1; mascotNextShowAt = Date.now() + 120000; updateMascot();');
    assert.ok(bubble.classList.contains('hidden'), 'bong bóng đang trong khoảng lặng');
    w9.eval("store.update('" + uid + "', { timerEndsAt: new Date(Date.now() + 3 * 60000).toISOString() })");
    upd();
    assert.strictEqual(state(), 'hurried');
    assert.ok(bubble.textContent.includes('còn 3 phút'), 'nội dung vẫn cập nhật số phút mới');
    assert.ok(bubble.classList.contains('hidden'), 'chỉ đổi số phút thì bong bóng KHÔNG bật lại');

    /* Quá giờ */
    w9.eval("store.update('" + uid + "', { timerEndsAt: new Date(Date.now() - 60000).toISOString() })");
    upd();
    assert.strictEqual(state(), 'overdue');
    assert.strictEqual(badge.textContent, '1');

    /* Quá tải cần >=3 mẫu chờ >15 phút; quá giờ vẫn thắng quá tải */
    w9.eval("store.add({ testId: 'XN-VAT2', typeId: 'sp', results: {} }, new Date(Date.now() - 20 * 60000))");
    w9.eval("store.add({ testId: 'XN-VAT3', typeId: 'sp', results: {} }, new Date(Date.now() - 25 * 60000))");
    w9.eval("store.add({ testId: 'XN-VAT4', typeId: 'sp', results: {} }, new Date(Date.now() - 30 * 60000))");
    upd();
    assert.strictEqual(state(), 'overdue', 'quá giờ thắng quá tải');
    w9.eval("store.update('" + uid + "', { results: { ketQua: 'Âm tính' } })");
    upd();
    assert.strictEqual(state(), 'overload');
    assert.ok(bubble.textContent.includes('XN-VAT2') && bubble.textContent.includes('quá 15 phút'), 'overload: liệt kê ID + quá 15 phút. Thực tế: ' + bubble.textContent);
    assert.strictEqual(badge.textContent, '3');

    /* F36 (v72): mẫu có kết quả quá 60 phút chưa phát hành -> trạng thái
       unreleased, thắng quá tải; mẫu 59 phút thì chưa tính */
    const uid5 = w9.eval("store.add({ testId: 'XN-VAT5', typeId: 'sp', results: { kySinhTrung: 'Âm tính' } }, new Date(Date.now() - 61 * 60000)).record.uid");
    const uid6 = w9.eval("store.add({ testId: 'XN-VAT6', typeId: 'sp', results: { kySinhTrung: 'Âm tính' } }, new Date(Date.now() - 59 * 60000)).record.uid");
    upd();
    assert.strictEqual(state(), 'unreleased', 'quá 60 phút chưa phát hành thắng quá tải');
    assert.strictEqual(badge.textContent, '1', 'chỉ đếm mẫu quá 60 phút (mẫu 59 phút chưa tính)');
    assert.ok(bubble.textContent.includes('XN-VAT5') && bubble.textContent.includes('quá 60 phút chưa phát hành'), 'unreleased: nêu ID + quá 60 phút chưa phát hành. Thực tế: ' + bubble.textContent);
    assert.ok(!bubble.textContent.includes('XN-VAT6'), 'mẫu 59 phút không bị nêu tên');
    w9.eval("store.remove('" + uid5 + "'); store.remove('" + uid6 + "');");
    upd();
    assert.strictEqual(state(), 'overload', 'xóa mẫu chưa phát hành thì về quá tải');

    /* Bấm vào linh vật ẩn/hiện bong bóng */
    img.click();
    assert.ok(bubble.classList.contains('hidden'), 'bấm linh vật thì ẩn bong bóng');
    img.click();
    assert.ok(!bubble.classList.contains('hidden'), 'bấm lần nữa thì hiện lại');

    /* Bong bóng tự tắt sau 5 giây (chỉ tắt khung thoại, linh vật vẫn ở lại),
       tình huống còn đó thì tới hẹn hiện lại (60 giây ở v56, nới lên 3 phút ở v65) */
    w9.eval('mascotBubbleUntil = Date.now() - 1; updateMascot();');
    assert.ok(bubble.classList.contains('hidden'), 'quá 5 giây thì bong bóng tự tắt');
    assert.ok(!box.classList.contains('hidden'), 'linh vật vẫn hiện sau khi bong bóng tắt');
    w9.eval('mascotNextShowAt = Date.now() - 1; updateMascot();');
    assert.ok(!bubble.classList.contains('hidden'), 'đến hẹn hiện lại thì bong bóng hiện lại');

    /* Cài đặt tắt -> ẩn hẳn và lưu ở khóa riêng */
    const sel = d9.getElementById('mascot-enabled');
    sel.value = 'off';
    sel.dispatchEvent(new w9.Event('change'));
    upd();
    assert.ok(box.classList.contains('hidden'), 'tắt trong cài đặt thì linh vật ẩn');
    assert.strictEqual(JSON.parse(w9.localStorage.getItem('labentry.mascot.v1')).on, false, 'cài đặt lưu ở labentry.mascot.v1');
    sel.value = 'on';
    sel.dispatchEvent(new w9.Event('change'));
    upd();
    assert.ok(!box.classList.contains('hidden'), 'bật lại thì hiện');

    /* Ảnh riêng: dùng cho mọi trạng thái, chỉ lưu trên máy; nút mặc định khôi phục */
    w9.eval("mascotSettings.custom = 'data:image/png;base64,AAAA'; saveMascotSettings(); mascotSig = ''; updateMascot();");
    assert.strictEqual(img.getAttribute('src'), 'data:image/png;base64,AAAA', 'ảnh riêng được dùng');
    assert.ok(JSON.parse(w9.localStorage.getItem('labentry.mascot.v1')).custom.indexOf('data:image/png') === 0, 'ảnh riêng lưu ở khóa riêng trên máy');
    d9.getElementById('btn-mascot-reset').click();
    assert.ok((img.getAttribute('src') || '').indexOf('data:image/webp') === 0, 'bấm Ảnh mặc định thì về ảnh gốc');

    /* Cài đặt linh vật KHÔNG đi theo file sao lưu */
    const backupJson = JSON.stringify(w9.eval('store.exportBackup()'));
    assert.ok(!backupJson.includes('labentry.mascot') && !backupJson.includes('base64,AAAA'), 'file sao lưu không mang cài đặt/ảnh linh vật');
    w9.close();
  });

  test('F32 (v58, nới rộng v60–v64; v95 bỏ chọn tay): chủ đề lễ hội — lịch âm đúng ngày lễ thật, luôn tự động theo ngày', async () => {
    const dom10 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Lễ', salt: 's10', pinHash: 'h10' }]), 'labentry.operator.v1': 'KTV Lễ', 'labentry.theme.v1': JSON.stringify({ mode: 'off' }) }); } });
    const w10 = dom10.window;
    await new Promise((res) => { if (w10.document.readyState === 'complete') res(); else w10.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const d10 = w10.document;

    /* Lịch âm khớp các ngày lễ có thật */
    assert.strictEqual(JSON.stringify(w10.eval('convertSolar2Lunar(17, 2, 2026)').slice(0, 3)), '[1,1,2026]', '17/02/2026 = mùng 1 Tết');
    assert.strictEqual(JSON.stringify(w10.eval('convertSolar2Lunar(25, 9, 2026)').slice(0, 3)), '[15,8,2026]', '25/09/2026 = rằm Trung Thu');
    assert.strictEqual(JSON.stringify(w10.eval('convertSolar2Lunar(6, 2, 2027)').slice(0, 3)), '[1,1,2027]', '06/02/2027 = mùng 1 Tết 2027');

    /* Tự động theo ngày */
    assert.strictEqual(w10.eval('themeSettings.mode'), 'auto', 'v95: máy từng lưu chọn Tắt vẫn mặc định tự động');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 1, 17))'), 'tet', 'mùng 1 Tết -> chủ đề tet');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 8, 25))'), 'trungthu', 'rằm tháng 8 -> trungthu');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 11, 24))'), 'xmas', '24/12 -> xmas');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 10, 8))'), '', 'ngày thường không có chủ đề');

    /* v60: thêm 8 ngày lễ — dương lịch đúng ngày, Giỗ Tổ theo âm lịch,
       22/12 Quân đội thắng khoảng Giáng Sinh */
    assert.strictEqual(w10.eval('themeForDate(new Date(2027, 1, 27))'), 'thaythuoc', '27/2 -> Thầy thuốc VN');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 2, 8))'), 'phunuqt', '8/3 -> Quốc tế Phụ nữ');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 3, 26))'), 'gioto', '26/4/2026 = 10/3 âm -> Giỗ Tổ');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 3, 30))'), 'giaiphong', '30/4 -> Giải phóng');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 4, 1))'), 'laodong', '1/5 -> Quốc tế Lao động');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 9, 20))'), 'phunuvn', '20/10 -> Phụ nữ VN');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 10, 20))'), 'nhagiao', '20/11 -> Nhà giáo VN');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 11, 22))'), 'qdnd', '22/12 -> Quân đội (không phải Giáng Sinh)');
    assert.strictEqual(w10.eval('themeForDate(new Date(2026, 11, 24))'), 'xmas', '24/12 vẫn là Giáng Sinh');

    /* v95: không còn ô chọn tay ở tab Giao diện */
    assert.strictEqual(d10.getElementById('theme-mode'), null, 'v95: đã xóa ô chọn chủ đề lễ hội');

    /* Áp chủ đề lên body + dải lời chúc: thay themeForDate bằng bản trỏ cố
       định một lễ để kiểm tra applyTheme (ngày chạy test không cố định) */
    const banner = d10.getElementById('theme-banner');
    const decor = d10.getElementById('theme-decor');
    w10.eval("themeForDate = () => 'tet'; applyTheme();");
    assert.ok(d10.body.classList.contains('theme-tet'), 'ngày Tết thì body mang theme-tet');
    assert.ok(!banner.classList.contains('hidden'), 'dải lời chúc hiện khi có chủ đề');
    assert.ok(d10.getElementById('theme-banner-text').textContent.includes('Chúc Mừng Năm Mới'), 'lời chúc Tết đúng');

    /* Nút ✕ chỉ ẩn tạm thời khi còn ở chủ đề đó */
    d10.getElementById('theme-banner-close').click();
    assert.ok(banner.classList.contains('hidden'), 'bấm ✕ thì ẩn dải chúc');
    w10.eval('applyTheme();');
    assert.ok(banner.classList.contains('hidden'), 'còn ở nguyên chủ đề Tết thì vẫn ẩn');

    /* Ngày thường: không chủ đề — gỡ class + ẩn dải */
    w10.eval("themeForDate = () => ''; applyTheme();");
    assert.ok(!d10.body.classList.contains('theme-tet'), 'ngày thường thì gỡ chủ đề');
    assert.ok(banner.classList.contains('hidden'), 'ngày thường thì ẩn dải chúc');

    /* v61–v63: tắt lời chúc là tạm thời — rời sang chủ đề khác rồi quay lại
       là hiện tiếp (Minh chốt: "quay lại cần hiện thông báo tiếp, không tắt") */
    w10.eval("themeForDate = () => 'xmas'; applyTheme();");
    assert.ok(!banner.classList.contains('hidden'), 'đã tắt chúc Tết, sang Giáng Sinh thì chúc Giáng Sinh vẫn hiện');
    assert.ok(d10.getElementById('theme-banner-text').textContent.includes('Giáng Sinh'), 'lời chúc là của chủ đề mới');
    assert.ok(!decor.classList.contains('hidden') && decor.textContent.includes('❄') && decor.textContent.includes('⛄'), 'Giáng Sinh có tuyết rơi + người tuyết ở góc');
    assert.strictEqual(d10.getElementById('theme-banner-decor-l').textContent, '🎄', 'đầu trái dải chúc có cây thông');
    d10.getElementById('theme-banner-close').click();
    assert.ok(banner.classList.contains('hidden'), 'tắt chúc Giáng Sinh thì ẩn');

    w10.eval("themeForDate = () => 'tet'; applyTheme();");
    assert.ok(!banner.classList.contains('hidden'), 'quay lại Tết là lời chúc hiện tiếp, không tắt hẳn (kể cả khi đã từng tắt)');
    assert.ok(decor.textContent.includes('🌸') && decor.textContent.includes('🧧'), 'trang trí Tết vẫn có hoa đào rơi + bao lì xì ở góc');
    /* v64a: vật rơi rải đều toàn chiều ngang (trước đây công thức cũ dồn
       hết về phía phải, bên trái trống — Minh chỉ ra 2026-11-08) */
    const lefts = [...d10.querySelectorAll('#theme-decor .decor-fall')].map((el) => parseFloat(el.style.left));
    assert.ok(lefts.length >= 9, 'Tết có 9 hoa đào rơi');
    assert.ok(Math.min(...lefts) <= 12, 'có hoa rơi ở sát mép trái');
    assert.ok(Math.max(...lefts) >= 85, 'có hoa rơi ở phía phải');
    assert.ok(lefts.filter((x) => x < 34).length >= 2, 'một phần ba trái màn hình có ít nhất 2 hoa');

    /* v64b: nhạc đệm chỉ cho Tết / Giáng Sinh / Trung Thu, dài 6–11 giây,
       phát/dừng an toàn cả khi máy không có WebAudio (jsdom) */
    assert.strictEqual(JSON.stringify(w10.eval('Object.keys(THEME_MUSIC).sort()')), JSON.stringify(['tet', 'trungthu', 'xmas']), 'đúng 3 chủ đề có nhạc');
    for (const k of ['tet', 'xmas', 'trungthu']) {
      const sec = w10.eval(`themeMusicSeconds('${k}')`);
      assert.ok(sec >= 6 && sec <= 11, `nhạc ${k} dài ~10 giây (thực tế ${sec.toFixed(1)}s)`);
      assert.ok(w10.eval(`THEME_MUSIC.${k}.notes.every((n) => n[1] > 0 && (n[0] === 0 || (n[0] >= 55 && n[0] <= 88)))`), `nốt nhạc ${k} hợp lệ`);
    }
    w10.eval("playThemeMusic('tet'); stopThemeMusic();");
    assert.strictEqual(w10.eval('themeMusicState.playing'), false, 'không có WebAudio thì không phát, không lỗi');

    w10.eval("themeForDate = () => 'trungthu'; applyTheme();");
    assert.ok(!banner.classList.contains('hidden'), 'Trung Thu lời chúc hiện bình thường');
    w10.eval("themeForDate = () => ''; applyTheme();");

    /* Thẻ cài đặt linh vật đã gọn: tiêu đề + ô chọn cùng hàng, ghi chú ngắn */
    assert.ok(d10.querySelector('.mascot-set-head select#mascot-enabled'), 'ô chọn linh vật nằm cùng hàng tiêu đề (thẻ gọn v58)');
    assert.ok(!d10.querySelector('.mascot-settings').textContent.includes('không vào file sao lưu'), 'ghi chú dài cũ đã bỏ');

    /* Cài đặt chủ đề KHÔNG đi theo file sao lưu */
    const bk = JSON.stringify(w10.eval('store.exportBackup()'));
    assert.ok(!bk.includes('labentry.theme'), 'file sao lưu không mang cài đặt chủ đề');

    /* v59: thẻ tùy chỉnh nằm ở tab riêng Giao diện, cạnh Quản lý (v95: bỏ thẻ chọn lễ; v97 thêm thẻ Hiển thị) */
    const navBtns = [...d10.querySelectorAll('.nav-btn')];
    assert.deepStrictEqual(navBtns.map((b) => b.dataset.view), ['today', 'manage', 'trays', 'display', 'export'], 'thanh dưới có 5 tab (F33 thêm Lưu mẫu giữa Quản lý và Giao diện)');
    const viewDisplay = d10.getElementById('view-display');
    assert.ok(viewDisplay.querySelector('#mascot-enabled') && !viewDisplay.querySelector('#theme-mode'), 'tab Giao diện có thẻ Bot, không còn ô chọn chủ đề');
    assert.ok(!d10.getElementById('view-manage').querySelector('#mascot-enabled'), 'tab Quản lý không còn thẻ linh vật');
    navBtns.find((b) => b.dataset.view === 'display').click();
    assert.ok(!viewDisplay.classList.contains('hidden') && d10.getElementById('view-manage').classList.contains('hidden'), 'bấm tab Giao diện thì mở đúng trang');
    assert.ok(d10.getElementById('fab-add').classList.contains('hidden'), 'nút + ẩn ở tab Giao diện');
    assert.strictEqual(w10.eval('mascotVisibleHere()'), true, 'linh vật vẫn hiện ở tab Giao diện để xem trước khi tùy chỉnh');
    w10.close();
  });


  test('v96: giao diện chuyên nghiệp — thanh ứng dụng + avatar KTV, icon SVG thay emoji, vạch màu trạng thái, chế độ tối + hiệu ứng ở thẻ Hiển thị', async () => {
    const dom96 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'Trần An', salt: 's96', pinHash: 'h96' }]), 'labentry.operator.v1': 'Trần An' }); } });
    const w96 = dom96.window;
    await new Promise((res) => { if (w96.document.readyState === 'complete') res(); else w96.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const d96 = w96.document;
    const $96 = (id) => d96.getElementById(id);

    /* Thanh ứng dụng: logo + tên bản; hai trang con bỏ tiêu đề h2 cũ */
    assert.ok($96('app-bar'), 'có thanh ứng dụng ở đầu app');
    assert.strictEqual(d96.querySelector('#app-bar .app-version').textContent, 'LabEntry v131', 'thanh ứng dụng mang tên bản');
    assert.ok(!d96.querySelector('#view-display .page-title') && !d96.querySelector('#view-export .page-title'), 'bỏ h2 tiêu đề trang ở Giao diện + Lọc');

    /* Avatar KTV trực: chữ cái đầu của tên riêng + màu nền theo tên */
    const av = $96('op-avatar');
    assert.ok(av && !av.classList.contains('hidden'), 'có avatar KTV trực khi đã chọn người trực');
    assert.strictEqual(av.textContent, 'A', 'avatar là chữ cái đầu của tên riêng (Trần An -> A)');
    assert.ok(av.style.background, 'avatar có màu nền riêng');

    /* Icon SVG thay emoji ở các nút chính */
    for (const id of ['btn-batch', 'btn-deferred', 'btn-more', 'btn-audit', 'btn-handover', 'btn-sync', 'btn-mascot-img', 'btn-mascot-reset']) {
      const b = $96(id);
      assert.ok(b && b.querySelector('svg.ic'), id + ' dùng icon SVG');
    }
    assert.ok(!$96('btn-batch').textContent.includes('🧮') && !$96('btn-deferred').textContent.includes('⏸'), 'không còn emoji ở cụm nút Quản lý');
    assert.ok(!$96('btn-audit').textContent.includes('📋') && !$96('btn-handover').textContent.includes('🤝') && !$96('btn-sync').textContent.includes('🔗'), 'không còn emoji ở hộp Chức năng khác');
    const botTitle = d96.querySelector('#view-display .mascot-settings-title');
    assert.ok(botTitle.textContent.includes('Bot') && botTitle.querySelector('svg.ic'), 'thẻ Bot có icon SVG + tên Bot');

    /* Vạch màu trạng thái trên thẻ mẫu ở danh sách hôm nay */
    w96.eval("store.add({ testId: 'V96-01', typeId: 'cao-tim-nam', results: {} });");
    w96.eval("store.add({ testId: 'V96-02', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' } });");
    w96.eval("store.add({ testId: 'V96-03', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, releaseAt: new Date().toISOString() });");
    w96.eval('renderToday();');
    const liOf = (tid) => [...d96.querySelectorAll('#list-today .record-item')].find((li) => li.textContent.includes(tid));
    assert.ok(liOf('V96-01').classList.contains('st-no-result'), 'mẫu chưa kết quả mang vạch xám');
    assert.ok(liOf('V96-02').classList.contains('st-pending-release'), 'mẫu chờ phát hành mang vạch cam');
    assert.ok(liOf('V96-03').classList.contains('st-released'), 'mẫu đã phát hành mang vạch xanh lá');

    /* Thẻ Hiển thị: chế độ tối + hiệu ứng, lưu riêng máy */
    const modeSel = $96('appearance-mode');
    const animSel = $96('appearance-anim');
    assert.ok(modeSel && animSel, 'tab Giao diện có thẻ Hiển thị với hai ô chọn');
    modeSel.value = 'dark';
    modeSel.dispatchEvent(new w96.Event('change'));
    assert.ok(d96.body.classList.contains('dark'), 'chọn Tối thì body mang class dark');
    assert.strictEqual(JSON.parse(w96.localStorage.getItem('labentry.appearance.v1')).mode, 'dark', 'chế độ màu lưu ở labentry.appearance.v1');
    assert.ok(!JSON.stringify(w96.eval('store.exportBackup()')).includes('labentry.appearance'), 'cài đặt hiển thị không đi theo file sao lưu');
    modeSel.value = 'light';
    modeSel.dispatchEvent(new w96.Event('change'));
    assert.ok(!d96.body.classList.contains('dark'), 'chọn Sáng thì gỡ class dark');
    animSel.value = 'off';
    animSel.dispatchEvent(new w96.Event('change'));
    assert.ok(d96.body.classList.contains('no-anim'), 'tắt hiệu ứng thì body mang class no-anim');
    animSel.value = 'on';
    animSel.dispatchEvent(new w96.Event('change'));
    assert.ok(!d96.body.classList.contains('no-anim'), 'bật lại hiệu ứng thì gỡ no-anim');
    w96.close();
  });

  test('v105: chụp trong app bằng luồng camera đang quét — ImageCapture lấy khung hình, đi chung đường mã vạch/OCR, không cắt luồng', async () => {
    const dom105 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Chụp', salt: 's105', pinHash: 'h105' }]), 'labentry.operator.v1': 'KTV Chụp' }); } });
    const w105 = dom105.window;
    const d105 = w105.document;
    await new Promise((res) => { if (d105.readyState === 'complete') res(); else w105.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    assert.ok(d105.getElementById('btn-scan-capture'), 'màn hình quét có nút chụp trong app');
    w105.eval("currentOperator = 'KTV Chụp'");
    w105.eval("openScanner('today')");

    /* Chưa có luồng camera: bấm chụp phải báo rõ, không văng lỗi */
    await w105.eval('(async () => { await captureScanFrame(); })()');
    assert.ok(d105.getElementById('scanner-msg').textContent.includes('Camera chưa sẵn sàng'), 'chưa có luồng thì báo camera chưa sẵn sàng');

    /* Giả lập luồng + ImageCapture: takePhoto trả blob, mã vạch đọc trúng ngay trên khung hình chụp */
    const fakeTrack = { readyState: 'live' };
    d105.getElementById('scanner-video').srcObject = { getVideoTracks: () => [fakeTrack] };
    let photoCalls = 0;
    w105.ImageCapture = class { constructor(t) { this.t = t; } async takePhoto() { photoCalls++; return new w105.Blob(['x'], { type: 'image/jpeg' }); } };
    w105.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });
    const bc105 = todayCode('3012');
    w105.BarcodeDetector = class { async detect() { return [{ rawValue: bc105 }]; } };
    d105.getElementById('btn-scan-capture').click();
    await new Promise((r) => setTimeout(r, 400));
    assert.strictEqual(photoCalls, 1, 'đã gọi ImageCapture.takePhoto trên track của luồng quét');
    assert.strictEqual(w105.eval('scannerState.count'), 1, 'mã đọc từ khung hình chụp trong app được nhận như mã quét');
    assert.ok(w105.eval('store.getAll()').some((r) => r.testId === bc105), 'bản ghi đã tạo từ khung hình chụp');

    /* v106: đang đọc dở mà bấm nữa thì có phản hồi rõ, không im re như trước */
    w105.eval('scanCaptureBusy = true');
    d105.getElementById('btn-scan-capture').click();
    assert.ok(d105.getElementById('scanner-msg').textContent.includes('Đang đọc khung hình trước'), 'bấm lúc đang đọc thì báo rõ đang bận');
    w105.eval('scanCaptureBusy = false');

    /* v107: OCR treo vĩnh viễn (bản thật trên máy Minh) — quá hạn thì nút chụp
       tự nhả, báo đọc trượt, đứng hình hiện trong lúc đọc và tắt khi xong */
    w105.BarcodeDetector = class { async detect() { return []; } };
    w105.eval('ocrStepTimeoutMs = 300');
    w105.eval('getOcrWorker = async () => new Promise(() => {})');
    d105.getElementById('btn-scan-capture').click();
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(!d105.getElementById('scan-freeze').classList.contains('hidden'), 'đang đọc thì hiện khung hình đã chụp (đứng hình)');
    assert.strictEqual(d105.getElementById('btn-scan-capture').disabled, true, 'đang đọc thì nút chụp khóa tạm');
    await new Promise((r) => setTimeout(r, 1600));
    assert.strictEqual(d105.getElementById('btn-scan-capture').disabled, false, 'OCR treo quá hạn thì nút chụp tự nhả, không kẹt tới khi thoát app');
    assert.ok(d105.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã'), 'quá hạn thì báo đọc trượt như thường');
    assert.ok(d105.getElementById('scan-freeze').classList.contains('hidden'), 'đọc xong thì bỏ đứng hình, về camera trực tiếp');

    /* v109: sửa lỗi OCR nhầm chữ↔số theo vị trí — mã có chữ bị đọc thành số
       linh tinh phải được cứu về đúng khuôn mã trước cổng định dạng */
    const ex = (t) => w105.eval('extractCodeFromOcrText(' + JSON.stringify(t) + ')');
    assert.strictEqual(ex('B24-0008458'), 'B24-0008458', 'mã đúng nguyên bản giữ nguyên');
    assert.strictEqual(ex('824-0008458'), 'B24-0008458', '8 ở vị trí chữ được sửa thành B');
    assert.strictEqual(ex('B24-00084S8'), 'B24-0008458', 'S trong dãy số được sửa thành 5');
    assert.strictEqual(ex('2611I92995'), '2611192995', 'I trong mã 10 số được sửa thành 1');
    assert.strictEqual(ex('XYZ ABC'), '', 'chữ linh tinh không bị sửa bừa thành mã');
    assert.strictEqual(ex('6970 4398'), '', 'v110: mã 4 số là mảnh của dãy số dài hơn (69704398) thì không nhận — chống mẫu ma');
    assert.strictEqual(ex('MAU 6970'), '6970', 'v110: mã 4 số đứng độc lập vẫn nhận');
    assert.strictEqual(ex('978 6041234567'), '', 'v110: mã 10 số là mảnh của dãy số dài hơn (EAN) thì không nhận');
    /* v111: mã 4 số do OCR đọc phải qua xác nhận 1 chạm mới thành mẫu —
       mã 10 số do OCR đọc vẫn nhận thẳng */
    w105.eval("ocrCanvasFromBitmap = () => document.createElement('canvas')");
    w105.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => ({ data: { text: window.__ocrText || '' } }) })");
    w105.BarcodeDetector = class { async detect() { return []; } };
    const has111 = (c) => w105.eval('store.getAll()').some((r) => r.testId === c);
    w105.eval("window.__ocrText = 'MAU 5554'");
    const stC = await w105.eval('processScanBitmap({ width: 100, height: 100, close() {} })');
    assert.strictEqual(stC, 'confirm', 'OCR ra mã 4 số thì chờ xác nhận, chưa nhận thẳng');
    assert.ok(!has111('5554'), 'chưa xác nhận thì chưa có mẫu 5554');
    assert.ok(!d105.getElementById('scan-confirm-row').classList.contains('hidden'), 'hiện hàng nút xác nhận');
    assert.strictEqual(d105.getElementById('scan-confirm-code').textContent, '5554', 'hiện đúng mã chờ xác nhận');
    d105.getElementById('btn-scan-confirm-no').click();
    assert.ok(!has111('5554'), 'bấm Bỏ qua thì không nhận mẫu 5554');
    assert.ok(d105.getElementById('scan-confirm-row').classList.contains('hidden'), 'xác nhận xong thì ẩn hàng nút');
    w105.eval("window.__ocrText = 'MA 6666'");
    await w105.eval('processScanBitmap({ width: 100, height: 100, close() {} })');
    d105.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has111('6666'), 'bấm Đúng thì nhận mẫu 6666');
    const ocr105 = todayCode('2995');
    w105.eval("window.__ocrText = 'MA " + ocr105 + "'");
    const stA = await w105.eval('processScanBitmap({ width: 100, height: 100, close() {} })');
    assert.strictEqual(stA, 'confirm', 'v124: OCR ra mã 10 số cũng qua xác nhận kèm ô sửa nhanh');
    assert.ok(!has111(ocr105), 'chưa bấm Đúng thì chưa tự nhận mẫu OCR');
    d105.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has111(ocr105), 'bấm Đúng thì mẫu 10 số OCR đã được nhận');
    /* v112: cách 2 — mã vạch dò đúng 1 lần; thanh tiến trình gọn thay chữ
       báo bước; bỏ chú thích cạnh nút chụp. v114: OCR đổi sang các lượt
       dự phòng trên cùng ảnh — dừng ở lượt đầu tiên ra mã (xem test v114);
       ở đây mọi lượt đều trượt nên recognize chạy đủ 4 lượt */
    assert.ok(!d105.querySelector('.scanner-photo-note'), 'đã bỏ đoạn chú thích cạnh nút chụp');
    w105.eval('setScanProgress(42)');
    assert.ok(!d105.getElementById('scan-progress').classList.contains('hidden'), 'thanh tiến trình hiện khi có %');
    assert.strictEqual(d105.getElementById('scan-progress-fill').style.width, '42%', 'thanh tiến trình chạy đúng %');
    w105.eval('setScanProgress(null)');
    assert.ok(d105.getElementById('scan-progress').classList.contains('hidden'), 'ẩn thanh tiến trình khi hủy');
    let detectCalls = 0;
    w105.BarcodeDetector = class { async detect() { detectCalls++; return []; } };
    w105.eval('window.__recogCalls = 0');
    w105.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => { window.__recogCalls++; return { data: { text: '' } }; } })");
    const stF = await w105.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stF, 'failed', 'không mã vạch, không chữ đọc được thì failed');
    assert.strictEqual(detectCalls, 1, 'mã vạch chỉ dò đúng 1 lần — bỏ lần thử vùng giữa');
    assert.strictEqual(w105.eval('window.__recogCalls'), 4, 'v114: OCR trượt hết thì đã thử đủ 4 lượt dự phòng trên cùng ảnh');
    w105.close();
  });

  test('v113: mã 6-4 (261121-0581) qua cổng + OCR nhận thẳng; chụp đọc trượt xong hình trực tiếp phải sống lại', async () => {
    const dom113 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 113', salt: 's113', pinHash: 'h113' }]), 'labentry.operator.v1': 'KTV 113' }); } });
    const w113 = dom113.window;
    const d113 = w113.document;
    await new Promise((res) => { if (d113.readyState === 'complete') res(); else w113.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    /* --- Cổng định dạng: thêm dạng 6-4, các dạng cũ giữ nguyên --- */
    assert.strictEqual(w113.eval("isAllowedScanCode('261121-0581')"), true, 'cổng nhận mã 6-4');
    assert.strictEqual(w113.eval("isAllowedScanCode('261121-058')"), false, 'dạng 6-3 bị chặn');
    assert.strictEqual(w113.eval("isAllowedScanCode('26112-10581')"), false, 'dạng 5-5 bị chặn');
    assert.strictEqual(w113.eval("isAllowedScanCode('2611210581')"), true, '10 số liền vẫn nhận như cũ');

    /* --- Trích xuất OCR cho dạng 6-4 (nhãn thật Minh chụp: 261121-0581) --- */
    const ex = (t) => w113.eval('extractCodeFromOcrText(' + JSON.stringify(t) + ')');
    assert.strictEqual(ex('261121-0581'), '261121-0581', 'đọc đúng nguyên văn thì giữ nguyên dấu gạch');
    assert.strictEqual(ex('LO 261121-0581 HT'), '261121-0581', 'mã 6-4 lẫn trong chữ trên nhãn vẫn rút ra được');
    assert.strictEqual(ex('MAU 261121 - 0581'), '261121-0581', 'khoảng trắng quanh gạch ngang được chuẩn hoá');
    assert.strictEqual(ex('261121-O581'), '261121-0581', 'chữ O ở vế số được sửa thành 0');
    assert.strictEqual(ex('261121 0581'), '261121-0581', 'OCR mất dấu gạch: hai token kề nhau ghép lại thành 6-4');
    assert.strictEqual(ex('261121'), '', '6 số đứng một mình không được nhận');
    assert.strictEqual(ex('0581 261121058'), '', '0581 chỉ là mảnh của dãy số dài hơn thì bị chặn như mã 4 số mảnh');
    assert.strictEqual(ex('MAU 0581'), '0581', '0581 đứng độc lập vẫn là mã 4 số như cũ');

    /* --- OCR ra mã 6-4: nhận thẳng (đủ 10 chữ số thông tin), không qua
       xác nhận 1 chạm như mã 4 số trần; mã lưu giữ nguyên dạng in --- */
    w113.eval("currentOperator = 'KTV 113'");
    w113.eval("openScanner('today')");
    w113.eval("ocrCanvasFromBitmap = () => document.createElement('canvas')");
    w113.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => ({ data: { text: window.__ocrText || '' } }) })");
    w113.BarcodeDetector = class { async detect() { return []; } };
    const has113 = (c) => w113.eval('store.getAll()').some((r) => r.testId === c);
    const c64a = todayCode('0581', true);
    const c64b = todayCode('0582', true);
    w113.eval("window.__ocrText = 'LO PHAN " + c64a + "'");
    const st64 = await w113.eval('processScanBitmap({ width: 100, height: 100, close() {} })');
    assert.strictEqual(st64, 'confirm', 'v124: OCR ra mã 6-4 phải qua xác nhận kèm ô sửa');
    d113.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has113(c64a), 'mẫu lưu giữ nguyên dạng in có gạch ngang');
    assert.ok(d113.getElementById('scan-confirm-row').classList.contains('hidden'), 'xác nhận xong thì ẩn hàng nút');
    assert.strictEqual(w113.eval("acceptScanCode('" + c64b + "', { recognized: true })"), true, 'mã 6-4 qua cổng recognized được nhận');
    assert.ok(has113(c64b), 'mẫu 6-4 thứ hai được tạo qua cổng');

    /* --- Lỗi 1: chụp tĩnh làm video dừng (hành vi máy thật) — đọc trượt
       xong app phải tự play lại + nhả nút + ẩn khung đứng --- */
    const video113 = d113.getElementById('scanner-video');
    const fakeTrack113 = { readyState: 'live' };
    video113.srcObject = { getVideoTracks: () => [fakeTrack113] };
    let vPaused = false;
    let vTime = 10;
    let playCalls = 0;
    Object.defineProperty(video113, 'paused', { configurable: true, get: () => vPaused });
    Object.defineProperty(video113, 'currentTime', { configurable: true, get: () => vTime });
    video113.play = async () => { playCalls++; vPaused = false; };
    let photoCalls = 0;
    w113.ImageCapture = class { async takePhoto() { photoCalls++; vPaused = true; return new w113.Blob(['x'], { type: 'image/jpeg' }); } };
    w113.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });
    w113.eval("window.__ocrText = 'HELLO WORLD XXXX'");
    d113.getElementById('btn-scan-capture').click();
    for (let i = 0; i < 40 && !d113.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(d113.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã'), 'chụp với OCR rác thì báo đọc trượt');
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(d113.getElementById('scan-freeze').classList.contains('hidden'), 'đọc trượt xong thì ẩn khung đứng');
    assert.strictEqual(d113.getElementById('btn-scan-capture').disabled, false, 'đọc trượt xong thì nút chụp nhả');
    assert.strictEqual(w113.eval('scanCaptureBusy'), false, 'cờ đang chụp đã xoá');
    assert.ok(playCalls >= 1, 'video bị chụp tĩnh làm dừng thì app phải play lại (restoreScanPreview)');
    assert.strictEqual(vPaused, false, 'video đang chạy lại sau lượt chụp trượt');

    /* Track còn 'live' nhưng khung hình không tiến: phải mở lại luồng,
       và chụp lần 2 vẫn chạy được */
    w113.eval('restartScanCamera = async () => { window.__restartCalls = (window.__restartCalls || 0) + 1; }');
    d113.getElementById('btn-scan-capture').click();
    for (let i = 0; i < 40 && w113.eval('scanCaptureBusy'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(photoCalls, 2, 'chụp lần 2 chạy được sau khôi phục');
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(w113.eval('window.__restartCalls || 0') >= 1, 'khung hình không tiến dù track live thì mở lại luồng camera');
    w113.close();
  });

  test('v114: OCR dự phòng nhiều lượt trên cùng ảnh (dừng ở lượt đầu ra mã) + dải ngắm + ngưỡng thích ứng', async () => {
    const dom114 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 114', salt: 's114', pinHash: 'h114' }]), 'labentry.operator.v1': 'KTV 114' }); } });
    const w114 = dom114.window;
    const d114 = w114.document;
    await new Promise((res) => { if (d114.readyState === 'complete') res(); else w114.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    /* Dải ngắm hiện trên khung chụp, có chữ gợi ý đặt dòng mã số */
    const band = d114.getElementById('scan-band');
    assert.ok(band, 'khung chụp có dải ngắm dòng mã số');
    assert.ok(band.textContent.includes('Đặt dòng mã số vào dải này'), 'dải ngắm có chữ gợi ý');

    w114.eval("currentOperator = 'KTV 114'");
    w114.eval("openScanner('today')");
    w114.eval("ocrCanvasFromBitmap = () => document.createElement('canvas')");
    w114.BarcodeDetector = class { async detect() { return []; } };
    const has114 = (c) => w114.eval('store.getAll()').some((r) => r.testId === c);
    /* Worker giả: recognize trả văn bản theo số thứ tự lượt gọi */
    w114.eval('window.__recogCalls = 0');
    w114.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => { window.__recogCalls++; return { data: { text: (window.__ocrSeq || [])[window.__recogCalls - 1] || '' } }; } })");

    /* (a) Lượt 1 ra mã ngay: dừng ở đó, recognize đúng 1 lần */
    const c114a = todayCode('2995');
    w114.eval("window.__ocrSeq = ['MA " + c114a + "']");
    const stA = await w114.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stA, 'confirm', 'v124: lượt 1 ra mã 10 số OCR -> chờ xác nhận');
    assert.strictEqual(w114.eval('window.__recogCalls'), 1, 'ra mã ở lượt 1 thì không chạy lượt dự phòng nào');
    d114.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has114(c114a), 'mẫu từ lượt 1 đã nhận sau xác nhận');

    /* (b) Lượt 1 rác, lượt dải (lượt 2) ra mã 6-4: dừng ở lượt 2, recognize 2 lần */
    const c114b = todayCode('0581', true);
    w114.eval('window.__recogCalls = 0');
    w114.eval("window.__ocrSeq = ['RAC XXXX KHONG MA', 'LO " + c114b + "']");
    const stB = await w114.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stB, 'confirm', 'v124: lượt dải ra mã 6-4 -> chờ xác nhận');
    assert.strictEqual(w114.eval('window.__recogCalls'), 2, 'dừng ngay ở lượt 2 — recognize đúng 2 lần');
    d114.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has114(c114b), 'mẫu 6-4 đọc được ở lượt dải đã nhận');

    /* (c) Cả 4 lượt đều rác: báo chưa đọc được sau khi thử đủ 4 lượt */
    w114.eval('window.__recogCalls = 0');
    w114.eval("window.__ocrSeq = ['AAAAAA', 'BBBBBB', 'CCCCCC', 'DDDDDD']");
    const stC = await w114.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stC, 'failed', 'trượt cả 4 lượt thì failed');
    assert.strictEqual(w114.eval('window.__recogCalls'), 4, 'đã thử đủ 4 lượt trước khi báo trượt');
    assert.ok(d114.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã'), 'báo chưa đọc được mã');

    /* (d) Hình học vùng cắt: dải là dải ngang thấp và dài (x 4–96%,
       y 38–62%), khác hẳn crop giữa gần vuông như cũ */
    const gB = w114.eval("ocrPassGeometry(1000, 1000, { band: true, targetW: 2600, maxScale: 4 })");
    assert.strictEqual([gB.sx, gB.sy, gB.cw, gB.ch].join(','), '40,380,920,240', 'vùng dải: x từ 4%, y từ 38%, rộng 92%, cao 24% ảnh chụp');
    assert.ok(gB.H / gB.W < 0.35, 'canvas lượt dải thấp và dài (H/W ≈ 0,26)');
    const gM = w114.eval("ocrPassGeometry(1000, 1000, { crop: 0.8, targetW: 2200 })");
    assert.ok(Math.abs(gM.H / gM.W - 1) < 0.01, 'crop giữa 80% vẫn cho canvas gần vuông như cũ');

    /* (e) Ngưỡng thích ứng tách được chữ trên nền gradient sáng→tối, nơi
       Otsu toàn cục nhuộm cả nền vùng tối thành "chữ" */
    const px = w114.eval(`(() => {
      const W = 240, H = 80;
      const gray = new Uint8Array(W * H);
      const isText = (x, y) => y >= 30 && y < 50 && ((x >= 30 && x < 38) || (x >= 190 && x < 198));
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const bg = Math.round(215 - 115 * x / (W - 1));
        gray[y * W + x] = isText(x, y) ? bg - 55 : bg;
      }
      const thr = ocrOtsuThreshold(gray);
      const bin = ocrAdaptiveBinarize(gray, W, H);
      return {
        otsuBgRight: gray[10 * W + 235] > thr ? 255 : 0,
        adapBgRight: bin[10 * W + 235],
        adapBgLeft: bin[10 * W + 5],
        adapTextLeft: bin[40 * W + 34],
        adapTextRight: bin[40 * W + 194]
      };
    })()`);
    assert.strictEqual(px.otsuBgRight, 0, 'Otsu toàn cục: nền vùng tối bên phải bị phân loại thành chữ — trượt');
    assert.strictEqual(px.adapBgRight, 255, 'ngưỡng thích ứng: nền vùng tối vẫn là nền');
    assert.strictEqual(px.adapBgLeft, 255, 'ngưỡng thích ứng: nền vùng sáng vẫn là nền');
    assert.strictEqual(px.adapTextLeft, 0, 'ngưỡng thích ứng: tách được chữ ở vùng sáng');
    assert.strictEqual(px.adapTextRight, 0, 'ngưỡng thích ứng: tách được chữ ở vùng tối');
    w114.close();
  });

  test('v115: mã lạ ngoài cổng (BN20027-03) — đem hỏi qua hàng xác nhận của mã 4 số, người chạm mới nhận', async () => {
    const dom115 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 115', salt: 's115', pinHash: 'h115' }]), 'labentry.operator.v1': 'KTV 115' }); } });
    const w115 = dom115.window;
    const d115 = w115.document;
    await new Promise((res) => { if (d115.readyState === 'complete') res(); else w115.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    /* --- Trích ứng viên mã lạ: chỉ để đem hỏi, không bao giờ tự nhận --- */
    const cand = (t) => w115.eval('extractCandidateFromOcrText(' + JSON.stringify(t) + ')');
    assert.strictEqual(cand('BN20027-03'), 'BN20027-03', 'mã lạ 2 chữ + 5 số + gạch + 2 số là ứng viên T1');
    assert.strictEqual(cand('XN BUFFER BN20027-03 EXP 2027'), 'BN20027-03', 'rút đúng ứng viên giữa chữ rác trên nhãn, không dính chữ ghép loãng số');
    assert.strictEqual(cand('8N20027-03'), '8N20027-03', 'đọc nhầm ký tự đầu vẫn đem hỏi NGUYÊN VĂN, không tự sửa');
    assert.strictEqual(cand('MAU BN20027-03 SO 123456'), 'BN20027-03', 'có cả ứng viên dãy số (T2) thì dạng có gạch (T1) thắng');
    assert.strictEqual(cand('BN20027-03 2002703999'), '', 'dãy số của ứng viên là mảnh của dãy số dài hơn trong cùng ảnh thì loại');
    assert.strictEqual(cand('EXP 2027-11'), '', 'dãy ngày tháng/hạn dùng toàn số không thành ứng viên');
    assert.strictEqual(cand('MAU 1234567'), '1234567', 'dãy 5–9 số là ứng viên T2');
    assert.strictEqual(cand('SO 12345678901'), '12345678901', 'dãy 11+ số là ứng viên T2');
    assert.strictEqual(cand('MAU 261121-0581'), '', 'mã 6-4 đúng cổng không phải ứng viên lạ (có đường tự nhận riêng)');
    assert.strictEqual(cand('MAU 2611192995'), '', 'mã 10 số đúng cổng không phải ứng viên lạ');
    assert.strictEqual(cand('HELLO WORLD'), '', 'không có chữ số thì không ứng viên');

    /* --- Hồi quy lỗi CẮT NÚT ở tấm chi tiết mẫu (v115, Minh chụp thật):
       JSDOM không đo được layout nên khẳng định ở mức CSS — số đo
       bounding box thật đo bằng rig localhost: trước sửa hàng nút kết
       thúc ở y=799 trên viewport 640 (bị cắt, tấm không cuộn); sau sửa
       tấm bị cap 100dvh-40px + cuộn nội bộ, cả 3 nút nằm trọn trong
       viewport ở 360×640/390×844/430×932/360×560 và giữ nguyên vị trí
       khi cuộn tấm xuống đáy (sticky) --- */
    const css115 = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    const sumBoxCss = /\.summary-box\s*\{([^}]*)\}/.exec(css115)[1];
    assert.ok(sumBoxCss.includes('max-height: calc(100dvh - 40px)'), 'tấm chi tiết bị cap chiều cao theo viewport thật (dvh)');
    assert.ok(sumBoxCss.includes('overflow-y: auto'), 'nội dung tấm chi tiết cuộn dọc được ngay trong tấm');
    const sumActCss = /\.summary-actions\s*\{([^}]*)\}/.exec(css115)[1];
    assert.ok(sumActCss.includes('position: sticky'), 'hàng nút của tấm chi tiết dính đáy tấm');
    assert.ok(sumActCss.includes('env(safe-area-inset-bottom'), 'đệm đáy hàng nút tính cả safe-area');

    /* --- Luồng OCR: trượt mã cổng, lượt 2 có ứng viên lạ → hỏi xác nhận --- */
    w115.eval("currentOperator = 'KTV 115'");
    w115.eval("openScanner('today')");
    w115.eval("ocrCanvasFromBitmap = () => document.createElement('canvas')");
    w115.BarcodeDetector = class { async detect() { return []; } };
    const has115 = (c) => w115.eval('store.getAll()').some((r) => r.testId === c);
    w115.eval('window.__recogCalls = 0');
    w115.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => { window.__recogCalls++; return { data: { text: (window.__ocrSeq || [])[window.__recogCalls - 1] || '' } }; } })");
    w115.eval("window.__ocrSeq = ['RAC KHONG MA', 'LO BN20027-03', 'RAC 2', 'RAC 3']");
    const stQ = await w115.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stQ, 'confirm', 'trượt mã cổng nhưng có ứng viên lạ thì chuyển sang chờ xác nhận');
    assert.strictEqual(w115.eval('window.__recogCalls'), 4, 'ứng viên không làm dừng các lượt — vẫn thử đủ 4 lượt tìm mã đúng cổng trước khi hỏi');
    assert.ok(!d115.getElementById('scan-confirm-row').classList.contains('hidden'), 'hiện hàng xác nhận cho mã lạ');
    assert.strictEqual(d115.getElementById('scan-confirm-code').textContent, 'BN20027-03', 'hàng xác nhận hiện đúng ứng viên lạ');
    assert.strictEqual(d115.getElementById('scan-confirm-label').textContent, 'Mã lạ đọc được:', 'nhãn hàng xác nhận phân biệt mã lạ với mã 4 số');
    /* v116: hàng xác nhận KHÔNG còn hộp ghi chú giải thích dài — modal mang
       lớp 'confirming' và CSS ẩn hộp thông báo + nút Chụp + nút Dừng quét
       trong lúc chờ trả lời (chúng từng chồng lên hàng xác nhận) */
    assert.ok(d115.getElementById('scanner-modal').classList.contains('confirming'), 'v116: đang chờ xác nhận thì modal ở trạng thái confirming');
    assert.ok(!d115.getElementById('scanner-msg').textContent.includes('đúng mã mẫu thì bấm'), 'v116: không còn ghi chú giải thích dài khi chờ xác nhận');
    assert.strictEqual(w115.getComputedStyle(d115.getElementById('scanner-msg')).display, 'none', 'v116: hộp thông báo ẩn trong lúc chờ xác nhận');
    assert.strictEqual(w115.getComputedStyle(d115.querySelector('.scanner-photo-row')).display, 'none', 'v116: hàng nút Chụp ẩn trong lúc chờ xác nhận');
    assert.strictEqual(w115.getComputedStyle(d115.getElementById('btn-scanner-close')).display, 'none', 'v116: nút Dừng quét ẩn trong lúc chờ xác nhận — không còn cảnh sơn đè lên nút Bỏ qua');
    assert.ok(!has115('BN20027-03'), 'chưa chạm xác nhận thì chưa có mẫu');
    d115.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has115('BN20027-03'), 'chạm Đúng: nhận mẫu mã lạ (bỏ qua cổng vì người đã đối chiếu bằng mắt)');
    assert.ok(d115.getElementById('scan-confirm-row').classList.contains('hidden'), 'xác nhận xong thì ẩn hàng nút');
    assert.ok(!d115.getElementById('scanner-modal').classList.contains('confirming'), 'v116: trả lời xong thì hết trạng thái confirming, các nút panel hiện lại');

    /* Chạm Bỏ qua: không mẫu, hàng ẩn */
    w115.eval('window.__recogCalls = 0');
    w115.eval("window.__ocrSeq = ['LO BN20027-04']");
    const stN = await w115.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stN, 'confirm', 'ứng viên lạ khác lại hiện hỏi');
    d115.getElementById('btn-scan-confirm-no').click();
    assert.ok(!has115('BN20027-04'), 'chạm Bỏ qua thì không nhận mẫu mã lạ');
    assert.ok(d115.getElementById('scan-confirm-row').classList.contains('hidden'), 'bỏ qua xong thì ẩn hàng nút');

    /* Lượt 3 ra mã đúng cổng trong khi lượt 1 đã thấy ứng viên lạ:
       mã cổng thắng tuyệt đối, ứng viên lạ bị bỏ qua */
    const c115 = todayCode('2995');
    w115.eval('window.__recogCalls = 0');
    w115.eval("window.__ocrSeq = ['LO BN20027-05', 'RAC', 'MA " + c115 + "']");
    const stG = await w115.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stG, 'confirm', 'v124: mã cổng OCR mở xác nhận chính mã cổng đó');
    assert.strictEqual(w115.eval('window.__recogCalls'), 3, 'dừng ở lượt 3 khi ra mã cổng');
    assert.strictEqual(d115.getElementById('scan-confirm-code').textContent, c115, 'hỏi đúng mã cổng thắng chứ không hỏi ứng viên lạ');
    d115.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has115(c115), 'mẫu mã cổng đã nhận');
    assert.ok(!has115('BN20027-05'), 'ứng viên lạ bị bỏ qua khi đã có mã cổng');
    assert.ok(d115.getElementById('scan-confirm-row').classList.contains('hidden'), 'xác nhận xong thì ẩn hàng hỏi');

    /* --- Mã vạch lạ trong lần chụp trong app: cũng đem hỏi --- */
    w115.BarcodeDetector = class { async detect() { return [{ rawValue: 'BN20027-06' }]; } };
    w115.eval('window.__recogCalls = 0');
    w115.eval("window.__ocrSeq = ['RAC']");
    const stBc = await w115.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stBc, 'confirm', 'mã vạch lạ giải được trong lần chụp cũng chuyển sang chờ xác nhận');
    assert.strictEqual(d115.getElementById('scan-confirm-code').textContent, 'BN20027-06', 'hàng xác nhận hiện đúng chuỗi mã vạch lạ');
    d115.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has115('BN20027-06'), 'chạm Đúng: nhận mẫu từ mã vạch lạ đã đối chiếu');

    /* Cả mã vạch lạ và ứng viên OCR cùng có: ưu tiên chuỗi mã vạch */
    w115.BarcodeDetector = class { async detect() { return [{ rawValue: 'BN20027-07' }]; } };
    w115.eval('window.__recogCalls = 0');
    w115.eval("window.__ocrSeq = ['LO AB12345-67']");
    const stPr = await w115.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stPr, 'confirm', 'có cả hai loại ứng viên vẫn chỉ hỏi một');
    assert.strictEqual(d115.getElementById('scan-confirm-code').textContent, 'BN20027-07', 'ưu tiên chuỗi mã vạch (giải mã chính xác) hơn ứng viên OCR');
    d115.getElementById('btn-scan-confirm-no').click();
    assert.ok(!has115('BN20027-07') && !has115('AB12345-67'), 'bỏ qua thì cả hai ứng viên đều không thành mẫu');
    w115.BarcodeDetector = class { async detect() { return []; } };

    /* --- Chụp trong app gặp mã lạ: giữ khung đứng đối chiếu; trả lời xong
       mới khôi phục hình trực tiếp (cơ chế v113, qua cùng hàng xác nhận) --- */
    const video115 = d115.getElementById('scanner-video');
    const fakeTrack115 = { readyState: 'live' };
    video115.srcObject = { getVideoTracks: () => [fakeTrack115] };
    let vPaused115 = false;
    let playCalls115 = 0;
    Object.defineProperty(video115, 'paused', { configurable: true, get: () => vPaused115 });
    Object.defineProperty(video115, 'currentTime', { configurable: true, get: () => 42 });
    video115.play = async () => { playCalls115++; vPaused115 = false; };
    w115.ImageCapture = class { async takePhoto() { vPaused115 = true; return new w115.Blob(['x'], { type: 'image/jpeg' }); } };
    w115.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });
    w115.eval('window.__recogCalls = 0');
    w115.eval("window.__ocrSeq = ['LO BN20027-08']");
    d115.getElementById('btn-scan-capture').click();
    for (let i = 0; i < 40 && d115.getElementById('scan-confirm-row').classList.contains('hidden'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(!d115.getElementById('scan-confirm-row').classList.contains('hidden'), 'chụp gặp mã lạ thì hiện hàng xác nhận');
    assert.ok(!d115.getElementById('scan-freeze').classList.contains('hidden'), 'đang chờ xác nhận thì GIỮ khung đứng để đối chiếu');
    assert.strictEqual(w115.eval('scanCaptureBusy'), false, 'lượt chụp đã xong, cờ bận đã xoá');
    w115.eval('restartScanCamera = async () => {}');
    playCalls115 = 0;
    vPaused115 = true;
    d115.getElementById('btn-scan-confirm-no').click();
    assert.ok(d115.getElementById('scan-freeze').classList.contains('hidden'), 'trả lời xong thì bỏ khung đứng');
    assert.ok(playCalls115 >= 1 && !vPaused115, 'trả lời xong thì hình trực tiếp được khôi phục (play lại)');
    assert.ok(!has115('BN20027-08'), 'bỏ qua ở lượt chụp thì không có mẫu');
    w115.close();

    /* --- Vòng quét liên tục 400ms gặp mã vạch lạ: KHÔNG hỏi, KHÔNG nhận
       (chỉ lần chụp trong app do người chủ động bấm mới đem hỏi) --- */
    const dom115b = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 115B', salt: 's115b', pinHash: 'h115b' }]), 'labentry.operator.v1': 'KTV 115B' }); } });
    const w115b = dom115b.window;
    const d115b = w115b.document;
    await new Promise((res) => { if (d115b.readyState === 'complete') res(); else w115b.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    w115b.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    w115b.HTMLMediaElement.prototype.pause = function () {};
    const video115b = d115b.getElementById('scanner-video');
    let so115b = null;
    Object.defineProperty(video115b, 'srcObject', { configurable: true, get() { return so115b; }, set(v) { so115b = v; } });
    const track115b = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const stream115b = { getTracks: () => [track115b], getVideoTracks: () => [track115b] };
    try { Object.defineProperty(w115b.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream115b } }); }
    catch (e) { w115b.navigator.mediaDevices = { getUserMedia: async () => stream115b }; }
    w115b.BarcodeDetector = class { async detect() { return [{ rawValue: 'BN20027-03' }]; } };
    w115b.eval("currentOperator = 'KTV 115B'");
    w115b.eval("openScanner('today')");
    for (let i = 0; i < 50 && !d115b.getElementById('scanner-msg').textContent.includes('Bỏ qua mã'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(d115b.getElementById('scanner-msg').textContent.includes('Bỏ qua mã'), 'vòng quét liên tục vẫn báo bỏ qua mã ngoài cổng như cũ');
    assert.ok(!w115b.eval('store.getAll()').some((r) => r.testId === 'BN20027-03'), 'vòng quét liên tục gặp mã vạch lạ thì không nhận mẫu');
    assert.ok(d115b.getElementById('scan-confirm-row').classList.contains('hidden'), 'vòng quét liên tục không hiện hàng hỏi xác nhận');
    w115b.eval('closeScanner()');
    w115b.close();
  });

  test('v119: mã OCR gần-trùng (khác đúng 1 ký tự) với mẫu cùng loại đã nhận -> hỏi xác nhận, không nhận thẳng', async () => {
    const dom119 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 119', salt: 's119', pinHash: 'h119' }]), 'labentry.operator.v1': 'KTV 119' }); } });
    const w119 = dom119.window;
    const d119 = w119.document;
    await new Promise((res) => { if (d119.readyState === 'complete') res(); else w119.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    w119.eval("currentOperator = 'KTV 119'");
    w119.eval("openScanner('today')");
    w119.eval("ocrCanvasFromBitmap = () => document.createElement('canvas')");
    w119.BarcodeDetector = class { async detect() { return []; } };
    const has119 = (c) => w119.eval('store.getAll()').some((r) => r.testId === c);
    /* Mẫu gốc đã nhận trước đó, cùng loại với loại đang chọn ở máy quét */
    const type119 = w119.eval("document.getElementById('scanner-type-select').value");
    const base119 = todayCode('4734');
    const near119 = todayCode('4735');
    const far119 = todayCode('4700');
    const barCamNear119 = todayCode('4730');
    const barWedge119 = todayCode('4731');
    const seed119 = w119.eval('store.add({ testId: "' + base119 + '", typeId: ' + JSON.stringify(type119) + ', results: {} })');
    assert.strictEqual(seed119.ok, true, 'gieo được mẫu gốc');
    w119.eval('window.__recogCalls = 0');
    w119.eval("getOcrWorker = async () => ({ setParameters: async () => {}, recognize: async () => { window.__recogCalls++; return { data: { text: (window.__ocrSeq || [])[window.__recogCalls - 1] || '' } }; } })");

    /* OCR đọc nhầm 1 số so với nhãn đã nhận -> hiện hàng xác nhận gần-trùng */
    w119.eval("window.__ocrSeq = ['MA " + near119 + "']");
    const stNear = await w119.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stNear, 'confirm', 'mã OCR khác đúng 1 ký tự so với mẫu đã nhận -> chờ xác nhận');
    assert.ok(!d119.getElementById('scan-confirm-row').classList.contains('hidden'), 'hiện hàng xác nhận gần-trùng');
    assert.strictEqual(d119.getElementById('scan-confirm-code').textContent, near119, 'hàng xác nhận hiện mã OCR vừa đọc');
    assert.ok(d119.getElementById('scan-confirm-label').textContent.includes(base119), 'nhãn hàng xác nhận nêu mã mẫu đã nhận để KTV đối chiếu');
    assert.ok(!has119(near119), 'chưa xác nhận thì chưa có mẫu gần-trùng');

    /* Bỏ qua: không nhận */
    d119.getElementById('btn-scan-confirm-no').click();
    assert.ok(!has119(near119), 'bỏ qua thì không nhận mẫu gần-trùng');
    assert.ok(d119.getElementById('scan-confirm-row').classList.contains('hidden'), 'bỏ qua xong thì ẩn hàng nút');

    /* Đọc lại y hệt + chạm Đúng (mẫu mới thật): nhận, không hỏi vòng lặp */
    w119.eval('window.__recogCalls = 0');
    w119.eval("window.__ocrSeq = ['MA " + near119 + "']");
    const stNear2 = await w119.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stNear2, 'confirm', 'đọc lại mã gần-trùng vẫn hỏi lại');
    d119.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has119(near119), 'xác nhận Đúng thì nhận mẫu gần-trùng');

    /* Mã OCR khác từ 2 ký tự trở lên: không báo gần trùng, vẫn qua xác nhận OCR v124 */
    w119.eval('window.__recogCalls = 0');
    w119.eval("window.__ocrSeq = ['MA " + far119 + "']");
    const stFar = await w119.eval('processScanBitmap({ width: 1920, height: 1080, close() {} })');
    assert.strictEqual(stFar, 'confirm', 'v124: mã OCR luôn qua hộp đối chiếu trước khi nhận');
    assert.ok(!d119.getElementById('scan-confirm-label').textContent.includes('Gần trùng'), 'khác >= 2 ký tự không cảnh báo gần trùng');
    d119.getElementById('btn-scan-confirm-yes').click();
    assert.ok(has119(far119), 'bấm Đúng thì nhận mẫu OCR');

    /* v124: camera barcode gần-trùng cũng hỏi xác nhận; chỉ máy bắn phím (không fromCamera) nhận thẳng */
    const stCamNear = w119.eval("acceptScanCode('" + barCamNear119 + "', { recognized: true, fromCamera: true })");
    assert.strictEqual(stCamNear, 'confirm', 'v124: camera barcode gần-trùng phải hỏi xác nhận');
    d119.getElementById('btn-scan-confirm-no').click();
    assert.ok(!has119(barCamNear119), 'bỏ qua camera barcode gần-trùng thì không tạo mẫu');
    const stBar = w119.eval("acceptScanCode('" + barWedge119 + "', { recognized: true })");
    assert.strictEqual(stBar, true, 'mã không gắn fromCamera/ocr vẫn nhận thẳng');
    assert.ok(has119(barWedge119), 'mẫu từ nguồn tin cậy đã nhận');
    w119.close();
  });

  test('v116: panel quét gọn — bỏ ghi chú xác nhận + hết chồng nút; danh sách phiên thành màn hình riêng, nhận trước ở trên', async () => {
    /* --- Mức CSS (jsdom không đo layout — số đo bounding box thật bằng
       rig localhost): cơ chế chồng nút cũ là nút Dừng quét sticky sơn đè
       khi nội dung cố định tràn chiều cao panel; v116 bỏ sticky, panel
       có vùng giữa cuộn riêng .scanner-mid --- */
    const css116 = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    assert.ok(!/#scanner-modal \.stop-btn\s*\{[^}]*position:\s*sticky/.test(css116), 'v116: nút Dừng quét KHÔNG còn sticky (cơ chế sơn đè cũ)');
    const midCss = /#scanner-modal \.scanner-mid\s*\{([^}]*)\}/.exec(css116)[1];
    assert.ok(midCss.includes('overflow-y: auto') && midCss.includes('flex: 1 1 auto'), 'v116: panel quét có vùng giữa cuộn riêng .scanner-mid');
    assert.ok(css116.includes('#scanner-modal.confirming #scanner-msg'), 'v116: trạng thái confirming ẩn hộp thông báo');
    assert.ok(css116.includes('#scanner-modal.confirming #btn-scanner-close'), 'v116: trạng thái confirming ẩn nút Dừng quét');
    const sesBoxCss = /\.session-box\s*\{([^}]*)\}/.exec(css116)[1];
    assert.ok(sesBoxCss.includes('max-height: calc(100dvh - 40px)') && sesBoxCss.includes('overflow-y: auto'), 'v116: tấm danh sách phiên cap chiều cao + cuộn nội bộ như pattern v115');
    const sesActCss = /\.session-actions\s*\{([^}]*)\}/.exec(css116)[1];
    assert.ok(sesActCss.includes('position: sticky'), 'v116: hàng nút của tấm phiên dính đáy');

    const dom116 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV 116', salt: 's116', pinHash: 'h116' }]), 'labentry.operator.v1': 'KTV 116' }); } });
    const w116 = dom116.window;
    const d116 = w116.document;
    const $116 = (id) => d116.getElementById(id);
    await new Promise((res) => { if (d116.readyState === 'complete') res(); else w116.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    /* --- Cấu trúc: panel quét không còn khối danh sách ở cuối --- */
    assert.strictEqual($116('scanner-list'), null, 'v116: panel quét bỏ hẳn danh sách mẫu ở cuối panel');
    assert.strictEqual($116('scanner-empty'), null, 'v116: panel quét bỏ hẳn dòng ghi chú danh sách rỗng');
    assert.ok($116('scanner-session') && $116('scanner-count'), 'panel quét chỉ còn dòng tóm tắt phiên bấm được');
    assert.ok($116('session-list') && $116('session-modal'), 'có màn hình riêng cho danh sách phiên');

    w116.eval("currentOperator = 'KTV 116'");
    w116.eval("openScanner('today')");
    $116('scanner-type-select').value = 'sp';

    /* --- Trạng thái rỗng: mở màn hình phiên thấy đúng một dòng ngắn --- */
    $116('scanner-session').click();
    assert.ok(!$116('session-modal').classList.contains('hidden'), 'chạm dòng tóm tắt thì mở màn hình danh sách phiên');
    assert.ok(!$116('session-empty').classList.contains('hidden'), 'phiên rỗng thì hiện dòng trạng thái ngắn');
    assert.strictEqual($116('session-list').children.length, 0, 'phiên rỗng chưa có dòng mẫu nào');
    $116('btn-session-close').click();
    assert.ok($116('session-modal').classList.contains('hidden'), 'nút Đóng đóng màn hình phiên');

    /* --- Hàng xác nhận mã 4 số: cũng không ghi chú dài, panel vào
       trạng thái confirming; trả lời xong thì trở lại bình thường --- */
    w116.eval("showOcrConfirm('5678')");
    assert.ok($116('scanner-modal').classList.contains('confirming'), 'chờ xác nhận mã 4 số cũng vào trạng thái confirming');
    assert.strictEqual(w116.getComputedStyle($116('scanner-msg')).display, 'none', 'hộp thông báo ẩn khi chờ xác nhận mã 4 số');
    assert.ok(!$116('scanner-msg').textContent.includes('đúng mã mẫu thì bấm'), 'không còn ghi chú giải thích dài cho mã 4 số');
    w116.eval('confirmOcrCode(false)');
    assert.ok(!$116('scanner-modal').classList.contains('confirming'), 'trả lời xong thì hết confirming');

    /* --- Thứ tự: nhận A(010) → B(002) → C(007); hiển thị đúng thứ tự
       NHẬN (010, 002, 007), không sắp xếp theo mã --- */
    const scan116 = (c) => w116.eval('acceptScanCode(' + JSON.stringify(c) + ')');
    scan116('2611045010');
    scan116('2611045002');
    scan116('2611045007');
    assert.ok($116('scanner-count').textContent.includes('3'));
    $116('scanner-session').click();
    const rows116 = [...$116('session-list').children];
    assert.strictEqual(rows116.length, 3, 'màn hình phiên có đủ 3 mẫu');
    assert.ok(rows116[0].textContent.includes('2611045010'), 'nhận trước nhất ở TRÊN CÙNG');
    assert.ok(rows116[1].textContent.includes('2611045002'), 'nhận thứ hai ở giữa');
    assert.ok(rows116[2].textContent.includes('2611045007'), 'nhận sau cùng ở DƯỚI');
    assert.ok(rows116[0].textContent.includes('SP'), 'mỗi dòng có loại xét nghiệm');
    assert.ok(/\d{2}:\d{2}:\d{2}/.test(rows116[0].textContent), 'mỗi dòng có giờ nhận');
    assert.strictEqual($116('session-count').textContent, '3 mẫu', 'đầu màn hình phiên hiện tổng số mẫu');
    assert.ok($116('session-empty').classList.contains('hidden'), 'có mẫu thì ẩn dòng rỗng');

    /* --- Cập nhật trực tiếp: đang mở màn hình phiên mà nhận thêm mẫu --- */
    scan116('2611045009');
    assert.strictEqual($116('session-list').children.length, 4, 'nhận thêm khi đang mở thì danh sách cập nhật ngay');
    assert.ok($116('session-list').children[3].textContent.includes('2611045009'), 'mẫu mới nối vào cuối danh sách đang mở');
    assert.ok($116('scanner-count').textContent.includes('4'), 'dòng tóm tắt ở panel cũng cập nhật');

    /* Đóng bằng cách chạm nền mờ ngoài tấm */
    $116('session-modal').click();
    assert.ok($116('session-modal').classList.contains('hidden'), 'chạm nền mờ thì đóng màn hình phiên');
    w116.eval('closeScanner()');
    w116.close();
  });

  test('F35 (v71): chụp ảnh đọc mã trong màn hình quét + khối chữ ký in không tách trang', async () => {
  const dom12 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Ảnh', salt: 's12', pinHash: 'h12' }]), 'labentry.operator.v1': 'KTV Ảnh' }); } });
  const w12 = dom12.window;
  const d12 = w12.document;
  await new Promise((res) => { if (d12.readyState === 'complete') res(); else w12.addEventListener('load', res); });
  await new Promise((r) => setTimeout(r, 300));

  assert.ok(!d12.getElementById('btn-scan-photo') && !d12.getElementById('scan-photo-input'), 'v106: đã bỏ nút chụp ảnh kiểu cũ (mở camera máy) + ô chọn file theo yêu cầu của Minh');
  assert.ok(d12.getElementById('btn-scan-capture'), 'chỉ còn nút chụp trong app đọc mã');

  /* Gia lap bo doc ma + giai ma anh (trinh duyet that dung BarcodeDetector cua may) */
  const bc71 = todayCode('3010');
  w12.BarcodeDetector = class { async detect() { return [{ rawValue: bc71 }]; } };
  w12.createImageBitmap = async () => ({ width: 400, height: 300, close() {} });
  w12.eval("currentOperator = 'KTV Ảnh'");
  w12.eval("openScanner('today')");
  await w12.eval("(async () => { await scanPhotoFile(new File(['x'], 'a.jpg', { type: 'image/jpeg' })); })()");
  assert.ok(w12.eval("store.getAll().some((r) => r.testId === '" + bc71 + "')"), 'đọc được mã trong ảnh thì tiếp nhận mẫu như quét trực tiếp');
  assert.strictEqual(w12.eval('scannerState.count'), 1, 'phiên quét đếm mẫu nhận từ ảnh');

  w12.BarcodeDetector = class { async detect() { return []; } };
  await w12.eval("(async () => { await scanPhotoFile(new File(['x'], 'b.jpg', { type: 'image/jpeg' })); })()");
  assert.ok(d12.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã trong ảnh'), 'ảnh không có mã thì báo rõ, không nhận bừa');
  assert.strictEqual(w12.eval('store.getAll().length'), 1, 'không thêm mẫu khi không đọc được mã');

  delete w12.BarcodeDetector;
  await w12.eval("(async () => { await scanPhotoFile(new File(['x'], 'c.jpg', { type: 'image/jpeg' })); })()");
  assert.ok(d12.getElementById('scanner-msg').textContent.includes('Chưa đọc được mã trong ảnh'), 'thiếu BarcodeDetector: v102 tự lùi sang OCR đọc chữ in trên nhãn, không đọc được thì báo như thường — không còn từ chối kiểu cũ');
  assert.strictEqual(w12.eval('store.getAll().length'), 1, 'vẫn không thêm mẫu khi không đọc được mã');

  /* v71: khối chữ ký không được tách đôi qua trang khi in */
  const printCss = fs.readFileSync(path.join(__dirname, '..', 'print.css'), 'utf8');
  assert.ok(printCss.includes('.sh-sigs') && printCss.includes('break-inside: avoid'), 'print.css giữ nguyên khối chữ ký khi ngắt trang');
});

test('v97: camera quét tự mở lại sau khi chụp ảnh đọc mã + tự hồi phục khi luồng bị cắt', async () => {
  const dom97 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Quét', salt: 's97', pinHash: 'h97' }]), 'labentry.operator.v1': 'KTV Quét' }); } });
  const w97 = dom97.window;
  const d97 = w97.document;
  await new Promise((res) => { if (d97.readyState === 'complete') res(); else w97.addEventListener('load', res); });
  await new Promise((r) => setTimeout(r, 300));

  /* Giả lập camera: mỗi lần getUserMedia là một luồng mới có track riêng */
  w97.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  w97.HTMLMediaElement.prototype.pause = function () {};
  const video97 = d97.getElementById('scanner-video');
  let so97 = null;
  Object.defineProperty(video97, 'srcObject', { configurable: true, get() { return so97; }, set(v) { so97 = v; } });
  let gumCalls = 0;
  const tracks97 = [];
  const streams97 = [];
  const gum = async () => {
    gumCalls++;
    const tr = { readyState: 'live', stopped: false, stop() { this.readyState = 'ended'; this.stopped = true; } };
    const st = { getTracks: () => [tr], getVideoTracks: () => [tr] };
    tracks97.push(tr); streams97.push(st);
    return st;
  };
  try { Object.defineProperty(w97.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } }); }
  catch (e) { w97.navigator.mediaDevices = { getUserMedia: gum }; }
  let detectResult = [];
  w97.BarcodeDetector = class { async detect() { return detectResult; } };
  w97.createImageBitmap = async () => ({ width: 400, height: 300, close() {} });

  w97.eval("currentOperator = 'KTV Quét'");
  w97.eval("openScanner('today')");
  await new Promise((r) => setTimeout(r, 250));
  assert.strictEqual(gumCalls, 1, 'mở màn hình quét là mở camera');
  assert.strictEqual(w97.eval('scanStream'), streams97[0], 'luồng đầu tiên đang chạy');

  /* Chụp ảnh đọc mã thành công -> camera trực tiếp PHẢI được mở lại bằng luồng mới */
  const bc97 = todayCode('3011');
  detectResult = [{ rawValue: bc97 }];
  await w97.eval("(async () => { await scanPhotoFile(new File(['x'], 'a.jpg', { type: 'image/jpeg' })); })()");
  detectResult = [];
  assert.ok(w97.eval("store.getAll().some((r) => r.testId === '" + bc97 + "')"), 'ảnh đọc được mã thì nhận mẫu');
  assert.strictEqual(gumCalls, 2, 'xử lý ảnh xong là mở lại camera (luồng mới)');
  assert.ok(tracks97[0].stopped, 'luồng cũ bị dừng hẳn, không còn khung hình chết');
  assert.strictEqual(w97.eval('scanStream'), streams97[1], 'luồng hiện tại là luồng mới sau khi chụp ảnh');
  assert.ok(d97.getElementById('scanner-msg').textContent.includes('Đã nhận mẫu'), 'thông báo nhận mẫu không bị thông báo mở camera đè mất');

  /* Hệ điều hành cắt luồng giữa chừng (track ended) -> vòng quét tự mở lại */
  tracks97[1].readyState = 'ended';
  await new Promise((r) => setTimeout(r, 1100));
  assert.strictEqual(gumCalls, 3, 'track bị cắt thì camera tự mở lại');
  assert.strictEqual(w97.eval('scanStream'), streams97[2], 'luồng hồi phục là luồng mới');
  assert.strictEqual(tracks97[2].readyState, 'live', 'luồng hồi phục đang sống');

  /* Đóng màn hình quét: dừng hẳn, xóa khung hình */
  w97.eval('closeScanner()');
  assert.ok(tracks97[2].stopped, 'đóng quét là dừng camera');
  assert.strictEqual(w97.eval('scanStream'), null, 'đóng quét thì không còn luồng');
  assert.strictEqual(video97.srcObject, null, 'đóng quét thì khung hình bị xóa trắng');
  w97.close();
});

test('F34 (v67): chữ ký KTV — lưu trong hồ sơ KTV, đi theo sao lưu, gắn vào ô ký của bản in', async () => {
    const dom11 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Ký', salt: 's11', pinHash: 'h11' }]), 'labentry.operator.v1': 'KTV Ký' }); } });
    const w11 = dom11.window;
    await new Promise((res) => { if (w11.document.readyState === 'complete') res(); else w11.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const d11 = w11.document;
    const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    /* Hồ sơ cũ (chưa có trường sig) -> normalize cho sig rỗng; hàng KTV có nút + nhãn */
    assert.strictEqual(w11.eval("staffList.find((x) => x.name === 'KTV Ký').sig"), '', 'KTV cũ chưa có chữ ký thì sig rỗng');
    w11.eval('renderStaffList()');
    assert.ok(d11.querySelector('[data-staff-sig="KTV Ký"]'), 'danh sách KTV có nút Chữ ký');
    assert.ok(d11.getElementById('staff-list').textContent.includes('chưa ký'), 'nhãn chưa có chữ ký');

    /* Đặt chữ ký -> persist + nạp lại vẫn còn */
    w11.eval("staffList.find((x) => x.name === 'KTV Ký').sig = '" + SIG + "'; persistStaff();");
    assert.strictEqual(JSON.parse(w11.localStorage.getItem('labentry.staff.v1'))[0].sig, SIG, 'chữ ký lưu trong labentry.staff.v1');
    w11.eval('loadStaff()');
    assert.strictEqual(w11.eval('staffList[0].sig'), SIG, 'nạp lại hồ sơ vẫn giữ chữ ký');
    w11.eval('renderStaffList()');
    assert.ok(d11.getElementById('staff-list').textContent.includes('✍️ đã ký'), 'nhãn có chữ ký sau khi đặt');

    /* normalizePrintSettings: ô ký cũ không có staff -> rỗng, giữ nguyên tên */
    const legacy = w11.eval("normalizePrintSettings({ sigs: [{ on: true, title: 'A', name: 'B' }, { on: false, title: '', name: '' }, { on: false, title: '', name: '' }] })");
    assert.strictEqual(legacy.sigs[0].staff, '', 'ô ký cũ không có staff -> rỗng');
    assert.strictEqual(legacy.sigs[0].name, 'B', 'tên ô ký cũ được giữ');

    /* Render phiếu: gắn KTV có chữ ký -> in ảnh; không gắn / KTV chưa ký -> không ảnh */
    const html1 = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Người phát hành', name: 'KTV Ký', staff: 'KTV Ký' }; return renderSheet(s, [], {}); })()");
    assert.ok(html1.includes('sh-sig-img') && html1.includes(SIG), 'ô ký gắn KTV có chữ ký thì in ảnh chữ ký');
    const html2 = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Người phát hành', name: 'KTV Ký', staff: '' }; return renderSheet(s, [], {}); })()");
    assert.ok(!html2.includes('sh-sig-img'), 'ô ký không gắn KTV thì không có ảnh');
    w11.eval("staffList.find((x) => x.name === 'KTV Ký').sig = '';");
    const html3 = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Người phát hành', name: 'KTV Ký', staff: 'KTV Ký' }; return renderSheet(s, [], {}); })()");
    assert.ok(!html3.includes('sh-sig-img'), 'gắn KTV nhưng KTV chưa có chữ ký thì không có ảnh');
    w11.eval("staffList.find((x) => x.name === 'KTV Ký').sig = '" + SIG + "';");

    /* Ô chọn KTV ở cấu hình in: liệt kê KTV; chọn thì lưu staff + tự điền họ tên */
    w11.eval('fillPrintCfgControls()');
    const selStaff = d11.getElementById('pcfg-sig1-staff');
    assert.ok(selStaff && [...selStaff.options].some((o) => o.value === 'KTV Ký'), 'ô chọn chữ ký liệt kê KTV');
    selStaff.value = 'KTV Ký';
    selStaff.dispatchEvent(new w11.Event('change'));
    assert.strictEqual(w11.eval('printSettings.sigs[0].staff'), 'KTV Ký', 'chọn KTV thì lưu staff vào ô ký');
    assert.strictEqual(d11.getElementById('pcfg-sig1-name').value, 'KTV Ký', 'chọn KTV thì tự điền họ tên vào ô ký');

    /* v69: vị trí RIÊNG cho từng ô ký (thay ô chọn toàn cục của v68) */
    assert.strictEqual(w11.eval("normalizePrintSettings({}).sigs[0].align"), 'center', 'ô ký cũ không có align -> mặc định giữa');
    assert.strictEqual(w11.eval("normalizePrintSettings({ sigsAlign: 'left' }).sigs[1].align"), 'left', 'bố cục v68 (sigsAlign toàn cục) được di trú sang align từng ô');
    assert.strictEqual(w11.eval("normalizePrintSettings({ sigs: [{ on: true, title: '', name: '', staff: '', align: 'right' }, { on: false, title: '', name: '' }, { on: false, title: '', name: '' }] }).sigs[0].align"), 'right', 'align riêng của ô được giữ');
    const htmlMix = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Trưởng khoa', name: 'BS Trưởng', staff: '', align: 'left' }; s.sigs[1] = { on: true, title: 'Người phát hành', name: 'KTV Ký', staff: 'KTV Ký', align: 'right' }; return renderSheet(s, [], {}); })()");
    assert.ok(htmlMix.indexOf('sh-sig-group g-left') > -1 && htmlMix.indexOf('sh-sig-group g-left') < htmlMix.indexOf('Trưởng khoa') && htmlMix.indexOf('Trưởng khoa') < htmlMix.indexOf('sh-sig-group g-center'), 'ô Trưởng khoa nằm trong vùng trái');
    assert.ok(htmlMix.indexOf('sh-sig-group g-right') < htmlMix.indexOf('Người phát hành'), 'ô KTV nằm trong vùng phải');
    assert.ok(htmlMix.includes('sh-sig-img'), 'ô KTV có chữ ký vẫn in ảnh khi canh phải');
    /* v70: đúng thứ tự lỗi của Minh — ô Phải khai báo TRƯỚC ô Trái vẫn vào đúng vùng */
    const htmlRev = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Người phát hành', name: 'KTV Ký', staff: 'KTV Ký', align: 'right' }; s.sigs[1] = { on: true, title: 'Trưởng khoa', name: 'BS Trưởng', staff: '', align: 'left' }; return renderSheet(s, [], {}); })()");
    assert.ok(htmlRev.indexOf('sh-sig-group g-left') < htmlRev.indexOf('Trưởng khoa') && htmlRev.indexOf('Trưởng khoa') < htmlRev.indexOf('sh-sig-group g-center'), 'khai báo ngược: Trưởng khoa vẫn vào vùng trái');
    assert.ok(htmlRev.indexOf('sh-sig-group g-right') < htmlRev.indexOf('Người phát hành'), 'khai báo ngược: ô phát hành vẫn vào vùng phải');
    const htmlC = w11.eval("(function () { const s = defaultPrintSettings(); s.sigs[0] = { on: true, title: 'Người lập bảng', name: 'KTV Ký', staff: 'KTV Ký' }; return renderSheet(s, [], {}); })()");
    assert.ok(htmlC.indexOf('sh-sig-group g-center') < htmlC.indexOf('Người lập bảng') && htmlC.indexOf('Người lập bảng') < htmlC.indexOf('sh-sig-group g-right'), 'ô không đặt vị trí thì vào vùng giữa');
    w11.eval('fillPrintCfgControls()');
    const alignSelT = d11.getElementById('pcfg-sig1-align');
    assert.ok(alignSelT && alignSelT.options.length === 3, 'mỗi ô ký có ô chọn vị trí riêng 3 mức');
    assert.ok(!d11.getElementById('pcfg-sigs-align'), 'ô chọn vị trí toàn cục của v68 đã bỏ');
    alignSelT.value = 'left';
    alignSelT.dispatchEvent(new w11.Event('change'));
    assert.strictEqual(w11.eval('printSettings.sigs[0].align'), 'left', 'chọn Trái cho ô 1 thì lưu align riêng của ô 1');
    assert.strictEqual(w11.eval('printSettings.sigs[1].align'), 'center', 'ô 2 không bị ảnh hưởng');

    /* Chữ ký đi theo file sao lưu (nằm trong hồ sơ KTV) */
    const bk = JSON.stringify(w11.eval("(function () { const o = JSON.parse(store.exportBackup()); o.staff = staffList.slice(); return o; })()"));
    assert.ok(bk.includes(SIG), 'file sao lưu mang theo ảnh chữ ký trong hồ sơ KTV');
    w11.close();
  });

  test('F37 (v73): mẫu hẹn lại — đánh dấu lý do, rời mọi hàng chờ, trang riêng + bàn giao riêng, linh vật chỉ báo 1 lần đầu ngày', async () => {
    const dom13 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Hẹn', salt: 's13', pinHash: 'h13' }]), 'labentry.operator.v1': 'KTV Hẹn' }); } });
    const w13 = dom13.window;
    const d13 = w13.document;
    await new Promise((res) => { if (d13.readyState === 'complete') res(); else w13.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const state = () => w13.eval('computeMascotState(Date.now()).state');
    const upd = () => w13.eval('updateMascot()');
    const bubble = d13.getElementById('mascot-bubble'), badge = d13.getElementById('mascot-badge');

    /* A: có kết quả 61 phút chưa phát hành. B: chưa kết quả, hẹn giờ đã quá.
       Chưa hẹn lại thì linh vật nhắc việc như thường (quá giờ thắng). */
    const uidA = w13.eval("store.add({ testId: 'XN-HEN-A', typeId: 'sp', results: { kySinhTrung: 'Âm tính' } }, new Date(Date.now() - 61 * 60000)).record.uid");
    const uidB = w13.eval("store.add({ testId: 'XN-HEN-B', typeId: 'mau-an', results: {} }).record.uid");
    w13.eval("store.update('" + uidB + "', { timerEndsAt: new Date(Date.now() - 60000).toISOString() })");
    upd();
    assert.strictEqual(state(), 'overdue', 'trước khi hẹn lại: mẫu quá giờ hẹn bị nhắc');
    assert.strictEqual(w13.eval('dueTimerRecords().length'), 1, 'trước khi hẹn lại: B nằm trong danh sách báo động');

    /* Hẹn lại A qua hộp thoại mở từ trang Xem: lý do "mẫu không đạt" + ghi chú */
    w13.eval("openSummary('" + uidA + "')");
    assert.ok(!d13.getElementById('btn-summary-defer').classList.contains('hidden'), 'trang Xem có nút Hẹn lại');
    d13.getElementById('btn-summary-defer').click();
    assert.ok(!d13.getElementById('defer-modal').classList.contains('hidden'), 'bấm Hẹn lại mở hộp thoại chọn lý do');
    d13.querySelector('input[name="defer-reason"][value="khong-dat"]').checked = true;
    d13.getElementById('defer-note').value = 'Lấy lại sáng mai';
    d13.getElementById('btn-defer-save').click();
    const recA = JSON.parse(w13.eval("JSON.stringify(store.getByUid('" + uidA + "'))"));
    assert.strictEqual(recA.deferReason, 'khong-dat', 'lý do hẹn được lưu');
    assert.strictEqual(recA.deferNote, 'Lấy lại sáng mai', 'ghi chú hẹn được lưu');
    assert.ok(recA.deferAt, 'có giờ đánh dấu hẹn');

    /* v74: 4 nút chức năng của tab Quản lý nằm gọn trong một lưới;
       v88: thêm nút Đồng bộ LAN vào CÙNG lưới thành 5 nút;
       v89 (Cách 2 Minh chọn): lưới còn 3 nút dùng hằng ngày (Nhập lô,
       Hẹn lại, ⋯ Thêm); Nhật ký / Bàn giao / Đồng bộ chuyển vào bảng
       ⋯ Thêm (#more-modal); đoạn giới thiệu trang Mẫu hẹn lại rút ngắn */
    const ma = d13.querySelector('.manage-actions');
    assert.ok(ma && ma.querySelectorAll('button').length === 4, 'lưới Quản lý có 4 nút: Nhập lô, Hẹn lại, Từ chối (v117), Thêm');
    assert.ok(ma && ma.querySelector('#btn-batch') && ma.querySelector('#btn-deferred') && ma.querySelector('#btn-rejected') && ma.querySelector('#btn-more'), 'lưới gồm Nhập lô + Hẹn lại + Từ chối + Thêm');
    const mm = d13.querySelector('#more-modal');
    assert.ok(mm && mm.querySelector('#btn-audit') && mm.querySelector('#btn-handover') && mm.querySelector('#btn-sync'), 'bảng Thêm chứa Nhật ký, Bàn giao ca, Đồng bộ LAN');
    d13.getElementById('btn-more').click();
    assert.ok(!mm.classList.contains('hidden'), 'bấm ⋯ Thêm mở bảng chức năng khác');
    d13.getElementById('btn-more-close').click();
    assert.ok(mm.classList.contains('hidden'), 'nút Đóng đóng bảng Thêm');
    const intro = d13.querySelector('#view-deferred .types-note');
    assert.ok(intro && intro.textContent.trim().length <= 160, 'giới thiệu trang Mẫu hẹn lại ngắn gọn, không dài dòng');

    /* Hẹn lại B (hụt mẫu) bằng nút ⏸ NGAY TRÊN DÒNG mẫu ở panel Quản lý
       (v74 — trước đây nút chỉ nằm trong trang Xem, mà mẫu chưa có kết quả
       không có nút Xem nên không tìm thấy); hẹn xong đồng hồ bị tắt */
    w13.eval("switchView('manage')");
    const rowDeferBtn = d13.querySelector('#list-noresult [data-action="defer"][data-uid="' + uidB + '"]');
    assert.ok(rowDeferBtn, 'dòng mẫu chưa kết quả có nút Hẹn lại riêng');
    rowDeferBtn.click();
    assert.ok(!d13.getElementById('defer-modal').classList.contains('hidden'), 'bấm nút Hẹn lại trên dòng mẫu mở hộp thoại lý do');
    d13.querySelector('input[name="defer-reason"][value="hut-mau"]').checked = true;
    d13.getElementById('defer-note').value = '';
    d13.getElementById('btn-defer-save').click();
    const recB = JSON.parse(w13.eval("JSON.stringify(store.getByUid('" + uidB + "'))"));
    assert.strictEqual(recB.deferReason, 'hut-mau');
    assert.strictEqual(recB.timerEndsAt, null, 'hẹn lại thì tắt đồng hồ đếm ngược');
    assert.strictEqual(w13.eval('dueTimerRecords().length'), 0, 'mẫu hẹn lại không còn trong danh sách báo động');

    /* Cả hai rời hàng chờ: linh vật chuyển sang báo cáo hẹn lại đầu ngày */
    upd();
    assert.strictEqual(state(), 'deferred', 'mẫu hẹn lại không tính quá giờ/chưa phát hành — linh vật chỉ còn báo cáo hẹn lại');
    assert.strictEqual(badge.textContent, '2', 'huy hiệu = số mẫu hẹn lại');
    assert.ok(bubble.textContent.includes('XN-HEN-A') && bubble.textContent.includes('mẫu không đạt'), 'báo cáo nêu ID + lý do. Thực tế: ' + bubble.textContent);
    assert.ok(bubble.textContent.includes('XN-HEN-B') && bubble.textContent.includes('hụt mẫu'), 'báo cáo nêu mẫu hụt');
    assert.ok(bubble.textContent.includes('nhận '), 'báo cáo nêu ngày tiếp nhận');
    assert.ok(!bubble.classList.contains('hidden'), 'đầu ngày: bong bóng báo cáo hiện');
    assert.strictEqual(w13.eval('appMeta.deferDay === todayKey()'), true, 'cờ đã-báo-hôm-nay được ghi');

    /* v75 (Minh chốt): báo xong 1 lần thì linh vật QUAY VỀ tư thế bình
       thường "hết mẫu" và KHÔNG còn huy hiệu đỏ đếm số mẫu trên đầu */
    w13.eval('mascotDeferredHoldUntil = Date.now() - 1; updateMascot();');
    assert.strictEqual(d13.getElementById('mascot').dataset.state, 'calm', 'báo cáo xong -> linh vật về tư thế bình thường');
    assert.strictEqual(badge.textContent, '', 'không còn số đếm mẫu trên đầu linh vật');
    assert.ok(badge.classList.contains('hidden'), 'huy hiệu ẩn hẳn sau báo cáo');
    assert.ok(bubble.classList.contains('hidden'), 'không bật thêm bong bóng nối tiếp sau báo cáo');
    assert.strictEqual(state(), 'deferred', 'dữ liệu hẹn lại vẫn còn — chỉ cách hiển thị đổi (compute vẫn trả deferred)');
    w13.eval('updateMascot();');
    assert.strictEqual(d13.getElementById('mascot').dataset.state, 'calm', 'các nhịp sau vẫn bình thường, không báo lại trong ngày');

    /* Hàng chờ sạch: panel Quản lý, danh sách Hôm nay, bàn giao ca chính */
    w13.eval('renderManage()');
    assert.ok(!d13.getElementById('list-pending').textContent.includes('XN-HEN-A'), 'A không còn ở panel Chờ phát hành');
    assert.ok(!d13.getElementById('list-noresult').textContent.includes('XN-HEN-B'), 'B không còn ở panel Chưa kết quả');
    assert.strictEqual(d13.getElementById('count-deferred').textContent, '2', 'nút Mẫu hẹn lại hiện số đếm 2');
    w13.eval('renderToday()');
    assert.ok(!d13.getElementById('list-today').textContent.includes('XN-HEN-A'), 'A không còn ở danh sách Hôm nay');
    assert.strictEqual(w13.eval('handoverRecords().noresult.length + handoverRecords().pending.length'), 0, 'bàn giao ca chính không lẫn mẫu hẹn lại');

    /* C: mẫu hẹn lại từ hôm qua (lý do khác) */
    const uidC = w13.eval("store.add({ testId: 'XN-HEN-C', typeId: 'cao-tim-nam', results: {} }, new Date(Date.now() - 26 * 3600000)).record.uid");
    w13.eval("store.update('" + uidC + "', { deferReason: 'khac', deferNote: 'BN về quê', deferAt: new Date().toISOString() })");

    /* Trang riêng: lọc ngày + bàn giao chọn lọc */
    w13.eval("switchView('deferred')");
    assert.ok(d13.getElementById('deferred-list').textContent.includes('XN-HEN-C'), 'lọc Tất cả thấy mẫu hôm qua');
    assert.ok(d13.getElementById('deferred-text').value.includes('BÀN GIAO MẪU HẸN LẠI'), 'nội dung bàn giao có tiêu đề riêng');
    assert.ok(d13.getElementById('deferred-text').value.includes('Số mẫu bàn giao: 3'), 'chưa chọn mẫu nào -> bàn giao tất cả đang hiển thị');
    d13.querySelector('[data-defer-filter="past"]').click();
    assert.ok(!d13.getElementById('deferred-list').textContent.includes('XN-HEN-A'), 'lọc Ngày trước không thấy mẫu hôm nay');
    assert.ok(d13.getElementById('deferred-list').textContent.includes('XN-HEN-C'), 'lọc Ngày trước thấy mẫu hôm qua');
    d13.querySelector('[data-defer-filter="today"]').click();
    assert.ok(d13.getElementById('deferred-list').textContent.includes('XN-HEN-A'), 'lọc Hôm nay thấy mẫu hôm nay');
    assert.ok(!d13.getElementById('deferred-list').textContent.includes('XN-HEN-C'), 'lọc Hôm nay không thấy mẫu hôm qua');
    d13.querySelector('[data-defer-filter="all"]').click();
    const cbC = d13.querySelector('input[data-defsel="' + uidC + '"]');
    assert.ok(cbC, 'mỗi dòng có ô tích chọn bàn giao');
    cbC.click();
    assert.ok(d13.getElementById('deferred-text').value.includes('Số mẫu bàn giao: 1'), 'tích chọn 1 mẫu -> bàn giao chỉ mẫu đó');
    assert.ok(d13.getElementById('deferred-text').value.includes('XN-HEN-C') && !d13.getElementById('deferred-text').value.includes('XN-HEN-A'), 'nội dung bàn giao khớp lựa chọn');

    /* In bàn giao hẹn lại ra đúng tờ riêng, có cột lý do */
    w13.eval('printDeferredHandover()');
    const paHtml = d13.getElementById('print-area').innerHTML;
    assert.ok(paHtml.includes('DANH SÁCH BÀN GIAO MẪU HẸN LẠI') && paHtml.includes('Lý do khác') && paHtml.includes('XN-HEN-C'), 'tờ in bàn giao hẹn lại đúng mẫu đã chọn + lý do');

    /* Bỏ hẹn ngay tại trang riêng: A quay lại panel Chờ phát hành */
    d13.querySelector('[data-daction="undefer"][data-uid="' + uidA + '"]').click();
    assert.strictEqual(JSON.parse(w13.eval("JSON.stringify(store.getByUid('" + uidA + "'))")).deferReason, '', 'bỏ hẹn xóa dấu hẹn');
    assert.ok(!d13.getElementById('deferred-list').textContent.includes('XN-HEN-A'), 'danh sách hẹn lại cập nhật tại chỗ sau khi bỏ hẹn');
    w13.eval('renderManage()');
    assert.ok(d13.getElementById('list-pending').textContent.includes('XN-HEN-A'), 'A quay lại panel Chờ phát hành');
    upd();
    assert.strictEqual(state(), 'unreleased', 'A lại bị nhắc chưa phát hành quá 60 phút như thường');

    /* Phát hành mẫu đang hẹn = tự bỏ hẹn */
    w13.eval("store.update('" + uidA + "', { deferReason: 'hut-mau', deferAt: new Date().toISOString() })");
    w13.eval("openSummary('" + uidA + "')");
    assert.ok(d13.getElementById('sum-defer').textContent.includes('Hụt mẫu'), 'trang Xem hiện khối lý do hẹn');
    d13.getElementById('btn-summary-release').click();
    const recA2 = JSON.parse(w13.eval("JSON.stringify(store.getByUid('" + uidA + "'))"));
    assert.ok(recA2.releaseAt, 'đã phát hành');
    assert.strictEqual(recA2.deferReason, '', 'phát hành tự bỏ hẹn lại');

    /* Nhật ký có ghi hành động hẹn/bỏ hẹn */
    assert.ok(w13.eval("auditLog.some((e) => e.action === 'defer')"), 'nhật ký ghi hành động hẹn lại');
    assert.ok(w13.eval("auditLog.some((e) => e.action === 'undefer')"), 'nhật ký ghi hành động bỏ hẹn');
    w13.close();
  });

  test('F38 (v76): giờ lưu kết quả + phiếu Sổ theo dõi dạng BM04 (mỗi chỉ số một dòng, 3 giai đoạn, cột kiểm tra trống) + xuất/nhập file mẫu bố cục chỉ chứa cài đặt', async () => {
    const dom14 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Sổ', salt: 's14', pinHash: 'h14' }]), 'labentry.operator.v1': 'KTV Sổ' }); } });
    const w14 = dom14.window;
    const d14 = w14.document;
    await new Promise((res) => { if (d14.readyState === 'complete') res(); else w14.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    /* Mẫu 1: soi tươi 9 chỉ số (khối 9 dòng), có kết quả, đã phát hành,
       giờ lưu kết quả và giờ phát hành đặt cố định để kiểm tra in giờ. */
    const uid1 = w14.eval("store.add({ testId: 'SO-001', typeId: 'soi-tuoi-huyet-trang', results: { bachCau: '2+', hongCau: '0' }, performer: 'KTV Sổ', receiver: 'KTV Sổ' }, new Date('2026-11-11T07:50:00.000+07:00')).record.uid");
    w14.eval("store.update('" + uid1 + "', { resultAt: '2026-11-11T08:15:00.000+07:00', releaseAt: '2026-11-11T09:20:00.000+07:00', releaser: 'KTV Sổ' })");
    /* Mẫu 2: cạo tìm nấm 1 chỉ số, chưa phát hành. GIM ngày tạo cùng 11/11
       như mẫu 1 — trước đây để "hôm nay" nên test chỉ đúng khi chạy đúng
       ngày 11/11 (lộ ra ngày 12/11 khi sổ tách 2 ngày -> 6 cột NV kiểm tra). */
    w14.eval("store.add({ testId: 'SO-002', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, performer: 'KTV Sổ' }, new Date('2026-11-11T08:05:00.000+07:00'))");

    const countBefore = w14.eval('store.getAll().length');
    const html = w14.eval("(function(){ printSettings = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', org: 'TRUNG TÂM XÉT NGHIỆM MẪU', dept: 'Khoa Xét nghiệm', title: 'Sổ theo dõi kết quả xét nghiệm thủ công', section: 'soi', formCode: 'BM04-QLCL/QTSXN-01/01.23' })); return renderSheet(printSettings, store.getAll(), {}); })()");
    assert.ok(html.includes('sheet ledger'), 'kiểu phiếu ledger dựng tờ sổ');
    assert.ok(html.includes('BM04-QLCL/QTSXN-01/01.23'), 'in mã biểu mẫu góc phải');
    assert.ok(html.includes('BỘ PHẬN: soi'), 'dòng Bộ phận có tên bộ phận');
    assert.ok(html.includes('NGÀY: '), 'dòng NGÀY theo ngày nhận mẫu');
    for (const g of ['Thực hiện XN', 'Đọc kết quả', 'Nhập kết quả']) assert.ok(html.includes(g), 'có nhóm giai đoạn ' + g);
    assert.strictEqual((html.match(/NV kiểm tra/g) || []).length, 3, 'đủ 3 cột NV kiểm tra (để trống ghi tay)');
    assert.ok(html.includes('rowspan="9"'), 'khối soi tươi gộp dọc 9 dòng (mỗi chỉ số một dòng)');
    assert.ok(html.includes('<b>Bạch cầu</b> 2+'), 'dòng chỉ số Bạch cầu kèm giá trị');
    assert.ok(html.includes('<b>Hồng cầu</b> 0'), 'chỉ số chip đã chọn in đúng mức đã chọn');
    assert.ok(html.includes('<b>Nấm</b> Âm tính'), 'chỉ số chip chưa chọn in "Âm tính"');
    assert.strictEqual((html.match(/07:50/g) || []).length, 1, 'giờ THỰC HIỆN = giờ nhập đầu vào/nhận mẫu createdAt (v81, Minh chốt)');
    assert.strictEqual((html.match(/08:15/g) || []).length, 1, 'giờ ĐỌC kết quả = giờ lưu kết quả resultAt (v80/v81)');
    assert.ok(html.includes('09:20'), 'giờ nhập = giờ phát hành');
    assert.ok((html.match(/KTV Sổ/g) || []).length >= 3, 'NV thực hiện/đọc/nhập lấy từ dấu KTV');
    assert.strictEqual(w14.eval('store.getAll().length'), countBefore, 'việc dựng phiếu không đổi dữ liệu');

    /* v83: sổ phải tôn trọng tùy chọn người dùng như phiếu Danh sách —
       phân nhóm theo loại, kẻ sọc, ghi chú chân trang, in ngày giờ */
    const htmlG = w14.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', groupBy: 'type', zebra: true, footnote: 'Chân trang kiểm chứng', printDate: true })); return renderSheet(st, store.getAll(), {}); })()");
    assert.strictEqual((htmlG.match(/sh-group/g) || []).length, 2, 'sổ phân nhóm theo loại: đủ 2 dòng tiêu đề nhóm cho 2 loại');
    assert.ok(htmlG.indexOf('Soi tươi huyết trắng') < htmlG.indexOf('Cạo tìm nấm'), 'các nhóm xếp theo thứ tự xuất hiện đầu tiên trong ngày');
    assert.ok(htmlG.includes('class="alt"'), 'sổ kẻ sọc theo khối mẫu khi bật zebra');
    assert.ok(htmlG.includes('Chân trang kiểm chứng'), 'sổ in ghi chú chân trang khi có');
    assert.ok(htmlG.includes('In lúc:'), 'sổ in ngày giờ in khi bật printDate');

    /* Xuất file mẫu: chỉ chứa cài đặt in; nhập mẫu đổi bố cục, KHÔNG đụng bản ghi */
    const exported = JSON.parse(w14.eval('JSON.stringify(exportPrintLayout())'));
    assert.strictEqual(exported.kind, 'labentry-print-layout', 'file mẫu đúng loại labentry-print-layout');
    assert.ok(!('records' in exported), 'file mẫu không chứa dữ liệu mẫu');
    assert.strictEqual(exported.settings.style, 'ledger');
    const mod = JSON.stringify({ app: 'LabEntry', kind: 'labentry-print-layout', version: 1, settings: Object.assign({}, exported.settings, { title: 'Sổ mẫu nhập từ file' }) });
    assert.strictEqual(w14.eval('importPrintLayout(' + JSON.stringify(mod) + ')'), true, 'nhập file mẫu hợp lệ thành công');
    assert.strictEqual(w14.eval('printSettings.title'), 'Sổ mẫu nhập từ file', 'bố cục được áp dụng từ file');
    assert.strictEqual(w14.eval('store.getAll().length'), countBefore, 'nhập mẫu KHÔNG đụng tới bản ghi');
    assert.strictEqual(w14.eval("importPrintLayout('{\"app\":\"LabEntry\",\"kind\":\"labentry-backup\",\"records\":[]}')"), false, 'file sao lưu dữ liệu bị từ chối ở đường nhập mẫu');
    assert.strictEqual(w14.eval("importPrintLayout('không phải json')"), false, 'file rác bị từ chối');

    /* v78: trang Xem hiện dòng "Có kết quả" (giờ lưu kết quả) giữa Nhận mẫu và Phát hành */
    w14.eval("openSummary('" + uid1 + "')");
    assert.ok(d14.getElementById('sum-result').textContent.includes('08:15'), 'trang Xem hiện giờ có kết quả của mẫu');
    w14.eval("store.update('" + uid1 + "', { resultAt: null })");
    w14.eval("openSummary('" + uid1 + "')");
    assert.strictEqual(d14.getElementById('sum-result').textContent, '—', 'mẫu có kết quả nhưng chưa có dấu giờ (nhập trước v76) -> hiện —');
    const uidNoRes = w14.eval("store.add({ testId: 'SO-003', typeId: 'mau-an', results: {} }).record.uid");
    w14.eval("openSummary('" + uidNoRes + "')");
    assert.strictEqual(d14.getElementById('sum-result').textContent, 'Chưa có kết quả', 'mẫu chưa có kết quả -> ghi rõ chưa có');
    w14.close();
  });

  test('F38b (v77): cột in "Ngày giờ có kết quả" + đầu sổ canh giữa theo tùy chọn + nhập mẫu đồng bộ toàn bộ tùy chọn bên dưới (cột, chữ ký)', async () => {
    const dom15 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, { 'labentry.staff.v1': JSON.stringify([{ name: 'KTV Sổ 2', salt: 's15', pinHash: 'h15' }]), 'labentry.operator.v1': 'KTV Sổ 2' }); } });
    const w15 = dom15.window;
    const d15 = w15.document;
    await new Promise((res) => { if (d15.readyState === 'complete') res(); else w15.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));

    const uid = w15.eval("store.add({ testId: 'SO-101', typeId: 'sp', results: { hongCau: '1+' }, performer: 'KTV Sổ 2' }).record.uid");
    w15.eval("store.update('" + uid + "', { resultAt: '2026-11-11T08:15:00.000+07:00' })");

    /* Cột "Ngày giờ có kết quả" trên phiếu Danh sách */
    assert.ok(w15.eval("PRINT_COLUMNS.some((c) => c.id === 'result')"), 'danh sách cột có cột result (ngày giờ có kết quả)');
    const listHtml = w15.eval("(function(){ printSettings = normalizePrintSettings(Object.assign({}, printSettings, { style: 'list', columns: printSettings.columns.map((c) => Object.assign({}, c, { visible: ['stt', 'testId', 'result'].indexOf(c.id) >= 0 })) })); return renderSheet(printSettings, store.getAll(), {}); })()");
    assert.ok(listHtml.includes('Ngày giờ có kết quả'), 'tiêu đề cột hiện trên phiếu danh sách');
    assert.ok(listHtml.includes('08:15'), 'giá trị giờ lưu kết quả được in');

    /* Đầu sổ: hai tùy chọn canh giữa */
    const ledHtml = w15.eval("(function(){ printSettings = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', centerDept: true, metaCenter: true })); return renderSheet(printSettings, store.getAll(), {}); })()");
    assert.ok(ledHtml.includes('lg-dept lg-c'), 'bật centerDept -> dòng Khoa canh giữa theo dòng Đơn vị');
    assert.ok(ledHtml.includes('lg-meta center'), 'bật metaCenter -> dòng Bộ phận/Ngày gom giữa');
    const ledHtml2 = w15.eval("(function(){ printSettings = normalizePrintSettings(Object.assign({}, printSettings, { centerDept: false, metaCenter: false })); return renderSheet(printSettings, store.getAll(), {}); })()");
    assert.ok(!ledHtml2.includes('lg-dept lg-c') && !ledHtml2.includes('lg-meta center'), 'tắt tùy chọn -> đầu sổ về dạng trái/phải như cũ');

    /* v100: đầu sổ áp dụng nốt logo + dòng liên hệ + khối tài liệu + gạch phân cách + bố cục đầu trang */
    const topHtml = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', logo: 'data:image/png;base64,iVBORw0KGgo=', logoSize: 'm', address: '123 Đường Mẫu', phone: '0900 000 000', divider: true, rightZone: 'doc', docRows: [{ on: true, label: 'Mã số', value: 'DOC-V100' }] })); return renderSheet(st, store.getAll(), {}); })()");
    assert.ok(topHtml.includes('class="sh-logo sz-m"'), 'tờ Sổ in logo khi đã gắn');
    assert.ok(topHtml.includes('123 Đường Mẫu') && topHtml.includes('0900 000 000'), 'tờ Sổ in dòng địa chỉ/điện thoại');
    assert.ok(topHtml.includes('sh-docbox') && topHtml.includes('DOC-V100'), 'tờ Sổ in khối tài liệu ở vùng góc phải');
    assert.ok(topHtml.includes('sh-divider'), 'tờ Sổ có gạch phân cách đầu trang khi bật');
    const topCenter = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', headerLayout: 'center' })); return renderSheet(st, store.getAll(), {}); })()");
    assert.ok(topCenter.includes('lg-top center'), 'bố cục đầu trang Giữa áp dụng cho tờ Sổ');
    const topGrid = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', headerLayout: 'grid3' })); return renderSheet(st, store.getAll(), {}); })()");
    assert.ok(topGrid.includes('lg-top grid3'), 'bố cục đầu trang 3 vùng áp dụng cho tờ Sổ');

    /* v101: cột của phiếu Sổ theo cấu hình ledgerColumns — ẩn/đổi tên + tách cột kết quả */
    const colHtml = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', ledgerColumns: printSettings.ledgerColumns.map((c) => Object.assign({}, c, c.id === 't3check' ? { visible: false } : {})) })); return renderSheet(st, store.getAll(), {}); })()");
    assert.strictEqual((colHtml.match(/NV kiểm tra/g) || []).length, 2, 'ẩn cột NV kiểm tra giai đoạn 3 -> tờ Sổ còn đúng 2 cột NV kiểm tra');
    const colHtml2 = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', ledgerColumns: printSettings.ledgerColumns.map((c) => Object.assign({}, c, c.id === 'sid' ? { label: 'MA MAU V101' } : {})) })); return renderSheet(st, store.getAll(), {}); })()");
    assert.ok(colHtml2.includes('MA MAU V101'), 'đổi tên cột SID -> đầu bảng Sổ dùng tên mới');
    const colHtml3 = w15.eval("(function(){ const st = normalizePrintSettings(Object.assign({}, printSettings, { style: 'ledger', resultsMode: 'split' })); return renderSheet(st, store.getAll(), {}); })()");
    assert.ok(colHtml3.includes('Bạch cầu'), 'chế độ tách cột: tờ Sổ có cột riêng cho trường Bạch cầu');
    assert.ok(!colHtml3.includes('KẾT QUẢ'), 'chế độ tách cột: cột Kết quả gộp được thay bằng các cột trường');

    /* Nhập file mẫu: MỌI tùy chọn bên dưới (cột + khối chữ ký + tiêu đề) đồng bộ theo file */
    const fileObj = { app: 'LabEntry', kind: 'labentry-print-layout', version: 1, settings: {
      style: 'list', title: 'Mẫu đồng bộ kiểm tra',
      columns: [{ id: 'status', label: 'TT riêng', visible: true, width: 10, align: 'right' }, { id: 'stt', label: 'STT', visible: false, width: 0, align: 'center' }],
      sigs: [
        { on: true, title: 'Người duyệt riêng', name: 'Tên Riêng Một', staff: '', align: 'left' },
        { on: false, title: 'Ô hai', name: '', staff: '', align: 'center' },
        { on: false, title: 'Ô ba', name: '', staff: '', align: 'right' }] } };
    assert.strictEqual(w15.eval('importPrintLayout(' + JSON.stringify(JSON.stringify(fileObj)) + ')'), true, 'nhập mẫu hợp lệ');
    assert.strictEqual(d15.getElementById('pcfg-title').value, 'Mẫu đồng bộ kiểm tra', 'ô tiêu đề đổi theo mẫu');
    const colRows = Array.from(d15.querySelectorAll('#pcfg-columns .pcfg-col'));
    const byLabel = {};
    colRows.forEach((r) => { byLabel[r.querySelector('.pc-label').value] = r.querySelector('.pc-visible').checked; });
    assert.strictEqual(byLabel['TT riêng'], true, 'cột Trạng thái trong file được tick đúng trong giao diện');
    assert.strictEqual(byLabel['STT'], false, 'cột STT trong file bỏ tick -> giao diện bỏ tick theo');
    assert.strictEqual(d15.getElementById('pcfg-sig1-on').checked, true, 'ô chữ ký 1 bật theo file');
    assert.strictEqual(d15.getElementById('pcfg-sig1-title').value, 'Người duyệt riêng', 'chức danh ô ký đổi theo file');
    assert.strictEqual(d15.getElementById('pcfg-sig1-name').value, 'Tên Riêng Một', 'họ tên ô ký đổi theo file');
    w15.close();
  });

  test('v90: chip ngày hôm nay + tab Lọc thêm lọc nội dung kết quả, khoảng giờ 3 mốc, mẫu hẹn lại', async () => {
    const dom16 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, {}); } });
    const w16 = dom16.window;
    const d16 = w16.document;
    await new Promise((res) => { if (d16.readyState === 'complete') res(); else w16.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const $16 = (id) => d16.getElementById(id);

    /* Chip ngày ở góc tab Kết quả hôm nay: đúng thứ + dd/mm/yyyy */
    const now = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const wd = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][now.getDay()];
    assert.strictEqual($16('today-date').textContent, wd + ' · ' + p2(now.getDate()) + '/' + p2(now.getMonth() + 1) + '/' + now.getFullYear(), 'chip hiện đúng ngày hôm nay');
    /* v91: phần thứ nằm trong span .td-wd (ẩn ở màn hẹp) + CSS chống tràn
       ngang thanh công cụ — hồi quy lỗi v90 làm trang giãn rộng hơn màn
       hình, nút + và linh vật neo mép phải bị cắt trên máy thật của Minh */
    assert.ok($16('today-date').querySelector('.td-wd'), 'phần thứ của chip nằm trong span .td-wd');
    const css91 = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    assert.ok(/\.td-wd\s*\{\s*display:\s*none/.test(css91), 'màn hẹp ẩn phần thứ của chip ngày');
    assert.ok(/\.today-date\s*\{[^}]*min-width:\s*0/.test(css91), 'chip ngày co lại được (min-width:0), không ép trang rộng ra');

    /* Gieo mẫu với các mốc giờ cố định trong hôm nay (giờ địa phương) */
    const isoAt = (h, m) => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(h) + ':' + p(m) + ':00'; };
    const seed = (testId, results, created, extra) => w16.eval('(function(){ return store.add(Object.assign({ testId: ' + JSON.stringify(testId) + ", typeId: 'sp', results: " + JSON.stringify(results) + ' }, ' + JSON.stringify(extra || {}) + '), new Date(' + JSON.stringify(created) + ')).record.uid; })()');
    seed('V90-A', { khac: 'Dương tính nhẹ' }, isoAt(7, 30), { resultAt: isoAt(8, 15), releaseAt: isoAt(9, 0) });
    seed('V90-B', { hongCau: '(+)', bachCau: '(+)', khac: 'x' }, isoAt(23, 30), { resultAt: isoAt(23, 50) });
    seed('V90-C', {}, isoAt(12, 0), {});
    const uidE = seed('V90-E', {}, isoAt(8, 0), {});
    w16.eval("store.update('" + uidE + "', { deferReason: 'hut-mau', deferNote: '', deferAt: '" + isoAt(8, 5) + "' })");

    const run = () => { $16('btn-apply-filter').click(); return $16('list-export').textContent; };
    const set = (id, v) => { $16(id).value = v; };
    const clearAdv = () => { ['f-recv-from', 'f-recv-to', 'f-result-from', 'f-result-to', 'f-rel-from', 'f-rel-to', 'f-result-text'].forEach((i) => set(i, '')); set('f-deferred', ''); };

    let txt = run();
    assert.ok(txt.includes('V90-A') && txt.includes('V90-B') && txt.includes('V90-C') && txt.includes('V90-E'), 'mặc định hiện cả 4 mẫu (gồm mẫu hẹn lại)');

    set('f-result-text', 'dương tính'); txt = run();
    assert.ok(txt.includes('V90-A') && !txt.includes('V90-B') && !txt.includes('V90-C') && !txt.includes('V90-E'), 'lọc chữ "dương tính" chỉ còn A');
    set('f-result-text', 'âm tính'); txt = run();
    assert.ok(txt.includes('V90-C') && !txt.includes('V90-B'), 'tìm "âm tính" thấy mẫu chips chưa chọn (hiển thị Âm tính), mẫu đã chọn mức (+) thì không');
    clearAdv();

    set('f-recv-from', '07:00'); set('f-recv-to', '09:00'); txt = run();
    assert.ok(txt.includes('V90-A') && txt.includes('V90-E') && !txt.includes('V90-B') && !txt.includes('V90-C'), 'giờ nhận 07–09 chỉ A + E');
    set('f-recv-from', '22:00'); set('f-recv-to', '06:00'); txt = run();
    assert.ok(txt.includes('V90-B') && !txt.includes('V90-A'), 'khoảng giờ qua nửa đêm 22–06 chỉ B (ca đêm)');
    clearAdv();

    set('f-result-from', '08:00'); set('f-result-to', '09:00'); txt = run();
    assert.ok(txt.includes('V90-A') && !txt.includes('V90-C'), 'giờ có KQ 08–09 chỉ A; C chưa có KQ bị loại');
    clearAdv();

    set('f-rel-from', '08:30'); set('f-rel-to', '09:30'); txt = run();
    assert.ok(txt.includes('V90-A') && !txt.includes('V90-B'), 'giờ phát hành 08:30–09:30 chỉ A');
    clearAdv();

    set('f-deferred', 'only'); txt = run();
    assert.ok(txt.includes('V90-E') && !txt.includes('V90-A'), 'chỉ mẫu hẹn lại -> E');
    set('f-deferred', 'none'); txt = run();
    assert.ok(!txt.includes('V90-E') && txt.includes('V90-A'), 'không tính mẫu hẹn lại -> mất E');
    w16.close();
  });

  test('v118: KSK là 3 danh mục riêng (cùng ID nhận cả 3) + ép sửa định nghĩa v117 cũ + mẫu từ chối + chuyển đổi SP -> KSK theo mốc ngày/giờ', async () => {
    const { LAB_CONFIG } = require('../config.js');
    /* Danh mục máy anh Minh sau v117: 6 loại thường + KSK GÓI 3 ống (định nghĩa cũ),
       chưa có SH-MD/CTM — app v118 phải tự ép về 3 loại riêng */
    const oldKsk = { id: 'ksk-nuoc-tieu', name: 'KSK nước tiểu', composite: true, builtin: true,
      fields: [
        { key: 'nt', label: 'NT', type: 'tick' },
        { key: 'shmd', label: 'Máu ống SH-MD', type: 'tick' },
        { key: 'ctm', label: 'Ống CTM', type: 'tick' },
      ] };
    const oldTypes = LAB_CONFIG.testTypes.filter((t) => !t.builtin).concat([oldKsk]);
    const dom117 = new JSDOM(htmlText, { url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, {
        'labentry.staff.v1': JSON.stringify([{ name: 'KTV KSK', salt: 's117', pinHash: 'h117' }]),
        'labentry.operator.v1': 'KTV KSK',
        'labentry.types.v1': JSON.stringify(oldTypes),
      }); } });
    const w117 = dom117.window;
    const d117 = w117.document;
    w117.confirm = () => true;
    w117.alert = () => {};
    w117.scrollTo = () => {};
    await new Promise((res) => { if (d117.readyState === 'complete') res(); else w117.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const ev = (expr) => w117.eval(expr);
    const rec = (uid) => JSON.parse(ev("JSON.stringify(store.getByUid('" + uid + "'))"));

    /* 1) Định nghĩa KSK cũ bị ép sửa + 2 loại mới được bổ sung; hiện đủ 3 trong ô chọn loại; không sửa/xóa được */
    assert.strictEqual(ev("getTestType('ksk-nuoc-tieu').fields.length"), 1, 'KSK nước tiểu bị ép về 1 trường tick NT');
    assert.ok(!ev("getTestType('ksk-nuoc-tieu').composite"), 'không còn là loại gói');
    assert.ok(ev("!!getTestType('ksk-shmd') && !!getTestType('ksk-ctm')"), 'SH-MD và CTM được bổ sung');
    ['ksk-nuoc-tieu', 'ksk-shmd', 'ksk-ctm'].forEach((id) => {
      assert.ok([...d117.getElementById('select-type').options].some((o) => o.value === id), 'ô chọn loại có ' + id);
    });
    ev("switchView('types')");
    const kskRow = [...d117.querySelectorAll('#types-list li')].find((li) => li.textContent.includes('KSK nước tiểu'));
    assert.ok(kskRow && kskRow.textContent.includes('Loại hệ thống'), 'trang danh mục ghi KSK là loại hệ thống');
    assert.ok(!kskRow.querySelector('[data-tdel]'), 'KSK không có nút Xóa');

    /* 2) Quy trình KSK: form có đúng 1 nút tick; tick -> chờ phát hành -> phát hành.
       Cùng ID nhận tiếp ở 2 danh mục KSK còn lại; trùng ID + trùng loại thì bị chặn */
    const uidK = ev("store.add({ testId: 'KSK-001', typeId: 'ksk-nuoc-tieu', results: {} }).record.uid");
    ev("openForm('" + uidK + "')");
    const ticks = d117.querySelectorAll('#fields-container [data-tick]');
    assert.strictEqual(ticks.length, 1, 'form KSK nước tiểu có đúng 1 nút tick');
    d117.querySelector('[data-tick="nt"]').click();
    d117.getElementById('btn-save').click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + uidK + "'))"), 'pending-release', 'tick NT xong: chờ phát hành');
    ev("switchView('manage')"); ev("setManagePanel('pending')");
    const relBtn = d117.querySelector('#list-pending [data-action="release"][data-uid="' + uidK + '"]');
    assert.ok(relBtn, 'mẫu KSK đã tick có nút Phát hành');
    relBtn.click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + uidK + "'))"), 'released', 'phát hành KSK thành công');
    assert.strictEqual(ev("store.add({ testId: 'KSK-001', typeId: 'ksk-shmd', results: {} }).ok"), true, 'cùng ID nhận được ở danh mục SH-MD');
    assert.strictEqual(ev("store.add({ testId: 'KSK-001', typeId: 'ksk-ctm', results: {} }).ok"), true, 'cùng ID nhận được ở danh mục CTM');
    assert.strictEqual(ev("store.add({ testId: 'KSK-001', typeId: 'ksk-nuoc-tieu', results: {} }).ok"), false, 'trùng ID + trùng loại NT bị chặn');

    /* 3) Từ chối: mẫu rời hàng chờ, sang trang riêng có đếm số; bỏ từ chối thì quay lại */
    const uidR = ev("store.add({ testId: 'RJ-001', typeId: 'sp', results: { kySinhTrung: 'Âm tính' } }).record.uid");
    ev("openSummary('" + uidR + "')");
    assert.ok(!d117.getElementById('btn-summary-reject').classList.contains('hidden'), 'trang Xem có nút Từ chối');
    d117.getElementById('btn-summary-reject').click();
    assert.ok(!d117.getElementById('reject-modal').classList.contains('hidden'), 'bấm Từ chối mở hộp thoại lý do');
    d117.querySelector('input[name="reject-reason"][value="khong-dat"]').checked = true;
    d117.getElementById('reject-note').value = 'Ống vỡ';
    d117.getElementById('btn-reject-save').click();
    assert.strictEqual(rec(uidR).rejectReason, 'khong-dat', 'lý do từ chối được lưu');
    assert.strictEqual(rec(uidR).rejectNote, 'Ống vỡ');
    ev("switchView('manage')"); ev("setManagePanel('pending')");
    assert.ok(!d117.querySelector('#list-pending [data-uid="' + uidR + '"]'), 'mẫu từ chối rời khung Chờ phát hành');
    assert.strictEqual(d117.getElementById('count-rejected').textContent, '1', 'nút Từ chối ở tab Quản lý đếm 1 mẫu');
    ev("switchView('rejected')");
    assert.ok(d117.querySelector('#rejected-list [data-uid="' + uidR + '"]'), 'mẫu nằm ở trang Mẫu từ chối');
    assert.ok(d117.getElementById('rejected-text').value.includes('RJ-001'), 'nội dung danh sách từ chối có ID mẫu');
    d117.querySelector('#rejected-list [data-raction="unreject"][data-uid="' + uidR + '"]').click();
    assert.strictEqual(rec(uidR).rejectReason, '', 'bỏ từ chối xong dấu bị xóa');
    ev("switchView('manage')"); ev("setManagePanel('pending')");
    assert.ok(d117.querySelector('#list-pending [data-uid="' + uidR + '"]'), 'bỏ từ chối: mẫu quay lại Chờ phát hành');

    /* 4) Chuyển đổi SP -> KSK: chỉ mẫu SP của ngày 23/11/2026 từ 16:31 trở đi; 2 mẫu ngoài mốc không đổi */
    const mk = (id, dt) => ev("store.add({ testId: '" + id + "', typeId: 'sp', results: { kySinhTrung: 'Âm tính' }, receiver: 'NTCM' }, new Date(" + dt + ")).record.uid");
    const uA = mk('CV-A', '2026, 10, 23, 16, 51');
    const uB = mk('CV-B', '2026, 10, 23, 17, 27');
    const uC = mk('CV-C', '2026, 10, 23, 9, 0');
    const uD = mk('CV-D', '2026, 10, 22, 17, 0');
    [uA, uB].forEach((u) => ev("store.update('" + u + "', { releaseAt: new Date().toISOString(), releaser: 'NTCM' })"));
    ev('openConvertModal()');
    assert.ok(!d117.getElementById('convert-modal').classList.contains('hidden'), 'mở được hộp thoại chuyển đổi');
    assert.strictEqual(d117.getElementById('convert-date').value, '2026-11-23', 'ngày mặc định 23/11/2026');
    assert.strictEqual(d117.getElementById('convert-time').value, '16:31', 'giờ mốc mặc định 16:31');
    assert.ok(d117.getElementById('convert-count').textContent.includes('2 mẫu'), 'chỉ đúng 2 mẫu khớp mốc. Thực tế: ' + d117.getElementById('convert-count').textContent);
    d117.getElementById('btn-convert-run').click();
    const cA = rec(uA), cB = rec(uB), cC = rec(uC), cD = rec(uD);
    assert.strictEqual(cA.typeId, 'ksk-nuoc-tieu', 'CV-A (16:51) đã chuyển sang KSK');
    assert.strictEqual(cB.typeId, 'ksk-nuoc-tieu', 'CV-B (17:27) đã chuyển sang KSK');
    assert.deepStrictEqual(cA.results, {}, 'kết quả đỡ bị xóa');
    assert.strictEqual(cA.releaseAt, null, 'đã gỡ phát hành');
    assert.strictEqual(cA.receiver, 'NTCM', 'giữ người nhận');
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + uA + "'))"), 'no-result', 'mẫu chuyển đổi về chưa kết quả');
    assert.strictEqual(cC.typeId, 'sp', 'CV-C (09:00, trước mốc) giữ nguyên SP');
    assert.strictEqual(cD.typeId, 'sp', 'CV-D (ngày 22/11) giữ nguyên SP');
    w117.close();
  });


  /* ================= F33 (v120): Lưu/Tìm mẫu theo khay ================= */
  let f32Code = '';
  const f32Trays = () => JSON.parse(window.localStorage.getItem('labentry.trays.v1') || '[]');

  test('F33: có tab Lưu mẫu, mở ra thấy trạng thái chưa có khay', () => {
    const navBtn = document.querySelector('.nav-btn[data-view="trays"]');
    assert.ok(navBtn, 'bottom-nav phải có nút Lưu mẫu');
    navBtn.click();
    assert.ok(!$('view-trays').classList.contains('hidden'), 'view-trays hiện');
    assert.ok(!$('tray-list-empty').classList.contains('hidden'), 'chưa có khay thì hiện dòng trống');
    assert.strictEqual(window.eval('typeof LabTrayCore'), 'object', 'tray-core.js đã nạp');
  });

  test('F33: tạo khay mặc định 4 hàng x 10 cột = 40 ô, mã khay đúng dạng', () => {
    window.eval("currentOperator = 'KTV Kiểm Tra'"); /* các test phục hồi trước đó đã đặt lại KTV trực */
    $('btn-tray-new').click();
    assert.ok(!$('view-trayform').classList.contains('hidden'), 'mở form tạo khay');
    assert.strictEqual($('tf-rows').value, '4', 'mặc định 4 hàng');
    assert.strictEqual($('tf-cols').value, '10', 'mặc định 10 cột');
    $('tf-label').value = 'NT';
    $('btn-trayform-create').click();
    assert.ok(!$('view-tray').classList.contains('hidden'), 'tạo xong mở ngay màn hình khay');
    assert.strictEqual($('tray-title').textContent, 'NT');
    assert.strictEqual(document.querySelectorAll('#tray-grid .tray-cell').length, 40, 'lưới đúng 40 ô');
    assert.ok($('tray-count').textContent.includes('0/40'), 'đếm 0/40');
    const saved = f32Trays();
    assert.strictEqual(saved.length, 1, 'đã lưu 1 khay vào localStorage');
    assert.ok(/^KH\d{6}-01$/.test(saved[0].code), 'mã khay dạng KH + yymmdd + -01: ' + saved[0].code);
    assert.strictEqual(saved[0].positions.length, 40);
    f32Code = saved[0].code;
  });

  test('F33: cắm mẫu bằng ô nhập theo thứ tự ô, trùng bị chặn, rút được mẫu', () => {
    $('tray-input').value = '2611270001';
    $('btn-tray-place').click();
    let cells = document.querySelectorAll('#tray-grid .tray-cell');
    assert.ok(cells[0].classList.contains('filled'), 'ô đầu tiên có mẫu');
    assert.ok(cells[0].textContent.includes('2611270001'));
    assert.ok($('tray-count').textContent.includes('1/40'));
    $('tray-input').value = '2611270002';
    $('tray-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    cells = document.querySelectorAll('#tray-grid .tray-cell');
    assert.ok(cells[1].classList.contains('filled'), 'Enter cũng cắm được, vào ô thứ hai');
    /* trùng ngay trong khay: không thêm, vẫn 2 mẫu */
    $('tray-input').value = '2611270001';
    $('btn-tray-place').click();
    assert.strictEqual(f32Trays()[0].positions.filter(Boolean).length, 2, 'trùng ID không cắm thêm');
    /* bấm ô xem chi tiết rồi rút mẫu */
    cells[0].click();
    assert.ok(!$('tray-cell-panel').classList.contains('hidden'), 'bấm ô có mẫu hiện panel chi tiết');
    assert.ok($('tray-cell-panel').textContent.includes('2611270001'));
    assert.ok($('tray-cell-panel').textContent.includes('H1-C1'));
    $('btn-tray-remove').click();
    assert.strictEqual(f32Trays()[0].positions.filter(Boolean).length, 1, 'rút xong còn 1 mẫu');
    assert.ok($('tray-count').textContent.includes('1/40'));
  });

  test('F33: tìm mẫu ra đúng khay + ô H1-C2, mở khay highlight đúng ô đó', () => {
    document.querySelector('.nav-btn[data-view="trays"]').click();
    $('tray-find-input').value = '2611270002';
    $('btn-tray-find').click();
    const box = $('tray-find-result');
    assert.ok(!box.classList.contains('hidden'), 'có kết quả tìm');
    assert.ok(box.textContent.includes('H1-C2'), 'chỉ đúng ô H1-C2: ' + box.textContent);
    assert.ok(box.textContent.includes(f32Code), 'kèm mã khay');
    $('btn-tfr-open').click();
    assert.ok(!$('view-tray').classList.contains('hidden'), 'mở khay từ kết quả tìm');
    const cells = document.querySelectorAll('#tray-grid .tray-cell');
    assert.ok(cells[1].classList.contains('highlight'), 'ô H1-C2 được highlight');
    /* tìm mã khay thì mở khay; tìm mẫu chưa lưu khay thì báo rõ */
    document.querySelector('.nav-btn[data-view="trays"]').click();
    $('tray-find-input').value = f32Code;
    $('btn-tray-find').click();
    assert.ok(!$('view-tray').classList.contains('hidden'), 'gõ mã khay mở thẳng khay');
    /* quét camera phải mã tem khay: qua được cổng định dạng ở chế độ tìm */
    window.openScanner('trayfind');
    assert.strictEqual(window.acceptScanCode(f32Code, { recognized: true }), true, 'mã tem khay qua cổng khi tìm');
    assert.ok(!$('view-tray').classList.contains('hidden'), 'quét mã tem mở khay');
  });

  test('F33: quét camera cắm mẫu qua acceptScanCode, đóng quét ở lại màn hình khay', () => {
    window.openScanner('tray');
    assert.ok(!$('scanner-modal').classList.contains('hidden'), 'mở panel quét');
    assert.strictEqual(window.acceptScanCode('2611270003'), true, 'quét cắm mẫu thành công');
    assert.strictEqual(window.acceptScanCode('2611270003'), false, 'quét trùng bị bỏ qua');
    assert.strictEqual(f32Trays()[0].positions.filter(Boolean).length, 2, 'khay có 2 mẫu sau phiên quét');
    window.closeScanner();
    assert.ok(!$('view-tray').classList.contains('hidden'), 'đóng quét vẫn ở màn hình khay');
    assert.ok($('view-manage').classList.contains('hidden'), 'không bị nhảy sang tab Quản lý');
    assert.ok($('tray-count').textContent.includes('2/40'), 'lưới cập nhật sau phiên quét');
  });

  test('F33: in tem khay mở hộp thoại xem trước + dựng barcode SVG sắc nét vào #print-area', () => {
    window.print = () => {};
    $('btn-tray-print').click();
    assert.ok(!$('tray-print-modal').classList.contains('hidden'), 'bấm nút in mở hộp thoại xem trước tem khay');
    assert.ok($('tray-label-preview-svg') && $('tray-label-preview-svg').querySelectorAll('rect').length > 10, 'xem trước tem khay có barcode SVG');
    $('btn-tray-print-go').click();
    assert.ok($('tray-print-modal').classList.contains('hidden'), 'bấm In tem xong đóng hộp thoại');
    const area = $('print-area');
    assert.ok(area.innerHTML.includes('tray-label-sheet'), 'có tờ tem khay');
    assert.ok(area.innerHTML.includes(f32Code), 'tem in mã khay');
    assert.ok(area.innerHTML.includes('NT'), 'tem in nhãn khay');
    const svg = $('tray-label-svg');
    assert.ok(svg && svg.querySelectorAll('rect').length > 10, 'barcode vector SVG đã vẽ');
    assert.ok(($('tray-page-style') || {}).textContent.includes('A4 portrait'), '@page mặc định A4 tem lớn cắt dán');
  });

  test('F33: sao lưu kèm khay; gộp file không nhân đôi khay, khay mới được thêm', () => {
    const obj = window.exportBackupFile();
    assert.ok(Array.isArray(obj.trays), 'file sao lưu có mảng trays');
    assert.strictEqual(obj.trays.length, 1);
    assert.strictEqual(obj.trays[0].positions.filter(Boolean).length, 2, 'vị trí mẫu đi theo file');
    window.__f32bak = JSON.stringify(obj);
    assert.strictEqual(window.importBackupText(window.__f32bak, 'merge'), true, 'gộp file vừa xuất');
    assert.strictEqual(f32Trays().length, 1, 'gộp lại chính file đó không nhân đôi khay');
    const obj2 = JSON.parse(window.__f32bak);
    obj2.trays[0].code = 'KH991231-07';
    obj2.trays[0].label = 'KHAY-GOP';
    window.__f32bak2 = JSON.stringify(obj2);
    assert.strictEqual(window.importBackupText(window.__f32bak2, 'merge'), true);
    const after = f32Trays();
    assert.strictEqual(after.length, 2, 'khay khác mã trong file được thêm khi gộp');
    assert.ok(after.some((t) => t.code === 'KH991231-07'));
  });

  test('F33: hủy mẫu làm rỗng khay (dùng lại được) rồi xóa khay rỗng', () => {
    window.openTray(f32Code);
    assert.ok($('tray-count').textContent.includes('2/40'));
    $('btn-tray-dispose').click(); /* confirm đã stub = true */
    assert.ok($('tray-count').textContent.includes('0/40'), 'hủy xong khay rỗng');
    assert.ok($('tray-history').textContent.includes('Lần hủy mẫu gần nhất'), 'có dòng lịch sử hủy');
    assert.strictEqual(f32Trays().find((t) => t.code === f32Code).disposed.length, 1, 'lưu 1 lần hủy');
    /* khay rỗng dùng lại được ngay */
    $('tray-input').value = '2611270010';
    $('btn-tray-place').click();
    assert.ok($('tray-count').textContent.includes('1/40'));
    $('btn-tray-undo').click();
    assert.ok($('tray-count').textContent.includes('0/40'), 'hoàn tác rút mẫu cuối');
    $('btn-tray-delete').click();
    assert.ok(!$('view-trays').classList.contains('hidden'), 'xóa khay xong về danh sách');
    assert.ok(!f32Trays().some((t) => t.code === f32Code), 'khay đã xóa khỏi dữ liệu');
  });

  test('v120 fixpack: form phát hành/từ chối/hẹn lại, CSV không HTML, KSK tách cột, backup cancel không ghi localStorage, OCR, scanTimer, tem khay & nhãn 9 loại', async () => {
    const domFix = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV Fix', salt: 'sf', pinHash: 'hf' }]),
          'labentry.operator.v1': 'KTV Fix',
        });
      },
    });
    const wF = domFix.window;
    const dF = wF.document;
    wF.alert = () => {};
    wF.scrollTo = () => {};
    wF.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    wF.HTMLMediaElement.prototype.pause = function () {};
    await new Promise((res) => { if (dF.readyState === 'complete') res(); else wF.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const $f = (id) => dF.getElementById(id);
    const ev = (expr) => wF.eval(expr);

    /* 1) Nhãn nút khôi phục danh mục */
    assert.ok($f('btn-types-reset').textContent.includes('9 loại mặc định'), 'nhãn nút khôi phục khớp 9 loại mặc định');

    /* 2) importBackupText bấm Hủy không ghi đè localStorage[TYPES_KEY] */
    assert.strictEqual(wF.localStorage.getItem('labentry.types.v1'), null, 'trước import chưa có custom types');
    const customOnlyBak = JSON.stringify({
      app: 'LabEntry', version: 1, exportedAt: new Date().toISOString(),
      types: [{ id: 'custom-only', name: 'Riêng', fields: [{ key: 'kq', label: 'KQ', type: 'text' }] }],
      records: [],
    });
    wF.confirm = () => false;
    assert.strictEqual(wF.importBackupText(customOnlyBak, 'replace'), false, 'người dùng hủy nhập');
    assert.strictEqual(wF.localStorage.getItem('labentry.types.v1'), null, 'hủy nhập KHÔNG được lưu types vào localStorage');
    assert.strictEqual(ev('getTestTypes().length'), 9, 'danh mục khôi phục đủ 9 loại mặc định');
    wF.confirm = () => true;

    /* 3) saveForm: chặn phát hành mẫu chưa KQ / mẫu từ chối; phát hành qua form tự bỏ hẹn lại */
    const uidNR = ev("store.add({ testId: 'FIX-NR', typeId: 'cao-tim-nam', results: {} }).record.uid");
    ev("openForm('" + uidNR + "')");
    $f('input-release').value = '2026-12-01T10:00';
    $f('btn-save').click();
    assert.ok(!$f('form-error').classList.contains('hidden'), 'không cho phát hành mẫu chưa có kết quả');
    assert.strictEqual(ev("store.getByUid('" + uidNR + "').releaseAt"), null);

    const uidDF = ev("store.add({ testId: 'FIX-DF', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, deferReason: 'hut-mau', deferNote: 'Cũ', deferAt: '2026-12-01T08:00:00.000Z' }).record.uid");
    ev("openForm('" + uidDF + "')");
    $f('input-release').value = '2026-12-01T10:05';
    $f('btn-save').click();
    const recDF = JSON.parse(ev("JSON.stringify(store.getByUid('" + uidDF + "'))"));
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + uidDF + "'))"), 'released');
    assert.strictEqual(recDF.deferReason, '', 'phát hành qua form phải tự bỏ hẹn lại');
    assert.strictEqual(recDF.deferNote, '');
    assert.strictEqual(recDF.deferAt, null);

    const uidRJ = ev("store.add({ testId: 'FIX-RJ', typeId: 'cao-tim-nam', results: {}, rejectReason: 'khong-du-mau', rejectAt: '2026-12-01T08:30:00.000Z' }).record.uid");
    ev("switchView('today')");
    ev("openForm('" + uidRJ + "')");
    assert.ok($f('view-form').classList.contains('hidden'), 'không cho mở form sửa trực tiếp mẫu đang bị từ chối');
    ev('openScanner("find")');
    assert.strictEqual(ev("findAndOpenRecord('FIX-RJ')"), true, 'tìm mẫu đang từ chối phải mở được');
    assert.ok(!$f('summary-modal').classList.contains('hidden'), 'mẫu từ chối chưa có KQ vẫn mở trang Xem thay vì mở form');
    $f('btn-summary-close').click();
    ev("formState = { uid: '" + uidRJ + "', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, createdAt: new Date().toISOString() }; switchView('form');");
    $f('btn-save').click();
    assert.ok(!$f('form-error').classList.contains('hidden'), 'saveForm chặn lưu đè mẫu đang từ chối');

    /* 4) buildCsv không chứa HTML/<br>/entity + trích dẫn CR; fieldCellValue & applyExport cho tick */
    const t0 = new Date('2026-12-01T08:00:00.000Z');
    const csv = wF.buildCsv([{
      testId: 'CSV-HTML', typeId: 'soi-tuoi-huyet-trang',
      results: { nam: '(+)', bachCau: 'A & B < 5' },
      note: 'dong1\rdong2',
      createdAt: t0.toISOString(),
      releaseAt: new Date(t0.getTime() + 15 * 60000).toISOString(),
    }]);
    assert.ok(!csv.includes('<br>') && !csv.includes('&amp;') && !csv.includes('&lt;'), 'CSV không chứa HTML/<br>/entity');
    assert.ok(csv.includes('Bạch cầu: A & B < 5'), 'CSV xuất chữ thuần đúng');
    assert.ok(csv.includes('"dong1\rdong2"'), 'ô có ký tự \\r phải được bọc ngoặc kép');

    const kskRec = ev("store.add({ testId: 'KSK-TICK-1', typeId: 'ksk-nuoc-tieu', results: {} }).record");
    assert.strictEqual(wF.fieldCellValue(kskRec, 'NT'), 'Chưa có KQ', 'tách cột KSK tick rỗng phải hiện Chưa có KQ');
    ev("switchView('export')");
    $f('f-result-text').value = 'chưa có kq';
    $f('btn-apply-filter').click();
    assert.ok($f('list-export').textContent.includes('KSK-TICK-1'), 'lọc nội dung "chưa có kq" tìm thấy KSK chưa tick');

    /* 5) OCR line splitting & fragment filter + findAndOpenRecord không phân biệt hoa/thường + processScanBitmap khay + scanTimer pause */
    assert.strictEqual(ev("extractCodeFromOcrText('2611264734 35')"), '2611264734', 'số ngắn đứng cạnh mã 10 số không nuốt mất mã đúng');
    assert.strictEqual(ev("extractCodeFromOcrText('2611264734\\n35')"), '2611264734', 'số ở dòng dưới không ghép qua xuống dòng');
    assert.strictEqual(ev("extractCodeFromOcrText('2611264734\\n01/12/2026')"), '2611264734', 'ngày ở dòng dưới không nuốt mã 10 số');
    assert.strictEqual(ev("extractCandidateFromOcrText('2611264734 35')"), '', 'không sinh mã lạ 12 số khi đã có mã 10 số + tuổi');

    ev("store.add({ testId: 'b24-0009999', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' } })");
    ev("openScanner('find')");
    assert.strictEqual(ev("acceptScanCode('B24-0009999', { recognized: true })"), true, 'tìm mẫu không phân biệt hoa/thường');
    assert.ok(!$f('summary-modal').classList.contains('hidden'));
    $f('btn-summary-close').click();

    /* Chụp ảnh gặp barcode tem khay ở chế độ tìm -> mở khay ngay, KHÔNG gọi OCR */
    const trayCode = ev("LabTrayCore.createTray({ label: 'T1', rows: 2, cols: 2, createdBy: 'KTV Fix' }, new Date(), []).tray").code;
    ev('trays.push(LabTrayCore.createTray({ label: "T1", rows: 2, cols: 2, createdBy: "KTV Fix" }, new Date(), []).tray); saveTrays();');
    const createdTrayCode = ev('trays[0].code');
    wF.__ocrCallsFix = 0;
    wF.getOcrWorker = async () => { wF.__ocrCallsFix++; return { setParameters: async () => {}, recognize: async () => ({ data: { text: '' } }) }; };
    wF.BarcodeDetector = class { async detect() { return [{ rawValue: createdTrayCode }]; } };
    ev("openScanner('trayfind')");
    const stTraySnap = await ev('processScanBitmap({ width: 100, height: 100, close() {} })');
    assert.strictEqual(stTraySnap, 'accepted', 'chụp mã khay ở chế độ tìm được nhận thẳng');
    assert.strictEqual(wF.__ocrCallsFix, 0, 'không chạy OCR vô ích khi mã vạch là tem khay');
    assert.ok(!$f('view-tray').classList.contains('hidden'), 'đã mở đúng khay vừa chụp');

    /* Vòng quét scanTimer tạm dừng khi scanCaptureBusy / pendingOcrConfirm */
    const vidF = $f('scanner-video');
    let soF = null;
    Object.defineProperty(vidF, 'srcObject', { configurable: true, get() { return soF; }, set(v) { soF = v; } });
    const trkF = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const strmF = { getTracks: () => [trkF], getVideoTracks: () => [trkF] };
    try { Object.defineProperty(wF.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => strmF } }); }
    catch (e) { wF.navigator.mediaDevices = { getUserMedia: async () => strmF }; }
    const bc120 = todayCode('0001');
    wF.BarcodeDetector = class { async detect() { return [{ rawValue: bc120 }]; } };
    ev("scanCaptureBusy = true; openScanner('today');");
    await new Promise((r) => setTimeout(r, 550));
    assert.ok(!ev("store.getAll().some(r => r.testId === '" + bc120 + "')"), 'không bắn barcode nền khi đang chụp/đọc OCR');
    ev("scanCaptureBusy = false; pendingOcrConfirm = '9999';");
    await new Promise((r) => setTimeout(r, 550));
    assert.ok(!ev("store.getAll().some(r => r.testId === '" + bc120 + "')"), 'không bắn barcode nền khi đang hiện hộp xác nhận OCR');
    ev("pendingOcrConfirm = '';");
    await new Promise((r) => setTimeout(r, 550));
    assert.ok(ev("store.getAll().some(r => r.testId === '" + bc120 + "')"), 'nhả cờ bận/xác nhận xong thì vòng quét nhận lại bình thường');
    ev('closeScanner()');

    /* 6) Tem khay in trên APK (native) + tìm mẫu xóa banner cũ */
    wF.LabFileNative = { saveFile() { return 'OK'; }, print() {} };
    ev("openTray('" + createdTrayCode + "')");
    ev("trayPlace('" + bc120 + "', {})");
    ev("trayLabelSize = { mode: 'custom', w: 50, h: 30, fitPage: false }; saveTrayLabelSize();");
    ev('printTrayLabel()');
    assert.ok($f('tray-page-style').textContent.includes('50mm 30mm'));
    assert.ok($f('print-area').innerHTML.includes('height:14mm') && $f('print-area').innerHTML.includes('font-size:12.6pt'), 'tem 30mm in đúng cỡ rõ nét với barcode SVG');
    wF.dispatchEvent(new wF.Event('afterprint'));
    assert.ok($f('tray-page-style').textContent.includes('50mm 30mm'), 'trong vỏ app không tự xóa giữ nguyên lúc PrintManager đang chạy');
    ev('printHandover()');
    assert.strictEqual($f('tray-page-style').textContent, '', 'in tờ khác sau khi in tem khay trên APK phải dọn @page tem');

    ev("switchView('trays')");
    $f('tray-find-input').value = '2611280001';
    $f('btn-tray-find').click();
    assert.ok(!$f('tray-find-result').classList.contains('hidden'));
    $f('tray-find-input').value = '';
    $f('tray-find-input').dispatchEvent(new wF.Event('input', { bubbles: true }));
    assert.ok($f('tray-find-result').classList.contains('hidden'), 'xóa ô tìm kiếm thì ẩn kết quả tìm cũ');

    $f('tray-find-input').value = '2611280001';
    $f('btn-tray-find').click();
    assert.ok(!$f('tray-find-result').classList.contains('hidden'));
    ev("openTray('" + createdTrayCode + "')");
    ev('disposeCurrentTray()');
    assert.ok($f('tray-find-result').classList.contains('hidden'), 'hủy mẫu trong khay xong phải xóa banner kết quả tìm cũ');

    wF.close();
  });

  test('v122: chế độ tối sync/khay, lọc nhanh + bộ lọc nâng cao thu gọn, CSV tách cột + breakdown, vị trí khay ở Xem, hạn lưu, chấm trạng thái, thao tác phiên & mẫu chưa cắm khay', async () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    for (const sel of ['body.dark .sync-conflict', 'body.dark .sync-bar.alert', 'body.dark .tray-cell.filled', 'body.dark .tray-expiry-chip.expired', 'body.dark .breakdown-chip.overdue']) {
      assert.ok(css.includes(sel), 'styles.css thiếu dark mode selector: ' + sel);
    }

    const domV = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV V122', salt: 'sv', pinHash: 'hv' }]),
          'labentry.operator.v1': 'KTV V122',
        });
      },
    });
    const wV = domV.window;
    const dV = wV.document;
    wV.alert = () => {};
    wV.confirm = () => true;
    wV.scrollTo = () => {};
    wV.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    wV.HTMLMediaElement.prototype.pause = function () {};
    await new Promise((res) => { if (dV.readyState === 'complete') res(); else wV.addEventListener('load', res); });
    await new Promise((r) => setTimeout(r, 300));
    const $v = (id) => dV.getElementById(id);
    const evV = (expr) => wV.eval(expr);

    /* A2: Bộ lọc nâng cao thu gọn mặc định + badge số lọc + chip ngày nhanh + chú thích gọn */
    evV("switchView('export')");
    assert.ok($v('filter-adv').classList.contains('hidden'), 'bộ lọc nâng cao thu gọn mặc định');
    $v('btn-filter-adv').click();
    assert.ok(!$v('filter-adv').classList.contains('hidden'), 'bấm nút mở bộ lọc nâng cao');
    assert.strictEqual($v('btn-filter-adv').getAttribute('aria-expanded'), 'true');
    $v('f-result-text').value = 'dương tính';
    $v('f-result-text').dispatchEvent(new wV.Event('input', { bubbles: true }));
    assert.ok(!$v('filter-adv-badge').classList.contains('hidden'), 'hiện số lượng bộ lọc nâng cao đang bật');
    assert.strictEqual($v('filter-adv-badge').textContent, '1');
    $v('f-result-text').value = '';
    $v('f-result-text').dispatchEvent(new wV.Event('input', { bubbles: true }));
    assert.ok($v('filter-adv-badge').classList.contains('hidden'), 'xóa lọc nâng cao thì ẩn badge');
    $v('btn-filter-adv').click();
    assert.ok($v('filter-adv').classList.contains('hidden'), 'bấm lần nữa thu gọn lại');
    assert.ok(dV.querySelector('#view-export .backup-card details.hint-details'), 'sao lưu có details mở rộng giải thích');

    /* Thêm 2 mẫu hôm nay: 1 đã phát hành, 1 chưa kết quả quá hạn -> B4 breakdown + CSV tách cột */
    const uRel = evV("(() => { const r = store.add({ testId: 'V122-REL', typeId: 'soi-tuoi-huyet-trang', results: { nam: '(+)', bachCau: '++' } }).record; store.update(r.uid, { releaseAt: new Date().toISOString(), releaser: 'KTV V122' }); return r.uid; })()");
    const startToday = new Date();
    startToday.setHours(0, 1, 0, 0);
    const oldMs = Math.max(startToday.getTime(), Date.now() - 90 * 60000);
    const oldIso = new Date(oldMs).toISOString();
    const uOver = evV("(() => { if ((Date.now() - Date.parse('" + oldIso + "')) <= (LAB_CONFIG.overdueMinutes || 60) * 60000) LAB_CONFIG.overdueMinutes = 1; const r = store.add({ testId: 'V122-OV', typeId: 'cao-tim-nam', results: {} }, new Date('" + oldIso + "')).record; return r.uid; })()");
    assert.ok(uOver);

    dV.querySelector('#export-date-chips [data-range="all"]').click();
    assert.strictEqual($v('f-from').value, '');
    assert.strictEqual($v('f-to').value, '');
    dV.querySelector('#export-date-chips [data-range="today"]').click();
    assert.strictEqual($v('f-from').value, evV('todayKey()'));
    assert.ok(!$v('export-breakdown').classList.contains('hidden'), 'hiện thanh breakdown thống kê ca');
    const bdText = $v('export-breakdown').textContent;
    assert.ok(bdText.includes('Đã PH:') && bdText.includes('Chưa KQ:') && bdText.includes('Quá hạn (>'), 'breakdown đủ trạng thái + quá hạn: ' + bdText);

    const recsAll = evV('store.getAll()');
    const csvMerged = wV.buildCsv(recsAll);
    const mergedHeader = csvMerged.split('\r\n')[0];
    assert.ok(mergedHeader.includes(';Kết quả;'), 'CSV chế độ gộp giữ nguyên cột Kết quả');
    evV("printSettings.resultsMode = 'split'");
    const csvSplit = wV.buildCsv(recsAll);
    const splitHeader = csvSplit.split('\r\n')[0];
    assert.ok(splitHeader.includes(';Nấm;') && splitHeader.includes(';Bạch cầu;'), 'CSV chế độ tách xuất từng cột chỉ số: ' + splitHeader);
    assert.ok(splitHeader.split(';').length > mergedHeader.split(';').length, 'CSV chế độ tách mở rộng thêm nhiều cột thay cho 1 cột gộp');

    /* B3 (hạn lưu khay) + B5 (mẫu hôm nay chưa cắm khay) + A3 (chấm trạng thái) + B2 (vị trí khay ở Xem) */
    evV("switchView('trays')");
    $v('btn-tray-new').click();
    $v('tf-label').value = 'HT-3N';
    $v('tf-retention').value = '3';
    $v('btn-trayform-create').click();
    const trayCode = evV('currentTrayCode');
    assert.strictEqual(evV('currentTray().retentionDays'), 3, 'lưu được hạn 3 ngày trên khay');
    assert.ok($v('tray-meta').textContent.includes('lưu 3 ngày'), 'chi tiết khay hiện thời hạn lưu');
    assert.ok(!$v('tray-unplaced-wrap').classList.contains('hidden'), 'hiện danh sách mẫu hôm nay chưa cắm khay');
    assert.ok($v('tray-unplaced-title').textContent.includes('(2)'), 'đúng 2 mẫu hôm nay chưa cắm khay');

    /* Cắm mẫu V122-REL bằng 1 chạm từ danh sách mẫu chưa cắm khay */
    $v('btn-tray-unplaced').click();
    const pickBtn = dV.querySelector('[data-tray-pick="V122-REL"]');
    assert.ok(pickBtn, 'có nút 1 chạm cho mẫu V122-REL');
    pickBtn.click();
    assert.ok($v('tray-unplaced-title').textContent.includes('(1)'), 'cắm xong giảm còn 1 mẫu chưa cắm');
    assert.ok(dV.querySelector('#tray-grid .tray-cell.filled .tc-dot.st-released'), 'ô khay có chấm xanh Đã phát hành');

    /* Kiểm tra cảnh báo quá hạn lưu khay (B3): cho mẫu cắm vào cách đây 5 ngày */
    evV("currentTray().positions[0].at = new Date(Date.now() - 5 * 86400000).toISOString(); saveTrays(); renderTrayDetail();");
    assert.ok($v('tray-meta').querySelector('.tray-expiry-chip.expired'), 'chi tiết khay cảnh báo quá hạn lưu');
    evV("switchView('trays')");
    assert.ok(dV.querySelector('#tray-list .tray-expiry-chip.expired'), 'thẻ khay ở danh sách hiện nhãn quá hạn');

    /* B2: Mở trang Xem bản ghi thấy vị trí khay + nút Mở khay */
    evV("openSummary('" + uRel + "')");
    assert.ok(!$v('sum-tray').classList.contains('hidden'), 'trang Xem hiện khối vị trí khay');
    assert.ok($v('sum-tray').textContent.includes('HT-3N') && $v('sum-tray').textContent.includes('H1-C1'), 'đúng tên khay và ô H1-C1');
    $v('btn-sum-tray-open').click();
    assert.ok($v('summary-modal').classList.contains('hidden'), 'bấm Mở khay đóng modal Xem');
    assert.ok(!$v('view-tray').classList.contains('hidden'), 'mở thẳng đúng khay đang lưu');
    assert.strictEqual(evV('currentTrayCode'), trayCode);

    /* B5: Thao tác nhanh trong danh sách phiên quét (tiếp nhận: Nhập KQ / Xóa; quét khay: Rút) */
    evV("openScanner('today')");
    assert.strictEqual(evV("acceptScanCode('SC-V122-1')"), true);
    assert.strictEqual(evV("acceptScanCode('SC-V122-2')"), true);
    $v('scanner-session').click();
    assert.ok(!$v('session-modal').classList.contains('hidden'));
    assert.strictEqual(dV.querySelectorAll('#session-list [data-session-edit]').length, 2, 'mỗi mẫu trong phiên có nút Nhập KQ');
    assert.strictEqual(dV.querySelectorAll('#session-list [data-session-del]').length, 2, 'mẫu chưa KQ có nút Xóa nhanh');
    /* Xóa nhanh mẫu thứ 2 trong phiên */
    dV.querySelectorAll('#session-list [data-session-del]')[1].click();
    assert.ok(!evV("store.getAll().some((r) => r.testId === 'SC-V122-2')"), 'mẫu vừa xóa không còn trong kho');
    assert.strictEqual(dV.querySelectorAll('#session-list li').length, 1);
    /* Bấm Nhập KQ ở mẫu đầu -> mở thẳng form nhập mẫu đó */
    dV.querySelector('#session-list [data-session-edit]').click();
    assert.ok($v('session-modal').classList.contains('hidden') && $v('scanner-modal').classList.contains('hidden'));
    assert.ok(!$v('view-form').classList.contains('hidden'));
    assert.strictEqual($v('input-testid').value, 'SC-V122-1');

    /* Quét cắm khay -> nút Rút trong danh sách phiên */
    evV("openTray('" + trayCode + "'); openScanner('tray')");
    assert.strictEqual(evV("acceptScanCode('SC-V122-1')"), true);
    $v('scanner-session').click();
    const untrayBtn = dV.querySelector('#session-list [data-session-untray]');
    assert.ok(untrayBtn, 'phiên quét khay có nút Rút');
    untrayBtn.click();
    assert.strictEqual(evV("LabTrayCore.findSample(trays, 'SC-V122-1')"), null, 'bấm Rút thì rút mẫu khỏi khay ngay');
    evV('closeSessionList(); closeScanner();');

    wV.close();
  });

  test('v123: tạo KTV trên màn hình khóa (Mức an toàn), khóa nhanh, bảo vệ chữ ký, Quản trị PIN & giới hạn sai PIN, TTS tới giờ/quá hạn, lọc từ chối, CSV, sao lưu máy chủ, phát hành hàng loạt & khay linh hoạt', async () => {
    /* 1) Màn hình khóa trắng (0 KTV): tạo KTV đầu tiên trực tiếp + tự đăng nhập + nút Kết nối LAN */
    const domLock = new JSDOM(htmlText, {
      url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) { shimStorage(w, {}); },
    });
    const wL = domLock.window;
    const dL = wL.document;
    wL.alert = () => {}; wL.confirm = () => true; wL.scrollTo = () => {};
    await new Promise((res) => { if (dL.readyState === 'complete') res(); else wL.addEventListener('load', res); });
    await sleep(300);
    const $l = (id) => dL.getElementById(id);

    assert.ok(!$l('lock-overlay').classList.contains('hidden'), 'máy trắng phải hiện màn hình khóa');
    assert.ok($l('lock-operator-select').classList.contains('hidden') && $l('lock-operator-label').classList.contains('hidden'), '0 KTV thì ẩn cả nhãn và ô chọn KTV');
    assert.ok(!$l('lock-sync-btn').classList.contains('hidden'), 'có nút Kết nối máy chủ LAN trên màn hình khóa');
    $l('lock-sync-btn').click();
    assert.ok(!$l('sync-modal').classList.contains('hidden'), 'bấm Kết nối LAN trên màn hình khóa mở được hộp thoại đồng bộ');
    $l('btn-sync-close').click();

    $l('lock-create-btn').click();
    assert.ok(!$l('lock-create-box').classList.contains('hidden'), 'mở form tạo KTV ngay trên màn hình khóa');
    assert.ok($l('lock-approver-box').classList.contains('hidden'), '0 KTV thì không đòi xác thực người duyệt');
    $l('lock-new-name').value = '  Nguyễn   Văn   An  ';
    $l('lock-new-pin').value = '111111';
    $l('lock-new-pin2').value = '111111';
    $l('btn-lock-create-ok').click();
    await sleep(80);
    assert.strictEqual(wL.eval('currentOperator'), 'Nguyễn Văn An', 'tạo KTV đầu tiên tự chuẩn hóa tên và đăng nhập luôn');
    assert.ok($l('lock-overlay').classList.contains('hidden'), 'đăng nhập xong tự mở màn hình khóa');

    /* 2) Nút khóa nhanh trên #app-bar -> khóa ngay -> tạo KTV thứ 2 trên màn hình khóa theo Mức an toàn */
    assert.ok(!$l('btn-quick-lock').classList.contains('hidden'), 'đã đăng nhập phải hiện nút khóa nhanh');
    $l('btn-quick-lock').click();
    assert.strictEqual(wL.eval('currentOperator'), '', 'bấm khóa nhanh đăng xuất ngay');
    assert.ok(!$l('lock-overlay').classList.contains('hidden'), 'màn hình khóa hiện lại');

    $l('lock-create-btn').click();
    assert.ok(!$l('lock-approver-box').classList.contains('hidden'), 'đã có >=1 KTV thì phải hiện khối xác thực Mức an toàn');
    $l('lock-new-name').value = 'Trần Thị Bình';
    $l('lock-new-pin').value = '222222';
    $l('lock-new-pin2').value = '222222';
    $l('lock-approver-pin').value = '999999';
    $l('btn-lock-create-ok').click();
    await sleep(60);
    assert.ok(!$l('lock-create-error').classList.contains('hidden'), 'sai PIN xác nhận phải báo lỗi và chặn tạo');
    assert.strictEqual(wL.eval('staffList.length'), 1, 'chưa thêm KTV khi sai PIN xác nhận');

    $l('lock-approver-pin').value = '111111';
    $l('btn-lock-create-ok').click();
    await sleep(80);
    assert.strictEqual(wL.eval('staffList.length'), 2, 'đúng PIN xác nhận tạo được KTV mới');
    assert.strictEqual(wL.eval('currentOperator'), 'Trần Thị Bình', 'tạo xong tự đăng nhập thành KTV mới');

    /* 3) Bảo vệ chữ ký: Bình không sửa/xóa được chữ ký của An khi không có PIN của An */
    const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    wL.eval("staffList[0].sig = '" + SIG + "'; persistStaff();");
    wL.eval("openSigDialog('Nguyễn Văn An')");
    await sleep(40);
    assert.ok(!$l('pin-modal').classList.contains('hidden'), 'sửa chữ ký KTV khác phải đòi PIN người đó');
    $l('pin-input').value = '000000';
    $l('btn-pin-ok').click();
    await sleep(40);
    assert.ok($l('sig-modal').classList.contains('hidden'), 'sai PIN thì không mở được hộp chữ ký người khác');
    $l('btn-pin-cancel').click();
    wL.eval("sigTarget = 'Nguyễn Văn An'; sigAuthorized = ''; sigDrawn = true; saveSigFromDialog();");
    assert.strictEqual(wL.eval("staffList[0].sig"), SIG, 'chặn ghi chữ ký nếu chưa xác thực');

    /* Bình mở chữ ký của chính mình -> mở thẳng không đòi PIN */
    await wL.eval("openSigDialog('Trần Thị Bình')");
    assert.ok(!$l('sig-modal').classList.contains('hidden'), 'mở chữ ký của chính mình được phép ngay');
    $l('btn-sig-cancel').click();

    /* 4) Quản trị PIN: đặt mã Quản trị -> đặt lại PIN cho An (quên PIN) -> QT xóa KTV không trực + giới hạn sai PIN */
    wL.eval('openStaffDialog()');
    $l('btn-admin-pin').click();
    await sleep(40);
    $l('pin-input').value = 'admin6';
    $l('pin-input2').value = 'admin6';
    $l('btn-pin-ok').click();
    await sleep(60);
    assert.ok(wL.eval('!!(adminPin && adminPin.pinHash)'), 'đã lưu mã Quản trị phòng');
    assert.ok($l('admin-pin-status').textContent.includes('Đã đặt mã Quản trị phòng'));

    /* Đặt lại PIN cho An bằng mã Quản trị */
    dL.querySelector('[data-staff-reset="Nguyễn Văn An"]').click();
    await sleep(40);
    $l('pin-input').value = 'admin6';
    $l('btn-pin-ok').click();
    await sleep(60);
    $l('pin-input').value = '333333';
    $l('pin-input2').value = '333333';
    $l('btn-pin-ok').click();
    await sleep(80);
    assert.strictEqual(await wL.eval("verifyStaffPin('Nguyễn Văn An', '333333')"), true, 'đã đặt lại PIN mới cho An');
    assert.ok(wL.eval('auditLog').some((e) => e.action === 'staff-pin-reset'), 'đặt lại PIN ghi nhật ký staff-pin-reset');

    /* QT xóa An (đang không trực); còn data-staff-del thường vẫn chặn xóa người khác */
    dL.querySelector('[data-staff-del="Nguyễn Văn An"]').click();
    assert.strictEqual(wL.eval('staffList.length'), 2, 'nút Xóa thường vẫn không xóa được KTV khác');
    dL.querySelector('[data-staff-admin-del="Nguyễn Văn An"]').click();
    await sleep(40);
    $l('pin-input').value = 'admin6';
    $l('btn-pin-ok').click();
    await sleep(60);
    assert.strictEqual(wL.eval('staffList.length'), 1, 'QT xóa được KTV không trực sau khi xác thực mã Quản trị');

    /* Thử sai PIN 5 lần -> tạm khóa 15 giây */
    wL.eval("pinFailCount = 4; promptAdminPinVerify();");
    await sleep(30);
    $l('pin-input').value = 'wrong!';
    $l('btn-pin-ok').click();
    await sleep(40);
    assert.ok($l('pin-error').textContent.includes('15 giây'), 'sai quá 5 lần phải tạm khóa 15 giây');
    $l('btn-pin-cancel').click();
    wL.eval('pinFailCount = 0; pinLockedUntil = 0; closeStaffDialog();');

    /* 5) TTS đọc thành tiếng: tách 10 số + khoảng lặng cứng, ẩn mã khi khóa, nhắc mẫu quá hạn & loại trừ mẫu từ chối khỏi quá hạn */
    assert.strictEqual(wL.eval("formatTestIdForSpeech('2611264734')"), '2 6 1 1 2 6 4 7 3 4');
    assert.strictEqual(wL.eval("formatTestIdForSpeech('V43-DOC')"), 'V43-DOC');
    const spoken = [];
    Object.defineProperty(wL, 'speechSynthesis', {
      configurable: true,
      value: { cancel() {}, getVoices() { return [{ lang: 'vi-VN' }]; }, speak(u) { spoken.push(u.text); if (u.onend) u.onend(); } },
    });
    wL.SpeechSynthesisUtterance = function (t) { this.text = t; };
    wL.eval("appMeta.speakDue = true; appMeta.speakOverdue = true; saveMeta();");
    const uDue = wL.eval("store.add({ testId: '2612061234', typeId: 'mau-an', results: {} }).record.uid");
    wL.eval("store.update('" + uDue + "', { timerEndsAt: new Date(Date.now() - 10000).toISOString() })");
    const uOld = wL.eval("store.add({ testId: '9988776655', typeId: 'cao-tim-nam', results: {} }, new Date(Date.now() - 90 * 60000)).record.uid");
    const uRejOld = wL.eval("store.add({ testId: 'RJ-OLD-01', typeId: 'cao-tim-nam', results: {} }, new Date(Date.now() - 90 * 60000)).record.uid");
    wL.eval("store.update('" + uRejOld + "', { rejectReason: 'khong-dat' })");

    /* Khi màn hình khóa -> ẩn mã mẫu */
    wL.eval("setOperator(''); timerTick();");
    assert.ok(spoken.some((t) => t.includes('1 mẫu tới giờ') && !t.includes('2 6 1 2')), 'khi khóa màn hình không được đọc lộ mã mẫu');
    spoken.length = 0;
    wL.eval("setOperator('Trần Thị Bình'); spokenDueAt.clear(); spokenOverdueUids.clear(); timerTick();");
    await sleep(950);
    assert.ok(spoken.some((t) => t.includes('1 2 3 4')), 'đọc 4 số cuối mã tới giờ: ' + JSON.stringify(spoken));
    assert.ok(spoken.some((t) => t.includes('ngày 6 tháng 12')), 'mã khác ngày hôm nay tự đọc kèm ngày xét nghiệm: ' + JSON.stringify(spoken));
    assert.ok(spoken.some((t) => t.includes('Loại xét nghiệm: Máu ẩn')), 'đọc tách riêng tên loại xét nghiệm: ' + JSON.stringify(spoken));
    /* Đọc quá hạn khi tới lượt checkSpeakOverdue riêng */
    wL.eval("checkSpeakOverdue(Date.now() + 1000, false)");
    await sleep(950);
    assert.ok(spoken.some((t) => t.includes('9 9 8 8 7 7')) && spoken.some((t) => t.includes('6 6 5 5')), 'đọc nhắc mẫu quá hạn chờ tách nhịp: ' + JSON.stringify(spoken));
    assert.ok(!wL.eval("overdueRecords().some((r) => r.testId === 'RJ-OLD-01')"), 'mẫu từ chối không tính vào quá hạn');
    wL.eval("switchView('today')");
    const rejRow = [...$l('list-today').children].find((x) => x.textContent.includes('RJ-OLD-01'));
    assert.ok(!rejRow, 'mẫu từ chối không nằm ở danh sách Hôm nay');

    /* 6) Phát hành hàng loạt ở tab Quản lý -> Chờ phát hành */
    const uP1 = wL.eval("store.add({ testId: 'BR-01', typeId: 'ksk-nuoc-tieu', results: { nt: 'Đã có KQ' } }).record.uid");
    const uP2 = wL.eval("store.add({ testId: 'BR-02', typeId: 'ksk-shmd', results: { shmd: 'Đã có KQ' } }).record.uid");
    wL.eval("switchView('manage'); setManagePanel('pending');");
    assert.ok(!$l('pending-batch-bar').classList.contains('hidden'), 'có mẫu chờ phát hành thì hiện thanh phát hành hàng loạt');
    $l('btn-pending-select').click();
    $l('btn-pending-select-all').click();
    $l('btn-pending-release-sel').click();
    assert.strictEqual(wL.eval("store.statusOf(store.getByUid('" + uP1 + "'))"), 'released');
    assert.strictEqual(wL.eval("store.statusOf(store.getByUid('" + uP2 + "'))"), 'released');

    /* 7) Lọc mẫu từ chối + breakdown + nhật ký đầy đủ + CSV cột KTV/ngoại lệ + phục hồi file server + chỉ báo dung lượng */
    wL.eval("switchView('export')");
    assert.ok($l('storage-usage').textContent.includes('Dung lượng đã dùng trên máy:'), 'hiện dung lượng bộ nhớ đã dùng');
    $l('f-rejected').value = 'only';
    wL.eval('applyExport()');
    assert.strictEqual($l('list-export').children.length, 1, 'lọc Chỉ mẫu từ chối ra đúng 1 mẫu');
    assert.ok($l('export-breakdown').textContent.includes('Từ chối: 1'), 'breakdown tách riêng chip Từ chối');
    $l('f-rejected').value = '';
    const csv = wL.buildCsv(wL.eval('store.getAll()'));
    const csvHead = csv.split('\r\n')[0];
    assert.ok(csvHead.includes('KTV nhận;KTV thực hiện;KTV phát hành;Hẹn lại / Từ chối'), 'CSV có đủ cột KTV và ngoại lệ');
    const audOpts = [...$l('audit-filter').options].map((o) => o.value);
    for (const k of ['defer', 'undefer', 'reject', 'unreject', 'staff-sig', 'staff-pin-reset', 'convert', 'tray-edit']) {
      assert.ok(audOpts.includes(k), 'lọc nhật ký có đủ mục ' + k);
    }
    const srvBk = JSON.stringify({
      app: 'LabEntry', kind: 'labentry-server-backup', exportedAt: new Date().toISOString(),
      state: {
        records: { s1: { uid: 's1', testId: 'SB-01', typeId: 'cao-tim-nam', results: { ketQua: 'Âm tính' }, createdAt: new Date().toISOString() } },
        staff: { an: { entry: { name: 'An Server', salt: 'sa', pinHash: 'ha', sig: '' }, deleted: false } },
        trays: {},
        audit: [],
      },
    });
    assert.strictEqual(wL.importBackupText(srvBk, 'replace'), true, 'phục hồi được file sao lưu từ máy chủ LAN');
    assert.ok(wL.eval("store.getAll().some((r) => r.testId === 'SB-01')"));
    assert.ok(wL.eval("staffList.some((s) => s.name === 'An Server')"));

    /* 8) Khay linh hoạt: sửa nhãn/hạn lưu + chọn ô trống đích + chế độ Tiếp sau ô cuối + cảnh báo rời form */
    wL.eval("setOperator('An Server'); switchView('trays'); $('btn-tray-new').click(); $('tf-label').value = 'Khay Gốc'; $('btn-trayform-create').click();");
    $l('btn-tray-edit').click();
    $l('tray-edit-label').value = 'Khay Đã Sửa';
    $l('tray-edit-retention').value = '7';
    $l('btn-tray-edit-save').click();
    assert.strictEqual(wL.eval('currentTray().label'), 'Khay Đã Sửa');
    assert.strictEqual(wL.eval('currentTray().retentionDays'), 7);
    /* Chọn ô trống thứ 5 (H1-C6) để cắm đúng ô đó */
    dL.querySelector('[data-tray-cell="5"]').click();
    assert.ok(!$l('tray-target-bar').classList.contains('hidden'), 'hiện thanh đang chọn ô đích');
    $l('tray-input').value = 'TARGET-5';
    $l('btn-tray-place').click();
    assert.strictEqual(wL.eval('currentTray().positions[5].sampleId'), 'TARGET-5', 'cắm đúng ô đã chọn');
    /* Bật Tiếp sau ô cuối -> mẫu kế tiếp vào ô 6, không nhảy lùi về ô 0 */
    $l('chk-tray-append').click();
    $l('tray-input').value = 'APPEND-6';
    $l('btn-tray-place').click();
    assert.strictEqual(wL.eval('currentTray().positions[6].sampleId'), 'APPEND-6', 'cắm tiếp sau ô cuối vào ô 6');

    /* Cảnh báo rời form chưa lưu */
    wL.eval('openForm(null)');
    $l('input-testid').value = 'DIRTY-1';
    assert.strictEqual(wL.eval('formIsDirty()'), true);
    wL.confirm = () => false;
    $l('btn-cancel').click();
    assert.ok(!$l('view-form').classList.contains('hidden'), 'từ chối bỏ dở thì ở lại form');
    wL.confirm = () => true;
    $l('btn-cancel').click();
    assert.ok($l('view-form').classList.contains('hidden'), 'đồng ý bỏ dở thì thoát form');

    wL.close();
  });

  test('v124: TTS tách nhịp khoảng lặng cứng, phòng thủ barcode 4 lớp (lệch năm/lô/đa khung/gần-trùng), ROI cover & cầu nối ML Kit native', async () => {
    const dom124 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV 124', salt: 's124', pinHash: 'h124' }]),
          'labentry.operator.v1': 'KTV 124',
        });
      },
    });
    const w = dom124.window;
    const d = w.document;
    const $124 = (id) => d.getElementById(id);
    w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {};
    await new Promise((res) => { if (d.readyState === 'complete') res(); else w.addEventListener('load', res); });
    await sleep(300);

    /* 1) TTS tách nhịp & chuẩn hóa tên XN & LabTtsNative.speakSegments */
    assert.strictEqual(w.eval("formatTypeNameForSpeech('KSK máu ống SH-MD')"), 'khám sức khỏe máu ống sinh hóa miễn dịch');
    assert.strictEqual(w.eval("formatTypeNameForSpeech('SP')"), 'S P');
    const idSegs = w.eval("buildTestIdSpeechSegments('2612081234', { shortId: false })");
    assert.strictEqual(idSegs.length, 2, 'mã 10 số khi tắt rút gọn tách làm 2 cụm (6 đầu + 4 cuối)');
    assert.strictEqual(idSegs[0].text, '2 6 1 2 0 8');
    assert.strictEqual(idSegs[1].text, '1 2 3 4');
    assert.ok(idSegs[0].pauseMs >= 200, 'có nhịp nghỉ giữa 6 số đầu và 4 số cuối');

    const nativeTtsCalls = [];
    w.LabTtsNative = { isAvailable: () => true, speak: () => 'OK', speakSegments: (j) => { nativeTtsCalls.push(JSON.parse(j)); return 'OK'; } };
    const dueRec = w.eval("store.add({ testId: '" + todayCode('4321') + "', typeId: 'mau-an', results: {} }).record");
    w.eval("store.update('" + dueRec.uid + "', { timerEndsAt: new Date(Date.now() - 5000).toISOString() })");
    w.eval("appMeta.speakDue = true; speakDue([store.getByUid('" + dueRec.uid + "')], Date.now())");
    assert.strictEqual(nativeTtsCalls.length, 1, 'ưu tiên gọi LabTtsNative.speakSegments');
    const segs = nativeTtsCalls[0];
    const lastIdIdx = segs.findIndex((s) => s.text.includes('4 3 2 1'));
    const typeIdx = segs.findIndex((s) => s.text.includes('Loại xét nghiệm: Máu ẩn'));
    assert.ok(lastIdIdx >= 0 && typeIdx === lastIdIdx + 1, 'đoạn loại xét nghiệm đứng ngay sau đoạn cuối của ID');
    assert.ok(segs[lastIdIdx].pauseMs >= 500, 'phải có khoảng lặng cứng >= 500ms giữa ID và tên loại xét nghiệm');

    const ovSegs = w.eval("buildOverdueSpeechSegments([{ testId: '2612084321', typeId: 'sp' }])");
    assert.ok(ovSegs.some((s) => s.text.includes('Loại xét nghiệm: S P')), 'đọc quá hạn cũng đọc rõ loại xét nghiệm');
    assert.ok(ovSegs.some((s) => s.pauseMs >= 500), 'đọc quá hạn có khoảng lặng tách ID và loại XN');

    /* 2) Phòng thủ barcode: kiểm tra ngày YYMMDD + đồng thuận đa khung + cài đặt */
    const badInv = w.eval("analyzeScanCodeDate('2613450001')");
    assert.strictEqual(badInv.ok, false);
    assert.strictEqual(badInv.reason, 'invalid-date');

    const badYear = w.eval("analyzeScanCodeDate('2503193678', new Date(2026, 2, 19), 7)");
    assert.strictEqual(badYear.ok, false);
    assert.strictEqual(badYear.reason, 'year-mismatch', 'bắt đúng lỗi lệch năm 250319 vs 2026-03-19');

    const futDate = w.eval("analyzeScanCodeDate('2603253678', new Date(2026, 2, 19), 7)");
    assert.strictEqual(futDate.ok, false);
    assert.strictEqual(futDate.reason, 'future-date');

    const okToday = w.eval("analyzeScanCodeDate('" + todayCode('3678') + "')");
    assert.strictEqual(okToday.ok, true);

    const offCheck = w.eval("analyzeScanCodeDate('2503193678', new Date(2026, 2, 19), 0)");
    assert.strictEqual(offCheck.ok, true, 'tắt kiểm tra ngày thì cho qua mã cũ hợp lệ');

    const consRes = w.eval(`(() => {
      const c = createScanConsensus();
      const a1 = c.push('2612080001', 'code_128', 100);
      const a2 = c.push('2612080001', 'code_128', 250);
      const b1 = c.push('2612080002', 'code_39', 400);
      const b2 = c.push('2612080002', 'code_39', 550);
      const bX = c.push('2612080009', 'code_39', 700);
      const b3 = c.push('2612080002', 'code_39', 850);
      const c1 = c.push('2612080003', 'code_39', 1000);
      const c2 = c.push('2612080003', 'code_39', 1150);
      const c3 = c.push('2612080003', 'code_39', 1300);
      return { a1, a2, b1, b2, bX, b3, c1, c2, c3 };
    })()`);
    assert.deepStrictEqual(Object.assign({}, consRes), { a1: false, a2: true, b1: false, b2: false, bX: false, b3: false, c1: false, c2: false, c3: true });

    /* Cài đặt ở tab Giao diện lưu xuống appMeta */
    $124('scan-date-check').value = '14';
    $124('scan-date-check').dispatchEvent(new w.Event('change'));
    $124('chk-scan-code39').click();
    assert.strictEqual(JSON.parse(w.localStorage.getItem('labentry.meta.v1')).scanDateMode, '14');
    assert.strictEqual(JSON.parse(w.localStorage.getItem('labentry.meta.v1')).scanDateCheckDays, 14);
    assert.strictEqual(JSON.parse(w.localStorage.getItem('labentry.meta.v1')).scanAllowCode39, false);
    $124('scan-date-check').value = 'year';
    $124('scan-date-check').dispatchEvent(new w.Event('change'));
    $124('chk-scan-code39').click();

    /* 3) Chặn mã lệch năm khi quét & cho phép sửa trực tiếp trong hộp xác nhận */
    w.eval("openScanner('today')");
    const fixTarget = todayCode('3678');
    const staleRes = w.eval("acceptScanCode('2503193678', { recognized: true, fromCamera: true })");
    assert.strictEqual(staleRes, 'confirm', 'mã lệch năm phải dừng hỏi xác nhận');
    assert.ok($124('scan-confirm-code').querySelector('.scan-warn-part'), 'tô đỏ phần YYMMDD bị lệch');
    assert.strictEqual($124('scan-confirm-input').value, '2503193678');
    $124('scan-confirm-input').value = fixTarget;
    $124('btn-scan-confirm-yes').click();
    assert.ok(w.eval("store.getAll().some((r) => r.testId === '" + fixTarget + "')"), 'sửa tay trực tiếp trong hộp xác nhận -> lưu đúng mã đã sửa');
    assert.ok(!w.eval("store.getAll().some((r) => r.testId === '2503193678')"), 'không lưu mã năm sai');

    /* Camera barcode gần-trùng 1 ký tự -> hỏi xác nhận; mã khác xa cùng lô -> nhận thẳng; lệch lô -> hỏi */
    assert.strictEqual(w.eval("acceptScanCode('" + todayCode('3679') + "', { recognized: true, fromCamera: true })"), 'confirm', 'camera barcode gần-trùng 1 ký tự phải hỏi xác nhận');
    $124('btn-scan-confirm-no').click();
    assert.strictEqual(w.eval("acceptScanCode('" + todayCode('4102') + "', { recognized: true, fromCamera: true })"), true);
    const yest = new Date(Date.now() - 86400000);
    const py = (n) => String(n).padStart(2, '0');
    const yestCode = String(yest.getFullYear()).slice(-2) + py(yest.getMonth() + 1) + py(yest.getDate()) + '9001';
    const batchWarn = w.eval("acceptScanCode('" + yestCode + "', { recognized: true, fromCamera: true })");
    assert.strictEqual(batchWarn, 'confirm', 'mã khác lô 6 số đang quét trong phiên -> cảnh báo xác nhận');
    assert.ok($124('scan-confirm-label').textContent.includes('Khác lô'), 'hiển thị rõ cảnh báo khác lô');
    $124('btn-scan-confirm-no').click();
    w.eval('closeScanner()');

    /* 4) ROI ánh xạ object-fit: cover & adaptive threshold clamp */
    const roiCover = w.eval("mapBandToBitmap(1920, 1080, 360, 180)");
    assert.ok(roiCover.sy > Math.floor(1080 * 0.38) || roiCover.ch < Math.floor(1080 * 0.24), 'object-fit: cover trên khung rộng hơn ảnh phải thu hẹp dải Y thực');
    assert.strictEqual(roiCover.sx, Math.floor(1920 * 0.03));

    /* 5) Cầu nối Native CameraX + ML Kit (LabScannerNative + __labNativeScanEvent) */
    const nativeCalls = [];
    let nativePaused = false;
    w.LabScannerNative = {
      isAvailable: () => true,
      open: (j) => { nativeCalls.push(['open', JSON.parse(j)]); return 'OK'; },
      close: () => { nativeCalls.push(['close']); },
      setPaused: (p) => { nativePaused = p; nativeCalls.push(['paused', p]); },
      setStatus: (m, k, c, t) => { nativeCalls.push(['status', m, k, c, t]); },
    };
    w.eval("openScanner('today')");
    assert.ok(nativeCalls.some((x) => x[0] === 'open'), 'có LabScannerNative thì tự mở máy quét native');
    const natCode = todayCode('8801');
    w.eval("window.__labNativeScanEvent(" + JSON.stringify({ type: 'barcode', code: natCode, format: 'code_128', cropBase64: 'data:image/jpeg;base64,AA==' }) + ")");
    assert.ok(w.eval("store.getAll().some((r) => r.testId === '" + natCode + "')"), 'sự kiện barcode native tạo được bản ghi');
    assert.ok(nativeCalls.some((x) => x[0] === 'status' && x[2] === 'ok'), 'cập nhật trạng thái lên HUD native');

    /* Capture native: barcode != OCR -> hiện hộp mismatch kèm ảnh crop & tạm dừng native */
    const misBar = todayCode('8802');
    const misOcr = todayCode('8803');
    w.eval("window.__labNativeScanEvent(" + JSON.stringify({
      type: 'capture', barcode: misBar, format: 'code_128', ocrText: misOcr, ocrLines: [misOcr], cropBase64: 'data:image/jpeg;base64,BBBB'
    }) + ")");
    assert.strictEqual(nativePaused, true, 'hiện hộp đối chiếu phải tạm dừng HUD native');
    assert.ok($124('scan-confirm-label').textContent.includes('Barcode ≠ chữ in'), 'cảnh báo sai lệch giữa barcode và chữ in');
    assert.ok(!$124('scan-confirm-crop').classList.contains('hidden'), 'hiện ảnh crop trên hộp xác nhận');
    $124('btn-scan-confirm-yes').click();
    assert.strictEqual(nativePaused, false, 'xác nhận xong phải mở lại HUD native');
    assert.ok(w.eval("store.getAll().some((r) => r.testId === '" + misBar + "')"), 'chốt nhận đúng mã đã xác nhận');
    w.eval('closeScanner()');
    assert.ok(nativeCalls.some((x) => x[0] === 'close'), 'đóng scanner trên web phải đóng luôn HUD native');

    dom124.window.close();
  });

  test('v125: Đổi loại trực tiếp trong Quét thông minh, không chặn mã cũ cùng năm 2026 & danh sách đã quét đúng thứ tự HH:mm:ss', async () => {
    const dom125 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV Minh 125', salt: 's', pinHash: 'h' }]),
          'labentry.operator.v1': 'KTV Minh 125',
          'labentry.meta.v1': JSON.stringify({ scanDateCheckDays: 7 }),
        });
      },
    });
    const w = dom125.window;
    const d = w.document;
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    /* 1) Migration meta v124 -> v125 mặc định 'year' và giữ tắt nếu scanDateCheckDays === 0 */
    assert.strictEqual(w.eval('appMeta.scanDateMode'), 'year', 'legacy scanDateCheckDays: 7 phải tự chuyển sang year');
    assert.strictEqual(w.eval('appMeta.scanDateCheckDays'), -1);
    const migZero = w.eval(`(() => {
      localStorage.setItem('labentry.meta.v1', JSON.stringify({ scanDateCheckDays: 0 }));
      loadMeta();
      const res = { mode: appMeta.scanDateMode, days: appMeta.scanDateCheckDays };
      localStorage.setItem('labentry.meta.v1', JSON.stringify({ scanDateMode: 'year' }));
      loadMeta();
      return res;
    })()`);
    assert.deepStrictEqual(Object.assign({}, migZero), { mode: '0', days: 0 });

    /* 2) Kiểm tra ngày YYMMDD: mã cũ hợp lệ cùng năm 2026 (2608123655 -> 12/08/2026) phải cho qua */
    const pastSameYear = w.eval("analyzeScanCodeDate('2608123655', new Date(2026, 11, 8))");
    assert.strictEqual(pastSameYear.ok, true, '2608123655 vào ngày 08/12/2026 cùng năm phải hợp lệ');
    const wrongYear = w.eval("analyzeScanCodeDate('2508123655', new Date(2026, 11, 8))");
    assert.strictEqual(wrongYear.ok, false);
    assert.strictEqual(wrongYear.reason, 'year-mismatch');
    const futDay = w.eval("analyzeScanCodeDate('2612153655', new Date(2026, 11, 8))");
    assert.strictEqual(futDay.ok, false);
    assert.strictEqual(futDay.reason, 'future-date');
    const nyGrace = w.eval("analyzeScanCodeDate('2612310001', new Date(2027, 0, 2))");
    assert.strictEqual(nyGrace.ok, true, 'quá giao thừa <= 7 ngày vẫn hợp lệ');
    const strict7 = w.eval("analyzeScanCodeDate('2608123655', new Date(2026, 11, 8), 7)");
    assert.strictEqual(strict7.ok, false);
    assert.strictEqual(strict7.reason, 'stale-date');
    assert.strictEqual(strict7.diffDays, 118);

    /* 3) Smart Scan: Đổi loại trực tiếp, không gọi getUserMedia khi minimize, danh sách đúng thứ tự giờ phút giây */
    let gumCalls = 0;
    w.navigator.mediaDevices = { getUserMedia: async () => { gumCalls += 1; throw new Error('NotReadableError'); } };
    w.BarcodeDetector = class {};
    const calls = [];
    w.LabScannerNative = {
      isAvailable: () => true,
      open: (j) => { calls.push(['open', JSON.parse(j)]); return 'OK'; },
      close: () => { calls.push(['close']); },
      setPaused: (p) => { calls.push(['paused', p]); },
      setStatus: (m, k, c, t) => { calls.push(['status', m, k, c, t]); },
    };
    w.eval("openScanner('today')");
    const openArg = calls.find((x) => x[0] === 'open')[1];
    assert.strictEqual(openArg.canSwitchType, true);
    assert.strictEqual(openArg.showList, true);
    assert.ok(Array.isArray(openArg.types) && openArg.types.length > 1, 'truyền đủ danh sách loại xét nghiệm qua native');
    assert.ok(openArg.typeId, 'truyền typeId hiện tại qua native');
    assert.ok(d.getElementById('scan-frame').classList.contains('hidden'), 'ẩn #scan-frame khi native mở');
    assert.strictEqual(gumCalls, 0);

    w.eval("window.__labNativeScanEvent({ type: 'select-type', typeId: 'mau-an', typeName: 'Máu ẩn' })");
    assert.strictEqual(d.getElementById('scanner-type-select').value, 'mau-an', 'đổi loại cập nhật dropdown trên web');
    assert.strictEqual(w.eval('nativeScanActive'), true, 'vẫn giữ nguyên chế độ native');
    assert.strictEqual(gumCalls, 0);

    /* Chèn thử 2 mẫu lệch thứ tự thời gian (khác >=2 ký tự để không kích hoạt cảnh báo gần-trùng) */
    const cLater = todayCode('9101');
    const cEarlier = todayCode('9202');
    w.eval(`(() => {
      acceptScanCode(${JSON.stringify(cLater)}, { recognized: true, fromCamera: true });
      acceptScanCode(${JSON.stringify(cEarlier)}, { recognized: true, fromCamera: true });
      scannerState.items[0].at = '2026-12-08T10:05:00+07:00';
      scannerState.items[1].at = '2026-12-08T10:01:02+07:00';
    })()`);
    w.eval("window.__labNativeScanEvent({ type: 'open-list' })");
    assert.ok(!d.getElementById('session-modal').classList.contains('hidden'), 'open-list mở danh sách mẫu đã quét');
    const lis = [...d.querySelectorAll('#session-list li')];
    assert.strictEqual(lis.length, 2);
    assert.ok(lis[0].textContent.startsWith('1.') && lis[0].textContent.includes(cEarlier) && lis[0].textContent.includes('10:01:02'), 'mẫu nhận sớm hơn lên đầu (1.)');
    assert.ok(lis[1].textContent.startsWith('2.') && lis[1].textContent.includes(cLater) && lis[1].textContent.includes('10:05:00'), 'mẫu nhận sau đứng dưới (2.)');

    w.eval("window.__labNativeScanEvent({ type: 'back-while-paused' })");
    assert.ok(d.getElementById('session-modal').classList.contains('hidden'), 'Back khi đang xem danh sách sẽ đóng modal');
    assert.ok(calls.some((x) => x[0] === 'paused' && x[1] === false), 'đóng danh sách tự mở lại HUD Quét thông minh');

    const opensBeforeMin = calls.filter((x) => x[0] === 'open').length;
    w.eval("window.__labNativeScanEvent({ type: 'minimize' })");
    assert.strictEqual(gumCalls, 0, 'minimize từ native KHÔNG được mở camera web (tránh NotReadableError)');
    assert.ok(d.getElementById('scan-frame').classList.contains('hidden'));
    d.getElementById('scanner-type-select').value = 'sp';
    d.getElementById('scanner-type-select').dispatchEvent(new w.Event('change'));
    const opensAfterChange = calls.filter((x) => x[0] === 'open').length;
    assert.strictEqual(opensAfterChange, opensBeforeMin + 1, 'đổi loại trên web sau minimize tự mở lại Quét thông minh');

    w.eval('closeScanner()');
    dom125.window.close();
  });

  test('v127: sửa tràn HUD quét Android/web, in tem khay SVG lớn, khay hiện trọn ID 10 số + phát hành nhanh KSK & kiểm tra toàn diện bản in', async () => {
    const cssText = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    const printCssText = fs.readFileSync(path.join(__dirname, '..', 'print.css'), 'utf8');
    const scannerJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabScannerBridge.java'), 'utf8');
    const fileBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabFileBridge.java'), 'utf8');
    const ttsBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabTtsBridge.java'), 'utf8');
    const appJsText = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

    /* 1) HUD quét lần đầu & safe-area + tăng âm lượng TTS */
    assert.ok(ttsBridgeJava.includes('USAGE_ALARM') && ttsBridgeJava.includes('STREAM_ALARM') && ttsBridgeJava.includes('KEY_PARAM_VOLUME') && ttsBridgeJava.includes('setStreamVolume') && ttsBridgeJava.includes('UtteranceProgressListener'),
      'LabTtsBridge.java phải phát TTS qua kênh báo thức với âm lượng tối đa tạm thời và khôi phục sau khi đọc');
    assert.ok(appJsText.includes('u.volume = 1.0'), 'app.js SpeechSynthesisUtterance phải đặt u.volume = 1.0');
    assert.ok(scannerJava.includes('getRootWindowInsets') && scannerJava.includes('requestApplyInsets') && scannerJava.includes('displayCutout') && scannerJava.includes('applyCurrentOverlayInsets'),
      'LabScannerBridge.java phải đọc root insets đồng bộ và yêu cầu requestApplyInsets ngay lần mở đầu');
    assert.ok(cssText.includes('100dvh') && cssText.includes('safe-area-inset-top') && cssText.includes('safe-area-inset-bottom'),
      'styles.css #scanner-modal/.scanner-box phải dùng 100dvh + safe-area-inset-top/bottom');
    assert.ok(!/\.tray-cell\s+\.tc-id\s*\{[^}]*text-overflow:\s*ellipsis/.test(cssText),
      '.tray-cell .tc-id không được cắt cụt ID bằng ellipsis');
    assert.ok(printCssText.includes('print-color-adjust: exact') && printCssText.includes('body.dark'),
      'print.css phải ép nền sáng khi body.dark và giữ exact print colors');
    assert.ok(fileBridgeJava.includes('printWithOptions') && fileBridgeJava.includes('ISO_A5') && fileBridgeJava.includes('asLandscape'),
      'LabFileBridge.java phải hỗ trợ khổ giấy/hướng in qua printWithOptions');

    const dom127 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV KSK 127', salt: 's127', pinHash: 'h127' }]),
          'labentry.operator.v1': 'KTV KSK 127',
        });
      },
    });
    const w = dom127.window;
    const d = w.document;
    w.alert = () => {};
    w.confirm = () => true;
    w.scrollTo = () => {};
    w.print = () => {};
    w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    w.HTMLMediaElement.prototype.pause = function () {};
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    const $t = (id) => d.getElementById(id);
    const ev = (expr) => w.eval(expr);
    const nativeCalls = [];
    w.LabFileNative = {
      saveFile() { return 'OK'; },
      print() { nativeCalls.push({ legacy: true }); },
      printWithOptions(j) { nativeCalls.push(JSON.parse(j)); },
    };

    /* 2) Khay lưu mẫu: hiện trọn ID 10 ký tự + chuyển chế độ 1 dòng / 2 dòng + phát hành nhanh KSK */
    ev(`(() => {
      store.add({ testId: '2612130001', typeId: 'ksk-nuoc-tieu', results: {} });
      store.add({ testId: '2612130002', typeId: 'ksk-nuoc-tieu', results: {} });
      store.add({ testId: '2612130002', typeId: 'ksk-shmd', results: {} });
      store.add({ testId: '2612130003', typeId: 'cao-tim-nam', results: {} });
      const rRej = store.add({ testId: '2612130004', typeId: 'ksk-nuoc-tieu', results: {} }).record;
      store.update(rRej.uid, { rejectReason: 'khong-du-mau', rejectAt: new Date().toISOString() });
      const tr = LabTrayCore.createTray({ label: 'KSK NT', rows: 2, cols: 5, createdBy: 'KTV KSK 127' }, new Date(), []).tray;
      trays.push(tr);
      saveTrays();
      openTray(tr.code);
      trayPlace('2612130001', {});
      trayPlace('2612130002', {});
      trayPlace('2612130003', {});
      trayPlace('2612130004', {});
      renderTrayDetail();
    })()`);

    let cells = d.querySelectorAll('#tray-grid .tray-cell');
    assert.ok($t('tray-grid').style.gridTemplateColumns.includes('96px'), 'mặc định 1 dòng rộng >=96px cho ID 10 ký tự');
    assert.strictEqual(cells[0].querySelector('.tc-id').textContent, '2612130001', 'ô 0 hiện nguyên 10 ký tự ID');
    assert.strictEqual(cells[1].querySelector('.tc-id').textContent, '2612130002', 'ô 1 hiện nguyên 10 ký tự ID');

    $t('btn-tray-view-compact').click();
    assert.ok($t('tray-grid').classList.contains('compact') && $t('tray-grid').style.gridTemplateColumns.includes('68px'), 'chế độ gọn 2 dòng dùng 68px và giữ đủ 10 ký tự');
    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell')[0].querySelector('.tc-id').textContent, '2612130001');
    $t('btn-tray-view-wide').click();

    /* Bật chế độ Phát hành nhanh KSK -> mặc định suy ra loại ksk-nuoc-tieu từ nhãn khay "KSK NT" */
    assert.ok(!$t('tray-ksk-bar').classList.contains('hidden'), 'hiện thanh phát hành nhanh KSK');
    assert.strictEqual($t('tray-ksk-type').value, 'ksk-nuoc-tieu', 'tự nhận loại KSK nước tiểu từ nhãn khay');
    $t('btn-tray-ksk-mode').click();
    assert.ok($t('btn-tray-ksk-mode').classList.contains('active'));

    /* Chạm 1 lần vào ô 0 (2612130001) -> tự tick Đã có KQ và phát hành ngay */
    d.querySelectorAll('#tray-grid .tray-cell')[0].click();
    const rec1 = ev("store.getAll().find(r => r.testId === '2612130001')");
    assert.ok(rec1 && rec1.releaseAt && rec1.results.nt === 'Đã có KQ', 'chạm 1 lần phát hành ngay mẫu KSK chưa có KQ');
    assert.ok(d.querySelectorAll('#tray-grid .tray-cell')[0].classList.contains('st-cell-released'), 'ô đã phát hành đổi sang nền xanh');

    /* Thử chạm ô 2 (mẫu thường Cạo tìm nấm) và ô 3 (mẫu KSK bị từ chối): KHÔNG được phát hành */
    d.querySelectorAll('#tray-grid .tray-cell')[2].click();
    d.querySelectorAll('#tray-grid .tray-cell')[3].click();
    assert.strictEqual(ev("store.getAll().find(r => r.testId === '2612130003').releaseAt"), null, 'không phát hành nhầm mẫu không phải KSK');
    assert.strictEqual(ev("store.getAll().find(r => r.testId === '2612130004').releaseAt"), null, 'không phát hành mẫu KSK đã từ chối');

    /* Đổi filter sang tất cả KSK -> mẫu 2612130002 có 2 ống KSK -> chạm ô mở panel chọn từng ống */
    setSelect($t('tray-ksk-type'), '');
    d.querySelectorAll('#tray-grid .tray-cell')[1].click();
    assert.ok(!$t('tray-cell-panel').classList.contains('hidden'), 'nhiều ống KSK cùng ID mở panel chi tiết để chọn đúng ống');
    assert.strictEqual($t('tray-cell-panel').querySelectorAll('[data-tcp-ksk]').length, 2, 'panel có nút phát hành nhanh cho cả 2 ống KSK');

    /* Đổi filter về ksk-shmd -> 1-tap trên ô 1 phát hành đúng ống SH-MD mà không đụng ống NT */
    setSelect($t('tray-ksk-type'), 'ksk-shmd');
    d.querySelectorAll('#tray-grid .tray-cell')[1].click();
    assert.ok(ev("store.getAll().find(r => r.testId === '2612130002' && r.typeId === 'ksk-shmd').releaseAt"), 'chọn đúng ống SH-MD để phát hành nhanh 1 chạm');
    assert.strictEqual(ev("store.getAll().find(r => r.testId === '2612130002' && r.typeId === 'ksk-nuoc-tieu').releaseAt"), null, 'ống NT cùng ID không bị phát hành nhầm');

    /* Phát hành tất cả KSK còn lại trên khay */
    setSelect($t('tray-ksk-type'), '');
    $t('btn-tray-ksk-all').click();
    assert.ok(ev("store.getAll().find(r => r.testId === '2612130002' && r.typeId === 'ksk-nuoc-tieu').releaseAt"), 'nút Phát hành tất cả KSK xử lý nốt ống NT còn lại');

    /* 3) In tem khay: xem trước, chọn khổ A4 & 50x30, kiểm tra tham số LabFileNative.printWithOptions */
    $t('btn-tray-print').click();
    assert.ok(!$t('tray-print-modal').classList.contains('hidden'));
    setSelect($t('tray-print-size'), 'a4');
    $t('btn-tray-print-go').click();
    assert.ok($t('tray-page-style').textContent.includes('A4 portrait'));
    assert.ok($t('print-area').querySelector('.tray-label-sheet.tl-a4 #tray-label-svg rect'));
    assert.strictEqual(nativeCalls[nativeCalls.length - 1].pageSize, 'A4');

    $t('btn-tray-print').click();
    setSelect($t('tray-print-size'), '50x30');
    if (!$t('tray-print-fit').checked) $t('tray-print-fit').click();
    $t('btn-tray-print-go').click();
    assert.ok($t('tray-page-style').textContent.includes('50mm 30mm'));
    assert.ok($t('print-area').querySelector('.tray-label-sheet.tl-fit'), 'bật Tự phóng lớn tạo class tl-fit để rõ trên A4 PDF');
    const customPrintCall = nativeCalls[nativeCalls.length - 1];
    assert.strictEqual(customPrintCall.pageSize, 'custom');
    assert.strictEqual(customPrintCall.widthMm, 50);
    assert.strictEqual(customPrintCall.heightMm, 30);

    /* 4) Kiểm tra toàn diện in ấn: thứ tự cột Danh sách, grid3, Sổ tfoot/no-rowspan, chữ ký spread, preview giấy & ẩn mục Sổ */
    ev("switchView('export')");
    $t('btn-printcfg').click();
    assert.ok($t('pcfg-ledger-opts').classList.contains('hidden'), 'kiểu Danh sách phải ẩn 4 tùy chọn riêng của Sổ');
    assert.ok($t('pcfg-doc-barcode-size').disabled, 'chưa tick in mã vạch thì disable ô cỡ mã vạch');
    assert.strictEqual(d.querySelector('#pcfg-columns .pc-width').getAttribute('step'), '0.5', 'ô độ rộng % hỗ trợ step 0.5');
    assert.ok($t('pcfg-paper-badge').textContent.includes('A4 Dọc'), 'badge khổ giấy hiển thị đúng');

    /* Đổi thứ tự cột Danh sách (đưa cột 2 lên vị trí 0) -> lưu, áp dụng lại, xuất/nhập file mẫu đều giữ nguyên thứ tự */
    d.querySelectorAll('#pcfg-columns .pcfg-col')[1].querySelector('.pc-up').click();
    const reorderedFirst = ev('printSettings.columns[0].id');
    assert.strictEqual(reorderedFirst, 'testId', 'nút ↑ đổi được thứ tự cột Danh sách');
    const normalizedKeepOrder = ev('normalizePrintSettings(JSON.parse(JSON.stringify(printSettings))).columns[0].id');
    assert.strictEqual(normalizedKeepOrder, 'testId', 'normalizePrintSettings KHÔNG được reset thứ tự cột Danh sách');

    /* Khổ A5 Ngang Lề hẹp cập nhật preview & printWithOptions */
    setSelect($t('pcfg-pagesize'), 'A5');
    setSelect($t('pcfg-orient'), 'landscape');
    setSelect($t('pcfg-margin'), 'narrow');
    assert.ok($t('pcfg-preview').classList.contains('pv-A5') && $t('pcfg-preview').classList.contains('pv-landscape') && $t('pcfg-preview').classList.contains('pv-m-narrow'));
    assert.ok($t('pcfg-paper-badge').textContent.includes('A5 Ngang · Lề 10mm'));
    $t('btn-pcfg-print').click();
    const sheetPrintCall = nativeCalls[nativeCalls.length - 1];
    assert.strictEqual(sheetPrintCall.pageSize, 'A5');
    assert.strictEqual(sheetPrintCall.orient, 'landscape');
    assert.strictEqual(sheetPrintCall.marginMm, 10);

    /* Chữ ký 2 ô giữa tự dàn đều (.spread), grid3 logo phải, và Sổ ẩn cột giai đoạn bỏ rowspan=2 + có tfoot */
    const sigHtml = ev("(function(){ const s = normalizePrintSettings(null); s.sigs[0].on=true; s.sigs[1].on=true; return sheetSigHtml(s); })()");
    assert.ok(sigHtml.includes('sh-sig-group g-center spread'), 'nhiều ô chữ ký giữa phải dàn đều (.spread)');
    const g3Html = ev("(function(){ const s = normalizePrintSettings(null); s.logo='data:image/png;base64,AA=='; s.headerLayout='grid3'; s.logoPos='right'; return renderSheet(s, sampleSheetRecords(), {}); })()");
    assert.ok(g3Html.includes('sh-right"><img class="sh-logo'), 'grid3 logoPos=right đặt logo vào cột phải');
    const lgNoStage = ev("(function(){ const s = normalizePrintSettings(null); s.style='ledger'; s.ledgerColumns = s.ledgerColumns.map(c => Object.assign({}, c, { visible: ['sid', 'type'].includes(c.id) })); return renderSheet(s, sampleSheetRecords(), {}); })()");
    assert.ok(!lgNoStage.includes('rowspan="2"'), 'tờ Sổ khi tắt hết cột giai đoạn không gắn rowspan=2 dư thừa');
    assert.ok(lgNoStage.includes('class="sh-close"'), 'tờ Sổ có tfoot đóng khung cuối bảng mỗi trang');
    assert.ok(ev("sampleSheetRecords()[0].resultAt"), 'dữ liệu xem trước có resultAt');

    dom127.window.close();
  });

  test('v128: đọc voice ngầm Android khi thu nhỏ, lọc KSK trên khay khi 0 mẫu & thu vừa màn hình xem trước bản in', async () => {
    const manifestXml = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    const alarmServiceJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmService.java'), 'utf8');
    const alarmBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmBridge.java'), 'utf8');
    const alarmReceiverJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmReceiver.java'), 'utf8');
    const mainActivityJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'MainActivity.java'), 'utf8');
    const androidGradle = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'build.gradle'), 'utf8');

    /* 1) Hạ tầng native Android đọc TTS khi app thu nhỏ/đóng */
    assert.ok(manifestXml.includes('FOREGROUND_SERVICE_MEDIA_PLAYBACK') && manifestXml.includes('.LabAlarmService') && manifestXml.includes('vn.labentry.app.ALARM_DISMISS'),
      'AndroidManifest.xml phải khai báo quyền FGS mediaPlayback, LabAlarmService và ALARM_DISMISS');
    assert.ok(alarmServiceJava.includes('USAGE_ALARM') && alarmServiceJava.includes('STREAM_ALARM') && alarmServiceJava.includes('PARTIAL_WAKE_LOCK') && alarmServiceJava.includes('ToneGenerator') && alarmServiceJava.includes('stopNow'),
      'LabAlarmService.java phải đọc TTS trên luồng báo thức, giữ wake lock, phát bíp và hỗ trợ stopNow');
    assert.ok(alarmBridgeJava.includes('ACTION_DISMISS') && alarmBridgeJava.includes('repeatSegments') && alarmBridgeJava.includes('cancelAndClear'),
      'LabAlarmBridge.java phải lưu metadata đọc ngầm + lặp và hủy gọn theo ID');
    assert.ok(alarmReceiverJava.includes('CHANNEL_VOICE_ID') && alarmReceiverJava.includes('startForegroundService') && alarmReceiverJava.includes('isForeground'),
      'LabAlarmReceiver.java phải khởi chạy LabAlarmService khi app không ở foreground và dùng kênh voice không chuông đè');
    assert.ok(mainActivityJava.includes('isForeground') && mainActivityJava.includes('LabAlarmService.stopNow'),
      'MainActivity.java phải cập nhật trạng thái foreground và dừng giọng đọc ngầm khi mở app');
    assert.ok(/versionCode\s+(?:1[1-9]|[2-9]\d)/.test(androidGradle) && /1\.0\.0-trial(?:1[1-9]|[2-9]\d)/.test(androidGradle),
      'build.gradle phải ở versionCode >= 11 / trial >= 11');

    const dom128 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV 128', salt: 's128', pinHash: 'h128' }]),
          'labentry.operator.v1': 'KTV 128',
        });
      },
    });
    const w = dom128.window;
    const d = w.document;
    w.alert = () => {};
    w.confirm = () => true;
    w.scrollTo = () => {};
    w.print = () => {};
    w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    w.HTMLMediaElement.prototype.pause = function () {};
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    const $t = (id) => d.getElementById(id);
    const ev = (expr) => w.eval(expr);
    const setSelect = (el, val) => {
      el.value = val;
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
    };

    const alarmSyncs = [];
    w.LabAlarmNative = {
      syncAll(json) { alarmSyncs.push(JSON.parse(json)); return 'OK'; },
      openExactAlarmSettings() {},
    };

    /* 2) Đồng bộ lịch đọc tới giờ + quá giờ + visibilitychange thu nhỏ */
    $t('chk-speak-due').click();
    $t('chk-speak-overdue').click();
    ev(`(() => {
      const now = Date.now();
      const rDue = store.add({ testId: '2612140001', typeId: 'mau-an', results: {} }, new Date(now - 5 * 60000)).record;
      toggleTimer(rDue.uid);
      store.add({ testId: '2612140002', typeId: 'cao-tim-nam', results: {} }, new Date(now - 70 * 60000));
      syncNativeAlarms();
    })()`);
    let latestAlarms = alarmSyncs[alarmSyncs.length - 1] || [];
    const dueItem = latestAlarms.find((a) => !a.id.startsWith('overdue:'));
    const ovFuture = latestAlarms.find((a) => a.id.startsWith('overdue:') && a.id !== 'overdue:batch');
    assert.ok(dueItem && dueItem.speak === true && Array.isArray(dueItem.segments) && dueItem.segments.length >= 2 && dueItem.repeatMs === 120000,
      'syncNativeAlarms phải gửi danh sách đoạn đọc tiếng Việt + chu kỳ lặp cho mẫu hẹn giờ khi bật voice');
    assert.ok(ovFuture && ovFuture.speak === true && ovFuture.kind === 'overdue',
      'syncNativeAlarms phải đặt mốc đọc quá hạn 60 phút cho mẫu đang chờ khi bật nhắc quá hạn');

    let isHidden = true;
    Object.defineProperty(d, 'hidden', { configurable: true, get: () => isHidden });
    d.dispatchEvent(new w.Event('visibilitychange'));
    latestAlarms = alarmSyncs[alarmSyncs.length - 1] || [];
    const ovBatch = latestAlarms.find((a) => a.id === 'overdue:batch');
    assert.ok(ovBatch && ovBatch.speak === true && ovBatch.kind === 'overdue' && ovBatch.segments.length >= 1,
      'khi thu nhỏ app (document.hidden), syncNativeAlarms phải đặt hẹn đọc ngầm các mẫu đã quá hạn');
    isHidden = false;

    /* 3) Lọc KSK trên khay: chọn loại KSK không có mẫu -> khay hiện trống đúng loại đó */
    ev(`(() => {
      store.add({ testId: '2612140011', typeId: 'ksk-nuoc-tieu', results: {} });
      store.add({ testId: '2612140012', typeId: 'ksk-nuoc-tieu', results: {} });
      store.add({ testId: '2612140012', typeId: 'ksk-shmd', results: {} });
      store.add({ testId: '2612140013', typeId: 'cao-tim-nam', results: {} });
      const tr = LabTrayCore.createTray({ label: 'Khay KSK tổng hợp', rows: 2, cols: 4, createdBy: 'KTV 128' }, new Date(), []).tray;
      trays.push(tr);
      saveTrays();
      openTray(tr.code);
      trayPlace('2612140011', {});
      trayPlace('2612140012', {});
      trayPlace('2612140013', {});
      renderTrayDetail();
    })()`);

    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell.filled').length, 3, 'mặc định khay hỗn hợp hiện đủ 3 mẫu đang cắm');
    setSelect($t('tray-ksk-type'), 'ksk-ctm');
    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell.filled').length, 0, 'chọn loại KSK chưa có mẫu trên khay -> không hiện mẫu nào');
    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell[data-tray-filtered-out="1"]').length, 3, 'các ô khác loại đều ẩn ID thành ô trống');
    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell')[0].querySelector('.tc-id').textContent, '·');
    assert.ok($t('tray-ksk-stats').textContent.includes('Không có mẫu') && $t('tray-ksk-stats').textContent.includes('ẩn 3 mẫu khác'));
    assert.ok(!$t('btn-tray-ksk-clear-filter').classList.contains('hidden'), 'hiện nút Hiện tất cả khi đang lọc loại KSK');
    d.querySelectorAll('#tray-grid .tray-cell')[0].click();
    assert.ok($t('tray-cell-panel').classList.contains('hidden'), 'chạm vào ô đang bị ẩn do lọc không mở panel của mẫu khác loại');

    setSelect($t('tray-ksk-type'), 'ksk-shmd');
    const filledShmd = d.querySelectorAll('#tray-grid .tray-cell.filled');
    assert.strictEqual(filledShmd.length, 1, 'chọn ksk-shmd chỉ hiện đúng 1 mẫu khớp loại SH-MD');
    assert.strictEqual(filledShmd[0].querySelector('.tc-id').textContent, '2612140012');

    $t('btn-tray-ksk-clear-filter').click();
    assert.strictEqual($t('tray-ksk-type').value, '', 'bấm Hiện tất cả trả bộ lọc về toàn khay');
    assert.strictEqual(d.querySelectorAll('#tray-grid .tray-cell.filled').length, 3, 'trả về đủ 3 mẫu trên khay');

    /* 4) Khung xem trước bản in: tính đúng kích thước giấy và tự thu tỷ lệ khi khung điện thoại hẹp */
    assert.strictEqual(ev("pcfgPaperWidthPx('A4', 'portrait')"), 794);
    assert.strictEqual(ev("pcfgPaperWidthPx('A4', 'landscape')"), 1123);
    assert.strictEqual(ev("pcfgPaperWidthPx('A5', 'portrait')"), 559);
    assert.strictEqual(ev("pcfgPaperWidthPx('A5', 'landscape')"), 794);

    ev("switchView('export')");
    $t('btn-printcfg').click();
    setSelect($t('pcfg-style'), 'ledger');
    setSelect($t('pcfg-pagesize'), 'A4');
    setSelect($t('pcfg-orient'), 'landscape');

    const wrapEl = $t('pcfg-preview-wrap');
    const pvEl = $t('pcfg-preview');
    const stageEl = $t('pcfg-preview-stage');
    Object.defineProperty(wrapEl, 'clientWidth', { configurable: true, get: () => 340 });
    Object.defineProperty(pvEl, 'scrollWidth', { configurable: true, get: () => 1123 });
    Object.defineProperty(pvEl, 'offsetHeight', { configurable: true, get: () => 620 });
    ev('scalePrintPreview()');
    assert.ok(wrapEl.classList.contains('pv-fit'), 'chế độ mặc định bật pv-fit không tràn khung');
    assert.ok(pvEl.style.transform.startsWith('scale('), 'xem trước trên màn hình hẹp dùng CSS transform scale vừa khung');
    assert.ok(parseFloat(stageEl.style.width) <= 340, 'chiều rộng stage sau scale không vượt quá khung xem 340px');
    assert.strictEqual($t('btn-pcfg-zoom').textContent, '100%');

    $t('btn-pcfg-zoom').click();
    assert.strictEqual($t('btn-pcfg-zoom').textContent, 'Vừa khung');
    assert.strictEqual($t('btn-pcfg-zoom').getAttribute('aria-pressed'), 'true');
    assert.strictEqual(pvEl.style.transform, 'none', 'chế độ 100% hiển thị đúng kích thước giấy thật');
    assert.strictEqual(stageEl.style.width, '1123px');
    $t('btn-pcfg-zoom').click();
    assert.ok(parseFloat(stageEl.style.width) <= 340, 'bấm Vừa khung thu lại gọn trong 340px');

    dom128.window.close();
  });

  test('v129: dừng lặp voice khi mở form/chạm chuông & Phát hành liên tục bằng giọng đọc', async () => {
    const alarmServiceJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmService.java'), 'utf8');
    const alarmBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmBridge.java'), 'utf8');
    const alarmReceiverJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmReceiver.java'), 'utf8');
    const mainActivityJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'MainActivity.java'), 'utf8');
    const ttsBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabTtsBridge.java'), 'utf8');
    const androidGradle = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'build.gradle'), 'utf8');

    assert.ok(!alarmServiceJava.includes('pass < 2') && alarmServiceJava.includes('buildOpenAppIntent'), 'LabAlarmService chỉ đọc 1 lượt mỗi lần nổ chuông và gắn intent mở mẫu');
    assert.ok(alarmReceiverJava.includes('buildOpenAppIntent') && alarmReceiverJava.includes('EXTRA_FROM_ALARM_TAP'), 'LabAlarmReceiver gắn ID/loại mẫu khi bấm thông báo');
    assert.ok(alarmBridgeJava.includes('consumePendingAlarmTap') && alarmBridgeJava.includes('dismissAlarm'), 'LabAlarmBridge hỗ trợ consumePendingAlarmTap và dismissAlarm');
    assert.ok(mainActivityJava.includes('onNewIntent') && mainActivityJava.includes('__onNativeAlarmTap') && mainActivityJava.includes('setWebView'), 'MainActivity bắt chạm thông báo kể cả onNewIntent và gắn WebView TTS');
    assert.ok(ttsBridgeJava.includes('speakSegmentsTracked') && ttsBridgeJava.includes('__onNativeTtsEvent') && ttsBridgeJava.includes('USAGE_MEDIA'), 'LabTtsBridge hỗ trợ đọc có callback tiến độ theo đoạn');
    assert.ok(/versionCode\s+(?:1[2-9]|[2-9]\d)/.test(androidGradle) && /1\.0\.0-trial(?:1[2-9]|[2-9]\d)/.test(androidGradle));

    const dom129 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV 129', salt: 's129', pinHash: 'h129' }]),
          'labentry.operator.v1': 'KTV 129',
        });
      },
    });
    const w = dom129.window;
    const d = w.document;
    w.alert = () => {};
    w.confirm = () => true;
    w.scrollTo = () => {};
    w.print = () => {};
    w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    w.HTMLMediaElement.prototype.pause = function () {};
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    const $t = (id) => d.getElementById(id);
    const ev = (expr) => w.eval(expr);
    const setSelect = (el, val) => {
      el.value = val;
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
    };

    const dismissed = [];
    const speakAlertCalls = [];
    const trackedCalls = [];
    let ttsStopCount = 0;
    w.LabAlarmNative = {
      syncAll() { return 'OK'; },
      dismissAlarm(id) { dismissed.push(id); },
      consumePendingAlarmTap() { return ''; },
      openExactAlarmSettings() {},
    };
    w.LabTtsNative = {
      isAvailable: () => true,
      speak: () => 'OK',
      speakSegments: (j) => { speakAlertCalls.push(JSON.parse(j)); return 'OK'; },
      speakSegmentsTracked: (j, token, boost) => { trackedCalls.push({ list: JSON.parse(j), token, boost }); return 'OK'; },
      stop: () => { ttsStopCount += 1; },
    };

    $t('chk-speak-due').click();
    $t('chk-speak-overdue').click();
    const ids = ev(`(() => {
      const now = Date.now();
      const rDue = store.add({ testId: '2612140020', typeId: 'mau-an', results: {} }, new Date(now - 25 * 60000)).record;
      store.update(rDue.uid, { timerEndsAt: new Date(now - 20000).toISOString() });
      const rOv = store.add({
        testId: '2612140021', typeId: 'soi-tuoi-huyet-trang',
        results: { nam: '(++)', tapTrung: '(+)' },
        note: 'Mẫu có nấm nhiều'
      }, new Date(now - 80 * 60000)).record;
      const r2 = store.add({
        testId: '2612140022', typeId: 'mau-an',
        results: { ketQua: 'Âm tính' }
      }, new Date(now - 10 * 60000)).record;
      return { dueUid: rDue.uid, ovUid: rOv.uid, secondUid: r2.uid };
    })()`);

    /* 1) Sửa lặp voice: mở form mẫu tới giờ -> tắt giọng + đánh dấu đã nhận -> timerTick không lặp lại */
    ev('timerTick()');
    const beforeStopCount = speakAlertCalls.length;
    assert.ok(beforeStopCount >= 1);
    ev('openForm("' + ids.dueUid + '")');
    assert.ok(ttsStopCount >= 1 && dismissed.includes(ids.dueUid), 'mở form mẫu tới giờ phải dừng TTS và hủy báo thức');
    ev('leaveForm(); spokenDueAt.clear(); timerTick();');
    const repeatedDue = speakAlertCalls.slice(beforeStopCount).some((c) => JSON.stringify(c).includes('0 0 2 0'));
    assert.ok(!repeatedDue, 'sau khi user đã mở form mẫu tới giờ, voice KHÔNG lặp lại mã đó nữa');

    /* Chạm thông báo báo thức tới giờ / quá hạn -> dừng lặp + mở đúng form / xem mẫu */
    ev('__onNativeAlarmTap("' + ids.dueUid + '", "due")');
    assert.ok(!$t('view-form').classList.contains('hidden') && ev('formState.uid') === ids.dueUid, 'chạm chuông mẫu tới giờ mở thẳng form');
    ev('switchView("manage"); setManagePanel("pending");');
    ev('__onNativeAlarmTap("overdue:' + ids.ovUid + '", "overdue")');
    assert.ok(!$t('summary-modal').classList.contains('hidden') && ev('summaryUid') === ids.ovUid, 'chạm thông báo quá hạn mở đúng trang xem/phát hành');
    assert.ok(dismissed.includes('overdue:' + ids.ovUid));
    $t('btn-summary-close').click();

    /* 2) Phát hành liên tục bằng giọng đọc: chuẩn hóa chữ ký hiệu + lọc trường âm tính + luồng đọc/đếm ngược/hoàn tác */
    assert.strictEqual(ev("formatResultValueForSpeech('(++)', { type: 'chips' })"), 'hai cộng');
    assert.strictEqual(ev("formatResultValueForSpeech('5-10/QT', { type: 'text' })"), '5 đến 10 trên quang trường');
    const segPos = ev("buildVoiceReleaseSegments(store.getByUid('" + ids.ovUid + "'), { rate: 0.9, idPauseMs: 2500, fieldPauseMs: 1200, readAllFields: false, repeatId: false })");
    assert.ok(segPos.segments.some((s) => s.text.includes('Nấm: hai cộng')) && segPos.segments.some((s) => s.text.includes('Các chỉ số khác âm tính')),
      'mặc định đọc trường dương tính rồi tóm tắt các chỉ số khác âm tính');
    const segAll = ev("buildVoiceReleaseSegments(store.getByUid('" + ids.ovUid + "'), { rate: 0.9, idPauseMs: 2500, fieldPauseMs: 1200, readAllFields: true, repeatId: false })");
    assert.ok(!segAll.segments.some((s) => s.text.includes('Các chỉ số khác')) && segAll.segments.some((s) => s.text.includes('Clue cell: âm tính')),
      'khi bật đọc đầy đủ phải đọc từng trường âm tính');

    $t('btn-voice-release').click();
    assert.ok(!$t('view-voicerelease').classList.contains('hidden') && $t('vr-progress').textContent === '1/2');
    $t('btn-vr-play').click();
    assert.strictEqual(trackedCalls.length, 1);
    assert.strictEqual(trackedCalls[0].boost, true, 'phát hành giọng đọc mặc định bật tăng âm lượng tối đa');
    const tk1 = trackedCalls[0].token;
    const namIdx = trackedCalls[0].list.findIndex((s) => s.rowKey === 'nam');
    ev('__onNativeTtsEvent("' + tk1 + '", ' + namIdx + ', "start")');
    assert.ok(d.querySelector('[data-vr-row="nam"]').classList.contains('vr-row-active'), 'tô sáng đúng trường đang đọc');
    ev('__onNativeTtsEvent("' + tk1 + '", ' + (trackedCalls[0].list.length - 1) + ', "done")');
    assert.ok(!$t('vr-countdown-wrap').classList.contains('hidden'), 'đọc xong chuyển sang đếm ngược trước khi tự phát hành');

    /* Chuyển sang chế độ Chờ bấm "Xong & Tiếp" rồi phát hành + tự chuyển sang mẫu 2/2 */
    setSelect($t('vr-mode'), 'manual');
    assert.ok($t('vr-countdown-wrap').classList.contains('hidden'));
    $t('btn-vr-release-next').click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + ids.ovUid + "'))"), 'released', 'bấm Phát hành & Tiếp phát hành mẫu 1');
    assert.strictEqual($t('vr-progress').textContent, '2/2', 'tự chuyển sang mẫu tiếp theo 2/2');
    assert.strictEqual(trackedCalls.length, 2, 'tự động đọc luôn mẫu tiếp theo');

    /* Hoàn tác mẫu vừa phát hành -> quay về chưa phát hành */
    assert.ok(!$t('btn-vr-undo').disabled);
    $t('btn-vr-undo').click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + ids.ovUid + "'))"), 'pending-release', 'hoàn tác đưa mẫu vừa phát hành về Chờ phát hành');

    /* Bỏ qua mẫu 1 -> không phát hành, sang mẫu 2 -> phát hành hết danh sách */
    $t('btn-vr-skip').click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + ids.ovUid + "'))"), 'pending-release', 'bỏ qua giữ nguyên mẫu ở Chờ phát hành');
    $t('btn-vr-release-next').click();
    assert.strictEqual(ev("store.statusOf(store.getByUid('" + ids.secondUid + "'))"), 'released', 'phát hành nốt mẫu thứ 2');
    assert.ok(!$t('vr-empty').classList.contains('hidden'), 'xong hết hàng chờ hiện màn hình hoàn thành');

    dom129.window.close();
  });

  test('v130: đọc 4 số cuối khi trùng ngày hiện tại, đọc kèm ngày khi khác ngày, đọc nguyên dãy với ID khác & tăng âm lượng native TTS', async () => {
    const voiceBoostJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabVoiceBoost.java'), 'utf8');
    const ttsBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabTtsBridge.java'), 'utf8');
    const alarmServiceJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabAlarmService.java'), 'utf8');
    const androidGradle = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'build.gradle'), 'utf8');

    assert.ok(voiceBoostJava.includes('LoudnessEnhancer') && voiceBoostJava.includes('AudioTrack') && voiceBoostJava.includes('tanh') && voiceBoostJava.includes('parseAndBoostWav'),
      'LabVoiceBoost.java phải chuẩn hóa RMS PCM bằng soft-knee tanh + LoudnessEnhancer qua AudioTrack');
    assert.ok(ttsBridgeJava.includes('synthesizeToFile') && ttsBridgeJava.includes('AUDIOFOCUS_GAIN_TRANSIENT') && ttsBridgeJava.includes('LabVoiceBoost.playBoostedPcm'),
      'LabTtsBridge.java phải tổng hợp WAV để tăng âm lượng qua LabVoiceBoost và xin AUDIOFOCUS_GAIN_TRANSIENT');
    assert.ok(alarmServiceJava.includes('synthesizeToFile') && alarmServiceJava.includes('AUDIOFOCUS_GAIN_TRANSIENT') && alarmServiceJava.includes('LabVoiceBoost.playBoostedPcm'),
      'LabAlarmService.java phải đọc báo thức ngầm qua LabVoiceBoost + AUDIOFOCUS_GAIN_TRANSIENT');
    assert.ok(/versionCode\s+(?:1[3-9]|[2-9]\d)/.test(androidGradle) && /1\.0\.0-trial(?:1[3-9]|[2-9]\d)/.test(androidGradle),
      'build.gradle phải ở versionCode >= 13 / trial >= 13');

    const dom130 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV 130', salt: 's130', pinHash: 'h130' }]),
          'labentry.operator.v1': 'KTV 130',
        });
      },
    });
    const w = dom130.window;
    const d = w.document;
    w.alert = () => {};
    w.confirm = () => true;
    w.scrollTo = () => {};
    w.print = () => {};
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    const $t = (id) => d.getElementById(id);
    const ev = (expr) => w.eval(expr);
    const trackedCalls = [];
    w.LabAlarmNative = { syncAll: () => 'OK', dismissAlarm: () => {}, consumePendingAlarmTap: () => '', openExactAlarmSettings: () => {} };
    w.LabTtsNative = {
      isAvailable: () => true,
      speak: () => 'OK',
      speakSegments: () => 'OK',
      speakSegmentsTracked: (j, token, boost) => { trackedCalls.push({ list: JSON.parse(j), token, boost }); return 'OK'; },
      stop: () => {},
    };

    /* 1) Quy tắc đọc ID mẫu với mốc ngày giả lập 16/12/2026 (prefix 261216) */
    const sToday10 = ev("buildTestIdSpeechSegments('2612164734', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sToday10.length, 1);
    assert.strictEqual(sToday10[0].text, '4 7 3 4', '10 số trùng ngày hiện tại chỉ đọc 4 số cuối');

    const sToday64 = ev("buildTestIdSpeechSegments('261216-4734', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sToday64.length, 1);
    assert.strictEqual(sToday64[0].text, '4 7 3 4', '6-4 trùng ngày hiện tại chỉ đọc 4 số cuối');

    const sDiffSameYear = ev("buildTestIdSpeechSegments('2612144734', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sDiffSameYear.length, 2);
    assert.strictEqual(sDiffSameYear[0].text, '4 7 3 4');
    assert.strictEqual(sDiffSameYear[1].text, 'ngày 14 tháng 12', '10 số khác ngày cùng năm đọc 4 số cuối + ngày tháng');

    const sDiffYear = ev("buildTestIdSpeechSegments('2512144734', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sDiffYear.length, 2);
    assert.strictEqual(sDiffYear[0].text, '4 7 3 4');
    assert.strictEqual(sDiffYear[1].text, 'ngày 14 tháng 12 năm 2025', '10 số khác năm đọc kèm năm');

    const sId4Today = ev("buildTestIdSpeechSegments('4734', { recordDate: new Date(2026, 11, 16), nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sId4Today.length, 1);
    assert.strictEqual(sId4Today[0].text, '4 7 3 4', 'ID 4 số tạo trong ngày hôm nay chỉ đọc 4 số');

    const sId4Diff = ev("buildTestIdSpeechSegments('4734', { recordDate: new Date(2026, 11, 14), nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sId4Diff.length, 2);
    assert.strictEqual(sId4Diff[0].text, '4 7 3 4');
    assert.strictEqual(sId4Diff[1].text, 'ngày 14 tháng 12', 'ID 4 số khác ngày tạo đọc kèm ngày xét nghiệm');

    const sDoc = ev("buildTestIdSpeechSegments('B24-0008458', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sDoc.length, 3);
    assert.strictEqual(sDoc[0].text, 'B 2 4');
    assert.strictEqual(sDoc[2].text, '8 4 5 8', 'mã hồ sơ kiểu khác vẫn đọc nguyên dãy');

    const sOther = ev("buildTestIdSpeechSegments('XN-001', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sOther[0].text, 'XN-001', 'kiểu ID chữ-số khác đọc nguyên dãy');

    const sBadDate = ev("buildTestIdSpeechSegments('9999991234', { nowDate: new Date(2026, 11, 16) })");
    assert.strictEqual(sBadDate.length, 2);
    assert.strictEqual(sBadDate[0].text, '9 9 9 9 9 9', '10 số nhưng ngày không hợp lệ đọc nguyên dãy');

    /* 2) Kiểm tra trong thông báo tới giờ, quá hạn & phát hành giọng đọc */
    const nowReal = new Date();
    const yestReal = new Date(nowReal.getTime() - 2 * 86400000);
    const p2 = (n) => String(n).padStart(2, '0');
    const todayPfx = String(nowReal.getFullYear()).slice(-2) + p2(nowReal.getMonth() + 1) + p2(nowReal.getDate());
    const yestPfx = String(yestReal.getFullYear()).slice(-2) + p2(yestReal.getMonth() + 1) + p2(yestReal.getDate());

    const dueToday = ev("buildDueSpeechSegments([{ testId: '" + todayPfx + "1122', typeId: 'mau-an', createdAt: new Date().toISOString() }], false)");
    assert.ok(dueToday.some((s) => s.text === 'Mẫu 1 1 2 2') && !dueToday.some((s) => s.text.includes(todayPfx.split('').join(' '))),
      'thông báo tới giờ mặc định chỉ đọc 4 số cuối khi trùng ngày');

    const ovPast = ev("buildOverdueSpeechSegments([{ testId: '" + yestPfx + "3344', typeId: 'mau-an', createdAt: new Date(Date.now() - 2 * 86400000).toISOString() }])");
    assert.ok(ovPast.some((s) => s.text === 'Mẫu 3 3 4 4') && ovPast.some((s) => s.text.startsWith('ngày ')),
      'thông báo quá hạn khác ngày tự động đọc 4 số cuối kèm ngày xét nghiệm');

    const rPastVr = ev("store.add({ testId: '" + yestPfx + "5566', typeId: 'mau-an', results: { ketQua: 'Âm tính' } }, new Date(Date.now() - 2 * 86400000)).record");
    const vrSegs = ev("buildVoiceReleaseSegments(store.getByUid('" + rPastVr.uid + "'), { rate: 0.9, idPauseMs: 2500, fieldPauseMs: 1200, readAllFields: false, repeatId: true })");
    assert.ok(vrSegs.segments.some((s) => s.text === 'Mẫu 5 5 6 6') && vrSegs.segments.filter((s) => s.text.startsWith('ngày ')).length === 2,
      'phát hành giọng đọc lặp ID 2 lần cho mẫu khác ngày giữ cả 4 số cuối và ngày');

    /* 3) Tùy chọn rút gọn 4 số & tăng âm lượng loa trong UI */
    $t('btn-voice-release').click();
    assert.ok(d.querySelector('.vr-date-pill'), 'thẻ phát hành giọng đọc hiện nhãn ngày cho mẫu khác ngày hôm nay');
    assert.strictEqual($t('vr-loud-boost').checked, true);
    $t('vr-loud-boost').click();
    assert.strictEqual(ev('voiceReleaseOpts.loudBoost'), false);
    $t('btn-vr-play').click();
    assert.strictEqual(trackedCalls.length, 1);
    assert.strictEqual(trackedCalls[0].boost, false, 'tắt tăng âm lượng chuyển boost=false về LabTtsNative');
    $t('btn-vr-back').click();

    assert.strictEqual($t('chk-speak-short-id').checked, true);
    $t('chk-speak-short-id').click();
    assert.strictEqual(JSON.parse(w.localStorage.getItem('labentry.meta.v1')).speakShortId, false);
    const fullFallback = ev("buildTestIdSpeechSegments('" + todayPfx + "4734')");
    assert.strictEqual(fullFallback.length, 2, 'tắt tùy chọn rút gọn sẽ đọc lại cả 6+4 số');

    dom130.window.close();
  });

  test('v131: cầu nối STT native Android + tích hợp điều khiển & nhập kết quả bằng giọng nói', async () => {
    const sttBridgeJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'LabSttBridge.java'), 'utf8');
    const mainActivityJava = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'java', 'vn', 'labentry', 'app', 'MainActivity.java'), 'utf8');
    const manifestXml = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    const androidGradle = fs.readFileSync(path.join(__dirname, '..', 'android-shell', 'android', 'app', 'build.gradle'), 'utf8');

    assert.ok(sttBridgeJava.includes('SpeechRecognizer') && sttBridgeJava.includes('__onNativeSttEvent') && sttBridgeJava.includes('RECORD_AUDIO'),
      'LabSttBridge.java phải bọc SpeechRecognizer và phát sự kiện về __onNativeSttEvent');
    assert.ok(mainActivityJava.includes('LabSttNative') && mainActivityJava.includes('requestAudioForStt') && mainActivityJava.includes('7003'),
      'MainActivity.java phải gắn cầu nối LabSttNative và xin quyền RECORD_AUDIO');
    assert.ok(manifestXml.includes('android.permission.RECORD_AUDIO') && manifestXml.includes('android.speech.RecognitionService'),
      'AndroidManifest.xml phải khai báo RECORD_AUDIO và truy vấn RecognitionService');
    assert.ok(androidGradle.includes('versionCode 14') && androidGradle.includes('1.0.0-trial14'),
      'build.gradle phải lên versionCode 14 / 1.0.0-trial14');

    const dom131 = new JSDOM(htmlText, {
      url: 'file://' + htmlPath,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(w) {
        shimStorage(w, {
          'labentry.staff.v1': JSON.stringify([{ name: 'KTV 131', salt: 's131', pinHash: 'h131' }]),
          'labentry.operator.v1': 'KTV 131',
        });
      },
    });
    const w = dom131.window;
    const d = w.document;
    w.alert = () => {};
    w.confirm = () => true;
    w.scrollTo = () => {};
    for (let i = 0; i < 60 && !d.getElementById('select-type').options.length; i++) await sleep(50);

    assert.strictEqual(typeof w.LabVoiceCore, 'object', 'LabVoiceCore phải được nạp trong app');
    assert.strictEqual(typeof w.LabVoiceCtrl, 'object', 'LabVoiceCtrl phải được nạp trong app');
    assert.ok(d.getElementById('chk-voice-cmd') && d.getElementById('chk-voice-autosave-neg') && d.getElementById('vr-voice-cmd'),
      'UI cài đặt giọng nói phải đầy đủ');
    dom131.window.close();
  });

  await chain;
  if (failures.length) {
    console.error('\nCÁC TEST LỖI (' + failures.length + '): ' + failures.join(' | '));
    process.exit(1);
  }
  console.log('\nTỔNG: ' + passed + ' test giao diện đạt, 0 lỗi.');
  window.close();
  process.exit(0);
})().catch((e) => {
  console.error('UI TEST FAILED:', e);
  process.exit(1);
});
