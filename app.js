'use strict';
/* app.js — Điều khiển giao diện LabEntry. Logic nghiệp vụ nằm ở store.js, khai báo loại XN ở config.js */

/* v87: cầu nối sang bộ đồng bộ LAN (sync.js). Chưa nối máy chủ thì onChange không làm gì cả. */
const syncBridge = { onChange: null };
let storageErrorNotifiedAt = 0;
const store = LabStore.createStore(null, getTestType, {
  onChange: (e) => { if (syncBridge.onChange) syncBridge.onChange(e); },
  onStorageError: (e) => notifyStorageError(e),
});
let labSync = null; /* bộ đồng bộ LAN (tạo trong initSync) */
let applyingRemoteStaff = false; /* đang áp KTV từ máy chủ: không gửi ngược lại */
let applyingRemoteTypes = false; /* đang áp danh mục từ máy chủ: không gửi ngược lại */
let applyingRemoteTrays = false; /* đang áp khay từ máy chủ: không gửi ngược lại */
let applyingRemoteAdminPin = false;
function syncActive() { return !!(labSync && labSync.getState().enabled); }

function notifyStorageError(e) {
  const now = Date.now();
  if (now - storageErrorNotifiedAt < 3000) return;
  storageErrorNotifiedAt = now;
  const isQuota = !!(e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014 || /quota/i.test(e.message || '')));
  toast(isQuota
    ? '⚠ Bộ nhớ thiết bị đã đầy — không lưu được thay đổi! Hãy sao lưu và dọn bớt dữ liệu cũ.'
    : '⚠ Lỗi lưu dữ liệu vào bộ nhớ thiết bị.');
  renderStorageUsage();
}
function safeStorageSet(key, val) {
  try {
    localStorage.setItem(key, val);
    return true;
  } catch (e) {
    notifyStorageError(e);
    return false;
  }
}
function estimateStorageUsage() {
  try {
    let bytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf('labentry.') !== 0) continue;
      const v = localStorage.getItem(k) || '';
      bytes += (k.length + v.length) * 2;
    }
    return { bytes, mb: bytes / (1024 * 1024), pct: Math.min(100, Math.round((bytes / (5 * 1024 * 1024)) * 100)) };
  } catch (e) { return { bytes: 0, mb: 0, pct: 0 }; }
}
function renderStorageUsage() {
  const el = $('storage-usage');
  if (!el) return;
  const u = estimateStorageUsage();
  el.textContent = 'Dung lượng đã dùng trên máy: ~' + u.mb.toFixed(2) + ' MB / 5 MB (' + u.pct + '%)' + (u.pct >= 75 ? ' — sắp đầy, nên sao lưu và dọn dữ liệu cũ!' : '');
  el.classList.toggle('warn', u.pct >= 75);
}

const $ = (id) => document.getElementById(id);
const pad2 = (n) => String(n).padStart(2, '0');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* dd/mm/yyyy hh:mm — dùng cho danh sách */
function fmtList(iso) {
  const d = new Date(iso);
  return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
/* hh:mm:ss dd/mm/yyyy — giống ô "Ngày Giờ" trong form mẫu */
function fmtFull(iso) {
  const d = new Date(iso);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + ' ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear();
}
/* yyyy-mm-dd (giá trị ô chọn ngày) -> dd/mm/yyyy để in ra giấy; đổi thuần chuỗi
   nên không lệch ngày theo múi giờ */
function fmtDayInput(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
  return m ? m[3] + '/' + m[2] + '/' + m[1] : (v || '...');
}
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function todayKey() { return LabStore.localDayKey(new Date()); }

const STATUS_LABEL = { 'no-result': 'Chưa kết quả', 'pending-release': 'Chờ phát hành', 'released': 'Đã phát hành' };

/* ================= Mẫu hẹn lại / ngoại lệ (F37, v73) =================
 * Theo yêu cầu của Minh (2026-11-10): mẫu thiếu hụt, mẫu không đạt phải lấy
 * lại, hoặc hẹn lại hôm sau vì lý do riêng KHÔNG tính là "chưa kết quả" hay
 * "chưa phát hành": chúng rời khỏi mọi hàng chờ (danh sách Hôm nay, panel
 * Quản lý, nhập theo lô, bàn giao ca chính, báo động hẹn giờ, linh vật nhắc
 * việc) và nằm ở trang riêng "Mẫu hẹn lại" để xử lý/bàn giao riêng. Linh vật
 * chỉ báo cáo nhóm này 1 lần vào đầu ngày. Phát hành mẫu = tự bỏ hẹn lại. */
const DEFER_REASONS = { 'hut-mau': 'Hụt mẫu', 'khong-dat': 'Mẫu không đạt', 'khac': 'Lý do khác' };
function isDeferred(rec) { return !!(rec && rec.deferReason); }
function deferReasonLabel(rec) { return DEFER_REASONS[rec.deferReason] || ''; }
function deferTagHTML(rec) {
  if (!isDeferred(rec)) return '';
  return '<span class="defer-tag"><svg class="ic" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg> Hẹn lại · ' + esc(deferReasonLabel(rec)) + '</span>';
}
function deferredRecords() {
  return store.getAll().filter(isDeferred)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); /* thứ tự tiếp nhận (v50) */
}

/* ================= Mẫu từ chối (v117) + loại gói KSK =================
 * Theo yêu cầu của Minh (2026-11-24): mẫu không đủ điều kiện xử lý (không đủ
 * mẫu, mẫu không đạt yêu cầu...) bị TỪ CHỐI — loại hẳn khỏi quy trình, khác
 * hẹn lại (còn quay lại xử lý). Mẫu từ chối rời mọi hàng chờ như mẫu hẹn lại
 * nhưng nằm ở trang riêng "Mẫu từ chối" và được lưu giữ riêng để tra cứu;
 * muốn xử lý lại phải "Bỏ từ chối" trước. */
const REJECT_REASONS = { 'khong-du-mau': 'Không đủ mẫu', 'khong-dat': 'Mẫu không đạt yêu cầu', 'khac': 'Lý do khác' };
function isRejected(rec) { return !!(rec && rec.rejectReason); }
function rejectReasonLabel(rec) { return REJECT_REASONS[rec.rejectReason] || ''; }
function rejectTagHTML(rec) {
  if (!isRejected(rec)) return '';
  return '<span class="reject-tag">✕ Từ chối · ' + esc(rejectReasonLabel(rec)) + '</span>';
}
function rejectedRecords() {
  return store.getAll().filter(isRejected)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); /* thứ tự tiếp nhận (v50) */
}
/* Loại GÓI (composite — chỉ còn để tương thích dữ liệu v117; từ v118 danh
   mục không còn loại gói): đếm số phần đã có kết quả */
function tubeProgress(rec) {
  const type = getTestType(rec.typeId);
  if (!type || !type.composite) return null;
  const done = type.fields.filter((f) => {
    const v = rec.results ? rec.results[f.key] : undefined;
    return typeof v === 'string' && v.trim() !== '';
  }).length;
  return { done, total: type.fields.length };
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

/* ================= Điều hướng ================= */
let mainView = 'today';
function switchView(name) {
  if (name !== 'tray') {
    const tst = $('tray-page-style');
    if (tst) tst.textContent = '';
    if (printAreaKind === 'traylabel') printAreaKind = 'results';
  }
  if (name !== 'voicerelease' && typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active) {
    stopVoiceRelease(true);
  }
  ['today', 'manage', 'export', 'display', 'form', 'types', 'typeform', 'printcfg', 'audit', 'handover', 'voicerelease', 'batch', 'deferred', 'rejected', 'trays', 'trayform', 'tray'].forEach((v) => $('view-' + v).classList.toggle('hidden', v !== name));
  const subView = name === 'form' || name === 'types' || name === 'typeform' || name === 'printcfg' || name === 'audit' || name === 'handover' || name === 'voicerelease' || name === 'batch' || name === 'deferred' || name === 'rejected' || name === 'trayform' || name === 'tray';
  $('bottom-nav').style.display = subView ? 'none' : 'flex';
  /* Nút + hiện ở tab Hôm nay và tab Quản lý; ẩn ở tab Lọc & Xuất và các màn hình phụ */
  $('fab-add').classList.toggle('hidden', subView || name === 'export' || name === 'display' || name === 'trays');
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'today' || name === 'manage' || name === 'export' || name === 'display' || name === 'trays') mainView = name;
  if (name === 'today') renderToday();
  if (name === 'manage') renderManage();
  if (name === 'export') applyExport();
  if (name === 'types') renderTypes();
  if (name === 'audit') renderAuditLog();
  if (name === 'handover') renderHandover();
  if (name === 'batch') renderBatch();
  if (name === 'deferred') renderDeferred();
  if (name === 'rejected') renderRejected();
  if (name === 'trays') renderTrayList();
  if (name === 'tray') renderTrayDetail();
  document.body.classList.toggle('on-form-view', name === 'form' || name === 'typeform' || name === 'trayform' || name === 'batch');
  window.scrollTo(0, 0);
  if (typeof window !== 'undefined' && window.LabVoiceCtrl) window.LabVoiceCtrl.onViewChange(name);
}

/* ================= Danh sách dùng chung ================= */
/* Đếm ngược dạng "19:59" (phút:giây) cho đồng hồ bấm giờ */
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ':' + (r < 10 ? '0' : '') + r;
}

/* Thời gian đã chờ, dạng gọn: "45 phút", "1 giờ 05 phút", "3 giờ" */
function fmtWait(iso) {
  const mins = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return mins + ' phút';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h + ' giờ' + (m > 0 ? ' ' + (m < 10 ? '0' : '') + m + ' phút' : '');
}

function recordItemHTML(rec, opts) {
  const o = opts || {};
  const type = getTestType(rec.typeId);
  const status = store.statusOf(rec);
  /* Mẫu đang chờ mà quá ngưỡng (mặc định 60 phút) -> cảnh báo để không sót mẫu.
     Mẫu hẹn lại (F37) không tô quá hạn: nó đã có lịch xử lý riêng. */
  const isOverdue = !isDeferred(rec) && !isRejected(rec) && (status === 'no-result' || status === 'pending-release') &&
    (Date.now() - new Date(rec.createdAt).getTime() > (LAB_CONFIG.overdueMinutes || 60) * 60000);
  const waitLine = isOverdue ? '<div class="record-wait">Đã chờ ' + esc(fmtWait(rec.createdAt)) + '</div>' : '';
  const selSet = o.selectedSet || selectedUids;
  const selAttr = o.selectAttr || 'data-select';
  const checkbox = o.selectable
    ? '<input type="checkbox" ' + selAttr + '="' + rec.uid + '"' + (selSet.has(rec.uid) ? ' checked' : '') + '>'
    : '';
  const releaseBtn = (!o.readonly && status === 'pending-release')
    ? '<button class="icon-btn release-btn" data-action="release" data-uid="' + rec.uid + '" title="Phát hành kết quả" aria-label="Phát hành kết quả">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3L10.5 13.5M21 3l-6.8 18-3.7-7.5L3 9.8z"/></svg></button>'
    : '';
  /* Nút Bấm giờ — chỉ ở mẫu CHƯA có kết quả, thuộc loại test nhanh có waitMinutes (vd Máu ẩn 20 phút).
     Mỗi mẫu một đồng hồ riêng, mốc kết thúc lưu ngay trên bản ghi (timerEndsAt). */
  let timerBtn = '';
  if (!o.readonly && status === 'no-result' && type && type.waitMinutes) {
    const endsMs = rec.timerEndsAt ? new Date(rec.timerEndsAt).getTime() : 0;
    const remainMs = endsMs - Date.now();
    if (!rec.timerEndsAt) {
      timerBtn = '<button class="timer-btn" data-action="timer" data-uid="' + rec.uid + '" title="Bấm giờ chờ kết quả" aria-label="Bấm giờ">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 2M9.5 3.5h5"/></svg>Bấm giờ</button>';
    } else if (remainMs > 0) {
      timerBtn = '<button class="timer-btn running" data-action="timer" data-uid="' + rec.uid + '" title="Đang đếm — bấm để hủy bấm giờ" aria-label="Đang bấm giờ">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 2M9.5 3.5h5"/></svg><span data-countdown data-ends="' + endsMs + '" data-uid="' + rec.uid + '">' + fmtCountdown(remainMs) + '</span></button>' +
        /* Nút tùy chọn nhắc qua Lịch (F25): tải file .ics có chuông báo đúng lúc tới giờ.
           Chỉ hiện trên điện thoại/máy tính bảng (v45): trên PC cửa sổ app luôn mở trên
           màn hình làm việc, bộ đếm trong app chạy bình thường nên không cần nhắc qua Lịch. */
        (calRemindAvailable() ? '<button class="timer-btn cal-btn" data-action="calremind" data-uid="' + rec.uid + '" title="Tạo lời nhắc trong Lịch điện thoại — chuông báo đúng lúc tới giờ, kể cả khi app đã đóng" aria-label="Nhắc qua Lịch"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg> Lịch</button>' : '');
    } else {
      timerBtn = '<button class="timer-btn due" data-action="timer" data-uid="' + rec.uid + '" title="Đã tới giờ — bấm để nhập kết quả ngay" aria-label="Tới giờ nhập kết quả">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 2M9.5 3.5h5"/></svg>Nhập KQ ngay</button>';
    }
  }
  /* Nút Xem lớn — chỉ hiện khi bản ghi ĐÃ CÓ kết quả */
  const viewBtn = store.hasResult(rec)
    ? '<button class="view-btn" data-action="view" data-uid="' + rec.uid + '" title="Xem tóm tắt kết quả" aria-label="Xem tóm tắt kết quả">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>Xem</button>'
    : '';
  /* Nút Hẹn lại ngay trên dòng mẫu (v74 — Minh không tìm thấy khi nó chỉ nằm
     trong trang Xem, mà mẫu chưa có kết quả thì không có nút Xem): hiện cho
     mọi mẫu chưa phát hành ở danh sách thao tác, mở thẳng hộp thoại lý do. */
  const deferBtn = (!o.readonly && status !== 'released' && !isDeferred(rec) && !isRejected(rec))
    ? '<button class="icon-btn defer-btn" data-action="defer" data-uid="' + rec.uid + '" title="Hẹn lại mẫu này (hụt mẫu / không đạt / lý do khác)" aria-label="Hẹn lại mẫu này">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M9 5v14M15 5v14"/></svg></button>'
    : '';
  /* Nút Từ chối (v117): cạnh nút Hẹn lại, cho mẫu chưa phát hành — loại hẳn
     mẫu khỏi quy trình nhưng vẫn lưu ở trang "Mẫu từ chối" */
  const rejectBtn = (!o.readonly && status !== 'released' && !isDeferred(rec) && !isRejected(rec))
    ? '<button class="icon-btn reject-btn" data-action="reject" data-uid="' + rec.uid + '" title="Từ chối mẫu này (loại hẳn, lưu danh sách riêng)" aria-label="Từ chối mẫu này">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/></svg></button>'
    : '';
  const editDeleteBtns = o.readonly ? '' :
      '<button class="icon-btn" data-action="delete" data-uid="' + rec.uid + '" title="Xóa" aria-label="Xóa">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg></button>' +
      '<button class="icon-btn" data-action="edit" data-uid="' + rec.uid + '" title="Sửa" aria-label="Sửa">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M13.5 6.5l3 3"/></svg></button>';
  const actions = (!viewBtn && !timerBtn && o.readonly) ? '' :
    '<div class="record-actions">' + viewBtn + timerBtn + releaseBtn + deferBtn + rejectBtn + editDeleteBtns + '</div>';
  const timerDue = status === 'no-result' && !!rec.timerEndsAt && new Date(rec.timerEndsAt).getTime() <= Date.now();
  const prog = tubeProgress(rec);
  return '<li class="record-item st-' + status + (isOverdue ? ' overdue' : '') + (timerDue ? ' timer-due' : '') + (rec.urgent ? ' urgent' : '') + (isDeferred(rec) ? ' deferred' : '') + (isRejected(rec) ? ' rejected' : '') + '">' + checkbox +
    '<div class="record-main"><div class="record-id">' + esc(rec.testId) + (rec.urgent ? '<span class="urgent-tag">KHẨN</span>' : '') + deferTagHTML(rec) + rejectTagHTML(rec) + '</div>' +
    '<div class="record-type">' + esc(type ? type.name : rec.typeId) + (prog ? ' · <b>' + prog.done + '/' + prog.total + ' ống</b>' : '') + '</div>' + waitLine + '</div>' +
    '<div class="record-side"><span class="record-time">' + esc(fmtList(rec.createdAt)) + '</span>' +
    '<span class="status-tag ' + status + '">' + STATUS_LABEL[status] + '</span>' + actions + '</div></li>';
}

function fillList(ulEl, emptyEl, recs, opts) {
  ulEl.innerHTML = recs.map((r) => recordItemHTML(r, opts)).join('');
  emptyEl.classList.toggle('hidden', recs.length > 0);
}

function handleListClick(e) {
  const btn = e.target.closest('[data-action]');
  if (btn) {
    const uid = btn.dataset.uid;
    if (btn.dataset.action === 'view') openSummary(uid);
    if (btn.dataset.action === 'timer') toggleTimer(uid);
    if (btn.dataset.action === 'calremind') downloadCalendarReminder(uid);
    if (btn.dataset.action === 'defer') openDeferModal(uid);
    if (btn.dataset.action === 'reject') openRejectModal(uid);
    if (btn.dataset.action === 'release') {
      const rec = store.getByUid(uid);
      /* Phát hành ngay khi bấm — không hỏi xác nhận lại (theo yêu cầu của Minh) */
      if (rec && store.statusOf(rec) === 'pending-release') {
        if (!requireOperator('phát hành kết quả')) return;
        const res = store.update(uid, { releaseAt: new Date().toISOString(), releaser: currentOperator, deferReason: '', deferNote: '', deferAt: null, rejectReason: '', rejectNote: '', rejectAt: null }); /* F37: phát hành = tự bỏ hẹn lại; v117: và bỏ từ chối */
        if (res.ok) {
          acknowledgeOverdueSample(uid);
          audit('release', '', res.record);
          toast('Đã phát hành kết quả ' + rec.testId);
          refreshCurrent();
          syncNativeAlarms();
        }
        else toast(res.errors.join('. '));
      }
    }
    if (btn.dataset.action === 'edit') openForm(uid);
    if (btn.dataset.action === 'delete') {
      const rec = store.getByUid(uid);
      if (rec && syncActive() && rec.releaseAt) { toast('Mẫu ' + rec.testId + ' đã phát hành — được bảo vệ, không xóa được. Cần xóa thì hủy phát hành trước (trang Xem).'); return; }
      if (rec && confirm('Xóa kết quả ' + rec.testId + ' (' + (getTestType(rec.typeId) || {}).name + ')?')) {
        if (!requireOperator('xóa kết quả')) return;
        audit('delete', deleteDetailOf(rec), rec);
        store.remove(uid);
        selectedUids.delete(uid);
        toast('Đã xóa');
        refreshCurrent();
        syncNativeAlarms();
      }
    }
    return;
  }
  const cb = e.target.closest('[data-select]');
  if (cb) {
    if (cb.checked) selectedUids.add(cb.dataset.select); else selectedUids.delete(cb.dataset.select);
    updateSelectBar();
    return;
  }
  const pcb = e.target.closest('[data-pselect]');
  if (pcb) {
    if (pcb.checked) pendingSelectedUids.add(pcb.dataset.pselect); else pendingSelectedUids.delete(pcb.dataset.pselect);
    updatePendingBatchBar();
  }
}

/* ================= Xem tóm tắt kết quả =================
 * Bảng tóm tắt chữ to, gọn, dễ đọc — để nhìn và chép kết quả vào máy ở lab. */
function fieldDisplayValue(rec, f) {
  const v = (rec.results && rec.results[f.key]) || '';
  if (f.type === 'chips') return v === '' ? 'Âm tính' : v;
  if (f.type === 'tick') return v === '' ? 'Chưa có KQ' : 'Đã có KQ';
  return v === '' ? '—' : v;
}

let summaryUid = null;

function openSummary(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return;
  stopAlertSpeech();
  summaryUid = uid;
  const type = getTestType(rec.typeId);
  const status = store.statusOf(rec);
  /* Trang xem có luôn nút Phát hành khi kết quả đang Chờ phát hành;
     mẫu đã TỪ CHỐI (v117) thì không phát hành được — phải bỏ từ chối trước */
  $('btn-summary-release').classList.toggle('hidden', status !== 'pending-release' || isRejected(rec));
  $('sum-id').textContent = rec.testId;
  $('sum-type').textContent = type ? type.name : rec.typeId;
  const tag = $('sum-status');
  tag.textContent = STATUS_LABEL[status];
  tag.className = 'status-tag ' + status;
  $('sum-urgent').classList.toggle('hidden', !rec.urgent); /* nhãn KHẨN ở trang Xem (F24) */
  $('sum-fields').innerHTML = (type ? type.fields : []).map((f) =>
    '<div class="summary-row"><span class="s-label">' + esc(f.label) + '</span>' +
    '<span class="s-value">' + esc(fieldDisplayValue(rec, f)) + '</span></div>').join('');
  const noteEl = $('sum-note');
  if (rec.note && rec.note.trim() !== '') {
    noteEl.textContent = 'Ghi chú: ' + rec.note;
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }
  const trayHit = typeof LabTrayCore !== 'undefined' ? LabTrayCore.findSample(trays, rec.testId) : null;
  const trayEl = $('sum-tray');
  if (trayEl) {
    if (trayHit) {
      const pos = LabTrayCore.posLabel(trayHit.tray, trayHit.index);
      trayEl.innerHTML = '<span>Lưu tại: <b>Khay ' + esc(trayDisplayName(trayHit.tray)) + ' (' + esc(trayHit.tray.code) + '), ô ' + esc(pos) + '</b></span>'
        + '<button type="button" class="mini-btn" id="btn-sum-tray-open">Mở khay</button>';
      trayEl.classList.remove('hidden');
      $('btn-sum-tray-open').addEventListener('click', () => {
        closeSummary();
        openTray(trayHit.tray.code, trayHit.index);
      });
    } else {
      trayEl.classList.add('hidden');
      trayEl.innerHTML = '';
    }
  }
  $('sum-created').textContent = fmtFull(rec.createdAt);
  /* v78: dòng "Có kết quả" = giờ lưu kết quả (resultAt, F38). Mẫu nhập
     trước v76 chưa có dấu giờ này -> hiện '—'; chưa có kết quả -> ghi rõ */
  $('sum-result').textContent = rec.resultAt ? fmtFull(rec.resultAt) : (store.hasResult(rec) ? '—' : 'Chưa có kết quả');
  $('sum-release').textContent = rec.releaseAt ? fmtFull(rec.releaseAt) : 'Chưa phát hành';
  /* Dấu KTV (v27): chỉ hiện khối khi có ít nhất một dấu */
  const hasStaff = !!(rec.receiver || rec.performer || rec.releaser);
  $('sum-staff').classList.toggle('hidden', !hasStaff);
  if (hasStaff) {
    $('sum-receiver').textContent = rec.receiver || '—';
    $('sum-performer').textContent = rec.performer || '—';
    $('sum-releaser').textContent = rec.releaser || '—';
  }
  $('btn-summary-unrelease').classList.toggle('hidden', status !== 'released');
  /* F37: khối hẹn lại trong trang Xem — hiện lý do/ghi chú nếu đang hẹn,
     nút Hẹn lại chỉ có khi mẫu chưa phát hành */
  const dEl = $('sum-defer');
  if (isDeferred(rec)) {
    dEl.innerHTML = '⏸ <b>Hẹn lại</b> · Lý do: <b>' + esc(deferReasonLabel(rec)) + '</b>' +
      (rec.deferNote ? ' · ' + esc(rec.deferNote) : '') +
      (rec.deferAt ? '<br>Hẹn lúc: ' + esc(fmtFull(rec.deferAt)) : '');
    dEl.classList.remove('hidden');
  } else {
    dEl.classList.add('hidden');
  }
  const dBtn = $('btn-summary-defer');
  dBtn.classList.toggle('hidden', status === 'released' || isRejected(rec));
  dBtn.textContent = isDeferred(rec) ? '⏸ Sửa / bỏ hẹn lại' : '⏸ Hẹn lại mẫu này';
  /* v117: khối từ chối trong trang Xem — hiện lý do/ghi chú nếu đang bị từ
     chối; nút Từ chối chỉ có khi mẫu chưa phát hành và không đang hẹn lại */
  const rEl = $('sum-reject');
  if (isRejected(rec)) {
    rEl.innerHTML = '✕ <b>Từ chối</b> · Lý do: <b>' + esc(rejectReasonLabel(rec)) + '</b>' +
      (rec.rejectNote ? ' · ' + esc(rec.rejectNote) : '') +
      (rec.rejectAt ? '<br>Từ chối lúc: ' + esc(fmtFull(rec.rejectAt)) : '');
    rEl.classList.remove('hidden');
  } else {
    rEl.classList.add('hidden');
  }
  const rBtn = $('btn-summary-reject');
  rBtn.classList.toggle('hidden', status === 'released' || isDeferred(rec));
  rBtn.textContent = isRejected(rec) ? '✕ Sửa / bỏ từ chối' : '✕ Từ chối mẫu này';
  $('summary-modal').classList.remove('hidden');
}

function closeSummary() {
  $('summary-modal').classList.add('hidden');
}

/* Phát hành ngay từ trang xem tóm tắt — không hỏi lại, và phát hành xong
   TỰ THOÁT trang xem về danh sách (yêu cầu của Minh, v26) — không bắt người
   dùng bấm thêm nút Đóng */
function releaseFromSummary() {
  if (!summaryUid) return;
  const rec = store.getByUid(summaryUid);
  if (!rec || store.statusOf(rec) !== 'pending-release') return;
  if (!requireOperator('phát hành kết quả')) return;
  const res = store.update(rec.uid, { releaseAt: new Date().toISOString(), releaser: currentOperator, deferReason: '', deferNote: '', deferAt: null, rejectReason: '', rejectNote: '', rejectAt: null }); /* F37: phát hành = tự bỏ hẹn lại; v117: và bỏ từ chối */
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  acknowledgeOverdueSample(rec.uid);
  audit('release', '', res.record);
  toast('Đã phát hành kết quả ' + rec.testId);
  closeSummary();
  refreshCurrent();
  syncNativeAlarms();
}

/* Hủy phát hành từ trang xem — có hỏi xác nhận 1 lần (v27): xóa giờ phát hành
   và dấu KTV phát hành, bản ghi quay về Chờ phát hành */
function unreleaseFromSummary() {
  if (!summaryUid) return;
  const rec = store.getByUid(summaryUid);
  if (!rec || store.statusOf(rec) !== 'released') return;
  if (!confirm('Hủy phát hành kết quả ' + rec.testId + '? Mẫu sẽ quay về trạng thái Chờ phát hành.')) return;
  if (!requireOperator('hủy phát hành kết quả')) return;
  const res = store.update(rec.uid, { releaseAt: null, releaser: '' });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  audit('unrelease', '', res.record);
  toast('Đã hủy phát hành kết quả ' + rec.testId);
  closeSummary();
  refreshCurrent();
}

/* ================= Bấm giờ chờ kết quả (test nhanh) =================
 * Mỗi bản ghi một đồng hồ riêng: timerEndsAt lưu ngay trên bản ghi.
 * - Chưa bấm: bấm nút -> bắt đầu đếm (waitMinutes của loại XN, vd Máu ẩn = 20 phút)
 * - Đang đếm: bấm nút -> hủy bấm giờ
 * - Tới giờ: dòng mẫu sáng đỏ + nút thành "Nhập KQ ngay" -> bấm mở thẳng form nhập
 */
/* Một đợt kêu báo tới giờ (F23): hai tông xen kẽ, âm lượng lớn (0.6), rung 3 nhịp */
function beepDue() {
  [[1560, 0], [2093, 200], [1560, 400], [2093, 600], [1560, 800], [2093, 1000]]
    .forEach(([f, at]) => setTimeout(() => beep(f, 150, 0.85), at));
  if (navigator.vibrate) navigator.vibrate([300, 120, 300, 120, 300]);
}

/* ---- Báo động mẫu tới giờ (F23, v42) ----
 * Mẫu "tới giờ" = chưa có kết quả + timerEndsAt đã qua; trạng thái suy ra từ
 * DỮ LIỆU GỐC mỗi giây (không phụ thuộc mẫu có đang hiển thị hay không — bản
 * trước chỉ quét các số đếm đang render nên ở tab khác là im lặng).
 * - Đợt kêu đầu ngay khi tới giờ; sau đó lặp mỗi 15 giây, chỉ trong 15 phút
 *   đầu quá giờ. Banner đỏ + huy hiệu trên icon app giữ tới khi mẫu được xử lý.
 * - Mẫu đang mở trong form nhập thì không kêu (đang xử lý chính nó).
 * - Thông báo hệ thống: xin quyền một lần khi bắt đầu bấm giờ; mỗi mẫu bắn
 *   một thông báo nằm nguyên (requireInteraction) khi vừa tới giờ, bấm vào
 *   mở thẳng form của mẫu. Khi app bị thu nhỏ, nhịp kiểm tra do trình duyệt
 *   quyết định nên thông báo có thể chậm — không web app nào đảm bảo tuyệt đối. */
const notifiedDue = new Set();
const spokenDueAt = new Map(); /* key -> timestamp lần đọc gần nhất (F24/v123) */
const acknowledgedDueKeys = new Set(); /* v129: mẫu tới giờ user đã mở form hoặc chạm chuông -> ngừng lặp */
const spokenOverdueUids = new Set();
const acknowledgedOverdueUids = new Set(); /* v129: mẫu quá hạn đã phát hành hoặc user chạm thông báo -> ngừng lặp */
let lastOverdueSpokenAt = 0;
const SPEAK_DUE_REPEAT_MS = 120000;
const SPEAK_OVERDUE_REPEAT_MS = 300000;
let prevDueIds = new Set();
let lastBurstAt = 0;
let wakeLock = null;
let lastWakeCheckAt = 0;
let lastNagCheckAt = 0;

function dueTimerRecords() {
  const now = Date.now();
  return store.getAll()
    .filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'no-result' && r.timerEndsAt && new Date(r.timerEndsAt).getTime() <= now)
    .sort((a, b) => (a.timerEndsAt < b.timerEndsAt ? -1 : 1));
}

function dueBannerRecords(due) {
  const formOpen = !$('view-form').classList.contains('hidden');
  /* Thứ tự tiếp nhận (v50, theo yêu cầu của Minh): mẫu nhận trước hiện trước
     trong banner — mẫu khẩn KHÔNG còn nhảy lên đầu, chỉ giữ nhãn KHẨN trong nội dung */
  return due.filter((r) => !(formOpen && formState && formState.uid === r.uid))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

function updateAlarmBanner(due) {
  const banner = $('alarm-banner');
  const shown = dueBannerRecords(due);
  if (!banner) return shown;
  if (!shown.length) { banner.classList.add('hidden'); banner.innerHTML = ''; return shown; }
  if (typeof stopThemeMusic === 'function') stopThemeMusic(0.08);
  if (typeof closeThemeCard === 'function') closeThemeCard();
  banner.innerHTML = '⏰ Tới giờ nhập kết quả: <b>' + esc(shown.slice(0, 3).map((r) => r.testId).join(', ')) + '</b>' +
    (shown.length > 3 ? ' và ' + (shown.length - 3) + ' mẫu nữa' : '') + ' — bấm để nhập ngay';
  banner.classList.remove('hidden');
  return shown;
}

function updateAppBadge(n) {
  try {
    if (!navigator.setAppBadge) return;
    if (n > 0) navigator.setAppBadge(n);
    else if (navigator.clearAppBadge) navigator.clearAppBadge();
  } catch (e) { /* bỏ qua */ }
}

function maybeRequestNotifyPermission() {
  try {
    if ('Notification' in window && Notification.permission === 'default') {
      const p = Notification.requestPermission();
      if (p && p.catch) p.catch(() => {});
    }
  } catch (e) { /* bỏ qua */ }
}

function showDueNotification(rec) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification('Tới giờ nhập kết quả — LabEntry', {
      body: rec.testId + ' (' + ((getTestType(rec.typeId) || {}).name || rec.typeId) + '). Bấm để nhập kết quả.',
      tag: 'labentry-due-' + rec.uid,
      requireInteraction: true,
      vibrate: [300, 100, 300, 100, 300],
      icon: 'icon-192.png',
    });
    n.onclick = () => { try { window.focus(); } catch (e) { /* bỏ qua */ } openForm(rec.uid); n.close(); };
  } catch (e) { /* bỏ qua */ }
}

/* Giữ màn hình sáng trong lúc có mẫu đang đếm ngược (nhả khi hết mẫu chờ) */
async function manageWakeLock() {
  try {
    if (!('wakeLock' in navigator)) return;
    const now = Date.now();
    const anyRunning = store.getAll().some((r) => store.statusOf(r) === 'no-result' && r.timerEndsAt && new Date(r.timerEndsAt).getTime() > now)
      || (typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active)
      || (typeof window !== 'undefined' && window.LabVoiceCtrl && window.LabVoiceCtrl.isActiveSession());
    if (anyRunning && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!anyRunning && wakeLock) {
      const wl = wakeLock;
      wakeLock = null;
      await wl.release();
    }
  } catch (e) { wakeLock = null; }
}

function toggleTimer(uid) {
  const rec = store.getByUid(uid);
  if (!rec || store.statusOf(rec) !== 'no-result') return;
  const type = getTestType(rec.typeId);
  if (!type || !type.waitMinutes) return;
  const endsMs = rec.timerEndsAt ? new Date(rec.timerEndsAt).getTime() : 0;
  if (rec.timerEndsAt && endsMs > Date.now()) {
    store.update(uid, { timerEndsAt: null });
    toast('Đã hủy bấm giờ cho ' + rec.testId);
    refreshCurrent();
    syncNativeAlarms();
    return;
  }
  if (rec.timerEndsAt && endsMs <= Date.now()) {
    openForm(uid);
    return;
  }
  const ends = new Date(Date.now() + type.waitMinutes * 60000).toISOString();
  const res = store.update(uid, { timerEndsAt: ends });
  if (res.ok) {
    beepOk();
    maybeRequestNotifyPermission(); /* xin quyền thông báo hệ thống ngay lần bấm giờ đầu (F23) */
    manageWakeLock();
    toast('Đã bấm giờ ' + type.waitMinutes + ' phút cho ' + rec.testId + ' (' + type.name + ')');
    refreshCurrent();
    syncNativeAlarms();
  } else {
    toast(res.errors.join('. '));
  }
}

/* ================= Báo thức native trong vỏ APK (F26, v46) =================
 * Khi LabEntry chạy trong vỏ Android (repo này, thư mục android-shell/), vỏ
 * gắn thêm window.LabAlarmNative vào WebView: cầu nối tới AlarmManager của hệ
 * điều hành. syncNativeAlarms() tính lại toàn bộ mẫu đang đếm giờ (chưa có
 * kết quả + timerEndsAt ở tương lai) và gửi sang native để ĐẶT/HỦY báo thức
 * hệ thống khớp đúng danh sách — nhờ vậy tới giờ điện thoại kêu cả khi app
 * đã đóng, điều mà nền web không làm được (F23/F25). Native trả "NO_EXACT"
 * khi Android chưa cấp quyền báo thức chính xác (Android 14+ cấp tay): lần
 * đầu gặp, app hỏi mở đúng trang Cài đặt để bật. Trên trình duyệt thường
 * không có cầu nối này — hàm thoát ngay, hành vi y hệt v45. Mọi thay đổi làm
 * lệch danh sách (bấm giờ, hủy giờ, lưu form, xóa mẫu, khởi động, quay lại
 * app) đều gọi lại hàm này. Trong vỏ iOS (v47), cùng danh sách được gửi qua
 * window.webkit.messageHandlers.labAlarm sang LabAlarmCenter (Swift), nơi
 * UNUserNotificationCenter phụ trách bắn thông báo đúng giờ. */
let nativeAlarmWarned = false;
function syncNativeAlarms() {
  try {
    const bridge = window.LabAlarmNative;
    /* Bổ sung v47 — đường iOS: vỏ iOS gắn WKScriptMessageHandler "labAlarm"
       (window.webkit.messageHandlers.labAlarm); gửi cùng danh sách, một chiều. */
    const iosHandler = (!bridge && window.webkit && window.webkit.messageHandlers)
      ? window.webkit.messageHandlers.labAlarm : null;
    if (!bridge && !iosHandler) return;
    const now = Date.now();
    const dueList = store.getAll()
      .filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'no-result' && r.timerEndsAt && new Date(r.timerEndsAt).getTime() > now)
      .map((r) => {
        const t = getTestType(r.typeId);
        return {
          id: r.uid,
          at: new Date(r.timerEndsAt).getTime(),
          label: r.testId + ' — ' + (t ? t.name : r.typeId),
          kind: 'due',
          title: 'Tới giờ nhập kết quả',
          speak: !!appMeta.speakDue,
          segments: appMeta.speakDue ? buildDueSpeechSegments([r], false, new Date(new Date(r.timerEndsAt).getTime())) : [],
          repeatSegments: appMeta.speakDue ? buildDueSpeechSegments([r], true, new Date(new Date(r.timerEndsAt).getTime())) : [],
          repeatMs: appMeta.speakDue ? SPEAK_DUE_REPEAT_MS : 0,
          repeatMax: appMeta.speakDue ? 3 : 0,
        };
      });
    if (iosHandler) {
      iosHandler.postMessage(JSON.stringify(dueList));
      return;
    }
    const want = dueList.slice();
    if (typeof document !== 'undefined' && document.hidden && appMeta.speakDue) {
      store.getAll()
        .filter((r) => {
          if (isDeferred(r) || isRejected(r) || store.statusOf(r) !== 'no-result' || !r.timerEndsAt) return false;
          if (acknowledgedDueKeys.has(r.uid + '|' + r.timerEndsAt)) return false;
          const dueAt = new Date(r.timerEndsAt).getTime();
          return dueAt <= now && (now - dueAt <= 15 * 60000);
        })
        .forEach((r) => {
          const t = getTestType(r.typeId);
          const last = spokenDueAt.get(r.uid + '|' + r.timerEndsAt);
          const nextAt = last ? Math.max(now + 15000, last + SPEAK_DUE_REPEAT_MS) : (now + 15000);
          const repSegs = buildDueSpeechSegments([r], true, new Date(nextAt));
          want.push({
            id: r.uid,
            at: nextAt,
            label: r.testId + ' — ' + (t ? t.name : r.typeId),
            kind: 'due',
            title: 'Tới giờ nhập kết quả',
            speak: true,
            segments: repSegs,
            repeatSegments: repSegs,
            repeatMs: SPEAK_DUE_REPEAT_MS,
            repeatMax: 2,
          });
        });
    }
    if (appMeta.speakOverdue) {
      const overMin = LAB_CONFIG.overdueMinutes || 60;
      const overMs = overMin * 60000;
      store.getAll()
        .filter((r) => {
          if (isDeferred(r) || isRejected(r) || acknowledgedOverdueUids.has(r.uid)) return false;
          const st = store.statusOf(r);
          return st === 'no-result' || st === 'pending-release';
        })
        .forEach((r) => {
          const overAt = new Date(r.createdAt).getTime() + overMs;
          if (overAt <= now) return;
          const t = getTestType(r.typeId);
          const ovSegs = buildOverdueSpeechSegments([r], new Date(overAt));
          want.push({
            id: 'overdue:' + r.uid,
            at: overAt,
            label: r.testId + ' — ' + (t ? t.name : r.typeId) + ' (quá ' + overMin + ' phút)',
            kind: 'overdue',
            title: 'Mẫu quá hạn chờ kết quả',
            speak: true,
            segments: ovSegs,
            repeatSegments: [{ text: 'Nhắc lại.', pauseMs: 260, rate: 0.94 }].concat(ovSegs),
            repeatMs: SPEAK_OVERDUE_REPEAT_MS,
            repeatMax: 2,
          });
        });
      if (typeof document !== 'undefined' && document.hidden) {
        const ovNow = overdueRecords(now).filter((r) => !acknowledgedOverdueUids.has(r.uid));
        if (ovNow.length) {
          const hasUnspoken = !lastOverdueSpokenAt || ovNow.some((r) => !spokenOverdueUids.has(r.uid));
          const nextAt = hasUnspoken ? (now + 15000) : Math.max(now + 15000, lastOverdueSpokenAt + SPEAK_OVERDUE_REPEAT_MS);
          const ovSegs = buildOverdueSpeechSegments(ovNow, new Date(nextAt));
          const label = ovNow.length === 1
            ? (ovNow[0].testId + ' — ' + ((getTestType(ovNow[0].typeId) || {}).name || ovNow[0].typeId))
            : ('Có ' + ovNow.length + ' mẫu quá hạn chờ xử lý');
          want.push({
            id: 'overdue:batch',
            at: nextAt,
            label,
            kind: 'overdue',
            title: 'Mẫu quá hạn chờ kết quả',
            speak: true,
            segments: ovSegs,
            repeatSegments: [{ text: 'Nhắc lại.', pauseMs: 260, rate: 0.94 }].concat(ovSegs),
            repeatMs: SPEAK_OVERDUE_REPEAT_MS,
            repeatMax: 2,
          });
        }
      }
    }
    const res = bridge.syncAll(JSON.stringify(want));
    if (res === 'NO_EXACT' && !nativeAlarmWarned) {
      nativeAlarmWarned = true;
      if (window.confirm('Android chưa cấp quyền báo thức chính xác cho LabEntry — báo giờ có thể trễ vài phút. Mở Cài đặt để bật ngay bây giờ?')) {
        bridge.openExactAlarmSettings();
      } else {
        toast('Chưa có quyền báo thức chính xác — báo giờ có thể trễ vài phút.');
      }
    }
  } catch (e) { /* cầu nối native lỗi: bỏ qua lặng lẽ, báo động trong app vẫn chạy */ }
}

/* ================= Nhắc qua Lịch điện thoại (F25, v44) =================
 * Bối cảnh: báo động trong app không chạy được khi app bị thu nhỏ/đóng (giới
 * hạn nền web đã xác nhận trên máy thật của Minh, 2026-11-06). Đường chắc
 * chắn còn lại trong nền web: một sự kiện Lịch có chuông báo — app Lịch của
 * điện thoại dùng báo thức hệ thống nên kêu đúng giờ bất kể LabEntry ra sao.
 * Nút "🔔 Lịch" (tùy chọn, hiện cạnh nút đếm ngược khi mẫu đang được bấm giờ)
 * tải một file .ics chuẩn iCalendar: sự kiện bắt đầu đúng timerEndsAt, dài
 * 5 phút, kèm VALARM DISPLAY tại thời điểm bắt đầu. Người dùng mở file và
 * thêm vào Lịch (Samsung Calendar / Google Calendar / Lịch Apple đều đọc
 * được .ics). UID chứa uid bản ghi + mốc hẹn giờ nên thêm lại cùng một nhắc
 * thì lịch cập nhật cùng một sự kiện thay vì nhân đôi. */
/* Nhắc qua Lịch chỉ có ý nghĩa trên điện thoại/máy tính bảng — nơi app bị thu
 * nhỏ/đóng và bộ đếm trong app bị hệ điều hành đóng băng (F23/F25). Trên PC
 * (Windows/macOS/Linux để bàn) cửa sổ app luôn hiện trên màn hình làm việc,
 * báo động trong app chạy bình thường nên nút này không hiện (v45, theo lưu ý
 * của Minh 2026-11-06). Nhận diện qua user agent di động. */
function calRemindAvailable() {
  try { return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ''); } catch (e) { return false; }
}

function icsUtc(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + 'T' +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
}

function icsEscape(s) {
  return String(s == null ? '' : s)
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function buildCalendarIcs(rec) {
  const type = getTestType(rec.typeId);
  const start = rec.timerEndsAt;
  const end = new Date(new Date(start).getTime() + 5 * 60000).toISOString();
  const title = 'LabEntry — tới giờ nhập kết quả: ' + rec.testId;
  const desc = 'Mẫu ' + rec.testId + ' (' + (type ? type.name : rec.typeId) + ') đã tới giờ nhập kết quả. Nhận mẫu lúc ' + fmtList(rec.createdAt) + '.';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LabEntry//Timer Reminder//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:' + rec.uid + '-' + new Date(start).getTime() + '@labentry',
    'DTSTAMP:' + icsUtc(new Date().toISOString()),
    'DTSTART:' + icsUtc(start),
    'DTEND:' + icsUtc(end),
    'SUMMARY:' + icsEscape(title),
    'DESCRIPTION:' + icsEscape(desc),
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT0M',
    'DESCRIPTION:' + icsEscape(title),
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function downloadCalendarReminder(uid) {
  const rec = store.getByUid(uid);
  if (!rec || !rec.timerEndsAt) return;
  if (new Date(rec.timerEndsAt).getTime() <= Date.now()) {
    toast('Mẫu đã tới giờ rồi — không cần nhắc lịch nữa');
    return;
  }
  const safeId = rec.testId.replace(/[^\w-]+/g, '_');
  const fileName = 'labentry-nhac-' + safeId + '.ics';
  if (downloadTextFile(fileName, buildCalendarIcs(rec), 'text/calendar;charset=utf-8') === 'fail') {
    toast('Không tạo được file nhắc lịch trên thiết bị này');
    return;
  }
  /* Hướng dẫn cài lịch hiện bằng HỘP THOẠI CỐ ĐỊNH, không dùng toast nữa
     (v45, theo phản hồi của Minh): toast tắt sau vài giây, người dùng chưa
     kịp đọc để làm theo. Hộp thoại ở nguyên cho tới khi người dùng bấm Đóng. */
  $('cal-guide-id').textContent = rec.testId;
  $('cal-guide-time').textContent = fmtList(rec.timerEndsAt);
  $('cal-guide-file').textContent = fileName;
  $('cal-guide-modal').classList.remove('hidden');
}

/* Chạy mỗi giây: cập nhật số đếm ngược đang hiển thị + phát hiện mẫu tới giờ
   từ dữ liệu gốc (F23) để báo động lặp, banner, thông báo và huy hiệu */
function timerTick() {
  const now = Date.now();
  document.querySelectorAll('[data-countdown]').forEach((el) => {
    const rec = store.getByUid(el.dataset.uid);
    if (!rec || !rec.timerEndsAt) return;
    const remain = new Date(rec.timerEndsAt).getTime() - now;
    if (remain > 0) el.textContent = fmtCountdown(remain);
  });
  const due = dueTimerRecords();
  const newly = due.filter((r) => !prevDueIds.has(r.uid));
  prevDueIds = new Set(due.map((r) => r.uid));
  const shown = updateAlarmBanner(due);
  updateAppBadge(due.length);
  newly.forEach((rec) => {
    const key = rec.uid + '|' + rec.timerEndsAt;
    if (!notifiedDue.has(key)) { notifiedDue.add(key); showDueNotification(rec); }
    toast('Tới giờ nhập kết quả: ' + rec.testId + ' (' + ((getTestType(rec.typeId) || {}).name || rec.typeId) + ')');
  });
  const unackShown = shown.filter((r) => !acknowledgedDueKeys.has(r.uid + '|' + r.timerEndsAt));
  const dueToSpeak = unackShown.filter((r) => {
    const key = r.uid + '|' + r.timerEndsAt;
    const last = spokenDueAt.get(key);
    if (!last) return true;
    return (now - new Date(r.timerEndsAt).getTime() <= 15 * 60000) && (now - last >= SPEAK_DUE_REPEAT_MS);
  });
  const willSpeak = appMeta.speakDue && dueToSpeak.length > 0 && (
    (window.LabTtsNative && (typeof window.LabTtsNative.speakSegments === 'function' || typeof window.LabTtsNative.speak === 'function')) ||
    ('speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function')
  );
  const withinBurstWindow = unackShown.some((r) => now - new Date(r.timerEndsAt).getTime() <= 15 * 60000);
  if (unackShown.length && withinBurstWindow && (newly.some((r) => unackShown.includes(r)) || now - lastBurstAt >= 15000)) {
    if (willSpeak) {
      beep(1560, 140, 0.75);
      if (navigator.vibrate) navigator.vibrate([300, 120, 300]);
    } else {
      beepDue();
    }
    lastBurstAt = now;
  }
  if (newly.length && typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active && !voiceReleaseState.paused) {
    pauseVoiceRelease('Tạm dừng phát hành giọng đọc vì có mẫu tới giờ nhập kết quả');
  }
  speakDue(unackShown, now); /* đọc to mã mẫu tới giờ + nhắc lại mỗi 2 phút nếu chưa nhập/chưa mở (v123/v129) */
  checkSpeakOverdue(now, willSpeak); /* đọc nhắc mẫu quá hạn chờ nếu đã bật (v123) */
  if (newly.length) refreshCurrent();
  if (now - lastWakeCheckAt >= 5000) { lastWakeCheckAt = now; manageWakeLock(); }
  checkAutoLock(now); /* tự khóa người trực khi không thao tác (F24) */
  if (now - lastNagCheckAt >= 30000) { lastNagCheckAt = now; renderBackupNag(); }
}

function refreshCurrent() {
  if (!$('view-today').classList.contains('hidden')) renderToday();
  if (!$('view-manage').classList.contains('hidden')) renderManage();
  if (!$('view-export').classList.contains('hidden')) applyExport();
  if (!$('view-deferred').classList.contains('hidden')) renderDeferred(); /* F37: bỏ hẹn ngay tại trang riêng thì danh sách cập nhật tại chỗ */
  if (!$('view-rejected').classList.contains('hidden')) renderRejected(); /* v117: bỏ từ chối ngay tại trang riêng thì danh sách cập nhật tại chỗ */
  if (!$('view-trays').classList.contains('hidden')) renderTrayList(); /* F33 */
  if (!$('view-tray').classList.contains('hidden')) renderTrayDetail(); /* F33 */
}

/* ================= Tab Kết quả hôm nay ================= */
let selectMode = false;
const selectedUids = new Set();

/* v90: chip ngày hôm nay ở góc thanh công cụ tab Kết quả hôm nay —
   cập nhật mỗi lần dựng lại danh sách (đổi ngày là tự mới) */
function updateTodayDate() {
  const el = $('today-date');
  if (!el) return;
  const now = new Date();
  const wd = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][now.getDay()];
  const p = (n) => String(n).padStart(2, '0');
  /* Phần thứ nằm trong span .td-wd để CSS ẩn nó ở màn hình hẹp (v91) */
  el.innerHTML = '<span class="td-wd">' + esc(wd) + ' · </span>' + p(now.getDate()) + '/' + p(now.getMonth() + 1) + '/' + now.getFullYear();
}

function renderToday() {
  updateTodayDate();
  const q = $('input-search').value.trim();
  let recs = store.filter(null, { from: todayKey(), to: todayKey() });
  recs = recs.filter((r) => !isDeferred(r) && !isRejected(r)); /* F37/v117: mẫu hẹn lại và mẫu từ chối nằm ở trang riêng */
  if (q) recs = store.filter(recs, { query: q });
  /* Thứ tự tiếp nhận (v50): giờ nhập tăng dần — nhập trước ở trên, mới nhất nằm
     cuối cùng; mẫu khẩn giữ nhãn/nền đỏ nhưng không nhảy lên đầu (trước v50 khẩn lên đầu theo F24) */
  recs.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  fillList($('list-today'), $('empty-today'), recs, { selectable: selectMode });
  updateSelectBar();
}

function updateSelectBar() {
  $('select-bar').classList.toggle('hidden', !selectMode);
  $('selected-count').textContent = 'Đã chọn ' + selectedUids.size;
}

function setSelectMode(on) {
  selectMode = on;
  if (!on) selectedUids.clear();
  renderToday();
}

/* ================= Tab Quản lý ================= */
/* Thanh thống kê ở đầu tab Quản lý: nhận/phát hành tính theo hôm nay, tồn chờ tính tổng */
function renderStats(all) {
  const dayKey = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); };
  const today = dayKey(new Date().toISOString());
  let received = 0, released = 0, noresult = 0, pending = 0;
  all.forEach((r) => {
    const st = store.statusOf(r);
    if (!isDeferred(r) && !isRejected(r) && st === 'no-result') noresult += 1; /* F37/v117: hẹn lại + từ chối không tính vào hàng chờ */
    if (!isDeferred(r) && !isRejected(r) && st === 'pending-release') pending += 1;
    if (dayKey(r.createdAt) === today) received += 1;
    if (r.releaseAt && dayKey(r.releaseAt) === today) released += 1;
  });
  $('stat-received').textContent = received;
  $('stat-noresult').textContent = noresult;
  $('stat-pending').textContent = pending;
  $('stat-released').textContent = released;
}

/* Tab Quản lý chỉ hiện MỘT khung tại một thời điểm (v23): mặc định là khung
   Chưa kết quả (việc cần thao tác trước); khung Chờ phát hành ẩn, mở bằng nút chuyển. */
let managePanel = 'noresult';
let pendingSelectMode = false;
const pendingSelectedUids = new Set();

function setManagePanel(panel) {
  managePanel = panel === 'pending' ? 'pending' : 'noresult';
  if (managePanel !== 'pending' && pendingSelectMode) {
    pendingSelectMode = false;
    pendingSelectedUids.clear();
  }
  renderManage();
}

function updatePendingBatchBar() {
  const bar = $('pending-batch-bar');
  if (!bar) return;
  const total = $('list-pending') ? $('list-pending').children.length : 0;
  bar.classList.toggle('hidden', total === 0);
  const btnOpen = $('btn-pending-select');
  const btnVr = $('btn-voice-release');
  const ctrl = $('pending-select-controls');
  if (btnOpen) btnOpen.classList.toggle('hidden', pendingSelectMode);
  if (btnVr) btnVr.classList.toggle('hidden', pendingSelectMode);
  if (ctrl) ctrl.classList.toggle('hidden', !pendingSelectMode);
  const cnt = $('pending-sel-count');
  if (cnt) cnt.textContent = 'Đã chọn ' + pendingSelectedUids.size;
}

function releaseSelectedPending() {
  if (!pendingSelectedUids.size) { toast('Chưa chọn mẫu nào để phát hành'); return; }
  if (!requireOperator('phát hành hàng loạt')) return;
  const targets = [...pendingSelectedUids]
    .map((uid) => store.getByUid(uid))
    .filter((r) => r && !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'pending-release');
  if (!targets.length) { pendingSelectedUids.clear(); pendingSelectMode = false; renderManage(); return; }
  if (!confirm('Phát hành ' + targets.length + ' mẫu đã chọn?')) return;
  const nowIso = new Date().toISOString();
  let okCount = 0;
  targets.forEach((rec) => {
    const res = store.update(rec.uid, {
      releaseAt: nowIso, releaser: currentOperator,
      deferReason: '', deferNote: '', deferAt: null,
      rejectReason: '', rejectNote: '', rejectAt: null,
    });
    if (res.ok) {
      okCount += 1;
      acknowledgeOverdueSample(rec.uid);
      audit('release', 'Phát hành hàng loạt', res.record);
    }
  });
  pendingSelectedUids.clear();
  pendingSelectMode = false;
  renderManage();
  syncNativeAlarms();
  toast('Đã phát hành ' + okCount + ' mẫu');
}

function renderManage() {
  const all = store.getAll();
  renderStats(all);
  /* Cả hai khung Quản lý theo thứ tự tiếp nhận (v50): giờ nhận tăng dần — nhận
     trước lên đầu, nhận sau xuống cuối; mẫu khẩn không còn nhảy lên đầu (F24 cũ) */
  const pending = all.filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'pending-release')
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const noresult = all.filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'no-result')
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const pendingUidSet = new Set(pending.map((r) => r.uid));
  Array.from(pendingSelectedUids).forEach((u) => { if (!pendingUidSet.has(u)) pendingSelectedUids.delete(u); });
  if (!pending.length) pendingSelectMode = false;
  fillList($('list-pending'), $('empty-pending'), pending, { selectable: pendingSelectMode, selectedSet: pendingSelectedUids, selectAttr: 'data-pselect' });
  fillList($('list-noresult'), $('empty-noresult'), noresult, {});
  /* Áp dụng khung đang chọn + cập nhật số đếm trên 2 nút chuyển */
  $('group-noresult').classList.toggle('hidden', managePanel !== 'noresult');
  $('group-pending').classList.toggle('hidden', managePanel !== 'pending');
  $('btn-panel-noresult').classList.toggle('active', managePanel === 'noresult');
  $('btn-panel-pending').classList.toggle('active', managePanel === 'pending');
  $('count-noresult').textContent = noresult.length;
  $('count-pending').textContent = pending.length;
  $('count-deferred').textContent = deferredRecords().length; /* F37 */
  $('count-rejected').textContent = rejectedRecords().length; /* v117 */
  updatePendingBatchBar();
}

/* ================= Tab Lọc & Xuất PDF ================= */
function resultSummary(rec) {
  const type = getTestType(rec.typeId);
  if (!type) return '';
  return type.fields.map((f) => esc(f.label) + ': ' + esc(fieldDisplayValue(rec, f))).join('<br>');
}

function resultSummaryText(rec) {
  const type = getTestType(rec.typeId);
  if (!type) return '';
  return type.fields.map((f) => f.label + ': ' + fieldDisplayValue(rec, f)).join(', ');
}

function currentExportCriteria() {
  return {
    from: $('f-from').value || '',
    to: $('f-to').value || '',
    typeId: $('f-type').value || '',
    status: $('f-status').value || '',
    query: $('f-query').value || '',
    /* v90: lọc chi tiết — nội dung kết quả, khoảng giờ 3 mốc, mẫu hẹn lại */
    resultText: $('f-result-text').value || '',
    recvFrom: $('f-recv-from').value || '',
    recvTo: $('f-recv-to').value || '',
    resultFrom: $('f-result-from').value || '',
    resultTo: $('f-result-to').value || '',
    relFrom: $('f-rel-from').value || '',
    relTo: $('f-rel-to').value || '',
    defer: $('f-deferred').value || '',
    reject: $('f-rejected') ? ($('f-rejected').value || '') : '',
  };
}

const STATUS_LABELS = { 'no-result': 'Chưa kết quả', 'pending-release': 'Chờ phát hành', 'released': 'Đã phát hành' };

/* 75 -> "1 giờ 15 phút"; 40 -> "40 phút" */
function fmtDur(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return m + ' phút';
  return Math.floor(m / 60) + ' giờ ' + (m % 60) + ' phút';
}

function dayKeyOffset(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return LabStore.localDayKey(d);
}
function monthStartKey() {
  const d = new Date();
  return LabStore.localDayKey(new Date(d.getFullYear(), d.getMonth(), 1));
}
function syncExportDateChipState() {
  const chips = document.querySelectorAll('#export-date-chips .date-chip');
  if (!chips.length) return;
  const f = $('f-from').value || '';
  const t = $('f-to').value || '';
  const td = todayKey();
  const yd = dayKeyOffset(-1);
  const wk = dayKeyOffset(-6);
  const ms = monthStartKey();
  let match = '';
  if (f === td && t === td) match = 'today';
  else if (f === yd && t === yd) match = 'yesterday';
  else if (f === wk && t === td) match = 'week';
  else if (f === ms && t === td) match = 'month';
  else if (f === '' && t === '') match = 'all';
  chips.forEach((b) => b.classList.toggle('active', b.dataset.range === match));
}
function applyExportDateRange(range) {
  const td = todayKey();
  if (range === 'today') { $('f-from').value = td; $('f-to').value = td; }
  else if (range === 'yesterday') { const y = dayKeyOffset(-1); $('f-from').value = y; $('f-to').value = y; }
  else if (range === 'week') { $('f-from').value = dayKeyOffset(-6); $('f-to').value = td; }
  else if (range === 'month') { $('f-from').value = monthStartKey(); $('f-to').value = td; }
  else if (range === 'all') { $('f-from').value = ''; $('f-to').value = ''; }
  applyExport();
}
function updateAdvFilterBadge() {
  const badge = $('filter-adv-badge');
  if (!badge) return;
  let n = 0;
  if (($('f-result-text').value || '').trim()) n += 1;
  if ($('f-recv-from').value || $('f-recv-to').value) n += 1;
  if ($('f-result-from').value || $('f-result-to').value) n += 1;
  if ($('f-rel-from').value || $('f-rel-to').value) n += 1;
  if ($('f-deferred').value) n += 1;
  if ($('f-rejected') && $('f-rejected').value) n += 1;
  badge.textContent = String(n);
  badge.classList.toggle('hidden', n === 0);
}
function renderExportBreakdown(recs) {
  const el = $('export-breakdown');
  if (!el) return;
  if (!recs.length) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const overMs = (LAB_CONFIG.overdueMinutes || 60) * 60000;
  const nowMs = Date.now();
  let released = 0;
  let pending = 0;
  let noResult = 0;
  let deferred = 0;
  let rejected = 0;
  let overdue = 0;
  const byType = new Map();
  recs.forEach((r) => {
    const st = store.statusOf(r);
    if (isRejected(r)) rejected += 1;
    else if (isDeferred(r)) deferred += 1;
    else if (st === 'released') released += 1;
    else if (st === 'pending-release') pending += 1;
    else noResult += 1;
    if (!isDeferred(r) && !isRejected(r) && (st === 'no-result' || st === 'pending-release')
        && (nowMs - new Date(r.createdAt).getTime() > overMs)) {
      overdue += 1;
    }
    byType.set(r.typeId, (byType.get(r.typeId) || 0) + 1);
  });
  const chips = [
    '<span class="breakdown-chip ok">Đã PH: <b>' + released + '</b></span>',
    '<span class="breakdown-chip warn">Chờ PH: <b>' + pending + '</b></span>',
    '<span class="breakdown-chip muted">Chưa KQ: <b>' + noResult + '</b></span>',
  ];
  if (deferred > 0) chips.push('<span class="breakdown-chip defer">Hẹn lại: <b>' + deferred + '</b></span>');
  if (rejected > 0) chips.push('<span class="breakdown-chip rejected">Từ chối: <b>' + rejected + '</b></span>');
  if (overdue > 0) {
    chips.push('<span class="breakdown-chip overdue">Quá hạn (&gt;' + (LAB_CONFIG.overdueMinutes || 60) + 'p): <b>' + overdue + '</b></span>');
  }
  Array.from(byType.entries()).sort((a, b) => b[1] - a[1]).forEach(([typeId, count]) => {
    const t = getTestType(typeId);
    chips.push('<span class="breakdown-chip">' + esc(t ? t.name : typeId) + ': <b>' + count + '</b></span>');
  });
  el.innerHTML = chips.join('');
  el.classList.remove('hidden');
}

function applyExport() {
  syncExportDateChipState();
  updateAdvFilterBadge();
  const c = currentExportCriteria();
  let recs = store.filter(null, c);
  /* v90: lọc theo nội dung kết quả — so với đúng những gì người dùng THẤY:
     tên loại + nhãn trường + giá trị hiển thị (trường chips để trống hiện
     "Âm tính" thì tìm "âm tính" cũng thấy). */
  const needle = (c.resultText || '').trim().toLowerCase();
  if (needle) {
    recs = recs.filter((rec) => {
      const type = getTestType(rec.typeId);
      const parts = [rec.testId, type ? type.name : ''];
      if (type) type.fields.forEach((f) => {
        const v = (rec.results && rec.results[f.key]) || '';
        const shown = f.type === 'chips' ? (v === '' ? 'Âm tính' : v) : (f.type === 'tick' ? (v === '' ? 'Chưa có KQ' : 'Đã có KQ') : v);
        parts.push(f.label, shown);
      });
      return parts.join(' ').toLowerCase().indexOf(needle) >= 0;
    });
  }
  recs = recs.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); /* thứ tự tiếp nhận (v50) */
  fillList($('list-export'), $('empty-export'), recs, { readonly: true });
  $('export-count').textContent = 'Có ' + recs.length + ' kết quả';
  const tat = LabStore.tatStats(recs);
  $('export-stats').textContent = !recs.length ? '' :
    (tat.count === 0
      ? 'Chưa có mẫu nào đã phát hành trong danh sách này nên chưa tính được thời gian trả kết quả.'
      : 'Đã phát hành ' + tat.count + '/' + recs.length + ' mẫu · Thời gian trả kết quả: trung bình ' + fmtDur(tat.avgMinutes) +
        ' · nhanh nhất ' + fmtDur(tat.minMinutes) + ' · lâu nhất ' + fmtDur(tat.maxMinutes));
  renderExportBreakdown(recs);
  /* Vùng in: dựng theo cấu hình bản in của người dùng (v27) */
  const rangeText = (c.from || c.to) ? '(' + (c.from ? fmtDayInput(c.from) : '...') + ' đến ' + (c.to ? fmtDayInput(c.to) : '...') + ')' : '';
  const tatText = (tat.count > 0)
    ? 'Đã phát hành ' + tat.count + '/' + recs.length + ' mẫu · Thời gian trả kết quả: trung bình ' + fmtDur(tat.avgMinutes) +
      ' · nhanh nhất ' + fmtDur(tat.minMinutes) + ' · lâu nhất ' + fmtDur(tat.maxMinutes)
    : '';
  $('print-area').innerHTML = renderSheet(printSettings, recs, { rangeText, tatText });
  drawSheetBarcodes($('print-area')); /* mã vạch khối tài liệu (F21) */
  printAreaKind = 'results'; /* #print-area đang giữ tờ kết quả (F30) */
  updatePrintPageStyle();
  return recs;
}

/* ================= Xuất CSV + thống kê TAT (F10) ================= */
/* CSV ngăn cách bằng ";" + BOM UTF-8 để mở đúng tiếng Việt trong Excel trên Windows.
   Nội dung xuất = đúng danh sách đang lọc ở tab Lọc & Xuất. */
function fieldCellRawValue(rec, fieldLabel) {
  const type = getTestType(rec.typeId);
  if (!type) return '';
  const f = type.fields.find((x) => x.label === fieldLabel);
  if (!f) return '';
  return fieldDisplayValue(rec, f);
}
function buildCsv(recs) {
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const list = recs || [];
  const split = !!(printSettings && printSettings.resultsMode === 'split');
  const splitCols = split ? splitFieldColumns(printSettings, list) : null;
  const tailCols = ['Ghi chú', 'Giờ nhận', 'Giờ phát hành', 'Trạng thái', 'Thời gian trả kết quả (phút)', 'KTV nhận', 'KTV thực hiện', 'KTV phát hành', 'Hẹn lại / Từ chối'];
  const head = split
    ? ['STT', 'ID Xét Nghiệm', 'Loại xét nghiệm'].concat(splitCols.map((c) => c.fieldLabel), tailCols)
    : ['STT', 'ID Xét Nghiệm', 'Loại xét nghiệm', 'Kết quả'].concat(tailCols);
  const lines = [head.map(cell).join(';')];
  list.forEach((rec, i) => {
    const type = getTestType(rec.typeId);
    const tatMin = rec.releaseAt ? Math.round((new Date(rec.releaseAt) - new Date(rec.createdAt)) / 60000) : '';
    const excText = isRejected(rec)
      ? ('Từ chối: ' + rejectReasonLabel(rec) + (rec.rejectNote ? ' (' + rec.rejectNote + ')' : ''))
      : (isDeferred(rec) ? ('Hẹn lại: ' + deferReasonLabel(rec) + (rec.deferNote ? ' (' + rec.deferNote + ')' : '')) : '');
    const resultCells = split
      ? splitCols.map((c) => fieldCellRawValue(rec, c.fieldLabel))
      : [resultSummaryText(rec)];
    lines.push(
      [i + 1, rec.testId, type ? type.name : rec.typeId]
        .concat(resultCells, [
          rec.note || '',
          fmtFull(rec.createdAt),
          rec.releaseAt ? fmtFull(rec.releaseAt) : '',
          STATUS_LABELS[store.statusOf(rec)] || '',
          tatMin,
          rec.receiver || '',
          rec.performer || '',
          rec.releaser || '',
          excText,
        ])
        .map(cell).join(';')
    );
  });
  return '\uFEFF' + lines.join('\r\n');
}

function exportCsv() {
  const recs = applyExport();
  if (!recs.length) { toast('Không có kết quả nào để xuất'); return; }
  const delivered = downloadTextFile(stampName('labentry-ket-qua', '.csv'), buildCsv(recs), 'text/csv;charset=utf-8');
  const done = (how) => toast(how === 'fail' ? 'Không xuất được file CSV trên thiết bị này' : 'Đã xuất CSV: ' + recs.length + ' kết quả');
  if (delivered && typeof delivered.then === 'function') delivered.then(done);
  else done(delivered);
}

/* ================= Sao lưu / phục hồi (F8) ================= */
function stampName(prefix, ext) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return prefix + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + ext;
}

/* Đưa một nội dung text thành file cho người dùng (sao lưu + CSV + nhắc lịch).
   Ba kênh theo thứ tự (F28, v52):
   1) Cầu nối file native trong vỏ app (window.LabFileNative.saveFile) — ghi
      thẳng vào thư mục Tải xuống của máy, trả 'OK'/'ERR'.
   2) Web Share kèm file (navigator.canShare) — người dùng tự chọn nơi lưu/gửi.
   3) Tải xuống kiểu trình duyệt (blob + <a download>) — chạy tốt trên trình
      duyệt thường, nhưng WebView của vỏ app NUỐT LẶNG thao tác này (không ghi
      file, không báo lỗi) nên khi đang ở trong vỏ app mà hai kênh trên không
      có thì phải trả 'fail' thay vì giả vờ thành công.
   Trả về 'native' | 'share' | 'download' | 'fail' (kênh share trả Promise).
   Bối cảnh: tới v51, exportBackupFile báo "Đã xuất file sao lưu" vô điều kiện
   nên trong bản APK file không hề tồn tại mà người dùng tưởng đã sao lưu —
   lỗi do Minh phát hiện trên máy thật 2026-11-08 (161 bản ghi). */
function downloadTextFile(name, text, mime) {
  const type = mime || 'text/plain;charset=utf-8';
  try {
    if (window.LabFileNative && typeof window.LabFileNative.saveFile === 'function') {
      return window.LabFileNative.saveFile(name, text) === 'OK' ? 'native' : 'fail';
    }
  } catch (e) { /* cầu nối lỗi -> thử kênh khác */ }
  try {
    const file = new File([text], name, { type });
    if (navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file] }).then(() => 'share', () => 'fail');
    }
  } catch (e) { /* không chia sẻ được file -> thử tải thường */ }
  const inShell = !!(window.Capacitor || window.LabAlarmNative ||
    (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.labAlarm));
  try {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    if (url) {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  } catch (e) { /* môi trường không hỗ trợ tải file (vd môi trường test) */ }
  return inShell ? 'fail' : 'download';
}

/* #print-area đang giữ tờ nào: 'results' (kết quả) hay 'handover' (bàn giao).
   Theo dõi tường minh để sự kiện in của hệ thống không ghi đè nhầm tờ (F30). */
let printAreaKind = 'results';
let lastPrintViaNative = false; /* lần in gần nhất có đi qua cầu nối native không */

/* In tờ hiện tại (bản kết quả / tờ bàn giao / xem trước bố cục). Trong vỏ
   app, window.print() của WebView là hàm rỗng — không có hộp thoại in nào
   hiện ra (Minh phát hiện trên APK 2026-11-08: sao lưu đã sửa ở F28 nhưng
   in/xuất PDF vẫn không chạy). Khi có cầu nối native thì gọi
   LabFileNative.print() -> PrintManager của Android (hộp thoại in hệ thống,
   có cả "Lưu thành PDF"); ngoài vỏ app giữ nguyên window.print(). (F29) */
function printSheet(opts) {
  if (printAreaKind !== 'traylabel') {
    const tst = $('tray-page-style');
    if (tst) tst.textContent = '';
  }
  const o = opts || {};
  let nativeOpts = null;
  if (o.kind === 'traylabel' || printAreaKind === 'traylabel') {
    const sz = trayLabelSize || { mode: 'a4', w: 175, h: 85 };
    const isA4 = sz.mode === 'a4';
    nativeOpts = {
      pageSize: o.pageSize || (isA4 ? 'A4' : 'custom'),
      orient: o.orient || (isA4 ? 'portrait' : (sz.w >= sz.h ? 'landscape' : 'portrait')),
      widthMm: o.widthMm || (isA4 ? 210 : sz.w),
      heightMm: o.heightMm || (isA4 ? 297 : sz.h),
      marginMm: o.marginMm !== undefined ? o.marginMm : (isA4 ? 12 : 0),
      jobName: o.jobName || ('LabEntry-TemKhay-' + (currentTrayCode || 'label')),
    };
  } else if (printAreaKind === 'handover') {
    nativeOpts = {
      pageSize: 'A4',
      orient: 'portrait',
      marginMm: 12,
      jobName: o.jobName || 'LabEntry-BanGiao',
    };
  } else {
    const s = printSettings || {};
    const marginMm = s.margin === 'narrow' ? 10 : s.margin === 'wide' ? 20 : 15;
    nativeOpts = {
      pageSize: s.pageSize || 'A4',
      orient: s.orient || 'portrait',
      marginMm,
      jobName: o.jobName || (s.style === 'ledger' ? 'LabEntry-SoTheoDoi' : 'LabEntry-KetQua'),
    };
  }
  try {
    if (window.LabFileNative && typeof window.LabFileNative.printWithOptions === 'function') {
      lastPrintViaNative = true;
      window.LabFileNative.printWithOptions(JSON.stringify(nativeOpts));
      return;
    }
    if (window.LabFileNative && typeof window.LabFileNative.print === 'function') {
      lastPrintViaNative = true;
      window.LabFileNative.print();
      return;
    }
  } catch (e) { /* cầu nối lỗi -> thử in thường */ }
  lastPrintViaNative = false;
  if (typeof window.print === 'function') window.print();
}

function exportBackupFile() {
  const obj = JSON.parse(store.exportBackup());
  if (typesCustom) obj.types = getTestTypes(); /* kèm danh mục tự tạo để sang máy khác phục hồi đủ loại */
  try {
    obj.printLayout = JSON.parse(JSON.stringify(printSettings)); /* bố cục bản in đi kèm file (đợt 2) */
    obj.printPresets = JSON.parse(JSON.stringify(printPresets)); /* thư viện mẫu bố cục (v30) */
    obj.staff = staffList.slice(); /* danh sách KTV (v30) */
    obj.adminPin = adminPin; /* mã Quản trị phòng (v123) */
    obj.operator = currentOperator; /* KTV trực đang chọn (v30) */
    obj.auditLog = JSON.parse(JSON.stringify(auditLog)); /* nhật ký thao tác (F22) */
    obj.trays = JSON.parse(JSON.stringify(trays)); /* khay lưu mẫu (F33) */
  } catch (e) { /* bỏ qua nếu lỗi sao chép */ }
  const count = store.getAll().length;
  const delivered = downloadTextFile(stampName('labentry-sao-luu', '.json'), JSON.stringify(obj, null, 2), 'application/json');
  /* Chỉ ghi nhận sao lưu + báo thành công khi file THẬT SỰ được giao (F28):
     trước đây báo thành công vô điều kiện kể cả khi vỏ app nuốt mất file */
  const markDone = (how) => {
    if (how === 'fail') {
      toast('Không xuất được file sao lưu trên thiết bị này — dữ liệu vẫn còn nguyên trong app');
      return;
    }
    /* Ghi nhớ lần sao lưu gần nhất để tắt thanh nhắc + hiện ở thẻ sao lưu (F24) */
    appMeta.lastBackupAt = new Date().toISOString();
    saveMeta();
    renderBackupNag();
    toast('Đã xuất file sao lưu: ' + count + ' bản ghi');
  };
  if (delivered && typeof delivered.then === 'function') delivered.then(markDone);
  else markDone(delivered);
  return obj;
}

/* Nạp dữ liệu từ nội dung file sao lưu (đồng bộ, tách riêng để test được).
   mode = 'replace' (mặc định): thay toàn bộ dữ liệu bằng dữ liệu trong file.
   mode = 'merge': chỉ thêm các mẫu máy này chưa có (trùng ID + loại thì bỏ qua),
                   dữ liệu hiện tại giữ nguyên.
   Trả về true nếu đã nạp.
   File từ v19 có thể kèm "types" (danh mục tự tạo): chế độ thay -> áp dụng nguyên
   danh mục của file; chế độ gộp -> hợp nhất (chỉ thêm loại mà máy này chưa có). */
function importBackupText(text, mode) {
  const merge = mode === 'merge';
  if (!merge && syncActive()) {
    /* v87: "Phục hồi" thay TOÀN BỘ dữ liệu — khi dùng chung qua máy chủ LAN nó sẽ xóa dữ liệu của cả phòng. Chặn. */
    alert('Máy này đang dùng chung dữ liệu qua máy chủ LAN nên KHÔNG dùng được "Phục hồi" (thay toàn bộ sẽ làm mất dữ liệu chung của các máy khác).\n\nHãy dùng nút "Gộp dữ liệu từ file…": mẫu chưa có sẽ được thêm, mẫu trùng khác nội dung sẽ báo xung đột để chọn.');
    return false;
  }
  let fileTypes = null;
  let fileLayout = null;
  let fileStaff = null;
  let filePresets = null;
  let fileAudit = null;
  let fileTrays = null;
  let fileAdminPin;
  try {
    const raw = JSON.parse(text);
    if (raw && raw.kind === 'labentry-server-backup' && raw.state && typeof raw.state === 'object') {
      const st = raw.state;
      if (st.types && Array.isArray(st.types.list)) fileTypes = st.types.list;
      if (st.staff && typeof st.staff === 'object') {
        fileStaff = sanitizeStaffList(Object.values(st.staff).filter((x) => x && !x.deleted && x.entry).map((x) => x.entry));
      }
      if (st.trays && typeof st.trays === 'object') {
        fileTrays = LabTrayCore.sanitizeTrays(Object.values(st.trays).filter((x) => x && !x.deleted && x.entry).map((x) => x.entry));
      }
      if (Array.isArray(st.audit)) fileAudit = sanitizeAuditLog(st.audit);
      if (st.adminPin && st.adminPin.entry) fileAdminPin = normalizeAdminPinObj(st.adminPin.entry);
    } else {
      if (raw && Array.isArray(raw.types)) fileTypes = raw.types;
      if (raw && raw.printLayout && typeof raw.printLayout === 'object') fileLayout = raw.printLayout;
      if (raw && Array.isArray(raw.staff)) fileStaff = sanitizeStaffList(raw.staff);
      if (raw && Array.isArray(raw.printPresets)) filePresets = raw.printPresets.filter((p) => p && typeof p.name === 'string' && p.name.trim() && p.settings && typeof p.settings === 'object');
      if (raw && Array.isArray(raw.auditLog)) fileAudit = sanitizeAuditLog(raw.auditLog);
      if (raw && Array.isArray(raw.trays)) fileTrays = LabTrayCore.sanitizeTrays(raw.trays);
      if (raw && Object.prototype.hasOwnProperty.call(raw, 'adminPin')) fileAdminPin = normalizeAdminPinObj(raw.adminPin);
    }
  } catch (e) { /* JSON hỏng: parseBackup bên dưới sẽ báo lỗi cụ thể */ }
  if (fileTypes) {
    const errs = validateTypeDefs(fileTypes);
    if (errs.length) { alert('Danh mục xét nghiệm trong file sao lưu không hợp lệ: ' + errs[0]); return false; }
  }
  const prevTypes = getTestTypes();
  const prevCustom = typesCustom;
  const restoreTypes = () => { setTestTypes(prevCustom ? prevTypes : null); typesCustom = prevCustom; };
  let appliedTypes = null;
  if (fileTypes) {
    appliedTypes = merge
      ? prevTypes.concat(fileTypes.filter((t) => !prevTypes.some((x) => x.id === t.id)))
      : fileTypes;
    setTestTypes(appliedTypes); /* áp tạm để kiểm tra bản ghi theo đúng danh mục liên quan */
    ensureBuiltinTypes({ persist: false }); /* v117: loại hệ thống phải có mặt để bản ghi KSK trong file đọc được, chưa ghi localStorage trước khi xác nhận */
  }
  let parsed;
  try {
    parsed = store.parseBackup(text);
  } catch (e) {
    restoreTypes();
    alert('Không đọc được file sao lưu: ' + e.message);
    return false;
  }
  const when = parsed.exportedAt ? fmtFull(parsed.exportedAt) : 'không rõ thời gian';
  const typeNote = fileTypes
    ? (merge ? '\nFile có kèm danh mục xét nghiệm — các loại máy này chưa có sẽ được thêm vào danh mục.' : '\nFile có kèm danh mục xét nghiệm riêng — danh mục trên máy này cũng sẽ được thay bằng danh mục trong file.')
    : '';
  const layoutNote = (!merge && fileLayout)
    ? '\nFile có kèm bố cục bản in — bố cục bản in trên máy này cũng sẽ được thay bằng bố cục trong file.'
    : '';
  const packNote = (fileStaff || filePresets)
    ? (merge
      ? '\nFile có kèm danh sách KTV và mẫu bố cục — chỉ thêm những tên/mẫu máy này chưa có. KTV trực của máy được giữ nguyên.'
      : '\nFile có kèm danh sách KTV và các mẫu bố cục — máy này sẽ dùng theo file. Riêng KTV trực sẽ đặt lại thành \'chưa chọn\' — phục hồi xong hãy chọn lại người trực.')
    : '';
  const auditNote = fileAudit
    ? (merge
      ? '\nFile có kèm nhật ký thao tác — các dòng nhật ký trong file sẽ được hợp nhất vào nhật ký của máy này.'
      : '\nFile có kèm nhật ký thao tác — nhật ký trên máy này sẽ được thay bằng nhật ký trong file.')
    : '';
  const trayNote = fileTrays
    ? (merge
      ? '\nFile có kèm dữ liệu khay lưu mẫu — khay nào (theo mã khay) máy này chưa có sẽ được thêm; khay trùng mã giữ nguyên của máy này.'
      : '\nFile có kèm dữ liệu khay lưu mẫu — dữ liệu khay trên máy này sẽ được thay bằng dữ liệu trong file.')
    : '';
  const ask = merge
    ? 'File sao lưu có ' + parsed.records.length + ' bản ghi (xuất lúc ' + when + ').' + typeNote + layoutNote + packNote + auditNote + trayNote + '\n\nGỘP sẽ thêm các mẫu máy này CHƯA có; mẫu trùng ID + loại sẽ bị bỏ qua. Dữ liệu hiện tại được giữ nguyên. Tiếp tục?'
    : 'File sao lưu có ' + parsed.records.length + ' bản ghi (xuất lúc ' + when + ').' + typeNote + layoutNote + packNote + auditNote + trayNote + '\n\nPhục hồi sẽ THAY TOÀN BỘ dữ liệu hiện tại trên máy này. Tiếp tục?';
  if (!confirm(ask)) {
    restoreTypes();
    return false;
  }
  if (merge) {
    /* v87: đang dùng chung dữ liệu -> mẫu trùng (ID + loại) nhưng KHÁC nội dung không được bỏ qua im lặng:
       gửi lên máy chủ để so với bản chung; khác thì vào mục Xung đột cho KTV chọn. */
    const differing = syncActive() ? parsed.records.filter((r) => { const d = store.findDuplicate(r); return d && !LabSyncCore.contentEqual(d, r); }) : [];
    const res = store.mergeBackup(text);
    if (differing.length) {
      labSync.importRecords(differing)
        .then((st) => toast('Mẫu trùng khác nội dung: ' + (st.conflicts || 0) + ' xung đột cần xem (mở 🔗 Đồng bộ LAN), ' + (st.same || 0) + ' giống hệt đã gộp'))
        .catch(() => toast('Máy đang mất kết nối máy chủ — ' + differing.length + ' mẫu trùng khác nội dung CHƯA được so sánh. Gộp lại file này khi có mạng.'));
    }
    if (fileStaff) {
      const before = staffList.length;
      fileStaff.forEach((n) => { if (!staffList.some((x) => x.name.toLowerCase() === n.name.toLowerCase())) staffList.push(n); });
      if (staffList.length !== before) { persistStaff(); renderOperatorControls(); }
    }
    if (filePresets) {
      let addedP = 0;
      filePresets.forEach((p) => {
        if (!printPresets.some((x) => x.name === p.name)) { printPresets.push({ name: p.name, settings: normalizePrintSettings(p.settings) }); addedP += 1; }
      });
      if (addedP > 0) savePresets();
    }
    if (fileAudit) {
      const have = new Set(auditLog.map((e) => e.id));
      fileAudit.forEach((e) => { if (!have.has(e.id)) { auditLog.push(e); if (labSync) labSync.notifyAudit(e); } });
      auditLog.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      if (auditLog.length > AUDIT_CAP) auditLog = auditLog.slice(auditLog.length - AUDIT_CAP);
      saveAuditLog();
    }
    if (fileTrays) {
      /* F33: gộp khay theo mã — khay trùng mã giữ nguyên của máy này */
      let addedT = 0;
      fileTrays.forEach((t) => { if (!LabTrayCore.getTray(trays, t.code)) { trays.push(t); addedT += 1; } });
      if (addedT > 0) saveTrays();
    }
    if (fileAdminPin && !adminPin) { adminPin = fileAdminPin; persistAdminPin(); }
    audit('merge', 'Gộp dữ liệu từ file sao lưu: thêm ' + res.added + ' mẫu mới, bỏ qua ' + res.skipped + ' mẫu trùng', null);
    if (fileTypes) persistTypes();
    refreshTypeSelects();
    refreshCurrent();
    toast('Đã gộp dữ liệu: thêm ' + res.added + ' mẫu mới, bỏ qua ' + res.skipped + ' mẫu trùng');
  } else {
    const res = store.importBackup(text);
    if (fileLayout) {
      /* Bố cục bản in trong file (đợt 2): phục hồi thì áp dụng luôn;
         gộp dữ liệu thì không đụng tới bố cục của máy này */
      printSettings = normalizePrintSettings(fileLayout);
      savePrintSettings();
      updatePrintPageStyle();
    }
    if (fileStaff) { staffList = fileStaff; persistStaff(); }
    /* Theo yêu cầu của Minh (v34): phục hồi KHÔNG nhận KTV trực từ file — luôn
       đặt lại thành "chưa chọn" để người dùng máy này tự chọn lại ca trực (qua PIN).
       Ngược lại, GỘP dữ liệu thì giữ nguyên KTV trực đang chọn của máy. */
    currentOperator = '';
    persistOperator();
    renderOperatorControls();
    if (filePresets) {
      printPresets = filePresets.map((p) => ({ name: p.name, settings: normalizePrintSettings(p.settings) }));
      savePresets();
    }
    /* Nhật ký (F22): phục hồi thì nhật ký của máy = nhật ký trong file (file cũ
       không có thì bắt đầu trống), rồi ghi dòng phục hồi vào chính nhật ký mới */
    auditLog = fileAudit || [];
    saveAuditLog();
    /* F33: file có dữ liệu khay thì thay theo file; file cũ (trước F33)
       không có thì GIỮ khay của máy — vị trí mẫu gắn với khay vật lý, tránh
       mất trắng khi phục hồi một file sao lưu cũ */
    if (fileTrays) { trays = fileTrays; saveTrays(); }
    if (fileAdminPin !== undefined) { adminPin = fileAdminPin; persistAdminPin(); }
    audit('restore', 'Phục hồi toàn bộ từ file sao lưu: ' + res.count + ' bản ghi (file xuất lúc ' + when + ')', null);
    if (fileTypes) persistTypes();
    refreshTypeSelects();
    refreshCurrent();
    toast('Đã phục hồi ' + res.count + ' bản ghi từ file sao lưu');
  }
  return true;
}

let pendingImportMode = 'replace';

async function handleBackupFile(file) {
  if (!file) return false;
  let text;
  try { text = await file.text(); } catch (e) { alert('Không đọc được file đã chọn.'); return false; }
  return importBackupText(text, pendingImportMode);
}

/* ================= Quản lý danh mục xét nghiệm (F9) =================
   Danh mục tự tạo lưu ở localStorage (khóa labentry.types.v1), nạp lúc khởi động.
   Chưa có danh mục tự tạo -> dùng 6 loại mặc định trong config.js. */
const TYPES_KEY = 'labentry.types.v1';
const LEVELS_PRESETS = { '1': ['(+)'], '2': ['(+)', '(++)'], '3': ['(+)', '(++)', '(+++)'] };
let typesCustom = false;

/* Kiểm tra một danh mục: trả về mảng lỗi (rỗng = hợp lệ) */
function validateTypeDefs(list) {
  const errors = [];
  if (!Array.isArray(list) || !list.length) { errors.push('Danh mục phải có ít nhất 1 loại xét nghiệm'); return errors; }
  const seenIds = new Set();
  list.forEach((t, ti) => {
    const where = 'Loại thứ ' + (ti + 1) + (t && t.name ? ' (' + t.name + ')' : '');
    if (!t || typeof t.id !== 'string' || !t.id.trim()) { errors.push(where + ': thiếu mã loại'); return; }
    if (seenIds.has(t.id)) errors.push(where + ': mã loại bị trùng');
    seenIds.add(t.id);
    if (typeof t.name !== 'string' || !t.name.trim()) errors.push(where + ': thiếu tên loại');
    if (t.waitMinutes !== undefined && (!isFinite(t.waitMinutes) || t.waitMinutes < 1)) errors.push(where + ': số phút bấm giờ không hợp lệ');
    if (!Array.isArray(t.fields) || !t.fields.length) { errors.push(where + ': phải có ít nhất 1 trường kết quả'); return; }
    const seenKeys = new Set();
    const fieldMap = {};
    t.fields.forEach((f, fi) => {
      const fw = where + ', trường thứ ' + (fi + 1);
      if (!f || typeof f.key !== 'string' || !f.key.trim()) { errors.push(fw + ': thiếu khóa trường'); return; }
      if (seenKeys.has(f.key)) errors.push(fw + ': khóa trường bị trùng');
      seenKeys.add(f.key);
      fieldMap[f.key] = f;
      if (typeof f.label !== 'string' || !f.label.trim()) errors.push(fw + ': thiếu nhãn trường');
      if (f.type !== 'text' && f.type !== 'chips' && f.type !== 'tick') errors.push(fw + ': dạng trường phải là text, chips hoặc tick');
      if (f.type === 'chips' && (!Array.isArray(f.levels) || !f.levels.length || f.levels.some((lv) => typeof lv !== 'string' || !lv))) {
        errors.push(fw + ': trường dạng nút chọn phải có ít nhất 1 mức');
      }
    });
    /* Nút nhập kết quả nhanh (v25): không bắt buộc phải có; nếu có thì phải hợp lệ */
    if (t.quick !== undefined) {
      if (!Array.isArray(t.quick)) {
        errors.push(where + ': mục nhập nhanh phải là một danh sách');
      } else {
        if (t.quick.length > 8) errors.push(where + ': mỗi loại tối đa 8 nút nhập nhanh');
        t.quick.forEach((q, qi) => {
          const qw = where + ', nút nhập nhanh thứ ' + (qi + 1);
          if (!q || typeof q.label !== 'string' || !q.label.trim()) { errors.push(qw + ': thiếu tên nút'); return; }
          if (!q.values || typeof q.values !== 'object' || Array.isArray(q.values)) { errors.push(qw + ': thiếu bộ giá trị kết quả'); return; }
          Object.keys(q.values).forEach((k) => {
            const fd = fieldMap[k];
            if (!fd) { errors.push(qw + ': giá trị gắn cho trường không tồn tại (' + k + ')'); return; }
            const v = q.values[k];
            if (typeof v !== 'string') { errors.push(qw + ': giá trị của trường ' + fd.label + ' phải là dạng chữ'); return; }
            if (fd.type === 'chips' && v !== '' && !(fd.levels || []).includes(v)) {
              errors.push(qw + ': mức của trường ' + fd.label + ' không nằm trong các mức cho phép của trường');
            }
          });
        });
      }
    }
  });
  return errors;
}

function loadSavedTypes() {
  try {
    const raw = localStorage.getItem(TYPES_KEY);
    if (!raw) return;
    const list = JSON.parse(raw);
    if (!validateTypeDefs(list).length) {
      setTestTypes(list);
      typesCustom = true;
    }
  } catch (e) { /* danh mục lưu hỏng -> dùng mặc định */ }
}

/* v117: loại HỆ THỐNG (builtin — 3 loại KSK) phải luôn có mặt trong danh
   mục đang dùng với ĐÚNG định nghĩa gốc: máy đã lưu danh mục riêng từ bản
   cũ, file sao lưu cũ hay danh mục đồng bộ từ máy khác đều có thể thiếu
   hoặc mang định nghĩa cũ (v117 từng gộp KSK thành 1 loại 3 ống — v118
   tách lại thành 3 loại riêng). Thiếu thì bổ sung, khác thì thay bằng bản
   gốc, rồi lưu lại tại chỗ (không phát sự kiện đồng bộ — máy khác tự sửa). */
function ensureBuiltinTypes(opts) {
  const builtins = LAB_CONFIG.testTypes.filter((t) => t.builtin);
  if (!builtins.length) return;
  const cur = getTestTypes().slice();
  let changed = false;
  builtins.forEach((b) => {
    const canon = JSON.parse(JSON.stringify(b));
    const i = cur.findIndex((t) => t.id === b.id);
    if (i < 0) { cur.push(canon); changed = true; }
    else if (JSON.stringify(cur[i]) !== JSON.stringify(canon)) { cur[i] = canon; changed = true; }
  });
  if (!changed) return;
  setTestTypes(cur);
  if (!opts || opts.persist !== false) {
    typesCustom = true;
    safeStorageSet(TYPES_KEY, JSON.stringify(getTestTypes()));
  }
}

function persistTypes() {
  safeStorageSet(TYPES_KEY, JSON.stringify(getTestTypes()));
  typesCustom = true;
  if (labSync && !applyingRemoteTypes) labSync.notifyTypes(); /* v87: danh mục đổi -> gửi cho các máy khác */
}

/* Dựng lại 3 ô chọn loại (form nhập, bộ lọc, máy quét) theo danh mục hiện hành, giữ lựa chọn cũ nếu còn */
function refreshTypeSelects() {
  [['select-type', false], ['f-type', true], ['scanner-type-select', false]].forEach(([id, includeAll]) => {
    const el = $(id);
    if (!el) return;
    const prev = el.value;
    buildTypeOptions(el, includeAll);
    if ([...el.options].some((o) => o.value === prev)) el.value = prev;
  });
}

function openTypes() { switchView('types'); }

function renderTypes() {
  const ul = $('types-list');
  const all = store.getAll();
  ul.innerHTML = '';
  getTestTypes().forEach((t) => {
    const used = all.filter((r) => r.typeId === t.id).length;
    const li = document.createElement('li');
    li.innerHTML =
      '<div class="type-info"><div class="type-name">' + esc(t.name) + '</div>' +
      '<div class="type-meta">' + t.fields.length + ' trường kết quả' +
      (t.quick && t.quick.length ? ' · ⚡ ' + t.quick.length + ' nút nhập nhanh' : '') +
      (t.waitMinutes ? ' · ⏱ bấm giờ ' + t.waitMinutes + ' phút' : '') +
      (used ? ' · đang có ' + used + ' bản ghi' : '') + '</div></div>' +
      (t.builtin
        ? '<div class="type-actions"><span class="type-meta">Loại hệ thống — không sửa/xóa</span></div>'
        : '<div class="type-actions">' +
          '<button type="button" class="mini-btn" data-tedit="' + esc(t.id) + '">Sửa</button>' +
          '<button type="button" class="mini-btn danger" data-tdel="' + esc(t.id) + '">Xóa</button></div>');
    ul.appendChild(li);
  });
  $('empty-types').classList.toggle('hidden', getTestTypes().length > 0);
}

function deleteType(typeId) {
  const t = getTestType(typeId);
  if (!t) return;
  if (t.builtin) { alert('Loại "' + t.name + '" là loại hệ thống của app — không xóa được.'); return; }
  const used = store.getAll().filter((r) => r.typeId === typeId).length;
  if (used > 0) {
    alert('Không xóa được: đang có ' + used + ' bản ghi thuộc loại "' + t.name + '". Muốn xóa loại này, trước hết phải xóa/đổi các bản ghi đó.');
    return;
  }
  if (getTestTypes().length <= 1) { alert('Phải giữ lại ít nhất 1 loại xét nghiệm.'); return; }
  if (!confirm('Xóa loại xét nghiệm "' + t.name + '" khỏi danh mục?')) return;
  setTestTypes(getTestTypes().filter((x) => x.id !== typeId));
  persistTypes();
  refreshTypeSelects();
  renderTypes();
  toast('Đã xóa loại ' + t.name);
}

function resetTypes() {
  const defaults = LAB_CONFIG.testTypes;
  const orphans = store.getAll().filter((r) => !defaults.some((t) => t.id === r.typeId)).length;
  if (orphans > 0) {
    alert('Chưa khôi phục mặc định được: đang có ' + orphans + ' bản ghi thuộc các loại tự thêm. Hãy xóa các bản ghi đó trước.');
    return;
  }
  if (!confirm('Khôi phục danh mục về ' + defaults.length + ' loại mặc định ban đầu? Các loại tự thêm (chưa có bản ghi) sẽ bị xóa.')) return;
  try { localStorage.removeItem(TYPES_KEY); } catch (e) { /* bỏ qua */ }
  setTestTypes(null);
  typesCustom = false;
  if (labSync && !applyingRemoteTypes) labSync.notifyTypes();
  refreshTypeSelects();
  renderTypes();
  toast('Đã khôi phục ' + defaults.length + ' loại mặc định');
}

/* ---- Form thêm/sửa một loại ---- */
let typeFormState = null;

function slugWords(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}
function uniqueKey(base, used) {
  let k = base || 'truong';
  let n = 2;
  while (used.has(k)) { k = (base || 'truong') + (n++); }
  used.add(k);
  return k;
}

function openTypeForm(typeId) {
  const src = typeId ? getTestType(typeId) : null;
  if (src && src.builtin) { alert('Loại "' + src.name + '" là loại hệ thống của app — không sửa được.'); return; }
  typeFormState = src
    ? { id: src.id, fields: src.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, levels: (f.levels || LEVELS_PRESETS['3']).slice() })),
        quick: (src.quick || []).map((q) => ({ label: q.label, values: Object.assign({}, q.values) })) }
    : { id: null, fields: [{ key: '', label: '', type: 'text', levels: LEVELS_PRESETS['3'].slice() }], quick: [] };
  ensureTypeFormKeys();
  $('tf-title').textContent = src ? 'Sửa loại xét nghiệm' : 'Thêm loại xét nghiệm';
  $('tf-name').value = src ? src.name : '';
  $('tf-wait').value = src && src.waitMinutes ? src.waitMinutes : '';
  $('tf-error').classList.add('hidden');
  renderTypeFieldRows();
  renderTypeQuickRows();
  switchView('typeform');
}

/* Mọi trường trong form sửa loại phải có khóa ngay từ đầu (v25): các nút nhập
   nhanh gắn giá trị theo khóa trường, nên không thể chờ tới lúc lưu mới sinh khóa.
   Trường mới chưa có nhãn thì nhận khóa tạm "truong..." và được sinh lại theo
   nhãn ngay khi người dùng gõ nhãn (xem maybeRegenFieldKey). */
function ensureTypeFormKeys() {
  const used = new Set(typeFormState.fields.map((f) => f.key).filter(Boolean));
  typeFormState.fields.forEach((f) => {
    if (f.key) return;
    const words = slugWords((f.label || '').trim());
    const camel = words.length ? words[0] + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('') : '';
    f.key = uniqueKey(camel, used);
  });
}

function maybeRegenFieldKey(i) {
  const f = typeFormState.fields[i];
  if (!f.key || !/^truong\d*$/.test(f.key)) return;
  const words = slugWords((f.label || '').trim());
  if (!words.length) return;
  const camel = words[0] + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  const used = new Set(typeFormState.fields.map((x, xi) => (xi === i ? null : x.key)).filter(Boolean));
  const nk = uniqueKey(camel, used);
  if (nk === f.key) return;
  const old = f.key;
  f.key = nk;
  typeFormState.quick.forEach((q) => {
    if (Object.prototype.hasOwnProperty.call(q.values, old)) { q.values[nk] = q.values[old]; delete q.values[old]; }
  });
}

/* Thẻ sửa từng nút nhập nhanh: tên nút + một ô giá trị cho mỗi trường kết quả */
function renderTypeQuickRows() {
  const wrap = $('tf-quicks');
  if (!wrap || !typeFormState) return;
  wrap.innerHTML = '';
  typeFormState.quick.forEach((q, qi) => {
    const card = document.createElement('div');
    card.className = 'tf-quick';
    let html = '<div class="tf-quick-head">' +
      '<input type="text" class="tq-label" placeholder="Tên nút, vd: Âm tính" value="' + esc(q.label) + '">' +
      '<button type="button" class="mini-btn danger tq-del" title="Xóa nút nhập nhanh">✕</button></div>';
    typeFormState.fields.forEach((f) => {
      const v = q.values[f.key] || '';
      html += '<div class="tq-row"><span class="tq-flabel">' + esc(f.label || '(chưa đặt tên trường)') + '</span>';
      if (f.type === 'chips') {
        html += '<select class="tq-val" data-qfield="' + esc(f.key) + '">' +
          '<option value=""' + (v === '' ? ' selected' : '') + '>— Âm tính (bỏ trống)</option>' +
          (f.levels || []).map((lv) => '<option value="' + esc(lv) + '"' + (v === lv ? ' selected' : '') + '>' + esc(lv) + '</option>').join('') +
          '</select>';
      } else {
        html += '<input type="text" class="tq-val" data-qfield="' + esc(f.key) + '" value="' + esc(v) + '" placeholder="Để trống = không ghi" autocomplete="off">';
      }
      html += '</div>';
    });
    card.innerHTML = html;
    card.querySelector('.tq-label').addEventListener('input', (e) => { typeFormState.quick[qi].label = e.target.value; });
    card.querySelectorAll('.tq-val').forEach((inp) => {
      inp.addEventListener('input', () => { typeFormState.quick[qi].values[inp.dataset.qfield] = inp.value; });
      inp.addEventListener('change', () => { typeFormState.quick[qi].values[inp.dataset.qfield] = inp.value; });
    });
    card.querySelector('.tq-del').addEventListener('click', () => {
      typeFormState.quick.splice(qi, 1);
      renderTypeQuickRows();
    });
    wrap.appendChild(card);
  });
}

function renderTypeFieldRows() {
  const wrap = $('tf-fields');
  wrap.innerHTML = '';
  typeFormState.fields.forEach((f, i) => {
    const preset = f.type === 'chips' ? String(Math.min(3, Math.max(1, (f.levels || []).length))) : '3';
    const row = document.createElement('div');
    row.className = 'tf-field';
    row.innerHTML =
      '<input type="text" class="tf-flabel" placeholder="Nhãn trường, vd: Kết quả" value="' + esc(f.label) + '">' +
      '<select class="tf-fkind">' +
      '<option value="text"' + (f.type === 'text' ? ' selected' : '') + '>Ô nhập chữ</option>' +
      '<option value="chips"' + (f.type === 'chips' ? ' selected' : '') + '>Nút chọn mức (+)</option></select>' +
      '<select class="tf-flevels"' + (f.type === 'chips' ? '' : ' disabled') + '>' +
      '<option value="1"' + (preset === '1' ? ' selected' : '') + '>1 mức: (+)</option>' +
      '<option value="2"' + (preset === '2' ? ' selected' : '') + '>2 mức: (+), (++)</option>' +
      '<option value="3"' + (preset === '3' ? ' selected' : '') + '>3 mức: (+), (++), (+++)</option></select>' +
      '<button type="button" class="mini-btn danger tf-fdel" title="Xóa trường">✕</button>';
    const labelInp = row.querySelector('.tf-flabel');
    const kindSel = row.querySelector('.tf-fkind');
    const levelsSel = row.querySelector('.tf-flevels');
    labelInp.addEventListener('input', () => {
      typeFormState.fields[i].label = labelInp.value;
      maybeRegenFieldKey(i);
    });
    labelInp.addEventListener('change', () => renderTypeQuickRows());
    kindSel.addEventListener('change', () => {
      typeFormState.fields[i].type = kindSel.value;
      levelsSel.disabled = kindSel.value !== 'chips';
      renderTypeQuickRows();
    });
    levelsSel.addEventListener('change', () => {
      typeFormState.fields[i].levels = LEVELS_PRESETS[levelsSel.value].slice();
      renderTypeQuickRows();
    });
    row.querySelector('.tf-fdel').addEventListener('click', () => {
      if (typeFormState.fields.length <= 1) { toast('Mỗi loại cần ít nhất 1 trường kết quả'); return; }
      const removedKey = typeFormState.fields[i].key;
      typeFormState.fields.splice(i, 1);
      typeFormState.quick.forEach((q) => { delete q.values[removedKey]; });
      renderTypeFieldRows();
      renderTypeQuickRows();
    });
    wrap.appendChild(row);
  });
}

function showTypeError(msg) {
  const el = $('tf-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function saveTypeForm() {
  const name = $('tf-name').value.trim();
  if (!name) { showTypeError('Chưa nhập tên loại xét nghiệm'); return; }
  const waitRaw = $('tf-wait').value.trim();
  let waitMinutes = null;
  if (waitRaw !== '') {
    waitMinutes = parseInt(waitRaw, 10);
    if (!isFinite(waitMinutes) || waitMinutes < 1) { showTypeError('Số phút bấm giờ phải là số nguyên từ 1 trở lên, hoặc để trống'); return; }
  }
  const labels = typeFormState.fields.map((f) => (f.label || '').trim());
  if (labels.some((l) => !l)) { showTypeError('Còn trường chưa có nhãn — hãy đặt tên cho mọi trường kết quả'); return; }
  const lower = labels.map((l) => l.toLowerCase());
  if (new Set(lower).size !== lower.length) { showTypeError('Các trường đang trùng nhãn — mỗi trường cần một nhãn riêng'); return; }
  const usedKeys = new Set();
  const fields = typeFormState.fields.map((f, i) => {
    const words = slugWords(labels[i]);
    const camel = words.length ? words[0] + words.slice(1).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('') : '';
    const out = { key: f.key || uniqueKey(camel, usedKeys), label: labels[i], type: f.type };
    if (f.key) usedKeys.add(f.key);
    if (f.type === 'chips') out.levels = (f.levels && f.levels.length ? f.levels : LEVELS_PRESETS['3']).slice();
    return out;
  });
  let id = typeFormState.id;
  if (!id) {
    const usedIds = new Set(getTestTypes().map((t) => t.id));
    const base = slugWords(name).join('-') || 'loai-' + Date.now().toString(36);
    id = base;
    let n = 2;
    while (usedIds.has(id)) { id = base + '-' + (n++); }
  }
  /* Nút nhập nhanh: tên nút bắt buộc; giá trị chỉ giữ cho các trường còn tồn tại */
  const fieldKeys = new Set(fields.map((f) => f.key));
  const quick = [];
  for (let qi = 0; qi < typeFormState.quick.length; qi++) {
    const q = typeFormState.quick[qi];
    const qlabel = (q.label || '').trim();
    if (!qlabel) { showTypeError('Nút nhập nhanh thứ ' + (qi + 1) + ' chưa có tên — hãy đặt tên hoặc xóa nút đó'); return; }
    const values = {};
    Object.keys(q.values || {}).forEach((k) => { if (fieldKeys.has(k)) values[k] = q.values[k]; });
    quick.push({ label: qlabel, values });
  }
  const def = { id, name, fields };
  if (waitMinutes) def.waitMinutes = waitMinutes;
  if (quick.length) def.quick = quick;
  const newList = typeFormState.id
    ? getTestTypes().map((t) => (t.id === typeFormState.id ? def : t))
    : getTestTypes().concat([def]);
  const errors = validateTypeDefs(newList);
  if (errors.length) { showTypeError(errors[0]); return; }
  setTestTypes(newList);
  persistTypes();
  refreshTypeSelects();
  switchView('types');
  toast(typeFormState.id ? 'Đã sửa loại xét nghiệm' : 'Đã thêm loại xét nghiệm: ' + name);
}

/* ================= Nhập bằng giọng nói (F11) =================
   Dùng Web Speech API (Chrome hỗ trợ tiếng Việt, cần có mạng cho
   dịch vụ nhận giọng của Google). Chỉ gắn cho các ô NHẬP CHỮ (trường kết quả
   dạng text + ô ghi chú) — trường dạng nút chip thì chọn tay chính xác hơn.
   Trình duyệt không hỗ trợ -> không hiện nút mic, tính năng tự ẩn. */
let voiceRec = null;

function voiceSupported() {
  return !!(
    (window.LabSttNative && typeof window.LabSttNative.isAvailable === 'function' && window.LabSttNative.isAvailable())
    || window.SpeechRecognition
    || window.webkitSpeechRecognition
  );
}

function startVoiceInput(inputEl, btnEl, field) {
  if (!voiceSupported()) {
    toast('Trình duyệt này không hỗ trợ nhập giọng nói — hãy dùng Chrome');
    return false;
  }
  const hasNativeStt = !!(window.LabSttNative && typeof window.LabSttNative.isAvailable === 'function' && window.LabSttNative.isAvailable());
  if ((hasNativeStt || !(window.SpeechRecognition || window.webkitSpeechRecognition))
    && window.LabVoiceCtrl && typeof window.LabVoiceCtrl.dictateInto === 'function') {
    return window.LabVoiceCtrl.dictateInto(inputEl, btnEl, field);
  }
  if (voiceRec) { /* đang nghe -> bấm lần nữa để dừng */
    try { voiceRec.stop(); } catch (e) { /* bỏ qua */ }
    voiceRec = null;
    if (btnEl) btnEl.classList.remove('listening');
    return true;
  }
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const rec = new Ctor();
  rec.lang = 'vi-VN';
  rec.interimResults = false;
  rec.maxAlternatives = 3;
  voiceRec = rec;
  if (btnEl) btnEl.classList.add('listening');
  rec.onresult = (e) => {
    const res = e.results && e.results[0];
    let said = res && res[0] ? (res[0].transcript || '').trim() : '';
    if (said && field && window.LabVoiceCore && typeof window.LabVoiceCore.parseFieldValue === 'function') {
      const parsed = window.LabVoiceCore.parseFieldValue(said, field);
      if (parsed && parsed.ok) said = parsed.value;
    }
    if (said && inputEl) {
      inputEl.value = field ? said : (inputEl.value && inputEl.value.trim() ? inputEl.value.trim() + ' ' + said : said);
      inputEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    }
  };
  rec.onerror = () => { toast('Không nghe rõ — thử nói lại'); };
  rec.onend = () => { voiceRec = null; if (btnEl) btnEl.classList.remove('listening'); };
  try { rec.start(); } catch (e) {
    voiceRec = null;
    if (btnEl) btnEl.classList.remove('listening');
    return false;
  }
  return true;
}

function makeMicBtn(inputEl, field) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mic-btn';
  b.title = 'Nhập bằng giọng nói';
  b.setAttribute('aria-label', 'Nhập bằng giọng nói');
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  b.addEventListener('click', () => startVoiceInput(inputEl, b, field));
  return b;
}

/* Bọc một ô input trong hàng flex kèm nút mic (chỉ khi trình duyệt hỗ trợ) */
function wrapWithMic(inputEl, field) {
  if (!inputEl || !inputEl.parentNode || !voiceSupported()) return;
  const w = document.createElement('div');
  w.className = 'mic-wrap';
  inputEl.parentNode.insertBefore(w, inputEl);
  w.appendChild(inputEl);
  w.appendChild(makeMicBtn(inputEl, field));
}

/* ================= Form nhập / sửa ================= */
let formState = { uid: null, typeId: null, results: {}, createdAt: null };

function buildTypeOptions(selectEl, includeAll) {
  selectEl.innerHTML = (includeAll ? '<option value="">Tất cả</option>' : '') +
    getTestTypes().map((t) => '<option value="' + t.id + '">' + esc(t.name) + '</option>').join('');
}

function openForm(uid) {
  const rec = uid ? store.getByUid(uid) : null;
  if (rec && isRejected(rec)) {
    toast('Mẫu ' + rec.testId + ' đã bị từ chối — mở "Mẫu từ chối" và bấm "Bỏ từ chối" nếu cần xử lý lại.');
    return;
  }
  /* v87: mẫu đã phát hành được bảo vệ khi dùng chung dữ liệu — không mở form sửa; muốn sửa phải Hủy phát hành (có chủ đích) ở trang Xem */
  if (rec && rec.releaseAt && syncActive()) {
    toast('Mẫu ' + rec.testId + ' đã phát hành nên không sửa trực tiếp được. Mở trang Xem → Hủy phát hành nếu cần sửa lại.');
    return;
  }
  if (rec) {
    if (rec.timerEndsAt && new Date(rec.timerEndsAt).getTime() <= Date.now()) {
      acknowledgeDueSample(rec);
    } else if (store.statusOf(rec) === 'no-result') {
      stopAlertSpeech();
    }
  }
  formState = {
    uid: rec ? rec.uid : null,
    typeId: rec ? rec.typeId : getTestTypes()[0].id,
    results: rec ? Object.assign({}, rec.results) : {},
    createdAt: rec ? rec.createdAt : new Date().toISOString(),
    base: rec ? JSON.parse(JSON.stringify(rec)) : null, /* v87: bản ghi lúc mở form — để biết KTV đã sửa những ô nào */
  };
  $('input-testid').value = rec ? rec.testId : '';
  $('select-type').value = formState.typeId;
  $('input-note').value = rec ? rec.note : '';
  $('input-urgent').checked = !!(rec && rec.urgent);
  $('input-release').value = rec ? toLocalInput(rec.releaseAt) : '';
  $('created-display').textContent = fmtFull(formState.createdAt);
  /* Khối KTV (v27): mẫu mới -> KTV nhận điền sẵn người đang trực; mẫu cũ -> dấu đã lưu */
  fillStaffSelect($('input-receiver'), rec ? (rec.receiver || '') : currentOperator);
  fillStaffSelect($('input-performer'), rec ? (rec.performer || '') : '');
  fillStaffSelect($('input-releaser'), rec ? (rec.releaser || '') : '');
  ['input-receiver', 'input-performer', 'input-releaser'].forEach((id) => { $(id).dataset.prev = $(id).value; });
  hideFormError();
  renderFields();
  formState.initialSnap = currentFormSnapshot();
  switchView('form');
}

function currentFormSnapshot() {
  return JSON.stringify({
    testId: $('input-testid').value,
    typeId: formState.typeId,
    results: formState.results,
    note: $('input-note').value,
    urgent: $('input-urgent').checked,
    releaseAt: $('input-release').value,
    receiver: $('input-receiver').value,
    performer: $('input-performer').value,
    releaser: $('input-releaser').value,
  });
}
function formIsDirty() {
  return !!formState.initialSnap && currentFormSnapshot() !== formState.initialSnap;
}
function leaveForm() {
  if (formIsDirty() && !confirm('Form đang có thay đổi chưa lưu — bạn muốn bỏ các thay đổi này?')) return;
  formState.initialSnap = '';
  switchView(mainView);
}

/* Bấm một nút nhập nhanh: điền CẢ bộ kết quả theo mẫu đã định cho loại XN
   (trường không có trong mẫu = để trống). Chỉ điền vào form — không tự lưu,
   người dùng vẫn xem lại và bấm Lưu như thường. */
function applyQuickTemplate(qi) {
  const type = getTestType(formState.typeId);
  const q = type && type.quick ? type.quick[qi] : null;
  if (!q) return;
  type.fields.forEach((f) => {
    formState.results[f.key] = Object.prototype.hasOwnProperty.call(q.values, f.key) ? q.values[f.key] : '';
  });
  renderFields();
  noteResultEdited();
  const btn = $('fields-container').querySelector('[data-quick="' + qi + '"]');
  if (btn) btn.classList.add('flash');
}

function renderFields() {
  const type = getTestType(formState.typeId);
  const wrap = $('fields-container');
  /* Hàng nút nhập nhanh (v25): nhỏ gọn, nằm trên cùng của khu vực trường kết
     quả; loại nào không định nghĩa nút thì không hiện gì cả */
  const quickHtml = type.quick && type.quick.length
    ? '<div class="quick-row"><span class="quick-caption">⚡ Nhập nhanh:</span>' +
      type.quick.map((q, qi) => '<button type="button" class="quick-btn" data-quick="' + qi + '">' + esc(q.label) + '</button>').join('') +
      '</div>'
    : '';
  wrap.innerHTML = quickHtml + type.fields.map((f) => {
    const label = esc(type.name) + ': ' + esc(f.label);
    if (f.type === 'text') {
      return '<div class="form-row"><label class="form-label">' + label + '</label>' +
        '<input type="text" data-field="' + f.key + '" value="' + esc(formState.results[f.key] || '') + '" autocomplete="off"></div>';
    }
    if (f.type === 'tick') {
      /* v117: ống của loại gói (KSK) — một nút bật/tắt "Đã có KQ" */
      const on = (formState.results[f.key] || '') !== '';
      return '<div class="form-row"><span class="form-label">' + label + '</span>' +
        '<button type="button" class="tick-btn' + (on ? ' on' : '') + '" data-tick="' + f.key + '">' +
        (on ? '✓ Đã có KQ' : 'Đánh dấu đã có KQ') + '</button></div>';
    }
    const chips = f.levels.map((lv) =>
      '<button type="button" class="chip' + (formState.results[f.key] === lv ? ' selected' : '') + '" data-chip="' + f.key + '" data-value="' + esc(lv) + '">' + esc(lv) + '</button>').join('');
    return '<div class="form-row"><span class="form-label">' + label + '</span><div class="chips">' + chips + '</div></div>';
  }).join('');

  const fieldMap = new Map((type.fields || []).map((f) => [f.key, f]));
  wrap.querySelectorAll('[data-field]').forEach((inp) => {
    inp.addEventListener('input', () => { formState.results[inp.dataset.field] = inp.value; noteResultEdited(); });
    wrapWithMic(inp, fieldMap.get(inp.dataset.field) || null); /* v133: hỗ trợ mic chuẩn hóa cho cả loại 1 trường và nhiều trường */
  });
  wrap.querySelectorAll('[data-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.chip;
      formState.results[key] = formState.results[key] === btn.dataset.value ? '' : btn.dataset.value;
      wrap.querySelectorAll('[data-chip="' + key + '"]').forEach((b) =>
        b.classList.toggle('selected', formState.results[key] === b.dataset.value));
      noteResultEdited();
    });
  });
  wrap.querySelectorAll('[data-tick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.tick;
      formState.results[key] = formState.results[key] ? '' : 'Đã có KQ';
      const on = formState.results[key] !== '';
      btn.classList.toggle('on', on);
      btn.textContent = on ? '✓ Đã có KQ' : 'Đánh dấu đã có KQ';
      noteResultEdited();
    });
  });
  wrap.querySelectorAll('[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => applyQuickTemplate(Number(btn.dataset.quick)));
  });
}

function showFormError(msg) {
  const el = $('form-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideFormError() { $('form-error').classList.add('hidden'); }

/* Liệt kê thay đổi giữa bản ghi cũ và nội dung form sắp lưu (cho nhật ký F22):
   ID, loại XN, từng trường kết quả, ghi chú và 3 dấu KTV — giá trị trống ghi "(trống)" */
function diffRecordChanges(oldRec, payload) {
  const parts = [];
  const type = getTestType(payload.typeId);
  const oldType = getTestType(oldRec.typeId);
  if (oldRec.testId !== payload.testId) parts.push('ID: ' + oldRec.testId + ' → ' + payload.testId);
  if (oldRec.typeId !== payload.typeId) {
    parts.push('Loại XN: ' + (oldType ? oldType.name : oldRec.typeId) + ' → ' + (type ? type.name : payload.typeId));
  }
  const keys = new Set(Object.keys(oldRec.results || {}).concat(Object.keys(payload.results || {})));
  keys.forEach((k) => {
    const ov = (oldRec.results || {})[k] || '';
    const nv = (payload.results || {})[k] || '';
    if (ov !== nv) {
      const f = (type && type.fields.find((x) => x.key === k)) || (oldType && oldType.fields.find((x) => x.key === k));
      parts.push((f ? f.label : k) + ': ' + (ov || '(trống)') + ' → ' + (nv || '(trống)'));
    }
  });
  if ((oldRec.note || '') !== (payload.note || '')) {
    parts.push('Ghi chú: ' + (oldRec.note || '(trống)') + ' → ' + (payload.note || '(trống)'));
  }
  if (!!oldRec.urgent !== !!payload.urgent) {
    parts.push('Mẫu khẩn: ' + (oldRec.urgent ? 'Có' : 'Không') + ' → ' + (payload.urgent ? 'Có' : 'Không'));
  }
  [['receiver', 'KTV nhận'], ['performer', 'KTV thực hiện'], ['releaser', 'KTV phát hành']].forEach(([k, label]) => {
    const ov = oldRec[k] || '';
    const nv = payload[k] || '';
    if (ov !== nv) parts.push(label + ': ' + (ov || '(trống)') + ' → ' + (nv || '(trống)'));
  });
  return parts;
}

function saveForm() {
  if (!currentOperator) {
    showFormError('Chưa chọn KTV trực — hãy chọn người trực (thanh KTV trực ở tab Hôm nay) trước khi lưu.');
    return;
  }
  const wasAdd = !formState.uid;
  const oldRec = wasAdd ? null : store.getByUid(formState.uid);
  if (oldRec && isRejected(oldRec)) {
    showFormError('Mẫu này đã bị từ chối — hãy bấm "Bỏ từ chối" ở danh sách Mẫu từ chối trước khi sửa hoặc phát hành.');
    return;
  }
  const releaseVal = $('input-release').value;
  let releaseAt = null;
  if (releaseVal) {
    const relDate = new Date(releaseVal);
    if (isNaN(relDate.getTime())) {
      showFormError('Giờ phát hành không hợp lệ.');
      return;
    }
    releaseAt = relDate.toISOString();
  }
  const payload = {
    testId: $('input-testid').value,
    typeId: formState.typeId,
    results: formState.results,
    note: $('input-note').value,
    urgent: $('input-urgent').checked,
    releaseAt: releaseAt,
  };
  /* Đã có kết quả thì đồng hồ bấm giờ của mẫu tự xóa */
  const hasRes = store.hasResult({ typeId: payload.typeId, results: payload.results });
  if (payload.releaseAt && !hasRes) {
    showFormError('Chưa có kết quả — không thể phát hành mẫu khi chưa nhập kết quả.');
    return;
  }
  if (hasRes) payload.timerEndsAt = null;
  /* Dấu KTV (v27): lấy từ 3 ô chọn trong form; ô thực hiện/phát hành để trống
     thì tự lấy tên KTV trực; không có kết quả -> không có người thực hiện;
     không có giờ phát hành -> không có người phát hành */
  payload.receiver = $('input-receiver').value;
  payload.performer = hasRes ? ($('input-performer').value || currentOperator) : '';
  payload.releaser = payload.releaseAt ? ($('input-releaser').value || currentOperator) : '';
  /* v87: form mở từ lúc nào đó, trong lúc ấy máy khác có thể đã sửa mẫu này. Chỉ ghi các ô KTV THỰC SỰ
     sửa trong form lên bản mới nhất — ô không đụng tới giữ nguyên giá trị mới (không ghi đè im lặng). */
  if (!wasAdd && syncActive() && oldRec && formState.base) {
    if (oldRec.releaseAt && !formState.base.releaseAt) {
      showFormError('Mẫu này vừa được phát hành ở máy khác nên không lưu được. Đóng form và mở lại mẫu để xem bản mới.');
      return;
    }
    const base = formState.base;
    const keepLatest = (key) => { if (JSON.stringify(payload[key]) === JSON.stringify(base[key])) payload[key] = oldRec[key]; };
    ['testId', 'typeId', 'note', 'urgent', 'releaseAt', 'receiver', 'performer', 'releaser'].forEach(keepLatest);
    const mergedResults = Object.assign({}, oldRec.results || {});
    Object.keys(Object.assign({}, base.results || {}, payload.results || {})).forEach((k) => {
      const mine = (payload.results || {})[k] || '';
      const was = (base.results || {})[k] || '';
      if (mine !== was) mergedResults[k] = mine;
    });
    payload.results = mergedResults;
  }
  if (payload.releaseAt) {
    if (!store.hasResult({ typeId: payload.typeId, results: payload.results })) {
      showFormError('Chưa có kết quả — không thể phát hành mẫu khi chưa nhập kết quả.');
      return;
    }
    payload.timerEndsAt = null;
    payload.deferReason = '';
    payload.deferNote = '';
    payload.deferAt = null;
    payload.rejectReason = '';
    payload.rejectNote = '';
    payload.rejectAt = null;
  }
  const oldReleaseAt = oldRec ? oldRec.releaseAt : null;
  /* v87: mốc phiên bản của thao tác = bản KTV ĐÃ THẤY lúc mở form (không phải bản hiện tại lúc bấm Lưu) —
     nhờ vậy nếu máy khác đã sửa CÙNG ô trong lúc form mở, máy chủ báo xung đột thay vì ghi đè im lặng. */
  if (!wasAdd && syncActive() && formState.base && Number.isInteger(formState.base.rv)) labSync.setBaseHint(formState.uid, formState.base.rv);
  const res = formState.uid ? store.update(formState.uid, payload) : store.add(payload, new Date(formState.createdAt));
  if (!wasAdd && labSync) labSync.clearBaseHint(formState.uid);
  if (!res.ok) {
    showFormError(res.errors.join('. '));
    return;
  }
  /* Nhật ký (F22): thêm mới = nhận mẫu; sửa = dòng thay đổi chi tiết (nếu có);
     đổi trạng thái phát hành qua form ghi thành sự kiện riêng */
  if (wasAdd) {
    audit('receive', 'Thêm mẫu bằng form nhập', res.record);
  } else if (oldRec) {
    const parts = diffRecordChanges(oldRec, payload);
    if (parts.length) audit('save', parts.join('; '), res.record);
    if (!oldReleaseAt && payload.releaseAt) audit('release', 'Đặt giờ phát hành qua form nhập', res.record);
    if (oldReleaseAt && !payload.releaseAt) audit('unrelease', 'Xóa giờ phát hành qua form nhập', res.record);
  }
  toast('Đã lưu kết quả');
  formState.initialSnap = '';
  if (wasAdd) {
    /* Nhận mẫu MỚI (F25, theo yêu cầu của Minh 2026-11-06): dù form được mở từ
       tab Hôm nay hay tab Quản lý, lưu xong là chuyển sang tab Quản lý, khung
       Chưa kết quả — nơi xử lý hàng chờ tiếp theo (mở rộng quy tắc v25, trước
       đây chỉ áp dụng khi đang ở sẵn tab Quản lý). renderToday() chạy trước để
       danh sách Hôm nay vẫn tươi khi người dùng quay lại tab đó. */
    managePanel = 'noresult';
    renderToday();
    switchView('manage');
  } else {
    /* Sửa mẫu cũ: quay về đúng tab đang dùng trước khi mở form — không nhảy tab */
    switchView(mainView);
  }
  if (!wasAdd && oldRec && !oldReleaseAt && payload.releaseAt) {
    acknowledgeOverdueSample(res.record.uid, true);
  }
  syncNativeAlarms(); /* F26: khớp báo thức native sau khi lưu (nhập kết quả = hủy báo) */
}

/* ================= Nhập kết quả theo lô (F27, v49) =================
 * Màn hình nhập kết quả cho NHIỀU mẫu cùng loại một lúc — chỉ gồm các mẫu
 * "chưa có kết quả" của loại đã chọn, xếp ĐÚNG thứ tự tiếp nhận (nhận trước
 * nhập trước — yêu cầu của Minh 2026-11-07; không đẩy mẫu khẩn lên đầu).
 * Hai hình dạng theo bề rộng màn hình: >= 900px (PC/máy tính bảng) = bảng
 * lưới đầy đủ (mỗi hàng một mẫu, mỗi cột một chỉ mục, điền nhanh cả cột);
 * < 900px (điện thoại) = thẻ từng mẫu + thanh chọn mẫu + nút "Lưu & mẫu
 * tiếp theo". Lưu theo đúng ngữ nghĩa của form nhập đơn (saveForm): mẫu có
 * kết quả thì xóa bấm giờ, đóng dấu KTV thực hiện = người trực, ghi nhật ký
 * 'save' với chi tiết thay đổi. Mọi đường thoát khỏi màn hình lô (nút ‹,
 * nút Lưu, nút "mẫu tiếp theo") đều LƯU các thay đổi trước; riêng nút
 * "Để sau" ở dạng bảng là bỏ thay đổi (có hỏi xác nhận). */
let batchState = null;

function batchPending(typeId) {
  return store.getAll()
    .filter((r) => r.typeId === typeId && !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'no-result')
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}
function batchTypesWithPending() {
  return getTestTypes()
    .map((t) => ({ type: t, n: batchPending(t.id).length }))
    .filter((x) => x.n > 0);
}
function openBatch() {
  if (!requireOperator('nhập kết quả theo lô')) return;
  const withPending = batchTypesWithPending();
  const typeId = withPending.length
    ? withPending.slice().sort((a, b) => b.n - a.n)[0].type.id
    : (getTestTypes()[0] ? getTestTypes()[0].id : null);
  batchState = { typeId, uids: [], work: {}, snap: {}, cur: 0, mode: null };
  if (typeId) loadBatchType(typeId);
  switchView('batch');
}
function loadBatchType(typeId) {
  batchState.typeId = typeId;
  const recs = batchPending(typeId);
  batchState.uids = recs.map((r) => r.uid);
  batchState.work = {};
  batchState.snap = {}; /* v87: bản KTV đã thấy lúc mở lô (kết quả + phiên bản) — để chỉ ghi ô KTV thực sự nhập */
  recs.forEach((r) => {
    batchState.work[r.uid] = Object.assign({}, r.results || {});
    batchState.snap[r.uid] = { results: Object.assign({}, r.results || {}), rv: r.rv };
  });
  batchState.cur = 0;
  batchShownCur = -1; /* mở lô / đổi loại: lần vẽ thẻ đầu tiên luôn cuộn lên đầu */
}
/* v65 (Minh góp ý): ở dạng thẻ, mỗi khi CHUYỂN sang mẫu khác (Lưu & mẫu
   tiếp theo, Trước, bấm viên ID) thì tự cuộn trang lên đầu và đưa viên ID
   đang nhập ra giữa dải ID — người dùng thấy ngay mẫu mới từ đầu thẻ.
   Bấm chip/nhập nhanh trong cùng một mẫu KHÔNG cuộn (đang nhập dở). */
let batchShownCur = -1;
function batchScrollToCurrent() {
  try { window.scrollTo(0, 0); } catch (e) { /* môi trường không cuộn được: bỏ qua */ }
  const strip = $('batch-strip');
  const pill = strip && strip.querySelector('.bpill.cur');
  if (strip && pill) {
    strip.scrollLeft = Math.max(0, pill.offsetLeft - Math.max(0, (strip.clientWidth - pill.offsetWidth) / 2));
  }
}
function batchIsGrid() { return window.innerWidth >= 900; }
function batchEntered(uid) {
  return store.hasResult({ typeId: batchState.typeId, results: batchState.work[uid] });
}
function batchDirty(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return false;
  const type = getTestType(batchState.typeId);
  /* so với bản KTV đã thấy lúc mở lô (v87), KHÔNG so với bản hiện tại: máy khác có thể vừa nhập kết quả cho mẫu này */
  const snap = (batchState.snap || {})[uid];
  const seen = snap ? snap.results : (rec.results || {});
  return type.fields.some((f) => (batchState.work[uid][f.key] || '') !== ((seen || {})[f.key] || ''));
}
function batchDirtyCount() { return batchState.uids.filter(batchDirty).length; }
function saveBatch() {
  let saved = 0;
  let skippedReleased = 0;
  const type = getTestType(batchState.typeId);
  batchState.uids.slice().forEach((uid) => {
    if (!batchDirty(uid)) return;
    const oldRec = store.getByUid(uid);
    if (!oldRec) return;
    if (syncActive() && oldRec.releaseAt) { skippedReleased += 1; return; } /* đã phát hành ở máy khác: được bảo vệ */
    const work = batchState.work[uid];
    const snap = (batchState.snap || {})[uid] || { results: oldRec.results || {}, rv: oldRec.rv };
    /* Chỉ ghi các ô KTV THỰC SỰ nhập, đặt lên bản mới nhất — ô không đụng tới giữ nguyên giá trị (kể cả giá trị máy khác vừa nhập) */
    const merged = Object.assign({}, oldRec.results || {});
    type.fields.forEach((f) => {
      const mine = work[f.key] || '';
      if (mine !== ((snap.results || {})[f.key] || '')) merged[f.key] = mine;
    });
    const payload = { results: merged };
    if (store.hasResult({ typeId: batchState.typeId, results: merged })) {
      payload.timerEndsAt = null;
      payload.performer = currentOperator;
    }
    if (syncActive() && Number.isInteger(snap.rv)) labSync.setBaseHint(uid, snap.rv); /* mốc = bản đã thấy → sửa trùng ô thì báo xung đột */
    const res = store.update(uid, payload);
    if (labSync) labSync.clearBaseHint(uid);
    if (res.ok) {
      saved++;
      const parts = diffRecordChanges(oldRec, Object.assign({}, oldRec, payload));
      if (parts.length) audit('save', parts.join('; '), res.record);
    }
  });
  if (skippedReleased) toast(skippedReleased + ' mẫu đã được phát hành ở máy khác nên không lưu thay đổi của lô');
  if (saved) {
    syncNativeAlarms();
    toast('Đã lưu kết quả ' + saved + ' mẫu');
  }
  return saved;
}
function batchTimeOf(iso) {
  return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function renderBatch() {
  if (!batchState) return;
  batchState.mode = batchIsGrid() ? 'grid' : 'card';
  const sel = $('batch-type');
  const opts = batchTypesWithPending();
  if (batchState.typeId && !opts.some((x) => x.type.id === batchState.typeId)) {
    const t = getTestType(batchState.typeId);
    if (t) opts.push({ type: t, n: 0 });
  }
  sel.innerHTML = opts.map((x) =>
    '<option value="' + x.type.id + '"' + (x.type.id === batchState.typeId ? ' selected' : '') + '>' +
    esc(x.type.name) + ' (' + x.n + ' mẫu chờ)</option>').join('');
  const type = getTestType(batchState.typeId);
  $('batch-count').textContent = batchState.uids.length + ' mẫu chờ';
  const empty = batchState.uids.length === 0 || !type;
  $('batch-empty').classList.toggle('hidden', !empty);
  const grid = batchIsGrid();
  $('batch-grid-wrap').classList.toggle('hidden', empty || !grid);
  $('batch-grid-actions').classList.toggle('hidden', empty || !grid);
  $('batch-card-wrap').classList.toggle('hidden', empty || grid);
  if (empty) return;
  if (grid) renderBatchGrid(type); else renderBatchCard(type);
  refreshBatchCounts();
  if (!grid && batchState.cur !== batchShownCur) batchScrollToCurrent();
  batchShownCur = batchState.cur;
}

function refreshBatchCounts() {
  if (!batchState) return;
  const dirty = batchDirtyCount();
  const saveBtn = $('btn-batch-save');
  if (saveBtn) saveBtn.textContent = 'Lưu kết quả' + (dirty ? ' (' + dirty + ' mẫu)' : '');
}

function renderBatchGrid(type) {
  const wrap = $('batch-grid-wrap');
  const head = '<tr><th class="bcol-id">Mẫu</th>' + type.fields.map((f) => {
    const colBtn = f.type === 'chips'
      ? '<button type="button" class="bcol-clear" data-bcol="' + f.key + '" title="Đặt cả cột thành Âm tính (bỏ chọn)">Âm tính cả cột</button>'
      : '';
    return '<th>' + esc(f.label) + colBtn + '</th>';
  }).join('') + '<th></th></tr>';
  const rows = batchState.uids.map((uid) => {
    const rec = store.getByUid(uid);
    const w = batchState.work[uid];
    const cells = type.fields.map((f) => {
      if (f.type === 'text') {
        return '<td><input type="text" class="btext" data-btext="' + uid + '|' + f.key + '" value="' +
          esc(w[f.key] || '') + '" autocomplete="off"></td>';
      }
      if (f.type === 'tick') {
        /* v117: ống KSK trong lưới lô — bấm để bật/tắt "Đã có KQ" */
        const on = (w[f.key] || '') !== '';
        return '<td><button type="button" class="btick' + (on ? ' on' : '') + '" data-btick="' +
          uid + '|' + f.key + '">' + (on ? '✓ Đã có KQ' : 'Chưa có') + '</button></td>';
      }
      const segs = f.levels.map((lv) =>
        '<button type="button" class="bseg' + (w[f.key] === lv ? ' on' : '') + '" data-bchip="' +
        uid + '|' + f.key + '|' + esc(lv) + '">' + esc(lv) + '</button>').join('');
      return '<td><div class="bsegs">' + segs + '</div></td>';
    }).join('');
    return '<tr' + (rec.urgent ? ' class="brow-urgent"' : '') + '>' +
      '<td class="bcol-id"><span class="bid">' + esc(rec.testId) + '</span>' +
      (rec.urgent ? ' <span class="urgent-tag">KHẨN</span>' : '') +
      '<div class="bmeta">nhận ' + batchTimeOf(rec.createdAt) + '</div></td>' +
      cells + '<td class="bstatus" id="bstatus-' + uid + '"></td></tr>';
  }).join('');
  wrap.innerHTML = '<div class="btable-scroll"><table class="btable"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table></div>';
  wrap.querySelectorAll('[data-bchip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [uid, key, val] = btn.dataset.bchip.split('|');
      batchState.work[uid][key] = batchState.work[uid][key] === val ? '' : val;
      renderBatch();
    });
  });
  wrap.querySelectorAll('[data-btext]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const [uid, key] = inp.dataset.btext.split('|');
      batchState.work[uid][key] = inp.value;
      updateBatchRowStatus(uid);
      refreshBatchCounts();
    });
  });
  wrap.querySelectorAll('[data-btick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [uid, key] = btn.dataset.btick.split('|');
      batchState.work[uid][key] = batchState.work[uid][key] ? '' : 'Đã có KQ';
      renderBatch();
    });
  });
  wrap.querySelectorAll('[data-bcol]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.bcol;
      batchState.uids.forEach((uid) => { batchState.work[uid][key] = ''; });
      renderBatch();
    });
  });
  batchState.uids.forEach(updateBatchRowStatus);
}
function updateBatchRowStatus(uid) {
  const el = $('bstatus-' + uid);
  if (!el || !batchState) return;
  if (batchEntered(uid)) { el.textContent = '✓ Đã nhập'; el.className = 'bstatus ok'; }
  else if (batchDirty(uid)) { el.textContent = 'Đang nhập'; el.className = 'bstatus mid'; }
  else { el.textContent = 'Chưa nhập'; el.className = 'bstatus'; }
}

function renderBatchCard(type) {
  const strip = $('batch-strip');
  strip.innerHTML = batchState.uids.map((uid, i) => {
    const rec = store.getByUid(uid);
    return '<button type="button" class="bpill' + (i === batchState.cur ? ' cur' : '') +
      (batchEntered(uid) ? ' done' : '') + '" data-bpill="' + i + '">' + esc(rec.testId) +
      (batchEntered(uid) ? ' ✓' : '') + (rec.urgent ? ' · KHẨN' : '') + '</button>';
  }).join('');
  strip.querySelectorAll('[data-bpill]').forEach((btn) => {
    btn.addEventListener('click', () => { batchState.cur = Number(btn.dataset.bpill); renderBatch(); });
  });
  const uid = batchState.uids[batchState.cur];
  const rec = store.getByUid(uid);
  const w = batchState.work[uid];
  const quickHtml = type.quick && type.quick.length
    ? '<div class="quick-row"><span class="quick-caption">⚡ Nhập nhanh:</span>' +
      type.quick.map((q, qi) => '<button type="button" class="quick-btn" data-bquick="' + qi + '">' + esc(q.label) + '</button>').join('') + '</div>'
    : '';
  const fieldsHtml = type.fields.map((f) => {
    const label = esc(type.name) + ': ' + esc(f.label);
    if (f.type === 'text') {
      return '<div class="form-row"><label class="form-label">' + label + '</label>' +
        '<input type="text" data-bfield="' + f.key + '" value="' + esc(w[f.key] || '') + '" autocomplete="off"></div>';
    }
    if (f.type === 'tick') {
      /* v117: ống KSK trong thẻ lô — nút bật/tắt "Đã có KQ" như form nhập */
      const on = (w[f.key] || '') !== '';
      return '<div class="form-row"><span class="form-label">' + label + '</span>' +
        '<button type="button" class="tick-btn' + (on ? ' on' : '') + '" data-btickf="' + f.key + '">' +
        (on ? '✓ Đã có KQ' : 'Đánh dấu đã có KQ') + '</button></div>';
    }
    const chips = f.levels.map((lv) =>
      '<button type="button" class="chip' + (w[f.key] === lv ? ' selected' : '') + '" data-bchipf="' +
      f.key + '|' + esc(lv) + '">' + esc(lv) + '</button>').join('');
    return '<div class="form-row"><span class="form-label">' + label + '</span><div class="chips">' + chips + '</div></div>';
  }).join('');
  $('batch-card').innerHTML =
    '<div class="bcard-head"><span class="bcard-id">' + esc(rec.testId) + '</span>' +
    (rec.urgent ? ' <span class="urgent-tag">KHẨN</span>' : '') +
    '<span class="bcard-meta">' + esc(type.name) + ' · nhận ' + batchTimeOf(rec.createdAt) + '</span></div>' +
    quickHtml + fieldsHtml;
  const card = $('batch-card');
  const batchFieldMap = new Map((type.fields || []).map((f) => [f.key, f]));
  card.querySelectorAll('[data-bfield]').forEach((inp) => {
    inp.addEventListener('input', () => { batchState.work[uid][inp.dataset.bfield] = inp.value; refreshBatchCardMeta(); });
    wrapWithMic(inp, batchFieldMap.get(inp.dataset.bfield) || null);
  });
  card.querySelectorAll('[data-bchipf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [key, val] = btn.dataset.bchipf.split('|');
      batchState.work[uid][key] = batchState.work[uid][key] === val ? '' : val;
      renderBatch();
    });
  });
  card.querySelectorAll('[data-btickf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.btickf;
      batchState.work[uid][key] = batchState.work[uid][key] ? '' : 'Đã có KQ';
      renderBatch();
    });
  });
  card.querySelectorAll('[data-bquick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = type.quick[Number(btn.dataset.bquick)];
      type.fields.forEach((f) => { batchState.work[uid][f.key] = q.values[f.key] || ''; });
      renderBatch();
    });
  });
  refreshBatchCardMeta();
}
function refreshBatchCardMeta() {
  if (!batchState) return;
  const entered = batchState.uids.filter(batchEntered).length;
  $('batch-prog').innerHTML = 'đã nhập<br><b>' + entered + ' / ' + batchState.uids.length + '</b>';
  $('btn-batch-prev').disabled = batchState.cur <= 0;
  $('btn-batch-next').textContent = batchState.cur >= batchState.uids.length - 1
    ? 'Lưu & xong ✓' : 'Lưu & mẫu tiếp theo →';
  const strip = $('batch-strip');
  strip.querySelectorAll('[data-bpill]').forEach((btn, i) => {
    btn.classList.toggle('done', batchEntered(batchState.uids[i]));
  });
}

/* ================= Quét mã =================
 * Hai chế độ:
 * - 'single' (mở từ form SỬA một bản ghi): nhận 1 mã -> điền vào ô ID -> tự đóng.
 * - 'continuous' (tiếp nhận mẫu): quét LIÊN TỤC — mỗi mã tạo ngay 1 bản ghi
 *   "Chưa kết quả" theo loại XN đã chọn. Loại XN được KHÓA sau mã nhận thành
 *   công đầu tiên của phiên và giữ nguyên tới khi người dùng bấm "Dừng quét".
 */
let scanStream = null;
let scanTimer = null;
let scannerState = null;

/* ---- Tiếng bíp khi bắn mã (WebAudio, không cần file âm thanh) ---- */
let audioCtx = null;
function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* thiết bị không hỗ trợ: bỏ qua */ }
}
function beep(freq, ms, vol) {
  try {
    if (!audioCtx) unlockAudio();
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol || 0.25, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + ms / 1000 + 0.05);
  } catch (e) { /* bỏ qua nếu không phát được tiếng */ }
}
function beepOk() { beep(1320, 90); }   /* nhận thành công: bíp cao, ngắn */
function beepErr() { beep(240, 200); }  /* quét trùng/lỗi: bíp trầm, dài hơn */
function beepWarn() { beep(520, 140, 0.35); setTimeout(() => beep(420, 180, 0.35), 160); } /* cảnh báo lệch ngày/gần trùng */

function setScanMsg(text, kind) {
  const msg = $('scanner-msg');
  msg.textContent = text;
  msg.className = 'scanner-msg' + (kind ? ' ' + kind : '');
}

function updateScanCount() {
  const n = scannerState ? scannerState.count : 0;
  $('scanner-count').textContent = 'Đã nhận trong phiên: ' + n;
  renderSessionList();
  syncNativeScannerStatus();
}

/* v116: danh sách mã đã nhận trong phiên chuyển sang MÀN HÌNH RIÊNG
   (#session-modal, mở bằng cách chạm dòng "Đã nhận trong phiên: N" ở
   panel quét) — panel quét chỉ còn dòng tóm tắt cho gọn, bỏ hẳn khối
   danh sách + dòng ghi chú ở cuối panel. Thứ tự hiển thị: mẫu nhận
   TRƯỚC ở trên, nhận SAU ở dưới (đúng thứ tự nhập liệu toàn app;
   khối cũ trong panel lại chèn mẫu mới lên đầu). Danh sách vẽ lại mỗi
   lần nhận thêm mẫu (updateScanCount gọi renderSessionList) nên đang
   mở màn hình này mà quét thêm vẫn cập nhật trực tiếp. Phạm vi phiên
   giữ nguyên: các mẫu đã nhận từ lúc mở phiên quét hiện tại. */
function fmtTimeOfDay(iso) {
  const d = new Date(iso);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function renderSessionList() {
  const list = $('session-list');
  if (!list) return;
  const box = document.querySelector('.session-box');
  const keepScroll = box ? box.scrollTop : 0;
  const rawItems = scannerState && scannerState.items ? scannerState.items : [];
  /* Đảm bảo luôn hiện đúng thứ tự giờ phút giây nhận trước lên đầu tiên */
  const indexed = rawItems.map((it, origIdx) => ({ it, origIdx }));
  indexed.sort((a, b) => {
    const ta = Date.parse((a.it && a.it.at) || '');
    const tb = Date.parse((b.it && b.it.at) || '');
    const va = Number.isFinite(ta) ? ta : 0;
    const vb = Number.isFinite(tb) ? tb : 0;
    if (va !== vb) return va - vb;
    return a.origIdx - b.origIdx;
  });
  list.innerHTML = '';
  indexed.forEach(({ it, origIdx }, pos) => {
    const li = document.createElement('li');
    let btns = '';
    if (it.uid) {
      const rec = store.getByUid(it.uid);
      if (rec) {
        btns = '<span class="session-item-btns">'
          + '<button type="button" class="session-act-btn" data-session-edit="' + esc(it.uid) + '">Nhập KQ</button>'
          + (!store.hasResult(rec) && !rec.releaseAt
            ? '<button type="button" class="session-act-btn danger" data-session-del="' + esc(it.uid) + '" title="Xóa mẫu vừa nhận" aria-label="Xóa mẫu">✕</button>'
            : '')
          + '</span>';
      }
    } else if (it.trayCode && Number.isInteger(it.index)) {
      const t = LabTrayCore.getTray(trays, it.trayCode);
      if (t && t.positions[it.index] && LabTrayCore.sameId(t.positions[it.index].sampleId, it.code)) {
        btns = '<span class="session-item-btns">'
          + '<button type="button" class="session-act-btn danger" data-session-untray="' + origIdx + '">Rút</button>'
          + '</span>';
      }
    }
    li.innerHTML = '<span class="session-idx">' + (pos + 1) + '.</span><strong>' + esc(it.code) + '</strong><span class="session-type">' + esc(it.typeName) + '</span>'
      + '<span class="session-time">' + esc(fmtTimeOfDay(it.at)) + '</span>' + btns;
    list.appendChild(li);
  });
  $('session-empty').classList.toggle('hidden', rawItems.length > 0);
  $('session-count').textContent = rawItems.length ? rawItems.length + ' mẫu' : '';
  if (box) box.scrollTop = keepScroll;
}
function handleSessionAction(e) {
  const editBtn = e.target.closest('[data-session-edit]');
  if (editBtn) {
    const uid = editBtn.dataset.sessionEdit;
    if (!store.getByUid(uid)) { toast('Mẫu không còn tồn tại'); renderSessionList(); return; }
    closeSessionList({ skipResume: true });
    closeScanner();
    openForm(uid);
    return;
  }
  const delBtn = e.target.closest('[data-session-del]');
  if (delBtn) {
    const uid = delBtn.dataset.sessionDel;
    const rec = store.getByUid(uid);
    if (!rec) { renderSessionList(); return; }
    if (store.hasResult(rec) || rec.releaseAt) { toast('Mẫu đã có kết quả — không xóa nhanh được'); return; }
    store.remove(uid);
    if (scannerState && Array.isArray(scannerState.items)) {
      scannerState.items = scannerState.items.filter((x) => x.uid !== uid);
      scannerState.count = scannerState.items.length;
    }
    audit('delete', 'Xóa mẫu vừa nhận trong phiên quét', rec);
    updateScanCount();
    refreshCurrent();
    toast('Đã xóa mẫu ' + rec.testId);
    return;
  }
  const untrayBtn = e.target.closest('[data-session-untray]');
  if (untrayBtn && scannerState && Array.isArray(scannerState.items)) {
    const idx = parseInt(untrayBtn.dataset.sessionUntray, 10);
    const it = scannerState.items[idx];
    if (!it || !it.trayCode || !Number.isInteger(it.index)) return;
    const tray = LabTrayCore.getTray(trays, it.trayCode);
    if (!tray) return;
    const entry = LabTrayCore.removeSample(trays, tray.code, it.index);
    if (entry) {
      saveTrays();
      clearTrayFindResult();
      audit('tray-remove', 'Rút mẫu ' + entry.sampleId + ' khỏi khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, it.index), { testId: entry.sampleId, typeId: '' });
      toast('Đã rút mẫu ' + entry.sampleId);
    }
    scannerState.items.splice(idx, 1);
    scannerState.count = scannerState.items.length;
    updateScanCount();
    renderTrayDetail();
  }
}
function openSessionList() {
  renderSessionList();
  $('session-modal').classList.remove('hidden');
}
function closeSessionList(opts) {
  $('session-modal').classList.add('hidden');
  const resumeNative = nativePausedForList && !(opts && opts.skipResume);
  nativePausedForList = false;
  if (resumeNative && scannerState && nativeScanActive && window.LabScannerNative && typeof window.LabScannerNative.setPaused === 'function') {
    try {
      window.LabScannerNative.setPaused(false);
      syncNativeScannerStatus();
    } catch (e) { /* bỏ qua */ }
  }
}

let nativeScanActive = false;
let nativeScanMinimized = false;
let nativePausedForList = false;
function nativeScannerAvailable() {
  try {
    return !!(window.LabScannerNative && typeof window.LabScannerNative.isAvailable === 'function' && window.LabScannerNative.isAvailable());
  } catch (e) { return false; }
}
function syncNativeScannerStatus() {
  if (!nativeScanActive || !scannerState || !window.LabScannerNative || typeof window.LabScannerNative.setStatus !== 'function') return;
  try {
    const msgEl = $('scanner-msg');
    const msg = msgEl ? msgEl.textContent : '';
    const kind = msgEl && msgEl.classList.contains('ok') ? 'ok' : (msgEl && msgEl.classList.contains('err') ? 'err' : '');
    const type = getTestType($('scanner-type-select') ? $('scanner-type-select').value : '');
    const typeLabel = scannerState.tray ? ('Khay ' + trayDisplayName(currentTray()))
      : (scannerState.find ? 'Tìm mẫu' : (type ? type.name : ''));
    window.LabScannerNative.setStatus(msg, kind, scannerState.count || 0, typeLabel);
  } catch (e) { /* bỏ qua */ }
}
function openNativeScanner() {
  if (!scannerState || !nativeScannerAvailable()) return false;
  const typeId = $('scanner-type-select') ? $('scanner-type-select').value : '';
  const type = getTestType(typeId);
  const canSwitchType = !(scannerState.find || scannerState.tray);
  const typeLabel = scannerState.tray ? ('Khay ' + trayDisplayName(currentTray()))
    : (scannerState.find ? 'Quét tìm mẫu' : (type ? type.name : ''));
  const payload = {
    mode: scannerState.tray ? 'tray' : (scannerState.find ? 'find' : (scannerState.single ? 'single' : 'receive')),
    title: $('scanner-title') ? $('scanner-title').textContent : 'Quét mã',
    typeId,
    typeLabel,
    canSwitchType,
    types: canSwitchType ? getTestTypes().map((t) => ({ id: t.id, name: t.name })) : [],
    showList: !scannerState.single && !scannerState.find,
    allowCode39: !!(scannerState.find || scannerState.tray || (appMeta.scanAllowCode39 !== false)),
    count: scannerState.count || 0,
  };
  try {
    const r = window.LabScannerNative.open(JSON.stringify(payload));
    if (r === 'OK' || r === 'PENDING_PERM') {
      nativeScanActive = true;
      nativeScanMinimized = false;
      nativePausedForList = false;
      stopScanCamera();
      if ($('scan-frame')) $('scan-frame').classList.add('hidden');
      return true;
    }
  } catch (e) { /* rơi xuống Web camera */ }
  return false;
}
function handleNativeScanEvent(raw) {
  let ev = raw;
  if (typeof raw === 'string') {
    try { ev = JSON.parse(raw); } catch (e) { return; }
  }
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'closed') {
    nativeScanActive = false;
    nativeScanMinimized = false;
    nativePausedForList = false;
    if (scannerState) closeScanner();
    return;
  }
  if (ev.type === 'select-type') {
    if (scannerState && ev.typeId) {
      const sel = $('scanner-type-select');
      if (sel && Array.from(sel.options).some((opt) => opt.value === ev.typeId)) {
        sel.value = ev.typeId;
      }
      scannerState.lastCode = '';
      scannerState.lastAt = 0;
      const t = getTestType(ev.typeId);
      setScanMsg('Đã đổi loại: ' + (t ? t.name : ev.typeId), 'ok');
      syncNativeScannerStatus();
    }
    return;
  }
  if (ev.type === 'open-list') {
    if (scannerState) {
      nativePausedForList = true;
      openSessionList();
    }
    return;
  }
  if (ev.type === 'back-while-paused') {
    const sess = $('session-modal');
    if (sess && !sess.classList.contains('hidden')) {
      closeSessionList();
    } else if (pendingOcrConfirm) {
      confirmOcrCode(false);
    } else if (scannerState) {
      closeScanner();
    }
    return;
  }
  if (ev.type === 'minimize') {
    nativeScanActive = false;
    nativePausedForList = false;
    if (nativeScannerAvailable()) {
      nativeScanMinimized = true;
      if ($('scan-frame')) $('scan-frame').classList.add('hidden');
      setScanMsg('Chọn loại xét nghiệm ở trên rồi bấm "⚡ Quét thông minh (ML Kit)" để quét tiếp.');
      return;
    }
    if (scannerState && !scanStream) startCamera();
    return;
  }
  if (ev.type === 'native-error') {
    nativeScanActive = false;
    nativeScanMinimized = false;
    nativePausedForList = false;
    setScanMsg('Không mở được camera native — đang chuyển sang camera web...', 'err');
    setTimeout(() => {
      if (scannerState && !nativeScanActive && !scanStream) startCamera();
    }, 450);
    return;
  }
  if (ev.type === 'perm-denied') {
    nativeScanActive = false;
    setScanMsg('Chưa được cấp quyền Camera — hãy cấp quyền trong Cài đặt hoặc dùng trình quét web.', 'err');
    startCamera();
    return;
  }
  if (!scannerState) return;
  if (ev.type === 'barcode') {
    const code = String(ev.code || '').trim();
    if (!code) return;
    const norm = normalizeScanCode(code);
    if (!isAllowedScanCode(norm) && !(scannerState.find && LabTrayCore.isTrayCode(norm))) {
      setScanMsg('Bỏ qua mã "' + (norm.length > 16 ? norm.slice(0, 16) + '…' : norm) + '"', 'err');
      syncNativeScannerStatus();
      return;
    }
    const res = acceptScanCode(code, { recognized: true, fromCamera: true, format: ev.format || '', cropDataUrl: ev.cropBase64 || '' });
    if (res === 'confirm') {
      try { if (window.LabScannerNative && window.LabScannerNative.setPaused) window.LabScannerNative.setPaused(true); } catch (e) {}
    } else if (scannerState) {
      syncNativeScannerStatus();
    }
    return;
  }
  if (ev.type === 'capture') {
    const cropUrl = ev.cropBase64 || '';
    const rawBarcode = String(ev.barcode || '').trim();
    const normBarcode = normalizeScanCode(rawBarcode);
    const barcodeAllowed = rawBarcode && (isAllowedScanCode(normBarcode) || (scannerState.find && LabTrayCore.isTrayCode(normBarcode)));
    let ocrCode = '';
    if (Array.isArray(ev.ocrLines)) {
      for (let i = 0; i < ev.ocrLines.length; i++) {
        ocrCode = extractCodeFromOcrText(ev.ocrLines[i]);
        if (ocrCode) break;
      }
    }
    if (!ocrCode && ev.ocrText) ocrCode = extractCodeFromOcrText(ev.ocrText);

    if (barcodeAllowed && ocrCode && normalizeScanCode(ocrCode) !== normBarcode) {
      beepWarn();
      showOcrConfirm(normBarcode, 'mismatch', ocrCode, { cropDataUrl: cropUrl });
      return;
    }
    if (barcodeAllowed) {
      const res = acceptScanCode(rawBarcode, { recognized: true, fromCamera: true, format: ev.format || '', cropDataUrl: cropUrl });
      if (res === 'confirm') {
        try { if (window.LabScannerNative && window.LabScannerNative.setPaused) window.LabScannerNative.setPaused(true); } catch (e) {}
      } else if (scannerState) {
        syncNativeScannerStatus();
      }
      return;
    }
    if (ocrCode) {
      const res = acceptScanCode(ocrCode, { recognized: true, ocr: true, cropDataUrl: cropUrl });
      if (res === 'confirm') {
        try { if (window.LabScannerNative && window.LabScannerNative.setPaused) window.LabScannerNative.setPaused(true); } catch (e) {}
      } else if (scannerState) {
        syncNativeScannerStatus();
      }
      return;
    }
    const strangeBc = (rawBarcode && /^[0-9A-Za-z-]{3,24}$/.test(rawBarcode)) ? rawBarcode : '';
    const ocrCand = ev.ocrText ? extractCandidateFromOcrText(ev.ocrText) : '';
    const cand = strangeBc || ocrCand;
    if (cand) {
      showOcrConfirm(cand, 'strange', '', { cropDataUrl: cropUrl });
      return;
    }
    setScanMsg('Chưa đọc được mã — đưa khung sát dòng mã, bật đèn pin nếu tối rồi thử lại.', 'err');
    beepErr();
    syncNativeScannerStatus();
  }
}
window.__labNativeScanEvent = handleNativeScanEvent;

function openScanner(source) {
  /* Chế độ 'find' (F24): quét 1 mã để TÌM mẫu đã có — mở từ tab Quản lý */
  if (source === 'tray' && !currentTrayCode) return;
  const find = source === 'find' || source === 'trayfind';
  const single = find || (source === 'form' && !!formState.uid);
  scannerState = { source, single, find, tray: source === 'tray' ? currentTrayCode : '', count: 0, items: [], lastCode: '', lastAt: 0, prefixCounts: new Map() };
  clearOcrConfirm();
  const typeSel = $('scanner-type-select');
  typeSel.disabled = false;
  typeSel.value = source === 'form' ? formState.typeId : (typeSel.value || getTestTypes()[0].id);
  $('scanner-input').value = '';
  $('scan-frame').classList.remove('hidden');
  const trayMode = source === 'tray';
  $('scanner-title').textContent = trayMode ? 'Cắm mẫu vào khay' : (find ? 'Quét tìm mẫu' : (single ? 'Quét mã mẫu' : 'Tiếp nhận mẫu'));
  $('scanner-subtitle').textContent = trayMode ? ('Khay ' + trayDisplayName(currentTray()) + ' — quét liên tục, mỗi mã cắm vào ô trống tiếp theo') : (find ? 'Quét 1 mã — app tìm và mở ngay mẫu đó' : (single ? 'Nhận 1 mã để điền vào ô ID của mẫu đang sửa' : 'Quét mã liên tục — mỗi mã là một mẫu được nhận'));
  /* Tìm mẫu thì loại XN + KTV nhận không liên quan — ẩn hai hàng chọn cho gọn */
  document.querySelectorAll('.scanner-type-row').forEach((el) => el.classList.toggle('hidden', find || trayMode));
  $('scanner-session').classList.toggle('hidden', single);
  /* Chế độ quét liên tục: chỉ quét bằng camera, không hiện ô nhập tay + nút Nhận mẫu.
     Ô nhập tay chỉ còn ở chế độ 1 mã (mở từ form sửa / quét tìm) làm đường dự phòng. */
  $('scanner-manual').classList.toggle('hidden', !single);
  const nativeBtn = $('btn-scan-native');
  const hasNative = nativeScannerAvailable();
  if (nativeBtn) nativeBtn.classList.toggle('hidden', !hasNative);
  updateScanCount();
  $('scanner-modal').classList.remove('hidden');
  document.body.classList.add('on-scanner-view');
  if (typeof closeThemeCard === 'function') closeThemeCard();
  if (window.LabVoiceCtrl) {
    window.LabVoiceCtrl.onAppVisibilityChange(true);
    window.LabVoiceCtrl.syncFabVisibility();
  }
  unlockAudio();
  setScanMsg(trayMode ? 'Đưa mã mẫu vào khung hình để cắm vào khay...' : (find ? 'Đưa mã vào khung hình để tìm mẫu...' : (single ? 'Nhận 1 mã để điền vào ô ID...' : 'Đang mở camera — quét liên tục, bấm "Dừng quét" khi xong...')));
  if (hasNative && openNativeScanner()) return;
  startCamera();
}

function findAnyNearDuplicateId(code) {
  const id = String(code || '').trim().toLowerCase();
  if (!id) return '';
  const all = store.getAll();
  for (let i = 0; i < all.length; i++) {
    const other = String(all[i].testId || '').trim();
    if (other.length !== id.length) continue;
    const low = other.toLowerCase();
    if (low === id) continue;
    let diff = 0;
    for (let j = 0; j < id.length; j++) {
      if (low[j] !== id[j]) { diff += 1; if (diff > 1) break; }
    }
    if (diff === 1) return other;
  }
  return '';
}

/* Quét tìm mẫu (F24): khớp ĐÚNG mã (không phân biệt khoảng trắng thừa ở hai đầu).
   Thấy nhiều mẫu cùng ID (khác loại XN) thì mở mẫu mới nhất và báo số lượng. */
function findAndOpenRecord(code, opts) {
  /* F33: quét phải mã tem khay -> mở khay; chế độ tìm mở từ tab Lưu mẫu thì
     ưu tiên vị trí lưu trong khay trước bản ghi kết quả */
  if (LabTrayCore.isTrayCode(code)) {
    const tray = LabTrayCore.getTray(trays, code);
    if (!tray) {
      setScanMsg('Không tìm thấy khay ' + code + ' trên máy này', 'err');
      beepErr();
      if (navigator.vibrate) navigator.vibrate(120);
      return false;
    }
    beepOk();
    noteActivity();
    closeScanner();
    openTray(tray.code);
    toast('Đã mở khay ' + trayDisplayName(tray));
    return true;
  }
  const o = opts || {};
  if ((o.fromCamera || o.ocr) && !o.confirmed) {
    const dc = analyzeScanCodeDate(code);
    if (!dc.ok) {
      beepWarn();
      showOcrConfirm(code, 'date-warn', dc.msg, { cropDataUrl: o.cropDataUrl || '', highlightPrefix: 6 });
      return 'confirm';
    }
  }
  if (scannerState && scannerState.source === 'trayfind') {
    const hit = LabTrayCore.findSample(trays, code);
    if (hit) {
      beepOk();
      noteActivity();
      closeScanner();
      openTray(hit.tray.code, hit.index);
      toast('Mẫu ' + code + ' ở khay ' + trayDisplayName(hit.tray) + ', ô ' + LabTrayCore.posLabel(hit.tray, hit.index));
      return true;
    }
  }
  const qLower = code.trim().toLowerCase();
  const matches = store.getAll().filter((r) => r.testId.trim().toLowerCase() === qLower);
  if (!matches.length) {
    const nearAny = (o.fromCamera || o.ocr) ? findAnyNearDuplicateId(code) : '';
    setScanMsg('Không tìm thấy mẫu ' + code + (nearAny ? ' — gần giống mẫu ' + nearAny + ', hãy kiểm tra lại' : ' — quét lại hoặc kiểm tra mã'), 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }
  matches.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const rec = matches[0];
  beepOk();
  noteActivity();
  closeScanner();
  if (matches.length > 1) toast('Có ' + matches.length + ' mẫu cùng ID ' + code + ' — mở mẫu mới nhất');
  if (store.hasResult(rec) || isRejected(rec)) openSummary(rec.uid); else openForm(rec.uid);
  return true;
}

/* Nhận 1 mã (từ camera hoặc nhập tay). Trả về true nếu mã được xử lý nhận,
   'confirm' nếu đang chờ KTV xác nhận, false nếu bị từ chối. */
const SCAN_CODE_FORMATS = [/^[A-Z]\d{2}-\d{7}$/, /^\d{6}-\d{4}$/, /^\d{10}$/, /^\d{4}$/];
function normalizeScanCode(raw) {
  return String(raw || '').toUpperCase().replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, '');
}
function isAllowedScanCode(code) {
  return SCAN_CODE_FORMATS.some((re) => re.test(code));
}

function extractDatePrefix(code) {
  const m = /^(\d{6})-?\d{4}$/.exec(normalizeScanCode(code));
  return m ? m[1] : '';
}

function analyzeScanCodeDate(code, nowDate, modeOrDays) {
  const c = normalizeScanCode(code);
  const m = /^(\d{2})(\d{2})(\d{2})-?\d{4}$/.exec(c);
  if (!m) return { ok: true, hasDate: false, prefix: '', dateStr: '' };
  const yy = +m[1];
  const mm = +m[2];
  const dd = +m[3];
  const year = 2000 + yy;
  const pfx = m[1] + m[2] + m[3];
  const dateStr = pad2(dd) + '/' + pad2(mm) + '/' + year;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return { ok: false, hasDate: true, reason: 'invalid-date', prefix: pfx, dateStr, msg: 'Ngày không hợp lệ (' + dateStr + ')' };
  }
  const dt = new Date(year, mm - 1, dd);
  if (dt.getFullYear() !== year || dt.getMonth() !== mm - 1 || dt.getDate() !== dd) {
    return { ok: false, hasDate: true, reason: 'invalid-date', prefix: pfx, dateStr, msg: 'Ngày không tồn tại (' + dateStr + ')' };
  }
  const rawMode = (modeOrDays !== undefined && modeOrDays !== null) ? modeOrDays : appMeta.scanDateMode;
  if (rawMode === 0 || rawMode === '0') return { ok: true, hasDate: true, prefix: pfx, dateStr };
  const isYearOnly = (rawMode === 'year' || rawMode === -1);
  const dayLimit = isYearOnly ? 0 : (Number(rawMode) > 0 ? Number(rawMode) : 0);
  const now = nowDate instanceof Date ? nowDate : new Date();
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((todayMid - dt.getTime()) / 86400000);
  if (diffDays < -1) {
    return { ok: false, hasDate: true, reason: 'future-date', prefix: pfx, dateStr, diffDays, msg: 'Ngày ở tương lai (' + dateStr + ')' };
  }
  const yearGrace = isYearOnly ? 7 : dayLimit;
  if (year !== now.getFullYear() && Math.abs(diffDays) > yearGrace) {
    return { ok: false, hasDate: true, reason: 'year-mismatch', prefix: pfx, dateStr, diffDays, msg: 'Lệch năm (' + dateStr + ' vs ' + now.getFullYear() + ')' };
  }
  if (!isYearOnly && dayLimit > 0 && diffDays > dayLimit) {
    return { ok: false, hasDate: true, reason: 'stale-date', prefix: pfx, dateStr, diffDays, msg: 'Lệch quá ' + diffDays + ' ngày (' + dateStr + ')' };
  }
  return { ok: true, hasDate: true, prefix: pfx, dateStr, diffDays };
}

function dominantSessionPrefix() {
  if (!scannerState || !scannerState.prefixCounts || !scannerState.prefixCounts.size) return '';
  let bestPfx = '';
  let bestCnt = 0;
  let tied = false;
  scannerState.prefixCounts.forEach((cnt, pfx) => {
    if (cnt > bestCnt) { bestCnt = cnt; bestPfx = pfx; tied = false; }
    else if (cnt === bestCnt) { tied = true; }
  });
  return (!tied && bestCnt >= 2) ? bestPfx : '';
}

function recordSessionPrefix(code) {
  if (!scannerState) return;
  const pfx = extractDatePrefix(code);
  if (!pfx) return;
  if (!scannerState.prefixCounts) scannerState.prefixCounts = new Map();
  scannerState.prefixCounts.set(pfx, (scannerState.prefixCounts.get(pfx) || 0) + 1);
}

function acceptScanCode(rawCode, opts) {
  let code = String(rawCode || '').trim();
  if (!code || !scannerState) return false;
  const o = opts || {};

  if (o.recognized) {
    code = normalizeScanCode(code);
    /* F33: mã tem khay không thuộc dạng mã mẫu, nhưng ở chế độ TÌM thì cho
       qua cổng để mở khay — mã khay không bao giờ là ID mẫu nên không sợ
       nhận nhầm thành mẫu */
    if (!isAllowedScanCode(code) && !(scannerState.find && LabTrayCore.isTrayCode(code))) {
      /* v104: thông báo phải NGẮN — bản dài làm nút Dừng quét bị đẩy xuống
         khỏi màn hình, KTV không dừng quét được (Minh báo 2026-11-19) */
      const shown = code.length > 16 ? code.slice(0, 16) + '…' : code;
      setScanMsg('Bỏ qua mã "' + shown + '" — chỉ nhận mã hồ sơ, 6-4, 10 số hoặc 4 số', 'err');
      return false;
    }
  }

  if (scannerState.find) return findAndOpenRecord(code, o);

  if (scannerState.tray) return acceptTrayScan(code, o);

  if (scannerState.single) {
    if ((o.fromCamera || o.ocr) && !o.confirmed) {
      const dc = analyzeScanCodeDate(code);
      if (!dc.ok) {
        beepWarn();
        showOcrConfirm(code, 'date-warn', dc.msg, { cropDataUrl: o.cropDataUrl || '', highlightPrefix: 6 });
        return 'confirm';
      }
      if (o.ocr) {
        showOcrConfirm(code, /^\d{4}$/.test(code) ? 'ocr4' : 'ocr', '', { cropDataUrl: o.cropDataUrl || '', confidence: o.confidence });
        return 'confirm';
      }
    }
    $('input-testid').value = code;
    beepOk();
    toast('Đã quét mã: ' + code);
    closeScanner();
    return true;
  }

  if (!currentOperator) {
    setScanMsg('Chưa chọn KTV trực — hãy chọn người trực trước khi nhận mẫu', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }

  const typeId = $('scanner-type-select').value;
  const type = getTestType(typeId);
  if (store.findDuplicate({ testId: code, typeId })) {
    setScanMsg('Đã tồn tại: ' + code + ' (' + (type ? type.name : typeId) + ') — bỏ qua, quét mã tiếp theo', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }
  /* v124: phòng thủ đa lớp cho mã đến từ camera hoặc OCR:
     1) Kiểm tra ngày/năm (YYMMDD) 2) Kiểm tra lệch lô phiên quét
     3) Gần trùng 1 ký tự (cả camera barcode lẫn OCR) 4) OCR luôn xác nhận kèm ảnh crop */
  if ((o.fromCamera || o.ocr) && !o.confirmed) {
    const dc = analyzeScanCodeDate(code);
    if (!dc.ok) {
      beepWarn();
      showOcrConfirm(code, 'date-warn', dc.msg, { cropDataUrl: o.cropDataUrl || '', highlightPrefix: 6 });
      return 'confirm';
    }
    const pfx = extractDatePrefix(code);
    const domPfx = dominantSessionPrefix();
    if (domPfx && pfx && pfx !== domPfx) {
      beepWarn();
      showOcrConfirm(code, 'batch-prefix', domPfx, { cropDataUrl: o.cropDataUrl || '', highlightPrefix: 6 });
      return 'confirm';
    }
    if (!o.ocrConfirmed) {
      const near = store.findNearDuplicate({ testId: code, typeId });
      if (near) {
        beepWarn();
        showOcrConfirm(code, 'near', near.testId.trim(), { cropDataUrl: o.cropDataUrl || '' });
        return 'confirm';
      }
    }
    if (o.ocr) {
      showOcrConfirm(code, /^\d{4}$/.test(code) ? 'ocr4' : 'ocr', '', { cropDataUrl: o.cropDataUrl || '', confidence: o.confidence });
      return 'confirm';
    }
  }
  const res = store.add({ testId: code, typeId, results: {}, receiver: currentOperator });
  if (!res.ok) {
    setScanMsg(res.errors.join('. '), 'err');
    beepErr();
    return false;
  }
  audit('receive', 'Quét nhận mẫu', res.record);
  noteActivity(); /* quét bằng camera không sinh sự kiện người dùng — vẫn tính là đang thao tác (cho tự khóa F24) */
  recordSessionPrefix(code);
  scannerState.count += 1;
  /* v116: ghi vào danh sách phiên (màn hình riêng #session-modal) theo
     đúng thứ tự nhận — mẫu mới nối vào CUỐI danh sách */
  if (!scannerState.items) scannerState.items = [];
  scannerState.items.push({ uid: res.record.uid, code, typeName: type ? type.name : typeId, at: res.record.createdAt });
  /* Mẫu mới nhận là việc ở khung Chưa kết quả: nếu đang đứng ở tab Quản lý
     (dù đang xem khung Chờ phát hành) thì tự chuyển khung về Chưa kết quả (v25) */
  if (mainView === 'manage') managePanel = 'noresult';
  updateScanCount();
  setScanMsg('Đã nhận mẫu: ' + code + ' — quét mã tiếp theo, hoặc bấm "Dừng quét"', 'ok');
  beepOk();
  if (navigator.vibrate) navigator.vibrate(60);
  refreshCurrent();
  return true;
}

/* F35 (v71): chụp ảnh đọc mã — cho lúc mã xấu, quét trực tiếp mãi không ra.
   Ảnh chỉ được xử lý trong bộ nhớ rồi bỏ ngay: không lưu vào máy, không đính
   vào bản ghi, không gửi đi đâu. Đọc được mã thì đi đúng đường acceptScanCode
   như quét trực tiếp (tiếp nhận / tìm mẫu / điền form đều dùng chung). */
async function scanPhotoFile(file) {
  if (!file || !scannerState) return;
  try {
    await scanPhotoFileInner(file);
  } finally {
    /* v97: trong lúc app camera của máy mở lên, hệ điều hành cắt luồng camera
       trực tiếp của màn hình quét — xử lý ảnh xong (đọc được hay không) đều
       phải mở lại luồng live, nếu không khung hình đứng yên ở hình cũ */
    await restartScanCamera();
  }
}

async function scanPhotoFileInner(file) {
  setScanMsg('Đang đọc mã trong ảnh...');
  let bmp = null;
  try {
    bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) {
      setScanMsg('Không xử lý được ảnh này — thử chụp lại.', 'err');
      beepErr();
      return;
    }
    await processScanBitmap(bmp);
  } catch (e) {
    setScanMsg('Không xử lý được ảnh này — thử chụp lại.', 'err');
    setScanProgress(null);
  } finally {
    if (bmp && bmp.close) bmp.close();
  }
}

/* v112: thanh tiến trình gọn cho lúc chụp/đọc ảnh — thay các dòng chữ báo
   "bước 1, bước 2" (Minh yêu cầu trông chuyên nghiệp hơn). Thanh dừng lâu
   bất thường ở mức % nào thì đó là khâu đang kẹt: 35% dò mã vạch,
   55% nạp bộ đọc chữ, 80% đang đọc chữ in (v114: các lượt đọc dự phòng
   nhích tiếp 86/92/97%). */
function setScanProgress(pct) {
  const bar = $('scan-progress');
  const fill = $('scan-progress-fill');
  if (!bar || !fill) return;
  if (pct == null) { bar.classList.add('hidden'); fill.style.width = '0%'; return; }
  bar.classList.remove('hidden');
  fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
}
function finishScanProgress() {
  setScanProgress(100);
  setTimeout(() => { setScanProgress(null); }, 300);
}

/* v111: mã 4 số do OCR ĐỌC ĐOÁN phải có người xác nhận mới nhận mẫu. Mã hồ
   sơ (chữ + gạch) và mã 10 số đủ đặc trưng nên nhận thẳng; mã vạch thật đọc
   ra 4 số cũng nhận thẳng — chỉ chữ đoán 4 số mới cần xác nhận, vì chữ in
   bất kỳ cũng có thể bị đoán thành 4 số đứng độc lập (mẫu ma 6970/5554 mà
   Minh chụp thử hai vật liên tiếp đều dính, v110 mới chặn được nửa mảnh số).
   v115: hàng xác nhận này cũng là nơi đem hỏi MÃ LẠ ngoài cổng định dạng
   (kind 'strange' — ứng viên OCR do extractCandidateFromOcrText rút ra,
   hoặc chuỗi mã vạch lạ giải được trong lần chụp trong app). Khác biệt cốt
   lõi khi KTV chạm "Đúng": mã 4 số vẫn qua acceptScanCode recognized như
   cũ (nó vốn đúng cổng); mã lạ nhận theo đường KHÔNG cổng — người đã đối
   chiếu bằng mắt với nhãn thật, tương đương gõ tay — nhưng vẫn qua kiểm
   tra trùng mã và mọi logic nhận mẫu khác trong acceptScanCode.
   v116: hàng xác nhận KHÔNG còn kèm hộp ghi chú giải thích dài ở phía
   trên nữa (xem showOcrConfirm) — chỉ nhãn ngắn + mã + 2 nút. */
let pendingOcrConfirm = '';
let pendingOcrConfirmKind = '';
let pendingOcrConfirmNear = '';
let pendingOcrConfirmExtra = null;
function showOcrConfirm(code, kind, nearId, extra) {
  pendingOcrConfirm = code;
  pendingOcrConfirmKind = kind || 'ocr4';
  pendingOcrConfirmNear = nearId || '';
  pendingOcrConfirmExtra = extra || null;
  const codeEl = $('scan-confirm-code');
  if (codeEl) {
    if (extra && extra.highlightPrefix === 6 && /^\d{6}/.test(code)) {
      codeEl.innerHTML = '<span class="scan-warn-part">' + esc(code.slice(0, 6)) + '</span>' + esc(code.slice(6));
    } else {
      codeEl.textContent = code;
    }
  }
  const inputEl = $('scan-confirm-input');
  if (inputEl) inputEl.value = code;
  const cropEl = $('scan-confirm-crop');
  if (cropEl) {
    if (extra && extra.cropDataUrl) {
      cropEl.src = extra.cropDataUrl;
      cropEl.classList.remove('hidden');
    } else {
      cropEl.removeAttribute('src');
      cropEl.classList.add('hidden');
    }
  }
  const labelEl = $('scan-confirm-label');
  if (labelEl) {
    labelEl.textContent = pendingOcrConfirmKind === 'strange' ? 'Mã lạ đọc được:'
      : pendingOcrConfirmKind === 'near' ? 'Gần trùng mẫu đã nhận ' + pendingOcrConfirmNear + ':'
      : pendingOcrConfirmKind === 'date-warn' ? 'Kiểm tra ngày mã: ' + (pendingOcrConfirmNear || 'ngày bất thường') + ':'
      : pendingOcrConfirmKind === 'batch-prefix' ? 'Khác lô đang quét (' + pendingOcrConfirmNear + '):'
      : pendingOcrConfirmKind === 'mismatch' ? 'Barcode ≠ chữ in (' + pendingOcrConfirmNear + '):'
      : pendingOcrConfirmKind === 'ocr' ? ('Chữ OCR đọc được' + (extra && Number.isFinite(extra.confidence) ? ' (' + Math.round(extra.confidence) + '%)' : '') + ':')
      : 'Mã 4 số đọc được:';
  }
  const row = $('scan-confirm-row');
  if (row) row.classList.remove('hidden');
  /* v116 (Minh báo 2026-11-21): BỎ hộp ghi chú giải thích dài phía trên
     hàng xác nhận — hàng này tự nó đã đủ (nhãn ngắn + mã + 2 nút). Lớp
     'confirming' trên modal ẩn luôn hộp thông báo, hàng nút Chụp và nút
     Dừng quét trong lúc chờ trả lời: panel chỉ còn đúng phần cần thao
     tác, không chữ thừa, không nút nào chồng lên nhau. */
  $('scanner-modal').classList.add('confirming');
  if (nativeScanActive && window.LabScannerNative && typeof window.LabScannerNative.setPaused === 'function') {
    try { window.LabScannerNative.setPaused(true); } catch (e) { /* bỏ qua */ }
  }
}
function clearOcrConfirm() {
  pendingOcrConfirm = '';
  pendingOcrConfirmKind = '';
  pendingOcrConfirmNear = '';
  pendingOcrConfirmExtra = null;
  const inputEl = $('scan-confirm-input');
  if (inputEl) inputEl.value = '';
  const cropEl = $('scan-confirm-crop');
  if (cropEl) { cropEl.removeAttribute('src'); cropEl.classList.add('hidden'); }
  const row = $('scan-confirm-row');
  if (row) row.classList.add('hidden');
  $('scanner-modal').classList.remove('confirming');
}
function confirmOcrCode(yes) {
  const code = pendingOcrConfirm;
  const kind = pendingOcrConfirmKind;
  const inputEl = $('scan-confirm-input');
  const rawInput = inputEl ? String(inputEl.value || '').trim() : '';
  const finalCode = rawInput || code;
  clearOcrConfirm();
  hideScanFreeze();
  if (code && yes) {
    const edited = finalCode !== code;
    const normEdited = normalizeScanCode(finalCode);
    if (kind === 'strange' || (edited && !isAllowedScanCode(normEdited))) {
      acceptScanCode(finalCode, { confirmed: true, ocrConfirmed: true });
    } else {
      acceptScanCode(finalCode, { recognized: true, confirmed: true, ocrConfirmed: true });
    }
  } else if (code) {
    setScanMsg('Đã bỏ qua mã "' + code + '" — chụp lại hoặc gõ tay mã đúng.', 'err');
  }
  if (scannerState && nativeScanActive && window.LabScannerNative && typeof window.LabScannerNative.setPaused === 'function') {
    try {
      window.LabScannerNative.setPaused(false);
      syncNativeScannerStatus();
    } catch (e) { /* bỏ qua */ }
    return;
  }
  /* v113: lúc chờ xác nhận, restoreScanPreview hoãn mở lại luồng để giữ
     khung đứng đối chiếu — KTV trả lời xong thì khôi phục hình trực tiếp */
  restoreScanPreview();
}

let zxingReaderPromise = null;
function getZxingReader() {
  if (!zxingReaderPromise) {
    const p = new Promise((resolve, reject) => {
      const init = () => {
        if (!window.ZXingWASM || typeof window.ZXingWASM.readBarcodes !== 'function') { reject(new Error('zxing-lib')); return; }
        const base = new URL('ocr/', window.location.href).href;
        try {
          if (typeof window.ZXingWASM.prepareZXingModule === 'function') {
            window.ZXingWASM.prepareZXingModule({
              overrides: { locateFile: (f, prefix) => (String(f).endsWith('.wasm') ? base + f : prefix + f) },
            });
          }
        } catch (e) { /* bỏ qua */ }
        resolve(window.ZXingWASM);
      };
      if (window.ZXingWASM) { init(); return; }
      const s = document.createElement('script');
      s.src = 'ocr/zxing-reader.iife.js';
      s.onload = init;
      s.onerror = () => reject(new Error('zxing-load'));
      document.head.appendChild(s);
    });
    zxingReaderPromise = p;
    p.catch(() => { if (zxingReaderPromise === p) zxingReaderPromise = null; });
  }
  return zxingReaderPromise;
}

function activeBarcodeFormats() {
  if (scannerState && (scannerState.find || scannerState.tray)) {
    return ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8'];
  }
  const fmts = ['qr_code', 'code_128', 'ean_13', 'ean_8'];
  if (appMeta.scanAllowCode39 !== false) fmts.push('code_39');
  return fmts;
}

function zxingFormatsForMode() {
  if (scannerState && (scannerState.find || scannerState.tray)) {
    return ['QRCode', 'Code128', 'Code39', 'EAN13', 'EAN8'];
  }
  const fmts = ['QRCode', 'Code128', 'EAN13', 'EAN8'];
  if (appMeta.scanAllowCode39 !== false) fmts.push('Code39');
  return fmts;
}

function isBarcodeInScanRoi(box, imgW, imgH, format) {
  if (!box || !imgW || !imgH) return true;
  const cx = (box.x + box.width / 2) / imgW;
  const cy = (box.y + box.height / 2) / imgH;
  if (cx < 0.05 || cx > 0.95 || cy < 0.08 || cy > 0.92) return false;
  const fmt = String(format || '').toLowerCase();
  if (fmt && fmt !== 'qr_code' && fmt !== 'qrcode') {
    if (Math.max(box.width, box.height) < Math.min(imgW, imgH) * 0.10) return false;
  }
  return true;
}

function createScanConsensus() {
  let lastCode = '';
  let hits = [];
  return {
    reset() { lastCode = ''; hits = []; },
    push(code, format, nowMs) {
      const now = typeof nowMs === 'number' ? nowMs : Date.now();
      const norm = normalizeScanCode(code);
      if (!norm) return false;
      const fmt = String(format || '').toLowerCase();
      const need = (fmt === 'code_39' || fmt === 'code39' || fmt === 'itf' || fmt === 'codabar') ? 3 : 2;
      const winMs = need >= 3 ? 1200 : 900;
      if (norm !== lastCode) {
        lastCode = norm;
        hits = [now];
        return false;
      }
      hits = hits.filter((t) => now - t <= winMs);
      hits.push(now);
      if (hits.length >= need) {
        hits = [];
        return true;
      }
      return false;
    },
  };
}

function getScanVideoViewMeta(video) {
  if (!video) return null;
  const r = typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : null;
  const viewW = r && r.width ? r.width : (video.clientWidth || 0);
  const viewH = r && r.height ? r.height : (video.clientHeight || 0);
  return (viewW > 0 && viewH > 0) ? { viewW, viewH } : null;
}

/* Quy đổi khung dải ngắm (.scan-band) trên màn hình (object-fit: cover) về
   đúng tọa độ pixel trên bitmap/video gốc, tránh cắt lệch khi màn hình
   và cảm biến camera khác tỷ lệ khung hình. */
function mapBandToBitmap(bmpW, bmpH, viewW, viewH, bandFrac) {
  const b = bandFrac || { x: 0.03, y: 0.38, w: 0.94, h: 0.24 };
  if (!(bmpW > 0 && bmpH > 0)) return { sx: 0, sy: 0, cw: 1, ch: 1 };
  if (!(viewW > 0 && viewH > 0)) {
    const sx = Math.max(0, Math.floor(bmpW * b.x));
    const sy = Math.max(0, Math.floor(bmpH * b.y));
    const cw = Math.max(1, Math.min(bmpW - sx, Math.floor(bmpW * b.w)));
    const ch = Math.max(1, Math.min(bmpH - sy, Math.floor(bmpH * b.h)));
    return { sx, sy, cw, ch };
  }
  const imgAR = bmpW / bmpH;
  const viewAR = viewW / viewH;
  let visX = 0, visY = 0, visW = bmpW, visH = bmpH;
  if (imgAR > viewAR) {
    visW = bmpH * viewAR;
    visX = (bmpW - visW) / 2;
  } else if (imgAR < viewAR) {
    visH = bmpW / viewAR;
    visY = (bmpH - visH) / 2;
  }
  const sx = Math.max(0, Math.floor(visX + visW * b.x));
  const sy = Math.max(0, Math.floor(visY + visH * b.y));
  const ex = Math.min(bmpW, Math.ceil(visX + visW * (b.x + b.w)));
  const ey = Math.min(bmpH, Math.ceil(visY + visH * (b.y + b.h)));
  return { sx, sy, cw: Math.max(1, ex - sx), ch: Math.max(1, ey - sy) };
}

function bitmapBandCropDataUrl(bmp, viewMeta) {
  try {
    if (!bmp || !(bmp.width > 0 && bmp.height > 0)) return '';
    const g = mapBandToBitmap(bmp.width, bmp.height, viewMeta && viewMeta.viewW, viewMeta && viewMeta.viewH);
    const cv = document.createElement('canvas');
    const ctx = cv.getContext ? cv.getContext('2d') : null;
    if (!ctx) return '';
    const maxW = 480;
    const scale = g.cw > maxW ? (maxW / g.cw) : 1;
    cv.width = Math.max(1, Math.round(g.cw * scale));
    cv.height = Math.max(1, Math.round(g.ch * scale));
    ctx.drawImage(bmp, g.sx, g.sy, g.cw, g.ch, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.78);
  } catch (e) { return ''; }
}

async function detectBarcodeFromBitmap(bmp, viewMeta) {
  let strange = '';
  const cropDataUrl = bitmapBandCropDataUrl(bmp, viewMeta);
  if ('BarcodeDetector' in window) {
    let detector;
    try { detector = new BarcodeDetector({ formats: activeBarcodeFormats() }); }
    catch (e) { detector = new BarcodeDetector(); }
    const codes = await detector.detect(bmp).catch(() => []);
    const bcode = codes && codes.length && codes[0].rawValue ? String(codes[0].rawValue).trim() : '';
    const bfmt = codes && codes.length && codes[0].format ? String(codes[0].format) : '';
    if (bcode) {
      const normB = normalizeScanCode(bcode);
      if (isAllowedScanCode(normB) || (scannerState.find && LabTrayCore.isTrayCode(normB))) {
        return { code: bcode, format: bfmt, strange: '', nonCode: false, cropDataUrl };
      }
      if (/^[0-9A-Za-z-]{3,24}$/.test(bcode)) strange = bcode;
      else return { code: bcode, format: bfmt, strange: '', nonCode: true, cropDataUrl };
    }
  }
  /* Dự phòng bằng ZXing-WASM (chạy offline trên dải ngắm + toàn ảnh, tự xoay/đảo màu) */
  try {
    const probe = document.createElement('canvas');
    const pctx = probe.getContext ? probe.getContext('2d') : null;
    if (pctx && bmp.width >= 40 && bmp.height >= 40) {
      const zx = await withTimeout(getZxingReader(), 4000).catch(() => null);
      if (zx) {
        const fmts = zxingFormatsForMode();
        const regions = [
          mapBandToBitmap(bmp.width, bmp.height, viewMeta && viewMeta.viewW, viewMeta && viewMeta.viewH),
          { sx: Math.floor(bmp.width * 0.08), sy: Math.floor(bmp.height * 0.08), cw: Math.floor(bmp.width * 0.84), ch: Math.floor(bmp.height * 0.84) },
        ];
        for (let ri = 0; ri < regions.length; ri++) {
          const g = regions[ri];
          if (g.cw < 20 || g.ch < 20) continue;
          const scale = g.cw > 1400 ? (1400 / g.cw) : (g.cw < 480 ? Math.min(2.2, 720 / g.cw) : 1);
          const W = Math.max(1, Math.round(g.cw * scale));
          const H = Math.max(1, Math.round(g.ch * scale));
          probe.width = W;
          probe.height = H;
          pctx.drawImage(bmp, g.sx, g.sy, g.cw, g.ch, 0, 0, W, H);
          const imgData = pctx.getImageData(0, 0, W, H);
          const res = await withTimeout(zx.readBarcodes(imgData, {
            formats: fmts, tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 3,
          }), 4000).catch(() => []);
          for (let k = 0; k < (res || []).length; k++) {
            const item = res[k];
            const txt = item && item.text ? String(item.text).trim() : '';
            if (!txt) continue;
            const normZ = normalizeScanCode(txt);
            if (isAllowedScanCode(normZ) || (scannerState.find && LabTrayCore.isTrayCode(normZ))) {
              return { code: txt, format: item.format || '', strange: '', nonCode: false, cropDataUrl };
            }
            if (!strange && /^[0-9A-Za-z-]{3,24}$/.test(txt)) strange = txt;
          }
        }
      }
    }
  } catch (e) { /* bỏ qua lỗi bộ giải mã dự phòng */ }
  return { code: '', format: '', strange, nonCode: false, cropDataUrl };
}

/* Xử lý một khung hình (bitmap) thành mã: mã vạch trước (BarcodeDetector + ZXing-WASM),
   không ra thì OCR đọc chữ in trên nhãn.
   Trả về: 'accepted' | 'confirm' (đang chờ xác nhận) | 'failed'. */
async function processScanBitmap(bmp, viewMeta) {
    setScanProgress(35);
    /* 1) Mã vạch trước — BarcodeDetector + dự phòng ZXing-WASM offline */
    const bRes = await detectBarcodeFromBitmap(bmp, viewMeta);
    const cropUrl = bRes.cropDataUrl || bitmapBandCropDataUrl(bmp, viewMeta);
    if (bRes.code) {
      if (bRes.nonCode) {
        acceptScanCode(bRes.code, { recognized: true });
        finishScanProgress();
        return 'accepted';
      }
      const bOut = acceptScanCode(bRes.code, { recognized: true, fromCamera: true, format: bRes.format, cropDataUrl: cropUrl });
      finishScanProgress();
      return bOut === 'confirm' ? 'confirm' : 'accepted';
    }
    /* 2) Không có mã vạch → OCR đọc chữ in trên nhãn (v102/v124) */
    setScanProgress(55);
    const ocr = await ocrReadCodeFromBitmap(bmp, viewMeta);
    if (ocr.code) {
      finishScanProgress();
      if (/^\d{4}$/.test(ocr.code)) {
        showOcrConfirm(ocr.code, 'ocr4', '', { cropDataUrl: cropUrl, confidence: ocr.confidence });
        return 'confirm';
      }
      const ocrRes = acceptScanCode(ocr.code, { recognized: true, ocr: true, confidence: ocr.confidence, cropDataUrl: cropUrl });
      return ocrRes === 'confirm' ? 'confirm' : 'accepted';
    }
    /* v115: không lượt nào ra mã đúng cổng — có ứng viên mã lạ thì đem hỏi */
    const candidate = bRes.strange || ocr.candidate;
    if (candidate) {
      finishScanProgress();
      showOcrConfirm(candidate, 'strange', '', { cropDataUrl: cropUrl });
      return 'confirm';
    }
    setScanMsg('Chưa đọc được mã trong ảnh — để máy cách nhãn 15–20 cm cho nét, bật đèn nếu tối rồi chụp lại.', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    finishScanProgress();
    return 'failed';
}

/* v105 (Minh yêu cầu 2026-11-19): chụp NGAY trong app bằng chính luồng camera
   đang quét — luồng này lấy nét liên tục nên để gần vẫn nét, trong khi ảnh
   chụp qua app camera của máy (một phát ăn ngay ở độ phân giải tối đa) hay
   nhòe khi để sát. Khung hình lấy được đi chung đường xử lý với ảnh chụp
   (mã vạch trước, OCR sau); luồng quét không hề bị cắt nên không cần mở lại
   camera như đường chụp ngoài (v97). */
/* v107: đứng hình khung đã chụp trong lúc đọc — KTV thấy rõ ảnh vừa chụp
   (như bấm máy ảnh thật), đọc xong thì trả về hình trực tiếp */
function showScanFreeze(bmp) {
  const cv = $('scan-freeze');
  if (!cv) return;
  cv.width = bmp.width || 0;
  cv.height = bmp.height || 0;
  const ctx = cv.getContext ? cv.getContext('2d') : null;
  if (ctx && cv.width > 0) { try { ctx.drawImage(bmp, 0, 0); } catch (e) { /* bỏ qua */ } }
  cv.classList.remove('hidden');
}
function hideScanFreeze() {
  const cv = $('scan-freeze');
  if (cv) cv.classList.add('hidden');
}

/* v113 (Minh báo 2026-11-21): chụp trong app mà đọc trượt thì hình camera
   đứng yên ở khung mờ cuối, phải thoát ra vào lại mới quét tiếp được.
   Nguyên nhân: bước chụp tĩnh (ImageCapture.takePhoto/grabFrame) làm luồng
   xem trước ngừng chạy — video bị dừng, khung hình không tiến nữa — trong
   khi track vẫn 'live', nên cơ chế tự mở lại camera của v97 (chỉ kích hoạt
   khi track 'ended') không bao giờ chạy; còn captureScanFrame đọc xong chỉ
   ẩn khung đứng + nhả nút, không ai hồi sinh hình trực tiếp (đường chụp ảnh
   ngoài scanPhotoFile thì có restartScanCamera ở finally — v97). Hàm này
   chạy sau MỌI đường thoát của một lượt chụp: video bị dừng thì play lại;
   track còn 'live' mà khung hình không tiến sau 600ms thì mở lại luồng như
   v97. Đang chờ xác nhận mã 4 số thì chưa mở lại luồng (giữ khung đứng để
   đối chiếu) — confirmOcrCode gọi lại hàm này sau khi KTV trả lời. */
let scanPreviewRestoring = false;
async function restoreScanPreview() {
  if (!scannerState || scanPreviewRestoring || scanRestarting) return;
  const video = $('scanner-video');
  if (!video || !video.srcObject) return;
  const track = video.srcObject.getVideoTracks ? video.srcObject.getVideoTracks()[0] : null;
  if (!track || track.readyState === 'ended') return; /* track chết hẳn: vòng quét tự mở lại (v97) */
  scanPreviewRestoring = true;
  try {
    if (video.paused) { try { await video.play(); } catch (e) { /* bỏ qua */ } }
    if (!scannerState || pendingOcrConfirm) return;
    const t0 = video.currentTime;
    await new Promise((r) => setTimeout(r, 600));
    if (!scannerState || scanCaptureBusy || scanRestarting || pendingOcrConfirm) return;
    if ($('scanner-video') !== video) return;
    if (video.currentTime <= t0 && track.readyState === 'live') await restartScanCamera();
  } catch (e) { /* khôi phục xem trước là best-effort — không được làm hỏng luồng quét */
  } finally { scanPreviewRestoring = false; }
}

function computeSharpnessScore(canvas) {
  try {
    const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx || !canvas.width || !canvas.height) return 0;
    const W = canvas.width;
    const H = canvas.height;
    const y0 = Math.floor(H * 0.30);
    const y1 = Math.floor(H * 0.70);
    const x0 = Math.floor(W * 0.05);
    const x1 = Math.floor(W * 0.95);
    const cw = Math.max(4, x1 - x0);
    const ch = Math.max(4, y1 - y0);
    const data = ctx.getImageData(x0, y0, cw, ch).data;
    let sum = 0;
    let cnt = 0;
    for (let y = 1; y < ch - 1; y += 2) {
      for (let x = 1; x < cw - 1; x += 2) {
        const i = (y * cw + x) * 4;
        const c = data[i];
        const rx = data[i + 4];
        const by = data[i + cw * 4];
        sum += Math.abs(c - rx) + Math.abs(c - by);
        cnt += 1;
      }
    }
    return cnt ? sum / cnt : 0;
  } catch (e) { return 0; }
}

async function captureSharpestFromVideo(video) {
  if (!video || !(video.videoWidth >= 960 && video.videoHeight >= 480)) return null;
  const probe = document.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d')) return null;
  let bestCanvas = null;
  let bestScore = -1;
  for (let i = 0; i < 3; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 55));
    if (!scannerState) return null;
    const cv = document.createElement('canvas');
    cv.width = video.videoWidth;
    cv.height = video.videoHeight;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0);
    const sc = computeSharpnessScore(cv);
    if (sc > bestScore) { bestScore = sc; bestCanvas = cv; }
  }
  return bestCanvas ? createImageBitmap(bestCanvas).catch(() => null) : null;
}

let scanCaptureBusy = false;
async function captureScanFrame() {
  if (!scannerState) return;
  /* v106: đang đọc dở mà bấm nữa thì phải có phản hồi rõ — trước đây bấm im
     re khiến Minh tưởng nút không có tác dụng */
  if (scanCaptureBusy) {
    setScanMsg('Đang đọc khung hình trước — chờ đọc xong rồi bấm chụp tiếp…');
    return;
  }
  /* Chụp lượt mới thì hủy xác nhận mã 4 số còn treo của lượt trước */
  clearOcrConfirm();
  hideScanFreeze();
  const video = $('scanner-video');
  const stream = video ? video.srcObject : null;
  const track = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
  if (!track || track.readyState === 'ended') {
    setScanMsg('Camera chưa sẵn sàng — chờ khung hình hiện rồi bấm chụp lại.', 'err');
    return;
  }
  scanCaptureBusy = true;
  const capBtn = $('btn-scan-capture');
  if (capBtn) capBtn.disabled = true;
  const viewMeta = getScanVideoViewMeta(video);
  try {
    setScanMsg('Đang chụp khung hình…');
    setScanProgress(12);
    /* Ưu tiên chọn khung nét nhất trực tiếp từ video HD (tránh takePhoto làm đơ/mờ) */
    let bmp = await captureSharpestFromVideo(video);
    if (!bmp && 'ImageCapture' in window) {
      try {
        const blob = await withTimeout(new ImageCapture(track).takePhoto(), 10000);
        bmp = await createImageBitmap(blob).catch(() => null);
      } catch (e) { bmp = null; }
      if (!bmp) {
        try { bmp = await withTimeout(new ImageCapture(track).grabFrame(), 10000); } catch (e) { bmp = null; }
      }
    }
    if (!bmp && video.videoWidth > 0) {
      const cv = document.createElement('canvas');
      cv.width = video.videoWidth;
      cv.height = video.videoHeight;
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0);
        bmp = await createImageBitmap(cv).catch(() => null);
      }
    }
    if (!bmp) {
      setScanMsg('Không chụp được khung hình — thử lại.', 'err');
      setScanProgress(null);
      beepErr();
      return;
    }
    showScanFreeze(bmp);
    let keepFreeze = false;
    try {
      /* Đang chờ xác nhận thì GIỮ hình đứng để KTV đối chiếu mã */
      keepFreeze = (await processScanBitmap(bmp, viewMeta)) === 'confirm';
    } finally {
      if (!keepFreeze) hideScanFreeze();
      if (bmp.close) bmp.close();
    }
  } catch (e) {
    setScanMsg('Không xử lý được khung hình này — thử chụp lại.', 'err');
    setScanProgress(null);
  } finally {
    scanCaptureBusy = false;
    if (capBtn) capBtn.disabled = false;
    /* v113: mọi đường thoát của lượt chụp (đọc được / đọc trượt / lỗi) đều
       phải hồi sinh hình trực tiếp — xem restoreScanPreview */
    restoreScanPreview();
  }
}

/* ---- v102: OCR đọc chữ in trên nhãn (Tesseract.js, chạy ngay trên máy) ----
   Thư viện + dữ liệu ngôn ngữ nằm trong thư mục ocr/ cạnh app, chỉ tải khi
   dùng lần đầu (worker giữ sống cho cả phiên mở app). Dữ liệu eng được SW
   phục vụ từ bản base64 đóng gói kèm (xem sw.js). */
let ocrWorkerPromise = null;

function loadOcrLib() {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) { resolve(); return; }
    const s = document.createElement('script');
    s.src = 'ocr/tesseract.min.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('ocr-lib'));
    document.head.appendChild(s);
  });
}

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    const p = (async () => {
      await loadOcrLib();
      const base = new URL('ocr/', window.location.href).href;
      const worker = await window.Tesseract.createWorker('eng', window.Tesseract.OEM.LSTM_ONLY, {
        workerPath: base + 'worker.min.js',
        corePath: base,
        langPath: base,
        gzip: true,
        cacheMethod: 'none',
        /* v108: KHÔNG bọc worker trong blob URL (mặc định của thư viện) —
           trên trình duyệt máy Minh, blob worker tải dữ liệu ngôn ngữ không
           qua được service worker, nhận trang 404 thay vì dữ liệu thật nên
           bộ đọc treo ở bước khởi tạo (v107 treo đủ 30s mới nhả). Worker
           trực tiếp cùng origin thì SW chặn đúng như ở trang chính. */
        workerBlobURL: false
      });
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-',
        tessedit_pageseg_mode: '6'
      });
      ocrWorkerInstance = worker;
      return worker;
    })();
    ocrWorkerPromise = p;
    p.catch(() => { if (ocrWorkerPromise === p) ocrWorkerPromise = null; });
  }
  return ocrWorkerPromise;
}

/* v107 (Minh báo 2026-11-19): trên trình duyệt của máy anh, bước OCR TREO
   luôn không bao giờ trả kết quả — nút chụp kẹt disabled, thoát app mới nhả.
   Mọi bước chờ OCR từ nay có giới hạn thời gian; quá hạn thì hủy worker để
   lần bấm sau tạo mới từ đầu, và nút chụp luôn được nhả. */
let ocrStepTimeoutMs = 30000;
let ocrWorkerInstance = null;
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('ocr-timeout')), ms))
  ]);
}
function resetOcrWorker() {
  ocrWorkerPromise = null;
  if (ocrWorkerInstance) {
    try { ocrWorkerInstance.terminate(); } catch (e) { /* bỏ qua */ }
    ocrWorkerInstance = null;
  }
}

/* v114: hình học vùng cắt của một lượt OCR (hàm thuần trên kích thước ảnh,
   tách riêng để kiểm thử được). Hai kiểu vùng:
   - mặc định: cắt giữa theo tỉ lệ crop ở cả hai chiều (v102–v113);
   - band: dải ngang giữa khớp dải ngắm trên màn hình chụp — x 4%–96%,
     y 38%–62% của ảnh chụp (xem .scan-band trong styles.css).
   Kích thước canvas ra: phóng theo targetW nhưng không quá maxScale
   (mặc định 2,5× như cũ; lượt dải cho phóng tới 4×). */
function ocrPassGeometry(bmpW, bmpH, o) {
  o = o || {};
  let sx, sy, cw, ch;
  if (o.band) {
    const pad = o.bandPad || 0;
    if (o.viewW > 0 && o.viewH > 0) {
      const mapped = mapBandToBitmap(bmpW, bmpH, o.viewW, o.viewH, {
        x: 0.03,
        y: Math.max(0.05, 0.38 - pad),
        w: 0.94,
        h: Math.min(0.90, 0.24 + 2 * pad),
      });
      sx = mapped.sx; sy = mapped.sy; cw = mapped.cw; ch = mapped.ch;
    } else {
      sx = Math.floor(bmpW * 0.04);
      cw = Math.floor(bmpW * 0.92);
      sy = Math.floor(bmpH * Math.max(0.05, 0.38 - pad));
      ch = Math.floor(bmpH * Math.min(0.90, 0.24 + 2 * pad));
    }
  } else {
    const frac = o.crop || 0.8;
    cw = Math.floor(bmpW * frac);
    ch = Math.floor(bmpH * frac);
    sx = Math.floor((bmpW - cw) / 2);
    sy = Math.floor((bmpH - ch) / 2);
  }
  if (cw < 40 || ch < 40) return null;
  let scale = (o.targetW || 2600) / cw;
  const maxScale = o.maxScale || 2.5;
  if (scale > maxScale) scale = maxScale;
  return {
    sx: sx, sy: sy, cw: cw, ch: ch,
    W: Math.max(1, Math.round(cw * scale)),
    H: Math.max(1, Math.round(ch * scale))
  };
}

function ocrEnhanceContrast(gray) {
  const n = gray.length;
  if (!n) return gray;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[gray[i]]++;
  const loCut = Math.floor(n * 0.02);
  const hiCut = Math.floor(n * 0.98);
  let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= loCut) { lo = v; break; }
  }
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= (n - hiCut)) { hi = v; break; }
  }
  const span = hi - lo;
  if (span < 24) return gray;
  const out = new Uint8Array(n);
  const k = 255 / span;
  for (let i = 0; i < n; i++) {
    const val = Math.round((gray[i] - lo) * k);
    out[i] = val < 0 ? 0 : (val > 255 ? 255 : val);
  }
  return out;
}

/* Ngưỡng Otsu toàn cục trên mảng xám (hàm thuần; trước đây nằm trong
   ocrCanvasFromBitmap, tách ra để kiểm thử và dùng lại) */
function ocrOtsuThreshold(gray) {
  const hist = new Float64Array(256);
  for (let j = 0; j < gray.length; j++) hist[gray[j]]++;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let thr = 127;
  const n = gray.length;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/* v114/v124: nhị phân hoá bằng ngưỡng thích ứng cục bộ — bán kính kẹp [8..28]
   để vừa khử lóa trên nhãn nhựa cong vừa nhanh trên ảnh độ phân giải cao. */
function ocrAdaptiveBinarize(gray, W, H) {
  const out = new Uint8Array(W * H);
  const iw = W + 1;
  const integral = new Float64Array(iw * (H + 1));
  for (let y = 0; y < H; y++) {
    let rowSum = 0;
    const sRow = y * W;
    const iRow = (y + 1) * iw;
    const iRowUp = y * iw;
    for (let x = 0; x < W; x++) {
      rowSum += gray[sRow + x];
      integral[iRow + x + 1] = integral[iRowUp + x + 1] + rowSum;
    }
  }
  const rad = Math.max(8, Math.min(28, Math.floor(Math.min(W, H) / 10)));
  const C = 10;
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - rad);
    const y1 = Math.min(H - 1, y + rad);
    const topRow = y0 * iw;
    const botRow = (y1 + 1) * iw;
    const rows = y1 - y0 + 1;
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(W - 1, x + rad);
      const sum = integral[botRow + x1 + 1] - integral[topRow + x1 + 1]
        - integral[botRow + x0] + integral[topRow + x0];
      const mean = sum / (rows * (x1 - x0 + 1));
      const j = y * W + x;
      out[j] = gray[j] < mean - C ? 0 : 255;
    }
  }
  return out;
}

/* Tiền xử lý ảnh cho OCR (tăng chất lượng nhận dạng): cắt vùng theo
   ocrPassGeometry, kéo dãn tương phản, chuyển xám rồi nhị phân hóa. */
function ocrCanvasFromBitmap(bmp, binarize, cropFrac, targetW, opts) {
  opts = opts || {};
  const g = ocrPassGeometry(bmp.width, bmp.height, {
    band: !!opts.band, bandPad: opts.bandPad || 0,
    viewW: opts.viewW || 0, viewH: opts.viewH || 0,
    crop: cropFrac, targetW: targetW, maxScale: opts.maxScale
  });
  if (!g) return null;
  const W = g.W;
  const H = g.H;
  const rot90 = opts.rotate === 90;
  const cv = document.createElement('canvas');
  cv.width = rot90 ? H : W;
  cv.height = rot90 ? W : H;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (rot90) {
    ctx.save();
    ctx.translate(H, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(bmp, g.sx, g.sy, g.cw, g.ch, 0, 0, W, H);
    ctx.restore();
  } else {
    ctx.drawImage(bmp, g.sx, g.sy, g.cw, g.ch, 0, 0, W, H);
  }
  const cW = cv.width;
  const cH = cv.height;
  const img = ctx.getImageData(0, 0, cW, cH);
  const d = img.data;
  const n = cW * cH;
  let gray = new Uint8Array(n);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    gray[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  }
  if (opts.contrast !== false) gray = ocrEnhanceContrast(gray);
  if (binarize && opts.adaptive) {
    const bin = ocrAdaptiveBinarize(gray, cW, cH);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      d[i] = bin[j]; d[i + 1] = bin[j]; d[i + 2] = bin[j];
    }
  } else if (binarize) {
    const thr = ocrOtsuThreshold(gray);
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const v = gray[j] > thr ? 255 : 0;
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
    }
  } else {
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      d[i] = gray[j]; d[i + 1] = gray[j]; d[i + 2] = gray[j];
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/* Rút mã hợp lệ từ văn bản OCR: thử từng token, rồi ghép 2 token kề nhau
   (OCR hay tách "B24" "0008458" hoặc "26111" "92995"). Ưu tiên dạng đặc
   trưng (mã hồ sơ, 10 số) trước; mã 4 số dễ trùng số khác trên nhãn
   (năm, số lượng...) nên chỉ chốt khi không tìm thấy dạng kia. */
/* Sửa lỗi OCR nhầm chữ↔số theo VỊ TRÍ trong các dạng mã hợp lệ (v109, Minh
   báo: mã có chữ bị đọc thành số linh tinh — B hay thành 8, S thành 5...).
   Chỉ áp dụng khi token đã gần đúng khuôn; mã sửa xong vẫn phải qua cổng
   định dạng nghiêm ngặt ở dưới nên không lọt mã bừa. */
const OCR_DIGIT_FIX = { O: '0', Q: '0', I: '1', L: '1', Z: '2', A: '4', S: '5', G: '6', B: '8' };
const OCR_LETTER_FIX = { '8': 'B', '5': 'S', '2': 'Z', '6': 'G', '0': 'O', '1': 'I' };
function repairOcrToken(tok) {
  const out = [];
  const m = /^([0-9A-Z])([0-9A-Z]{2})-([0-9A-Z]{7})$/.exec(tok);
  if (m) {
    const first = /[A-Z]/.test(m[1]) ? m[1] : OCR_LETTER_FIX[m[1]];
    if (first) {
      const mid = m[2].replace(/[A-Z]/g, (c) => OCR_DIGIT_FIX[c] || '');
      const tail = m[3].replace(/[A-Z]/g, (c) => OCR_DIGIT_FIX[c] || '');
      if (mid.length === 2 && tail.length === 7) out.push(first + mid + '-' + tail);
    }
  }
  /* v113: dạng 6-4 (261121-0581) — sửa chữ nhầm thành số ở cả hai vế,
     vd "261121-O581" -> "261121-0581" */
  const m64 = /^([0-9A-Z]{6})-([0-9A-Z]{4})$/.exec(tok);
  if (m64) {
    const head = m64[1].replace(/[A-Z]/g, (c) => OCR_DIGIT_FIX[c] || '');
    const tail = m64[2].replace(/[A-Z]/g, (c) => OCR_DIGIT_FIX[c] || '');
    if (head.length === 6 && tail.length === 4) out.push(head + '-' + tail);
  }
  if (/^[0-9A-Z]{10}$/.test(tok) || /^[0-9A-Z]{4}$/.test(tok)) {
    const fixed = tok.replace(/[A-Z]/g, (c) => OCR_DIGIT_FIX[c] || '');
    if (fixed.length === tok.length && /^\d+$/.test(fixed)) out.push(fixed);
  }
  return out;
}

/* Tách văn bản OCR theo từng dòng rồi mới lấy token và cặp token kề nhau
   (chỉ ghép các token cách nhau bằng khoảng trắng ngang trên cùng 1 dòng —
   tránh nối mã mẫu ở dòng trên với số/ngày/tuổi ở dòng dưới hoặc sau dấu '/') */
function ocrLineTokens(text) {
  const lines = String(text || '').toUpperCase().replace(/[\u2010-\u2015]/g, '-').split(/[\r\n]+/);
  const singles = [];
  const pairs = [];
  const tokRe = /[0-9A-Z]+(?:-[0-9A-Z]+)*/g;
  for (const rawLine of lines) {
    const line = rawLine.replace(/([0-9A-Z])\s+-\s+([0-9A-Z])/g, '$1-$2');
    const items = [];
    let m;
    tokRe.lastIndex = 0;
    while ((m = tokRe.exec(line)) !== null) {
      items.push({ t: m[0], start: m.index, end: m.index + m[0].length });
      singles.push(m[0]);
    }
    for (let i = 0; i + 1 < items.length; i++) {
      const a = items[i];
      const b = items[i + 1];
      if (/^[ \t]+$/.test(line.slice(a.end, b.start))) pairs.push({ a: a.t, b: b.t });
    }
  }
  return { singles, pairs };
}

function extractCodeFromOcrText(text) {
  const { singles, pairs } = ocrLineTokens(text);
  const tokens = singles;
  const all = singles.slice();
  const digitJoined = [];
  for (const { a, b } of pairs) {
    all.push(a + b);
    all.push(a + '-' + b);
    /* Nếu token trái đã là mã 10 số hoàn chỉnh và bên phải chỉ là số ngắn 1–2
       chữ số (vd tuổi/STT đứng cùng dòng "2611264734 35") thì KHÔNG coi
       ghép nối là một dãy số dài hơn để tránh lưới mảnh v110 nuốt mất mã đúng */
    if (/^\d+$/.test(a) && /^\d+$/.test(b) && !(a.length === 10 && b.length <= 2)) digitJoined.push(a + b);
  }
  for (const c of all) if (/^[A-Z]\d{2}-\d{7}$/.test(c)) return c;
  /* v110: mã toàn số là MẢNH của một dãy số dài hơn trong cùng ảnh thì không
     nhận — OCR tách "69704398" thành "6970 4398" là app nhận mẫu "6970" từ
     số lô trên tuýp kem Minh chụp thử. Mã đứng độc lập vẫn nhận bình thường. */
  const digitStrings = singles.filter((t) => /^\d+$/.test(t)).concat(digitJoined);
  const isFragment = (c) => digitStrings.some((d) => d.length > c.length && d.includes(c));
  /* v113: mã 6-4 chứa đủ 10 chữ số thông tin như mã 10 số — nhận thẳng
     (không qua xác nhận 1 chạm như mã 4 số trần) và giữ nguyên dấu gạch
     như in trên nhãn. Vẫn qua lưới mảnh: dãy số của nó là mảnh của một
     dãy số dài hơn trong cùng ảnh thì không nhận. */
  for (const c of all) if (/^\d{6}-\d{4}$/.test(c) && !isFragment(c.replace('-', ''))) return c;
  for (const c of all) if (/^\d{10}$/.test(c) && !isFragment(c)) return c;
  const repaired = [];
  for (const t of all) for (const r of repairOcrToken(t)) if (!repaired.includes(r)) repaired.push(r);
  for (const c of repaired) if (/^[A-Z]\d{2}-\d{7}$/.test(c)) return c;
  for (const c of repaired) if (/^\d{6}-\d{4}$/.test(c) && !isFragment(c.replace('-', ''))) return c;
  for (const c of repaired) if (/^\d{10}$/.test(c) && !isFragment(c)) return c;
  for (const c of all) if (/^\d{4}$/.test(c) && !isFragment(c)) return c;
  /* Mã 4 số: chỉ sửa trên token đơn, KHÔNG sửa trên token ghép — ghép chữ
     thường (vd "SO LA" -> "SOLA" -> "5014") sẽ đẻ mã ma */
  const repairedShort = [];
  for (const t of tokens) for (const r of repairOcrToken(t)) if (r.length === 4 && !repairedShort.includes(r)) repairedShort.push(r);
  for (const c of repairedShort) if (/^\d{4}$/.test(c) && !isFragment(c)) return c;
  return '';
}

/* v115 (Minh chọn 2026-11-21 sau khi thử ống nhỏ mã BN20027-03): trích
   ỨNG VIÊN MÃ LẠ từ văn bản OCR — chuỗi GIỐNG mã mẫu nhưng không khớp
   cổng định dạng nên KHÔNG BAO GIỜ được tự nhận; chỉ để đem hỏi KTV qua
   hàng xác nhận (mắt người đối chiếu với nhãn thật rồi mới nhận). Chạy
   trên cùng bể token như extractCodeFromOcrText (token đơn + token ghép
   nối 2 token kề). Điều kiện chung: dài 5–16 ký tự, chỉ [0-9A-Z-] (do
   cách tách token), ít nhất 5 chữ số, không gạch ngang ở hai đầu, tối đa
   1 gạch ngang, không phải mã đúng cổng. Phân hạng:
   T1) có gạch ngang + có chữ cái + vế phải có chữ số + chữ số chiếm
       ≥45% độ dài — điều kiện có chữ cái loại dãy ngày tháng/hạn dùng
       toàn số (2027-11), tỉ lệ số loại các ghép chữ rác loãng số
       (BUFFER-BN20027);
   T2) dãy toàn số dài 5–9 hoặc 11–16 (4 và 10 số đã có đường riêng).
   Ứng viên mà dãy chữ số của nó là MẢNH của một dãy số dài hơn trong
   cùng văn bản thì loại (tinh thần lưới mảnh v110; dạng có gạch kiểm
   trên dãy chữ số đã bỏ mọi ký tự khác). Phép ghép nối token cũng không
   được "rửa" một token ngày tháng toàn số thành ứng viên bằng cách
   dính thêm chữ của token kề (EXP + 2027-11 không thành ứng viên). Xếp hạng chọn MỘT ứng viên tốt
   nhất: T1 trước T2; cùng hạng thì token đơn trước token ghép (token
   ghép dễ dính chữ rác của token kề), nhiều chữ số hơn trước, ngắn hơn
   trước. Mã lạ đem hỏi NGUYÊN VĂN như đã đọc (vd "8N20027-03" giữ
   nguyên số 8) — KHÔNG sửa chữ↔số như đường mã đúng cổng, vì người đối
   chiếu bằng mắt sẽ tự thấy chỗ đọc nhầm. */
function extractCandidateFromOcrText(text) {
  const { singles, pairs } = ocrLineTokens(text);
  const joined = [];
  const digitJoined = [];
  for (const { a, b } of pairs) {
    /* srcH: token nguồn mang dấu gạch trong phép ghép nối tiếp — nếu nó
       toàn số (kiểu ngày tháng 2027-11) thì phép ghép không được "rửa"
       nó thành ứng viên bằng cách dính thêm chữ của token kề (EXP +
       2027-11 → EXP2027-11); phép ghép chèn gạch thì gạch là của phép
       ghép, không phải của token nguồn. hyph: phép ghép chèn gạch chỉ
       đáng xét khi token trái CÓ chữ số (ghép lại mã bị OCR tách ở dấu
       gạch, vd BN20027 + 03) — token trái là chữ thuần thì phép ghép
       chỉ dán một từ trên nhãn vào một dãy số (MAU + 1234567), ứng viên
       đúng phải là chính dãy số đó ở hạng T2. */
    const skipShortAfter10 = /^\d{10}$/.test(a) && /^\d{1,2}$/.test(b);
    if (!skipShortAfter10) {
      joined.push({ t: a + b, srcH: a.includes('-') ? a : (b.includes('-') ? b : ''), hyph: false });
      if (/^\d+$/.test(a) && /^\d+$/.test(b)) digitJoined.push(a + b);
    }
    joined.push({ t: a + '-' + b, srcH: '', hyph: !/\d/.test(a) });
  }
  const digitStrings = singles.filter((t) => /^\d+$/.test(t)).concat(digitJoined);
  const digitsOf = (s) => s.replace(/\D/g, '');
  const isFragment = (c) => {
    const dc = digitsOf(c);
    return digitStrings.some((d) => d.length > dc.length && d.includes(dc));
  };
  const shapeOk = (c) => {
    if (c.length < 5 || c.length > 16) return false;
    if (c[0] === '-' || c[c.length - 1] === '-') return false;
    if ((c.match(/-/g) || []).length > 1) return false;
    if (digitsOf(c).length < 5) return false;
    if (isAllowedScanCode(c)) return false;
    return true;
  };
  const tierOf = (c) => {
    if (c.includes('-')) {
      if (!/[A-Z]/.test(c)) return 0;
      if (!/\d/.test(c.split('-')[1])) return 0;
      if (digitsOf(c).length / c.length < 0.45) return 0;
      return 1;
    }
    return /^\d+$/.test(c) ? 2 : 0;
  };
  let best = null;
  const consider = (c, fromJoin) => {
    if (!shapeOk(c)) return;
    const tier = tierOf(c);
    if (!tier) return;
    if (isFragment(c)) return;
    const cand = { c: c, tier: tier, join: fromJoin ? 1 : 0, digits: digitsOf(c).length };
    if (!best
      || cand.tier < best.tier
      || (cand.tier === best.tier && cand.join < best.join)
      || (cand.tier === best.tier && cand.join === best.join && cand.digits > best.digits)
      || (cand.tier === best.tier && cand.join === best.join && cand.digits === best.digits && cand.c.length < best.c.length)) {
      best = cand;
    }
  };
  for (const c of singles) consider(c, false);
  for (const j of joined) {
    if (j.srcH && !/[A-Z]/.test(j.srcH)) continue; /* không rửa ngày tháng toàn số qua phép ghép */
    if (j.hyph) continue; /* ghép chèn gạch mà token trái không có số: dán từ vào số, không phải mã bị tách */
    consider(j.t, true);
  }
  return best ? best.c : '';
}

async function ocrReadCodeFromBitmap(bmp, viewMeta) {
  let candidate = '';
  const vw = viewMeta && viewMeta.viewW ? viewMeta.viewW : 0;
  const vh = viewMeta && viewMeta.viewH ? viewMeta.viewH : 0;
  try {
    const worker = await withTimeout(getOcrWorker(), ocrStepTimeoutMs);
    /* v124: tối ưu 4 lượt đọc theo dải ngắm chính xác + PSM 7 (1 dòng),
       kéo dãn tương phản và ngưỡng thích ứng bán kính gọn. */
    const passes = [
      { binarize: true, adaptive: true, band: true, viewW: vw, viewH: vh, targetW: 1500, maxScale: 3, psm: '7', progress: 80 },
      { binarize: true, band: true, bandPad: 0.06, viewW: vw, viewH: vh, targetW: 1800, maxScale: 3.5, psm: '6', progress: 86 },
      { binarize: true, adaptive: true, crop: 0.60, targetW: 1800, maxScale: 2.5, psm: '6', progress: 92 },
      { binarize: false, crop: 0.80, targetW: 1800, maxScale: 2.5, psm: '11', progress: 97 },
    ];
    for (let pi = 0; pi < passes.length; pi++) {
      const p = passes[pi];
      const cv = ocrCanvasFromBitmap(bmp, p.binarize, p.crop, p.targetW, p);
      if (!cv) continue;
      await withTimeout(worker.setParameters({ tessedit_pageseg_mode: p.psm }), ocrStepTimeoutMs);
      setScanProgress(p.progress);
      const r = await withTimeout(worker.recognize(cv), ocrStepTimeoutMs);
      const text = r && r.data && r.data.text;
      const conf = (r && r.data && typeof r.data.confidence === 'number') ? r.data.confidence : undefined;
      const code = extractCodeFromOcrText(text);
      if (code) {
        withTimeout(worker.setParameters({ tessedit_pageseg_mode: '6' }), 3000).catch(() => {});
        return { code: code, candidate: '', confidence: conf };
      }
      if (!candidate) candidate = extractCandidateFromOcrText(text);
    }
    withTimeout(worker.setParameters({ tessedit_pageseg_mode: '6' }), 3000).catch(() => {});
    return { code: '', candidate: candidate, confidence: undefined };
  } catch (e) {
    if (e && e.message === 'ocr-timeout') resetOcrWorker();
    return { code: '', candidate: candidate, confidence: undefined };
  }
}

let scanTorchOn = false;
let scanZoomVal = 1;
let scanZoomSteps = [1];

function setupScanCameraControls(track) {
  scanTorchOn = false;
  scanZoomVal = 1;
  scanZoomSteps = [1];
  const torchBtn = $('btn-scan-torch');
  const zoomBtn = $('btn-scan-zoom');
  if (torchBtn) { torchBtn.classList.add('hidden'); torchBtn.classList.remove('on'); }
  if (zoomBtn) { zoomBtn.classList.add('hidden'); zoomBtn.textContent = '1×'; }
  if (!track || typeof track.getCapabilities !== 'function') return;
  try {
    const caps = track.getCapabilities() || {};
    if (Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') >= 0 && typeof track.applyConstraints === 'function') {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    if (torchBtn && caps.torch) torchBtn.classList.remove('hidden');
    if (zoomBtn && caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max > (caps.zoom.min || 1)) {
      const steps = [1];
      if (caps.zoom.max >= 1.4) steps.push(Math.min(1.5, caps.zoom.max));
      if (caps.zoom.max >= 1.9) steps.push(Math.min(2, caps.zoom.max));
      if (steps.length > 1) {
        scanZoomSteps = steps;
        zoomBtn.classList.remove('hidden');
      }
    }
  } catch (e) { /* thiết bị không hỗ trợ capabilities */ }
}

async function toggleScanTorch() {
  const track = scanStream && scanStream.getVideoTracks ? scanStream.getVideoTracks()[0] : null;
  if (!track || typeof track.applyConstraints !== 'function') return;
  scanTorchOn = !scanTorchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: scanTorchOn }] });
    if ($('btn-scan-torch')) $('btn-scan-torch').classList.toggle('on', scanTorchOn);
  } catch (e) {
    scanTorchOn = false;
    if ($('btn-scan-torch')) $('btn-scan-torch').classList.remove('on');
    toast('Thiết bị không bật được đèn pin');
  }
}

async function cycleScanZoom() {
  const track = scanStream && scanStream.getVideoTracks ? scanStream.getVideoTracks()[0] : null;
  if (!track || typeof track.applyConstraints !== 'function' || scanZoomSteps.length < 2) return;
  const idx = scanZoomSteps.indexOf(scanZoomVal);
  const next = scanZoomSteps[(idx + 1) % scanZoomSteps.length];
  try {
    await track.applyConstraints({ advanced: [{ zoom: next }] });
    scanZoomVal = next;
    if ($('btn-scan-zoom')) $('btn-scan-zoom').textContent = (Number.isInteger(next) ? next : next.toFixed(1)) + '×';
  } catch (e) { toast('Không chỉnh được mức phóng'); }
}

/* v97: dừng hẳn luồng camera quét — xóa cả srcObject để khung hình chết
   (khung cuối đứng yên) không còn hiển thị trên màn hình quét */
function stopScanCamera() {
  if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
  if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; }
  const v = $('scanner-video');
  if (v) { try { v.pause(); } catch (e) { /* bỏ qua */ } v.srcObject = null; }
  scanTorchOn = false;
  scanZoomVal = 1;
  if ($('btn-scan-torch')) { $('btn-scan-torch').classList.add('hidden'); $('btn-scan-torch').classList.remove('on'); }
  if ($('btn-scan-zoom')) { $('btn-scan-zoom').classList.add('hidden'); $('btn-scan-zoom').textContent = '1×'; }
}

/* v97 (lỗi Minh báo 16/11): chụp ảnh đọc mã xong, quay lại quét tiếp thì camera
   đứng yên ở hình ID cũ — khi app camera của máy mở lên, hệ điều hành cắt luồng
   camera trực tiếp của app mà không ai mở lại; vòng đọc mã chạy trên khung hình
   chết còn có thể nhận trùng mã cũ. Hàm này mở lại luồng mới (thử lại 1 lần sau
   800ms nếu máy chưa nhả camera), giữ nguyên dòng thông báo đang hiện
   (vd "Đã nhận mẫu...") để KTV không mất ngữ cảnh. */
let scanRestarting = false;
async function restartScanCamera() {
  if (!scannerState || scanRestarting || nativeScanActive) return;
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  scanRestarting = true;
  const msgEl = $('scanner-msg');
  const msgText = msgEl ? msgEl.textContent : '';
  const msgCls = msgEl ? msgEl.className : '';
  try {
    stopScanCamera();
    await startCamera();
    if (scannerState && !scanStream) {
      await new Promise((r) => setTimeout(r, 800));
      if (scannerState && !scanStream) { stopScanCamera(); await startCamera(); }
    }
  } finally {
    scanRestarting = false;
    if (scannerState && msgEl && msgText) { msgEl.textContent = msgText; msgEl.className = msgCls; }
  }
}

/* v102: xin luồng camera độ phân giải cao (tới 1920×1080) để bắn mã nét hơn,
   tăng tỉ lệ đọc trúng; máy/webcam không đáp ứng thì lùi về mặc định như trước */
async function openScanStream() {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (e) {
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  }
}

async function startCamera() {
  if (nativeScanActive) return;
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('scan-frame').classList.add('hidden');
    if (scannerState && scannerState.find) {
      setScanMsg('Thiết bị/trình duyệt này không hỗ trợ quét bằng camera — nhập ID mẫu vào ô dưới rồi bấm "Nhận mẫu" để tìm.', 'err');
    } else if (scannerState && scannerState.single) {
      setScanMsg('Thiết bị/trình duyệt này không hỗ trợ quét bằng camera — nhập ID mẫu vào ô dưới rồi bấm "Nhận mẫu".', 'err');
    } else {
      setScanMsg('Thiết bị/trình duyệt này không hỗ trợ quét bằng camera. Hãy mở app bằng Chrome trên điện thoại để bắn mã liên tục.', 'err');
    }
    return;
  }
  try {
    const stream = await openScanStream();
    if (!scannerState) { stream.getTracks().forEach((t) => t.stop()); return; }
    scanStream = stream;
    const video = $('scanner-video');
    video.srcObject = scanStream;
    await video.play();
    if (!scannerState) return;
    const initTrack = scanStream.getVideoTracks ? scanStream.getVideoTracks()[0] : null;
    setupScanCameraControls(initTrack);
    $('scan-frame').classList.remove('hidden');
    setScanMsg(scannerState.single ? 'Đưa mã vào khung hình...' : 'Đang quét liên tục — đưa từng mã vào khung hình, bấm "Dừng quét" khi xong...');
    let detector;
    try { detector = new BarcodeDetector({ formats: activeBarcodeFormats() }); }
    catch (e) { detector = new BarcodeDetector(); }
    const consensus = createScanConsensus();
    let detectBusy = false;
    scanTimer = setInterval(async () => {
      if (detectBusy) return;
      detectBusy = true;
      try {
        if (!scannerState || scanCaptureBusy || pendingOcrConfirm || scanRestarting || nativeScanActive) return;
        /* v97: luồng bị hệ điều hành cắt (mở app camera chụp ảnh, cuộc gọi đến...)
           thì track về 'ended' và hình đứng yên ở khung cuối — tự mở lại camera,
           không đọc mã trên khung hình chết (tránh nhận trùng mã cũ) */
        const vt = scanStream && scanStream.getVideoTracks ? scanStream.getVideoTracks()[0] : null;
        if (scanStream && (!vt || vt.readyState === 'ended')) { restartScanCamera(); return; }
        const codes = await detector.detect(video);
        if (!scannerState || scanCaptureBusy || pendingOcrConfirm || scanRestarting || nativeScanActive) return;
        const vidW = video.videoWidth || 0;
        const vidH = video.videoHeight || 0;
        const picked = (codes || []).find((c) => c && c.rawValue && isBarcodeInScanRoi(c.boundingBox, vidW, vidH, c.format));
        if (!picked) { consensus.reset(); return; }
        const code = String(picked.rawValue);
        const fmt = picked.format ? String(picked.format) : '';
        if (!consensus.push(code, fmt, Date.now())) return;
        const now = Date.now();
        /* Chống nhận lặp cùng 1 mã đang đứng trước camera: bỏ qua nếu trùng mã trước trong 3 giây */
        if (code === scannerState.lastCode && now - scannerState.lastAt < 3000) return;
        scannerState.lastCode = code;
        scannerState.lastAt = now;
        acceptScanCode(code, { recognized: true, fromCamera: true, format: fmt });
      } catch (e) { /* bỏ qua khung hình lỗi */ }
      finally { detectBusy = false; }
    }, 140);
  } catch (e) {
    $('scan-frame').classList.add('hidden');
    if (scannerState && scannerState.single) {
      setScanMsg('Không mở được camera (' + e.name + '). Nhập ID mẫu vào ô dưới rồi bấm "Nhận mẫu".', 'err');
    } else {
      setScanMsg('Không mở được camera (' + e.name + '). Hãy kiểm tra quyền camera của trình duyệt rồi mở lại màn hình quét.', 'err');
    }
  }
}

/* ---- Máy quét mã vạch cầm tay (F13) ----
   Máy quét USB/Bluetooth hoạt động như bàn phím: gõ mã rất nhanh (<60ms/ký tự)
   rồi kết thúc bằng Enter. Khi màn hình quét đang mở, chuỗi gõ nhanh + Enter
   được nhận thành mã như camera bắn. Người gõ tay chậm sẽ không khớp mẫu này. */
let wedgeBuf = '';
let wedgeLastAt = 0;

function wedgeKey(key, nowMs) {
  if (!scannerState) return false;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  if (key === 'Enter') {
    const code = wedgeBuf;
    const fresh = now - wedgeLastAt <= 500;
    wedgeBuf = '';
    if (code.length >= 3 && fresh) { acceptScanCode(code); return true; }
    return false;
  }
  if (!key || key.length !== 1) { if (key !== 'Shift') wedgeBuf = ''; return false; }
  if (now - wedgeLastAt > 60) wedgeBuf = '';
  wedgeBuf += key;
  wedgeLastAt = now;
  return false;
}

function initWedgeListener() {
  document.addEventListener('keydown', (e) => {
    if (!scannerState) return;
    const t = e.target;
    if (t && (t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (t && t.tagName === 'INPUT' && t.id !== 'scanner-input') return;
    if (e.key === 'Enter' && wedgeKey(e.key, Date.now())) { e.preventDefault(); return; }
    wedgeKey(e.key, Date.now());
  });
}

function closeScanner() {
  const added = scannerState ? scannerState.count : 0;
  const wasTray = !!(scannerState && scannerState.tray);
  nativeScanMinimized = false;
  nativePausedForList = false;
  if (nativeScanActive) {
    nativeScanActive = false;
    try { if (window.LabScannerNative && typeof window.LabScannerNative.close === 'function') window.LabScannerNative.close(); }
    catch (e) { /* bỏ qua */ }
  }
  clearOcrConfirm();
  closeSessionList({ skipResume: true });
  hideScanFreeze();
  setScanProgress(null);
  $('scanner-modal').classList.add('hidden');
  document.body.classList.remove('on-scanner-view');
  stopScanCamera();
  scannerState = null;
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.syncFabVisibility();
  if (wasTray) {
    /* F33: đóng phiên quét cắm mẫu thì ở lại màn hình khay, không nhảy sang
       tab Quản lý như phiên tiếp nhận (F25) */
    if (added > 0) toast('Đã cắm ' + added + ' mẫu vào khay trong phiên quét');
    renderTrayDetail();
    return;
  }
  if (added > 0) {
    toast('Đã nhận ' + added + ' mẫu trong phiên quét');
    /* Nhận mẫu mới xong (F25, theo yêu cầu của Minh 2026-11-06): chuyển sang
       tab Quản lý, khung Chưa kết quả để xử lý tiếp hàng chờ — bất kể phiên
       quét được mở từ tab Hôm nay hay từ nút + (trước đây quét từ tab Hôm nay
       thì ở lại tab Hôm nay). */
    managePanel = 'noresult';
    renderToday();
    switchView('manage');
  }
}

/* ================= Danh sách KTV + KTV trực (v27) =================
   App không có tài khoản: nhiều KTV dùng chung máy theo ca. Một "KTV trực"
   (người đang thao tác) được chọn 1 lần, nhớ giữa các phiên; mọi thao tác
   nhận mẫu / lưu kết quả / phát hành đều đóng dấu tên người đó lên bản ghi. */
const STAFF_KEY = 'labentry.staff.v1';
const OPERATOR_KEY = 'labentry.operator.v1';
const ADMIN_PIN_KEY = 'labentry.adminpin.v1';
let staffList = [];
let currentOperator = '';
let adminPin = null;
let pinFailCount = 0;
let pinLockedUntil = 0;

function normalizeStaffEntry(x) {
  if (typeof x === 'string' && x.trim()) return { name: x.trim(), salt: '', pinHash: null, sig: '' };
  if (x && typeof x.name === 'string' && x.name.trim()) {
    return {
      name: x.name.trim(),
      salt: typeof x.salt === 'string' ? x.salt : '',
      pinHash: typeof x.pinHash === 'string' && x.pinHash ? x.pinHash : null,
      /* Ảnh chữ ký (F34): data URL PNG đã thu nhỏ; file cũ không có -> '' */
      sig: (typeof x.sig === 'string' && x.sig.indexOf('data:image/') === 0 && x.sig.length <= 300000) ? x.sig : '',
    };
  }
  return null;
}
function normalizeAdminPinObj(x) {
  if (!x || typeof x !== 'object') return null;
  const pinHash = typeof x.pinHash === 'string' && x.pinHash ? x.pinHash : null;
  if (!pinHash) return null;
  return { salt: typeof x.salt === 'string' ? x.salt : '', pinHash };
}

function loadStaff() {
  try {
    const list = JSON.parse(localStorage.getItem(STAFF_KEY) || '[]');
    staffList = (Array.isArray(list) ? list : []).map(normalizeStaffEntry).filter(Boolean);
  } catch (e) { staffList = []; }
  try { currentOperator = localStorage.getItem(OPERATOR_KEY) || ''; } catch (e) { currentOperator = ''; }
}
function loadAdminPin() {
  try { adminPin = normalizeAdminPinObj(JSON.parse(localStorage.getItem(ADMIN_PIN_KEY) || 'null')); }
  catch (e) { adminPin = null; }
}
function persistAdminPin() {
  if (adminPin) safeStorageSet(ADMIN_PIN_KEY, JSON.stringify(adminPin));
  else { try { localStorage.removeItem(ADMIN_PIN_KEY); } catch (e) { /* bỏ qua */ } }
  if (labSync && !applyingRemoteAdminPin) labSync.notifyAdminPin(adminPin);
  renderAdminPinUi();
  populateLockApprovers();
}
function persistStaff() {
  safeStorageSet(STAFF_KEY, JSON.stringify(staffList));
  if (labSync && !applyingRemoteStaff) labSync.notifyStaff(staffList); /* v87: KTV (tên, PIN băm, chữ ký) dùng chung */
}
function persistOperator() { safeStorageSet(OPERATOR_KEY, currentOperator); }

function staffNames() { return staffList.map((x) => x.name); }
function findStaff(name) { return staffList.find((x) => x.name === name) || null; }

function staffOptionsHTML(extraValues) {
  const names = staffNames();
  (extraValues || []).forEach((n) => { if (n && !names.includes(n)) names.push(n); });
  return '<option value="">(chưa chọn)</option>' +
    names.map((n) => '<option value="' + esc(n) + '">' + esc(n) + '</option>').join('');
}

function renderOperatorControls() {
  ['operator-select', 'scanner-operator-select', 'lock-operator-select'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = staffOptionsHTML([currentOperator]);
    el.value = currentOperator;
  });
  updateOpAvatar();
  updateLockOverlay();
}

function populateLockApprovers() {
  const sel = $('lock-approver-select');
  if (!sel) return;
  const opts = [];
  if (adminPin && adminPin.pinHash) {
    opts.push('<option value="__ADMIN__">Mã Quản trị phòng</option>');
  }
  staffList.forEach((st) => {
    if (st.pinHash) opts.push('<option value="staff:' + esc(st.name) + '">KTV: ' + esc(st.name) + '</option>');
  });
  sel.innerHTML = opts.length ? opts.join('') : '<option value="">(chưa có PIN xác nhận)</option>';
}

function showLockCreateError(msg) {
  const el = $('lock-create-error');
  if (!el) return;
  if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function openLockCreateBox() {
  const loginBox = $('lock-login-box');
  const createBox = $('lock-create-box');
  if (!loginBox || !createBox) return;
  loginBox.classList.add('hidden');
  createBox.classList.remove('hidden');
  if ($('lock-new-name')) $('lock-new-name').value = '';
  if ($('lock-new-pin')) $('lock-new-pin').value = '';
  if ($('lock-new-pin2')) $('lock-new-pin2').value = '';
  if ($('lock-approver-pin')) $('lock-approver-pin').value = '';
  showLockCreateError('');
  const needApproval = staffList.length > 0;
  const apBox = $('lock-approver-box');
  if (apBox) apBox.classList.toggle('hidden', !needApproval);
  if (needApproval) populateLockApprovers();
  setTimeout(() => { try { $('lock-new-name').focus(); } catch (e) { /* bỏ qua */ } }, 40);
}

function closeLockCreateBox() {
  const loginBox = $('lock-login-box');
  const createBox = $('lock-create-box');
  if (loginBox) loginBox.classList.remove('hidden');
  if (createBox) createBox.classList.add('hidden');
  showLockCreateError('');
}

async function submitLockCreate() {
  const needApproval = staffList.length > 0;
  if (needApproval && Date.now() < pinLockedUntil) {
    const sec = Math.ceil((pinLockedUntil - Date.now()) / 1000);
    showLockCreateError('Nhập sai PIN quá nhiều lần — thử lại sau ' + sec + ' giây.');
    return;
  }
  const name = ($('lock-new-name') ? $('lock-new-name').value : '').trim().replace(/\s+/g, ' ');
  if (!name) { showLockCreateError('Chưa nhập họ tên KTV mới'); return; }
  if (staffList.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
    showLockCreateError('Tên KTV này đã có trong danh sách');
    return;
  }
  const pin = $('lock-new-pin') ? $('lock-new-pin').value : '';
  const pin2 = $('lock-new-pin2') ? $('lock-new-pin2').value : '';
  if (pin.length !== 6) { showLockCreateError('PIN phải đúng 6 ký tự'); return; }
  if (pin !== pin2) { showLockCreateError('Hai lần nhập PIN chưa khớp nhau'); return; }

  let approverDesc = '';
  if (needApproval) {
    const approver = $('lock-approver-select') ? $('lock-approver-select').value : '';
    const apPin = $('lock-approver-pin') ? $('lock-approver-pin').value : '';
    if (!approver) {
      showLockCreateError('Chưa có KTV nào đặt PIN hoặc mã Quản trị — hãy đăng nhập trước để thiết lập.');
      return;
    }
    if (apPin.length !== 6) {
      showLockCreateError('Nhập đủ 6 ký tự PIN của người xác nhận');
      return;
    }
    let ok = false;
    if (approver === '__ADMIN__') {
      ok = await verifyAdminPin(apPin);
      approverDesc = 'Quản trị phòng';
    } else if (approver.indexOf('staff:') === 0) {
      const apName = approver.slice(6);
      ok = await verifyStaffPin(apName, apPin);
      approverDesc = apName;
    }
    if (!ok) {
      pinFailCount += 1;
      if ($('lock-approver-pin')) $('lock-approver-pin').value = '';
      if (pinFailCount >= 5) {
        pinLockedUntil = Date.now() + 15000;
        pinFailCount = 0;
        showLockCreateError('PIN xác nhận sai quá 5 lần — tạm khóa 15 giây.');
      } else {
        showLockCreateError('PIN xác nhận chưa đúng — không thể tạo KTV mới.');
      }
      return;
    }
    pinFailCount = 0;
    pinLockedUntil = 0;
  }

  const salt = newSalt();
  const pinHash = await hashPin(pin, salt);
  staffList.push({ name, salt, pinHash, sig: '' });
  persistStaff();
  closeLockCreateBox();
  setOperator(name);
  audit('staff-add', 'Tạo KTV trên màn hình khóa: ' + name + (approverDesc ? ' (xác thực bởi ' + approverDesc + ')' : ' (KTV đầu tiên)'), null);
  audit('operator', 'Đổi người trực: (chưa chọn) → ' + name, null);
  toast('Đã tạo và đăng nhập KTV ' + name);
}

/* v103/v123: chưa đăng nhập KTV trực thì KHÓA XEM — hỗ trợ tạo KTV mới ngay trên
   màn hình khóa theo Mức an toàn (0 KTV tạo tự do; >=1 KTV cần PIN xác thực). */
function updateLockOverlay() {
  const ov = $('lock-overlay');
  if (!ov) return;
  const locked = !currentOperator;
  ov.classList.toggle('hidden', !locked);
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onLockChange(locked);
  if (!locked) { closeLockCreateBox(); return; }
  const empty = staffList.length === 0;
  const sel = $('lock-operator-select');
  const lbl = $('lock-operator-label');
  if (sel) sel.classList.toggle('hidden', empty);
  if (lbl) lbl.classList.toggle('hidden', empty);
  const createBtn = $('lock-create-btn');
  if (createBtn) createBtn.textContent = empty ? 'Tạo KTV đầu tiên' : '+ Tạo KTV mới';
  const txt = $('lock-text');
  if (txt) {
    txt.textContent = empty
      ? 'Chưa có KTV nào trong danh sách — hãy tạo KTV đầu tiên hoặc kết nối máy chủ LAN.'
      : 'Chọn KTV trực và nhập PIN để xem kết quả xét nghiệm.';
  }
  populateLockApprovers();
}

function setOperator(name) {
  currentOperator = name || '';
  persistOperator();
  renderOperatorControls();
  syncNativeAlarms();
  if (typeof applyTheme === 'function') applyTheme();
}

/* Điền một ô chọn KTV trong form nhập: danh sách + giá trị hiện tại + người trực */
function fillStaffSelect(el, value) {
  if (!el) return;
  el.innerHTML = staffOptionsHTML([value, currentOperator]);
  el.value = value || '';
}

/* Sửa nội dung kết quả trong form -> KTV thực hiện tự chuyển sang người trực
   đang sửa (đúng yêu cầu của Minh); người dùng vẫn đổi tay lại trong form được */
function noteResultEdited() {
  const sel = $('input-performer');
  if (sel && currentOperator) sel.value = currentOperator;
}

function sanitizeStaffList(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach((x) => {
    const e = normalizeStaffEntry(x);
    if (e && !out.some((y) => y.name.toLowerCase() === e.name.toLowerCase())) out.push(e);
  });
  return out;
}

/* ---------- Mã PIN của KTV (v32) ----------
   PIN dài đúng 6 ký tự (chữ/số/ký hiệu). App KHÔNG lưu PIN gốc ở bất cứ đâu —
   chỉ lưu băm SHA-256 kèm muối riêng từng KTV (không có khóa giải mã, không
   đọc ngược được). File sao lưu vì thế chỉ mang theo băm: mở file ra cũng
   không thấy PIN, mà mang sang máy khác vẫn gõ PIN cũ để dùng tiếp. */
function newSalt() {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return a[0].toString(36) + a[1].toString(36);
}

async function hashPin(pin, salt) {
  const text = (salt || '') + ':' + pin;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) { /* rơi xuống SHA-256 thuần JS bên dưới */ }
  /* v87: trang mở bằng http://<IP máy chủ LAN> không có crypto.subtle -> dùng SHA-256 thuần JS,
     cho kết quả GIỐNG HỆT, nên PIN tạo ở máy này vẫn kiểm tra đúng ở mọi máy khác. */
  return LabStore.sha256Hex(text);
}

/* Băm dự phòng KIỂU CŨ (≤ v86, 16 ký tự hex, không phải SHA-256) — chỉ còn để kiểm tra PIN đã lưu
   từ môi trường không có crypto.subtle trước v87. */
function legacyFallbackHash(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

async function verifyStaffPin(name, pin) {
  const st = findStaff(name);
  if (!st || !st.pinHash) return false;
  if ((await hashPin(pin, st.salt)) === st.pinHash) return true;
  return st.pinHash.length === 16 && legacyFallbackHash((st.salt || '') + ':' + pin) === st.pinHash;
}

async function verifyAdminPin(pin) {
  if (!adminPin || !adminPin.pinHash) return false;
  if ((await hashPin(pin, adminPin.salt)) === adminPin.pinHash) return true;
  return adminPin.pinHash.length === 16 && legacyFallbackHash((adminPin.salt || '') + ':' + pin) === adminPin.pinHash;
}

let pinSession = null; /* { mode: 'verify' | 'set' | 'admin-verify' | 'admin-set', name, resolve } */

function pinPrompt(mode, name) {
  return new Promise((resolve) => {
    pinSession = { mode, name, resolve };
    if (mode === 'admin-set') {
      $('pin-title').textContent = 'Đặt mã Quản trị phòng';
      $('pin-desc').textContent = 'Tạo mã PIN 6 ký tự cho Quản trị phòng (dùng để đặt lại PIN KTV quên mật khẩu, xóa KTV cũ hoặc xác thực tạo KTV mới).';
    } else if (mode === 'admin-verify') {
      $('pin-title').textContent = 'Xác thực Quản trị phòng';
      $('pin-desc').textContent = 'Nhập mã Quản trị phòng (6 ký tự) để tiếp tục.';
    } else if (mode === 'set') {
      $('pin-title').textContent = 'Tạo mã PIN';
      $('pin-desc').textContent = 'Tạo PIN 6 ký tự cho KTV ' + name + '. Từ nay, đổi sang tên này làm KTV trực phải nhập đúng PIN này.';
    } else {
      $('pin-title').textContent = 'Nhập mã PIN';
      $('pin-desc').textContent = 'Nhập PIN 6 ký tự của KTV ' + name + ' để tiếp tục.';
    }
    $('pin-input').value = '';
    $('pin-input2').value = '';
    $('pin-input2').classList.toggle('hidden', mode !== 'set' && mode !== 'admin-set');
    $('pin-error').classList.add('hidden');
    $('pin-modal').classList.remove('hidden');
    setTimeout(() => { try { $('pin-input').focus(); } catch (e) { /* bỏ qua */ } }, 60);
  });
}

function closePinModal(value) {
  if (!pinSession) return;
  const resolve = pinSession.resolve;
  pinSession = null;
  $('pin-modal').classList.add('hidden');
  resolve(value);
}

async function submitPinModal() {
  if (!pinSession) return;
  const { mode, name } = pinSession;
  const err = (m) => { const e = $('pin-error'); e.textContent = m; e.classList.remove('hidden'); };
  const pin = $('pin-input').value;
  if (mode === 'set') {
    if (pin.length !== 6) { err('PIN phải đúng 6 ký tự (chữ, số hoặc ký hiệu đều được)'); return; }
    if (pin !== $('pin-input2').value) { err('Hai lần nhập PIN chưa khớp nhau'); return; }
    const salt = newSalt();
    const pinHash = await hashPin(pin, salt);
    const st = findStaff(name);
    if (st) { st.salt = salt; st.pinHash = pinHash; }
    else staffList.push({ name, salt, pinHash, sig: '' });
    persistStaff();
    renderStaffList();
    closePinModal(true);
  } else if (mode === 'admin-set') {
    if (pin.length !== 6) { err('Mã Quản trị phải đúng 6 ký tự (chữ, số hoặc ký hiệu đều được)'); return; }
    if (pin !== $('pin-input2').value) { err('Hai lần nhập mã Quản trị chưa khớp nhau'); return; }
    const salt = newSalt();
    const pinHash = await hashPin(pin, salt);
    adminPin = { salt, pinHash };
    persistAdminPin();
    renderStaffList();
    closePinModal(true);
  } else {
    if (Date.now() < pinLockedUntil) {
      const sec = Math.ceil((pinLockedUntil - Date.now()) / 1000);
      err('Nhập sai nhiều lần — tạm khóa thử lại sau ' + sec + ' giây');
      return;
    }
    const ok = mode === 'admin-verify' ? await verifyAdminPin(pin) : await verifyStaffPin(name, pin);
    if (ok) {
      pinFailCount = 0;
      pinLockedUntil = 0;
      closePinModal(true);
    } else {
      pinFailCount += 1;
      $('pin-input').value = '';
      if (pinFailCount >= 5) {
        pinLockedUntil = Date.now() + 15000;
        pinFailCount = 0;
        err('Nhập sai quá 5 lần — tạm khóa nhập PIN 15 giây');
      } else {
        err('PIN chưa đúng — mời nhập lại');
      }
    }
  }
}

function promptPinVerify(name) { return pinPrompt('verify', name); }
function promptPinSet(name) { return pinPrompt('set', name); }
function promptAdminPinVerify() { return pinPrompt('admin-verify', ''); }
function promptAdminPinSet() { return pinPrompt('admin-set', ''); }

/* Đổi KTV trực: phải nhập đúng PIN của người được chọn (chưa có PIN thì tạo luôn).
   Bỏ chọn (về "chưa chọn") thì không hỏi PIN. */
async function requestOperatorChange(name) {
  if (!name) {
    const prev = currentOperator;
    setOperator('');
    if (prev) audit('operator', 'Đổi người trực: ' + prev + ' → (chưa chọn)', null);
    return;
  }
  if (name === currentOperator) { renderOperatorControls(); return; }
  const st = findStaff(name);
  if (st && st.pinHash) {
    if (!(await promptPinVerify(name))) {
      renderOperatorControls();
      toast('Chưa đổi KTV trực — chưa nhập đúng PIN của ' + name);
      return;
    }
  } else if (st) {
    if (!(await promptPinSet(name))) { renderOperatorControls(); return; }
    toast('Đã tạo PIN cho KTV ' + name);
  }
  const prevOp = currentOperator;
  setOperator(name);
  audit('operator', 'Đổi người trực: ' + (prevOp || '(chưa chọn)') + ' → ' + name, null);
}

async function changeStaffPin(name) {
  const st = findStaff(name);
  if (!st) return;
  if (st.pinHash && !(await promptPinVerify(name))) return;
  if (await promptPinSet(name)) toast('Đã cập nhật PIN cho KTV ' + name);
  renderStaffList();
}

async function setupOrChangeAdminPin() {
  if (adminPin && adminPin.pinHash && !(await promptAdminPinVerify())) return;
  if (await promptAdminPinSet()) toast('Đã cập nhật mã Quản trị phòng');
}

async function resetStaffPinByAdmin(name) {
  if (!adminPin || !adminPin.pinHash) { toast('Chưa đặt mã Quản trị phòng'); return; }
  const st = findStaff(name);
  if (!st) return;
  if (!(await promptAdminPinVerify())) return;
  if (await promptPinSet(name)) {
    audit('staff-pin-reset', 'Quản trị đặt lại PIN cho KTV ' + name, null);
    toast('Đã đặt lại PIN cho KTV ' + name);
  }
  renderStaffList();
}

async function adminDeleteStaff(name) {
  if (!adminPin || !adminPin.pinHash) { toast('Chưa đặt mã Quản trị phòng'); return; }
  if (name === currentOperator) { toast('Đang đăng nhập tên này — hãy dùng nút Xóa bình thường'); return; }
  if (!findStaff(name)) return;
  if (!(await promptAdminPinVerify())) return;
  if (!confirm('Quản trị xóa KTV "' + name + '" khỏi danh sách?\n\nCác mẫu đã đóng dấu tên người này trước đây vẫn giữ nguyên.')) return;
  staffList = staffList.filter((n) => n.name !== name);
  persistStaff();
  renderStaffList();
  renderOperatorControls();
  audit('staff-del', 'Quản trị xóa KTV: ' + name, null);
  toast('Đã xóa KTV ' + name);
}

function renderAdminPinUi() {
  const statusEl = $('admin-pin-status');
  const btnEl = $('btn-admin-pin');
  if (statusEl) statusEl.textContent = adminPin && adminPin.pinHash ? '🛡️ Đã đặt mã Quản trị phòng' : 'Chưa đặt mã Quản trị phòng';
  if (btnEl) btnEl.textContent = adminPin && adminPin.pinHash ? 'Đổi mã Quản trị' : 'Đặt mã Quản trị';
}

function renderStaffList() {
  const ul = $('staff-list');
  ul.innerHTML = '';
  const hasAdmin = !!(adminPin && adminPin.pinHash);
  staffList.forEach((st) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="staff-name">' + esc(st.name) + '</span>' +
      (st.name === currentOperator ? '<span class="staff-current">đang trực</span>' : '') +
      '<span class="staff-pin-state">' + (st.pinHash ? '🔒 có PIN' : 'chưa có PIN') + '</span>' +
      '<span class="staff-pin-state">' + (st.sig ? '✍️ đã ký' : 'chưa ký') + '</span>' +
      '<button type="button" class="mini-btn" data-staff-sig="' + esc(st.name) + '">Chữ ký</button>' +
      '<button type="button" class="mini-btn" data-staff-pin="' + esc(st.name) + '">' + (st.pinHash ? 'Đổi PIN' : 'Đặt PIN') + '</button>' +
      (hasAdmin ? '<button type="button" class="mini-btn" data-staff-reset="' + esc(st.name) + '">Đặt lại PIN</button>' : '') +
      (hasAdmin && st.name !== currentOperator ? '<button type="button" class="mini-btn danger" data-staff-admin-del="' + esc(st.name) + '">QT xóa</button>' : '') +
      '<button type="button" class="mini-btn danger" data-staff-del="' + esc(st.name) + '">Xóa</button>';
    ul.appendChild(li);
  });
  $('staff-empty').classList.toggle('hidden', staffList.length > 0);
  renderAdminPinUi();
}

function openStaffDialog() { renderStaffList(); $('staff-modal').classList.remove('hidden'); }
function closeStaffDialog() { $('staff-modal').classList.add('hidden'); }

/* ================= Chữ ký KTV (F34, v67) =================
 * Mỗi KTV lưu một ảnh chữ ký (data URL PNG đã cắt gọn + thu nhỏ, nằm
 * trong hồ sơ KTV ở labentry.staff.v1 nên đi theo sao lưu như PIN băm).
 * Vẽ trực tiếp trên khung vẽ hoặc tải ảnh; khi in, ô ký nào gắn với KTV
 * này (ở cấu hình bản in) sẽ hiện ảnh chữ ký trong khoảng ký tên. */
let sigTarget = '';
let sigAuthorized = '';
let sigDrawn = false;
let sigStroke = null;
function sigStaff() { return staffList.find((x) => x.name === sigTarget) || null; }
function clearSigPad() {
  const c = $('sig-pad');
  const g = c && c.getContext ? c.getContext('2d') : null;
  if (g) g.clearRect(0, 0, c.width, c.height);
  sigDrawn = false;
  sigStroke = null;
}
function sigDrawImage(img) {
  const c = $('sig-pad');
  const g = c && c.getContext ? c.getContext('2d') : null;
  if (!g) return;
  g.clearRect(0, 0, c.width, c.height);
  const sc = Math.min(c.width / img.width, c.height / img.height);
  const w = img.width * sc;
  const h = img.height * sc;
  g.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
  sigDrawn = true;
}
async function openSigDialog(name) {
  const st = staffList.find((x) => x.name === name);
  if (!st) return;
  if (name !== currentOperator) {
    if (st.pinHash) {
      if (!(await promptPinVerify(name))) {
        toast('Không đúng PIN — không thể sửa chữ ký của ' + name);
        return;
      }
    } else {
      toast('Chỉ sửa được chữ ký của chính mình');
      return;
    }
  }
  sigTarget = name;
  sigAuthorized = name;
  $('sig-title').textContent = 'Chữ ký của ' + name;
  $('btn-sig-remove').classList.toggle('hidden', !(st && st.sig));
  clearSigPad();
  $('sig-modal').classList.remove('hidden');
  if (st && st.sig) {
    const img = new Image();
    img.onload = () => sigDrawImage(img);
    img.src = st.sig;
  }
}
function closeSigDialog() { $('sig-modal').classList.add('hidden'); sigTarget = ''; sigAuthorized = ''; sigStroke = null; }
function sigPadPos(e) {
  const c = $('sig-pad');
  const r = c.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
}
function initSigPad() {
  const pad = $('sig-pad');
  if (!pad) return;
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { pad.setPointerCapture(e.pointerId); } catch (err) { /* bỏ qua */ }
    sigStroke = sigPadPos(e);
    const g = pad.getContext('2d');
    g.fillStyle = '#1a237e';
    g.beginPath();
    g.arc(sigStroke.x, sigStroke.y, 1.7, 0, 7);
    g.fill();
    sigDrawn = true;
  });
  pad.addEventListener('pointermove', (e) => {
    if (!sigStroke) return;
    const p = sigPadPos(e);
    const g = pad.getContext('2d');
    g.strokeStyle = '#1a237e';
    g.lineWidth = 3.4;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(sigStroke.x, sigStroke.y);
    g.lineTo(p.x, p.y);
    g.stroke();
    sigStroke = p;
  });
  ['pointerup', 'pointercancel'].forEach((ev) => pad.addEventListener(ev, () => { sigStroke = null; }));
}
function sigPadExport() {
  const c = $('sig-pad');
  const g = c.getContext('2d');
  let data;
  try { data = g.getImageData(0, 0, c.width, c.height).data; } catch (e) { return ''; }
  let minX = c.width, minY = c.height, maxX = -1, maxY = -1;
  for (let y = 0; y < c.height; y += 1) {
    for (let x = 0; x < c.width; x += 1) {
      if (data[(y * c.width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return '';
  const pad = 8;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(c.width - 1, maxX + pad);
  maxY = Math.min(c.height - 1, maxY + pad);
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const out = document.createElement('canvas');
  const scale = Math.min(1, 360 / w);
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  out.getContext('2d').drawImage(c, minX, minY, w, h, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}
function saveSigFromDialog() {
  const st = sigStaff();
  if (!st || sigAuthorized !== st.name) { toast('Không có quyền sửa chữ ký KTV này'); closeSigDialog(); return; }
  const url = sigDrawn ? sigPadExport() : '';
  if (!url) { toast('Chưa có chữ ký — hãy vẽ trong khung hoặc tải ảnh lên trước'); return; }
  st.sig = url;
  persistStaff();
  audit('staff-sig', 'Cập nhật chữ ký cho KTV ' + st.name, null);
  closeSigDialog();
  renderStaffList();
  if (typeof fillPrintCfgControls === 'function') fillPrintCfgControls();
  toast('Đã lưu chữ ký cho ' + st.name);
}
function removeSigFromDialog() {
  const st = sigStaff();
  if (!st || sigAuthorized !== st.name) { toast('Không có quyền sửa chữ ký KTV này'); closeSigDialog(); return; }
  st.sig = '';
  persistStaff();
  audit('staff-sig', 'Xóa chữ ký của KTV ' + st.name, null);
  closeSigDialog();
  renderStaffList();
  if (typeof fillPrintCfgControls === 'function') fillPrintCfgControls();
  toast('Đã xóa chữ ký của ' + st.name);
}
function sigFileToPad(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { sigDrawImage(img); URL.revokeObjectURL(url); };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Không đọc được file ảnh này'); };
  img.src = url;
}

async function addStaffFromDialog() {
  const inp = $('input-staff-name');
  const name = inp.value.trim().replace(/\s+/g, ' ');
  if (!name) { toast('Chưa nhập họ tên KTV'); return; }
  if (staffList.some((n) => n.name.toLowerCase() === name.toLowerCase())) { toast('Đã có KTV này trong danh sách'); return; }
  const pin = $('input-staff-pin').value;
  if (pin.length !== 6) { toast('PIN phải đúng 6 ký tự'); return; }
  if (pin !== $('input-staff-pin2').value) { toast('Hai lần nhập PIN chưa khớp nhau'); return; }
  const salt = newSalt();
  const pinHash = await hashPin(pin, salt);
  staffList.push({ name, salt, pinHash, sig: '' });
  persistStaff();
  inp.value = '';
  $('input-staff-pin').value = '';
  $('input-staff-pin2').value = '';
  renderStaffList();
  renderOperatorControls();
  toast('Đã thêm KTV: ' + name);
  audit('staff-add', 'Thêm KTV: ' + name, null); /* chỉ ghi sự kiện tạo — PIN không ghi log (F22) */
}

function deleteStaff(name) {
  /* v103: không được xóa user của người khác — mỗi người chỉ xóa được user
     của chính mình (chính là KTV đang đăng nhập trực). Chưa đăng nhập thì
     không xóa được ai. */
  if (name !== currentOperator) {
    toast('Không được xóa user của người khác — chỉ xóa được user của chính mình');
    return;
  }
  const wasOperator = currentOperator === name;
  staffList = staffList.filter((n) => n.name !== name);
  persistStaff();
  if (wasOperator) setOperator('');
  renderStaffList();
  renderOperatorControls();
  audit('staff-del', 'Xóa KTV: ' + name + (wasOperator ? ' (đang là người trực — đã bỏ chọn trực)' : ''), null);
}

/* ================= Nhật ký kiểm toán + cổng KTV trực (F22, v41) =================
   Từ v41: chưa chọn KTV trực thì KHÔNG nhận mẫu, KHÔNG lưu form kết quả,
   KHÔNG phát hành/hủy phát hành, KHÔNG xóa kết quả (requireOperator).
   Mọi thao tác quan trọng được ghi vào nhật ký (khóa labentry.audit.v1, giữ
   tối đa AUDIT_CAP dòng gần nhất). Nhật ký đi kèm file sao lưu: phục hồi thì
   thay bằng nhật ký trong file, gộp thì hợp nhất theo mã dòng.
   MÃ PIN KHÔNG BAO GIỜ ĐƯỢC GHI LOG: nhập PIN đúng/sai, đặt/đổi PIN đều
   không tạo dòng nào; thêm KTV chỉ ghi sự kiện tạo, không ghi PIN. */
const AUDIT_KEY = 'labentry.audit.v1';
const AUDIT_CAP = 2000;
const AUDIT_LABELS = {
  receive: 'Nhận mẫu', save: 'Nhập/sửa kết quả', release: 'Phát hành', unrelease: 'Hủy phát hành',
  delete: 'Xóa mẫu', 'staff-add': 'Thêm KTV', 'staff-del': 'Xóa KTV', 'staff-sig': 'Chữ ký KTV', 'staff-pin-reset': 'Đặt lại PIN KTV', operator: 'Đổi người trực',
  defer: 'Hẹn lại mẫu', undefer: 'Bỏ hẹn lại',
  reject: 'Từ chối mẫu', unreject: 'Bỏ từ chối', convert: 'Chuyển loại mẫu',
  restore: 'Phục hồi dữ liệu', merge: 'Gộp dữ liệu',
  'tray-create': 'Tạo khay', 'tray-edit': 'Sửa khay', 'tray-place': 'Cắm mẫu vào khay', 'tray-remove': 'Rút mẫu khỏi khay', 'tray-dispose': 'Hủy mẫu trong khay', 'tray-delete': 'Xóa khay',
};
let auditLog = [];

function sanitizeAuditLog(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((e) => {
    if (!e || typeof e !== 'object') return;
    if (typeof e.id !== 'string' || !e.id) return;
    if (typeof e.at !== 'string' || isNaN(Date.parse(e.at))) return;
    if (typeof e.action !== 'string' || !e.action) return;
    out.push({
      id: e.id, at: e.at, action: e.action,
      actor: typeof e.actor === 'string' ? e.actor : '',
      testId: typeof e.testId === 'string' ? e.testId : '',
      typeId: typeof e.typeId === 'string' ? e.typeId : '',
      detail: typeof e.detail === 'string' ? e.detail : '',
    });
  });
  return out.slice(-AUDIT_CAP);
}

function loadAuditLog() {
  try { auditLog = sanitizeAuditLog(JSON.parse(localStorage.getItem(AUDIT_KEY) || '[]')); }
  catch (e) { auditLog = []; }
}

function saveAuditLog() {
  safeStorageSet(AUDIT_KEY, JSON.stringify(auditLog));
}

function audit(action, detail, rec) {
  const entry = {
    id: 'a' + Date.now().toString(36) + Math.floor(Math.random() * 1679616).toString(36),
    at: new Date().toISOString(),
    actor: currentOperator || '',
    action,
    testId: rec ? (rec.testId || '') : '',
    typeId: rec ? (rec.typeId || '') : '',
    detail: detail || '',
  };
  auditLog.push(entry);
  if (auditLog.length > AUDIT_CAP) auditLog = auditLog.slice(auditLog.length - AUDIT_CAP);
  saveAuditLog();
  if (labSync) labSync.notifyAudit(entry); /* v87: nhật ký chung của cả phòng xét nghiệm */
}

/* Cổng thao tác: chưa có KTV trực thì chặn + báo rõ, trả về false */
function requireOperator(what) {
  if (currentOperator) return true;
  toast('Chưa chọn KTV trực — không thể ' + what + '. Hãy chọn người trực trước.');
  return false;
}

/* Tóm tắt nội dung một bản ghi sắp bị xóa (giá trị THẬT, không dùng quy ước
   hiển thị "Âm tính" của resultSummary để nhật ký không sai lệch) */
function deleteDetailOf(rec) {
  const type = getTestType(rec.typeId);
  const res = type
    ? type.fields.map((f) => f.label + ': ' + (((rec.results || {})[f.key]) || '(trống)')).join('; ')
    : '';
  return 'Trạng thái khi xóa: ' + (STATUS_LABELS[store.statusOf(rec)] || '') + (res ? ' · Kết quả: ' + res : '');
}

function renderAuditLog() {
  const fEl = $('audit-filter');
  const qEl = $('audit-search');
  if (!fEl || !qEl) return;
  const f = fEl.value;
  const q = qEl.value.trim().toLowerCase();
  const rows = auditLog.filter((e) =>
    (!f || e.action === f) &&
    (!q || (e.testId || '').toLowerCase().includes(q) || (e.actor || '').toLowerCase().includes(q) || (e.detail || '').toLowerCase().includes(q))
  ).slice().reverse();
  const MAX = 300;
  $('audit-count').textContent = 'Có ' + rows.length + ' dòng khớp' +
    (rows.length > MAX ? ' — hiện ' + MAX + ' dòng gần nhất' : '') +
    ' · Toàn bộ nhật ký: ' + auditLog.length + '/' + AUDIT_CAP + ' dòng';
  $('audit-list').innerHTML = rows.slice(0, MAX).map((e) =>
    '<div class="audit-row">' +
    '<div class="audit-head"><span class="audit-time">' + esc(fmtFull(e.at)) + '</span>' +
    '<span class="audit-action">' + esc(AUDIT_LABELS[e.action] || e.action) + '</span>' +
    (e.testId ? '<span class="audit-id">' + esc(e.testId) + '</span>' : '') + '</div>' +
    '<div class="audit-meta">Người trực: ' + (e.actor ? '<b>' + esc(e.actor) + '</b>' : '(chưa chọn)') +
    (e.typeId ? ' · ' + esc((getTestType(e.typeId) || {}).name || e.typeId) : '') + '</div>' +
    (e.detail ? '<div class="audit-detail">' + esc(e.detail) + '</div>' : '') +
    '</div>').join('');
  $('audit-empty').classList.toggle('hidden', rows.length > 0);
}

/* ================= Tùy chỉnh bản in PDF (v27, đợt 1) =================
   Cấu hình lưu ở localStorage (labentry.print.v1). Chưa có cấu hình ->
   dùng mặc định = đúng bố cục bản in trước đây. renderSheet() dựng HTML
   của tờ kết quả, dùng chung cho vùng in thật và khung xem trước. */
const PRINT_KEY = 'labentry.print.v1';
const PRINT_COLUMNS = [
  { id: 'stt', label: 'STT' },
  { id: 'testId', label: 'ID Xét Nghiệm' },
  { id: 'type', label: 'Loại xét nghiệm' },
  { id: 'results', label: 'Kết quả' },
  { id: 'note', label: 'Ghi chú' },
  { id: 'created', label: 'Ngày giờ nhập' },
  { id: 'result', label: 'Ngày giờ có kết quả' },
  { id: 'released', label: 'Ngày giờ phát hành' },
  { id: 'status', label: 'Trạng thái' },
  { id: 'wait', label: 'Thời gian chờ' },
  { id: 'receiver', label: 'KTV nhận' },
  { id: 'performer', label: 'KTV thực hiện' },
  { id: 'releaser', label: 'KTV phát hành' },
];
const PRINT_DEFAULT_VISIBLE = ['stt', 'testId', 'type', 'results', 'note', 'created', 'released'];
/* Cột của phiếu Sổ theo dõi (F38 + v101): mặc định đúng 12 cột BM04, độ
   rộng % là các mốc của khung BM04 cũ. stage: 0 = cột thường (gộp dọc theo
   khối mẫu), 1/2/3 = cột thuộc nhóm giai đoạn ở tầng tiêu đề trên. Từ v101
   người dùng ẩn/hiện, đổi tên, đổi thứ tự, đặt độ rộng và căn lề cho các
   cột này y như cột của phiếu Danh sách — Minh chốt 2026-11-18: người dùng
   tùy chỉnh sao thì bản in ra vậy, không ngoại lệ. */
const LEDGER_COLUMNS = [
  { id: 'sid', label: 'SID', stage: 0, align: 'center', width: 11 },
  { id: 'type', label: 'XÉT NGHIỆM', stage: 0, align: 'left', width: 10 },
  { id: 'results', label: 'KẾT QUẢ', stage: 0, align: 'left', width: 16 },
  { id: 't1time', label: 'Giờ', stage: 1, align: 'center', width: 5.5 },
  { id: 't1by', label: 'NV thực hiện', stage: 1, align: 'center', width: 8 },
  { id: 't1check', label: 'NV kiểm tra', stage: 1, align: 'center', width: 7.5 },
  { id: 't2time', label: 'Giờ', stage: 2, align: 'center', width: 5.5 },
  { id: 't2by', label: 'NV thực hiện', stage: 2, align: 'center', width: 8 },
  { id: 't2check', label: 'NV kiểm tra', stage: 2, align: 'center', width: 7.5 },
  { id: 't3time', label: 'Giờ', stage: 3, align: 'center', width: 5.5 },
  { id: 't3by', label: 'NV thực hiện', stage: 3, align: 'center', width: 8 },
  { id: 't3check', label: 'NV kiểm tra', stage: 3, align: 'center', width: 7.5 },
];
const LEDGER_STAGE_NAMES = { 1: 'Thực hiện XN', 2: 'Đọc kết quả', 3: 'Nhập kết quả' };
let printSettings = null;

/* ================= Gói cải tiến ca trực (F24, v43) =================
 * Sáu tính năng theo yêu cầu của Minh (2026-11-06):
 * 1) Nhắc sao lưu: nhớ lần xuất file sao lưu gần nhất (khóa labentry.meta.v1);
 *    chưa từng sao lưu hoặc đã quá 3 ngày mà máy đang có dữ liệu thì hiện
 *    thanh nhắc vàng trên đầu app — "Sao lưu ngay" xuất luôn file, "Để mai
 *    nhắc lại" ẩn tới hết hôm nay. Thẻ sao lưu ở tab Xuất hiện lần sao lưu gần nhất.
 * 3) Bàn giao ca: trang riêng gom TOÀN BỘ mẫu chưa xong (chưa kết quả + chờ
 *    phát hành, kể cả tồn từ ngày trước), kèm ô nội dung dạng chữ để sao chép
 *    gửi ca sau và nút in danh sách bàn giao.
 * 4) Mẫu khẩn (STAT): cờ `urgent` trên bản ghi — nhãn KHẨN + nền/viền đỏ ở
 *    danh sách, dấu 🔴 ở cột ID trên bản in; đổi cờ được ghi vào nhật ký như
 *    một thay đổi của form. (Từ v50: khẩn KHÔNG còn xếp đầu danh sách/banner —
 *    mọi danh sách theo thứ tự tiếp nhận, cờ chỉ còn tác dụng hiển thị.)
 * 5) Tự khóa KTV trực: sau N phút không thao tác (chọn ở thanh KTV trực:
 *    Tắt/5/10/15/30, mặc định 10) app tự bỏ chọn người trực và ghi nhật ký
 *    'operator'. Đang mở hộp thoại (quét/xem/PIN/KTV) thì không khóa giữa chừng;
 *    quét camera thành công cũng tính là đang thao tác.
 * 6) Đọc to mã mẫu khi tới giờ: công tắc ở thanh KTV trực (mặc định tắt);
 *    mẫu vừa tới giờ được đọc bằng giọng nói của thiết bị (vi-VN), mỗi đợt
 *    hẹn giờ chỉ đọc một lần. Thiết bị không có giọng tiếng Việt thì đọc
 *    bằng giọng mặc định — vẫn nghe được mã mẫu.
 * 7) Quét tìm mẫu: nút quét ở tab Quản lý mở màn hình quét ở chế độ tìm —
 *    khớp đúng mã thì đóng quét và mở ngay mẫu (có kết quả thì mở trang Xem,
 *    chưa có thì mở form nhập); không thấy thì báo ngay tại màn hình quét.
 * (Mục 2 trong danh sách đề xuất ban đầu — hoãn báo động — Minh không chọn.) */
const META_KEY = 'labentry.meta.v1';
let appMeta = { lastBackupAt: null, autoLockMin: 10, speakDue: false, speakOverdue: false, speakShortId: true, trayAppend: false, trayCompact: false, backupNagUntil: '', lastActAt: 0, scanDateMode: 'year', scanDateCheckDays: -1, scanAllowCode39: true, voiceCmdEnabled: true, voiceAutoSaveNeg: true, vrVoiceControl: true };

function loadMeta() {
  try {
    const m = JSON.parse(localStorage.getItem(META_KEY) || 'null');
    if (m && typeof m === 'object') {
      if (typeof m.lastBackupAt === 'string' && !isNaN(Date.parse(m.lastBackupAt))) appMeta.lastBackupAt = m.lastBackupAt;
      if ([0, 5, 10, 15, 30].indexOf(m.autoLockMin) >= 0) appMeta.autoLockMin = m.autoLockMin;
      appMeta.speakDue = m.speakDue === true;
      appMeta.speakOverdue = m.speakOverdue === true;
      if (typeof m.speakShortId === 'boolean') appMeta.speakShortId = m.speakShortId;
      appMeta.trayAppend = m.trayAppend === true;
      appMeta.trayCompact = m.trayCompact === true;
      if (['year', '0', '3', '7', '14', '30'].indexOf(String(m.scanDateMode)) >= 0) {
        appMeta.scanDateMode = String(m.scanDateMode);
        appMeta.scanDateCheckDays = appMeta.scanDateMode === 'year' ? -1 : Number(appMeta.scanDateMode);
      } else if (m.scanDateCheckDays === 0) {
        appMeta.scanDateMode = '0';
        appMeta.scanDateCheckDays = 0;
      } else {
        appMeta.scanDateMode = 'year';
        appMeta.scanDateCheckDays = -1;
      }
      if (typeof m.scanAllowCode39 === 'boolean') appMeta.scanAllowCode39 = m.scanAllowCode39;
      if (typeof m.voiceCmdEnabled === 'boolean') appMeta.voiceCmdEnabled = m.voiceCmdEnabled;
      if (typeof m.voiceAutoSaveNeg === 'boolean') appMeta.voiceAutoSaveNeg = m.voiceAutoSaveNeg;
      if (typeof m.vrVoiceControl === 'boolean') appMeta.vrVoiceControl = m.vrVoiceControl;
      if (typeof m.backupNagUntil === 'string') appMeta.backupNagUntil = m.backupNagUntil;
      if (typeof m.lastActAt === 'number' && m.lastActAt > 0) appMeta.lastActAt = m.lastActAt; /* v82: mốc thao tác thật gần nhất (cho tự khóa qua lần mở app) */
    }
  } catch (e) { /* cấu hình hỏng -> dùng mặc định */ }
}

function saveMeta() {
  safeStorageSet(META_KEY, JSON.stringify(appMeta));
}

/* ---- 1) Nhắc sao lưu ---- */
function backupNagMessage() {
  if (!store.getAll().length) return '';
  if (appMeta.backupNagUntil && appMeta.backupNagUntil >= todayKey()) return '';
  if (!appMeta.lastBackupAt) return 'Chưa từng sao lưu dữ liệu trên máy này';
  const days = Math.floor((Date.now() - new Date(appMeta.lastBackupAt).getTime()) / 86400000);
  return days >= 3 ? 'Đã ' + days + ' ngày chưa sao lưu dữ liệu' : '';
}

let lastNagRendered = null;
function renderBackupNag() {
  const msg = backupNagMessage();
  renderBackupLast();
  if (msg === lastNagRendered) return;
  lastNagRendered = msg;
  const b = $('backup-banner');
  if (!b) return;
  if (!msg) { b.classList.add('hidden'); return; }
  $('backup-banner-text').textContent = '⚠ ' + msg + ' — dữ liệu chỉ lưu trên máy này, mất là không khôi phục được.';
  b.classList.remove('hidden');
}

function renderBackupLast() {
  renderStorageUsage();
  const el = $('backup-last');
  if (!el) return;
  el.textContent = appMeta.lastBackupAt
    ? 'Sao lưu gần nhất trên máy này: ' + fmtFull(appMeta.lastBackupAt)
    : 'Máy này chưa từng xuất file sao lưu.';
}

/* ---- 5) Tự khóa KTV trực ---- */
let lastActivityAt = Date.now();
let lastActPersistedAt = 0;
function noteActivity() {
  lastActivityAt = Date.now();
  /* v82: lưu mốc thao tác THẬT xuống máy (tối đa 2 giây/lần) để đồng hồ
     không-thao-tác sống qua việc trình duyệt đóng/nạp lại trang. Trước
     v82 mốc chỉ nằm trong bộ nhớ trang: đi vắng lâu, trang bị nạp lại là
     đồng hồ về 0 và người trực không bao giờ bị khóa (Minh báo lỗi). */
  if (lastActivityAt - lastActPersistedAt >= 2000) {
    lastActPersistedAt = lastActivityAt;
    appMeta.lastActAt = lastActivityAt;
    saveMeta();
  }
}

function anyModalOpen() {
  return !!document.querySelector('.modal:not(.hidden)');
}

function anyBlockingModalOpen() {
  return ['scanner-modal', 'pin-modal', 'defer-modal', 'reject-modal', 'sig-modal', 'tray-edit-modal']
    .some((id) => { const el = $(id); return el && !el.classList.contains('hidden'); });
}

function closeNonBlockingModals() {
  closeSummary();
  closeStaffDialog();
  closeSessionList();
  closeConvertModal();
  if ($('more-modal')) $('more-modal').classList.add('hidden');
  if ($('cal-guide-modal')) $('cal-guide-modal').classList.add('hidden');
  if ($('sync-modal')) $('sync-modal').classList.add('hidden');
}

function checkAutoLock(now) {
  if (!currentOperator || !appMeta.autoLockMin) return;
  if (scannerState || anyBlockingModalOpen()) return; /* đang quét hoặc đang nhập thao tác trong hộp thoại thì không khóa giữa chừng */
  if (typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active && !voiceReleaseState.paused) return;
  if (typeof window !== 'undefined' && window.LabVoiceCtrl && window.LabVoiceCtrl.isActiveSession()) return;
  if (now - lastActivityAt < appMeta.autoLockMin * 60000) return;
  const name = currentOperator;
  closeNonBlockingModals();
  audit('operator', 'Tự khóa người trực sau ' + appMeta.autoLockMin + ' phút không thao tác (' + name + ')', null);
  setOperator('');
  toast('Đã tự khóa KTV trực do không thao tác — hãy chọn lại người trực để tiếp tục');
}

/* v82: lúc mở app — khôi phục mốc thao tác đã lưu; nếu đã quá hạn tự khóa
   (đi vắng lâu, trang bị trình duyệt nạp lại trong lúc vắng) thì khóa
   ngay, không chờ nhịp 1 giây. Cũng chạy khi quay lại app. */
function restoreActivityClock() {
  if (appMeta.lastActAt > 0) lastActivityAt = appMeta.lastActAt;
  checkAutoLock(Date.now());
}

/* ---- 6) Đọc to mã mẫu khi tới giờ & quá hạn chờ ---- */
function formatTestIdForSpeech(id) {
  return String(id || '').trim().replace(/\d{4,}/g, (m) => m.split('').join(' '));
}

function formatTypeNameForSpeech(name) {
  return String(name || '').trim()
    .replace(/\bKSK\b/gi, 'khám sức khỏe')
    .replace(/\bSH\s*-\s*MD\b/gi, 'sinh hóa miễn dịch')
    .replace(/\bCTM\b/gi, 'công thức máu')
    .replace(/\bDNT\b/gi, 'dịch não tủy')
    .replace(/\bNT\b/gi, 'nước tiểu')
    .replace(/\bSP\b/gi, 'S P');
}

function currentAppDatePrefix(nowDate) {
  const d = nowDate instanceof Date ? nowDate : new Date();
  return String(d.getFullYear()).slice(-2) + pad2(d.getMonth() + 1) + pad2(d.getDate());
}

function formatDateForSpeech(day, month, year, nowYear) {
  return 'ngày ' + Number(day) + ' tháng ' + Number(month) + (year !== nowYear ? (' năm ' + year) : '');
}

function parseSampleSpeechDate(id, recordDate, nowDate) {
  const raw = String(id || '').trim();
  const now = nowDate instanceof Date ? nowDate : new Date();
  const todayPrefix = currentAppDatePrefix(now);
  const m = /^(\d{2})(\d{2})(\d{2})-?(\d{4})$/.exec(raw);
  if (m) {
    const yy = Number(m[1]);
    const mm = Number(m[2]);
    const dd = Number(m[3]);
    const year = 2000 + yy;
    const dt = new Date(year, mm - 1, dd);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31
      && dt.getFullYear() === year && dt.getMonth() === mm - 1 && dt.getDate() === dd) {
      const prefix = m[1] + m[2] + m[3];
      return {
        kind: 'dated10',
        tail4: m[4],
        prefix,
        day: dd,
        month: mm,
        year,
        sameDay: prefix === todayPrefix,
        dateLabel: pad2(dd) + '/' + pad2(mm) + (year !== now.getFullYear() ? ('/' + year) : ''),
      };
    }
    return { kind: 'other' };
  }
  const m4 = /^(\d{4})$/.exec(raw);
  if (m4) {
    if (recordDate !== undefined && recordDate !== null && recordDate !== '') {
      const rd = new Date(recordDate);
      if (!isNaN(rd.getTime())) {
        const recPrefix = currentAppDatePrefix(rd);
        const day = rd.getDate();
        const month = rd.getMonth() + 1;
        const year = rd.getFullYear();
        return {
          kind: 'id4',
          tail4: m4[1],
          prefix: recPrefix,
          day,
          month,
          year,
          sameDay: recPrefix === todayPrefix,
          dateLabel: pad2(day) + '/' + pad2(month) + (year !== now.getFullYear() ? ('/' + year) : ''),
        };
      }
    }
    return {
      kind: 'id4',
      tail4: m4[1],
      prefix: todayPrefix,
      day: now.getDate(),
      month: now.getMonth() + 1,
      year: now.getFullYear(),
      sameDay: true,
      dateLabel: '',
    };
  }
  return { kind: 'other' };
}

function buildTestIdSpeechSegments(id, opts) {
  const raw = String(id || '').trim();
  const o = opts || {};
  const useShort = typeof o.shortId === 'boolean' ? o.shortId : (appMeta.speakShortId !== false);
  const now = o.nowDate instanceof Date ? o.nowDate : new Date();
  if (useShort) {
    const info = parseSampleSpeechDate(raw, o.recordDate, now);
    if (info.kind === 'dated10' || info.kind === 'id4') {
      if (info.sameDay) {
        return [{ text: info.tail4.split('').join(' '), pauseMs: 0, rate: 0.85 }];
      }
      return [
        { text: info.tail4.split('').join(' '), pauseMs: 240, rate: 0.85 },
        { text: formatDateForSpeech(info.day, info.month, info.year, now.getFullYear()), pauseMs: 0, rate: 0.94, isDate: true },
      ];
    }
  }
  const m10 = /^(\d{6})-?(\d{4})$/.exec(raw);
  if (m10) {
    return [
      { text: m10[1].split('').join(' '), pauseMs: 260, rate: 0.85 },
      { text: m10[2].split('').join(' '), pauseMs: 0, rate: 0.85 },
    ];
  }
  const mDoc = /^([A-Za-z])(\d{2})-(\d{3})(\d{4})$/.exec(raw);
  if (mDoc) {
    return [
      { text: mDoc[1].toUpperCase() + ' ' + mDoc[2].split('').join(' '), pauseMs: 240, rate: 0.85 },
      { text: mDoc[3].split('').join(' '), pauseMs: 180, rate: 0.85 },
      { text: mDoc[4].split('').join(' '), pauseMs: 0, rate: 0.85 },
    ];
  }
  return [{ text: formatTestIdForSpeech(raw), pauseMs: 0, rate: 0.85 }];
}

function buildDueSpeechSegments(toSpeak, isRepeat, nowDate) {
  if (!toSpeak || !toSpeak.length) return [];
  if (!currentOperator) {
    return [{ text: (isRepeat ? 'Nhắc lại: có ' : 'Có ') + toSpeak.length + ' mẫu tới giờ nhập kết quả.', pauseMs: 0, rate: 0.94 }];
  }
  const segs = [];
  if (toSpeak.length === 1) {
    const r = toSpeak[0];
    const type = getTestType(r.typeId);
    const tName = type ? formatTypeNameForSpeech(type.name) : '';
    const idSegs = buildTestIdSpeechSegments(r.testId, { recordDate: r.createdAt, nowDate });
    const prefix = isRepeat ? 'Nhắc lại. Mẫu ' : 'Mẫu ';
    idSegs.forEach((s, idx) => {
      segs.push({ text: (idx === 0 ? prefix : '') + s.text, pauseMs: idx === idSegs.length - 1 ? 520 : s.pauseMs, rate: s.rate });
    });
    if (tName) segs.push({ text: 'Loại xét nghiệm: ' + tName + '.', pauseMs: 380, rate: 0.94 });
    segs.push({ text: isRepeat ? 'Đã quá giờ nhập kết quả.' : 'Tới giờ nhập kết quả.', pauseMs: 0, rate: 0.94 });
    return segs;
  }
  segs.push({ text: (isRepeat ? 'Nhắc lại: có ' : 'Có ') + toSpeak.length + ' mẫu tới giờ nhập kết quả.', pauseMs: 450, rate: 0.94 });
  const limit = Math.min(3, toSpeak.length);
  for (let i = 0; i < limit; i++) {
    const r = toSpeak[i];
    const type = getTestType(r.typeId);
    const tName = type ? formatTypeNameForSpeech(type.name) : '';
    const idSegs = buildTestIdSpeechSegments(r.testId, { recordDate: r.createdAt, nowDate });
    const hasMore = (i + 1 < limit) || toSpeak.length > 3;
    idSegs.forEach((s, idx) => {
      const isLastId = idx === idSegs.length - 1;
      segs.push({
        text: (idx === 0 ? ('Mẫu thứ ' + (i + 1) + ', ') : '') + s.text,
        pauseMs: isLastId ? (tName ? 480 : (hasMore ? 620 : 0)) : s.pauseMs,
        rate: s.rate,
      });
    });
    if (tName) segs.push({ text: 'Loại xét nghiệm: ' + tName + '.', pauseMs: hasMore ? 620 : 0, rate: 0.94 });
  }
  if (toSpeak.length > 3) segs.push({ text: 'Và ' + (toSpeak.length - 3) + ' mẫu nữa.', pauseMs: 0, rate: 0.94 });
  return segs;
}

function buildOverdueSpeechSegments(ov, nowDate) {
  if (!ov || !ov.length) return [];
  const overMin = LAB_CONFIG.overdueMinutes || 60;
  if (!currentOperator) {
    return [{ text: 'Có ' + ov.length + ' mẫu chờ quá hạn chưa xong.', pauseMs: 0, rate: 0.94 }];
  }
  const segs = [];
  if (ov.length === 1) {
    const r = ov[0];
    const type = getTestType(r.typeId);
    const tName = type ? formatTypeNameForSpeech(type.name) : '';
    const idSegs = buildTestIdSpeechSegments(r.testId, { recordDate: r.createdAt, nowDate });
    idSegs.forEach((s, idx) => {
      segs.push({ text: (idx === 0 ? 'Mẫu ' : '') + s.text, pauseMs: idx === idSegs.length - 1 ? 520 : s.pauseMs, rate: s.rate });
    });
    if (tName) segs.push({ text: 'Loại xét nghiệm: ' + tName + '.', pauseMs: 380, rate: 0.94 });
    segs.push({ text: 'Đã chờ quá ' + overMin + ' phút.', pauseMs: 0, rate: 0.94 });
    return segs;
  }
  segs.push({ text: 'Có ' + ov.length + ' mẫu quá hạn chờ xử lý.', pauseMs: 450, rate: 0.94 });
  const limit = Math.min(3, ov.length);
  for (let i = 0; i < limit; i++) {
    const r = ov[i];
    const type = getTestType(r.typeId);
    const tName = type ? formatTypeNameForSpeech(type.name) : '';
    const idSegs = buildTestIdSpeechSegments(r.testId, { recordDate: r.createdAt, nowDate });
    const hasMore = (i + 1 < limit) || ov.length > 3;
    idSegs.forEach((s, idx) => {
      const isLastId = idx === idSegs.length - 1;
      segs.push({
        text: (idx === 0 ? ('Mẫu thứ ' + (i + 1) + ', ') : '') + s.text,
        pauseMs: isLastId ? (tName ? 480 : (hasMore ? 620 : 0)) : s.pauseMs,
        rate: s.rate,
      });
    });
    if (tName) segs.push({ text: 'Loại xét nghiệm: ' + tName + '.', pauseMs: hasMore ? 620 : 0, rate: 0.94 });
  }
  if (ov.length > 3) segs.push({ text: 'Và ' + (ov.length - 3) + ' mẫu nữa.', pauseMs: 0, rate: 0.94 });
  return segs;
}

let speakQueueTimer = null;
let speakQueueGen = 0;
let activeSpeechUtterance = null;
let activeSpeechKind = '';
let trackedSpeechState = null;

function stopSpeaking() {
  if (speakQueueTimer) { clearTimeout(speakQueueTimer); speakQueueTimer = null; }
  speakQueueGen += 1;
  const endedKind = activeSpeechKind;
  activeSpeechUtterance = null;
  activeSpeechKind = '';
  trackedSpeechState = null;
  try {
    if (window.LabTtsNative && typeof window.LabTtsNative.stop === 'function') window.LabTtsNative.stop();
  } catch (e) {}
  try {
    if ('speechSynthesis' in window && typeof window.speechSynthesis.cancel === 'function') window.speechSynthesis.cancel();
  } catch (e) {}
  if (window.LabVoiceCtrl && endedKind) window.LabVoiceCtrl.onTtsEnd(endedKind);
}

function stopAlertSpeech() {
  if (activeSpeechKind !== 'release') stopSpeaking();
}

function acknowledgeDueSample(rec) {
  if (!rec || !rec.uid || !rec.timerEndsAt) return;
  acknowledgedDueKeys.add(rec.uid + '|' + rec.timerEndsAt);
  stopAlertSpeech();
  try {
    if (window.LabAlarmNative && typeof window.LabAlarmNative.dismissAlarm === 'function') {
      window.LabAlarmNative.dismissAlarm(rec.uid);
    }
  } catch (e) {}
  syncNativeAlarms();
}

function acknowledgeOverdueSample(uid, skipSync) {
  if (!uid) return;
  acknowledgedOverdueUids.add(uid);
  stopAlertSpeech();
  try {
    if (window.LabAlarmNative && typeof window.LabAlarmNative.dismissAlarm === 'function') {
      window.LabAlarmNative.dismissAlarm('overdue:' + uid);
      window.LabAlarmNative.dismissAlarm('overdue:batch');
    }
  } catch (e) {}
  if (!skipSync) syncNativeAlarms();
}

function acknowledgeAllCurrentOverdue() {
  overdueRecords(Date.now()).forEach((r) => acknowledgedOverdueUids.add(r.uid));
  stopAlertSpeech();
  try {
    if (window.LabAlarmNative && typeof window.LabAlarmNative.dismissAlarm === 'function') {
      window.LabAlarmNative.dismissAlarm('overdue:batch');
    }
  } catch (e) {}
  syncNativeAlarms();
}

function handleNativeAlarmTap(alarmId, kind) {
  try {
    if (window.LabAlarmNative && typeof window.LabAlarmNative.consumePendingAlarmTap === 'function') {
      window.LabAlarmNative.consumePendingAlarmTap();
    }
  } catch (e) {}
  stopAlertSpeech();
  const id = String(alarmId || '');
  const alarmKind = String(kind || (id.startsWith('overdue:') ? 'overdue' : 'due'));
  if (alarmKind === 'overdue') {
    if (!id || id === 'overdue:batch') {
      const ov = overdueRecords(Date.now());
      acknowledgeAllCurrentOverdue();
      const hasPending = ov.some((r) => store.statusOf(r) === 'pending-release');
      managePanel = hasPending ? 'pending' : 'noresult';
      switchView('manage');
      return;
    }
    const uid = id.replace(/^overdue:/, '');
    acknowledgeOverdueSample(uid);
    const rec = store.getByUid(uid);
    if (!rec) return;
    const st = store.statusOf(rec);
    if (st === 'pending-release') {
      switchView('manage');
      setManagePanel('pending');
      openSummary(rec.uid);
    } else if (st === 'no-result' && !isDeferred(rec) && !isRejected(rec)) {
      openForm(rec.uid);
    }
    return;
  }
  const target = (id && store.getByUid(id)) || dueTimerRecords()[0] || null;
  if (target) {
    acknowledgeDueSample(target);
    if (store.statusOf(target) === 'no-result' && !isDeferred(target) && !isRejected(target)) {
      openForm(target.uid);
    }
  }
}
window.__onNativeAlarmTap = handleNativeAlarmTap;

function consumePendingAlarmTap() {
  try {
    if (!window.LabAlarmNative || typeof window.LabAlarmNative.consumePendingAlarmTap !== 'function') return;
    const raw = window.LabAlarmNative.consumePendingAlarmTap();
    if (!raw) return;
    const obj = JSON.parse(raw);
    if (obj && (obj.id || obj.kind)) handleNativeAlarmTap(obj.id || '', obj.kind || '');
  } catch (e) {}
}

window.__onNativeTtsEvent = function (token, segIdx, evName) {
  const st = trackedSpeechState;
  if (!st || st.token !== token) return;
  if (evName === 'start') {
    if (st.onSegStart) st.onSegStart(segIdx);
  } else if (evName === 'done') {
    const endedKind = activeSpeechKind;
    trackedSpeechState = null;
    activeSpeechKind = '';
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
    if (st.onDone) st.onDone();
  } else if (evName === 'error') {
    const endedKind = activeSpeechKind;
    trackedSpeechState = null;
    activeSpeechKind = '';
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
    if (st.onError) st.onError();
  } else if (evName === 'stop') {
    const endedKind = activeSpeechKind;
    trackedSpeechState = null;
    activeSpeechKind = '';
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
  }
};

function speakSegments(segments, kind) {
  const list = Array.isArray(segments)
    ? segments.map((s) => ({
      text: String(s && s.text || '').trim(),
      pauseMs: Number(s && s.pauseMs) || 0,
      rate: Number(s && s.rate) || 0.92,
    })).filter((s) => s.text)
    : [];
  if (!list.length) return false;
  if (typeof stopThemeMusic === 'function') stopThemeMusic(0.08);
  if (speakQueueTimer) { clearTimeout(speakQueueTimer); speakQueueTimer = null; }
  speakQueueGen += 1;
  const gen = speakQueueGen;
  activeSpeechUtterance = null;
  trackedSpeechState = null;
  activeSpeechKind = kind || 'alert';
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsStart(activeSpeechKind);
  try {
    if (window.LabTtsNative) {
      if (typeof window.LabTtsNative.speakSegments === 'function') {
        if (window.LabTtsNative.speakSegments(JSON.stringify(list)) === 'OK') return true;
      }
      if (typeof window.LabTtsNative.speak === 'function') {
        const joined = list.map((s) => s.text).join('. ');
        if (window.LabTtsNative.speak(joined) === 'OK') return true;
      }
    }
  } catch (e) { /* rơi xuống Web Speech API */ }
  try {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') {
      const endedKind = activeSpeechKind;
      activeSpeechKind = '';
      if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
      return false;
    }
    window.speechSynthesis.cancel();
    const voices = typeof window.speechSynthesis.getVoices === 'function' ? (window.speechSynthesis.getVoices() || []) : [];
    const vi = voices.find((v) => v && v.lang && /^vi/i.test(v.lang));
    const playIdx = (idx) => {
      if (gen !== speakQueueGen || idx >= list.length) {
        const endedKind = activeSpeechKind;
        activeSpeechUtterance = null;
        activeSpeechKind = '';
        if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
        return;
      }
      const seg = list[idx];
      const u = new SpeechSynthesisUtterance(seg.text);
      u.lang = 'vi-VN';
      u.rate = seg.rate;
      u.volume = 1.0;
      if (vi) u.voice = vi;
      activeSpeechUtterance = u;
      let done = false;
      const advance = () => {
        if (done || gen !== speakQueueGen) return;
        done = true;
        if (idx + 1 >= list.length) {
          const endedKind = activeSpeechKind;
          activeSpeechUtterance = null;
          activeSpeechKind = '';
          if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
          return;
        }
        const delay = Math.max(0, seg.pauseMs || 0);
        if (delay > 0) speakQueueTimer = setTimeout(() => { speakQueueTimer = null; playIdx(idx + 1); }, delay);
        else playIdx(idx + 1);
      };
      u.onend = advance;
      u.onerror = advance;
      window.speechSynthesis.speak(u);
    };
    playIdx(0);
    return true;
  } catch (e) {
    const endedKind = activeSpeechKind;
    activeSpeechKind = '';
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
    return false;
  }
}

function speakText(text) {
  if (!text) return false;
  return speakSegments([{ text: String(text), pauseMs: 0, rate: 0.94 }]);
}

function speakDue(recs, nowMs) {
  try {
    if (!appMeta.speakDue || !recs.length) return;
    if (typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active && !voiceReleaseState.paused) return;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const toSpeak = recs.filter((r) => {
      const key = r.uid + '|' + r.timerEndsAt;
      if (acknowledgedDueKeys.has(key)) return false;
      const last = spokenDueAt.get(key);
      if (!last) return true;
      const overdueMs = now - new Date(r.timerEndsAt).getTime();
      return overdueMs <= 15 * 60000 && (now - last >= SPEAK_DUE_REPEAT_MS);
    });
    if (!toSpeak.length) return;
    const isRepeat = toSpeak.every((r) => spokenDueAt.has(r.uid + '|' + r.timerEndsAt));
    toSpeak.forEach((r) => spokenDueAt.set(r.uid + '|' + r.timerEndsAt, now));
    speakSegments(buildDueSpeechSegments(toSpeak, isRepeat, new Date(now)), 'alert');
  } catch (e) { /* thiết bị không đọc được: bỏ qua */ }
}

function overdueRecords(nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const overMs = (LAB_CONFIG.overdueMinutes || 60) * 60000;
  return store.getAll().filter((r) => {
    if (isDeferred(r) || isRejected(r)) return false;
    const st = store.statusOf(r);
    if (st !== 'no-result' && st !== 'pending-release') return false;
    return now - new Date(r.createdAt).getTime() > overMs;
  }).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

function checkSpeakOverdue(nowMs, alreadySpoke) {
  if (!appMeta.speakOverdue || alreadySpoke) return;
  if (typeof voiceReleaseState !== 'undefined' && voiceReleaseState.active && !voiceReleaseState.paused) return;
  if ($('summary-modal') && !$('summary-modal').classList.contains('hidden')) return;
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const ov = overdueRecords(now).filter((r) => !acknowledgedOverdueUids.has(r.uid));
  if (!ov.length) return;
  const hasNew = ov.some((r) => !spokenOverdueUids.has(r.uid));
  if (!hasNew && (now - lastOverdueSpokenAt < SPEAK_OVERDUE_REPEAT_MS)) return;
  ov.forEach((r) => spokenOverdueUids.add(r.uid));
  lastOverdueSpokenAt = now;
  speakSegments(buildOverdueSpeechSegments(ov, new Date(now)), 'alert');
}

function testSpeakVoice() {
  const now = new Date();
  const sampleIdSegs = buildTestIdSpeechSegments(currentAppDatePrefix(now) + '4734', { nowDate: now });
  const segs = [{ text: 'LabEntry kiểm tra giọng đọc tiếng Việt.', pauseMs: 380, rate: 0.94 }];
  sampleIdSegs.forEach((s, idx) => {
    const isLast = idx === sampleIdSegs.length - 1;
    segs.push({ text: (idx === 0 ? 'Mẫu ' : '') + s.text, pauseMs: isLast ? 520 : s.pauseMs, rate: s.rate });
  });
  segs.push(
    { text: 'Loại xét nghiệm: Máu ẩn.', pauseMs: 380, rate: 0.94 },
    { text: 'Tới giờ nhập kết quả.', pauseMs: 0, rate: 0.94 }
  );
  const ok = speakSegments(segs);
  if (!ok) toast('Thiết bị hoặc trình duyệt này chưa hỗ trợ đọc thành tiếng');
  else toast('Đang phát giọng đọc thử');
}

/* ---- 7) Phát hành liên tục bằng giọng đọc (v129) ---- */
const VR_OPTS_KEY = 'labentry.voicerelease.v1';
let voiceReleaseOpts = loadVoiceReleaseOpts();
let trackedTokenSeq = 0;
let voiceReleaseState = {
  active: false,
  paused: true,
  phase: 'idle', /* 'idle' | 'speaking' | 'countdown' | 'waiting' | 'done' */
  queueUids: [],
  index: 0,
  skippedUids: [],
  releasedCount: 0,
  undoStack: [],
  countdownTimer: null,
  countdownRemainMs: 0,
  countdownTotalMs: 5000,
  activeRowKey: '',
  activeSegs: [],
};

function defaultVoiceReleaseOpts() {
  return {
    typeId: '',
    autoRelease: true,
    rate: 0.9,
    idPauseMs: 2500,
    fieldPauseMs: 1200,
    countdownSec: 5,
    readAllFields: false,
    repeatId: false,
    loudBoost: true,
  };
}

function loadVoiceReleaseOpts() {
  try {
    const raw = JSON.parse(localStorage.getItem(VR_OPTS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const d = defaultVoiceReleaseOpts();
      return {
        typeId: typeof raw.typeId === 'string' ? raw.typeId : d.typeId,
        autoRelease: raw.autoRelease !== false,
        rate: [0.75, 0.9, 1.05].includes(Number(raw.rate)) ? Number(raw.rate) : d.rate,
        idPauseMs: [1500, 2500, 4000].includes(Number(raw.idPauseMs)) ? Number(raw.idPauseMs) : d.idPauseMs,
        fieldPauseMs: [800, 1200, 2200].includes(Number(raw.fieldPauseMs)) ? Number(raw.fieldPauseMs) : d.fieldPauseMs,
        countdownSec: [3, 5, 8].includes(Number(raw.countdownSec)) ? Number(raw.countdownSec) : d.countdownSec,
        readAllFields: raw.readAllFields === true,
        repeatId: raw.repeatId === true,
        loudBoost: raw.loudBoost !== false,
      };
    }
  } catch (e) {}
  return defaultVoiceReleaseOpts();
}

function saveVoiceReleaseOpts() {
  try { localStorage.setItem(VR_OPTS_KEY, JSON.stringify(voiceReleaseOpts)); } catch (e) {}
}

function formatResultValueForSpeech(val, field) {
  const raw = String(val == null ? '' : val).trim();
  if (field && field.type === 'chips') {
    if (!raw || raw === '(-)') return 'âm tính';
  }
  if (field && field.type === 'tick') {
    return raw ? 'đã có kết quả' : 'chưa có kết quả';
  }
  if (!raw || raw === '-' || raw === '—') return 'âm tính';
  return raw
    .replace(/\(\s*\+\+\+\s*\)/g, 'ba cộng')
    .replace(/\(\s*\+\+\s*\)/g, 'hai cộng')
    .replace(/\(\s*\+\s*\)/g, 'một cộng')
    .replace(/\(\s*\+\/-\s*\)/g, 'dương tính yếu')
    .replace(/\(\s*-\s*\)/g, 'âm tính')
    .replace(/(\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?)/g, '$1 đến $2')
    .replace(/\/QT\b/gi, ' trên quang trường')
    .replace(/\/VT\b/gi, ' trên vi trường')
    .replace(/≥|>=/g, ' lớn hơn hoặc bằng ')
    .replace(/≤|<=/g, ' nhỏ hơn hoặc bằng ')
    .replace(/>/g, ' lớn hơn ')
    .replace(/</g, ' nhỏ hơn ')
    .replace(/%/g, ' phần trăm')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isNegativeResultForSpeech(raw, field) {
  const s = String(raw == null ? '' : raw).trim();
  if (field && field.type === 'chips') return !s || s === '(-)' || /^âm\s*tính$/i.test(s);
  if (field && field.type === 'tick') return !s;
  return !s || s === '-' || s === '—' || /^âm\s*tính$/i.test(s);
}

function buildVoiceReleaseIdSegments(rec, opts) {
  const o = opts || voiceReleaseOpts;
  const rate = Number(o.rate) || 0.9;
  const idRate = Math.max(0.7, Math.min(1.15, rate * 0.92));
  const segs = [];
  const baseIdSegs = buildTestIdSpeechSegments(rec.testId, {
    recordDate: rec && rec.createdAt,
    nowDate: o.nowDate instanceof Date ? o.nowDate : new Date(),
    shortId: o.shortId,
  });
  const passes = o.repeatId ? 2 : 1;
  for (let p = 0; p < passes; p++) {
    baseIdSegs.forEach((s, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === baseIdSegs.length - 1;
      const prefix = isFirst ? (p === 0 ? 'Mẫu ' : 'Đọc lại ID: ') : '';
      let pause = s.pauseMs;
      if (isLast) {
        pause = (p === passes - 1) ? (Number(o.idPauseMs) || 2500) : 700;
      }
      segs.push({ text: prefix + s.text, pauseMs: pause, rate: s.isDate ? rate : idRate, rowKey: 'id' });
    });
  }
  return segs;
}

function buildVoiceReleaseSegments(rec, opts) {
  const o = opts || voiceReleaseOpts;
  const rate = Number(o.rate) || 0.9;
  const fieldPause = Number(o.fieldPauseMs) || 1200;
  const type = getTestType(rec.typeId);
  const fields = type ? (type.fields || []) : [];
  const segs = buildVoiceReleaseIdSegments(rec, o);
  if (!o.typeId && type && type.name) {
    segs.push({ text: 'Loại: ' + formatTypeNameForSpeech(type.name) + '.', pauseMs: Math.min(fieldPause, 1000), rate, rowKey: 'id' });
  }
  const rows = [];
  const readAll = !!o.readAllFields || fields.length <= 1;
  if (readAll) {
    fields.forEach((f) => {
      const raw = rec.results && rec.results[f.key];
      const neg = isNegativeResultForSpeech(raw, f);
      if (fields.length > 1 && f.type === 'text' && !String(raw == null ? '' : raw).trim()) return;
      const disp = fieldDisplayValue(rec, f);
      rows.push({ rowKey: f.key, label: f.label, display: disp, muted: neg });
      segs.push({
        text: f.label + ': ' + formatResultValueForSpeech(raw, f) + '.',
        pauseMs: fieldPause,
        rate,
        rowKey: f.key,
      });
    });
  } else {
    let omitted = 0;
    fields.forEach((f) => {
      const raw = rec.results && rec.results[f.key];
      if (isNegativeResultForSpeech(raw, f)) {
        omitted += 1;
        return;
      }
      const disp = fieldDisplayValue(rec, f);
      rows.push({ rowKey: f.key, label: f.label, display: disp, muted: false });
      segs.push({
        text: f.label + ': ' + formatResultValueForSpeech(raw, f) + '.',
        pauseMs: fieldPause,
        rate,
        rowKey: f.key,
      });
    });
    if (rows.length === 0 && fields.length > 0) {
      rows.push({ rowKey: 'rest-neg', label: 'Tất cả chỉ số', display: 'Âm tính', muted: true });
      segs.push({ text: 'Tất cả các chỉ số đều âm tính.', pauseMs: 400, rate, rowKey: 'rest-neg' });
    } else if (omitted > 0) {
      rows.push({ rowKey: 'rest-neg', label: 'Các chỉ số khác (' + omitted + ')', display: 'Âm tính', muted: true });
      segs.push({ text: 'Các chỉ số khác âm tính.', pauseMs: 400, rate, rowKey: 'rest-neg' });
    }
  }
  if (rec.note && rec.note.trim()) {
    segs.push({ text: 'Ghi chú: ' + rec.note.trim() + '.', pauseMs: 300, rate, rowKey: 'note' });
  }
  if (segs.length) segs[segs.length - 1].pauseMs = 0;
  return { segments: segs, rows };
}

function speakSegmentsTracked(segments, callbacks, opts) {
  const cb = callbacks || {};
  const boostVolume = (opts && typeof opts.boostVolume === 'boolean') ? opts.boostVolume : (voiceReleaseOpts.loudBoost !== false);
  const list = Array.isArray(segments)
    ? segments.map((s) => ({
      text: String(s && s.text || '').trim(),
      pauseMs: Number(s && s.pauseMs) || 0,
      rate: Number(s && s.rate) || 0.9,
      rowKey: s && s.rowKey ? String(s.rowKey) : '',
    })).filter((s) => s.text)
    : [];
  if (!list.length) return false;
  if (typeof stopThemeMusic === 'function') stopThemeMusic(0.08);
  if (speakQueueTimer) { clearTimeout(speakQueueTimer); speakQueueTimer = null; }
  speakQueueGen += 1;
  const gen = speakQueueGen;
  activeSpeechUtterance = null;
  trackedSpeechState = null;
  activeSpeechKind = (opts && opts.kind) ? String(opts.kind) : 'release';
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsStart(activeSpeechKind);
  const token = 'vr-' + (++trackedTokenSeq);
  trackedSpeechState = {
    token,
    onSegStart: (idx) => {
      const seg = list[idx];
      if (cb.onSegStart) cb.onSegStart(idx, seg ? seg.rowKey : '');
    },
    onDone: () => { if (cb.onDone) cb.onDone(); },
    onError: () => { if (cb.onError) cb.onError(); },
  };
  try {
    if (window.LabTtsNative && typeof window.LabTtsNative.speakSegmentsTracked === 'function') {
      const r = window.LabTtsNative.speakSegmentsTracked(JSON.stringify(list), token, boostVolume);
      if (r === 'OK') return true;
    }
  } catch (e) {}
  try {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') {
      const endedKind = activeSpeechKind;
      trackedSpeechState = null;
      activeSpeechKind = '';
      if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
      return false;
    }
    window.speechSynthesis.cancel();
    const voices = typeof window.speechSynthesis.getVoices === 'function' ? (window.speechSynthesis.getVoices() || []) : [];
    const vi = voices.find((v) => v && v.lang && /^vi/i.test(v.lang));
    const playIdx = (idx) => {
      if (gen !== speakQueueGen || !trackedSpeechState || trackedSpeechState.token !== token) return;
      if (idx >= list.length) {
        const endedKind = activeSpeechKind;
        const doneCb = trackedSpeechState.onDone;
        trackedSpeechState = null;
        activeSpeechKind = '';
        activeSpeechUtterance = null;
        if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
        if (doneCb) doneCb();
        return;
      }
      const seg = list[idx];
      if (trackedSpeechState.onSegStart) trackedSpeechState.onSegStart(idx, seg.rowKey);
      const u = new SpeechSynthesisUtterance(seg.text);
      u.lang = 'vi-VN';
      u.rate = seg.rate;
      u.volume = 1.0;
      if (vi) u.voice = vi;
      activeSpeechUtterance = u;
      let advanced = false;
      const advance = () => {
        if (advanced || gen !== speakQueueGen || !trackedSpeechState || trackedSpeechState.token !== token) return;
        advanced = true;
        if (idx + 1 >= list.length) {
          const delayEnd = Math.max(0, seg.pauseMs || 0);
          if (delayEnd > 0) speakQueueTimer = setTimeout(() => { speakQueueTimer = null; playIdx(idx + 1); }, delayEnd);
          else playIdx(idx + 1);
          return;
        }
        const delay = Math.max(0, seg.pauseMs || 0);
        if (delay > 0) speakQueueTimer = setTimeout(() => { speakQueueTimer = null; playIdx(idx + 1); }, delay);
        else playIdx(idx + 1);
      };
      u.onend = advance;
      u.onerror = advance;
      window.speechSynthesis.speak(u);
    };
    playIdx(0);
    return true;
  } catch (e) {
    const endedKind = activeSpeechKind;
    trackedSpeechState = null;
    activeSpeechKind = '';
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onTtsEnd(endedKind);
    return false;
  }
}

function vrPendingRecords(typeId) {
  return store.getAll()
    .filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'pending-release' && (!typeId || r.typeId === typeId))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

function vrAdvanceValidIndex() {
  const q = voiceReleaseState.queueUids;
  while (voiceReleaseState.index < q.length) {
    const rec = store.getByUid(q[voiceReleaseState.index]);
    if (rec && !isDeferred(rec) && !isRejected(rec) && store.statusOf(rec) === 'pending-release') {
      return rec;
    }
    voiceReleaseState.index += 1;
  }
  return null;
}

function clearVrCountdown() {
  if (voiceReleaseState.countdownTimer) {
    clearInterval(voiceReleaseState.countdownTimer);
    voiceReleaseState.countdownTimer = null;
  }
  voiceReleaseState.countdownRemainMs = 0;
}

function highlightVrRow(rowKey) {
  voiceReleaseState.activeRowKey = rowKey || '';
  const view = $('view-voicerelease');
  if (!view) return;
  view.querySelectorAll('[data-vr-row]').forEach((el) => {
    el.classList.toggle('vr-row-active', !!rowKey && el.dataset.vrRow === rowKey);
  });
}

function updateVrCountdownUi() {
  const wrap = $('vr-countdown-wrap');
  const txt = $('vr-countdown-text');
  const bar = $('vr-countdown-bar');
  if (!wrap || !txt || !bar) return;
  const active = voiceReleaseState.phase === 'countdown';
  wrap.classList.toggle('hidden', !active);
  if (!active) return;
  const total = Math.max(1000, voiceReleaseState.countdownTotalMs || 5000);
  const rem = Math.max(0, voiceReleaseState.countdownRemainMs);
  txt.textContent = 'Tự phát hành sau ' + (rem / 1000).toFixed(1) + ' giây (chạm Tạm dừng hoặc Bỏ qua để hủy)...';
  bar.style.width = Math.max(0, Math.min(100, (rem / total) * 100)).toFixed(1) + '%';
}

function renderVoiceReleaseView() {
  const view = $('view-voicerelease');
  if (!view) return;
  const allPending = vrPendingRecords('');
  const typeSel = $('vr-type');
  if (typeSel) {
    const counts = new Map();
    allPending.forEach((r) => counts.set(r.typeId, (counts.get(r.typeId) || 0) + 1));
    let html = '<option value="">Tất cả loại (' + allPending.length + ')</option>';
    getTestTypes().forEach((t) => {
      const c = counts.get(t.id) || 0;
      if (c > 0 || voiceReleaseOpts.typeId === t.id) {
        html += '<option value="' + esc(t.id) + '">' + esc(t.name) + ' (' + c + ')</option>';
      }
    });
    if (typeSel.innerHTML !== html) typeSel.innerHTML = html;
    typeSel.value = voiceReleaseOpts.typeId || '';
  }
  if ($('vr-mode')) $('vr-mode').value = voiceReleaseOpts.autoRelease ? 'auto' : 'manual';
  if ($('vr-rate')) $('vr-rate').value = String(voiceReleaseOpts.rate);
  if ($('vr-id-pause')) $('vr-id-pause').value = String(voiceReleaseOpts.idPauseMs);
  if ($('vr-field-pause')) $('vr-field-pause').value = String(voiceReleaseOpts.fieldPauseMs);
  if ($('vr-countdown')) $('vr-countdown').value = String(voiceReleaseOpts.countdownSec);
  if ($('vr-read-all')) $('vr-read-all').checked = !!voiceReleaseOpts.readAllFields;
  if ($('vr-repeat-id')) $('vr-repeat-id').checked = !!voiceReleaseOpts.repeatId;
  if ($('vr-loud-boost')) $('vr-loud-boost').checked = voiceReleaseOpts.loudBoost !== false;
  if ($('vr-voice-cmd')) $('vr-voice-cmd').checked = appMeta.vrVoiceControl !== false;

  const rec = vrAdvanceValidIndex();
  const qLen = voiceReleaseState.queueUids.length;
  if ($('vr-progress')) {
    $('vr-progress').textContent = rec ? ((voiceReleaseState.index + 1) + '/' + qLen) : (qLen + '/' + qLen);
  }
  if ($('vr-session-stats')) {
    $('vr-session-stats').textContent = 'Đã PH: ' + voiceReleaseState.releasedCount
      + (voiceReleaseState.skippedUids.length ? ' · Bỏ qua: ' + voiceReleaseState.skippedUids.length : '');
  }

  const card = $('vr-card');
  const empty = $('vr-empty');
  if (card) card.classList.toggle('hidden', !rec);
  if (empty) empty.classList.toggle('hidden', !!rec);

  const playBtn = $('btn-vr-play');
  const nextBtn = $('btn-vr-release-next');
  const repIdBtn = $('btn-vr-replay-id');
  const repBtn = $('btn-vr-replay');
  const skipBtn = $('btn-vr-skip');
  const undoBtn = $('btn-vr-undo');
  if (undoBtn) undoBtn.disabled = voiceReleaseState.undoStack.length === 0;

  if (!rec) {
    if ($('vr-status')) $('vr-status').textContent = 'Đã xong danh sách';
    if ($('vr-empty-msg')) {
      $('vr-empty-msg').textContent = voiceReleaseState.releasedCount || voiceReleaseState.skippedUids.length
        ? ('Đã hoàn thành! Phát hành ' + voiceReleaseState.releasedCount + ' mẫu'
          + (voiceReleaseState.skippedUids.length ? ', bỏ qua ' + voiceReleaseState.skippedUids.length + ' mẫu.' : '.'))
        : 'Không còn mẫu nào đang chờ phát hành.';
    }
    [playBtn, nextBtn, repIdBtn, repBtn, skipBtn].forEach((b) => { if (b) b.disabled = true; });
    updateVrCountdownUi();
    return;
  }

  [playBtn, nextBtn, repIdBtn, repBtn, skipBtn].forEach((b) => { if (b) b.disabled = false; });
  const type = getTestType(rec.typeId);
  const built = buildVoiceReleaseSegments(rec, voiceReleaseOpts);
  voiceReleaseState.activeSegs = built.segments;

  const idRow = $('vr-id-row');
  if (idRow) {
    const s = String(rec.testId || '');
    const idHtml = s.length >= 8
      ? ('<span class="vr-id-head">' + esc(s.slice(0, -4)) + '</span><span class="vr-id-tail">' + esc(s.slice(-4)) + '</span>')
      : esc(s);
    const dateInfo = parseSampleSpeechDate(rec.testId, rec.createdAt, new Date());
    const datePill = ((dateInfo.kind === 'dated10' || dateInfo.kind === 'id4') && !dateInfo.sameDay && dateInfo.dateLabel)
      ? '<span class="vr-date-pill">📅 ' + esc(dateInfo.dateLabel) + '</span>'
      : '';
    idRow.innerHTML = '<div class="vr-id-big">' + idHtml + '</div>'
      + '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">'
      + (rec.urgent ? '<span class="urgent-tag">KHẨN</span>' : '')
      + datePill
      + '<span class="vr-type-pill">' + esc(type ? type.name : rec.typeId) + '</span></div>';
  }
  const fieldsEl = $('vr-fields');
  if (fieldsEl) {
    fieldsEl.innerHTML = built.rows.map((row) =>
      '<div class="vr-field-row' + (row.muted ? ' vr-row-muted' : '') + '" data-vr-row="' + esc(row.rowKey) + '">'
      + '<span class="vr-field-lbl">' + esc(row.label) + '</span>'
      + '<span class="vr-field-val">' + esc(row.display) + '</span></div>'
    ).join('');
  }
  const noteEl = $('vr-note');
  if (noteEl) {
    const hasNote = !!(rec.note && rec.note.trim());
    noteEl.classList.toggle('hidden', !hasNote);
    noteEl.innerHTML = hasNote ? ('<b>Ghi chú:</b> ' + esc(rec.note.trim())) : '';
  }
  highlightVrRow(voiceReleaseState.activeRowKey);
  updateVrCountdownUi();

  const stMap = {
    speaking: '🔊 Đang đọc kết quả...',
    countdown: '⏳ Đọc xong — sắp tự phát hành...',
    waiting: '✋ Đọc xong — bấm "Phát hành & Tiếp"',
    idle: voiceReleaseState.releasedCount || voiceReleaseState.index > 0
      ? '⏸ Đang tạm dừng — bấm "Tiếp tục"'
      : '⏸ Sẵn sàng — bấm "Bắt đầu đọc"',
  };
  if ($('vr-status')) $('vr-status').textContent = stMap[voiceReleaseState.phase] || 'Sẵn sàng';
  if (playBtn) {
    playBtn.textContent = !voiceReleaseState.paused
      ? '⏸ Tạm dừng'
      : ((voiceReleaseState.releasedCount > 0 || voiceReleaseState.index > 0) ? '▶ Tiếp tục' : '▶ Bắt đầu đọc');
  }
}

function pauseVoiceRelease(msg) {
  clearVrCountdown();
  stopSpeaking();
  voiceReleaseState.paused = true;
  if (voiceReleaseState.phase !== 'done') voiceReleaseState.phase = 'idle';
  highlightVrRow('');
  manageWakeLock();
  renderVoiceReleaseView();
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase(voiceReleaseState.phase);
  if (msg) toast(msg);
}

function stopVoiceRelease(silent) {
  clearVrCountdown();
  if (activeSpeechKind === 'release') stopSpeaking();
  voiceReleaseState.active = false;
  voiceReleaseState.paused = true;
  voiceReleaseState.phase = 'idle';
  highlightVrRow('');
  manageWakeLock();
  if (!silent) renderVoiceReleaseView();
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase('stopped');
}

function startVrCountdown(uid) {
  clearVrCountdown();
  const total = (Number(voiceReleaseOpts.countdownSec) || 5) * 1000;
  voiceReleaseState.phase = 'countdown';
  voiceReleaseState.countdownTotalMs = total;
  voiceReleaseState.countdownRemainMs = total;
  renderVoiceReleaseView();
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase('countdown');
  const startedAt = Date.now();
  voiceReleaseState.countdownTimer = setInterval(() => {
    if (!voiceReleaseState.active || voiceReleaseState.paused || voiceReleaseState.phase !== 'countdown') {
      clearVrCountdown();
      return;
    }
    const rem = total - (Date.now() - startedAt);
    voiceReleaseState.countdownRemainMs = Math.max(0, rem);
    updateVrCountdownUi();
    if (rem <= 0) {
      clearVrCountdown();
      const cur = vrAdvanceValidIndex();
      if (cur && cur.uid === uid) releaseCurrentVoiceSample(true);
    }
  }, 100);
}

function speakCurrentVoiceSample(onlyId) {
  const rec = vrAdvanceValidIndex();
  if (!rec) {
    clearVrCountdown();
    voiceReleaseState.paused = true;
    voiceReleaseState.phase = 'done';
    manageWakeLock();
    renderVoiceReleaseView();
    return;
  }
  clearVrCountdown();
  stopSpeaking();
  voiceReleaseState.paused = false;
  voiceReleaseState.phase = 'speaking';
  highlightVrRow('id');
  manageWakeLock();
  renderVoiceReleaseView();
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase('speaking');

  const segs = onlyId
    ? buildVoiceReleaseIdSegments(rec, Object.assign({}, voiceReleaseOpts, { idPauseMs: 0 }))
    : buildVoiceReleaseSegments(rec, voiceReleaseOpts).segments;

  const ok = speakSegmentsTracked(segs, {
    onSegStart: (idx, rowKey) => {
      if (!voiceReleaseState.active || voiceReleaseState.paused) return;
      highlightVrRow(rowKey || 'id');
    },
    onDone: () => {
      if (!voiceReleaseState.active || voiceReleaseState.paused) return;
      const cur = vrAdvanceValidIndex();
      if (!cur || cur.uid !== rec.uid) { renderVoiceReleaseView(); return; }
      highlightVrRow('');
      if (onlyId) {
        voiceReleaseState.phase = 'waiting';
        renderVoiceReleaseView();
        if ($('vr-status')) $('vr-status').textContent = '🔁 Đã đọc lại ID — bấm "Đọc lại mẫu" hoặc "Phát hành & Tiếp"';
        if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase('waiting');
        return;
      }
      if (voiceReleaseOpts.autoRelease) startVrCountdown(rec.uid);
      else {
        voiceReleaseState.phase = 'waiting';
        renderVoiceReleaseView();
        if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase('waiting');
      }
    },
    onError: () => {
      pauseVoiceRelease('Thiết bị chưa hỗ trợ đọc thành tiếng — hãy kiểm tra TTS tiếng Việt');
    },
  });
  if (!ok) {
    pauseVoiceRelease('Thiết bị chưa hỗ trợ đọc thành tiếng');
  }
}

function releaseCurrentVoiceSample(autoAdvanceSpeak) {
  clearVrCountdown();
  stopSpeaking();
  highlightVrRow('');
  const rec = vrAdvanceValidIndex();
  if (!rec) { renderVoiceReleaseView(); return false; }
  if (!requireOperator('phát hành bằng giọng đọc')) {
    pauseVoiceRelease('');
    return false;
  }
  const res = store.update(rec.uid, {
    releaseAt: new Date().toISOString(),
    releaser: currentOperator,
    deferReason: '', deferNote: '', deferAt: null,
    rejectReason: '', rejectNote: '', rejectAt: null,
  });
  if (!res.ok) {
    pauseVoiceRelease(res.errors.join('. '));
    return false;
  }
  acknowledgeOverdueSample(res.record.uid, true);
  audit('release', 'Phát hành liên tục bằng giọng đọc', res.record);
  beepOk();
  noteActivity();
  syncNativeAlarms();
  voiceReleaseState.undoStack.push({ uid: rec.uid });
  voiceReleaseState.releasedCount += 1;
  voiceReleaseState.index += 1;
  toast('Đã phát hành ' + rec.testId);

  const nextRec = vrAdvanceValidIndex();
  if (!nextRec) {
    voiceReleaseState.paused = true;
    voiceReleaseState.phase = 'done';
    manageWakeLock();
    renderVoiceReleaseView();
    return true;
  }
  if (autoAdvanceSpeak) {
    speakCurrentVoiceSample(false);
  } else {
    voiceReleaseState.phase = 'idle';
    renderVoiceReleaseView();
  }
  return true;
}

function skipCurrentVoiceSample() {
  clearVrCountdown();
  const wasRunning = !voiceReleaseState.paused;
  stopSpeaking();
  highlightVrRow('');
  const rec = vrAdvanceValidIndex();
  if (!rec) { renderVoiceReleaseView(); return; }
  voiceReleaseState.skippedUids.push(rec.uid);
  voiceReleaseState.index += 1;
  toast('Đã bỏ qua ' + rec.testId);
  const nextRec = vrAdvanceValidIndex();
  if (!nextRec) {
    voiceReleaseState.paused = true;
    voiceReleaseState.phase = 'done';
    manageWakeLock();
    renderVoiceReleaseView();
    return;
  }
  if (wasRunning) speakCurrentVoiceSample(false);
  else {
    voiceReleaseState.phase = 'idle';
    renderVoiceReleaseView();
  }
}

function undoLastVoiceRelease() {
  if (!voiceReleaseState.undoStack.length) return;
  if (!requireOperator('hoàn tác phát hành')) return;
  clearVrCountdown();
  stopSpeaking();
  highlightVrRow('');
  const last = voiceReleaseState.undoStack.pop();
  const rec = store.getByUid(last.uid);
  if (!rec || store.statusOf(rec) !== 'released') {
    toast('Không thể hoàn tác mẫu này');
    renderVoiceReleaseView();
    return;
  }
  const res = store.update(rec.uid, { releaseAt: null, releaser: '' });
  if (!res.ok) {
    toast(res.errors.join('. '));
    renderVoiceReleaseView();
    return;
  }
  audit('unrelease', 'Hoàn tác phát hành bằng giọng đọc', res.record);
  noteActivity();
  syncNativeAlarms();
  voiceReleaseState.releasedCount = Math.max(0, voiceReleaseState.releasedCount - 1);
  if (voiceReleaseState.queueUids[voiceReleaseState.index] !== rec.uid) {
    voiceReleaseState.queueUids.splice(voiceReleaseState.index, 0, rec.uid);
  }
  voiceReleaseState.paused = true;
  voiceReleaseState.phase = 'idle';
  manageWakeLock();
  renderVoiceReleaseView();
  toast('Đã hoàn tác phát hành ' + rec.testId);
}

function openVoiceRelease() {
  if (!requireOperator('phát hành bằng giọng đọc')) return;
  const list = vrPendingRecords(voiceReleaseOpts.typeId);
  if (!list.length && voiceReleaseOpts.typeId) {
    voiceReleaseOpts.typeId = '';
    saveVoiceReleaseOpts();
  }
  const finalQueue = vrPendingRecords(voiceReleaseOpts.typeId);
  if (!finalQueue.length) {
    toast('Không có mẫu nào đang chờ phát hành');
    return;
  }
  stopAlertSpeech();
  clearVrCountdown();
  voiceReleaseState = {
    active: true,
    paused: true,
    phase: 'idle',
    queueUids: finalQueue.map((r) => r.uid),
    index: 0,
    skippedUids: [],
    releasedCount: 0,
    undoStack: [],
    countdownTimer: null,
    countdownRemainMs: 0,
    countdownTotalMs: (Number(voiceReleaseOpts.countdownSec) || 5) * 1000,
    activeRowKey: '',
    activeSegs: [],
  };
  switchView('voicerelease');
  renderVoiceReleaseView();
}

function bindVoiceRelease() {
  if ($('btn-voice-release')) $('btn-voice-release').addEventListener('click', openVoiceRelease);
  if ($('btn-vr-back')) $('btn-vr-back').addEventListener('click', () => { stopVoiceRelease(true); switchView('manage'); setManagePanel('pending'); });
  if ($('btn-vr-empty-back')) $('btn-vr-empty-back').addEventListener('click', () => { stopVoiceRelease(true); switchView('manage'); setManagePanel('pending'); });
  if ($('vr-type')) {
    $('vr-type').addEventListener('change', () => {
      voiceReleaseOpts.typeId = $('vr-type').value || '';
      saveVoiceReleaseOpts();
      clearVrCountdown();
      stopSpeaking();
      voiceReleaseState.paused = true;
      voiceReleaseState.phase = 'idle';
      voiceReleaseState.queueUids = vrPendingRecords(voiceReleaseOpts.typeId).map((r) => r.uid);
      voiceReleaseState.index = 0;
      highlightVrRow('');
      renderVoiceReleaseView();
    });
  }
  if ($('vr-mode')) {
    $('vr-mode').addEventListener('change', () => {
      voiceReleaseOpts.autoRelease = $('vr-mode').value !== 'manual';
      saveVoiceReleaseOpts();
      if (!voiceReleaseOpts.autoRelease && voiceReleaseState.phase === 'countdown') {
        clearVrCountdown();
        voiceReleaseState.phase = 'waiting';
      }
      renderVoiceReleaseView();
    });
  }
  [
    ['vr-rate', 'rate', Number],
    ['vr-id-pause', 'idPauseMs', Number],
    ['vr-field-pause', 'fieldPauseMs', Number],
    ['vr-countdown', 'countdownSec', Number],
  ].forEach(([id, key, conv]) => {
    if ($(id)) {
      $(id).addEventListener('change', () => {
        voiceReleaseOpts[key] = conv($(id).value);
        saveVoiceReleaseOpts();
        renderVoiceReleaseView();
      });
    }
  });
  if ($('vr-read-all')) {
    $('vr-read-all').addEventListener('change', () => {
      voiceReleaseOpts.readAllFields = $('vr-read-all').checked;
      saveVoiceReleaseOpts();
      renderVoiceReleaseView();
    });
  }
  if ($('vr-repeat-id')) {
    $('vr-repeat-id').addEventListener('change', () => {
      voiceReleaseOpts.repeatId = $('vr-repeat-id').checked;
      saveVoiceReleaseOpts();
      renderVoiceReleaseView();
    });
  }
  if ($('vr-loud-boost')) {
    $('vr-loud-boost').addEventListener('change', () => {
      voiceReleaseOpts.loudBoost = $('vr-loud-boost').checked;
      saveVoiceReleaseOpts();
      renderVoiceReleaseView();
    });
  }
  if ($('vr-voice-cmd')) {
    $('vr-voice-cmd').addEventListener('change', () => {
      appMeta.vrVoiceControl = $('vr-voice-cmd').checked;
      saveMeta();
      renderVoiceReleaseView();
      if (window.LabVoiceCtrl) window.LabVoiceCtrl.onVoiceReleasePhase(voiceReleaseState.phase);
      toast(appMeta.vrVoiceControl ? 'Đã bật nghe khẩu lệnh khi phát hành giọng đọc' : 'Đã tắt nghe khẩu lệnh trên màn hình này');
    });
  }
  if ($('btn-vr-play')) {
    $('btn-vr-play').addEventListener('click', () => {
      if (!voiceReleaseState.paused) pauseVoiceRelease('');
      else speakCurrentVoiceSample(false);
    });
  }
  if ($('btn-vr-release-next')) {
    $('btn-vr-release-next').addEventListener('click', () => {
      releaseCurrentVoiceSample(!voiceReleaseState.paused);
    });
  }
  if ($('btn-vr-replay-id')) {
    $('btn-vr-replay-id').addEventListener('click', () => speakCurrentVoiceSample(true));
  }
  if ($('btn-vr-replay')) {
    $('btn-vr-replay').addEventListener('click', () => speakCurrentVoiceSample(false));
  }
  if ($('btn-vr-skip')) $('btn-vr-skip').addEventListener('click', skipCurrentVoiceSample);
  if ($('btn-vr-undo')) $('btn-vr-undo').addEventListener('click', undoLastVoiceRelease);
  document.addEventListener('keydown', (e) => {
    if (!voiceReleaseState.active || $('view-voicerelease').classList.contains('hidden')) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (voiceReleaseState.phase === 'waiting' || voiceReleaseState.phase === 'countdown') {
        releaseCurrentVoiceSample(true);
      } else if (!voiceReleaseState.paused) {
        pauseVoiceRelease('');
      } else {
        speakCurrentVoiceSample(false);
      }
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      speakCurrentVoiceSample(false);
    } else if (e.code === 'KeyI') {
      e.preventDefault();
      speakCurrentVoiceSample(true);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      skipCurrentVoiceSample();
    }
  });
}

/* ---- 3) Bàn giao ca ---- */
function handoverRecords() {
  const all = store.getAll();
  /* Thứ tự tiếp nhận (v50): nhận trước lên đầu cả hai nhóm; khẩn không nhảy đầu */
  const byIntake = (a, b) => (a.createdAt < b.createdAt ? -1 : 1);
  return {
    /* F37: mẫu hẹn lại bàn giao ở trang riêng, không lẫn vào bàn giao ca chính */
    noresult: all.filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'no-result').sort(byIntake),
    pending: all.filter((r) => !isDeferred(r) && !isRejected(r) && store.statusOf(r) === 'pending-release').sort(byIntake),
  };
}

function handoverLine(r) {
  const type = getTestType(r.typeId);
  return (r.urgent ? '🔴 KHẨN · ' : '') + r.testId + ' — ' + (type ? type.name : r.typeId) +
    ' — nhận ' + fmtList(r.createdAt) + ' — đã chờ ' + fmtWait(r.createdAt) +
    (r.receiver ? ' — KTV nhận: ' + r.receiver : '');
}

function buildHandoverText() {
  const h = handoverRecords();
  const lines = [
    'BÀN GIAO CA — LabEntry',
    'Lập lúc: ' + fmtFull(new Date().toISOString()),
    'KTV trực: ' + (currentOperator || '(chưa chọn)'),
    'Tổng số mẫu chưa xong: ' + (h.noresult.length + h.pending.length),
    '',
    'CHƯA KẾT QUẢ (' + h.noresult.length + '):',
  ];
  h.noresult.forEach((r, i) => lines.push((i + 1) + '. ' + handoverLine(r)));
  if (!h.noresult.length) lines.push('(không có)');
  lines.push('', 'CHỜ PHÁT HÀNH (' + h.pending.length + '):');
  h.pending.forEach((r, i) => lines.push((i + 1) + '. ' + handoverLine(r)));
  if (!h.pending.length) lines.push('(không có)');
  return lines.join('\n');
}

function renderHandover() {
  const h = handoverRecords();
  $('handover-counts').textContent = 'Chưa kết quả: ' + h.noresult.length + ' · Chờ phát hành: ' + h.pending.length + ' · Tổng bàn giao: ' + (h.noresult.length + h.pending.length);
  const rowHtml = (r) => {
    const status = store.statusOf(r);
    return '<li class="record-item st-' + status + (r.urgent ? ' urgent' : '') + '"><div class="record-main">' +
      '<div class="record-id">' + esc(r.testId) + (r.urgent ? '<span class="urgent-tag">KHẨN</span>' : '') + '</div>' +
      '<div class="record-type">' + esc((getTestType(r.typeId) || {}).name || r.typeId) + '</div></div>' +
      '<div class="record-side"><span class="record-time">' + esc(fmtList(r.createdAt)) + '</span>' +
      '<span class="status-tag ' + status + '">' + STATUS_LABEL[status] + '</span>' +
      '<span class="record-time">Đã chờ ' + esc(fmtWait(r.createdAt)) + '</span></div></li>';
  };
  $('handover-list-noresult').innerHTML = h.noresult.map(rowHtml).join('');
  $('handover-list-pending').innerHTML = h.pending.map(rowHtml).join('');
  $('handover-empty-noresult').classList.toggle('hidden', h.noresult.length > 0);
  $('handover-empty-pending').classList.toggle('hidden', h.pending.length > 0);
  $('handover-text').value = buildHandoverText();
}

async function copyHandover() {
  const text = $('handover-text').value;
  try {
    await navigator.clipboard.writeText(text);
    toast('Đã sao chép danh sách bàn giao');
    return;
  } catch (e) { /* clipboard không sẵn (ngữ cảnh không an toàn): dùng đường dự phòng */ }
  $('handover-text').select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { /* bỏ qua */ }
  toast(ok ? 'Đã sao chép danh sách bàn giao' : 'Hãy bôi đen nội dung và sao chép thủ công');
}

function printHandover() {
  const h = handoverRecords();
  const rows = h.noresult.concat(h.pending).map((r, i) =>
    '<tr><td>' + (i + 1) + '</td><td>' + esc(r.testId) + (r.urgent ? ' (KHẨN)' : '') + '</td><td>' +
    esc((getTestType(r.typeId) || {}).name || r.typeId) + '</td><td>' + STATUS_LABEL[store.statusOf(r)] + '</td><td>' +
    esc(fmtList(r.createdAt)) + '</td><td>' + esc(fmtWait(r.createdAt)) + '</td></tr>').join('');
  const pa = $('print-area');
  pa.innerHTML = '<div class="ho-sheet"><h1>DANH SÁCH BÀN GIAO CA</h1>' +
    '<p>Lập lúc: ' + esc(fmtFull(new Date().toISOString())) + ' · KTV trực: ' + esc(currentOperator || '(chưa chọn)') +
    ' · Tổng số mẫu chưa xong: ' + (h.noresult.length + h.pending.length) + '</p>' +
    '<table><thead><tr><th>STT</th><th>ID Xét Nghiệm</th><th>Loại xét nghiệm</th><th>Trạng thái</th><th>Nhận lúc</th><th>Đã chờ</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>';
  /* Đánh dấu #print-area đang giữ tờ bàn giao và GIỮ NGUYÊN như vậy cho tới
     lần dựng tờ kế tiếp (F30): adapter in của Android dựng trang in bất đồng
     bộ, có thể nhiều lượt (mở hộp thoại, đổi khổ giấy...) — cơ chế cũ khôi
     phục nội dung cũ theo afterprint + cờ hẹn giờ 3 giây khiến một lượt dựng
     muộn đọc phải tờ kết quả -> in bàn giao ra danh sách kết quả (Minh gặp
     trên APK 2026-11-08). Giờ beforeprint chỉ dựng lại tờ kết quả khi
     printAreaKind đang là 'results'; trên trình duyệt, afterprint dựng lại
     tờ kết quả sau khi in bàn giao xong (xem listener ở phần khởi tạo). */
  printAreaKind = 'handover';
  printSheet();
}

/* ================= Hẹn lại mẫu: hộp thoại + trang riêng (F37) ================= */
let deferUid = null;
function openDeferModal(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return;
  if (!requireOperator('đánh dấu hẹn lại')) return;
  deferUid = uid;
  $('defer-title').textContent = 'Hẹn lại mẫu ' + rec.testId;
  const cur = rec.deferReason || 'hut-mau';
  document.querySelectorAll('input[name="defer-reason"]').forEach((el) => { el.checked = el.value === cur; });
  $('defer-note').value = rec.deferNote || '';
  $('btn-defer-clear').classList.toggle('hidden', !isDeferred(rec));
  closeSummary();
  $('defer-modal').classList.remove('hidden');
}
function closeDeferModal() { $('defer-modal').classList.add('hidden'); deferUid = null; }
function saveDefer() {
  if (!deferUid) return;
  const rec = store.getByUid(deferUid);
  if (!rec) { closeDeferModal(); return; }
  const sel = document.querySelector('input[name="defer-reason"]:checked');
  const reason = sel ? sel.value : 'hut-mau';
  const note = $('defer-note').value.trim();
  /* Hẹn lại thì tắt luôn đồng hồ đếm ngược: mẫu không còn "tới giờ nhập
     kết quả" nữa, chuông native trên điện thoại cũng được gỡ (sync bên dưới) */
  const res = store.update(deferUid, { deferReason: reason, deferNote: note, deferAt: new Date().toISOString(), timerEndsAt: null });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  audit('defer', DEFER_REASONS[reason] + (note ? ' — ' + note : ''), res.record);
  syncNativeAlarms();
  closeDeferModal();
  toast('Đã hẹn lại mẫu ' + rec.testId + ' — ' + DEFER_REASONS[reason]);
  refreshCurrent();
}
function clearDefer(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return;
  if (!requireOperator('bỏ hẹn lại')) return;
  const res = store.update(uid, { deferReason: '', deferNote: '', deferAt: null });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  audit('undefer', '', res.record);
  closeDeferModal();
  toast('Đã bỏ hẹn lại mẫu ' + rec.testId + ' — mẫu quay lại danh sách chờ');
  refreshCurrent();
}

let deferredFilter = 'all'; /* 'today' | 'past' | 'all' */
const deferredSel = new Set();
function deferredFiltered() {
  const all = deferredRecords();
  const tk = todayKey();
  if (deferredFilter === 'today') return all.filter((r) => LabStore.localDayKey(new Date(r.createdAt)) === tk);
  if (deferredFilter === 'past') return all.filter((r) => LabStore.localDayKey(new Date(r.createdAt)) < tk);
  return all;
}
function deferredHandoverSet() {
  const list = deferredFiltered();
  const picked = list.filter((r) => deferredSel.has(r.uid));
  return picked.length ? picked : list;
}
function deferredLine(r) {
  const type = getTestType(r.typeId);
  return r.testId + ' — ' + (type ? type.name : r.typeId) +
    ' — Lý do: ' + deferReasonLabel(r) + (r.deferNote ? ' (' + r.deferNote + ')' : '') +
    ' — Nhận: ' + fmtList(r.createdAt) +
    ' — Trạng thái gốc: ' + STATUS_LABEL[store.statusOf(r)];
}
function buildDeferredText(recs) {
  const lines = [
    'BÀN GIAO MẪU HẸN LẠI — LabEntry',
    'Lập lúc: ' + fmtFull(new Date().toISOString()),
    'KTV trực: ' + (currentOperator || '(chưa chọn)'),
    'Số mẫu bàn giao: ' + recs.length,
    '',
  ];
  recs.forEach((r, i) => lines.push((i + 1) + '. ' + deferredLine(r)));
  if (!recs.length) lines.push('(không có mẫu nào)');
  return lines.join('\n');
}
function renderDeferred() {
  const all = deferredRecords();
  const alive = new Set(all.map((r) => r.uid));
  Array.from(deferredSel).forEach((u) => { if (!alive.has(u)) deferredSel.delete(u); });
  const list = deferredFiltered();
  $('deferred-counts').textContent = 'Đang hẹn lại: ' + all.length + ' mẫu · Đang hiển thị: ' + list.length + ' mẫu';
  document.querySelectorAll('[data-defer-filter]').forEach((b) => b.classList.toggle('active', b.dataset.deferFilter === deferredFilter));
  $('deferred-list').innerHTML = list.map((r) => {
    const type = getTestType(r.typeId);
    const status = store.statusOf(r);
    return '<li class="record-item deferred">' +
      '<input type="checkbox" data-defsel="' + r.uid + '"' + (deferredSel.has(r.uid) ? ' checked' : '') + '>' +
      '<div class="record-main"><div class="record-id">' + esc(r.testId) + deferTagHTML(r) + '</div>' +
      '<div class="record-type">' + esc(type ? type.name : r.typeId) + (r.deferNote ? ' · ' + esc(r.deferNote) : '') + '</div></div>' +
      '<div class="record-side"><span class="record-time">Nhận ' + esc(fmtList(r.createdAt)) + '</span>' +
      '<span class="status-tag ' + status + '">' + STATUS_LABEL[status] + '</span>' +
      '<div class="record-actions">' +
      '<button class="view-btn" data-daction="view" data-uid="' + r.uid + '">Xem</button>' +
      '<button class="view-btn" data-daction="edit" data-uid="' + r.uid + '">Nhập KQ</button>' +
      '<button class="view-btn" data-daction="undefer" data-uid="' + r.uid + '">Bỏ hẹn</button>' +
      '</div></div></li>';
  }).join('');
  $('deferred-empty').classList.toggle('hidden', list.length > 0);
  $('deferred-text').value = buildDeferredText(deferredHandoverSet());
}
async function copyDeferred() {
  const text = $('deferred-text').value;
  try {
    await navigator.clipboard.writeText(text);
    toast('Đã sao chép danh sách bàn giao mẫu hẹn lại');
    return;
  } catch (e) { /* clipboard không sẵn: dùng đường dự phòng */ }
  $('deferred-text').select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { /* bỏ qua */ }
  toast(ok ? 'Đã sao chép danh sách bàn giao mẫu hẹn lại' : 'Hãy bôi đen nội dung và sao chép thủ công');
}
function printDeferredHandover() {
  const recs = deferredHandoverSet();
  if (!recs.length) { toast('Chưa có mẫu hẹn lại nào để in'); return; }
  const rows = recs.map((r, i) =>
    '<tr><td>' + (i + 1) + '</td><td>' + esc(r.testId) + '</td><td>' +
    esc((getTestType(r.typeId) || {}).name || r.typeId) + '</td><td>' +
    esc(deferReasonLabel(r) + (r.deferNote ? ' — ' + r.deferNote : '')) + '</td><td>' +
    STATUS_LABEL[store.statusOf(r)] + '</td><td>' + esc(fmtList(r.createdAt)) + '</td></tr>').join('');
  const pa = $('print-area');
  pa.innerHTML = '<div class="ho-sheet"><h1>DANH SÁCH BÀN GIAO MẪU HẸN LẠI</h1>' +
    '<p>Lập lúc: ' + esc(fmtFull(new Date().toISOString())) + ' · KTV trực: ' + esc(currentOperator || '(chưa chọn)') +
    ' · Số mẫu: ' + recs.length + '</p>' +
    '<table><thead><tr><th>STT</th><th>ID Xét Nghiệm</th><th>Loại xét nghiệm</th><th>Lý do hẹn lại</th><th>Trạng thái gốc</th><th>Nhận lúc</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>';
  printAreaKind = 'handover'; /* giữ nguyên cơ chế F30 của tờ bàn giao ca */
  printSheet();
}

/* ================= Từ chối mẫu: hộp thoại + trang riêng (v117) =================
 * Khác hẹn lại ở chỗ: từ chối là LOẠI HẲN — mẫu không quay lại hàng chờ,
 * không được phát hành, chỉ nằm ở trang "Mẫu từ chối" để lưu danh sách và
 * tra cứu. Muốn xử lý lại phải bấm "Bỏ từ chối" (mẫu quay lại trạng thái
 * trước đó trong danh sách chờ). */
let rejectUid = null;
function openRejectModal(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return;
  if (!requireOperator('đánh dấu từ chối')) return;
  rejectUid = uid;
  $('reject-title').textContent = 'Từ chối mẫu ' + rec.testId;
  const cur = rec.rejectReason || 'khong-du-mau';
  document.querySelectorAll('input[name="reject-reason"]').forEach((el) => { el.checked = el.value === cur; });
  $('reject-note').value = rec.rejectNote || '';
  $('btn-reject-clear').classList.toggle('hidden', !isRejected(rec));
  closeSummary();
  $('reject-modal').classList.remove('hidden');
}
function closeRejectModal() { $('reject-modal').classList.add('hidden'); rejectUid = null; }
function saveReject() {
  if (!rejectUid) return;
  const rec = store.getByUid(rejectUid);
  if (!rec) { closeRejectModal(); return; }
  const sel = document.querySelector('input[name="reject-reason"]:checked');
  const reason = sel ? sel.value : 'khong-du-mau';
  const note = $('reject-note').value.trim();
  const res = store.update(rejectUid, { rejectReason: reason, rejectNote: note, rejectAt: new Date().toISOString(), timerEndsAt: null });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  audit('reject', REJECT_REASONS[reason] + (note ? ' — ' + note : ''), res.record);
  syncNativeAlarms();
  closeRejectModal();
  toast('Đã từ chối mẫu ' + rec.testId + ' — ' + REJECT_REASONS[reason]);
  refreshCurrent();
}
function clearReject(uid) {
  const rec = store.getByUid(uid);
  if (!rec) return;
  if (!requireOperator('bỏ từ chối')) return;
  const res = store.update(uid, { rejectReason: '', rejectNote: '', rejectAt: null });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  audit('unreject', '', res.record);
  closeRejectModal();
  toast('Đã bỏ từ chối mẫu ' + rec.testId + ' — mẫu quay lại danh sách chờ');
  refreshCurrent();
}

let rejectedFilter = 'all'; /* 'today' | 'past' | 'all' */
const rejectedSel = new Set();
function rejectedFiltered() {
  const all = rejectedRecords();
  const tk = todayKey();
  if (rejectedFilter === 'today') return all.filter((r) => LabStore.localDayKey(new Date(r.createdAt)) === tk);
  if (rejectedFilter === 'past') return all.filter((r) => LabStore.localDayKey(new Date(r.createdAt)) < tk);
  return all;
}
function rejectedHandoverSet() {
  const list = rejectedFiltered();
  const picked = list.filter((r) => rejectedSel.has(r.uid));
  return picked.length ? picked : list;
}
function rejectedLine(r) {
  const type = getTestType(r.typeId);
  return r.testId + ' — ' + (type ? type.name : r.typeId) +
    ' — Lý do: ' + rejectReasonLabel(r) + (r.rejectNote ? ' (' + r.rejectNote + ')' : '') +
    ' — Nhận: ' + fmtList(r.createdAt) +
    ' — Trạng thái gốc: ' + STATUS_LABEL[store.statusOf(r)];
}
function buildRejectedText(recs) {
  const lines = [
    'DANH SÁCH MẪU TỪ CHỐI — LabEntry',
    'Lập lúc: ' + fmtFull(new Date().toISOString()),
    'KTV trực: ' + (currentOperator || '(chưa chọn)'),
    'Số mẫu từ chối: ' + recs.length,
    '',
  ];
  recs.forEach((r, i) => lines.push((i + 1) + '. ' + rejectedLine(r)));
  if (!recs.length) lines.push('(không có mẫu nào)');
  return lines.join('\n');
}
function renderRejected() {
  const all = rejectedRecords();
  const alive = new Set(all.map((r) => r.uid));
  Array.from(rejectedSel).forEach((u) => { if (!alive.has(u)) rejectedSel.delete(u); });
  const list = rejectedFiltered();
  $('rejected-counts').textContent = 'Đang từ chối: ' + all.length + ' mẫu · Đang hiển thị: ' + list.length + ' mẫu';
  document.querySelectorAll('[data-reject-filter]').forEach((b) => b.classList.toggle('active', b.dataset.rejectFilter === rejectedFilter));
  $('rejected-list').innerHTML = list.map((r) => {
    const type = getTestType(r.typeId);
    const status = store.statusOf(r);
    return '<li class="record-item rejected">' +
      '<input type="checkbox" data-rjsel="' + r.uid + '"' + (rejectedSel.has(r.uid) ? ' checked' : '') + '>' +
      '<div class="record-main"><div class="record-id">' + esc(r.testId) + rejectTagHTML(r) + '</div>' +
      '<div class="record-type">' + esc(type ? type.name : r.typeId) + (r.rejectNote ? ' · ' + esc(r.rejectNote) : '') + '</div></div>' +
      '<div class="record-side"><span class="record-time">Nhận ' + esc(fmtList(r.createdAt)) + '</span>' +
      '<span class="status-tag ' + status + '">' + STATUS_LABEL[status] + '</span>' +
      '<div class="record-actions">' +
      '<button class="view-btn" data-raction="view" data-uid="' + r.uid + '">Xem</button>' +
      '<button class="view-btn" data-raction="unreject" data-uid="' + r.uid + '">Bỏ từ chối</button>' +
      '</div></div></li>';
  }).join('');
  $('rejected-empty').classList.toggle('hidden', list.length > 0);
  $('rejected-text').value = buildRejectedText(rejectedHandoverSet());
}
async function copyRejected() {
  const text = $('rejected-text').value;
  try {
    await navigator.clipboard.writeText(text);
    toast('Đã sao chép danh sách mẫu từ chối');
    return;
  } catch (e) { /* clipboard không sẵn: dùng đường dự phòng */ }
  $('rejected-text').select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { /* bỏ qua */ }
  toast(ok ? 'Đã sao chép danh sách mẫu từ chối' : 'Hãy bôi đen nội dung và sao chép thủ công');
}
function printRejectedList() {
  const recs = rejectedHandoverSet();
  if (!recs.length) { toast('Chưa có mẫu từ chối nào để in'); return; }
  const rows = recs.map((r, i) =>
    '<tr><td>' + (i + 1) + '</td><td>' + esc(r.testId) + '</td><td>' +
    esc((getTestType(r.typeId) || {}).name || r.typeId) + '</td><td>' +
    esc(rejectReasonLabel(r) + (r.rejectNote ? ' — ' + r.rejectNote : '')) + '</td><td>' +
    STATUS_LABEL[store.statusOf(r)] + '</td><td>' + esc(fmtList(r.createdAt)) + '</td></tr>').join('');
  const pa = $('print-area');
  pa.innerHTML = '<div class="ho-sheet"><h1>DANH SÁCH MẪU TỪ CHỐI</h1>' +
    '<p>Lập lúc: ' + esc(fmtFull(new Date().toISOString())) + ' · KTV trực: ' + esc(currentOperator || '(chưa chọn)') +
    ' · Số mẫu: ' + recs.length + '</p>' +
    '<table><thead><tr><th>STT</th><th>ID Xét Nghiệm</th><th>Loại xét nghiệm</th><th>Lý do từ chối</th><th>Trạng thái gốc</th><th>Nhận lúc</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>';
  printAreaKind = 'handover'; /* giữ nguyên cơ chế F30 của tờ bàn giao ca */
  printSheet();
}

/* ================= Chuyển đổi SP → KSK nước tiểu (v117) =================
 * Một lần dùng cho đợt nhận mẫu KSK nhưng chọn nhỡ loại SP (23/11/2026):
 * các mẫu SP nhận trong MỘT NGÀY từ MỘT GIỜ trở đi được chuyển thành
 * KSK nước tiểu — giữ nguyên ID, giờ nhận, người nhận; xóa kết quả đỡ,
 * gỡ phát hành, 3 ống về trống. Mẫu SP ngoài mốc này không bị đụng tới. */
function spToKskMatches(dateKey, timeStr) {
  const from = (timeStr || '00:00');
  return store.getAll().filter((r) => {
    if (r.typeId !== 'sp') return false;
    const d = new Date(r.createdAt);
    if (LabStore.localDayKey(d) !== dateKey) return false;
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return hhmm >= from;
  }).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}
function openConvertModal() {
  if (!requireOperator('chuyển đổi SP sang KSK')) return;
  $('convert-date').value = '2026-11-23';
  $('convert-time').value = '16:31';
  updateConvertCount();
  $('convert-modal').classList.remove('hidden');
}
function closeConvertModal() { $('convert-modal').classList.add('hidden'); }
function updateConvertCount() {
  const n = spToKskMatches($('convert-date').value, $('convert-time').value).length;
  $('convert-count').textContent = n
    ? 'Tìm thấy ' + n + ' mẫu SP khớp mốc này — sẽ chuyển thành KSK nước tiểu.'
    : 'Không có mẫu SP nào khớp mốc này.';
  $('btn-convert-run').disabled = n === 0;
}
function runConvertSpToKsk() {
  const dateKey = $('convert-date').value;
  const timeStr = $('convert-time').value || '00:00';
  const list = spToKskMatches(dateKey, timeStr);
  if (!list.length) { toast('Không có mẫu SP nào khớp mốc này'); return; }
  if (!confirm('Chuyển ' + list.length + ' mẫu SP (ngày ' + dateKey + ', từ ' + timeStr + ') thành KSK nước tiểu?\n\n' +
    'Mỗi mẫu: giữ nguyên ID + giờ nhận + người nhận; XÓA kết quả đang có, GỠ phát hành, 3 ống NT / SH-MD / CTM về chưa có kết quả.\n' +
    'Các mẫu SP ngoài mốc này không thay đổi.')) return;
  let okCount = 0;
  const failed = [];
  list.forEach((r) => {
    if (syncActive() && r.releaseAt) {
      failed.push(r.testId + ': đã phát hành — hãy hủy phát hành trước khi chuyển');
      return;
    }
    const res = store.update(r.uid, {
      typeId: 'ksk-nuoc-tieu', results: {}, releaseAt: null, releaser: '', performer: '',
      timerEndsAt: null, deferReason: '', deferNote: '', deferAt: null,
      rejectReason: '', rejectNote: '', rejectAt: null,
    });
    if (res.ok) { okCount += 1; audit('convert', 'SP → KSK nước tiểu (mốc ' + dateKey + ' ' + timeStr + ')', res.record); }
    else failed.push(r.testId + ': ' + res.errors.join(', '));
  });
  closeConvertModal();
  refreshCurrent();
  if (failed.length) {
    alert('Đã chuyển ' + okCount + '/' + list.length + ' mẫu.\n\nKhông chuyển được ' + failed.length + ' mẫu:\n' + failed.slice(0, 10).join('\n'));
  } else {
    toast('Đã chuyển ' + okCount + ' mẫu SP → KSK nước tiểu');
  }
}

function defaultPrintSettings() {
  return {
    logo: '', logoPos: 'auto', logoSize: 'm',
    org: '', dept: '', address: '', phone: '', email: '',
    headerLayout: 'side', divider: true,
    rightZone: 'none', docBoxStyle: 'box', docBarcode: false, docBarcodeSize: 'm',
    docRows: [
      { on: true, label: 'Mã tài liệu', value: '' },
      { on: true, label: 'Lần ban hành', value: '' },
      { on: true, label: 'Ngày hiệu lực', value: '' },
      { on: false, label: '', value: '' },
      { on: false, label: '', value: '' },
    ],
    logo2: '', logo2Size: 'm',
    title: 'Danh sách kết quả xét nghiệm', subtitle: true,
    /* F38: kiểu phiếu — 'list' danh sách kết quả hiện tại; 'ledger' sổ theo
       dõi thủ công dạng BM04 (mỗi chỉ số một dòng, 3 giai đoạn). section =
       dòng "Bộ phận", formCode = mã biểu mẫu góc phải. Mặc định trung tính,
       KHÔNG chứa tên đơn vị cụ thể nào. */
    style: 'list', section: '', formCode: '',
    /* v77 (Minh góp ý trên máy thật): đầu sổ — canh giữa dòng Khoa/Phòng
       theo dòng Đơn vị; dòng Bộ phận/Ngày gom lại canh giữa như form BV */
    centerDept: false, metaCenter: false,
    columns: PRINT_COLUMNS.map((c) => ({
      id: c.id, label: c.label,
      visible: PRINT_DEFAULT_VISIBLE.includes(c.id),
      width: 0, align: c.id === 'stt' ? 'center' : 'left',
    })),
    ledgerColumns: LEDGER_COLUMNS.map((c) => ({
      id: c.id, label: c.label, visible: true, width: c.width, align: c.align,
    })),
    pageSize: 'A4', orient: 'portrait', margin: 'normal',
    font: 'arial', fontSize: '12.5', density: 'normal', borders: 'full',
    footnote: '', printDate: false, tat: false,
    resultsMode: 'grouped', groupBy: 'none', zebra: false, headerColor: '#e8e8e8',
    sigs: [
      { on: false, title: 'Người lập bảng', name: '', staff: '', align: 'center' },
      { on: false, title: 'Trưởng khoa', name: '', staff: '', align: 'center' },
      { on: false, title: '', name: '', staff: '', align: 'center' },
    ],
    sigsAlign: 'center', /* legacy v68: chỉ còn dùng để di trú sang align từng ô */
  };
}

function normalizePrintSettings(saved) {
  const def = defaultPrintSettings();
  if (!saved || typeof saved !== 'object') return def;
  const merged = Object.assign({}, def, saved);
  const savedCols = Array.isArray(saved.columns) ? saved.columns : [];
  const seenColIds = new Set();
  merged.columns = [];
  savedCols.forEach((sc) => {
    const reg = sc && PRINT_COLUMNS.find((c) => c.id === sc.id);
    if (!reg || seenColIds.has(reg.id)) return;
    seenColIds.add(reg.id);
    const dc = def.columns.find((c) => c.id === reg.id);
    merged.columns.push({
      id: reg.id,
      label: typeof sc.label === 'string' && sc.label ? sc.label : reg.label,
      visible: !!sc.visible,
      width: isFinite(sc.width) ? Math.max(0, Math.min(60, Number(sc.width))) : 0,
      align: ['left', 'center', 'right'].includes(sc.align) ? sc.align : dc.align,
    });
  });
  PRINT_COLUMNS.forEach((reg) => {
    if (!seenColIds.has(reg.id)) {
      merged.columns.push(def.columns.find((c) => c.id === reg.id));
    }
  });
  /* Cột phiếu Sổ (v101): giữ nguyên thứ tự người dùng đã sắp, bổ sung cột
     còn thiếu ở cuối; mẫu cũ (chưa có ledgerColumns) nhận đủ 12 cột mặc định */
  const savedLedgerCols = Array.isArray(saved.ledgerColumns) ? saved.ledgerColumns : [];
  const seenLedgerIds = new Set();
  merged.ledgerColumns = [];
  savedLedgerCols.forEach((sc) => {
    const reg = sc && LEDGER_COLUMNS.find((c) => c.id === sc.id);
    if (!reg || seenLedgerIds.has(reg.id)) return;
    seenLedgerIds.add(reg.id);
    merged.ledgerColumns.push({
      id: reg.id,
      label: typeof sc.label === 'string' && sc.label ? sc.label : reg.label,
      visible: !!sc.visible,
      width: isFinite(sc.width) ? Math.max(0, Math.min(60, Number(sc.width))) : reg.width,
      align: ['left', 'center', 'right'].includes(sc.align) ? sc.align : reg.align,
    });
  });
  LEDGER_COLUMNS.forEach((reg) => {
    if (!seenLedgerIds.has(reg.id)) {
      merged.ledgerColumns.push({ id: reg.id, label: reg.label, visible: true, width: reg.width, align: reg.align });
    }
  });
  if (!Array.isArray(merged.sigs) || merged.sigs.length !== 3) merged.sigs = def.sigs;
  if (!['left', 'center', 'right'].includes(merged.sigsAlign)) merged.sigsAlign = 'center';
  /* Vị trí riêng của ô (v69); file v68 chỉ có sigsAlign toàn cục -> di trú sang
     align của từng ô, trừ khi ô đã có align riêng được lưu từ v69 trở đi */
  const sigsWereSaved = !!(saved && Array.isArray(saved.sigs) && saved.sigs.length === 3);
  const migAlign = ['left', 'right'].includes(merged.sigsAlign) ? merged.sigsAlign : null;
  merged.sigs = merged.sigs.map((g, i) => ({
    on: !!(g && g.on),
    title: g && typeof g.title === 'string' ? g.title : (def.sigs[i] ? def.sigs[i].title : ''),
    name: g && typeof g.name === 'string' ? g.name : '',
    staff: g && typeof g.staff === 'string' ? g.staff : '',
    align: (g && ['left', 'center', 'right'].includes(g.align) && (sigsWereSaved || !migAlign))
      ? g.align
      : (migAlign || (g && ['left', 'center', 'right'].includes(g.align) ? g.align : 'center')),
  }));
  if (!['left', 'center', 'right', 'auto'].includes(merged.logoPos)) merged.logoPos = 'auto';
  if (!['side', 'center', 'grid3'].includes(merged.headerLayout)) merged.headerLayout = 'side';
  if (!['list', 'ledger'].includes(merged.style)) merged.style = 'list';
  if (typeof merged.section !== 'string') merged.section = '';
  if (typeof merged.formCode !== 'string') merged.formCode = '';
  merged.centerDept = !!merged.centerDept;
  merged.metaCenter = !!merged.metaCenter;
  if (!['none', 'doc', 'image'].includes(merged.rightZone)) merged.rightZone = 'none';
  if (!['box', 'plain'].includes(merged.docBoxStyle)) merged.docBoxStyle = 'box';
  merged.docBarcode = !!merged.docBarcode;
  if (!['s', 'm'].includes(merged.docBarcodeSize)) merged.docBarcodeSize = 'm';
  if (typeof merged.logo2 !== 'string') merged.logo2 = '';
  if (!['s', 'm', 'l'].includes(merged.logo2Size)) merged.logo2Size = 'm';
  const savedRows = Array.isArray(merged.docRows) ? merged.docRows : [];
  merged.docRows = def.docRows.map((dr, i) => {
    const sr = savedRows[i];
    return sr && typeof sr === 'object'
      ? { on: !!sr.on, label: typeof sr.label === 'string' ? sr.label : dr.label, value: typeof sr.value === 'string' ? sr.value : '' }
      : dr;
  });
  if (!['grouped', 'split'].includes(merged.resultsMode)) merged.resultsMode = 'grouped';
  if (!['none', 'day', 'type'].includes(merged.groupBy)) merged.groupBy = 'none';
  if (!['A4', 'A5'].includes(merged.pageSize)) merged.pageSize = 'A4';
  if (!['portrait', 'landscape'].includes(merged.orient)) merged.orient = 'portrait';
  if (!['narrow', 'normal', 'wide'].includes(merged.margin)) merged.margin = 'normal';
  if (!['times', 'arial'].includes(merged.font)) merged.font = 'arial';
  if (!['11', '12', '12.5', '13', '14'].includes(String(merged.fontSize))) merged.fontSize = '12.5';
  if (!['compact', 'normal', 'roomy'].includes(merged.density)) merged.density = 'normal';
  if (!['full', 'rows', 'none'].includes(merged.borders)) merged.borders = 'full';
  if (!/^#[0-9a-fA-F]{6}$/.test(merged.headerColor || '')) merged.headerColor = '#e8e8e8';
  merged.zebra = !!merged.zebra;
  return merged;
}

function loadPrintSettings() {
  try {
    const raw = localStorage.getItem(PRINT_KEY);
    printSettings = normalizePrintSettings(raw ? JSON.parse(raw) : null);
  } catch (e) { printSettings = defaultPrintSettings(); }
  return printSettings;
}

function savePrintSettings() {
  safeStorageSet(PRINT_KEY, JSON.stringify(printSettings));
}

function printCellValue(colId, rec, idx) {
  const type = getTestType(rec.typeId);
  switch (colId) {
    case 'stt': return String(idx + 1);
    case 'testId': return esc((rec.urgent ? '🔴 ' : '') + rec.testId); /* mẫu khẩn có dấu đỏ trên bản in (F24) */
    case 'type': return esc(type ? type.name : rec.typeId);
    case 'results': return resultSummary(rec);
    case 'note': return esc(rec.note || '');
    case 'created': return esc(fmtList(rec.createdAt));
    case 'result': return esc(rec.resultAt ? fmtList(rec.resultAt) : '—'); /* F38/v77: giờ lưu kết quả */
    case 'released': return esc(rec.releaseAt ? fmtList(rec.releaseAt) : '—');
    case 'status': {
      const base = STATUS_LABEL[store.statusOf(rec)] || '';
      if (isRejected(rec)) return esc('Từ chối (' + rejectReasonLabel(rec) + ')');
      if (isDeferred(rec)) return esc(base + ' · Hẹn lại (' + deferReasonLabel(rec) + ')');
      return esc(base);
    }
    case 'wait': {
      if (!rec.releaseAt) return '—';
      const mins = Math.round((new Date(rec.releaseAt) - new Date(rec.createdAt)) / 60000);
      return esc(isFinite(mins) && mins >= 0 ? fmtDur(mins) : '—');
    }
    case 'receiver': return esc(rec.receiver || '—');
    case 'performer': return esc(rec.performer || '—');
    case 'releaser': return esc(rec.releaser || '—');
    default: return '';
  }
}

/* Dựng HTML tờ kết quả theo cấu hình. opts: { rangeText, tatText } */
function splitFieldColumns(s, recs) {
  /* Chế độ tách cột: gộp các trường kết quả của mọi loại XN có trong danh sách
     thành các cột riêng, khử trùng theo NHÃN trường (vd 4 loại cùng có trường
     "Kết quả" thì chung 1 cột). Thứ tự theo lần xuất hiện đầu tiên. */
  const seen = new Set();
  const cols = [];
  recs.forEach((rec) => {
    const type = getTestType(rec.typeId);
    if (!type) return;
    type.fields.forEach((f) => {
      if (seen.has(f.label)) return;
      seen.add(f.label);
      cols.push({ id: 'field', label: f.label, align: 'left', width: 0, fieldLabel: f.label });
    });
  });
  return cols;
}

function fieldCellValue(rec, fieldLabel) {
  const type = getTestType(rec.typeId);
  if (!type) return '';
  const f = type.fields.find((x) => x.label === fieldLabel);
  if (!f) return '';
  return esc(fieldDisplayValue(rec, f));
}

function sheetGroupKey(s, rec) {
  if (s.groupBy === 'day') {
    const k = LabStore.localDayKey(new Date(rec.createdAt));
    const p = k.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }
  if (s.groupBy === 'type') {
    const t = getTestType(rec.typeId);
    return t ? t.name : rec.typeId;
  }
  return '';
}

function groupRecords(s, recs) {
  /* Gom mọi bản ghi cùng khóa nhóm về MỘT cụm (giữ nguyên thứ tự trong cụm,
     cụm xếp theo lần xuất hiện đầu tiên). Thiếu bước này, các mẫu cùng loại
     nằm xen kẽ trong danh sách sẽ bị tách thành nhiều nhóm trùng tên. */
  if (s.groupBy === 'none') return recs;
  const order = [];
  const buckets = new Map();
  recs.forEach((rec) => {
    const k = sheetGroupKey(s, rec);
    if (!buckets.has(k)) { buckets.set(k, []); order.push(k); }
    buckets.get(k).push(rec);
  });
  return order.reduce((acc, k) => acc.concat(buckets.get(k)), []);
}

/* ---------- Mã vạch Code128 (F21): bộ mã hóa viết tại chỗ, không thư viện ngoài ----------
   Bảng độ rộng vạch chuẩn Code128 (giá trị 0–106; giá trị 106 là mã dừng, 7 số). */
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

/* Chuỗi bit '1' = vạch đen của mã Code128-B cho text (ký tự ngoài ASCII 32–126,
   kể cả tiếng Việt có dấu, được bỏ dấu/loại trước khi mã hóa). '' nếu không còn gì để mã hóa. */
function code128Pattern(text) {
  const clean = String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .split('').filter((c) => { const n = c.charCodeAt(0); return n >= 32 && n <= 126; }).join('');
  if (!clean) return '';
  const values = [104];
  for (const c of clean) values.push(c.charCodeAt(0) - 32);
  let sum = 104;
  for (let i = 1; i < values.length; i++) sum += values[i] * i;
  values.push(sum % 103, 106);
  let bits = '';
  values.forEach((v) => {
    let bar = true;
    for (const ch of CODE128_PATTERNS[v]) { bits += (bar ? '1' : '0').repeat(Number(ch)); bar = !bar; }
  });
  const quiet = '0'.repeat(10);
  return quiet + bits + quiet;
}

/* Nội dung mã vạch của khối tài liệu: dòng đang bật có nhãn chứa chữ "Mã" và có nội dung
   (mặc định là Mã tài liệu); không có thì lấy dòng đang bật đầu tiên có nội dung. */
function barcodePayloadOf(s) {
  const rows = Array.isArray(s.docRows) ? s.docRows : [];
  const usable = rows.filter((r) => r && r.on && String(r.value || '').trim());
  if (!usable.length) return '';
  const ma = usable.find((r) => /mã/i.test(String(r.label || '')));
  return String((ma || usable[0]).value).trim();
}

/* Vẽ mọi canvas.sh-barcode trong một vùng (xem trước / vùng in) sau khi dựng HTML */
function drawSheetBarcodes(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('canvas.sh-barcode').forEach((cv) => {
    const bits = code128Pattern(cv.getAttribute('data-text') || '');
    if (!bits) return;
    const small = cv.classList.contains('sz-s');
    const scale = small ? 2 : 3;
    cv.width = bits.length * scale;
    cv.height = small ? 52 : 76;
    const ctx = cv.getContext && cv.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = '#000000';
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === '1') ctx.fillRect(i * scale, 0, scale, cv.height);
    }
  });
}

/* ---------- Khối chữ ký + chân trang của tờ kết quả (dùng chung 2 kiểu) ----------
 * v99: kiểu Sổ theo dõi cũng in khối chữ ký, dòng TAT, dòng khoảng ngày và
 * dùng màu tiêu đề như kiểu Danh sách. Trước v99 renderLedgerSheet bỏ qua
 * toàn bộ các mục này (khung BM04 "cố định" theo quyết định v83) — người
 * dùng bật chữ ký mà bản in Sổ không có. Minh chốt lại 2026-11-18: người
 * dùng đã tùy chỉnh thì bất kể mẫu nào, kể cả mẫu nạp từ file mẫu, bản in
 * cũng phải theo tùy chọn hiện tại. */
function sheetSigHtml(s) {
  const sigs = (s.sigs || []).filter((g) => g && g.on);
  if (!sigs.length) return '';
  const sigBlockHtml = (g) => {
    /* F34: ô ký gắn với một KTV có ảnh chữ ký -> in ảnh vào khoảng ký */
    const st = g.staff ? staffList.find((x) => x.name === g.staff) : null;
    const img = st && st.sig ? '<img class="sh-sig-img" src="' + st.sig + '" alt="">' : '';
    return '<div class="sh-sig"><div class="sh-sig-title">' + esc(g.title || '') + '</div>' +
      '<div class="sh-sig-note">(Ký, ghi rõ họ tên)</div><div class="sh-sig-space">' + img + '</div>' +
      '<div class="sh-sig-name">' + esc(g.name || '') + '</div></div>';
  };
  /* v70: xếp các ô vào 3 vùng Trái/Giữa/Phải. Vùng giữa luôn hiện diện (kể cả
     khi rỗng) với lề tự động hai bên, nên ô Trái luôn sát trái và ô Phải luôn
     sát phải bất kể thứ tự khai báo. (v69 dùng lề tự động cho từng ô: khi ô
     Phải đứng trước ô Trái, hai lề chia nhau khoảng trống và cả cụm bị kéo
     vào giữa trang — lỗi Minh gặp 2026-11-09.) Nội dung trong ô (chức danh,
     ghi chú, chữ ký, họ tên) luôn canh giữa theo ô. */
  const leftSigs = sigs.filter((g) => (['left', 'center', 'right'].includes(g.align) ? g.align : 'center') === 'left');
  const centerSigs = sigs.filter((g) => (['left', 'center', 'right'].includes(g.align) ? g.align : 'center') === 'center');
  const rightSigs = sigs.filter((g) => (['left', 'center', 'right'].includes(g.align) ? g.align : 'center') === 'right');
  const spreadCenter = !leftSigs.length && !rightSigs.length && centerSigs.length >= 2;
  const mapZones = { left: leftSigs, center: centerSigs, right: rightSigs };
  return '<div class="sh-sigs">' + ['left', 'center', 'right'].map((z) =>
    '<div class="sh-sig-group g-' + z + (z === 'center' && spreadCenter ? ' spread' : '') + '">' +
    mapZones[z].map(sigBlockHtml).join('') +
    '</div>').join('') + '</div>';
}

/* Vùng góc phải của đầu trang (F21): khối tài liệu / ảnh thứ hai / trống —
   dùng chung cho cả hai kiểu phiếu (v100 đưa sang cả phiếu Sổ). */
function sheetRightHtml(s) {
  if (s.rightZone === 'doc') {
    const rows = (Array.isArray(s.docRows) ? s.docRows : [])
      .filter((r) => r && r.on && (String(r.label || '').trim() || String(r.value || '').trim()));
    let inner = rows.map((r) =>
      '<div class="sh-doc-row">' +
      (String(r.label || '').trim() ? '<span class="sh-doc-label">' + esc(r.label.trim()) + ':</span> ' : '') +
      '<span class="sh-doc-value">' + esc(r.value || '') + '</span></div>').join('');
    if (s.docBarcode) {
      const payload = barcodePayloadOf(s);
      if (payload && code128Pattern(payload)) {
        inner += '<canvas class="sh-barcode sz-' + s.docBarcodeSize + '" data-text="' + esc(payload) + '"></canvas>' +
          '<div class="sh-barcode-cap">' + esc(payload) + '</div>';
      }
    }
    if (inner) return '<div class="sh-docbox' + (s.docBoxStyle === 'plain' ? ' plain' : '') + '">' + inner + '</div>';
  } else if (s.rightZone === 'image' && s.logo2) {
    return '<img class="sh-logo sz-' + s.logo2Size + '" src="' + s.logo2 + '" alt="">';
  }
  return '';
}

/* Đầu trang phiếu Sổ theo dõi (v100): logo, dòng liên hệ, khối tài liệu/ảnh
   thứ hai, gạch phân cách và bố cục đầu trang (ngang/giữa/3 vùng) nay áp
   dụng cho phiếu Sổ như phiếu Danh sách — trước v100 đầu sổ chỉ có đơn vị,
   khoa và mã biểu mẫu. Mọi phần tử chỉ hiện khi người dùng đã đặt, nên mẫu
   BM04 hiện tại (chưa gắn logo/liên hệ/khối tài liệu) in y như cũ. */
function ledgerTopHtml(s) {
  const logoHtml = s.logo
    ? '<img class="sh-logo sz-' + s.logoSize + '" src="' + s.logo + '" alt="">'
    : '';
  const contact = [s.address, s.phone, s.email].filter((x) => x && x.trim()).map(esc).join(' · ');
  const hasOrgInfo = !!(s.org && s.org.trim()) || !!(s.dept && s.dept.trim()) || !!contact;
  const infoHtml = '<div class="lg-org">' + esc(s.org || '') + '</div>' +
    '<div class="lg-dept' + (s.centerDept ? ' lg-c' : '') + '">' + esc(s.dept || '') + '</div>' +
    (contact ? '<div class="lg-contact">' + contact + '</div>' : '');
  const codeHtml = s.formCode ? '<div class="lg-code">' + esc(s.formCode) + '</div>' : '';
  const rightHtml = sheetRightHtml(s);
  /* Vị trí logo hiệu dụng: như phiếu Danh sách ('auto' theo bố cục) */
  const effLogoPos = s.logoPos === 'auto' ? (s.headerLayout === 'center' ? 'center' : 'left') : s.logoPos;
  let html;
  if (s.headerLayout === 'grid3') {
    const midContent = (effLogoPos === 'center' ? logoHtml : '') + '<div>' + infoHtml + '</div>';
    html = '<div class="lg-top grid3"><div class="lg-cell lg-left">' + (effLogoPos === 'left' ? logoHtml : '') + '</div>' +
      '<div class="lg-cell lg-mid">' + midContent + '</div>' +
      '<div class="lg-cell lg-right">' + (effLogoPos === 'right' ? logoHtml : '') + codeHtml + rightHtml + '</div></div>';
  } else if (s.headerLayout === 'center' || effLogoPos === 'center') {
    html = '<div class="lg-top center">' + logoHtml + '<div>' + infoHtml + '</div>' + codeHtml + rightHtml + '</div>';
  } else if (effLogoPos === 'right') {
    html = '<div class="lg-top"><div>' + infoHtml + '</div>' +
      '<div class="lg-right">' + logoHtml + codeHtml + rightHtml + '</div></div>';
  } else {
    html = '<div class="lg-top"><div class="lg-left-wrap">' + logoHtml + '<div>' + infoHtml + '</div></div>' +
      '<div class="lg-right">' + codeHtml + rightHtml + '</div></div>';
  }
  if (s.divider && (logoHtml || hasOrgInfo || codeHtml || rightHtml)) html += '<hr class="sh-divider">';
  return html;
}

function sheetFootHtml(s) {
  return (s.footnote && s.footnote.trim()) || s.printDate
    ? '<div class="sh-foot"><span>' + esc(s.footnote || '') + '</span>' +
      (s.printDate ? '<span class="sh-printdate">In lúc: ' + esc(fmtFull(new Date().toISOString())) + '</span>' : '') + '</div>'
    : '';
}

/* ---------- Phiếu Sổ theo dõi thủ công (F38, dạng BM04) ----------
 * Theo mẫu sổ giấy: mỗi mẫu một khối — mỗi chỉ số kết quả nằm trên một
 * dòng riêng; SID / loại XN / các ô giai đoạn gộp dọc (rowspan) theo khối.
 * Ba giai đoạn Thực hiện XN / Đọc kết quả / Nhập kết quả, mỗi giai đoạn có
 * Giờ + NV thực hiện + NV kiểm tra. Người lấy từ dấu KTV trong app (thực
 * hiện & đọc = performer, nhập = releaser); cột NV kiểm tra ĐỂ TRỐNG để
 * người kiểm tra tự ghi tay lên bản in (Minh chốt 2026-11-11). Giờ thực
 * hiện = resultAt (ngày giờ lưu kết quả); giờ nhập = releaseAt. Từ v80:
 * giờ ĐỌC kết quả cũng = resultAt — soi và đọc là một công đoạn tại kính,
 * khoảnh khắc lưu kết quả chính là lúc đọc xong (Minh góp ý 2026-11-11:
 * trang Xem có giờ này mà cột Đọc kết quả trên sổ để trống là thiếu).
 * Từ v81: giờ THỰC HIỆN = createdAt — "giờ nhập xét nghiệm đầu vào"
 * (Minh chốt 2026-11-11: mẫu cũ chưa có resultAt vẫn phải có giờ thực
 * hiện từ giờ nhận mẫu; trang Xem đã có giờ này). Mỗi ngày một tờ,
 * ngắt trang. */
function fmtClock(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function renderLedgerSheet(s, recs, opts) {
  const o = opts || {};
  const byDay = new Map();
  recs.forEach((r) => {
    const k = LabStore.localDayKey(new Date(r.createdAt));
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(r);
  });
  const days = Array.from(byDay.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!days.length) days.push([todayKey(), []]);
  const daySheet = (entry) => {
    const key = entry[0];
    /* v83 (Minh góp ý): sổ phải tôn trọng tùy chọn của người dùng như phiếu
       Danh sách — phân nhóm theo loại (gom cụm + dòng tiêu đề nhóm), kẻ sọc
       theo khối mẫu, ghi chú chân trang và ngày giờ in. Trước v83 sổ bỏ qua
       hết các tùy chọn này nên chọn mà bản in không đổi. Phân nhóm theo
       ngày là cấu trúc sẵn của sổ (mỗi ngày một tờ) nên không thêm dòng.
       v99: thêm khối chữ ký cuối tờ, dòng TAT, dòng khoảng ngày và màu
       tiêu đề — cùng nguyên tắc: đã tùy chỉnh thì bản in phải theo. */
    const list = s.groupBy === 'type' ? groupRecords(s, entry[1]) : entry[1];
    let lastGroup = null;
    let blockIdx = 0;
    /* v101: bảng Sổ dựng theo cấu hình cột của chính kiểu Sổ
       (s.ledgerColumns) — ẩn/hiện, tên, thứ tự, độ rộng, căn lề và cả chế
       độ tách cột kết quả đều theo người dùng, không ngoại lệ. Cấu hình
       mặc định cho ra đúng bảng BM04 12 cột như trước v101. */
    const stageOf = (id) => { const d = LEDGER_COLUMNS.find((c) => c.id === id); return d ? d.stage : 0; };
    let lcols = (Array.isArray(s.ledgerColumns) ? s.ledgerColumns : []).filter((c) => c && c.visible);
    if (s.resultsMode === 'split') {
      const expanded = [];
      lcols.forEach((c) => {
        if (c.id === 'results') splitFieldColumns(s, list).forEach((fc) => expanded.push(fc));
        else expanded.push(c);
      });
      lcols = expanded;
    }
    const hasStageCols = lcols.some((c) => c.id !== 'field' && stageOf(c.id) > 0);
    let th1 = '', th2 = '';
    for (let i = 0; i < lcols.length;) {
      const c = lcols[i];
      const st = c.id === 'field' ? 0 : stageOf(c.id);
      if (!st) {
        th1 += '<th' + (hasStageCols ? ' rowspan="2"' : '') + '>' + esc(c.label) + '</th>';
        i += 1;
        continue;
      }
      let j = i, cells = '';
      while (j < lcols.length && lcols[j].id !== 'field' && stageOf(lcols[j].id) === st) {
        cells += '<th>' + esc(lcols[j].label) + '</th>'; j += 1;
      }
      th1 += '<th colspan="' + (j - i) + '">' + esc(LEDGER_STAGE_NAMES[st] || '') + '</th>';
      th2 += cells; i = j;
    }
    const colSpanAll = Math.max(1, lcols.length);
    const thead = lcols.length
      ? '<thead><tr>' + th1 + '</tr>' + (hasStageCols ? '<tr>' + th2 + '</tr>' : '') + '</thead>'
      : '<thead><tr><th>(Chưa chọn cột nào)</th></tr></thead>';
    const colgroup = lcols.length
      ? '<colgroup>' + lcols.map((c) => (c.width > 0 ? '<col style="width:' + c.width + '%">' : '<col>')).join('') + '</colgroup>'
      : '';
    const cellCls = (c) => c.align === 'center' ? ' class="lg-c"' : (c.align === 'right' ? ' style="text-align:right"' : '');
    const ledgerCell = (c, rec, type, fields, rowIdx, span) => {
      const sp = span > 1 ? ' rowspan="' + span + '"' : '';
      switch (c.id) {
        case 'sid': return '<td' + sp + cellCls(c) + '>' + esc(rec.testId) + '</td>';
        case 'type': return '<td' + sp + cellCls(c) + '>' + esc(type ? type.name : rec.typeId) +
          (isDeferred(rec) ? '<br><i>(Hẹn lại: ' + esc(deferReasonLabel(rec)) + ')</i>' : '') +
          (isRejected(rec) ? '<br><i>(Từ chối: ' + esc(rejectReasonLabel(rec)) + ')</i>' : '') + '</td>';
        case 'results': return '<td' + cellCls(c) + '>' +
          (fields.length ? '<b>' + esc(fields[rowIdx].label) + '</b> ' + esc(fieldDisplayValue(rec, fields[rowIdx])) : '') + '</td>';
        case 'field': return '<td' + cellCls(c) + '>' + fieldCellValue(rec, c.fieldLabel) + '</td>';
        case 't1time': return '<td' + sp + cellCls(c) + '>' + esc(fmtClock(rec.createdAt)) + '</td>';
        case 't1by': return '<td' + sp + cellCls(c) + '>' + esc(rec.performer || '') + '</td>';
        case 't2time': return '<td' + sp + cellCls(c) + '>' + esc(fmtClock(rec.resultAt)) + '</td>';
        case 't2by': return '<td' + sp + cellCls(c) + '>' + esc(rec.performer || '') + '</td>';
        case 't3time': return '<td' + sp + cellCls(c) + '>' + esc(fmtClock(rec.releaseAt)) + '</td>';
        case 't3by': return '<td' + sp + cellCls(c) + '>' + esc(rec.releaser || '') + '</td>';
        default: return '<td' + sp + cellCls(c) + '></td>'; /* cột NV kiểm tra: để trống ghi tay */
      }
    };
    const rows = list.map((rec) => {
      let groupRow = '';
      if (s.groupBy === 'type') {
        const gk = sheetGroupKey(s, rec);
        if (gk !== lastGroup) {
          lastGroup = gk;
          groupRow = '<tr class="sh-group"><td colspan="' + colSpanAll + '">' + esc(gk) + '</td></tr>';
        }
      }
      const alt = s.zebra && blockIdx % 2 === 1 ? ' class="alt"' : '';
      blockIdx += 1;
      const type = getTestType(rec.typeId);
      const fields = type ? type.fields : [];
      const stacked = lcols.some((c) => c.id === 'results');
      const n = stacked ? Math.max(1, fields.length) : 1;
      let html = '';
      for (let r = 0; r < n; r++) {
        html += '<tr' + alt + '>' + (lcols.length
          ? lcols.map((c) =>
              c.id === 'results' ? ledgerCell(c, rec, type, fields, r, 1)
                : (r === 0 ? ledgerCell(c, rec, type, fields, 0, n) : '')).join('')
          : (r === 0 ? '<td>—</td>' : '')) + '</tr>';
      }
      return groupRow + html;
    }).join('');
    const footHtml = sheetFootHtml(s);
    return '<div class="sheet ledger f-' + s.font + ' b-' + s.borders + ' d-' + s.density + (s.headerColor === '#1e88e5' ? ' hc-dark' : '') + '" style="--sh-size:' + s.fontSize + 'px;--sh-head:' + s.headerColor + '">' +
      ledgerTopHtml(s) +
      '<h1 class="lg-title">' + esc(s.title || 'Sổ theo dõi kết quả xét nghiệm thủ công') + '</h1>' +
      (s.subtitle && o.rangeText ? '<div class="sh-subtitle">' + esc(o.rangeText) + '</div>' : '') +
      '<div class="lg-meta' + (s.metaCenter ? ' center' : '') + '"><span>BỘ PHẬN: ' + esc(s.section || '') + '</span><span>NGÀY: ' + esc(fmtDayInput(key)) + '</span></div>' +
      (s.tat && o.tatText ? '<div class="sh-tat">' + esc(o.tatText) + '</div>' : '') +
      '<table>' + colgroup + thead +
      '<tbody>' + rows + '</tbody><tfoot><tr class="sh-close"><td colspan="' + colSpanAll + '"></td></tr></tfoot></table>' + sheetSigHtml(s) + footHtml + '</div>';
  };
  return days.map(daySheet).join('');
}

function renderSheet(s, recs, opts) {
  if (s.style === 'ledger') return renderLedgerSheet(s, recs, opts); /* F38 */
  const o = opts || {};
  const logoHtml = s.logo
    ? '<img class="sh-logo sz-' + s.logoSize + '" src="' + s.logo + '" alt="">'
    : '';
  const contact = [s.address, s.phone, s.email].filter((x) => x && x.trim()).map(esc).join(' · ');
  const infoHtml =
    (s.org && s.org.trim() ? '<div class="sh-org">' + esc(s.org) + '</div>' : '') +
    (s.dept && s.dept.trim() ? '<div class="sh-dept">' + esc(s.dept) + '</div>' : '') +
    (contact ? '<div class="sh-contact">' + contact + '</div>' : '');
  /* Vùng góc phải (F21): khối tài liệu / ảnh thứ hai / trống — helper dùng
     chung với phiếu Sổ từ v100 */
  const rightHtml = sheetRightHtml(s);
  /* Vị trí logo hiệu dụng: 'auto' = theo kiểu đầu trang (center → ở giữa, còn lại → bên trái) */
  const effLogoPos = s.logoPos === 'auto' ? (s.headerLayout === 'center' ? 'center' : 'left') : s.logoPos;
  let headerHtml = '';
  if (logoHtml || infoHtml || rightHtml) {
    if (s.headerLayout === 'grid3') {
      const midInner = (effLogoPos === 'center' ? logoHtml : '') + (infoHtml ? '<div class="sh-info">' + infoHtml + '</div>' : '');
      const rightInner = (effLogoPos === 'right' ? logoHtml : '') + rightHtml;
      headerHtml = '<div class="sh-header grid3"><div class="sh-cell sh-left">' + (effLogoPos === 'left' ? logoHtml : '') + '</div>' +
        '<div class="sh-cell sh-mid">' + midInner + '</div>' +
        '<div class="sh-cell sh-right">' + rightInner + '</div></div>';
    } else if (s.headerLayout === 'center' || effLogoPos === 'center') {
      headerHtml = '<div class="sh-header center">' + logoHtml + '<div class="sh-info">' + infoHtml + '</div>' + rightHtml + '</div>';
    } else if (effLogoPos === 'right') {
      headerHtml = '<div class="sh-header side"><div class="sh-info">' + infoHtml + '</div>' + rightHtml + logoHtml + '</div>';
    } else {
      headerHtml = '<div class="sh-header side">' + logoHtml + '<div class="sh-info">' + infoHtml + '</div>' + rightHtml + '</div>';
    }
    if (s.divider) headerHtml += '<hr class="sh-divider">';
  }
  /* Cột hiệu dụng: cột Kết quả có thể nở thành nhiều cột trường (chế độ tách) */
  const orderedRecs = groupRecords(s, recs);
  let cols = [];
  s.columns.filter((c) => c.visible).forEach((c) => {
    if (c.id === 'results' && s.resultsMode === 'split') cols = cols.concat(splitFieldColumns(s, orderedRecs));
    else cols.push(c);
  });
  const colSpanAll = Math.max(1, cols.length);
  const thead = cols.length
    ? '<tr>' + cols.map((c) =>
        '<th style="text-align:' + c.align + (c.width > 0 ? ';width:' + c.width + '%' : '') + '">' + esc(c.label) + '</th>').join('') + '</tr>'
    : '<tr><th>(Chưa chọn cột nào)</th></tr>';
  let lastGroup = null;
  let dataIdx = 0;
  const tbody = orderedRecs.map((rec, i) => {
    let groupRow = '';
    if (s.groupBy !== 'none') {
      const gk = sheetGroupKey(s, rec);
      if (gk !== lastGroup) {
        lastGroup = gk;
        groupRow = '<tr class="sh-group"><td colspan="' + colSpanAll + '">' + esc(gk) + '</td></tr>';
      }
    }
    const alt = s.zebra && dataIdx % 2 === 1 ? ' class="alt"' : '';
    dataIdx += 1;
    return groupRow + '<tr' + alt + '>' + (cols.length
      ? cols.map((c) =>
          '<td style="text-align:' + c.align + '">' + (c.id === 'field' ? fieldCellValue(rec, c.fieldLabel) : printCellValue(c.id, rec, i)) + '</td>').join('')
      : '<td>—</td>') + '</tr>';
  }).join('');
  const sigHtml = sheetSigHtml(s); /* khối chữ ký dùng chung với phiếu Sổ (v99) */
  const footHtml = sheetFootHtml(s);
  const dark = s.headerColor === '#1e88e5';
  return '<div class="sheet f-' + s.font + ' b-' + s.borders + ' d-' + s.density + (s.zebra ? ' zebra' : '') + (dark ? ' hc-dark' : '') +
    '" style="--sh-size:' + s.fontSize + 'px;--sh-head:' + s.headerColor + '">' +
    headerHtml +
    '<h1 class="sh-title">' + esc(s.title || 'Danh sách kết quả xét nghiệm') + '</h1>' +
    (s.subtitle && o.rangeText ? '<div class="sh-subtitle">' + esc(o.rangeText) + '</div>' : '') +
    (s.tat && o.tatText ? '<div class="sh-tat">' + esc(o.tatText) + '</div>' : '') +
    '<table><thead>' + thead + '</thead><tbody>' + tbody + '</tbody><tfoot><tr class="sh-close"><td colspan="' + colSpanAll + '"></td></tr></tfoot></table>' +
    sigHtml + footHtml + '</div>';
}

/* ---------- Mẫu bố cục (presets, đợt 2) ---------- */
const PRESETS_KEY = 'labentry.print.presets.v1';
let printPresets = [];

function loadPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]');
    printPresets = Array.isArray(list) ? list.filter((p) => p && typeof p.name === 'string' && p.settings) : [];
  } catch (e) { printPresets = []; }
}
function savePresets() { safeStorageSet(PRESETS_KEY, JSON.stringify(printPresets)); }

function renderPresetOptions() {
  const el = $('pcfg-preset');
  if (!el) return;
  const cur = el.value;
  el.innerHTML = printPresets.length
    ? printPresets.map((p) => '<option value="' + esc(p.name) + '">' + esc(p.name) + '</option>').join('')
    : '<option value="">(chưa có mẫu nào)</option>';
  if (printPresets.some((p) => p.name === cur)) el.value = cur;
}

function savePresetFromUI() {
  const name = (prompt('Đặt tên cho mẫu bố cục này:') || '').trim();
  if (!name) return;
  const copy = JSON.parse(JSON.stringify(printSettings));
  const idx = printPresets.findIndex((p) => p.name === name);
  if (idx >= 0) {
    if (!confirm('Đã có mẫu tên "' + name + '". Ghi đè bằng bố cục hiện tại?')) return;
    printPresets[idx].settings = copy;
  } else {
    printPresets.push({ name, settings: copy });
  }
  savePresets();
  renderPresetOptions();
  $('pcfg-preset').value = name;
  toast('Đã lưu mẫu bố cục: ' + name);
}

function applyPresetFromUI() {
  const name = $('pcfg-preset').value;
  const p = printPresets.find((x) => x.name === name);
  if (!p) { toast('Chưa có mẫu nào để dùng — hãy lưu mẫu hiện tại trước'); return; }
  printSettings = normalizePrintSettings(JSON.parse(JSON.stringify(p.settings)));
  savePrintSettings();
  fillPrintCfgControls();
  renderPrintPreview();
  updatePrintPageStyle();
  toast('Đã áp dụng mẫu bố cục: ' + name);
}

function deletePresetFromUI() {
  const name = $('pcfg-preset').value;
  const idx = printPresets.findIndex((x) => x.name === name);
  if (idx < 0) return;
  if (!confirm('Xóa mẫu bố cục "' + name + '"?')) return;
  printPresets.splice(idx, 1);
  savePresets();
  renderPresetOptions();
  toast('Đã xóa mẫu bố cục: ' + name);
}

function updatePrintPageStyle() {
  const tst = $('tray-page-style');
  if (tst) tst.textContent = '';
  const el = $('print-page-style');
  if (!el || !printSettings) return;
  const mm = printSettings.margin === 'narrow' ? 10 : printSettings.margin === 'wide' ? 20 : 15;
  el.textContent = '@page { size: ' + printSettings.pageSize + ' ' + printSettings.orient + '; margin: ' + mm + 'mm; }';
}

/* Dữ liệu mẫu cho khung xem trước của trang tùy chỉnh */
function sampleSheetRecords() {
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  return [
    { uid: 'pv1', testId: '2611050001', typeId: 'soi-tuoi-huyet-trang',
      results: { nam: '(+)', tapTrung: '', trichomonas: '', bachCau: '5-10/HPF', teBao: '', hongCau: '', clueCell: '', lactobacilli: '(++)', khac: '' },
      note: '', resultAt: iso(25 * 60000), releaseAt: iso(20 * 60000), receiver: 'Trần Văn An', performer: 'Lê Thị Bình', releaser: 'Phạm Văn Cường',
      timerEndsAt: null, createdAt: iso(65 * 60000), updatedAt: iso(20 * 60000) },
    { uid: 'pv2', testId: '2611050002', typeId: 'mau-an',
      results: { ketQua: 'Âm tính' }, note: '', resultAt: iso(28 * 60000), releaseAt: null,
      receiver: 'Trần Văn An', performer: 'Lê Thị Bình', releaser: '',
      timerEndsAt: null, createdAt: iso(30 * 60000), updatedAt: iso(28 * 60000) },
    { uid: 'pv3', testId: '2611050003', typeId: 'cao-tim-nam',
      results: {}, note: 'Mẫu hơi mờ', resultAt: null, releaseAt: null,
      receiver: 'Trần Văn An', performer: '', releaser: '',
      timerEndsAt: null, createdAt: iso(10 * 60000), updatedAt: iso(10 * 60000) },
  ];
}

let pcfgPreviewZoomFull = false;
function pcfgPaperWidthPx(pageSize, orient) {
  if (pageSize === 'A5') return orient === 'landscape' ? 794 : 559;
  return orient === 'landscape' ? 1123 : 794;
}

function scalePrintPreview() {
  const wrap = $('pcfg-preview-wrap');
  const stage = $('pcfg-preview-stage');
  const pv = $('pcfg-preview');
  const zoomBtn = $('btn-pcfg-zoom');
  if (zoomBtn) {
    zoomBtn.textContent = pcfgPreviewZoomFull ? 'Vừa khung' : '100%';
    zoomBtn.setAttribute('aria-pressed', pcfgPreviewZoomFull ? 'true' : 'false');
    zoomBtn.classList.toggle('active', pcfgPreviewZoomFull);
  }
  if (!wrap || !stage || !pv || !printSettings) return;
  wrap.classList.toggle('pv-fit', !pcfgPreviewZoomFull);
  const paperW = pcfgPaperWidthPx(printSettings.pageSize, printSettings.orient);
  pv.style.width = paperW + 'px';
  pv.style.transform = '';
  stage.style.width = '';
  stage.style.height = '';

  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(wrap) : null;
  const padX = cs ? ((parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)) : 24;
  const availW = (wrap.clientWidth || 0) - padX;
  const initH = pv.offsetHeight || 0;
  if (availW <= 0 || initH <= 0) return;

  const naturalW = Math.max(paperW, pv.scrollWidth || 0);
  if (naturalW > paperW) pv.style.width = naturalW + 'px';
  const naturalH = pv.offsetHeight || initH;
  const scale = pcfgPreviewZoomFull ? 1 : Math.min(1, availW / naturalW);
  pv.style.transform = scale < 0.999 ? ('scale(' + scale.toFixed(4) + ')') : 'none';
  stage.style.width = Math.round(naturalW * scale) + 'px';
  stage.style.height = Math.ceil(naturalH * scale) + 'px';
}

function renderPrintPreview() {
  const pv = $('pcfg-preview');
  if (!pv) return;
  pv.className = 'pv-' + printSettings.pageSize + ' pv-' + printSettings.orient + ' pv-m-' + printSettings.margin;
  const badge = $('pcfg-paper-badge');
  if (badge) {
    const mm = printSettings.margin === 'narrow' ? '10mm' : printSettings.margin === 'wide' ? '20mm' : '15mm';
    const orLabel = printSettings.orient === 'landscape' ? 'Ngang' : 'Dọc';
    const stLabel = printSettings.style === 'ledger' ? 'Sổ theo dõi' : 'Danh sách KQ';
    badge.textContent = printSettings.pageSize + ' ' + orLabel + ' · Lề ' + mm + ' · ' + stLabel;
  }
  pv.innerHTML = renderSheet(printSettings, sampleSheetRecords(), {
    rangeText: '(01/11/2026 đến 05/11/2026)',
    tatText: 'Đã phát hành 1/3 mẫu · Thời gian trả kết quả: trung bình 45 phút · nhanh nhất 45 phút · lâu nhất 45 phút',
  });
  drawSheetBarcodes(pv); /* mã vạch khối tài liệu (F21) */
  scalePrintPreview();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scalePrintPreview);
  pv.querySelectorAll('img').forEach((img) => {
    if (!img.complete) img.addEventListener('load', scalePrintPreview, { once: true });
  });
}

function syncPrintStyleBlocks() {
  const ledgerWrap = $('pcfg-ledger-opts');
  if (ledgerWrap) ledgerWrap.classList.toggle('hidden', printSettings.style !== 'ledger');
  const bcSize = $('pcfg-doc-barcode-size');
  if (bcSize) bcSize.disabled = !printSettings.docBarcode;
}

/* Hiện/ẩn khối chỉnh sửa của vùng góc phải theo chế độ đang chọn (F21) */
function syncRightZoneBlocks() {
  const v = printSettings.rightZone;
  $('pcfg-doc-block').classList.toggle('hidden', v !== 'doc');
  $('pcfg-logo2-block').classList.toggle('hidden', v !== 'image');
}

/* ---------- Xuất / nhập FILE mẫu bố cục in (F38) ----------
 * File mẫu CHỈ chứa cài đặt in (kind 'labentry-print-layout') — khác hẳn
 * file sao lưu dữ liệu: nhập một mẫu KHÔNG đụng tới bất kỳ bản ghi nào.
 * Dùng để mang một bố cục (vd mẫu sổ theo dõi riêng của một đơn vị) từ
 * máy này sang máy khác, hoặc nhận file mẫu làm sẵn rồi áp dụng ngay. */
function exportPrintLayout() {
  return { app: 'LabEntry', kind: 'labentry-print-layout', version: 1, exportedAt: new Date().toISOString(), settings: printSettings };
}
function downloadPrintLayout() {
  const delivered = downloadTextFile(stampName('mau-bo-cuc-in', '.json'), JSON.stringify(exportPrintLayout(), null, 2), 'application/json');
  const done = (how) => toast(how === 'fail' ? 'Không xuất được file mẫu trên thiết bị này' : 'Đã xuất file mẫu bố cục in');
  if (delivered && typeof delivered.then === 'function') delivered.then(done);
  else done(delivered);
}
function importPrintLayout(text) {
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* báo lỗi bên dưới */ }
  if (!data || data.app !== 'LabEntry' || data.kind !== 'labentry-print-layout' || !data.settings || typeof data.settings !== 'object') {
    toast('File không phải mẫu bố cục in của LabEntry');
    return false;
  }
  printSettings = normalizePrintSettings(data.settings);
  savePrintSettings();
  fillPrintCfgControls();
  renderPrintPreview();
  updatePrintPageStyle();
  toast('Đã áp dụng mẫu bố cục in từ file');
  return true;
}

function fillPrintCfgControls() {
  const s = printSettings;
  $('pcfg-logo-thumb').src = s.logo || '';
  $('pcfg-logo-thumb').classList.toggle('hidden', !s.logo);
  $('btn-pcfg-logo-remove').classList.toggle('hidden', !s.logo);
  $('pcfg-logo-pos').value = s.logoPos;
  $('pcfg-logo-size').value = s.logoSize;
  $('pcfg-org').value = s.org; $('pcfg-dept').value = s.dept;
  $('pcfg-address').value = s.address; $('pcfg-phone').value = s.phone; $('pcfg-email').value = s.email;
  $('pcfg-header-layout').value = s.headerLayout;
  $('pcfg-divider').checked = !!s.divider;
  $('pcfg-title').value = s.title;
  $('pcfg-subtitle').checked = !!s.subtitle;
  $('pcfg-style').value = s.style; $('pcfg-section').value = s.section; $('pcfg-formcode').value = s.formCode;
  $('pcfg-centerdept').checked = !!s.centerDept; $('pcfg-metacenter').checked = !!s.metaCenter;
  $('pcfg-pagesize').value = s.pageSize;
  $('pcfg-orient').value = s.orient;
  $('pcfg-margin').value = s.margin;
  $('pcfg-font').value = s.font;
  $('pcfg-fontsize').value = String(s.fontSize);
  $('pcfg-density').value = s.density;
  $('pcfg-borders').value = s.borders;
  $('pcfg-footnote').value = s.footnote;
  $('pcfg-printdate').checked = !!s.printDate;
  $('pcfg-tat').checked = !!s.tat;
  $('pcfg-resultsmode').value = s.resultsMode;
  $('pcfg-groupby').value = s.groupBy;
  $('pcfg-zebra').checked = !!s.zebra;
  $('pcfg-headercolor').value = s.headerColor;
  $('pcfg-right-zone').value = s.rightZone;
  $('pcfg-docbox-style').value = s.docBoxStyle;
  $('pcfg-doc-barcode').checked = !!s.docBarcode;
  $('pcfg-doc-barcode-size').value = s.docBarcodeSize;
  s.docRows.forEach((r, i) => {
    $('pcfg-doc' + (i + 1) + '-on').checked = !!r.on;
    $('pcfg-doc' + (i + 1) + '-label').value = r.label || '';
    $('pcfg-doc' + (i + 1) + '-value').value = r.value || '';
  });
  $('pcfg-logo2-thumb').src = s.logo2 || '';
  $('pcfg-logo2-thumb').classList.toggle('hidden', !s.logo2);
  $('btn-pcfg-logo2-remove').classList.toggle('hidden', !s.logo2);
  $('pcfg-logo2-size').value = s.logo2Size;
  syncRightZoneBlocks();
  syncPrintStyleBlocks();
  renderPresetOptions();
  s.sigs.forEach((g, i) => {
    $('pcfg-sig' + (i + 1) + '-on').checked = !!g.on;
    $('pcfg-sig' + (i + 1) + '-title').value = g.title || '';
    $('pcfg-sig' + (i + 1) + '-name').value = g.name || '';
    const staffSel = $('pcfg-sig' + (i + 1) + '-staff');
    if (staffSel) {
      staffSel.innerHTML = '<option value="">— Không gắn ảnh chữ ký —</option>' +
        staffList.map((st) => '<option value="' + esc(st.name) + '"' + (st.sig ? '' : ' data-nosig="1"') + '>' + esc(st.name) + (st.sig ? ' ✍️' : ' (chưa có chữ ký)') + '</option>').join('');
      staffSel.value = g.staff && staffList.some((st) => st.name === g.staff) ? g.staff : '';
    }
    const alignSel = $('pcfg-sig' + (i + 1) + '-align');
    if (alignSel) alignSel.value = ['left', 'center', 'right'].includes(g.align) ? g.align : 'center';
  });
  renderPrintCfgColumns();
}

/* Tập cột đang sửa ở mục "Cột bảng kết quả": theo kiểu phiếu đang chọn
   (v101) — Sổ theo dõi sửa ledgerColumns, Danh sách sửa columns */
function printCfgColumns() {
  return printSettings.style === 'ledger' ? printSettings.ledgerColumns : printSettings.columns;
}

function renderPrintCfgColumns() {
  const wrap = $('pcfg-columns');
  wrap.innerHTML = '';
  const cols = printCfgColumns();
  const forEl = $('pcfg-columns-for');
  if (forEl) forEl.textContent = printSettings.style === 'ledger' ? 'Sổ theo dõi' : 'Danh sách kết quả';
  const updateColSum = () => {
    const sumEl = $('pcfg-col-width-sum');
    if (!sumEl) return;
    const visCols = cols.filter((c) => c.visible);
    const fixed = visCols.reduce((s, c) => s + (Number(c.width) > 0 ? Number(c.width) : 0), 0);
    const autoCount = visCols.filter((c) => !(Number(c.width) > 0)).length;
    const fixedRound = Math.round(fixed * 10) / 10;
    sumEl.classList.toggle('warn', fixedRound > 100);
    sumEl.textContent = 'Tổng độ rộng đang đặt: ' + fixedRound + '%'
      + (autoCount ? ' (' + autoCount + ' cột còn lại tự chia đều)' : '')
      + (fixedRound > 100 ? ' — vượt 100%, bảng có thể bị nén!' : '');
  };
  cols.forEach((col, i) => {
    const row = document.createElement('div');
    row.className = 'pcfg-col';
    row.innerHTML =
      '<label class="check"><input type="checkbox" class="pc-visible"' + (col.visible ? ' checked' : '') + '></label>' +
      '<input type="text" class="pc-label" value="' + esc(col.label) + '" aria-label="Tên cột">' +
      '<input type="number" class="pc-width" min="0" max="60" step="0.5" value="' + (col.width || 0) + '" title="Độ rộng % (0 = tự động)" aria-label="Độ rộng %"><span class="pc-unit">%</span>' +
      '<select class="pc-align" aria-label="Căn lề"><option value="left">Trái</option><option value="center">Giữa</option><option value="right">Phải</option></select>' +
      '<span class="pc-moves">' +
      '<button type="button" class="mini-btn pc-up" title="Lên">↑</button>' +
      '<button type="button" class="mini-btn pc-down" title="Xuống">↓</button></span>';
    row.querySelector('.pc-align').value = col.align;
    const upd = () => { savePrintSettings(); renderPrintPreview(); updatePrintPageStyle(); updateColSum(); };
    row.querySelector('.pc-visible').addEventListener('change', (e) => { col.visible = e.target.checked; upd(); });
    row.querySelector('.pc-label').addEventListener('input', (e) => { col.label = e.target.value; upd(); });
    row.querySelector('.pc-width').addEventListener('input', (e) => { col.width = Math.max(0, Math.min(60, Number(e.target.value) || 0)); upd(); });
    row.querySelector('.pc-align').addEventListener('change', (e) => { col.align = e.target.value; upd(); });
    row.querySelector('.pc-up').addEventListener('click', () => {
      if (i === 0) return;
      const t = cols[i - 1]; cols[i - 1] = col; cols[i] = t;
      savePrintSettings(); renderPrintCfgColumns(); renderPrintPreview();
    });
    row.querySelector('.pc-down').addEventListener('click', () => {
      if (i === cols.length - 1) return;
      const t = cols[i + 1]; cols[i + 1] = col; cols[i] = t;
      savePrintSettings(); renderPrintCfgColumns(); renderPrintPreview();
    });
    wrap.appendChild(row);
  });
  updateColSum();
}

function openPrintCfg() {
  fillPrintCfgControls();
  switchView('printcfg');
  renderPrintPreview();
}

/* Nén ảnh (logo / ảnh thứ hai) về tối đa 360px rồi lưu dạng data URL (PNG; quá lớn thì JPEG) */
function handleImageFile(file, key, doneMsg) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const max = 360;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.width * scale));
    cv.height = Math.max(1, Math.round(img.height * scale));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(url);
    let data = cv.toDataURL('image/png');
    if (data.length > 340000) data = cv.toDataURL('image/jpeg', 0.85);
    printSettings[key] = data;
    savePrintSettings();
    fillPrintCfgControls();
    renderPrintPreview();
    toast(doneMsg);
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Không đọc được ảnh đã chọn'); };
  img.src = url;
}
function handleLogoFile(file) { handleImageFile(file, 'logo', 'Đã đặt logo cho bản in'); }
function handleLogo2File(file) { handleImageFile(file, 'logo2', 'Đã đặt ảnh thứ hai cho bản in'); }

function bindPrintCfg() {
  const upd = () => { savePrintSettings(); renderPrintPreview(); updatePrintPageStyle(); };
  const txt = (id, key) => $(id).addEventListener('input', () => { printSettings[key] = $(id).value; upd(); });
  const sel = (id, key) => $(id).addEventListener('change', () => { printSettings[key] = $(id).value; upd(); });
  const chk = (id, key) => $(id).addEventListener('change', () => { printSettings[key] = $(id).checked; upd(); });
  sel('pcfg-logo-pos', 'logoPos'); sel('pcfg-logo-size', 'logoSize');
  txt('pcfg-org', 'org'); txt('pcfg-dept', 'dept'); txt('pcfg-address', 'address');
  txt('pcfg-phone', 'phone'); txt('pcfg-email', 'email'); txt('pcfg-title', 'title');
  sel('pcfg-style', 'style');
  /* v101: đổi kiểu phiếu phải dựng lại mục Cột theo bộ cột của kiểu mới —
     handler sel chung chỉ lưu + vẽ lại xem trước nên không tự làm việc này */
  $('pcfg-style').addEventListener('change', () => { syncPrintStyleBlocks(); renderPrintCfgColumns(); });
  txt('pcfg-section', 'section'); txt('pcfg-formcode', 'formCode');
  chk('pcfg-centerdept', 'centerDept'); chk('pcfg-metacenter', 'metaCenter');
  $('btn-layout-export').addEventListener('click', downloadPrintLayout);
  $('btn-layout-import').addEventListener('click', () => $('pcfg-layout-file').click());
  $('pcfg-layout-file').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => importPrintLayout(String(reader.result || ''));
    reader.onerror = () => toast('Không đọc được file mẫu');
    reader.readAsText(f);
  });
  sel('pcfg-header-layout', 'headerLayout'); chk('pcfg-divider', 'divider'); chk('pcfg-subtitle', 'subtitle');
  sel('pcfg-pagesize', 'pageSize'); sel('pcfg-orient', 'orient'); sel('pcfg-margin', 'margin');
  sel('pcfg-font', 'font'); sel('pcfg-fontsize', 'fontSize'); sel('pcfg-density', 'density'); sel('pcfg-borders', 'borders');
  txt('pcfg-footnote', 'footnote'); chk('pcfg-printdate', 'printDate'); chk('pcfg-tat', 'tat');
  sel('pcfg-resultsmode', 'resultsMode'); sel('pcfg-groupby', 'groupBy');
  chk('pcfg-zebra', 'zebra'); sel('pcfg-headercolor', 'headerColor');
  $('btn-preset-save').addEventListener('click', savePresetFromUI);
  $('btn-preset-apply').addEventListener('click', applyPresetFromUI);
  $('btn-preset-del').addEventListener('click', deletePresetFromUI);
  /* v98: các handler của khối chữ ký phải tra cứu ô chữ ký trong
     printSettings HIỆN TẠI tại thời điểm sự kiện xảy ra. Trước đây handler
     giữ tham chiếu tới object sigs có lúc bind (khi khởi tạo); các thao tác
     thay TOÀN BỘ printSettings bằng object mới (Dùng mẫu, nhập file mẫu,
     khôi phục sao lưu, đặt lại mặc định) khiến việc sửa chữ ký sau đó ghi
     vào object cũ đã tách rời — bản xem trước và bản in không đổi dù người
     dùng đã sửa (Minh báo 2026-11-18). */
  for (let si = 0; si < 3; si++) {
    const idx = si;
    const sig = () => printSettings.sigs[idx];
    $('pcfg-sig' + (idx + 1) + '-on').addEventListener('change', (e) => { sig().on = e.target.checked; upd(); });
    $('pcfg-sig' + (idx + 1) + '-title').addEventListener('input', (e) => { sig().title = e.target.value; upd(); });
    $('pcfg-sig' + (idx + 1) + '-name').addEventListener('input', (e) => { sig().name = e.target.value; upd(); });
    const staffSel = $('pcfg-sig' + (idx + 1) + '-staff');
    if (staffSel) staffSel.addEventListener('change', (e) => {
      const g = sig();
      g.staff = e.target.value;
      if (g.staff) { g.name = g.staff; $('pcfg-sig' + (idx + 1) + '-name').value = g.name; }
      upd();
    });
    const alignSel = $('pcfg-sig' + (idx + 1) + '-align');
    if (alignSel) alignSel.addEventListener('change', (e) => { sig().align = e.target.value; upd(); });
  }
  $('btn-pcfg-logo').addEventListener('click', () => $('pcfg-logo-file').click());
  $('pcfg-logo-file').addEventListener('change', (e) => { handleLogoFile(e.target.files && e.target.files[0]); e.target.value = ''; });
  $('btn-pcfg-logo-remove').addEventListener('click', () => {
    printSettings.logo = '';
    savePrintSettings(); fillPrintCfgControls(); renderPrintPreview();
  });
  /* Vùng góc phải (F21): chế độ vùng, khối tài liệu, mã vạch, ảnh thứ hai */
  $('pcfg-right-zone').addEventListener('change', () => {
    printSettings.rightZone = $('pcfg-right-zone').value;
    syncRightZoneBlocks(); upd();
  });
  sel('pcfg-docbox-style', 'docBoxStyle');
  $('pcfg-doc-barcode').addEventListener('change', () => {
    printSettings.docBarcode = $('pcfg-doc-barcode').checked;
    syncPrintStyleBlocks();
    upd();
  });
  sel('pcfg-doc-barcode-size', 'docBarcodeSize');
  for (let di = 0; di < 5; di++) {
    const dn = di + 1;
    $('pcfg-doc' + dn + '-on').addEventListener('change', (e) => { printSettings.docRows[di].on = e.target.checked; upd(); });
    $('pcfg-doc' + dn + '-label').addEventListener('input', (e) => { printSettings.docRows[di].label = e.target.value; upd(); });
    $('pcfg-doc' + dn + '-value').addEventListener('input', (e) => { printSettings.docRows[di].value = e.target.value; upd(); });
  }
  sel('pcfg-logo2-size', 'logo2Size');
  $('btn-pcfg-logo2').addEventListener('click', () => $('pcfg-logo2-file').click());
  $('pcfg-logo2-file').addEventListener('change', (e) => { handleLogo2File(e.target.files && e.target.files[0]); e.target.value = ''; });
  $('btn-pcfg-logo2-remove').addEventListener('click', () => {
    printSettings.logo2 = '';
    savePrintSettings(); fillPrintCfgControls(); renderPrintPreview();
  });
  $('btn-pcfg-reset').addEventListener('click', () => {
    if (!confirm('Khôi phục bố cục bản in về mặc định ban đầu? Mọi tùy chỉnh (logo, cột, chữ ký...) sẽ bị xóa.')) return;
    printSettings = defaultPrintSettings();
    savePrintSettings(); fillPrintCfgControls(); renderPrintPreview(); updatePrintPageStyle();
    toast('Đã khôi phục bố cục bản in mặc định');
  });
  $('btn-pcfg-print').addEventListener('click', () => { applyExport(); printSheet(); });
  $('btn-pcfg-back').addEventListener('click', () => switchView('export'));
  $('btn-printcfg').addEventListener('click', openPrintCfg);
  if ($('btn-pcfg-zoom')) {
    $('btn-pcfg-zoom').addEventListener('click', () => {
      pcfgPreviewZoomFull = !pcfgPreviewZoomFull;
      scalePrintPreview();
    });
  }
  let pcfgResizeTimer = null;
  window.addEventListener('resize', () => {
    if ($('view-printcfg').classList.contains('hidden')) return;
    clearTimeout(pcfgResizeTimer);
    pcfgResizeTimer = setTimeout(scalePrintPreview, 80);
  });
}

/* ================= Khởi tạo ================= */

/* ================= v96: Hiển thị (chế độ tối + hiệu ứng) =================
 * Cài đặt riêng máy (labentry.appearance.v1, không vào file sao lưu):
 * mode 'light' | 'dark' | 'auto' (theo hệ điều hành) + anim bật/tắt.
 * Một đoạn script nhỏ ngay đầu <body> đã áp sẵn class dark/no-anim trước
 * khi vẽ để không chớp sáng; khối này lo phần còn lại + ô chọn ở tab
 * Giao diện. Chủ đề lễ hội vẫn thắng ở màu nhấn (xem styles.css). */
const APPEAR_KEY = 'labentry.appearance.v1';
function loadAppearance() {
  try {
    const o = JSON.parse(localStorage.getItem(APPEAR_KEY) || 'null');
    if (o && typeof o === 'object') {
      return { mode: ['light', 'dark', 'auto'].includes(o.mode) ? o.mode : 'light', anim: o.anim !== false };
    }
  } catch (e) { /* bỏ qua */ }
  return { mode: 'light', anim: true };
}
let appearance = loadAppearance();
function saveAppearance() {
  safeStorageSet(APPEAR_KEY, JSON.stringify(appearance));
}
function appearanceDark() {
  if (appearance.mode === 'dark') return true;
  if (appearance.mode === 'auto' && window.matchMedia) return matchMedia('(prefers-color-scheme: dark)').matches;
  return false;
}
function applyAppearance() {
  const dark = appearanceDark();
  document.body.classList.toggle('dark', dark);
  document.body.classList.toggle('no-anim', !appearance.anim);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#101214' : '#1e88e5';
  const s1 = $('appearance-mode'); if (s1) s1.value = appearance.mode;
  const s2 = $('appearance-anim'); if (s2) s2.value = appearance.anim ? 'on' : 'off';
}
function initAppearance() {
  applyAppearance();
  const s1 = $('appearance-mode');
  if (s1) s1.addEventListener('change', () => { appearance.mode = s1.value; saveAppearance(); applyAppearance(); });
  const s2 = $('appearance-anim');
  if (s2) s2.addEventListener('change', () => { appearance.anim = s2.value === 'on'; saveAppearance(); applyAppearance(); });
  if (window.matchMedia) {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', () => { if (appearance.mode === 'auto') applyAppearance(); });
  }
}

/* Avatar KTV trực trên thanh ứng dụng (v96): vòng tròn màu + chữ cái đầu
 * của tên riêng (từ cuối cùng của họ tên); bấm vào về tab Hôm nay để đổi. */
const AVATAR_COLORS = ['#1e88e5', '#00897b', '#7b1fa2', '#c2185b', '#ef6c00', '#43a047', '#5e35b1', '#00838f'];
function updateOpAvatar() {
  const b = $('op-avatar');
  const ql = $('btn-quick-lock');
  const name = (typeof currentOperator !== 'undefined' && currentOperator) ? String(currentOperator).trim() : '';
  if (ql) ql.classList.toggle('hidden', !name);
  if (!b) return;
  if (!name) { b.classList.add('hidden'); b.textContent = ''; return; }
  const parts = name.split(/\s+/);
  b.textContent = (parts[parts.length - 1].charAt(0) || '?').toUpperCase();
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  b.style.background = AVATAR_COLORS[h % AVATAR_COLORS.length];
  b.title = 'KTV trực: ' + name + ' — bấm để đổi';
  b.classList.remove('hidden');
}

/* ================= F33: Chủ đề lễ hội (ý tưởng 14, nâng cấp v133: 13 lễ, 3 lớp hiệu ứng) =================
 * Đổi màu giao diện + dải lời chúc tương tác + canvas/huy hiệu + thiệp mở ca + nhạc 2 bè.
 * Thuần trang trí, KHÔNG đụng dữ liệu, hẹn giờ, báo động, in ấn, sao lưu.
 * v95: chủ đề LUÔN tự động theo ngày, không còn chế độ chọn lễ hay tắt.
 * v133: thêm Tết Dương lịch (1/1) và Quốc Khánh (2/9); 3 lớp hiệu ứng cho đủ 13 lễ. */
const THEME_KEY = 'labentry.theme.v1';
const THEME_CARD_SEEN_KEY = 'labentry.themeCardSeen.v1';
const THEME_MUSIC_MUTED_KEY = 'labentry.themeMusicMuted.v1';
const THEME_KEYS = ['newyear', 'tet', 'thaythuoc', 'phunuqt', 'gioto', 'giaiphong', 'laodong', 'quockhanh', 'trungthu', 'phunuvn', 'nhagiao', 'qdnd', 'xmas'];
const THEME_GREETINGS = {
  newyear: '🎆 Chúc mừng Tết Dương Lịch 1/1 — năm mới nhiều năng lượng!',
  tet: '🧧 Chúc Mừng Năm Mới — chúc ca trực an khang, thịnh vượng!',
  thaythuoc: '🩺 Chúc mừng Ngày Thầy thuốc Việt Nam 27/2!',
  phunuqt: '🌸 Chúc mừng Quốc tế Phụ nữ 8/3 — chúc một nửa thế giới luôn rạng rỡ!',
  gioto: '🏯 Giỗ Tổ Hùng Vương — nhớ ơn các Vua Hùng đã có công dựng nước!',
  giaiphong: '🎉 Chào mừng Ngày Giải phóng miền Nam, thống nhất đất nước 30/4!',
  laodong: '🛠️ Chúc mừng Quốc tế Lao động 1/5!',
  quockhanh: '🇻🇳 Chào mừng Quốc Khánh 2/9 — tự hào non sông Việt Nam!',
  trungthu: '🏮 Tết Trung Thu — chúc ca trực đoàn viên, vui vẻ!',
  phunuvn: '🌺 Chúc mừng Ngày Phụ nữ Việt Nam 20/10!',
  nhagiao: '💐 Chúc mừng Ngày Nhà giáo Việt Nam 20/11 — tri ân thầy cô!',
  qdnd: '⭐ Chúc mừng Ngày thành lập Quân đội Nhân dân Việt Nam 22/12!',
  xmas: '🎄 Giáng Sinh an lành — chúc ca trực ấm áp!',
};
const THEME_GREETINGS_POOL = {
  newyear: [
    '🎆 Chúc mừng Tết Dương Lịch 1/1 — ca sáng khởi đầu suôn sẻ!',
    '🥂 Chúc mừng Tết Dương Lịch 1/1 — ca chiều vững vàng, chuẩn xác!',
    '✨ Chúc mừng Tết Dương Lịch 1/1 — ca đêm bình an, rực rỡ niềm vui!',
  ],
  tet: [
    '🧧 Chúc Mừng Năm Mới — chúc ca sáng vạn sự hanh thông!',
    '🌸 Chúc Mừng Năm Mới — chúc ca chiều đủ đầy niềm vui!',
    '🏮 Chúc Mừng Năm Mới — chúc ca đêm an khang, thịnh vượng!',
  ],
  thaythuoc: [
    '🩺 Chúc mừng Ngày Thầy thuốc Việt Nam 27/2 — vững tay nghề, sáng y đức!',
    '🏥 Chúc mừng Ngày Thầy thuốc Việt Nam 27/2 — chúc ca chiều nhẹ nhàng!',
    '💚 Chúc mừng Ngày Thầy thuốc Việt Nam 27/2 — tri ân những ca trực đêm!',
  ],
  phunuqt: [
    '🌸 Chúc mừng Quốc tế Phụ nữ 8/3 — luôn rạng rỡ và hạnh phúc!',
    '🌹 Chúc mừng Quốc tế Phụ nữ 8/3 — chúc ca chiều tràn ngập yêu thương!',
    '🌷 Chúc mừng Quốc tế Phụ nữ 8/3 — ca đêm nhẹ nhàng, bình an!',
  ],
  gioto: [
    '🏯 Giỗ Tổ Hùng Vương — hướng về cội nguồn dân tộc!',
    '🌾 Giỗ Tổ Hùng Vương — nhớ ơn các Vua Hùng dựng nước!',
    '🕯️ Giỗ Tổ Hùng Vương — chúc ca đêm trang nghiêm, bình an!',
  ],
  giaiphong: [
    '🎉 Chào mừng 30/4 Giải phóng miền Nam, thống nhất đất nước!',
    '⭐ Chào mừng 30/4 — chúc ca chiều tự hào và thuận lợi!',
    '🎆 Chào mừng 30/4 — chúc ca đêm bình an, phấn khởi!',
  ],
  laodong: [
    '🛠️ Chúc mừng Quốc tế Lao động 1/5 — trân trọng mọi cống hiến!',
    '🌾 Chúc mừng Quốc tế Lao động 1/5 — chúc ca chiều tràn năng lượng!',
    '⚙️ Chúc mừng Quốc tế Lao động 1/5 — chúc ca đêm an lành!',
  ],
  quockhanh: [
    '🇻🇳 Chào mừng Quốc Khánh 2/9 — tự hào đất nước Việt Nam!',
    '🎆 Chào mừng Quốc Khánh 2/9 — chúc ca chiều vui tươi, thuận lợi!',
    '⭐ Chào mừng Quốc Khánh 2/9 — chúc ca đêm rạng rỡ bình an!',
  ],
  trungthu: [
    '🏮 Tết Trung Thu — chúc ca sáng ngập tràn niềm vui!',
    '🌕 Tết Trung Thu — chúc ca chiều ấm áp như trăng rằm!',
    '🐇 Tết Trung Thu — chúc ca đêm đoàn viên, ngọt ngào!',
  ],
  phunuvn: [
    '🌺 Chúc mừng Ngày Phụ nữ Việt Nam 20/10 — luôn tỏa sáng!',
    '🪷 Chúc mừng Ngày Phụ nữ Việt Nam 20/10 — chúc ca chiều dịu êm!',
    '🦋 Chúc mừng Ngày Phụ nữ Việt Nam 20/10 — ca đêm bình an!',
  ],
  nhagiao: [
    '💐 Chúc mừng Ngày Nhà giáo Việt Nam 20/11 — tri ân người gieo chữ!',
    '📚 Chúc mừng Ngày Nhà giáo Việt Nam 20/11 — chúc ca chiều ý nghĩa!',
    '✏️ Chúc mừng Ngày Nhà giáo Việt Nam 20/11 — chúc ca đêm an lành!',
  ],
  qdnd: [
    '⭐ Chúc mừng Ngày thành lập QĐND Việt Nam 22/12!',
    '🎖️ Chúc mừng Ngày 22/12 — vững vàng như người lính trên ca trực!',
    '🕊️ Chúc mừng Ngày 22/12 — chúc ca đêm bình yên!',
  ],
  xmas: [
    '🎄 Giáng Sinh an lành — chúc ca sáng ấm áp niềm vui!',
    '🔔 Giáng Sinh an lành — chúc ca chiều rộn ràng tiếng chuông!',
    '⛄ Giáng Sinh an lành — chúc ca đêm bình yên, dịu ấm!',
  ],
};
function shiftSlotIndex(nowDate) {
  const h = (nowDate instanceof Date ? nowDate : new Date()).getHours();
  if (h >= 6 && h < 12) return 0;
  if (h >= 12 && h < 18) return 1;
  return 2;
}
function getThemeGreeting(t, nowDate, opName) {
  if (!t) return '';
  const pool = THEME_GREETINGS_POOL[t];
  const base = Array.isArray(pool) && pool.length ? pool[shiftSlotIndex(nowDate) % pool.length] : (THEME_GREETINGS[t] || '');
  const who = String(opName == null ? '' : opName).trim();
  if (!who) return base;
  return base + ' · KTV ' + who;
}
/* Trang trí riêng cho đủ 13 event (v133): đầu dải chúc (l/r), huy hiệu tương tác góc dưới trái (bl),
   hiệu ứng rơi fallback (fall), chế độ Canvas đa tầng (canvasMode), bảng màu (palette) và dải trang trí (garland). */
const THEME_DECOR = {
  newyear:   { l: '🎆', r: '🥂', bl: '🎇', fall: 'sparkle', canvasMode: 'firework', palette: ['#fde047', '#60a5fa', '#f472b6', '#ffffff'], garland: 'garland-gold' },
  tet:       { l: '🌸', r: '🏮', bl: '🧧', fall: 'petal',   canvasMode: 'tet',      palette: ['#ff80ab', '#ffd54f', '#ff5252', '#ffe082'], garland: 'garland-gold' },
  thaythuoc: { l: '🏥', r: '💊', bl: '🩺', fall: 'med',     canvasMode: 'med',      palette: ['#34d399', '#a7f3d0', '#38bdf8', '#ffffff'], garland: 'garland-ecg' },
  phunuqt:   { l: '🌸', r: '🌹', bl: '🌷', fall: 'petal',   canvasMode: 'rose',     palette: ['#f472b6', '#fb7185', '#fda4af', '#fce7f3'], garland: '' },
  gioto:     { l: '🌾', r: '🕯️', bl: '🏯', fall: 'ember',   canvasMode: 'ember',    palette: ['#fbbf24', '#f59e0b', '#fde68a', '#d97706'], garland: 'garland-gold' },
  giaiphong: { l: '⭐', r: '🎉', bl: '🇻🇳', fall: 'star',    canvasMode: 'confetti', palette: ['#ffeb3b', '#ff5252', '#ffffff', '#ffa726'], garland: 'garland-gold' },
  laodong:   { l: '⚙️', r: '🌾', bl: '🔧', fall: 'sparkle', canvasMode: 'confetti', palette: ['#fb923c', '#fde047', '#38bdf8', '#ffffff'], garland: '' },
  quockhanh: { l: '🇻🇳', r: '🎆', bl: '⭐', fall: 'star',    canvasMode: 'firework', palette: ['#ffeb3b', '#ff1744', '#ffd740', '#ffffff'], garland: 'garland-gold' },
  trungthu:  { l: '🏮', r: '🌕', bl: '🐇', fall: 'lantern', canvasMode: 'lantern',  palette: ['#ffb74d', '#ffd54f', '#ff7043', '#fff59d'], garland: '' },
  phunuvn:   { l: '🪷', r: '🦋', bl: '🌺', fall: 'lotus',   canvasMode: 'lotus',    palette: ['#e879f9', '#f472b6', '#c084fc', '#fae8ff'], garland: '' },
  nhagiao:   { l: '📚', r: '✏️', bl: '💐', fall: 'leaf',    canvasMode: 'leaf',     palette: ['#c4b5fd', '#fcd34d', '#a78bfa', '#fde68a'], garland: '' },
  qdnd:      { l: '🎖️', r: '🕊️', bl: '⭐', fall: 'star',    canvasMode: 'star',     palette: ['#fde047', '#a3e635', '#ffffff', '#bef264'], garland: 'garland-gold' },
  xmas:      { l: '🎄', r: '🔔', bl: '⛄', fall: 'snow',    canvasMode: 'snow',     palette: ['#ffffff', '#e0f2fe', '#fde047', '#fca5a5'], garland: 'garland-lights' },
};
const DECOR_FALLS = {
  petal:   { ch: '🌸', n: 9,  size: [13, 19], dur: [9, 15], rise: false },
  snow:    { ch: '❄',  n: 12, size: [11, 17], dur: [7, 12], rise: false },
  sparkle: { ch: '✨', n: 9,  size: [11, 16], dur: [8, 13], rise: false },
  star:    { ch: '⭐', n: 9,  size: [11, 16], dur: [9, 14], rise: false },
  med:     { ch: '✚',  n: 8,  size: [11, 15], dur: [9, 14], rise: false },
  ember:   { ch: '✦',  n: 9,  size: [10, 14], dur: [8, 13], rise: true },
  lantern: { ch: '🏮', n: 8,  size: [15, 21], dur: [11, 17], rise: true },
  lotus:   { ch: '🪷', n: 8,  size: [13, 18], dur: [10, 15], rise: false },
  leaf:    { ch: '🍂', n: 9,  size: [12, 18], dur: [9, 14], rise: false },
};
const THEME_CARD_CONFIG = {
  newyear:   { title: 'Chúc Mừng Tết Dương Lịch', art: '🎆🥂', actionLabel: '🎉 Khai xuân năm mới', fortunes: ['Ca trực mượt mà, không mẫu nào quá hạn!', 'Đọc mã ăn ngay, cả năm chuẩn xác 100%!', 'Mỗi ngày một niềm vui, mỗi ca thêm nhẹ nhàng!'] },
  tet:       { title: 'Chúc Mừng Năm Mới', art: '🧧🌸', actionLabel: '🧧 Bốc lì xì ca trực', fortunes: ['Lì xì đầu năm: Ca trực êm ru, không sót mẫu!', 'Vạn sự như ý: Cả năm máy quét chạy cực mượt!', 'An khang thịnh vượng: Sức khỏe dồi dào, niềm vui ngập tràn!', 'Phát tài phát lộc: Không xung đột LAN, không báo động nhầm!'] },
  thaythuoc: { title: 'Ngày Thầy Thuốc Việt Nam 27/2', art: '🩺💚', actionLabel: '💚 Nhận lời tri ân', fortunes: ['Chúc bạn luôn giữ tâm sáng và đôi tay chuẩn xác!', 'Mỗi kết quả đúng là một niềm tin gửi tới người bệnh!', 'Cảm ơn những ca trực bền bỉ thầm lặng!'] },
  phunuqt:   { title: 'Quốc Tế Phụ Nữ 8/3', art: '🌸🌹', actionLabel: '🌹 Mở hoa chúc mừng', fortunes: ['Chúc bạn luôn rạng rỡ, tự tin và ngập tràn yêu thương!', 'Ca trực hôm nay thật nhẹ nhàng và nhiều tiếng cười!', 'Mãi tươi trẻ, bình an và thành công!'] },
  gioto:     { title: 'Giỗ Tổ Hùng Vương 10/3 ÂL', art: '🏯🌾', actionLabel: '🌾 Nhận lời chúc bình an', fortunes: ['Dù ai đi ngược về xuôi — chúc ca trực bình an, trọn vẹn!', 'Uống nước nhớ nguồn, vững vàng gắn kết cùng đồng đội!', 'Một ngày làm việc thuận lợi và nhiều may mắn!'] },
  giaiphong: { title: 'Ngày Giải Phóng 30/4', art: '⭐🎉', actionLabel: '🎉 Bắn pháo chúc mừng', fortunes: ['Chúc kỳ nghỉ lễ và ca trực thật hào hứng, suôn sẻ!', 'Đoàn kết, mạnh khỏe và tràn đầy khí thế!', 'Mỗi mẫu xong nhanh, cả ca thảnh thơi!'] },
  laodong:   { title: 'Quốc Tế Lao Động 1/5', art: '🛠️⚙️', actionLabel: '✨ Nhận năng lượng mới', fortunes: ['Chúc sức khỏe bền bỉ và công việc luôn hanh thông!', 'Mọi nỗ lực trong phòng xét nghiệm đều thật đáng quý!', 'Ngày mới tràn đầy động lực và niềm vui!'] },
  quockhanh: { title: 'Quốc Khánh Việt Nam 2/9', art: '🇻🇳🎆', actionLabel: '🎆 Bắn pháo hoa mừng lễ', fortunes: ['Tự hào Việt Nam — chúc ca trực an toàn, rạng rỡ!', 'Chúc bạn và gia đình một mùa lễ ấm áp, bình an!', 'Tinh thần phấn chấn, kết quả chính xác tuyệt đối!'] },
  trungthu:  { title: 'Tết Trung Thu Đoàn Viên', art: '🏮🌕', actionLabel: '🏮 Thả đèn trời cầu chúc', fortunes: ['Đèn trời bay cao: Chúc ca trực bình an, êm ả!', 'Trăng rằm sáng tỏ: Mắt tinh tường, soi đâu trúng đó!', 'Đoàn viên ấm áp bên gia đình và đồng nghiệp!'] },
  phunuvn:   { title: 'Ngày Phụ Nữ Việt Nam 20/10', art: '🪷🦋', actionLabel: '💐 Mở thiệp hoa sen', fortunes: ['Chúc một nửa thế giới luôn dịu dàng, tỏa sáng!', 'Ca trực hôm nay êm ả và thật nhiều niềm vui!', 'Chúc sức khỏe, hạnh phúc và vạn điều tốt lành!'] },
  nhagiao:   { title: 'Ngày Nhà Giáo Việt Nam 20/11', art: '💐📚', actionLabel: '📖 Mở lời tri ân', fortunes: ['Tri ân những người thầy đã dẫn lối nghề xét nghiệm!', 'Học hỏi không ngừng, tay nghề ngày càng vững vàng!', 'Chúc ngày 20/11 thật ấm áp và ý nghĩa!'] },
  qdnd:      { title: 'Ngày QĐND Việt Nam 22/12', art: '🎖️🕊️', actionLabel: '⭐ Nhận lời chúc kỷ luật', fortunes: ['Bản lĩnh vững vàng, chính xác trên từng ca trực!', 'Chúc sức khỏe dẻo dai và tinh thần thép!', 'Bình an, đoàn kết và hoàn thành xuất sắc mọi nhiệm vụ!'] },
  xmas:      { title: 'Giáng Sinh An Lành', art: '🎄🎁', actionLabel: '🎁 Mở hộp quà Noel', fortunes: ['Quà Noel: Chúc ca trực ấm áp, không mẫu quá hạn!', 'Tiếng chuông leng keng: Niềm vui đến suốt cả ca!', 'An lành, mạnh khỏe và tràn ngập yêu thương mùa lễ!'] },
};
function loadThemeSettings() {
  /* v95: luôn tự động — không đọc lựa chọn cũ nữa */
  return { mode: 'auto' };
}
let themeSettings = loadThemeSettings();

/* --- Lịch âm Việt Nam: thuật toán Hồ Ngọc Đức, múi giờ 7 --- */
function jdFromDate(dd, mm, yy) {
  const a = Math.floor((14 - mm) / 12);
  const y = yy + 4800 - a;
  const m = mm + 12 * a - 3;
  return dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}
function newMoonDay(k) {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const dr = Math.PI / 180;
  let jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
  jd1 += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  const C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M)
    - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(2 * dr * Mpr)
    - 0.0004 * Math.sin(3 * dr * Mpr) - 0.0051 * Math.sin((M + Mpr) * dr)
    - 0.0074 * Math.sin((M - Mpr) * dr) + 0.0004 * Math.sin((2 * F + M) * dr)
    - 0.0004 * Math.sin((2 * F - M) * dr) - 0.0006 * Math.sin((2 * F + Mpr) * dr)
    + 0.0010 * Math.sin((2 * F - Mpr) * dr) + 0.0005 * Math.sin((2 * Mpr + M) * dr);
  let deltaT;
  if (T < -11) deltaT = 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3;
  else deltaT = -0.000278 + 0.000265 * T + 0.000262 * T2;
  return Math.floor(jd1 + C1 - deltaT + 0.5 + 7 / 24);
}
function sunLongitudeSector(jdn) {
  const T = (jdn - 2451545.5 - 7 / 24) / 36525;
  const T2 = T * T;
  const dr = Math.PI / 180;
  const M = 357.52910 + 35999.05030 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
  let DL = (1.914600 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M);
  DL += (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.000290 * Math.sin(dr * 3 * M);
  let L = (L0 + DL) * dr;
  L = L - Math.PI * 2 * Math.floor(L / (Math.PI * 2));
  return Math.floor((L / Math.PI) * 6);
}
function getLunarMonth11(yy) {
  const k = Math.floor((jdFromDate(31, 12, yy) - 2415021) / 29.530588853);
  let nm = newMoonDay(k);
  if (sunLongitudeSector(nm) >= 9) nm = newMoonDay(k - 1);
  return nm;
}
function leapMonthOffset(a11) {
  const k = Math.floor((a11 - 2415021.076998695) / 29.530588853 + 0.5);
  let last = 0;
  let i = 1;
  let arc = sunLongitudeSector(newMoonDay(k + i));
  do { last = arc; i++; arc = sunLongitudeSector(newMoonDay(k + i)); } while (arc !== last && i < 14);
  return i - 1;
}
function convertSolar2Lunar(dd, mm, yy) {
  const dayNumber = jdFromDate(dd, mm, yy);
  const k = Math.floor((dayNumber - 2415021.076998695) / 29.530588853);
  let monthStart = newMoonDay(k + 1);
  if (monthStart > dayNumber) monthStart = newMoonDay(k);
  let a11 = getLunarMonth11(yy);
  let b11 = a11;
  let lunarYear;
  if (a11 >= monthStart) { lunarYear = yy; a11 = getLunarMonth11(yy - 1); }
  else { lunarYear = yy + 1; b11 = getLunarMonth11(yy + 1); }
  const lunarDay = dayNumber - monthStart + 1;
  const diff = Math.floor((monthStart - a11) / 29);
  let lunarLeap = 0;
  let lunarMonth = diff + 11;
  if (b11 - a11 > 365) {
    const leapOff = leapMonthOffset(a11);
    if (diff >= leapOff) {
      lunarMonth = diff + 10;
      if (diff === leapOff) lunarLeap = 1;
    }
  }
  if (lunarMonth > 12) lunarMonth -= 12;
  if (lunarMonth >= 11 && diff < 4) lunarYear -= 1;
  return [lunarDay, lunarMonth, lunarYear, lunarLeap];
}
function themeForDate(date) {
  const d = date.getDate();
  const m = date.getMonth() + 1;
  /* Ngày lễ dương lịch (đúng ngày) — kiểm tra trước các khoảng nhiều ngày
     để 22/12 (Quân đội) không bị khoảng Giáng Sinh 20–26/12 nuốt mất */
  if (m === 1 && d === 1) return 'newyear';
  if (m === 2 && d === 27) return 'thaythuoc';
  if (m === 3 && d === 8) return 'phunuqt';
  if (m === 4 && d === 30) return 'giaiphong';
  if (m === 5 && d === 1) return 'laodong';
  if (m === 9 && d === 2) return 'quockhanh';
  if (m === 10 && d === 20) return 'phunuvn';
  if (m === 11 && d === 20) return 'nhagiao';
  if (m === 12 && d === 22) return 'qdnd';
  if (m === 12 && d >= 20 && d <= 26) return 'xmas';
  const lu = convertSolar2Lunar(d, m, date.getFullYear());
  const ld = lu[0];
  const lm = lu[1];
  if ((lm === 12 && ld >= 23) || (lm === 1 && ld <= 5)) return 'tet';
  if (lm === 8 && ld >= 13 && ld <= 17) return 'trungthu';
  if (lm === 3 && ld === 10) return 'gioto';
  return '';
}
let decorThemeShown = '__none__';
let themeCanvasRaf = null;
let themeCanvasParticles = [];
let themeBurstParticles = [];
let themeCanvasEl = null;
let themeCanvasMode = '';
let themeCardAutoTimer = null;

function canRunThemeCanvas() {
  if (document.hidden || document.body.classList.contains('no-anim') || document.body.classList.contains('kb-open')) return false;
  if (typeof window.requestAnimationFrame !== 'function') return false;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch (e) {}
  return true;
}

function stopThemeCanvas() {
  if (themeCanvasRaf !== null && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(themeCanvasRaf);
  }
  themeCanvasRaf = null;
}

function makeAmbientParticle(mode, w, h, randomY, palette) {
  const colors = palette && palette.length ? palette : ['#ffd54f', '#ffffff'];
  const color = colors[Math.floor(Math.random() * colors.length)];
  const depth = Math.random() < 0.45 ? 0.65 : 1;
  const rise = mode === 'lantern' || mode === 'ember';
  return {
    x: Math.random() * w,
    y: randomY ? Math.random() * h : (rise ? h + 16 : -16),
    vx: (Math.random() - 0.5) * 0.45 * depth,
    vy: (rise ? -1 : 1) * (mode === 'snow' ? (0.45 + Math.random() * 0.9) : (0.55 + Math.random() * 0.85)) * depth,
    r: (mode === 'lantern' ? 7 + Math.random() * 6 : mode === 'snow' ? 2 + Math.random() * 3.5 : 3 + Math.random() * 4) * depth,
    phase: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.04,
    angle: Math.random() * Math.PI * 2,
    alpha: (0.45 + Math.random() * 0.42) * depth,
    color,
    mode,
  };
}

function spawnThemeBurst(t, originX, originY, count) {
  const spec = THEME_DECOR[t];
  if (!spec || !themeCanvasEl || !canRunThemeCanvas()) return;
  const w = themeCanvasEl.width || window.innerWidth || 360;
  const h = themeCanvasEl.height || window.innerHeight || 640;
  const cx = typeof originX === 'number' ? originX : w * (0.28 + Math.random() * 0.44);
  const cy = typeof originY === 'number' ? originY : h * (0.2 + Math.random() * 0.25);
  const colors = spec.palette || ['#ffd54f', '#ff5252', '#ffffff'];
  const total = Math.max(12, Math.min(40, count || 28));
  for (let i = 0; i < total; i++) {
    const ang = (Math.PI * 2 * i) / total + (Math.random() - 0.5) * 0.22;
    const spd = 1.6 + Math.random() * 3.8;
    themeBurstParticles.push({
      x: cx,
      y: cy,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - (spec.canvasMode === 'confetti' ? 1.5 : 0.4),
      life: 1,
      decay: 0.014 + Math.random() * 0.012,
      size: spec.canvasMode === 'confetti' ? 5 + Math.random() * 4 : 2.5 + Math.random() * 2.5,
      color: colors[i % colors.length],
      shape: spec.canvasMode === 'confetti' ? 'rect' : 'dot',
    });
  }
  ensureThemeCanvasLoop();
}

function triggerThemeBurst(t, originX, originY) {
  const key = t || themeForDate(new Date());
  if (!key || !THEME_DECOR[key]) return;
  spawnThemeBurst(key, originX, originY, 30);
}

function ensureThemeCanvasLoop() {
  if (!themeCanvasEl || !canRunThemeCanvas()) return;
  if (themeCanvasRaf !== null) return;
  let ctx = null;
  try { ctx = themeCanvasEl.getContext('2d'); } catch (e) { ctx = null; }
  if (!ctx) return;
  const tick = () => {
    themeCanvasRaf = null;
    if (!themeCanvasEl || !canRunThemeCanvas()) return;
    const w = Math.max(1, window.innerWidth || 360);
    const h = Math.max(1, window.innerHeight || 640);
    if (themeCanvasEl.width !== w || themeCanvasEl.height !== h) {
      themeCanvasEl.width = w;
      themeCanvasEl.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    const spec = THEME_DECOR[themeCanvasMode] || {};
    for (let i = 0; i < themeCanvasParticles.length; i++) {
      const p = themeCanvasParticles[i];
      p.phase += 0.025;
      p.angle += p.spin;
      p.x += p.vx + Math.sin(p.phase) * 0.45;
      p.y += p.vy;
      if (p.y > h + 22 || p.y < -26 || p.x < -30 || p.x > w + 30) {
        themeCanvasParticles[i] = makeAmbientParticle(p.mode, w, h, false, spec.palette);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      if (p.mode === 'snow' || p.mode === 'med' || p.mode === 'ember' || p.mode === 'firework' || p.mode === 'star') {
        ctx.beginPath();
        ctx.arc(0, 0, p.r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.mode === 'lantern') {
        ctx.fillRect(-p.r * 0.65, -p.r * 0.85, p.r * 1.3, p.r * 1.7);
      } else {
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r * 1.35, p.r * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    for (let j = themeBurstParticles.length - 1; j >= 0; j--) {
      const b = themeBurstParticles[j];
      b.x += b.vx;
      b.y += b.vy;
      b.vy += 0.05;
      b.life -= b.decay;
      if (b.life <= 0) {
        themeBurstParticles.splice(j, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = Math.max(0, b.life);
      ctx.fillStyle = b.color;
      if (b.shape === 'rect') ctx.fillRect(b.x, b.y, b.size, b.size * 0.6);
      else {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    themeCanvasRaf = window.requestAnimationFrame(tick);
  };
  themeCanvasRaf = window.requestAnimationFrame(tick);
}

function syncThemeCanvasPause() {
  if (!themeCanvasEl) return;
  if (canRunThemeCanvas()) ensureThemeCanvasLoop();
  else stopThemeCanvas();
}

function renderThemeDecor(t) {
  const layer = $('theme-decor');
  if (!layer) return;
  if (t === decorThemeShown) return;
  stopThemeCanvas();
  themeCanvasEl = null;
  themeCanvasParticles = [];
  themeBurstParticles = [];
  themeCanvasMode = t || '';
  decorThemeShown = t;
  layer.classList.remove('canvas-active');
  if (!t || !THEME_DECOR[t]) { layer.classList.add('hidden'); layer.innerHTML = ''; return; }
  const d = THEME_DECOR[t];
  const f = (d.fall && DECOR_FALLS[d.fall]) ? DECOR_FALLS[d.fall] : DECOR_FALLS.sparkle;
  let html = '';
  if (d.garland) html += '<div class="theme-garland ' + d.garland + '"></div>';
  html += '<canvas id="theme-canvas" class="theme-canvas"></canvas>';
  for (let i = 0; i < f.n; i++) {
    const left = Math.round(((i + 0.5) * 100) / f.n + ((i * 37) % 7) - 3);
    const size = f.size[0] + ((i * 7) % (f.size[1] - f.size[0] + 1));
    const dur = f.dur[0] + ((i * 13) % (f.dur[1] - f.dur[0] + 1));
    const delay = -((i * 29) % 12);
    html += '<span class="decor-fall' + (f.rise ? ' rise' : '') + '" style="left:' + left + '%;font-size:' + size + 'px;animation-duration:' + dur + 's;animation-delay:' + delay + 's">' + f.ch + '</span>';
  }
  html += '<button type="button" id="theme-decor-badge" class="decor-bl" title="Mở thiệp chúc mừng lễ hội" aria-label="Mở thiệp chúc mừng lễ hội">' + d.bl + '</button>';
  layer.innerHTML = html;
  layer.classList.remove('hidden');

  const badge = $('theme-decor-badge');
  if (badge) {
    badge.addEventListener('click', () => {
      openThemeCard(t);
      triggerThemeBurst(t);
    });
  }
  const canvas = $('theme-canvas');
  let ctx = null;
  const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '');
  if (!isJsdom && canvas && typeof canvas.getContext === 'function') {
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
  }
  if (ctx) {
    themeCanvasEl = canvas;
    layer.classList.add('canvas-active');
    const w = Math.max(1, window.innerWidth || 360);
    const h = Math.max(1, window.innerHeight || 640);
    canvas.width = w;
    canvas.height = h;
    const count = (d.canvasMode === 'snow' || d.canvasMode === 'tet') ? 32 : 24;
    for (let i = 0; i < count; i++) {
      themeCanvasParticles.push(makeAmbientParticle(d.canvasMode, w, h, true, d.palette));
    }
    if (d.canvasMode === 'firework' || d.canvasMode === 'tet' || d.canvasMode === 'confetti') {
      spawnThemeBurst(t, w * 0.35, h * 0.24, 24);
      spawnThemeBurst(t, w * 0.72, h * 0.28, 22);
    }
    ensureThemeCanvasLoop();
  }
}

/* Nhạc đệm dịp lễ (v64, nâng cấp v133): đủ 13 lễ, hòa âm 2 bè dịu tai (lọc lowpass),
 * nút bật/tắt cục bộ (không vào sao lưu), tự ngắt ngay khi TTS/STT/báo động bật. */
const THEME_MUSIC = {
  newyear:   { bpm: 124, voice: 'celesta',  notes: [[72, 0.5], [76, 0.5], [79, 1], [84, 1], [83, 0.5], [79, 0.5], [76, 1], [79, 2]], harmony: [[60, 2], [67, 2], [64, 2], [60, 2]] },
  tet:       { bpm: 120, voice: 'danTranh', notes: [[72, 1], [76, 1], [79, 1], [81, 1], [79, 1], [76, 1], [74, 1], [76, 2], [74, 1], [72, 1], [74, 1], [76, 1], [79, 2], [76, 1], [74, 1], [72, 2]], harmony: [[60, 4], [65, 4], [62, 4], [67, 4], [60, 4]] },
  thaythuoc: { bpm: 108, voice: 'musicBox', notes: [[67, 1], [71, 1], [74, 1], [79, 1.5], [76, 0.5], [74, 1], [71, 1], [72, 2]], harmony: [[55, 4], [60, 3], [55, 2]] },
  phunuqt:   { bpm: 112, voice: 'celesta',  notes: [[69, 1], [72, 1], [76, 1], [79, 1], [76, 1], [74, 1], [72, 2]], harmony: [[57, 4], [62, 2], [60, 2]] },
  gioto:     { bpm: 92,  voice: 'danTranh', notes: [[67, 1.5], [69, 0.5], [72, 1], [74, 1], [72, 1], [69, 1], [67, 2]], harmony: [[55, 4], [57, 2], [55, 2]] },
  giaiphong: { bpm: 126, voice: 'bell',     notes: [[67, 0.5], [67, 0.5], [72, 1], [76, 1], [79, 1], [76, 1], [74, 1], [79, 2]], harmony: [[60, 4], [64, 2], [67, 2]] },
  laodong:   { bpm: 122, voice: 'celesta',  notes: [[69, 1], [72, 1], [74, 1], [76, 1], [74, 1], [72, 1], [69, 2]], harmony: [[57, 4], [62, 2], [57, 2]] },
  quockhanh: { bpm: 118, voice: 'bell',     notes: [[72, 1], [72, 0.5], [74, 0.5], [76, 1], [79, 1.5], [76, 0.5], [74, 1], [72, 2]], harmony: [[60, 4], [65, 2], [60, 2]] },
  trungthu:  { bpm: 96,  voice: 'danTranh', notes: [[72, 1], [76, 1], [79, 1], [76, 1], [74, 1], [72, 1], [69, 1], [72, 2], [74, 1], [76, 1], [74, 1], [69, 1], [67, 3]], harmony: [[60, 4], [57, 4], [62, 4], [55, 4]] },
  phunuvn:   { bpm: 108, voice: 'musicBox', notes: [[72, 1], [74, 1], [76, 1], [79, 1], [76, 1], [74, 1], [72, 2]], harmony: [[60, 4], [64, 2], [60, 2]] },
  nhagiao:   { bpm: 100, voice: 'musicBox', notes: [[69, 1], [72, 1], [74, 1], [76, 1], [74, 1], [72, 1], [71, 2]], harmony: [[57, 4], [62, 2], [59, 2]] },
  qdnd:      { bpm: 116, voice: 'bell',     notes: [[67, 1], [72, 1], [76, 1], [79, 1], [76, 1], [72, 1], [74, 2]], harmony: [[55, 4], [60, 2], [55, 2]] },
  xmas:      { bpm: 112, voice: 'celesta',  notes: [[64, 1], [64, 1], [64, 2], [64, 1], [64, 1], [64, 2], [64, 1], [67, 1], [60, 1.5], [62, 0.5], [64, 4]], harmony: [[60, 4], [60, 4], [60, 4], [60, 4]] },
};
function loadThemeMusicMuted() {
  try { return localStorage.getItem(THEME_MUSIC_MUTED_KEY) === '1'; } catch (e) { return false; }
}
function saveThemeMusicMuted(muted) {
  try { localStorage.setItem(THEME_MUSIC_MUTED_KEY, muted ? '1' : '0'); } catch (e) {}
}
const themeMusicState = { playing: false, theme: '', playedFor: '', pending: '', muted: loadThemeMusicMuted() };
let themeCtx = null;
let themeMaster = null;
let themeStopTimer = null;
function themeMusicSeconds(t) {
  const spec = THEME_MUSIC[t];
  if (!spec) return 0;
  return (spec.notes.reduce((a, n) => a + n[1], 0) * 60) / spec.bpm;
}
function syncThemeMusicButtons() {
  const muted = themeMusicState.muted;
  const bBtn = $('theme-banner-music');
  if (bBtn) {
    bBtn.classList.toggle('is-muted', muted);
    bBtn.textContent = muted ? '🔇' : '🎵';
  }
  const cBtn = $('theme-card-music');
  if (cBtn) {
    cBtn.textContent = muted ? '🔇 Đã tắt nhạc' : (themeMusicState.playing ? '⏹ Tắt nhạc' : '🎵 Nghe nhạc');
  }
}
function stopThemeMusic(fadeSec) {
  if (themeStopTimer) { clearTimeout(themeStopTimer); themeStopTimer = null; }
  const m = themeMaster;
  const ctx = themeCtx;
  themeMaster = null;
  themeMusicState.playing = false;
  themeMusicState.theme = '';
  if (m && ctx) {
    try {
      const now = ctx.currentTime;
      const f = fadeSec || 0.15;
      m.gain.cancelScheduledValues(now);
      m.gain.setValueAtTime(m.gain.value, now);
      m.gain.linearRampToValueAtTime(0.0001, now + f);
      setTimeout(() => { try { m.disconnect(); } catch (e) { /* bỏ qua */ } }, (f + 0.1) * 1000);
    } catch (e) { /* bỏ qua */ }
  }
  syncThemeMusicButtons();
}
function playThemeChime() {
  if (themeMusicState.muted) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    if (!themeCtx || themeCtx.state === 'closed') themeCtx = new AC();
    if (themeCtx.state === 'suspended') themeCtx.resume().catch(() => {});
    const now = themeCtx.currentTime;
    const g = themeCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    const o = themeCtx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(880, now);
    o.frequency.exponentialRampToValueAtTime(1318.5, now + 0.18);
    o.connect(g);
    g.connect(themeCtx.destination);
    o.start(now);
    o.stop(now + 0.46);
  } catch (e) {}
}
function scheduleThemeVoice(ctx, dest, list, spb, oscType, peakGain) {
  let at = ctx.currentTime + 0.06;
  (list || []).forEach((pair) => {
    const midi = pair[0];
    const dur = pair[1] * spb;
    if (midi > 0) {
      const fr = 440 * Math.pow(2, (midi - 69) / 12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(peakGain, at + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(0.12, dur * 0.92));
      const o1 = ctx.createOscillator();
      o1.type = oscType;
      o1.frequency.value = fr;
      o1.connect(g);
      const o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = fr * (oscType === 'triangle' ? 1 : 2);
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      o2.connect(g2);
      g2.connect(g);
      g.connect(dest);
      o1.start(at);
      o2.start(at);
      o1.stop(at + dur);
      o2.stop(at + dur);
    }
    at += dur;
  });
}
function playThemeMusic(t, forcePlay) {
  const spec = THEME_MUSIC[t];
  if (!spec) return;
  if (themeMusicState.muted && !forcePlay) return;
  if (forcePlay && themeMusicState.muted) {
    themeMusicState.muted = false;
    saveThemeMusicMuted(false);
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { syncThemeMusicButtons(); return; }
  stopThemeMusic();
  try {
    if (!themeCtx || themeCtx.state === 'closed') themeCtx = new AC();
    if (themeCtx.state === 'suspended') {
      themeMusicState.pending = t;
      themeCtx.resume().catch(() => {});
      if (themeCtx.state !== 'running') { syncThemeMusicButtons(); return; }
    }
    themeMusicState.pending = '';
    themeMaster = themeCtx.createGain();
    themeMaster.gain.value = 0.14;
    let outNode = themeMaster;
    if (typeof themeCtx.createBiquadFilter === 'function') {
      const lp = themeCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;
      themeMaster.connect(lp);
      lp.connect(themeCtx.destination);
      outNode = themeMaster;
    } else {
      themeMaster.connect(themeCtx.destination);
    }
    const spb = 60 / spec.bpm;
    const oscType = spec.voice === 'bell' ? 'sine' : (spec.voice === 'danTranh' ? 'triangle' : 'triangle');
    scheduleThemeVoice(themeCtx, outNode, spec.notes, spb, oscType, 0.55);
    if (Array.isArray(spec.harmony) && spec.harmony.length) {
      scheduleThemeVoice(themeCtx, outNode, spec.harmony, spb, 'sine', 0.2);
    }
    themeMusicState.playing = true;
    themeMusicState.theme = t;
    themeStopTimer = setTimeout(() => stopThemeMusic(0.5), themeMusicSeconds(t) * 1000 + 80);
  } catch (e) { /* thiết bị không phát được tiếng: bỏ qua, không làm hỏng app */ }
  syncThemeMusicButtons();
}

function clearThemeCardTimer() {
  if (themeCardAutoTimer) { clearTimeout(themeCardAutoTimer); themeCardAutoTimer = null; }
}
function closeThemeCard() {
  clearThemeCardTimer();
  const modal = $('theme-card-modal');
  if (modal) modal.classList.add('hidden');
}
function openThemeCard(t, isAuto) {
  const key = t || themeForDate(new Date());
  const cfg = THEME_CARD_CONFIG[key];
  const modal = $('theme-card-modal');
  if (!cfg || !modal) return;
  clearThemeCardTimer();
  if ($('theme-card-art')) $('theme-card-art').textContent = cfg.art;
  if ($('theme-card-title')) $('theme-card-title').textContent = cfg.title;
  if ($('theme-card-msg')) $('theme-card-msg').textContent = getThemeGreeting(key, new Date(), typeof currentOperator !== 'undefined' ? currentOperator : '');
  const fortune = $('theme-card-fortune');
  if (fortune) { fortune.classList.add('hidden'); fortune.textContent = ''; }
  if ($('theme-card-act')) $('theme-card-act').textContent = cfg.actionLabel;
  modal.dataset.theme = key;
  modal.classList.remove('hidden');
  syncThemeMusicButtons();
  if (isAuto) {
    themeCardAutoTimer = setTimeout(closeThemeCard, 7000);
  }
}
function markThemeCardSeen(t) {
  try {
    const key = LabStore.localDayKey(new Date()) + ':' + t;
    localStorage.setItem(THEME_CARD_SEEN_KEY, key);
  } catch (e) {}
}
function hasSeenThemeCardToday(t) {
  try {
    return localStorage.getItem(THEME_CARD_SEEN_KEY) === (LabStore.localDayKey(new Date()) + ':' + t);
  } catch (e) { return false; }
}
function maybeAutoShowThemeCard(t) {
  if (!t || !THEME_CARD_CONFIG[t]) return false;
  if (typeof currentOperator === 'undefined' || !currentOperator) return false;
  if (hasSeenThemeCardToday(t)) return false;
  const alarm = $('alarm-banner');
  if (alarm && !alarm.classList.contains('hidden')) return false;
  const scanner = $('scanner-modal');
  if (scanner && !scanner.classList.contains('hidden')) return false;
  const voiceSheet = $('voice-sheet');
  if (voiceSheet && !voiceSheet.classList.contains('hidden')) return false;
  markThemeCardSeen(t);
  openThemeCard(t, true);
  return true;
}

/* Tắt lời chúc chỉ là TẠM THỜI (v63, đúng ý Minh chốt 2026-11-08): bấm ✕
 * ẩn lời chúc của chủ đề đang xem; hễ rời sang chủ đề khác rồi quay lại —
 * hoặc mở lại app — là lời chúc hiện tiếp, không tắt hẳn. */
let bannerDismissedTheme = '';
let lastThemeApplied = null;
function applyTheme() {
  const t = themeForDate(new Date());
  if (lastThemeApplied !== null && t !== lastThemeApplied) {
    bannerDismissedTheme = '';
    closeThemeCard();
  }
  lastThemeApplied = t;
  THEME_KEYS.forEach((k) => document.body.classList.toggle('theme-' + k, t === k));
  renderThemeDecor(t);
  const banner = $('theme-banner');
  if (!banner) return;
  const show = !!t && bannerDismissedTheme !== t;
  banner.classList.toggle('hidden', !show);
  if (show) {
    $('theme-banner-text').textContent = getThemeGreeting(t, new Date(), typeof currentOperator !== 'undefined' ? currentOperator : '');
    const d = THEME_DECOR[t] || { l: '', r: '' };
    $('theme-banner-decor-l').textContent = d.l;
    $('theme-banner-decor-r').textContent = d.r;
  }
  /* Nhạc đệm (v64, nâng cấp v133): phát một lần cho mỗi lần lời chúc hiện nếu chưa tắt tiếng */
  const musicKey = show && THEME_MUSIC[t] ? t : '';
  if (musicKey) {
    if (themeMusicState.playedFor !== musicKey) {
      themeMusicState.playedFor = musicKey;
      if (!themeMusicState.muted) playThemeMusic(musicKey);
    }
  } else {
    themeMusicState.playedFor = '';
    themeMusicState.pending = '';
    if (themeMusicState.playing) stopThemeMusic();
  }
  syncThemeMusicButtons();
}
function initTheme() {
  const close = $('theme-banner-close');
  if (close) close.addEventListener('click', (e) => {
    e.stopPropagation();
    bannerDismissedTheme = themeForDate(new Date());
    applyTheme();
  });
  const mainBtn = $('theme-banner-main');
  if (mainBtn) mainBtn.addEventListener('click', () => {
    const t = themeForDate(new Date());
    if (t) openThemeCard(t, false);
  });
  const burstBtn = $('theme-banner-burst');
  if (burstBtn) burstBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    triggerThemeBurst(themeForDate(new Date()));
    playThemeChime();
  });
  const musicBtn = $('theme-banner-music');
  if (musicBtn) musicBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const t = themeForDate(new Date());
    if (themeMusicState.playing) {
      themeMusicState.muted = true;
      saveThemeMusicMuted(true);
      stopThemeMusic(0.15);
    } else if (t && THEME_MUSIC[t]) {
      playThemeMusic(t, true);
    }
  });
  const cardModal = $('theme-card-modal');
  if (cardModal) cardModal.addEventListener('click', (e) => {
    if (e.target === cardModal) closeThemeCard();
  });
  if ($('theme-card-close')) $('theme-card-close').addEventListener('click', closeThemeCard);
  if ($('theme-card-act')) $('theme-card-act').addEventListener('click', () => {
    clearThemeCardTimer();
    const t = (cardModal && cardModal.dataset.theme) || themeForDate(new Date());
    const cfg = THEME_CARD_CONFIG[t];
    const fortune = $('theme-card-fortune');
    if (cfg && fortune && Array.isArray(cfg.fortunes) && cfg.fortunes.length) {
      fortune.textContent = cfg.fortunes[Math.floor(Math.random() * cfg.fortunes.length)];
      fortune.classList.remove('hidden');
    }
    triggerThemeBurst(t);
    playThemeChime();
  });
  if ($('theme-card-music')) $('theme-card-music').addEventListener('click', () => {
    clearThemeCardTimer();
    const t = (cardModal && cardModal.dataset.theme) || themeForDate(new Date());
    if (themeMusicState.playing) {
      themeMusicState.muted = true;
      saveThemeMusicMuted(true);
      stopThemeMusic(0.15);
    } else if (t && THEME_MUSIC[t]) {
      playThemeMusic(t, true);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cardModal && !cardModal.classList.contains('hidden')) closeThemeCard();
  });
  /* Nếu nhạc đang chờ vì trình duyệt chặn autoplay, phát ở lần chạm đầu tiên */
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => {
    const p = themeMusicState.pending;
    if (p && !themeMusicState.muted && themeMusicState.playedFor === p && themeForDate(new Date()) === p) playThemeMusic(p);
  }, { passive: true }));
  applyTheme();
  /* Không tự bật popup che màn hình nếu đang chạy test/mở báo động; chỉ tự hiện khi đủ điều kiện */
  setTimeout(() => {
    const t = themeForDate(new Date());
    if (t && !bannerDismissedTheme) maybeAutoShowThemeCard(t);
  }, 450);
}

/* ================= Đồng bộ LAN (v87) =================
 * Nhiều máy (PC, điện thoại Android) trong cùng mạng LAN dùng CHUNG một dữ liệu mẫu qua một máy chủ
 * LabEntry (server/server.js) chạy trong phòng xét nghiệm. Mỗi máy vẫn là bản làm việc đầy đủ:
 * mất mạng vẫn nhập/phát hành bình thường, có mạng lại tự khớp (engine ở sync.js, luật gộp/xung
 * đột ở sync-core.js). Phần dưới đây chỉ là giao diện + nối với KTV/danh mục/nhật ký của app. */
const SYNC_PATH_LABEL = {
  note: 'Ghi chú', releaseAt: 'Phát hành', releaser: 'KTV phát hành', receiver: 'KTV nhận', testId: 'ID xét nghiệm',
  typeId: 'Loại xét nghiệm', deferReason: 'Lý do hẹn lại', deferNote: 'Ghi chú hẹn lại', deferAt: 'Giờ hẹn lại',
  rejectReason: 'Lý do từ chối', rejectNote: 'Ghi chú từ chối', rejectAt: 'Giờ từ chối',
  performer: 'KTV thực hiện', resultAt: 'Giờ lưu kết quả', urgent: 'Mẫu khẩn', timerEndsAt: 'Hẹn giờ',
};
let syncRefreshTimer = null;

function syncPathLabel(c, path) {
  if (path.indexOf('results.') === 0) {
    const type = getTestType(c.typeId);
    const f = type && type.fields.find((x) => x.key === path.slice(8));
    return f ? f.label : path.slice(8);
  }
  return SYNC_PATH_LABEL[path] || path;
}
function syncValueText(path, v) {
  if (v === null || v === undefined || v === '') return '(trống)';
  if (typeof v === 'boolean') return v ? 'Có' : 'Không';
  if (/At$/.test(path) && typeof v === 'string') return fmtFull(v);
  return String(v);
}
function syncWho(c) { return c.operator ? 'KTV ' + c.operator : 'một máy khác'; }

/* Mỗi xung đột hiện bằng lời dễ hiểu + nút chọn. Trả về { html, choices } */
function describeConflict(c) {
  const typeName = (getTestType(c.typeId) || {}).name || c.typeId || '';
  const head = c.testId ? '<b>Mẫu ' + esc(c.testId) + '</b>' + (typeName ? ' · ' + esc(typeName) : '') : '<b>Danh mục xét nghiệm</b>';
  /* resultAt/timerEndsAt là dấu giờ tự động đi kèm thao tác — không đưa vào lời giải thích cho KTV */
  const rows = (c.paths || []).filter((p) => p.reason !== 'content-changed' && p.path !== 'resultAt' && p.path !== 'timerEndsAt').map((p) =>
    '<div class="sync-row"><span class="sync-lbl">' + esc(syncPathLabel(c, p.path)) + '</span>' +
    '<span class="sync-mine">' + esc(syncWho(c)) + ': <b>' + esc(syncValueText(p.path, p.mine)) + '</b></span>' +
    '<span class="sync-theirs">Đang lưu: <b>' + esc(syncValueText(p.path, p.theirs)) + '</b></span></div>').join('');
  const stale = (c.paths || []).some((p) => p.reason === 'content-changed');
  let text = '';
  let choices = [['keep-server', 'Đã hiểu']];
  if (c.kind === 'field') {
    if (stale) text = 'Chưa phát hành được: kết quả đã bị máy khác đổi sau khi ' + esc(syncWho(c)) + ' xem. Hãy xem lại kết quả mới rồi phát hành.';
    else { text = esc(syncWho(c)) + ' nhập khác với bản đang lưu (máy khác đã sửa trước). Bản đang lưu được giữ — chọn bản đúng:'; choices = [['keep-server', 'Giữ bản đang lưu'], ['apply-mine', 'Dùng bản của ' + (c.operator ? c.operator : 'máy kia')]]; }
  } else if (c.kind === 'duplicate-intake') {
    if (c.info) text = 'Mẫu này được tiếp nhận ở 2 máy cùng lúc — đã gộp thành MỘT bản ghi, không bị trùng.';
    else { text = 'Mẫu này được tiếp nhận ở 2 máy với nội dung khác nhau. Bản ghi chung giữ bản đến trước — chọn giá trị đúng:'; choices = [['keep-server', 'Giữ bản đang lưu'], ['apply-mine', 'Dùng bản của ' + (c.operator ? c.operator : 'máy kia')]]; }
  } else if (c.kind === 'edit-on-released') {
    text = 'Mẫu đã PHÁT HÀNH nên được bảo vệ: thay đổi của ' + esc(syncWho(c)) + ' bị từ chối, kết quả phát hành giữ nguyên. Muốn sửa thật sự thì Hủy phát hành ở trang Xem trước.';
  } else if (c.kind === 'delete-released') {
    text = esc(syncWho(c)) + ' định xóa mẫu đã PHÁT HÀNH — bị từ chối, mẫu vẫn còn nguyên.';
  } else if (c.kind === 'delete-stale') {
    text = esc(syncWho(c)) + ' định xóa mẫu này nhưng mẫu vừa được máy khác sửa — chưa xóa. Mở mẫu xem lại, cần thì xóa lại.';
  } else if (c.kind === 'unrelease-stale') {
    text = 'Hủy phát hành bị từ chối vì mẫu đã thay đổi từ lúc ' + esc(syncWho(c)) + ' xem. Mở lại mẫu để xem bản mới.';
  } else if (c.kind === 'edit-on-deleted') {
    text = 'Mẫu này đã bị xóa ở máy khác, nhưng ' + esc(syncWho(c)) + ' vừa sửa nó. Giữ trạng thái xóa, hay khôi phục mẫu cùng thay đổi của ' + esc(c.operator || 'máy kia') + '?';
    choices = [['keep-server', 'Giữ trạng thái xóa'], ['apply-mine', 'Khôi phục mẫu']];
  } else if (c.kind === 'types-conflict') {
    text = 'Danh mục xét nghiệm đã được sửa ở máy khác lúc ' + esc(syncWho(c)) + ' cũng sửa. Danh mục chung được giữ — chọn:';
    choices = [['keep-server', 'Giữ danh mục chung'], ['apply-mine', 'Dùng danh mục của ' + (c.operator ? c.operator : 'máy kia')]];
  } else if (c.kind === 'tray-conflict') {
    if (c.reason === 'duplicate-sample') {
      text = 'Không cắm được mẫu <b>' + esc(c.testId || '') + '</b> vào khay ' + esc(c.trayCode || '') +
        ': mẫu này vừa được ' + esc(syncWho(c)) + ' cắm ở khay ' + esc(c.existingTray || '') +
        (Number.isInteger(c.existingSlot) ? ' (vị trí số ' + (c.existingSlot + 1) + ')' : '') + '.';
    } else {
      text = 'Ô trên khay ' + esc(c.trayCode || '') + ' đã có mẫu <b>' + esc(c.existingSampleId || '') +
        '</b> từ ' + esc(syncWho(c)) + ' — giữ mẫu đang có, mẫu <b>' + esc(c.testId || '') + '</b> chưa được ghi đè.';
    }
  } else {
    text = 'Có thay đổi chưa áp dụng được.';
  }
  const btns = choices.map(([ch, label], i) =>
    '<button type="button" class="mini-btn' + (i === 0 ? '' : ' primary') + '" data-sync-resolve="' + esc(c.id) + '" data-choice="' + ch + '">' + esc(label) + '</button>').join('');
  return '<div class="sync-conflict ' + (c.info ? 'info' : '') + '"><div class="sync-c-head">' + head + '<span class="sync-c-when">' + esc(fmtFull(c.at)) + '</span></div>' +
    '<div class="sync-c-text">' + text + '</div>' + rows + '<div class="sync-c-btns">' + btns + '</div></div>';
}

function syncStatusText(s) {
  const when = s.lastOkAt ? ' · khớp lúc ' + fmtFull(s.lastOkAt) : '';
  if (!s.enabled) return 'Chưa nối máy chủ — máy này đang dùng dữ liệu riêng.';
  if (s.paused || s.mode === 'paused') return '⏸ Đang tạm ngắt đồng bộ' + (s.pending ? ' · ' + s.pending + ' thay đổi chờ gửi' : '') + '. Bấm “Nối lại” để dùng chung dữ liệu.';
  if (s.mode === 'online') return '🟢 Đang dùng chung dữ liệu với máy chủ ' + s.url + when + (s.pending ? ' · đang gửi ' + s.pending + ' thay đổi' : '');
  if (s.mode === 'connecting') return '🔄 Đang nối máy chủ ' + s.url + '…';
  return '🟠 Mất kết nối máy chủ — bạn vẫn làm việc bình thường trên máy này' + (s.pending ? ' (' + s.pending + ' thay đổi sẽ tự gửi khi có mạng lại)' : '') + '.';
}

function renderSyncStatus(s) {
  s = s || (labSync ? labSync.getStatus() : { enabled: false });
  const bar = $('sync-bar');
  if (bar) {
    const conflicts = labSync ? labSync.getConflicts().filter((c) => !c.info).length : 0;
    const infos = labSync ? labSync.getConflicts().length - conflicts : 0;
    bar.classList.toggle('hidden', !s.enabled);
    bar.classList.remove('online', 'offline', 'alert');
    let text = '';
    if (s.enabled) {
      if (conflicts > 0) { bar.classList.add('alert'); text = '⚠ ' + conflicts + ' xung đột cần KTV xem và chọn' + (s.mode !== 'online' ? ' · mất kết nối' : ''); }
      else if (s.paused || s.mode === 'paused') { bar.classList.add('offline'); text = '⏸ Tạm ngắt đồng bộ' + (s.pending ? ' · ' + s.pending + ' thay đổi chờ gửi' : ''); }
      else if (s.mode === 'online') { bar.classList.add('online'); text = '🟢 Dùng chung dữ liệu · ' + (s.pending ? 'đang gửi ' + s.pending + ' thay đổi' : 'đã khớp') + (infos ? ' · ' + infos + ' thông báo' : ''); }
      else if (s.mode === 'connecting') { bar.classList.add('offline'); text = '🔄 Đang nối máy chủ…'; }
      else { bar.classList.add('offline'); text = '🟠 Mất mạng — làm việc riêng trên máy này' + (s.pending ? ' · ' + s.pending + ' thay đổi chờ gửi' : '') + '. Có mạng lại sẽ tự khớp.'; }
    }
    $('sync-bar-text').textContent = text;
  }
  const modal = $('sync-modal');
  if (modal && !modal.classList.contains('hidden')) renderSyncDialog();
}

function renderSyncDialog() {
  if (!labSync) return;
  const s = labSync.getStatus();
  const st = labSync.getState();
  $('sync-status-line').textContent = syncStatusText(s);
  const urlEl = $('sync-url');
  if (urlEl && document.activeElement !== urlEl && !urlEl.value) urlEl.value = (s.url || '').replace(/^http:\/\//, '').replace(/:8787$/, '');
  const passEl = $('sync-passcode');
  if (passEl && document.activeElement !== passEl && !passEl.value && st.passcode) passEl.value = st.passcode;
  $('btn-sync-now').classList.toggle('hidden', !s.enabled);
  $('btn-sync-pause').classList.toggle('hidden', !s.enabled);
  $('btn-sync-pause').textContent = (s.paused || s.mode === 'paused') ? '▶ Nối lại' : '⏸ Tạm ngắt';
  $('btn-sync-forget').classList.toggle('hidden', !s.enabled);
  const list = labSync.getConflicts();
  $('sync-conflict-count').textContent = list.length ? '(' + list.length + ')' : '';
  $('sync-conflicts').innerHTML = list.length ? list.map(describeConflict).join('') : '<div class="empty-msg">Không có xung đột nào cần xem.</div>';
  const httpsBlock = location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !(window.LabAlarmNative);
  $('sync-hint').classList.toggle('hidden', !httpsBlock);
}

function openSyncDialog() {
  if (!labSync) { toast('Bản trình duyệt này chưa hỗ trợ đồng bộ LAN'); return; }
  $('sync-discover-msg').textContent = '';
  $('sync-modal').classList.remove('hidden');
  renderSyncDialog();
}
function closeSyncDialog() { $('sync-modal').classList.add('hidden'); }

async function syncConnectClicked() {
  const msg = $('sync-discover-msg');
  const val = $('sync-url').value.trim();
  const passEl = $('sync-passcode');
  const passcode = passEl ? passEl.value : '';
  if (!val) { msg.textContent = 'Nhập địa chỉ máy chủ (ví dụ 192.168.1.10) — máy chủ hiện địa chỉ này trên màn hình của nó.'; return; }
  msg.textContent = 'Đang nối…';
  const r = await labSync.connect(val, passcode);
  msg.textContent = r.ok ? '✅ Đã nối máy chủ. Dữ liệu từ giờ dùng chung.' : '❌ ' + r.error;
  renderSyncDialog();
}

/* Tìm máy chủ: thử các địa chỉ LAN hay gặp (cổng 8787) — chạy được khi trang cho phép gọi http (app Android / trang do chính máy chủ phát) */
async function syncDiscoverClicked() {
  const msg = $('sync-discover-msg');
  const prefixes = [];
  const m = /(\d+\.\d+\.\d+)\.\d+/.exec($('sync-url').value || (labSync.getState().url || ''));
  if (m) prefixes.push(m[1]);
  ['192.168.1', '192.168.0', '192.168.100', '192.168.2', '10.0.0', '10.0.1', '172.16.0'].forEach((p) => { if (!prefixes.includes(p)) prefixes.push(p); });
  const cands = [];
  prefixes.forEach((p) => { for (let i = 1; i < 255; i++) cands.push('http://' + p + '.' + i + ':8787'); });
  msg.textContent = 'Đang tìm máy chủ trong mạng… (có thể mất ~1 phút)';
  const found = await labSync.discover(cands, (n) => { if (n % 60 === 0) msg.textContent = 'Đang tìm máy chủ… ' + Math.round(100 * n / cands.length) + '%'; });
  if (found) {
    $('sync-url').value = found.url.replace(/^http:\/\//, '').replace(/:8787$/, '');
    msg.textContent = '✅ Thấy máy chủ ở ' + found.url + ' — bấm Kết nối.';
  } else {
    msg.textContent = 'Không thấy máy chủ. Kiểm tra: máy chủ đang chạy, cùng Wi-Fi/mạng, hoặc gõ địa chỉ do máy chủ hiển thị.';
  }
}

function scheduleSyncRefresh() {
  if (syncRefreshTimer) return;
  syncRefreshTimer = setTimeout(() => {
    syncRefreshTimer = null;
    try {
      refreshTypeSelects();
      renderOperatorControls();
      refreshCurrent();
      syncNativeAlarms();
      if (!$('summary-modal').classList.contains('hidden') && summaryUid) {
        if (store.getByUid(summaryUid)) openSummary(summaryUid); else closeSummary();
      }
      if (!$('view-form').classList.contains('hidden') && formState.uid && formState.base) {
        const cur = store.getByUid(formState.uid);
        if (cur && cur.rv !== formState.base.rv && !formState.warnedRemote) {
          formState.warnedRemote = true;
          toast('⚠ Mẫu đang mở vừa được máy khác cập nhật. Ô bạn không sửa giữ giá trị mới; nếu bạn sửa đúng ô máy khác vừa sửa, app sẽ báo xung đột để chọn (không ghi đè).');
        }
      }
    } catch (e) { /* lỗi vẽ lại không được làm hỏng đồng bộ */ }
  }, 60);
}

function mergeRemoteAudit(list) {
  const have = new Set(auditLog.map((e) => e.id));
  let added = 0;
  sanitizeAuditLog(list).forEach((e) => { if (!have.has(e.id)) { auditLog.push(e); have.add(e.id); added += 1; } });
  if (!added) return;
  auditLog.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  if (auditLog.length > AUDIT_CAP) auditLog = auditLog.slice(auditLog.length - AUDIT_CAP);
  saveAuditLog();
  if (!$('view-audit').classList.contains('hidden')) renderAuditLog();
}

function initSync() {
  if (typeof LabSync === 'undefined' || typeof LabSyncCore === 'undefined') return;
  let storage;
  try { storage = localStorage; } catch (e) { storage = null; }
  labSync = LabSync.create({
    store,
    storage: storage || undefined,
    hooks: {
      getTypes: () => getTestTypes(),
      applyRemoteTypes: (list) => {
        if (validateTypeDefs(list).length) return;
        applyingRemoteTypes = true;
        try { setTestTypes(list); ensureBuiltinTypes(); persistTypes(); } finally { applyingRemoteTypes = false; }
        refreshTypeSelects();
        if (!$('view-types').classList.contains('hidden')) renderTypes();
      },
      getStaff: () => staffList,
      applyRemoteStaff: (items) => {
        applyingRemoteStaff = true;
        try {
          items.forEach((it) => {
            const i = staffList.findIndex((x) => x.name.toLowerCase() === it.key);
            if (it.deleted) { if (i >= 0) staffList.splice(i, 1); return; }
            const e = normalizeStaffEntry(it.entry);
            if (!e) return;
            if (i >= 0) staffList[i] = e; else staffList.push(e);
          });
          persistStaff();
        } finally { applyingRemoteStaff = false; }
        if (currentOperator && !findStaff(currentOperator)) { setOperator(''); toast('KTV trực đã bị xóa khỏi danh sách ở máy khác — hãy chọn lại người trực'); }
        renderOperatorControls();
        if (!$('staff-modal').classList.contains('hidden')) renderStaffList();
      },
      getTrays: () => trays,
      applyRemoteTrays: (items) => {
        applyingRemoteTrays = true;
        try {
          items.forEach((it) => {
            const key = String(it.key || '').toUpperCase();
            const i = trays.findIndex((x) => x.code.toUpperCase() === key);
            if (it.deleted) { if (i >= 0) trays.splice(i, 1); return; }
            const clean = typeof LabTrayCore !== 'undefined' ? LabTrayCore.sanitizeTray(it.entry) : null;
            if (!clean) return;
            if (i >= 0) trays[i] = clean; else trays.push(clean);
          });
          saveTrays();
        } finally { applyingRemoteTrays = false; }
        clearTrayFindResult();
        if (!$('view-trays').classList.contains('hidden')) renderTrayList();
        if (!$('view-tray').classList.contains('hidden')) renderTrayDetail();
      },
      getAudit: () => auditLog,
      mergeAudit: mergeRemoteAudit,
      getAdminPin: () => adminPin,
      applyRemoteAdminPin: (entry) => {
        applyingRemoteAdminPin = true;
        try { adminPin = normalizeAdminPinObj(entry); persistAdminPin(); } finally { applyingRemoteAdminPin = false; }
        if (!$('staff-modal').classList.contains('hidden')) renderStaffList();
      },
      getOperator: () => currentOperator,
      onDataChanged: scheduleSyncRefresh,
      onStatus: renderSyncStatus,
      onNotice: (m) => toast(m),
      onStorageError: (e) => notifyStorageError(e),
      confirmAdopt: (info) => {
        if (!info.localRecords) return Promise.resolve(true);
        return Promise.resolve(confirm('Máy này đang có ' + info.localRecords + ' mẫu.\n\nNối vào máy chủ LabEntry sẽ GỬI các mẫu này vào dữ liệu chung' +
          (info.serverRecords ? ' (máy chủ đang có ' + info.serverRecords + ' mẫu)' : '') + ':\n• Mẫu trùng ID + loại và giống hệt nhau → gộp thành một.\n• Mẫu trùng nhưng khác nội dung → báo xung đột để KTV chọn, không mất gì.\n• Dữ liệu trên máy giữ nguyên và được lưu dự phòng.\n\nTiếp tục?'));
      },
    },
  });
  syncBridge.onChange = labSync.onStoreChange;
  labSync.init();
  renderSyncStatus();
  trySameOriginConnect();
}

/* Mở app bằng địa chỉ do chính máy chủ phát (http://<IP>:8787) → tự nối, KTV không phải cài đặt gì.
   Máy chủ đổi IP (DHCP) mà KTV mở lại bằng địa chỉ mới → tự cập nhật địa chỉ nếu đúng là máy chủ cũ. */
async function trySameOriginConnect() {
  try {
    if (!labSync || !/^https?:$/.test(location.protocol) || /github\.io$/i.test(location.hostname)) return;
    const st = labSync.getState();
    if (st.enabled && st.url === location.origin) return;
    let info;
    try { info = await labSync.probe(location.origin, 2500); } catch (e) { return; }
    if (st.enabled && st.serverId && info.serverId !== st.serverId) return; /* máy chủ khác: để KTV tự quyết trong hộp thoại */
    const r = await labSync.connect(location.origin, st.passcode || '');
    if (r.ok && !st.enabled) toast('Đã nối máy chủ LabEntry ' + location.host + ' — dữ liệu dùng chung với các máy khác');
    else if (!r.ok && r.error) toast(r.error);
  } catch (e) { /* không nối được: giữ chế độ riêng */ }
}


/* ================= F33 (v120): Lưu/Tìm mẫu theo khay =================
   Mẫu sau xét nghiệm được cắm vào khay vật lý theo thứ tự, mỗi lần cắm thì
   bắn ID mẫu. Khay có hình dạng hàng × cột (mặc định 4×10 = 40, Minh chốt
   2026-11-27), nhãn tự do và mã khay duy nhất in thành barcode Code39 dán
   lên khay. Logic thuần nằm ở tray-core.js (LabTrayCore); ở đây chỉ giữ
   trạng thái + lưu localStorage từng máy (labentry.trays.v1) + đồng bộ LAN
   (v122) + UI.
   Mọi thao tác khay đều qua cổng KTV trực (F22) và ghi nhật ký kiểm toán. */
const TRAYS_KEY = 'labentry.trays.v1';
const TRAYLABEL_KEY = 'labentry.traylabel.v1';
let trays = [];
let currentTrayCode = '';  /* khay đang mở ở màn hình chi tiết */
let trayHighlight = -1;     /* ô được làm nổi bật (vừa tìm thấy / vừa cắm) */
let traySelected = -1;      /* ô đang chọn xem chi tiết */
let trayTargetCell = -1;    /* ô trống đang chọn trước để cắm mẫu kế tiếp (v123) */
let trayKskMode = false;    /* v127: chế độ chạm ô trên khay để phát hành nhanh mẫu KSK */
let trayKskTypeFilter = ''; /* '' = tất cả loại KSK; hoặc typeId cụ thể */
let trayLabelSize = { mode: 'a4', w: 175, h: 85, fitPage: true };  /* khổ tem khay, nhớ theo máy */

function loadTrays() {
  try { trays = LabTrayCore.sanitizeTrays(JSON.parse(localStorage.getItem(TRAYS_KEY) || '[]')); }
  catch (e) { trays = []; }
}
function saveTrays() {
  safeStorageSet(TRAYS_KEY, JSON.stringify(trays));
  if (labSync && !applyingRemoteTrays) labSync.notifyTrays(trays);
}
function trayLabelSizeValue(sz) {
  if (!sz || sz.mode === 'a4') return 'a4';
  return sz.w + 'x' + sz.h;
}
function parseTrayLabelSize(val, fitPage) {
  if (!val || val === 'a4') return { mode: 'a4', w: 175, h: 85, fitPage: true };
  const parts = String(val).split('x').map((x) => parseInt(x, 10));
  if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
    return { mode: 'custom', w: parts[0], h: parts[1], fitPage: fitPage !== false };
  }
  return { mode: 'a4', w: 175, h: 85, fitPage: true };
}
function loadTrayLabelSize() {
  try {
    const s = JSON.parse(localStorage.getItem(TRAYLABEL_KEY) || 'null');
    if (s && s.mode === 'a4') {
      trayLabelSize = { mode: 'a4', w: 175, h: 85, fitPage: true };
      return;
    }
    if (s && Number.isFinite(s.w) && Number.isFinite(s.h) && s.w > 0 && s.h > 0) {
      trayLabelSize = { mode: 'custom', w: s.w, h: s.h, fitPage: s.fitPage !== false };
    }
  } catch (e) { /* giữ mặc định A4 */ }
}
function saveTrayLabelSize() {
  safeStorageSet(TRAYLABEL_KEY, JSON.stringify(trayLabelSize));
}

function trayDisplayName(tray) { return tray && tray.label ? tray.label : (tray ? tray.code : ''); }
function currentTray() { return LabTrayCore.getTray(trays, currentTrayCode); }

/* Tên loại XN gắn cho mẫu khi cắm: nếu ID có bản ghi kết quả trên máy thì
   lấy loại của bản ghi mới nhất — chỉ để hiển thị cho dễ nhận diện, việc
   lưu khay đứng độc lập theo ID ống mẫu. */
function trayRecordTypeName(code) {
  const matches = store.getAll().filter((r) => LabTrayCore.sameId(r.testId, code));
  if (!matches.length) return '';
  matches.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const t = getTestType(matches[0].typeId);
  return t ? t.name : '';
}

/* ID bản ghi kết quả gần-trùng đúng 1 ký tự (bài học OCR v119 áp cho khâu
   cắm mẫu: mã OCR mà suýt trùng một mẫu đã có thì nhiều khả năng đọc nhầm) */
function trayNearRecordId(code) {
  const id = LabTrayCore.normalizeId(code).toUpperCase();
  if (!id) return null;
  const all = store.getAll();
  for (const r of all) {
    const other = (r.testId || '').trim().toUpperCase();
    if (other.length !== id.length || other === id) continue;
    let diff = 0;
    for (let i = 0; i < id.length; i++) { if (other[i] !== id[i]) { diff += 1; if (diff > 1) break; } }
    if (diff === 1) return r.testId;
  }
  return null;
}

/* Cắm 1 mã vào khay đang mở — lõi dùng chung cho quét camera và nhập tay.
   Không tự báo lỗi ra UI; trả trạng thái để nơi gọi báo theo ngữ cảnh:
   placed | duplicate | full | no-operator | no-tray | empty | near */
function trayPlace(code, opts) {
  const o = opts || {};
  const tray = currentTray();
  if (!tray) return { status: 'no-tray' };
  if (!currentOperator) return { status: 'no-operator' };
  const id = LabTrayCore.normalizeId(code);
  if (!id) return { status: 'empty' };
  if ((o.ocr || o.fromCamera) && !o.ocrConfirmed && !LabTrayCore.findSample(trays, id)) {
    const nearPlaced = LabTrayCore.findNearPlaced(trays, id);
    if (nearPlaced) return { status: 'near', nearId: nearPlaced };
    if (!store.getAll().some((r) => LabTrayCore.sameId(r.testId, id))) {
      const nearRec = trayNearRecordId(id);
      if (nearRec) return { status: 'near', nearId: nearRec };
    }
  }
  const placeMeta = { typeName: trayRecordTypeName(id), by: currentOperator };
  if (trayTargetCell >= 0 && trayTargetCell < tray.positions.length && !tray.positions[trayTargetCell]) {
    placeMeta.atIndex = trayTargetCell;
  } else if (appMeta.trayAppend) {
    placeMeta.appendAfterLast = true;
  }
  const res = LabTrayCore.placeSample(trays, tray.code, id, placeMeta);
  if (!res.ok) {
    if (res.reason === 'duplicate') {
      const at = LabTrayCore.getTray(trays, res.at.code);
      return { status: 'duplicate', atCode: res.at.code, atIndex: res.at.index, atLabel: at ? LabTrayCore.posLabel(at, res.at.index) : '' };
    }
    return { status: res.reason };
  }
  trayTargetCell = -1;
  saveTrays();
  audit('tray-place', 'Cắm mẫu ' + id + ' vào khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, res.index), { testId: id, typeId: '' });
  return { status: 'placed', index: res.index };
}

/* Nhận 1 mã trong phiên quét cắm mẫu (đi qua acceptScanCode khi
   scannerState.tray có giá trị) — báo theo kiểu panel quét như tiếp nhận */
function acceptTrayScan(code, opts) {
  const tray = currentTray();
  if (!tray || tray.code !== scannerState.tray) {
    setScanMsg('Khay đã đóng — dừng quét', 'err');
    beepErr();
    return false;
  }
  const o = opts || {};
  if ((o.fromCamera || o.ocr) && !o.confirmed) {
    const dc = analyzeScanCodeDate(code);
    if (!dc.ok) {
      beepWarn();
      showOcrConfirm(code, 'date-warn', dc.msg, { cropDataUrl: o.cropDataUrl || '', highlightPrefix: 6 });
      return 'confirm';
    }
  }
  const r = trayPlace(code, { ocr: !!o.ocr, fromCamera: !!o.fromCamera, ocrConfirmed: !!(o.ocrConfirmed || o.confirmed) });
  if (r.status === 'near') { showOcrConfirm(code, 'near', r.nearId, { cropDataUrl: o.cropDataUrl || '' }); return 'confirm'; }
  if (r.status === 'no-operator') {
    setScanMsg('Chưa chọn KTV trực — hãy chọn người trực trước khi cắm mẫu', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }
  if (r.status === 'duplicate') {
    setScanMsg('Mẫu ' + code + ' đã cắm ở ' + (r.atCode === tray.code ? 'khay này' : 'khay ' + r.atCode) + ', ô ' + r.atLabel + ' — bỏ qua, quét mẫu tiếp theo', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }
  if (r.status === 'full') {
    setScanMsg('Khay đã đầy ' + LabTrayCore.capacity(tray) + ' mẫu — dừng quét, đổi khay khác', 'err');
    beepErr();
    if (navigator.vibrate) navigator.vibrate(120);
    return false;
  }
  if (r.status !== 'placed') {
    setScanMsg('Không cắm được mẫu ' + code, 'err');
    beepErr();
    return false;
  }
  noteActivity();
  scannerState.count += 1;
  if (!scannerState.items) scannerState.items = [];
  const placed = tray.positions[r.index];
  scannerState.items.push({
    code,
    trayCode: tray.code,
    index: r.index,
    typeName: LabTrayCore.posLabel(tray, r.index) + (placed && placed.typeName ? ' · ' + placed.typeName : ''),
    at: new Date().toISOString(),
  });
  updateScanCount();
  setScanMsg('Đã cắm: ' + code + ' → ô ' + LabTrayCore.posLabel(tray, r.index) + ' (' + LabTrayCore.countFilled(tray) + '/' + LabTrayCore.capacity(tray) + ') — quét mẫu tiếp theo, hoặc bấm "Dừng quét"', 'ok');
  beepOk();
  if (navigator.vibrate) navigator.vibrate(60);
  return true;
}

/* ---------- Danh sách khay + tìm mẫu ---------- */

function clearTrayFindResult() {
  const box = $('tray-find-result');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

function trayExpiryBadgeHtml(tray) {
  const info = typeof LabTrayCore !== 'undefined' && LabTrayCore.trayExpiryInfo ? LabTrayCore.trayExpiryInfo(tray) : null;
  if (!info) return '';
  if (info.status === 'expired') {
    const label = info.overdueDays >= 1 ? ('Quá hạn hủy ' + info.overdueDays + ' ngày') : 'Đến hạn hủy mẫu';
    return '<span class="tray-expiry-chip expired">' + esc(label) + '</span>';
  }
  if (info.status === 'soon') return '<span class="tray-expiry-chip soon">Sắp đến hạn (&lt;24h)</span>';
  if (info.status === 'ok') return '<span class="tray-expiry-chip ok">Còn ' + info.daysLeft + ' ngày</span>';
  return '<span class="tray-expiry-chip ok">Lưu ' + info.retentionDays + ' ngày</span>';
}

function renderTrayList() {
  const list = $('tray-list');
  if (!list) return;
  const q = (($('tray-find-input').value || '').trim()).toLowerCase();
  if (!q) clearTrayFindResult();
  const sorted = trays.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const shown = sorted.filter((t) => !q || t.code.toLowerCase().includes(q) || (t.label || '').toLowerCase().includes(q));
  $('tray-list-empty').classList.toggle('hidden', trays.length > 0);
  list.innerHTML = shown.map((t) => {
    const filled = LabTrayCore.countFilled(t);
    const cap = LabTrayCore.capacity(t);
    const pct = cap ? Math.round((filled / cap) * 100) : 0;
    const badge = trayExpiryBadgeHtml(t);
    return '<button type="button" class="tray-card" data-tray-open="' + esc(t.code) + '">'
      + '<span class="tray-card-top"><span class="tray-card-name">' + esc(trayDisplayName(t)) + '</span>'
      + (filled >= cap ? '<span class="tray-full-chip">ĐÃ ĐẦY</span>' : '')
      + badge
      + '<span class="toolbar-spacer"></span><span class="tray-card-code">' + esc(t.code) + '</span></span>'
      + '<span class="tray-card-meta">' + t.rows + ' hàng × ' + t.cols + ' cột · ' + filled + '/' + cap + ' mẫu · tạo ' + esc(fmtList(t.createdAt))
      + (t.retentionDays ? ' · lưu ' + t.retentionDays + ' ngày' : '') + '</span>'
      + '<span class="tray-card-bar"><span class="' + (filled >= cap ? 'full' : '') + '" style="display:block;height:100%;width:' + pct + '%"></span></span>'
      + '</button>';
  }).join('');
}

function openTray(code, highlightIndex) {
  const tray = LabTrayCore.getTray(trays, code);
  if (!tray) { toast('Không tìm thấy khay ' + code + ' trên máy này'); return; }
  currentTrayCode = tray.code;
  trayHighlight = Number.isInteger(highlightIndex) ? highlightIndex : -1;
  traySelected = trayHighlight;
  trayTargetCell = -1;
  trayKskMode = false;
  trayKskTypeFilter = inferTrayKskTypeId(tray);
  if (trayKskTypeFilter && trayHighlight >= 0 && tray.positions[trayHighlight]) {
    if (trayKskRecordsForSample(tray.positions[trayHighlight].sampleId, trayKskTypeFilter).length === 0) {
      trayKskTypeFilter = '';
    }
  }
  switchView('tray');
}

function doTrayFind() {
  const q = ($('tray-find-input').value || '').trim();
  const box = $('tray-find-result');
  if (!q) { box.classList.add('hidden'); renderTrayList(); return; }
  if (LabTrayCore.isTrayCode(q)) {
    const tray = LabTrayCore.getTray(trays, q);
    if (tray) { box.classList.add('hidden'); openTray(tray.code); return; }
  }
  const hit = LabTrayCore.findSample(trays, q);
  if (hit) {
    box.classList.remove('hidden');
    box.innerHTML = 'Mẫu <b>' + esc(hit.entry.sampleId) + '</b> đang ở <span class="tfr-where">khay '
      + esc(trayDisplayName(hit.tray)) + ' (' + esc(hit.tray.code) + '), ô ' + esc(LabTrayCore.posLabel(hit.tray, hit.index)) + '</span>'
      + (hit.entry.typeName ? '<br>Loại: ' + esc(hit.entry.typeName) : '')
      + '<br>Cắm lúc ' + esc(hit.entry.at ? fmtFull(hit.entry.at) : '—') + (hit.entry.by ? ' · ' + esc(hit.entry.by) : '')
      + '<div class="summary-actions"><button type="button" class="primary-btn" id="btn-tfr-open">Mở khay</button></div>';
    $('btn-tfr-open').addEventListener('click', () => openTray(hit.tray.code, hit.index));
    return;
  }
  const hasRec = store.getAll().some((r) => LabTrayCore.sameId(r.testId, q));
  box.classList.remove('hidden');
  box.innerHTML = hasRec
    ? 'Mẫu <b>' + esc(q) + '</b> có bản ghi kết quả nhưng <b>chưa được lưu vào khay nào</b>.'
    : 'Không tìm thấy mẫu <b>' + esc(q) + '</b> trong các khay trên máy này.';
}

/* ---------- Màn hình 1 khay + phát hành nhanh KSK ---------- */

function isKskType(type) {
  if (!type) return false;
  if (typeof type.id === 'string' && type.id.indexOf('ksk-') === 0) return true;
  const n = (type.name || '').toLowerCase();
  return /\bksk\b/.test(n) || n.includes('khám sức khỏe');
}

function shortTypeTag(typeId, fallbackName) {
  if (typeId === 'ksk-nuoc-tieu') return 'KSK NT';
  if (typeId === 'ksk-shmd') return 'SH-MD';
  if (typeId === 'ksk-ctm') return 'CTM';
  const raw = (fallbackName || typeId || '').trim();
  return raw.length > 14 ? raw.slice(0, 13) + '…' : raw;
}

function trayRecordsForSample(sampleId) {
  if (!LabTrayCore.normalizeId(sampleId)) return [];
  return store.getAll()
    .filter((r) => LabTrayCore.sameId(r.testId, sampleId))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

function trayKskRecordsForSample(sampleId, filterTypeId) {
  return trayRecordsForSample(sampleId).filter((r) => {
    const t = getTestType(r.typeId);
    if (!isKskType(t)) return false;
    return !filterTypeId || r.typeId === filterTypeId;
  });
}

function inferTrayKskTypeId(tray) {
  if (!tray) return '';
  const lbl = (tray.label || '').toLowerCase();
  const hasKskKeyword = /\bksk\b|khám\s*sức\s*khỏe/.test(lbl);
  let candidate = '';
  if (/\bctm\b/.test(lbl)) candidate = 'ksk-ctm';
  else if (/sh[-\s]*md/.test(lbl)) candidate = 'ksk-shmd';
  else if (/\bnt\b|nước\s*tiểu|nuoc\s*tieu/.test(lbl)) candidate = 'ksk-nuoc-tieu';
  const placed = (tray.positions || []).filter(Boolean);
  if (candidate) {
    if (!placed.length) return hasKskKeyword ? candidate : '';
    const matchCount = placed.filter((p) => trayKskRecordsForSample(p.sampleId, candidate).length > 0).length;
    return matchCount > 0 ? candidate : '';
  }
  const kskTypes = new Set();
  let hasNonKskOnly = false;
  placed.forEach((p) => {
    const list = trayKskRecordsForSample(p.sampleId, '');
    if (!list.length) hasNonKskOnly = true;
    list.forEach((r) => kskTypes.add(r.typeId));
  });
  return (!hasNonKskOnly && kskTypes.size === 1) ? Array.from(kskTypes)[0] : '';
}

function formatTrayCellIdHtml(sampleId) {
  const s = String(sampleId || '');
  if (s.length >= 8) {
    return '<span class="tc-id-head">' + esc(s.slice(0, -4)) + '</span><span class="tc-id-tail">' + esc(s.slice(-4)) + '</span>';
  }
  return esc(s);
}

function quickReleaseKskRecord(uid, tray, cellIndex, opts) {
  const o = opts || {};
  if (!requireOperator('phát hành nhanh KSK')) return { ok: false, reason: 'no-operator' };
  const rec = store.getByUid(uid);
  if (!rec) return { ok: false, reason: 'not-found' };
  const type = getTestType(rec.typeId);
  if (!isKskType(type)) return { ok: false, reason: 'not-ksk' };
  if (isRejected(rec)) return { ok: false, reason: 'rejected' };
  if (store.statusOf(rec) === 'released') return { ok: false, reason: 'already' };
  const results = Object.assign({}, rec.results || {});
  (type.fields || []).forEach((f) => {
    if (f.type === 'tick' && !String(results[f.key] || '').trim()) {
      results[f.key] = 'Đã có KQ';
    }
  });
  const nowIso = new Date().toISOString();
  const res = store.update(rec.uid, {
    results,
    resultAt: rec.resultAt || nowIso,
    performer: rec.performer || currentOperator,
    releaseAt: nowIso,
    releaser: currentOperator,
    deferReason: '',
    deferNote: '',
    deferAt: null,
  });
  if (!res.ok) {
    if (!o.silent) toast(res.errors.join('. '));
    return { ok: false, reason: 'update-failed', errors: res.errors };
  }
  const where = tray
    ? ('từ khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, cellIndex))
    : '';
  acknowledgeOverdueSample(res.record.uid, true);
  audit('release', 'Phát hành nhanh KSK' + (where ? ' ' + where : ''), res.record);
  if (!o.silent) {
    beepOk();
    noteActivity();
    if (navigator.vibrate) navigator.vibrate(45);
    renderTrayDetail();
    syncNativeAlarms();
    toast('Đã phát hành nhanh ' + rec.testId + ' (' + shortTypeTag(rec.typeId, type.name) + ')');
  }
  return { ok: true, record: res.record };
}

function quickReleaseAllTrayKsk() {
  const tray = currentTray();
  if (!tray) return;
  if (!requireOperator('phát hành hàng loạt KSK')) return;
  const targets = [];
  const seenUid = new Set();
  (tray.positions || []).forEach((p, idx) => {
    if (!p) return;
    trayKskRecordsForSample(p.sampleId, trayKskTypeFilter).forEach((r) => {
      if (seenUid.has(r.uid)) return;
      if (isRejected(r) || store.statusOf(r) === 'released') return;
      seenUid.add(r.uid);
      targets.push({ rec: r, index: idx });
    });
  });
  if (!targets.length) {
    toast('Không còn mẫu KSK nào chưa phát hành trong khay này');
    return;
  }
  const filterType = trayKskTypeFilter ? getTestType(trayKskTypeFilter) : null;
  const typeDesc = filterType ? (' loại ' + filterType.name) : '';
  if (!confirm('Đánh dấu Đã có KQ và phát hành nhanh ' + targets.length + ' mẫu KSK' + typeDesc + ' trong khay ' + trayDisplayName(tray) + '?')) return;
  let okCount = 0;
  targets.forEach((item) => {
    const r = quickReleaseKskRecord(item.rec.uid, tray, item.index, { silent: true });
    if (r.ok) okCount += 1;
  });
  beepOk();
  noteActivity();
  renderTrayDetail();
  syncNativeAlarms();
  toast('Đã phát hành nhanh ' + okCount + '/' + targets.length + ' mẫu KSK');
}

function trayRecordStatusMap(filterTypeId) {
  const map = new Map();
  const rank = { 'no-result': 4, 'pending-release': 3, released: 2, rejected: 1 };
  const labelOf = { 'no-result': 'Chưa kết quả', 'pending-release': 'Chờ phát hành', released: 'Đã phát hành', rejected: 'Đã từ chối' };
  const bySample = new Map();
  store.getAll().forEach((r) => {
    const k = LabTrayCore.normalizeId(r.testId).toUpperCase();
    if (!k) return;
    if (!bySample.has(k)) bySample.set(k, []);
    bySample.get(k).push(r);
  });
  bySample.forEach((recs, k) => {
    const kskRecs = recs.filter((r) => {
      const t = getTestType(r.typeId);
      if (!isKskType(t)) return false;
      return !filterTypeId || r.typeId === filterTypeId;
    });
    const matchedFilter = !filterTypeId || kskRecs.length > 0;
    const active = filterTypeId ? kskRecs : recs;
    let bestCls = '';
    active.forEach((r) => {
      const st = isRejected(r) ? 'rejected' : store.statusOf(r);
      if (!bestCls || rank[st] > rank[bestCls]) bestCls = st;
    });
    const kskAlive = kskRecs.filter((r) => !isRejected(r));
    const kskReleased = kskAlive.filter((r) => store.statusOf(r) === 'released').length;
    const kskUnreleased = kskAlive.length - kskReleased;
    const kskRejected = kskRecs.length - kskAlive.length;
    let typeTag = '';
    if (active.length === 1) {
      const t = getTestType(active[0].typeId);
      typeTag = shortTypeTag(active[0].typeId, t ? t.name : active[0].typeId);
    } else if (active.length > 1) {
      const t0 = getTestType(active[0].typeId);
      typeTag = shortTypeTag(active[0].typeId, t0 ? t0.name : active[0].typeId) + ' +' + (active.length - 1);
    }
    map.set(k, {
      cls: bestCls,
      label: labelOf[bestCls] || '',
      matchedFilter,
      hasKsk: kskRecs.length > 0,
      kskTotal: kskRecs.length,
      kskReleased,
      kskUnreleased,
      kskRejected,
      typeTag,
    });
  });
  return map;
}

function unplacedTodaySamples() {
  const td = todayKey();
  const seen = new Map();
  store.getAll().forEach((r) => {
    if (isRejected(r)) return;
    if (LabStore.localDayKey(new Date(r.createdAt)) !== td) return;
    const id = LabTrayCore.normalizeId(r.testId);
    if (!id || LabTrayCore.findSample(trays, id)) return;
    const key = id.toUpperCase();
    const t = getTestType(r.typeId);
    const tName = t ? t.name : r.typeId;
    if (!seen.has(key)) seen.set(key, { sampleId: id, types: [tName], at: r.createdAt });
    else seen.get(key).types.push(tName);
  });
  return Array.from(seen.values()).sort((a, b) => (a.at < b.at ? -1 : 1));
}

function renderTrayUnplaced() {
  const wrap = $('tray-unplaced-wrap');
  const titleEl = $('tray-unplaced-title');
  const listEl = $('tray-unplaced-list');
  const tray = currentTray();
  if (!wrap || !titleEl || !listEl || !tray) return;
  const items = unplacedTodaySamples();
  if (!items.length || LabTrayCore.isFull(tray)) {
    wrap.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  titleEl.textContent = 'Mẫu hôm nay chưa cắm khay (' + items.length + ')';
  listEl.innerHTML = items.map((it) => {
    const typeLabel = it.types.length > 1 ? (it.types[0] + ' +' + (it.types.length - 1)) : it.types[0];
    return '<button type="button" class="tray-unplaced-chip" data-tray-pick="' + esc(it.sampleId) + '">'
      + '<b>' + esc(it.sampleId) + '</b><span>' + esc(typeLabel) + '</span></button>';
  }).join('');
}

function renderTrayDetail() {
  const tray = currentTray();
  if (!tray) { if (!$('view-trays').classList.contains('hidden')) return; switchView('trays'); return; }
  $('tray-title').textContent = trayDisplayName(tray);
  const filled = LabTrayCore.countFilled(tray);
  const cap = LabTrayCore.capacity(tray);
  const badge = trayExpiryBadgeHtml(tray);
  $('tray-meta').innerHTML = 'Mã khay <b>' + esc(tray.code) + '</b> · ' + tray.rows + ' hàng × ' + tray.cols + ' cột · tạo '
    + esc(fmtList(tray.createdAt)) + (tray.createdBy ? ' bởi ' + esc(tray.createdBy) : '')
    + (tray.retentionDays ? ' · lưu ' + tray.retentionDays + ' ngày' : '')
    + (badge ? ' ' + badge : '')
    + '<br>Quét mã tem dán trên khay (ở tab Lưu mẫu hoặc Quét tìm ở tab Quản lý) để mở nhanh khay này.';
  $('tray-count').textContent = 'Đã cắm ' + filled + '/' + cap + (filled >= cap ? ' — ĐÃ ĐẦY' : '');
  $('btn-tray-undo').disabled = filled === 0;
  $('btn-tray-dispose').disabled = filled === 0;
  $('btn-tray-delete').disabled = filled > 0;
  if (trayTargetCell >= 0 && (trayTargetCell >= tray.positions.length || tray.positions[trayTargetCell])) {
    trayTargetCell = -1;
  }
  const tBar = $('tray-target-bar');
  const tText = $('tray-target-text');
  if (tBar && tText) {
    tBar.classList.toggle('hidden', trayTargetCell < 0);
    tText.textContent = trayTargetCell >= 0 ? ('Đang chọn ô ' + LabTrayCore.posLabel(tray, trayTargetCell) + ' để cắm mẫu kế tiếp') : '';
  }
  if ($('chk-tray-append')) $('chk-tray-append').checked = !!appMeta.trayAppend;
  renderTrayUnplaced();
  const stMap = trayRecordStatusMap(trayKskTypeFilter);
  const kskAllMap = trayRecordStatusMap('');
  let totalKsk = 0;
  let releasedKsk = 0;
  let unreleasedKsk = 0;
  const seenSampleKsk = new Set();
  tray.positions.forEach((p) => {
    if (!p) return;
    const k = LabTrayCore.normalizeId(p.sampleId).toUpperCase();
    if (!k || seenSampleKsk.has(k)) return;
    seenSampleKsk.add(k);
    trayKskRecordsForSample(p.sampleId, trayKskTypeFilter).forEach((r) => {
      if (isRejected(r)) return;
      totalKsk += 1;
      if (store.statusOf(r) === 'released') releasedKsk += 1;
      else unreleasedKsk += 1;
    });
  });
  let anyKskOnTray = totalKsk > 0;
  if (!anyKskOnTray) {
    anyKskOnTray = tray.positions.some((p) => {
      if (!p) return false;
      const info = kskAllMap.get(LabTrayCore.normalizeId(p.sampleId).toUpperCase());
      return !!(info && info.hasKsk);
    });
  }
  const filterTypeObj = trayKskTypeFilter ? getTestType(trayKskTypeFilter) : null;
  const filterTypeName = filterTypeObj ? filterTypeObj.name : trayKskTypeFilter;
  const hasKskLabel = /ksk|khám\s*sức\s*khỏe|\bctm\b|sh[-\s]*md/i.test(tray.label || '');
  let visibleCount = 0;
  let hiddenCount = 0;
  const compact = !!appMeta.trayCompact;
  const wideBtn = $('btn-tray-view-wide');
  const compBtn = $('btn-tray-view-compact');
  if (wideBtn) wideBtn.classList.toggle('active', !compact);
  if (compBtn) compBtn.classList.toggle('active', compact);
  const grid = $('tray-grid');
  grid.classList.toggle('compact', compact);
  grid.style.gridTemplateColumns = 'repeat(' + tray.cols + ', minmax(' + (compact ? '68px' : '96px') + ', 1fr))';
  grid.innerHTML = tray.positions.map((p, i) => {
    const st = p ? stMap.get(LabTrayCore.normalizeId(p.sampleId).toUpperCase()) : null;
    const isFilteredOut = !!(p && trayKskTypeFilter && (!st || !st.matchedFilter));
    const showSample = !!(p && !isFilteredOut);
    if (showSample) visibleCount += 1;
    else if (isFilteredOut) hiddenCount += 1;
    const isRelCell = !!(showSample && st && st.cls === 'released');
    const isKskReady = !!(showSample && trayKskMode && st && st.kskUnreleased > 0);
    const isKskDim = !!(showSample && trayKskMode && (!st || !st.hasKsk));
    const cls = 'tray-cell'
      + (showSample ? ' filled' : '')
      + (isFilteredOut ? ' ksk-filtered-out' : '')
      + (isRelCell ? ' st-cell-released' : '')
      + (isKskReady ? ' ksk-ready' : '')
      + (isKskDim ? ' ksk-dim' : '')
      + (showSample && i === traySelected ? ' selected' : '')
      + (showSample && i === trayHighlight ? ' highlight' : '')
      + (!p && i === trayTargetCell ? ' target' : '');
    const posLbl = LabTrayCore.posLabel(tray, i);
    const tip = isFilteredOut
      ? ('Ô ' + posLbl + ' đang chứa mẫu khác (không thuộc loại ' + (filterTypeName || 'KSK đang lọc') + ')')
      : (showSample ? (p.sampleId + (st && st.label ? ' · ' + st.label : '')) : posLbl);
    const dot = (showSample && st && st.cls) ? '<span class="tc-dot st-' + st.cls + '"></span>' : '';
    let subHtml = '';
    if (showSample) {
      if (isKskReady) {
        const tag = st && st.typeTag ? st.typeTag : 'KSK';
        subHtml = '<span class="tc-sub">⚡ ' + esc(tag) + '</span>';
      } else if (isRelCell) {
        subHtml = '<span class="tc-sub">✓ ' + esc((st && st.typeTag) ? st.typeTag : 'Đã PH') + '</span>';
      } else if (st && st.typeTag) {
        subHtml = '<span class="tc-sub">' + esc(st.typeTag) + '</span>';
      } else if (p.typeName) {
        subHtml = '<span class="tc-sub">' + esc(shortTypeTag('', p.typeName)) + '</span>';
      }
    }
    return '<button type="button" class="' + cls + '" data-tray-cell="' + i + '"'
      + (isFilteredOut ? ' data-tray-filtered-out="1"' : '')
      + ' title="' + esc(tip) + '">'
      + dot
      + '<span class="tc-pos">' + esc(posLbl) + '</span>'
      + '<span class="tc-id">' + (showSample ? formatTrayCellIdHtml(p.sampleId) : '·') + '</span>'
      + subHtml + '</button>';
  }).join('');
  if (traySelected >= 0 && trayKskTypeFilter && tray.positions[traySelected]) {
    const selSt = stMap.get(LabTrayCore.normalizeId(tray.positions[traySelected].sampleId).toUpperCase());
    if (!selSt || !selSt.matchedFilter) traySelected = -1;
  }
  $('tray-count').textContent = trayKskTypeFilter
    ? ('Hiển thị ' + visibleCount + ' mẫu ' + shortTypeTag(trayKskTypeFilter, filterTypeName) + ' · Đã cắm ' + filled + '/' + cap + (filled >= cap ? ' — ĐÃ ĐẦY' : ''))
    : ('Đã cắm ' + filled + '/' + cap + (filled >= cap ? ' — ĐÃ ĐẦY' : ''));
  const kskBar = $('tray-ksk-bar');
  if (kskBar) {
    kskBar.classList.toggle('hidden', !anyKskOnTray && !trayKskMode && !trayKskTypeFilter && !hasKskLabel);
    const sel = $('tray-ksk-type');
    if (sel) {
      const kskTypes = getTestTypes().filter(isKskType);
      const optsHtml = '<option value="">Tất cả mẫu trên khay</option>' + kskTypes.map((t) =>
        '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>').join('');
      if (sel.innerHTML !== optsHtml) sel.innerHTML = optsHtml;
      sel.value = kskTypes.some((t) => t.id === trayKskTypeFilter) ? trayKskTypeFilter : '';
    }
    const clearFilterBtn = $('btn-tray-ksk-clear-filter');
    if (clearFilterBtn) clearFilterBtn.classList.toggle('hidden', !trayKskTypeFilter);
    const statsEl = $('tray-ksk-stats');
    if (statsEl) {
      statsEl.textContent = totalKsk
        ? ('KSK trên khay: đã phát hành ' + releasedKsk + '/' + totalKsk
          + (unreleasedKsk ? ' · còn ' + unreleasedKsk : ' · đã xong hết')
          + (hiddenCount ? ' · ẩn ' + hiddenCount + ' mẫu khác' : ''))
        : (trayKskTypeFilter
          ? ('Không có mẫu ' + filterTypeName + ' trên khay' + (hiddenCount ? ' (đang ẩn ' + hiddenCount + ' mẫu khác)' : ''))
          : 'Chưa có mẫu KSK trên khay');
    }
    const modeBtn = $('btn-tray-ksk-mode');
    if (modeBtn) {
      modeBtn.classList.toggle('active', trayKskMode);
      modeBtn.setAttribute('aria-pressed', trayKskMode ? 'true' : 'false');
      modeBtn.textContent = trayKskMode ? '⚡ Đang bật Phát hành nhanh KSK (chạm để tắt)' : '⚡ Chạm ô phát hành nhanh KSK';
    }
    const hintEl = $('tray-ksk-hint');
    if (hintEl) hintEl.classList.toggle('hidden', !trayKskMode);
    const allBtn = $('btn-tray-ksk-all');
    if (allBtn) {
      allBtn.disabled = unreleasedKsk === 0;
      allBtn.textContent = unreleasedKsk ? ('✓ Phát hành tất cả KSK (' + unreleasedKsk + ')') : '✓ Đã phát hành hết KSK';
    }
  }
  renderTrayCellPanel();
  const hist = $('tray-history');
  if (tray.disposed.length) {
    const last = tray.disposed[tray.disposed.length - 1];
    hist.textContent = 'Lần hủy mẫu gần nhất: ' + last.count + ' mẫu lúc ' + fmtList(last.at)
      + (last.by ? ' bởi ' + last.by : '') + ' · tổng ' + tray.disposed.length + ' lần hủy.';
  } else {
    hist.textContent = '';
  }
}

function renderTrayCellPanel() {
  const panel = $('tray-cell-panel');
  const tray = currentTray();
  if (!tray || traySelected < 0 || !tray.positions[traySelected]) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }
  const idx = traySelected;
  const p = tray.positions[idx];
  const recs = trayRecordsForSample(p.sampleId);
  const unrelKsk = recs.filter((r) => isKskType(getTestType(r.typeId)) && !isRejected(r) && store.statusOf(r) !== 'released');
  const recsHtml = recs.length
    ? '<div class="tcp-recs">' + recs.map((r) => {
        const t = getTestType(r.typeId);
        const tName = t ? t.name : r.typeId;
        const st = store.statusOf(r);
        const rej = isRejected(r);
        const canQuickKsk = isKskType(t) && !rej && st !== 'released';
        const badgeCls = rej ? 'rejected' : st;
        const badgeText = rej ? ('Từ chối: ' + rejectReasonLabel(r)) : (STATUS_LABEL[st] || '');
        return '<div class="tcp-rec-row">'
          + '<div class="tcp-rec-info"><b>' + esc(tName) + '</b> <span class="status-tag ' + badgeCls + '">' + esc(badgeText) + '</span></div>'
          + '<div class="tcp-rec-acts">'
          + (canQuickKsk ? '<button type="button" class="mini-btn primary" data-tcp-ksk="' + esc(r.uid) + '">⚡ Phát hành nhanh</button>' : '')
          + '<button type="button" class="mini-btn" data-tcp-open="' + esc(r.uid) + '">Xem / KQ</button>'
          + '</div></div>';
      }).join('')
      + (unrelKsk.length > 1
        ? '<button type="button" id="btn-tray-ksk-cell-all" class="primary-btn small" style="margin-top:4px">✓ Phát hành tất cả KSK của ID này (' + unrelKsk.length + ')</button>'
        : '')
      + '</div>'
    : '';
  panel.classList.remove('hidden');
  panel.innerHTML = '<div class="tcp-id">' + esc(p.sampleId) + '</div>'
    + '<div>Ô <b>' + esc(LabTrayCore.posLabel(tray, idx)) + '</b> · khay ' + esc(trayDisplayName(tray)) + ' (' + esc(tray.code) + ')</div>'
    + (p.typeName && !recs.length ? '<div>Loại: ' + esc(p.typeName) + '</div>' : '')
    + '<div>Cắm lúc ' + esc(p.at ? fmtFull(p.at) : '—') + (p.by ? ' · ' + esc(p.by) : '') + '</div>'
    + recsHtml
    + '<div class="summary-actions"><button type="button" id="btn-tray-remove" class="primary-btn outline">Rút mẫu khỏi ô</button>'
    + '<button type="button" id="btn-tray-cell-close" class="primary-btn">Đóng</button></div>';
  panel.querySelectorAll('[data-tcp-ksk]').forEach((btn) => {
    btn.addEventListener('click', () => quickReleaseKskRecord(btn.dataset.tcpKsk, tray, idx));
  });
  panel.querySelectorAll('[data-tcp-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rec = store.getByUid(btn.dataset.tcpOpen);
      if (!rec) { toast('Không tìm thấy bản ghi mẫu'); return; }
      if (store.hasResult(rec) || isRejected(rec)) openSummary(rec.uid); else openForm(rec.uid);
    });
  });
  const cellAllBtn = $('btn-tray-ksk-cell-all');
  if (cellAllBtn) {
    cellAllBtn.addEventListener('click', () => {
      if (!requireOperator('phát hành nhanh KSK')) return;
      let count = 0;
      unrelKsk.forEach((r) => {
        if (quickReleaseKskRecord(r.uid, tray, idx, { silent: true }).ok) count += 1;
      });
      beepOk();
      noteActivity();
      renderTrayDetail();
      syncNativeAlarms();
      toast('Đã phát hành nhanh ' + count + ' ống KSK của mẫu ' + p.sampleId);
    });
  }
  $('btn-tray-remove').addEventListener('click', removeSelectedTrayCell);
  $('btn-tray-cell-close').addEventListener('click', () => { traySelected = -1; renderTrayDetail(); });
}

function placeFromTrayInput() {
  const input = $('tray-input');
  const code = (input.value || '').trim();
  if (!code) return;
  if (!requireOperator('cắm mẫu')) return;
  const tray = currentTray();
  if (!tray) return;
  const r = trayPlace(code, {});
  if (r.status === 'placed') {
    input.value = '';
    if (trayKskTypeFilter && trayKskRecordsForSample(code, trayKskTypeFilter).length === 0) {
      trayKskTypeFilter = '';
    }
    traySelected = r.index;
    trayHighlight = r.index;
    renderTrayDetail();
    toast('Đã cắm ' + code + ' → ô ' + LabTrayCore.posLabel(tray, r.index));
    input.focus();
    return;
  }
  if (r.status === 'duplicate') {
    if (r.atCode === tray.code) {
      traySelected = r.atIndex;
      trayHighlight = r.atIndex;
      renderTrayDetail();
      toast('Mẫu ' + code + ' đã ở khay này, ô ' + r.atLabel);
      return;
    }
    if (confirm('Mẫu ' + code + ' đang ở khay ' + r.atCode + ', ô ' + r.atLabel + '.\n\nChuyển mẫu sang khay này (ô trống tiếp theo)?')) {
      const from = LabTrayCore.getTray(trays, r.atCode);
      const entry = LabTrayCore.removeSample(trays, r.atCode, r.atIndex);
      if (entry && from) {
        const moved = LabTrayCore.placeSample(trays, tray.code, entry.sampleId, { typeName: entry.typeName, by: currentOperator });
        if (moved.ok) {
          saveTrays();
          clearTrayFindResult();
          audit('tray-remove', 'Chuyển mẫu ' + entry.sampleId + ' khỏi khay ' + trayDisplayName(from) + ' (' + from.code + '), ô ' + r.atLabel, { testId: entry.sampleId, typeId: '' });
          audit('tray-place', 'Cắm mẫu ' + entry.sampleId + ' vào khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, moved.index) + ' (chuyển từ khay ' + from.code + ')', { testId: entry.sampleId, typeId: '' });
          input.value = '';
          if (trayKskTypeFilter && trayKskRecordsForSample(entry.sampleId, trayKskTypeFilter).length === 0) {
            trayKskTypeFilter = '';
          }
          traySelected = moved.index;
          trayHighlight = moved.index;
          renderTrayDetail();
          toast('Đã chuyển ' + entry.sampleId + ' → ô ' + LabTrayCore.posLabel(tray, moved.index));
          input.focus();
          return;
        }
        from.positions[r.atIndex] = entry; /* cắm mới thất bại (khay đầy): trả mẫu về ô cũ */
        saveTrays();
      }
      toast('Không chuyển được mẫu — khay này đã đầy');
    }
    return;
  }
  if (r.status === 'occupied') { toast('Ô đã chọn vừa có mẫu khác — hãy chọn lại ô trống'); trayTargetCell = -1; renderTrayDetail(); return; }
  if (r.status === 'full') { toast('Khay đã đầy — không cắm thêm được'); return; }
  toast('Không cắm được mẫu ' + code);
}

function openTrayEditModal() {
  const tray = currentTray();
  if (!tray) return;
  if (!requireOperator('sửa khay')) return;
  if ($('tray-edit-label')) $('tray-edit-label').value = tray.label || '';
  if ($('tray-edit-retention')) $('tray-edit-retention').value = tray.retentionDays ? String(tray.retentionDays) : '';
  $('tray-edit-modal').classList.remove('hidden');
}
function closeTrayEditModal() {
  $('tray-edit-modal').classList.add('hidden');
}
function saveTrayEditModal() {
  const tray = currentTray();
  if (!tray) { closeTrayEditModal(); return; }
  const retRaw = $('tray-edit-retention') ? $('tray-edit-retention').value : '';
  const res = LabTrayCore.updateTrayMeta(trays, tray.code, {
    label: $('tray-edit-label') ? $('tray-edit-label').value : '',
    retentionDays: retRaw ? parseInt(retRaw, 10) : null,
  });
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  saveTrays();
  audit('tray-edit', 'Sửa thông tin khay ' + trayDisplayName(res.tray) + ' (' + res.tray.code + ')' + (res.tray.retentionDays ? ', lưu ' + res.tray.retentionDays + ' ngày' : ', không giới hạn hạn lưu'), null);
  closeTrayEditModal();
  renderTrayDetail();
  toast('Đã cập nhật khay ' + trayDisplayName(res.tray));
}

function removeSelectedTrayCell() {
  const tray = currentTray();
  if (!tray || traySelected < 0) return;
  if (!requireOperator('rút mẫu')) return;
  const idx = traySelected;
  const entry = LabTrayCore.removeSample(trays, tray.code, idx);
  if (!entry) { renderTrayDetail(); return; }
  saveTrays();
  clearTrayFindResult();
  audit('tray-remove', 'Rút mẫu ' + entry.sampleId + ' khỏi khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, idx), { testId: entry.sampleId, typeId: '' });
  toast('Đã rút mẫu ' + entry.sampleId + ' khỏi ô ' + LabTrayCore.posLabel(tray, idx));
  traySelected = -1;
  trayHighlight = -1;
  trayTargetCell = -1;
  renderTrayDetail();
}

function undoTrayPlacement() {
  const tray = currentTray();
  if (!tray) return;
  if (!requireOperator('hoàn tác cắm mẫu')) return;
  const idx = LabTrayCore.lastPlacedIndex(tray);
  if (idx < 0) return;
  const entry = LabTrayCore.removeSample(trays, tray.code, idx);
  if (!entry) return;
  saveTrays();
  clearTrayFindResult();
  audit('tray-remove', 'Hoàn tác: rút mẫu ' + entry.sampleId + ' khỏi khay ' + trayDisplayName(tray) + ' (' + tray.code + '), ô ' + LabTrayCore.posLabel(tray, idx), { testId: entry.sampleId, typeId: '' });
  traySelected = -1;
  trayHighlight = -1;
  trayTargetCell = -1;
  renderTrayDetail();
  toast('Đã hoàn tác mẫu ' + entry.sampleId + ' (ô ' + LabTrayCore.posLabel(tray, idx) + ')');
}

function disposeCurrentTray() {
  const tray = currentTray();
  if (!tray) return;
  if (!requireOperator('hủy mẫu')) return;
  const n = LabTrayCore.countFilled(tray);
  if (!n) { toast('Khay đang rỗng — không có mẫu để hủy'); return; }
  if (!confirm('Hủy toàn bộ ' + n + ' mẫu trong khay ' + trayDisplayName(tray) + ' (' + tray.code + ')?\n\nMẫu đã hủy sẽ không tra cứu vị trí được nữa. Khay được dùng lại từ ô đầu tiên.')) return;
  const res = LabTrayCore.disposeTray(trays, tray.code, new Date(), currentOperator);
  if (!res.ok) { toast('Không hủy được mẫu trong khay'); return; }
  saveTrays();
  clearTrayFindResult();
  audit('tray-dispose', 'Hủy ' + res.count + ' mẫu trong khay ' + trayDisplayName(tray) + ' (' + tray.code + ')', null);
  traySelected = -1;
  trayHighlight = -1;
  trayTargetCell = -1;
  renderTrayDetail();
  toast('Đã hủy ' + res.count + ' mẫu — khay dùng lại được');
}

function deleteCurrentTray() {
  const tray = currentTray();
  if (!tray) return;
  if (!requireOperator('xóa khay')) return;
  if (LabTrayCore.countFilled(tray) > 0) { toast('Khay còn mẫu — hủy mẫu hoặc rút hết mẫu trước khi xóa khay'); return; }
  if (!confirm('Xóa hẳn khay ' + trayDisplayName(tray) + ' (' + tray.code + ')?\n\nTem đã in của khay này sẽ không mở được khay nào nữa.')) return;
  const name = trayDisplayName(tray);
  const code = tray.code;
  const res = LabTrayCore.deleteTray(trays, code);
  if (!res.ok) { toast('Không xóa được khay'); return; }
  saveTrays();
  clearTrayFindResult();
  audit('tray-delete', 'Xóa khay ' + name + ' (' + code + ')', null);
  currentTrayCode = '';
  switchView('trays');
  toast('Đã xóa khay ' + code);
}

/* ---------- Tạo khay ---------- */

function updateTrayFormCapacity() {
  const rows = parseInt($('tf-rows').value, 10) || 0;
  const cols = parseInt($('tf-cols').value, 10) || 0;
  $('tf-capacity').textContent = 'Khay ' + rows + ' hàng × ' + cols + ' cột = ' + (rows * cols) + ' vị trí.';
}

function createTrayFromForm() {
  if (!requireOperator('tạo khay')) return;
  trayLabelSize = parseTrayLabelSize($('tf-labelsize').value, trayLabelSize.fitPage);
  saveTrayLabelSize();
  const retVal = $('tf-retention') ? $('tf-retention').value : '';
  const res = LabTrayCore.createTray({
    label: $('tf-label').value,
    rows: parseInt($('tf-rows').value, 10),
    cols: parseInt($('tf-cols').value, 10),
    retentionDays: retVal ? parseInt(retVal, 10) : null,
    createdBy: currentOperator,
  }, new Date(), trays.map((t) => t.code));
  if (!res.ok) { toast(res.errors.join('. ')); return; }
  trays.push(res.tray);
  saveTrays();
  audit('tray-create', 'Tạo khay ' + trayDisplayName(res.tray) + ' (' + res.tray.code + '), ' + res.tray.rows + ' hàng × ' + res.tray.cols + ' cột' + (res.tray.retentionDays ? ', lưu ' + res.tray.retentionDays + ' ngày' : ''), null);
  $('tf-label').value = '';
  if ($('tf-retention')) $('tf-retention').value = '';
  toast('Đã tạo khay ' + res.tray.code + ' — bấm nút in ở góc phải để in tem barcode dán lên khay');
  openTray(res.tray.code);
}

/* ---------- In tem barcode khay ---------- */

/* Vẽ barcode Code39 của mã khay lên canvas (giữ tương thích cho các module cần raster) */
function drawTrayBarcode(canvas, code) {
  const segs = LabTrayCore.code39Segments(code);
  if (!segs || !canvas || !canvas.getContext) return false;
  const total = segs.reduce((s, x) => s + x.width, 0);
  const unit = 3;
  const quiet = 10 * unit;
  canvas.width = (total + 20) * unit;
  canvas.height = 150;
  const ctx = canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx) return false; /* môi trường không có canvas 2d: bỏ vẽ, tem vẫn in phần chữ */
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  let x = quiet;
  segs.forEach((s) => {
    if (s.bar) ctx.fillRect(x, 0, s.width * unit, canvas.height);
    x += s.width * unit;
  });
  return true;
}

/* v127: vẽ barcode vector SVG Code128 sắc nét ở mọi mức zoom / PDF A4 / máy in tem */
function buildCode128Svg(text, idAttr) {
  const bits = code128Pattern(text);
  if (!bits) return '';
  let rects = '';
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === '1') {
      const start = i;
      while (i < bits.length && bits[i] === '1') i += 1;
      rects += '<rect x="' + start + '" y="0" width="' + (i - start) + '" height="100" fill="#000"/>';
    } else {
      i += 1;
    }
  }
  return '<svg' + (idAttr ? ' id="' + esc(idAttr) + '"' : '')
    + ' class="tl-barcode" viewBox="0 0 ' + bits.length + ' 100"'
    + ' preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Barcode ' + esc(text) + '">'
    + '<rect width="100%" height="100%" fill="#fff"/>' + rects + '</svg>';
}

function renderTrayLabelHtml(tray, sz, forPreview) {
  const s = sz || { mode: 'a4', w: 175, h: 85, fitPage: true };
  const isA4 = s.mode === 'a4';
  const fit = !isA4 && s.fitPage !== false;
  const w = s.w || 50;
  const h = s.h || 30;
  const svgId = forPreview ? 'tray-label-preview-svg' : 'tray-label-svg';
  const barcodeHtml = buildCode128Svg(tray.code, svgId);
  const cls = 'tray-label-sheet ' + (isA4 ? 'tl-a4' : (fit ? 'tl-fit' : 'tl-exact'));
  let boxStyle = '';
  let labelStyle = '';
  let codeStyle = '';
  let metaStyle = '';
  if (!isA4 && !fit) {
    boxStyle = ' style="width:' + w + 'mm;height:' + h + 'mm"';
    labelStyle = ' style="font-size:' + Math.max(8.5, Math.round(h * 0.42 * 10) / 10) + 'pt"';
    codeStyle = ' style="font-size:' + Math.max(7.5, Math.round(h * 0.30 * 10) / 10) + 'pt"';
    metaStyle = ' style="font-size:' + Math.max(6, Math.round(h * 0.20 * 10) / 10) + 'pt"';
  } else if (fit) {
    boxStyle = ' style="--tl-w:' + w + ';--tl-h:' + h + ';aspect-ratio:' + w + ' / ' + h + '"';
  }
  const bcWrap = (!isA4 && !fit)
    ? barcodeHtml.replace('<svg ', '<svg style="height:' + Math.max(13, Math.round(h * 0.48)) + 'mm" ')
    : barcodeHtml;
  return '<div class="' + cls + '"' + boxStyle + '>'
    + '<div class="tl-label"' + labelStyle + '>' + esc(trayDisplayName(tray)) + '</div>'
    + bcWrap
    + '<div class="tl-code"' + codeStyle + '>' + esc(tray.code) + '</div>'
    + '<div class="tl-meta"' + metaStyle + '>' + tray.rows + ' hàng × ' + tray.cols + ' cột · ' + esc(fmtList(tray.createdAt).slice(0, 10)) + '</div>'
    + '</div>';
}

function renderTrayPrintPreview() {
  const tray = currentTray();
  const pv = $('tray-print-preview');
  if (!tray || !pv) return;
  const fitRow = $('tray-print-fit-row');
  if (fitRow) fitRow.classList.toggle('hidden', trayLabelSize.mode === 'a4');
  pv.innerHTML = renderTrayLabelHtml(tray, trayLabelSize, true);
}

function openTrayPrintModal() {
  const tray = currentTray();
  if (!tray) return;
  const sel = $('tray-print-size');
  const fit = $('tray-print-fit');
  if (sel) sel.value = trayLabelSizeValue(trayLabelSize);
  if (fit) fit.checked = trayLabelSize.fitPage !== false;
  renderTrayPrintPreview();
  const m = $('tray-print-modal');
  if (m) m.classList.remove('hidden');
}

function closeTrayPrintModal() {
  const m = $('tray-print-modal');
  if (m) m.classList.add('hidden');
}

/* In tem qua đúng đường in của app (#print-area + printSheet, F29/F30):
   dựng tem vào #print-area, đặt printAreaKind = 'traylabel' để beforeprint
   không dựng lại tờ kết quả đè lên, bơm @page theo khổ tem đã chọn;
   afterprint dựng lại tờ kết quả như cơ chế tờ bàn giao. */
function printTrayLabel() {
  const tray = currentTray();
  if (!tray) return;
  const isA4 = trayLabelSize.mode === 'a4';
  const w = isA4 ? 210 : trayLabelSize.w;
  const h = isA4 ? 297 : trayLabelSize.h;
  const area = $('print-area');
  area.innerHTML = renderTrayLabelHtml(tray, trayLabelSize, false);
  let st = $('tray-page-style');
  if (!st) {
    st = document.createElement('style');
    st.id = 'tray-page-style';
    document.head.appendChild(st);
  }
  st.textContent = isA4
    ? '@page { size: A4 portrait; margin: 12mm; }'
    : '@page { size: ' + trayLabelSize.w + 'mm ' + trayLabelSize.h + 'mm; margin: 0; }';
  printAreaKind = 'traylabel';
  closeTrayPrintModal();
  printSheet({
    kind: 'traylabel',
    pageSize: isA4 ? 'A4' : 'custom',
    orient: isA4 ? 'portrait' : (w >= h ? 'landscape' : 'portrait'),
    widthMm: w,
    heightMm: h,
    marginMm: isA4 ? 12 : 0,
    jobName: 'LabEntry-TemKhay-' + tray.code,
  });
}

function init() {
  loadSavedTypes(); /* nạp danh mục tự tạo (nếu có) TRƯỚC khi dựng các ô chọn loại */
  ensureBuiltinTypes(); /* v117: bổ sung loại hệ thống (KSK) nếu danh mục đã lưu chưa có */
  loadStaff(); /* danh sách KTV + KTV trực đã lưu */
  loadAdminPin(); /* mã Quản trị phòng (v123) */
  loadAuditLog(); /* nhật ký kiểm toán (F22) */
  loadTrays(); /* khay lưu mẫu (F33) */
  loadTrayLabelSize();
  loadMeta(); /* cấu hình ca trực: lần sao lưu gần nhất, tự khóa, đọc to (F24) */
  restoreActivityClock(); /* v82: khóa ngay khi mở app nếu mốc thao tác đã lưu quá hạn */
  loadPrintSettings(); /* cấu hình bản in (mặc định nếu chưa tùy chỉnh) */
  loadPresets(); /* các mẫu bố cục đã lưu */
  renderOperatorControls();
  renderAdminPinUi();
  bindPrintCfg();
  bindVoiceRelease();
  initWedgeListener(); /* nhận mã từ máy quét cầm tay khi màn hình quét đang mở */
  try { localStorage.removeItem('labentry.mascot.v1'); } catch (e) { /* bỏ qua */ }
  initTheme(); /* chủ đề lễ hội (F33) */
  initAppearance(); /* v96: chế độ tối + hiệu ứng */
  const opAv = $('op-avatar');
  if (opAv) opAv.addEventListener('click', () => {
    switchView('today');
    const sel = $('operator-select');
    if (sel) { sel.focus(); sel.scrollIntoView({ block: 'center' }); }
  });
  if ($('btn-quick-lock')) {
    $('btn-quick-lock').addEventListener('click', () => {
      if (!currentOperator) return;
      requestOperatorChange('');
      toast('Đã khóa màn hình');
    });
  }
  initKeyboardFix(); /* chống bàn phím che ô nhập (v66) */
  wrapWithMic($('input-note')); /* ô ghi chú cũng nhập giọng nói được */
  buildTypeOptions($('select-type'), false);
  buildTypeOptions($('f-type'), true);
  buildTypeOptions($('scanner-type-select'), false);
  $('f-from').value = todayKey();
  $('f-to').value = todayKey();

  document.querySelectorAll('.nav-btn').forEach((b) =>
    b.addEventListener('click', () => switchView(b.dataset.view)));

  $('fab-add').addEventListener('click', () => openForm(null));
  $('btn-filter-nav').addEventListener('click', () => switchView('export'));
  $('btn-refresh').addEventListener('click', () => { renderToday(); toast('Đã làm mới'); });
  $('btn-refresh-manage').addEventListener('click', () => { renderManage(); toast('Đã làm mới'); });
  $('btn-search-manage').addEventListener('click', () => {
    switchView('today');
    $('search-bar').classList.remove('hidden');
    $('input-search').focus();
  });

  $('btn-search').addEventListener('click', () => {
    $('search-bar').classList.toggle('hidden');
    if (!$('search-bar').classList.contains('hidden')) $('input-search').focus();
  });
  $('btn-search-close').addEventListener('click', () => {
    $('search-bar').classList.add('hidden');
    $('input-search').value = '';
    renderToday();
  });
  $('input-search').addEventListener('input', renderToday);

  $('btn-select').addEventListener('click', () => setSelectMode(!selectMode));
  $('btn-cancel-select').addEventListener('click', () => setSelectMode(false));
  $('btn-delete-selected').addEventListener('click', () => {
    if (!selectedUids.size) { toast('Chưa chọn kết quả nào'); return; }
    if (!requireOperator('xóa kết quả')) return;
    if (syncActive()) {
      const protectedIds = [...selectedUids].map((uid) => store.getByUid(uid)).filter((r) => r && r.releaseAt);
      if (protectedIds.length) {
        toast(protectedIds.length + ' mẫu đã phát hành được bảo vệ, không xóa được (' + protectedIds.slice(0, 3).map((r) => r.testId).join(', ') + (protectedIds.length > 3 ? '…' : '') + '). Bỏ chọn các mẫu đó rồi xóa lại.');
        return;
      }
    }
    if (!confirm('Xóa ' + selectedUids.size + ' kết quả đã chọn?')) return;
    const snaps = [...selectedUids].map((uid) => store.getByUid(uid)).filter(Boolean);
    selectedUids.forEach((uid) => store.remove(uid));
    snaps.forEach((rec) => audit('delete', 'Xóa hàng loạt · ' + deleteDetailOf(rec), rec));
    selectedUids.clear();
    setSelectMode(false);
    toast('Đã xóa');
    syncNativeAlarms();
  });

  ['list-today', 'list-pending', 'list-noresult', 'list-export'].forEach((id) => $(id).addEventListener('click', handleListClick));
  $('btn-summary-close').addEventListener('click', closeSummary);
  $('btn-cal-guide-close').addEventListener('click', () => $('cal-guide-modal').classList.add('hidden'));
  $('btn-summary-unrelease').addEventListener('click', unreleaseFromSummary);
  $('alarm-banner').addEventListener('click', () => {
    const shown = dueBannerRecords(dueTimerRecords());
    if (shown.length) openForm(shown[0].uid);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      timerTick();
      manageWakeLock();
      if (typeof syncThemeCanvasPause === 'function') syncThemeCanvasPause();
    } else {
      if (typeof stopThemeMusic === 'function') stopThemeMusic(0.1);
      if (typeof syncThemeCanvasPause === 'function') syncThemeCanvasPause();
    }
  });
  $('btn-audit').addEventListener('click', () => switchView('audit'));
  /* F33: tab Lưu mẫu */
  $('btn-tray-new').addEventListener('click', () => {
    $('tf-labelsize').value = trayLabelSizeValue(trayLabelSize);
    if ($('tf-retention')) $('tf-retention').value = '';
    updateTrayFormCapacity();
    switchView('trayform');
  });
  $('btn-trayform-back').addEventListener('click', () => switchView('trays'));
  $('btn-trayform-create').addEventListener('click', createTrayFromForm);
  $('tf-rows').addEventListener('input', updateTrayFormCapacity);
  $('tf-cols').addEventListener('input', updateTrayFormCapacity);
  $('btn-tray-find').addEventListener('click', doTrayFind);
  $('btn-tray-scanfind').addEventListener('click', () => openScanner('trayfind'));
  $('tray-find-input').addEventListener('input', () => renderTrayList());
  $('tray-find-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doTrayFind(); });
  $('tray-list').addEventListener('click', (e) => {
    const card = e.target.closest('[data-tray-open]');
    if (card) openTray(card.dataset.trayOpen);
  });
  $('btn-tray-back').addEventListener('click', () => { trayTargetCell = -1; switchView('trays'); });
  if ($('btn-tray-edit')) $('btn-tray-edit').addEventListener('click', openTrayEditModal);
  if ($('btn-tray-edit-save')) $('btn-tray-edit-save').addEventListener('click', saveTrayEditModal);
  if ($('btn-tray-edit-cancel')) $('btn-tray-edit-cancel').addEventListener('click', closeTrayEditModal);
  if ($('tray-edit-label')) $('tray-edit-label').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveTrayEditModal(); } });
  if ($('btn-tray-target-clear')) $('btn-tray-target-clear').addEventListener('click', () => { trayTargetCell = -1; renderTrayDetail(); });
  if ($('chk-tray-append')) {
    $('chk-tray-append').checked = !!appMeta.trayAppend;
    $('chk-tray-append').addEventListener('change', () => {
      appMeta.trayAppend = $('chk-tray-append').checked;
      saveMeta();
      toast(appMeta.trayAppend ? 'Đã bật cắm tiếp sau ô cuối' : 'Đã về cắm vào ô trống đầu tiên');
    });
  }
  $('btn-tray-print').addEventListener('click', openTrayPrintModal);
  if ($('tray-print-size')) {
    $('tray-print-size').addEventListener('change', () => {
      const fit = $('tray-print-fit') ? $('tray-print-fit').checked : true;
      trayLabelSize = parseTrayLabelSize($('tray-print-size').value, fit);
      saveTrayLabelSize();
      renderTrayPrintPreview();
    });
  }
  if ($('tray-print-fit')) {
    $('tray-print-fit').addEventListener('change', () => {
      const val = $('tray-print-size') ? $('tray-print-size').value : trayLabelSizeValue(trayLabelSize);
      trayLabelSize = parseTrayLabelSize(val, $('tray-print-fit').checked);
      saveTrayLabelSize();
      renderTrayPrintPreview();
    });
  }
  if ($('btn-tray-print-go')) $('btn-tray-print-go').addEventListener('click', printTrayLabel);
  if ($('btn-tray-print-close')) $('btn-tray-print-close').addEventListener('click', closeTrayPrintModal);
  if ($('tray-print-modal')) $('tray-print-modal').addEventListener('click', (e) => { if (e.target === $('tray-print-modal')) closeTrayPrintModal(); });
  if ($('btn-tray-ksk-mode')) {
    $('btn-tray-ksk-mode').addEventListener('click', () => {
      trayKskMode = !trayKskMode;
      traySelected = -1;
      trayTargetCell = -1;
      renderTrayDetail();
    });
  }
  if ($('tray-ksk-type')) {
    $('tray-ksk-type').addEventListener('change', () => {
      trayKskTypeFilter = $('tray-ksk-type').value || '';
      traySelected = -1;
      trayTargetCell = -1;
      renderTrayDetail();
    });
  }
  if ($('btn-tray-ksk-clear-filter')) {
    $('btn-tray-ksk-clear-filter').addEventListener('click', () => {
      trayKskTypeFilter = '';
      traySelected = -1;
      trayTargetCell = -1;
      renderTrayDetail();
    });
  }
  if ($('btn-tray-ksk-all')) $('btn-tray-ksk-all').addEventListener('click', quickReleaseAllTrayKsk);
  if ($('btn-tray-view-wide')) {
    $('btn-tray-view-wide').addEventListener('click', () => {
      appMeta.trayCompact = false;
      saveMeta();
      renderTrayDetail();
    });
  }
  if ($('btn-tray-view-compact')) {
    $('btn-tray-view-compact').addEventListener('click', () => {
      appMeta.trayCompact = true;
      saveMeta();
      renderTrayDetail();
    });
  }
  $('btn-tray-place').addEventListener('click', placeFromTrayInput);
  $('tray-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') placeFromTrayInput(); });
  $('btn-tray-scan').addEventListener('click', () => openScanner('tray'));
  $('btn-tray-undo').addEventListener('click', undoTrayPlacement);
  $('btn-tray-dispose').addEventListener('click', disposeCurrentTray);
  $('btn-tray-delete').addEventListener('click', deleteCurrentTray);
  if ($('btn-tray-unplaced')) {
    $('btn-tray-unplaced').addEventListener('click', () => {
      const list = $('tray-unplaced-list');
      const open = list.classList.toggle('hidden');
      $('btn-tray-unplaced').setAttribute('aria-expanded', open ? 'false' : 'true');
    });
  }
  if ($('tray-unplaced-list')) {
    $('tray-unplaced-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tray-pick]');
      if (!btn) return;
      if (!requireOperator('cắm mẫu')) return;
      const tray = currentTray();
      if (!tray) return;
      const sampleId = btn.dataset.trayPick;
      const r = trayPlace(sampleId, {});
      if (r.status === 'placed') {
        if (trayKskTypeFilter && trayKskRecordsForSample(sampleId, trayKskTypeFilter).length === 0) {
          trayKskTypeFilter = '';
        }
        traySelected = r.index;
        trayHighlight = r.index;
        renderTrayDetail();
        toast('Đã cắm ' + sampleId + ' → ô ' + LabTrayCore.posLabel(tray, r.index));
      } else if (r.status === 'full') {
        toast('Khay đã đầy — không cắm thêm được');
      } else if (r.status === 'duplicate') {
        renderTrayDetail();
        toast('Mẫu ' + sampleId + ' đã được cắm vào khay ' + r.atCode);
      }
    });
  }
  $('tray-grid').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-tray-cell]');
    if (!cell) return;
    const idx = parseInt(cell.dataset.trayCell, 10);
    const tray = currentTray();
    if (!tray) return;
    const p = tray.positions[idx];
    if (p) {
      if (trayKskTypeFilter && trayKskRecordsForSample(p.sampleId, trayKskTypeFilter).length === 0) {
        const ft = getTestType(trayKskTypeFilter);
        toast('Ô này chứa mẫu khác (không thuộc ' + (ft ? ft.name : trayKskTypeFilter) + ') — chọn "Tất cả mẫu trên khay" để xem');
        return;
      }
      if (trayKskMode) {
        const allKsk = trayKskRecordsForSample(p.sampleId, trayKskTypeFilter);
        const unrel = allKsk.filter((r) => !isRejected(r) && store.statusOf(r) !== 'released');
        if (unrel.length === 1) {
          trayHighlight = idx;
          traySelected = -1;
          trayTargetCell = -1;
          quickReleaseKskRecord(unrel[0].uid, tray, idx);
          return;
        }
        traySelected = idx;
        trayHighlight = -1;
        trayTargetCell = -1;
        renderTrayDetail();
        if (unrel.length > 1) {
          toast('Mẫu ' + p.sampleId + ' có ' + unrel.length + ' ống KSK — chọn ống cần phát hành bên dưới');
          const pan = $('tray-cell-panel');
          if (pan && pan.scrollIntoView) { try { pan.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (err) {} }
        } else if (allKsk.length > 0 && allKsk.every((r) => store.statusOf(r) === 'released')) {
          toast('Mẫu ' + p.sampleId + ' đã phát hành KSK rồi');
        } else if (allKsk.length > 0 && allKsk.every((r) => isRejected(r))) {
          toast('Mẫu ' + p.sampleId + ' đang bị từ chối');
        } else {
          toast('Mẫu ' + p.sampleId + ' không thuộc loại KSK đang chọn');
        }
        return;
      }
      traySelected = idx;
      trayHighlight = -1;
      trayTargetCell = -1;
      renderTrayDetail();
    } else {
      trayTargetCell = (trayTargetCell === idx) ? -1 : idx;
      traySelected = -1;
      renderTrayDetail();
    }
  });
  $('btn-audit-back').addEventListener('click', () => switchView('manage'));
  /* F24: bàn giao ca + quét tìm mẫu + nhắc sao lưu + tự khóa + đọc to */
  $('btn-handover').addEventListener('click', () => switchView('handover'));
  $('btn-handover-back').addEventListener('click', () => switchView('manage'));
  $('btn-handover-copy').addEventListener('click', copyHandover);
  $('btn-handover-print').addEventListener('click', printHandover);
  /* F27: nhập kết quả theo lô */
  $('btn-batch').addEventListener('click', openBatch);
  /* F37: trang Mẫu hẹn lại + hộp thoại hẹn lại */
  $('btn-deferred').addEventListener('click', () => switchView('deferred'));
  $('btn-deferred-back').addEventListener('click', () => switchView('manage'));
  document.querySelectorAll('[data-defer-filter]').forEach((b) => b.addEventListener('click', () => {
    deferredFilter = b.dataset.deferFilter;
    renderDeferred();
  }));
  $('deferred-list').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-defsel]');
    if (!cb) return;
    if (cb.checked) deferredSel.add(cb.dataset.defsel); else deferredSel.delete(cb.dataset.defsel);
    $('deferred-text').value = buildDeferredText(deferredHandoverSet());
  });
  $('deferred-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-daction]');
    if (!btn) return;
    const uid = btn.dataset.uid;
    if (btn.dataset.daction === 'view') openSummary(uid);
    if (btn.dataset.daction === 'edit') openForm(uid);
    if (btn.dataset.daction === 'undefer') clearDefer(uid);
  });
  $('btn-def-copy').addEventListener('click', copyDeferred);
  $('btn-def-print').addEventListener('click', printDeferredHandover);
  $('btn-defer-save').addEventListener('click', saveDefer);
  $('btn-defer-close').addEventListener('click', closeDeferModal);
  $('btn-defer-clear').addEventListener('click', () => { if (deferUid) clearDefer(deferUid); });
  /* v117: trang Mẫu từ chối + hộp thoại từ chối + công cụ chuyển SP → KSK */
  $('btn-rejected').addEventListener('click', () => switchView('rejected'));
  $('btn-rejected-back').addEventListener('click', () => switchView('manage'));
  document.querySelectorAll('[data-reject-filter]').forEach((b) => b.addEventListener('click', () => {
    rejectedFilter = b.dataset.rejectFilter;
    renderRejected();
  }));
  $('rejected-list').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-rjsel]');
    if (!cb) return;
    if (cb.checked) rejectedSel.add(cb.dataset.rjsel); else rejectedSel.delete(cb.dataset.rjsel);
    $('rejected-text').value = buildRejectedText(rejectedHandoverSet());
  });
  $('rejected-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-raction]');
    if (!btn) return;
    const uid = btn.dataset.uid;
    if (btn.dataset.raction === 'view') openSummary(uid);
    if (btn.dataset.raction === 'unreject') clearReject(uid);
  });
  $('btn-rj-copy').addEventListener('click', copyRejected);
  $('btn-rj-print').addEventListener('click', printRejectedList);
  $('btn-reject-save').addEventListener('click', saveReject);
  $('btn-reject-close').addEventListener('click', closeRejectModal);
  $('btn-reject-clear').addEventListener('click', () => { if (rejectUid) clearReject(rejectUid); });
  $('btn-convert').addEventListener('click', () => { $('more-modal').classList.add('hidden'); openConvertModal(); });
  $('convert-date').addEventListener('change', updateConvertCount);
  $('convert-time').addEventListener('change', updateConvertCount);
  $('btn-convert-run').addEventListener('click', runConvertSpToKsk);
  $('btn-convert-close').addEventListener('click', closeConvertModal);
  $('btn-batch-back').addEventListener('click', () => {
    if (batchState) saveBatch();
    batchState = null;
    switchView('manage');
  });
  $('batch-type').addEventListener('change', () => {
    if (!batchState) return;
    if (batchDirtyCount()) saveBatch();
    loadBatchType($('batch-type').value);
    renderBatch();
  });
  $('btn-batch-save').addEventListener('click', () => {
    if (!batchState) return;
    saveBatch();
    loadBatchType(batchState.typeId);
    renderBatch();
  });
  $('btn-batch-discard').addEventListener('click', () => {
    if (batchState && batchDirtyCount() && !window.confirm('Bỏ các thay đổi chưa lưu trong lô này?')) return;
    batchState = null;
    switchView('manage');
  });
  $('btn-batch-prev').addEventListener('click', () => {
    if (!batchState || batchState.cur <= 0) return;
    batchState.cur--;
    renderBatch();
  });
  $('btn-batch-next').addEventListener('click', () => {
    if (!batchState) return;
    const wasLast = batchState.cur >= batchState.uids.length - 1;
    const nextUid = wasLast ? null : batchState.uids[batchState.cur + 1];
    saveBatch();
    if (wasLast) { batchState = null; switchView('manage'); return; }
    const typeId = batchState.typeId;
    loadBatchType(typeId);
    const idx = batchState.uids.indexOf(nextUid);
    batchState.cur = idx >= 0 ? idx : 0;
    if (!batchState.uids.length) { batchState = null; switchView('manage'); return; }
    renderBatch();
  });
  window.addEventListener('resize', () => {
    if (!batchState || $('view-batch').classList.contains('hidden')) return;
    const mode = batchIsGrid() ? 'grid' : 'card';
    if (mode !== batchState.mode) renderBatch();
  });
  $('btn-scan-find').addEventListener('click', () => openScanner('find'));
  $('btn-backup-now').addEventListener('click', exportBackupFile);
  $('btn-backup-later').addEventListener('click', () => {
    appMeta.backupNagUntil = todayKey(); /* ẩn tới hết hôm nay, mai nhắc lại */
    saveMeta();
    renderBackupNag();
  });
  $('autolock-select').value = String(appMeta.autoLockMin);
  $('autolock-select').addEventListener('change', () => {
    appMeta.autoLockMin = Number($('autolock-select').value) || 0;
    saveMeta();
    noteActivity(); /* tính lại mốc không thao tác từ lúc đổi cài đặt */
    toast(appMeta.autoLockMin ? 'Tự khóa KTV trực sau ' + appMeta.autoLockMin + ' phút không thao tác' : 'Đã tắt tự khóa KTV trực');
  });
  $('chk-speak-due').checked = appMeta.speakDue;
  if ($('chk-speak-due-2')) $('chk-speak-due-2').checked = appMeta.speakDue;
  const onSpeakDueChange = (checked) => {
    appMeta.speakDue = checked;
    $('chk-speak-due').checked = checked;
    if ($('chk-speak-due-2')) $('chk-speak-due-2').checked = checked;
    saveMeta();
    syncNativeAlarms();
    toast(appMeta.speakDue ? 'Đã bật đọc to mã mẫu khi tới giờ' : 'Đã tắt đọc to mã mẫu khi tới giờ');
  };
  $('chk-speak-due').addEventListener('change', () => onSpeakDueChange($('chk-speak-due').checked));
  if ($('chk-speak-due-2')) $('chk-speak-due-2').addEventListener('change', () => onSpeakDueChange($('chk-speak-due-2').checked));
  if ($('chk-speak-overdue')) {
    $('chk-speak-overdue').checked = appMeta.speakOverdue;
    $('chk-speak-overdue').addEventListener('change', () => {
      appMeta.speakOverdue = $('chk-speak-overdue').checked;
      saveMeta();
      syncNativeAlarms();
      toast(appMeta.speakOverdue ? 'Đã bật đọc nhắc mẫu quá hạn chờ' : 'Đã tắt đọc nhắc mẫu quá hạn chờ');
    });
  }
  if ($('btn-speak-test')) $('btn-speak-test').addEventListener('click', testSpeakVoice);
  if ($('chk-speak-short-id')) {
    $('chk-speak-short-id').checked = appMeta.speakShortId !== false;
    $('chk-speak-short-id').addEventListener('change', () => {
      appMeta.speakShortId = $('chk-speak-short-id').checked;
      saveMeta();
      syncNativeAlarms();
      toast(appMeta.speakShortId
        ? 'Đã bật đọc 4 số cuối (kèm ngày nếu mẫu khác ngày hôm nay)'
        : 'Đã tắt rút gọn — giọng đọc sẽ đọc đủ cả dãy ID');
    });
  }
  if ($('chk-voice-cmd')) {
    $('chk-voice-cmd').checked = appMeta.voiceCmdEnabled !== false;
    $('chk-voice-cmd').addEventListener('change', () => {
      appMeta.voiceCmdEnabled = $('chk-voice-cmd').checked;
      saveMeta();
      if (window.LabVoiceCtrl) {
        if (!appMeta.voiceCmdEnabled) window.LabVoiceCtrl.closeSheet();
        window.LabVoiceCtrl.syncFabVisibility();
      }
      toast(appMeta.voiceCmdEnabled ? 'Đã bật điều khiển & nhập kết quả bằng giọng nói' : 'Đã tắt điều khiển giọng nói');
    });
  }
  if ($('chk-voice-autosave-neg')) {
    $('chk-voice-autosave-neg').checked = appMeta.voiceAutoSaveNeg !== false;
    $('chk-voice-autosave-neg').addEventListener('change', () => {
      appMeta.voiceAutoSaveNeg = $('chk-voice-autosave-neg').checked;
      saveMeta();
      toast(appMeta.voiceAutoSaveNeg ? 'Âm tính thuần sẽ tự lưu sau 3 giây đếm ngược' : 'Mọi kết quả giọng nói đều chờ nói Lưu');
    });
  }
  if ($('scan-date-check')) {
    $('scan-date-check').value = String(appMeta.scanDateMode || 'year');
    $('scan-date-check').addEventListener('change', () => {
      const val = $('scan-date-check').value;
      appMeta.scanDateMode = ['year', '0', '3', '7', '14', '30'].indexOf(val) >= 0 ? val : 'year';
      appMeta.scanDateCheckDays = appMeta.scanDateMode === 'year' ? -1 : Number(appMeta.scanDateMode);
      saveMeta();
      toast(appMeta.scanDateMode === '0'
        ? 'Đã tắt kiểm tra ngày trên mã quét'
        : (appMeta.scanDateMode === 'year'
          ? 'Kiểm tra sai năm, ngày không hợp lệ & ngày tương lai'
          : 'Cảnh báo mã lệch quá ' + appMeta.scanDateMode + ' ngày'));
    });
  }
  if ($('chk-scan-code39')) {
    $('chk-scan-code39').checked = appMeta.scanAllowCode39 !== false;
    $('chk-scan-code39').addEventListener('change', () => {
      appMeta.scanAllowCode39 = $('chk-scan-code39').checked;
      saveMeta();
      toast(appMeta.scanAllowCode39 ? 'Đã bật quét mã Code 39 khi tiếp nhận' : 'Đã tắt Code 39 khi tiếp nhận (giảm đọc nhầm)');
    });
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
    document.addEventListener(ev, noteActivity, { passive: true }));
  renderBackupNag();
  $('audit-filter').addEventListener('change', renderAuditLog);
  $('audit-search').addEventListener('input', renderAuditLog);
  $('operator-select').addEventListener('change', () => requestOperatorChange($('operator-select').value));
  const lockSel = $('lock-operator-select');
  if (lockSel) lockSel.addEventListener('change', () => requestOperatorChange(lockSel.value));
  if ($('lock-create-btn')) $('lock-create-btn').addEventListener('click', openLockCreateBox);
  if ($('btn-lock-create-cancel')) $('btn-lock-create-cancel').addEventListener('click', closeLockCreateBox);
  if ($('btn-lock-create-ok')) $('btn-lock-create-ok').addEventListener('click', submitLockCreate);
  if ($('lock-sync-btn')) $('lock-sync-btn').addEventListener('click', openSyncDialog);
  ['lock-new-name', 'lock-new-pin', 'lock-new-pin2', 'lock-approver-pin'].forEach((id) => {
    if ($(id)) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitLockCreate(); } });
  });
  $('scanner-operator-select').addEventListener('change', () => requestOperatorChange($('scanner-operator-select').value));
  $('btn-staff-manage').addEventListener('click', openStaffDialog);
  $('btn-staff-close').addEventListener('click', closeStaffDialog);
  $('btn-staff-add').addEventListener('click', addStaffFromDialog);
  if ($('btn-admin-pin')) $('btn-admin-pin').addEventListener('click', setupOrChangeAdminPin);
  $('input-staff-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addStaffFromDialog(); } });
  $('staff-list').addEventListener('click', (e) => {
    const sg = e.target.closest('[data-staff-sig]');
    if (sg) { openSigDialog(sg.dataset.staffSig); return; }
    const pb = e.target.closest('[data-staff-pin]');
    if (pb) { changeStaffPin(pb.dataset.staffPin); return; }
    const rb = e.target.closest('[data-staff-reset]');
    if (rb) { resetStaffPinByAdmin(rb.dataset.staffReset); return; }
    const adb = e.target.closest('[data-staff-admin-del]');
    if (adb) { adminDeleteStaff(adb.dataset.staffAdminDel); return; }
    const b = e.target.closest('[data-staff-del]');
    if (b) deleteStaff(b.dataset.staffDel);
  });
  initSigPad();
  $('btn-sig-cancel').addEventListener('click', closeSigDialog);
  $('btn-sig-save').addEventListener('click', saveSigFromDialog);
  $('btn-sig-remove').addEventListener('click', removeSigFromDialog);
  $('btn-sig-clear').addEventListener('click', clearSigPad);
  $('btn-sig-upload').addEventListener('click', () => $('sig-file').click());
  $('sig-file').addEventListener('change', (e) => { sigFileToPad(e.target.files && e.target.files[0]); e.target.value = ''; });
  $('btn-pin-ok').addEventListener('click', submitPinModal);
  $('btn-pin-cancel').addEventListener('click', () => closePinModal(false));
  ['pin-input', 'pin-input2'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitPinModal(); } }));
  /* 3 ô chọn KTV trong form: đổi sang tên người KHÁC người trực mà người đó có PIN
     thì phải nhập đúng PIN của họ (chặn sửa tay dấu tên người khác) */
  ['input-receiver', 'input-performer', 'input-releaser'].forEach((id) => {
    $(id).addEventListener('change', async (ev) => {
      const el = ev.target;
      const name = el.value;
      const prev = el.dataset.prev || '';
      if (name && name !== currentOperator) {
        const st = findStaff(name);
        if (st && st.pinHash && !(await promptPinVerify(name))) {
          el.value = prev;
          toast('Chưa đổi — chưa nhập đúng PIN của ' + name);
          return;
        }
      }
      el.dataset.prev = el.value;
    });
  });
  $('btn-summary-release').addEventListener('click', releaseFromSummary);
  $('btn-summary-defer').addEventListener('click', () => { if (summaryUid) openDeferModal(summaryUid); });
  $('btn-summary-reject').addEventListener('click', () => { if (summaryUid) openRejectModal(summaryUid); });
  $('summary-modal').addEventListener('click', (e) => { if (e.target === $('summary-modal')) closeSummary(); });

  if ($('export-date-chips')) {
    $('export-date-chips').addEventListener('click', (e) => {
      const b = e.target.closest('.date-chip[data-range]');
      if (b) applyExportDateRange(b.dataset.range);
    });
  }
  if ($('btn-filter-adv') && $('filter-adv')) {
    $('btn-filter-adv').addEventListener('click', () => {
      const closed = $('filter-adv').classList.toggle('hidden');
      $('btn-filter-adv').setAttribute('aria-expanded', closed ? 'false' : 'true');
    });
  }
  ['f-from', 'f-to'].forEach((id) => { if ($(id)) $(id).addEventListener('change', syncExportDateChipState); });
  ['f-result-text', 'f-recv-from', 'f-recv-to', 'f-result-from', 'f-result-to', 'f-rel-from', 'f-rel-to', 'f-deferred', 'f-rejected']
    .forEach((id) => {
      if ($(id)) {
        $(id).addEventListener('input', updateAdvFilterBadge);
        $(id).addEventListener('change', updateAdvFilterBadge);
      }
    });
  $('btn-apply-filter').addEventListener('click', applyExport);
  $('btn-print').addEventListener('click', () => { applyExport(); printSheet(); });
  $('btn-export-csv').addEventListener('click', exportCsv);
  $('btn-panel-noresult').addEventListener('click', () => setManagePanel('noresult'));
  $('btn-panel-pending').addEventListener('click', () => setManagePanel('pending'));
  if ($('btn-pending-select')) {
    $('btn-pending-select').addEventListener('click', () => {
      pendingSelectMode = true;
      pendingSelectedUids.clear();
      renderManage();
    });
  }
  if ($('btn-pending-cancel-sel')) {
    $('btn-pending-cancel-sel').addEventListener('click', () => {
      pendingSelectMode = false;
      pendingSelectedUids.clear();
      renderManage();
    });
  }
  if ($('btn-pending-select-all')) {
    $('btn-pending-select-all').addEventListener('click', () => {
      const boxes = $('list-pending').querySelectorAll('[data-pselect]');
      const allChecked = boxes.length > 0 && pendingSelectedUids.size === boxes.length;
      pendingSelectedUids.clear();
      if (!allChecked) boxes.forEach((cb) => pendingSelectedUids.add(cb.dataset.pselect));
      renderManage();
    });
  }
  if ($('btn-pending-release-sel')) $('btn-pending-release-sel').addEventListener('click', releaseSelectedPending);
  $('btn-types').addEventListener('click', openTypes);
  $('btn-types-back').addEventListener('click', () => switchView(mainView));
  $('btn-type-add').addEventListener('click', () => openTypeForm(null));
  $('btn-types-reset').addEventListener('click', resetTypes);
  $('types-list').addEventListener('click', (e) => {
    const ed = e.target.closest('[data-tedit]');
    if (ed) { openTypeForm(ed.dataset.tedit); return; }
    const del = e.target.closest('[data-tdel]');
    if (del) deleteType(del.dataset.tdel);
  });
  $('btn-tf-back').addEventListener('click', () => switchView('types'));
  $('btn-tf-cancel').addEventListener('click', () => switchView('types'));
  $('btn-tf-save').addEventListener('click', saveTypeForm);
  $('btn-tf-add-field').addEventListener('click', () => {
    typeFormState.fields.push({ key: '', label: '', type: 'text', levels: LEVELS_PRESETS['3'].slice() });
    ensureTypeFormKeys();
    renderTypeFieldRows();
    renderTypeQuickRows();
  });
  $('btn-tf-add-quick').addEventListener('click', () => {
    if (typeFormState.quick.length >= 8) { toast('Mỗi loại tối đa 8 nút nhập nhanh'); return; }
    typeFormState.quick.push({ label: '', values: {} });
    renderTypeQuickRows();
    const labels = $('tf-quicks').querySelectorAll('.tq-label');
    if (labels.length) labels[labels.length - 1].focus();
  });

  $('btn-backup-export').addEventListener('click', exportBackupFile);
  $('btn-backup-import').addEventListener('click', () => { pendingImportMode = 'replace'; $('backup-file').click(); });
  $('btn-backup-merge').addEventListener('click', () => { pendingImportMode = 'merge'; $('backup-file').click(); });
  $('backup-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    await handleBackupFile(file);
  });
  window.addEventListener('beforeprint', () => { if (printAreaKind !== 'handover' && printAreaKind !== 'traylabel') applyExport(); });
  /* Trên trình duyệt: in bàn giao xong thì dựng lại tờ kết quả vào #print-area
     như hành vi cũ. Trong vỏ app KHÔNG làm vậy — adapter in dựng trang bất
     đồng bộ, afterprint có thể bắn giữa chừng và ghi đè tờ bàn giao (F30). */
  window.addEventListener('afterprint', () => {
    if (!lastPrintViaNative && printAreaKind === 'handover') applyExport();
    /* F33: in tem khay xong (đường trình duyệt) thì gỡ khổ @page của tem và
       dựng lại tờ kết quả; trong vỏ app không làm — cùng lý do F30 */
    else if (!lastPrintViaNative && printAreaKind === 'traylabel') {
      const st = $('tray-page-style');
      if (st) st.textContent = '';
      applyExport();
    }
  });

  $('btn-back').addEventListener('click', leaveForm);
  $('btn-cancel').addEventListener('click', leaveForm);
  $('btn-save').addEventListener('click', saveForm);
  $('select-type').addEventListener('change', () => {
    formState.typeId = $('select-type').value;
    formState.results = {};
    renderFields();
  });
  $('btn-scan').addEventListener('click', () => openScanner('form'));
  $('btn-scan-today').addEventListener('click', () => openScanner('today'));
  $('btn-scanner-close').addEventListener('click', closeScanner);
  $('scanner-type-select').addEventListener('change', () => {
    if (!scannerState) return;
    scannerState.lastCode = '';
    scannerState.lastAt = 0;
    if (nativeScanMinimized && nativeScannerAvailable() && !nativeScanActive) {
      openNativeScanner();
    } else if (nativeScanActive) {
      syncNativeScannerStatus();
    }
  });
  /* v116: chạm dòng tóm tắt "Đã nhận trong phiên: N" ở panel quét thì mở
     màn hình riêng xem danh sách mã đã nhận trong phiên */
  $('scanner-session').addEventListener('click', openSessionList);
  $('session-list').addEventListener('click', handleSessionAction);
  $('btn-session-close').addEventListener('click', closeSessionList);
  $('session-modal').addEventListener('click', (e) => { if (e.target === $('session-modal')) closeSessionList(); });
  $('btn-scanner-add').addEventListener('click', () => {
    acceptScanCode($('scanner-input').value);
    $('scanner-input').value = '';
    $('scanner-input').focus();
  });
  $('scanner-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('btn-scanner-add').click(); }
  });
  /* v105/v106: chụp trong app đọc mã (nút chụp kiểu cũ mở camera máy đã bỏ
     hẳn ở v106 theo yêu cầu của Minh — chỉ còn đường chụp trong app) */
  $('btn-scan-capture').addEventListener('click', () => { captureScanFrame(); });
  if ($('btn-scan-native')) $('btn-scan-native').addEventListener('click', () => { openNativeScanner(); });
  if ($('btn-scan-torch')) $('btn-scan-torch').addEventListener('click', (e) => { e.stopPropagation(); toggleScanTorch(); });
  if ($('btn-scan-zoom')) $('btn-scan-zoom').addEventListener('click', (e) => { e.stopPropagation(); cycleScanZoom(); });
  if ($('scan-frame')) {
    $('scan-frame').addEventListener('click', () => {
      const vt = scanStream && scanStream.getVideoTracks ? scanStream.getVideoTracks()[0] : null;
      if (vt && typeof vt.applyConstraints === 'function') {
        vt.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
    });
  }
  if ($('scan-confirm-input')) {
    $('scan-confirm-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); confirmOcrCode(true); }
    });
  }
  $('btn-scan-confirm-yes').addEventListener('click', () => { confirmOcrCode(true); });
  $('btn-scan-confirm-no').addEventListener('click', () => { confirmOcrCode(false); });

  /* v87: đồng bộ LAN */
  $('btn-sync').addEventListener('click', openSyncDialog);
  /* v89 (Cách 2 Minh chọn): nút ⋯ Thêm ở tab Quản lý mở bảng chức năng khác
     (Nhật ký / Bàn giao / Đồng bộ); chọn một chức năng thì bảng tự đóng */
  $('btn-more').addEventListener('click', () => $('more-modal').classList.remove('hidden'));
  $('btn-more-close').addEventListener('click', () => $('more-modal').classList.add('hidden'));
  $('more-modal').addEventListener('click', (e) => { if (e.target === $('more-modal')) $('more-modal').classList.add('hidden'); });
  for (const id of ['btn-audit', 'btn-handover', 'btn-sync']) $(id).addEventListener('click', () => $('more-modal').classList.add('hidden'));
  $('sync-bar').addEventListener('click', openSyncDialog);
  $('btn-sync-close').addEventListener('click', closeSyncDialog);
  $('btn-sync-connect').addEventListener('click', syncConnectClicked);
  $('sync-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); syncConnectClicked(); } });
  if ($('sync-passcode')) $('sync-passcode').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); syncConnectClicked(); } });
  $('btn-sync-discover').addEventListener('click', syncDiscoverClicked);
  $('btn-sync-now').addEventListener('click', async () => { await labSync.syncNow(); toast('Đã đồng bộ'); renderSyncDialog(); });
  $('btn-sync-pause').addEventListener('click', async () => {
    const s = labSync.getStatus();
    if (s.paused || s.mode === 'paused') await labSync.resume(); else labSync.disconnect();
    renderSyncDialog();
  });
  $('btn-sync-forget').addEventListener('click', () => {
    if (!confirm('Ngừng dùng chung dữ liệu? Máy này giữ nguyên dữ liệu hiện có nhưng từ nay làm việc riêng; các thay đổi chưa gửi lên máy chủ sẽ KHÔNG còn được gửi.')) return;
    labSync.forget();
    renderSyncDialog();
  });
  $('sync-conflicts').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sync-resolve]');
    if (!b) return;
    b.disabled = true;
    try {
      await labSync.resolveConflict(b.dataset.syncResolve, b.dataset.choice);
      toast(b.dataset.choice === 'apply-mine' ? 'Đã áp dụng bản bạn chọn cho mọi máy' : 'Đã xử lý');
      refreshCurrent();
    } catch (err) {
      const reasons = { released: 'Mẫu đã phát hành — không sửa được nữa', deleted: 'Mẫu đã bị xóa', 'duplicate-key': 'ID này đã có mẫu khác' };
      toast('Chưa áp dụng được: ' + ((err && err.data && reasons[err.data.reason]) || (err && err.message) || 'lỗi không rõ'));
      b.disabled = false;
    }
    renderSyncDialog();
  });
  initSync();

  switchView('today');
  if (window.LabVoiceCtrl) window.LabVoiceCtrl.init();

  /* Mỗi giây cập nhật đồng hồ bấm giờ của các test nhanh */
  setInterval(timerTick, 1000);

  /* Mỗi phút tự làm mới danh sách (khi đang rảnh) để mẫu vừa quá ngưỡng chờ
     tự chuyển sang trạng thái cảnh báo mà không cần tải lại trang */
  setInterval(() => {
    const idle = $('view-form').classList.contains('hidden') &&
      $('scanner-modal').classList.contains('hidden') &&
      $('summary-modal').classList.contains('hidden') && !selectMode;
    if (idle && (mainView === 'today' || mainView === 'manage')) refreshCurrent();
  }, 60000);

  /* F26 (v46): đồng bộ báo thức native lúc khởi động + thử lại vài nhịp đầu
     (cầu nối của vỏ APK có thể gắn xong sau khi trang bắt đầu tải) + mỗi khi
     quay lại app. Trên trình duyệt thường các lần gọi này tự thoát ngay. */
  syncNativeAlarms();
  consumePendingAlarmTap();
  setTimeout(() => { syncNativeAlarms(); consumePendingAlarmTap(); }, 1500);
  setTimeout(syncNativeAlarms, 4000);
  document.addEventListener('visibilitychange', () => {
    syncNativeAlarms();
    if (!document.hidden) checkAutoLock(Date.now());
    if (window.LabVoiceCtrl) window.LabVoiceCtrl.onAppVisibilityChange(!!document.hidden);
  }); /* v82 + v128: thu nhỏ -> đồng bộ nhắc giọng nói ngầm; quay lại app -> đồng bộ lại + xét tự khóa */
}

/* ---------- PWA: đăng ký Service Worker ----------
 * Chỉ đăng ký khi chạy qua https (hoặc localhost) — mở từ file:// thì bỏ qua.
 * Khi có bản mới: SW mới kích hoạt ngay (skipWaiting trong sw.js); nếu trang
 * đang rảnh (không mở form/quét/xem) thì tự tải lại đúng một lần để dùng bản
 * mới ngay trong lần mở này; đang bận thì bản mới áp dụng ở lần mở kế tiếp. */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const idle = $('view-form').classList.contains('hidden') &&
      $('scanner-modal').classList.contains('hidden') &&
      $('summary-modal').classList.contains('hidden');
    if (!idle) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js')
    .then((reg) => { reg.update(); })
    .catch(() => {});
}

/* Chống bàn phím che ô nhập (v66, Minh góp ý 2026-11-09 — áp dụng cho
 * form nhập thường + nhập theo lô, cả dạng thẻ và dạng bảng):
 * 1) Chạm vào ô chữ trên thiết bị cảm ứng -> chờ ~350ms cho bàn phím mở
 *    rồi tự cuộn ô vào giữa vùng còn thấy được, khỏi kéo tay.
 * 2) visualViewport: bàn phím mở làm vùng hiển thị co > 150px -> gắn cờ
 *    kb-open, CSS ẩn linh vật/thanh điều hướng dưới/nút nổi và thu gọn
 *    thanh điều hướng lô cho thoáng (quy tắc ở styles.css).
 * 3) Meta viewport interactive-widget=resizes-content (index.html) để
 *    Chrome/WebView co vùng hiển thị đúng phần trên bàn phím.
 * PC (chuột + màn hình lớn) giữ nguyên hành vi, không tự cuộn. */
function kbFixApplies() {
  if (window.innerWidth < 900) return true;
  try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }
  catch (e) { return false; }
}
function initKeyboardFix() {
  /* v92 (Minh góp ý 2026-11-14): ở Nhập theo lô, khi đang mở bàn phím mà
   * CHUYỂN sang mẫu khác (bấm viên ID) rồi chạm ô nhập, bàn phím đóng dở /
   * mở lại theo nhiều nấc — lần cuộn duy nhất ở 350ms đáp xuống giữa chừng
   * nên ô vẫn bị che, phải kéo tay.
   * v93 (cùng ngày, máy thật vẫn bị): cách sửa theo SỰ KIỆN (resize của
   * visualViewport + mốc 900ms) vẫn hụt trên máy thật — sau khi chuyển mẫu
   * màn hình không nhích lên chút nào, nghĩa là sự kiện/mốc giờ không cứu
   * được nhịp mở bàn phím của WebView Samsung. Đổi sang VÒNG HIỆU CHỈNH
   * THEO VỊ TRÍ THẬT: trong 2,5 giây sau khi focus ô chữ, cứ 200ms đo lại
   * hình chữ nhật của ô so với dải đang thấy của visualViewport; ô nằm
   * ngoài dải thì cuộn tức thời vào giữa. Cơ chế này không phụ thuộc sự
   * kiện nào của trình duyệt — bàn phím mở theo nhịp nào, có cuộn tự
   * nhiên của trình duyệt chen vào hay không, vòng lặp vẫn đưa ô về chỗ
   * thấy được cho tới khi vị trí ổn định. Mất focus thì vòng lặp tự dừng. */
  const scrollElCenter = (el, smooth) => {
    try { el.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' }); }
    catch (err) { try { el.scrollIntoView(); } catch (e2) { /* bỏ qua */ } }
  };
  const focusedTextEl = () => {
    const el = document.activeElement;
    if (!el || !el.matches || !el.matches('input, textarea')) return null;
    if (el.type && ['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color', 'hidden'].includes(el.type)) return null;
    return el;
  };
  if (window.visualViewport) {
    const onVv = () => {
      const kb = kbFixApplies() && (window.innerHeight - window.visualViewport.height > 150);
      document.body.classList.toggle('kb-open', !!kb);
    };
    window.visualViewport.addEventListener('resize', onVv);
    onVv();
  }
  let kbLoopTimer = 0;
  let kbLoopUntil = 0;
  const ensureFocusedVisible = () => {
    /* v94 (Minh chỉ điểm: "đặc biệt với xét nghiệm có 1 trường nhập duy
     * nhất"): thẻ lô của loại 1 trường NGẮN tới mức trang không cuộn được
     * chút nào (scrollHeight == chiều cao màn hình, biên cuộn = 0) — mọi
     * lệnh cuộn, kể cả vòng lặp của v93, đều vô hiệu vì trang không còn
     * chỗ mà nhích. Hai thay đổi:
     * 1) body.kb-pad (bật khi focus ô chữ, CSS ở styles.css): đệm thêm
     *    100vh + 80px ở cuối trang trong lúc gõ -> luôn có biên cuộn
     *    để nâng ô (đệm nhỏ hơn bị "sàn" chiều cao trang nuốt mất).
     * 2) Vòng lặp cuộn TAY theo dải visualViewport thay vì scrollIntoView
     *    (vốn luôn nhắm giữa khung layout — sai khi bàn phím phủ kiểu
     *    overlay): ô vượt khỏi dải đang thấy bao nhiêu px thì scrollBy
     *    đúng bấy nhiêu. */
    const el = focusedTextEl();
    if (!el || !window.visualViewport) return;
    const r = el.getBoundingClientRect();
    const vv = window.visualViewport;
    const bandTop = vv.offsetTop;
    const bandBottom = vv.offsetTop + vv.height;
    let dy = 0;
    if (r.bottom > bandBottom - 8) dy = r.bottom - (bandBottom - 8);
    else if (r.top < bandTop + 8) dy = r.top - (bandTop + 8);
    if (dy) { try { window.scrollBy(0, dy); } catch (e) { /* bỏ qua */ } }
  };
  const startKbLoop = () => {
    if (!kbFixApplies()) return;
    kbLoopUntil = Date.now() + 2500;
    if (kbLoopTimer) return;
    const step = () => {
      kbLoopTimer = 0;
      if (Date.now() > kbLoopUntil) return;
      if (!focusedTextEl()) return;
      ensureFocusedVisible();
      kbLoopTimer = setTimeout(step, 200);
    };
    kbLoopTimer = setTimeout(step, 200);
  };
  document.addEventListener('focusin', (e) => {
    if (!kbFixApplies()) return;
    const el = e.target;
    if (!el || !el.matches || !el.matches('input, textarea')) return;
    if (el.type && ['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color', 'hidden'].includes(el.type)) return;
    document.body.classList.add('kb-pad');
    setTimeout(() => {
      if (document.activeElement !== el) return;
      scrollElCenter(el, true);
    }, 350);
    startKbLoop();
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!focusedTextEl()) document.body.classList.remove('kb-pad');
    }, 0);
  });
  if (window.visualViewport) {
    /* Bàn phím còn đang di chuyển sau khi focus -> gia hạn vòng hiệu chỉnh */
    window.visualViewport.addEventListener('resize', startKbLoop);
  }
}

document.addEventListener('DOMContentLoaded', init);
document.addEventListener('DOMContentLoaded', registerServiceWorker);
