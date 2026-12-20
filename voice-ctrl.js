'use strict';
/*
 * voice-ctrl.js — v131: Điều phối điều khiển & nhập kết quả bằng giọng nói
 * (Web Speech API + Android SpeechRecognizer qua LabSttNative).
 * - Quản lý kênh âm thanh bán song công (Half-Duplex) với TTS.
 * - Chỉ thực thi các thao tác trong Allowlist; mọi lệnh cấm cứng đều từ chối.
 * - Nhập kết quả qua Thẻ nháp giọng nói (Voice Draft) với luật 2 mức:
 *   + Âm tính thuần: đọc lại + đếm ngược 3 giây tự lưu (nói "Dừng"/"Hủy" để chặn).
 *   + Dương tính / định lượng / KSK tick / có ghi chú / khẩn STAT: đọc lại + bắt buộc nói "Lưu".
 */
const LabVoiceCtrl = (() => {
  const NEG_COUNTDOWN_MS = 3000;
  const TTS_RESUME_GAP_MS = 220;
  const HANDS_FREE_IDLE_MS = 30000;
  const MULTI_FIELD_IDLE_MS = 45000;
  const MAX_EMPTY_RETRIES = 4;

  let initialized = false;
  let sttListening = false;
  let sttStarting = false;
  let offlineRetryUsed = false;
  let sttGen = 0;
  let webRec = null;
  let ttsSpeaking = false;
  let activeTtsSeq = 0;
  let resumeMicTimer = null;
  let sheetOpen = false;
  let modeState = 'IDLE'; /* IDLE | LISTENING | SPEAKING | DRAFT_REVIEW | COUNTDOWN_SAVE | DISAMBIGUATE */

  let handsFreeDeadline = 0;
  let consecutiveNoMatch = 0;

  let dictationTarget = null; /* { inputEl, btnEl, field } dùng cho nút mic trên form lẻ/lô */

  let draftState = null; /* { uid, testId, typeId, baseRv, createdAt, results, note, urgent, token, isMultiField, entryMode, guidedIndex, reviewed, touchedKeys, lastTouchedKeys, explicitAllNegative } */
  let countdownTimer = null;
  let countdownEndAt = 0;
  let draftTokenSeq = 0;

  let disambiguateState = null; /* { mode: 'entry'|'lookup', records: [], inlineResultText: '' } */
  let batchVoiceState = { active: false, typeId: '', skippedUids: [], preferredMode: 'free' };
  let earconCtx = null;

  function playVoiceCue(kind) {
    if (typeof document !== 'undefined' && document.body && document.body.classList.contains('no-anim')) return;
    try {
      const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      if (!earconCtx || earconCtx.state === 'closed') earconCtx = new AC();
      if (earconCtx.state === 'suspended') earconCtx.resume().catch(() => {});
      const now = earconCtx.currentTime;
      const g = earconCtx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(kind === 'err' ? 0.05 : 0.04, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      const o = earconCtx.createOscillator();
      o.type = 'sine';
      o.frequency.value = kind === 'ready' ? 740 : (kind === 'ack' ? 988 : 330);
      o.connect(g);
      g.connect(earconCtx.destination);
      o.start(now);
      o.stop(now + 0.085);
    } catch (e) {}
  }

  function currentIdleMs() {
    return (draftState && draftState.isMultiField) ? MULTI_FIELD_IDLE_MS : HANDS_FREE_IDLE_MS;
  }

  function getSttOptions(override) {
    const o = override || {};
    let silenceMs = 1400;
    let minLengthMs = 0;
    if (countdownTimer || isInVoiceReleaseView() || disambiguateState) {
      silenceMs = 750;
    } else if (draftState && draftState.isMultiField && draftState.entryMode === 'free' && !draftState.reviewed) {
      silenceMs = 2200;
      minLengthMs = 1100;
    } else if (draftState && draftState.isMultiField && draftState.entryMode === 'guided' && !draftState.reviewed) {
      silenceMs = 1200;
    }
    return {
      lang: 'vi-VN',
      silenceMs: o.silenceMs || silenceMs,
      minLengthMs: o.minLengthMs !== undefined ? o.minLengthMs : minLengthMs,
      maxResults: o.maxResults || 6,
      preferOffline: !!o.preferOffline,
    };
  }

  const el = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  function nativeSttAvailable() {
    try {
      return !!(typeof window !== 'undefined'
        && window.LabSttNative
        && typeof window.LabSttNative.isAvailable === 'function'
        && window.LabSttNative.isAvailable());
    } catch (e) {
      return false;
    }
  }

  function webSttAvailable() {
    return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function isSupported() {
    return nativeSttAvailable() || webSttAvailable();
  }

  function isEnabled() {
    return isSupported() && (typeof appMeta === 'undefined' || appMeta.voiceCmdEnabled !== false);
  }

  function isLocked() {
    return typeof currentOperator === 'undefined' || !currentOperator;
  }

  function isInVoiceReleaseView() {
    const v = el('view-voicerelease');
    return !!(typeof voiceReleaseState !== 'undefined'
      && voiceReleaseState.active
      && v
      && !v.classList.contains('hidden'));
  }

  function isHandsFreeActive() {
    if (isLocked() || !isEnabled()) return false;
    if (isInVoiceReleaseView() && !voiceReleaseState.paused && (typeof appMeta === 'undefined' || appMeta.vrVoiceControl !== false)) {
      return true;
    }
    if (batchVoiceState.active) return true;
    if (countdownTimer) return true;
    if (disambiguateState) return true;
    if (draftState && sheetOpen) return true;
    return false;
  }

  function isActiveSession() {
    return sttListening || sttStarting || !!draftState || !!countdownTimer || batchVoiceState.active;
  }

  function currentViewName() {
    const views = ['today', 'manage', 'export', 'display', 'form', 'types', 'typeform', 'printcfg', 'audit', 'handover', 'voicerelease', 'batch', 'deferred', 'rejected', 'trays', 'trayform', 'tray'];
    for (let i = 0; i < views.length; i++) {
      const node = el('view-' + views[i]);
      if (node && !node.classList.contains('hidden')) return views[i];
    }
    return 'today';
  }

  /* ---------------- Giao diện nút mic nổi & bảng giọng nói ---------------- */

  function syncFabVisibility() {
    const fab = el('voice-fab');
    if (!fab) return;
    const scannerOpen = el('scanner-modal') && !el('scanner-modal').classList.contains('hidden');
    const show = isEnabled() && !isLocked() && !scannerOpen;
    fab.classList.toggle('hidden', !show);
    if (!show) return;

    const addFab = el('fab-add');
    const addVisible = !!(addFab && !addFab.classList.contains('hidden'));
    const navEl = el('bottom-nav');
    const navHidden = !navEl || navEl.style.display === 'none';
    const formOpen = el('view-form') && !el('view-form').classList.contains('hidden');

    fab.classList.toggle('above-add', addVisible);
    fab.classList.toggle('form-pos', !addVisible && formOpen);
    fab.classList.toggle('low-pos', !addVisible && navHidden && !formOpen);
    fab.classList.toggle('listening', sttListening);
  }

  function setFeedback(msg, isOk) {
    const box = el('voice-feedback');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.classList.remove('ok');
      box.textContent = '';
      return;
    }
    box.textContent = msg;
    box.classList.toggle('ok', !!isOk);
    box.classList.remove('hidden');
  }

  function setTranscript(text, isPartial) {
    const box = el('voice-transcript');
    if (!box) return;
    if (!text) {
      box.textContent = sttListening ? 'Đang lắng nghe…' : 'Bấm micro hoặc nói lệnh…';
      return;
    }
    box.textContent = (isPartial ? '… ' : '“') + text + (isPartial ? '' : '”');
  }

  function updateHints() {
    const hintsEl = el('voice-hints');
    if (!hintsEl) return;
    if (countdownTimer) {
      hintsEl.textContent = 'Gợi ý: “Dừng” · “Hủy” · “Sửa lại” · “Lưu ngay”';
    } else if (draftState && draftState.isMultiField && draftState.entryMode === 'guided' && !draftState.reviewed) {
      hintsEl.textContent = 'Gợi ý: đọc mức/giá trị · “Âm” · “Qua” · “Quay lại” · “Xong” · “Đọc tự do”';
    } else if (draftState && draftState.isMultiField && !draftState.reviewed) {
      hintsEl.textContent = 'Gợi ý: đọc từng chỉ số hoặc số 1..N · “Hỏi từng trường” · “Xong” · “Sửa lại” · “Hủy”';
    } else if (draftState) {
      hintsEl.textContent = 'Gợi ý: đọc kết quả · “Lưu” · “Sửa lại” · “Hủy”' + (batchVoiceState.active ? ' · “Bỏ qua” · “Dừng nhập lô”' : '');
    } else if (disambiguateState) {
      hintsEl.textContent = 'Gợi ý: “Số 1” · “Số 2” · hoặc đọc tên loại xét nghiệm · “Hủy”';
    } else if (isInVoiceReleaseView()) {
      hintsEl.textContent = 'Gợi ý: “Tiếp” · “Đọc lại ID” · “Đọc lại” · “Bỏ qua” · “Hoàn tác” · “Tạm dừng”';
    } else {
      hintsEl.textContent = 'Gợi ý: “Nhập kết quả 4734” · “Nhập lô SP” · “Nhập lô soi tươi” · “Tìm 4734 ở khay nào”';
    }
  }

  function renderStatusUi() {
    const lbl = el('voice-state-label');
    const dot = el('voice-rms-dot');
    const stopTtsBtn = el('btn-voice-stop-tts');
    const listenBtn = el('btn-voice-listen');
    const vrBadge = el('vr-mic-badge');

    let text = 'Sẵn sàng nghe';
    if (ttsSpeaking) text = 'Đang đọc phản hồi…';
    else if (countdownTimer) text = 'Đếm ngược tự lưu…';
    else if (sttListening) text = 'Đang nghe…';
    else if (sttStarting) text = 'Đang mở mic…';
    else if (disambiguateState) text = 'Chọn mẫu trùng mã';
    else if (draftState && draftState.isMultiField && draftState.entryMode === 'guided' && !draftState.reviewed) text = 'Hỏi từng trường…';
    else if (draftState) text = 'Xem lại bản nháp';

    if (lbl) lbl.textContent = text;
    if (dot) {
      dot.classList.toggle('listening', sttListening || sttStarting);
      dot.classList.toggle('speaking', ttsSpeaking);
      if (!sttListening) dot.style.transform = '';
    }
    if (stopTtsBtn) stopTtsBtn.classList.toggle('hidden', !ttsSpeaking);
    if (listenBtn) {
      listenBtn.textContent = (sttListening || sttStarting) ? '⏹ Dừng nghe' : '🎤 Nghe lệnh';
    }
    if (vrBadge) {
      const showVrBadge = isInVoiceReleaseView() && isEnabled() && (typeof appMeta === 'undefined' || appMeta.vrVoiceControl !== false);
      vrBadge.classList.toggle('hidden', !showVrBadge);
      if (showVrBadge) {
        vrBadge.classList.toggle('listening', sttListening);
        if (sttListening) vrBadge.textContent = '🎤 Nghe: Tiếp / Đọc lại / Bỏ qua';
        else if (ttsSpeaking) vrBadge.textContent = '🔊 Tạm ngắt mic khi đọc';
        else vrBadge.textContent = '🎤 Khẩu lệnh rảnh tay bật';
      }
    }
    updateHints();
    syncFabVisibility();
  }

  function renderPickBox() {
    const box = el('voice-pick-box');
    const listEl = el('voice-pick-list');
    if (!box || !listEl) return;
    if (!disambiguateState || !disambiguateState.records.length) {
      box.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    listEl.innerHTML = '';
    disambiguateState.records.forEach((r, idx) => {
      const t = typeof getTestType === 'function' ? getTestType(r.typeId) : null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'voice-pick-btn';
      btn.textContent = (idx + 1) + '. ' + r.testId + ' — ' + (t ? t.name : r.typeId);
      btn.addEventListener('click', () => chooseDisambiguatedRecord(r));
      listEl.appendChild(btn);
    });
  }

  function renderDraftBox() {
    const box = el('voice-draft-box');
    if (!box) return;
    if (!draftState) {
      box.classList.add('hidden');
      if (el('voice-mode-bar')) el('voice-mode-bar').classList.add('hidden');
      return;
    }
    const type = typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    const fields = type && Array.isArray(type.fields) ? type.fields : [];
    const isMulti = !!(type && LabVoiceCore.isMultiFieldTestType(type));
    draftState.isMultiField = isMulti;
    const hasRes = typeof store !== 'undefined' && store.hasResult({ typeId: draftState.typeId, results: draftState.results });
    const pureNeg = hasRes && LabVoiceCore.isPureNegativeDraft(draftState, type);

    box.classList.remove('hidden');
    if (el('voice-draft-id')) el('voice-draft-id').textContent = draftState.testId;
    if (el('voice-draft-type')) el('voice-draft-type').textContent = type ? type.name : draftState.typeId;
    if (el('voice-draft-urgent')) el('voice-draft-urgent').classList.toggle('hidden', !draftState.urgent);

    const modeBar = el('voice-mode-bar');
    if (modeBar) {
      modeBar.classList.toggle('hidden', !isMulti);
      if (el('btn-voice-mode-free')) el('btn-voice-mode-free').classList.toggle('active', draftState.entryMode !== 'guided');
      if (el('btn-voice-mode-guided')) el('btn-voice-mode-guided').classList.toggle('active', draftState.entryMode === 'guided');
    }

    const badge = el('voice-draft-badge');
    if (badge) {
      badge.classList.remove('auto-neg', 'manual-confirm');
      if (!hasRes) {
        badge.textContent = isMulti
          ? (draftState.entryMode === 'guided' ? 'Đang hỏi từng trường — trả lời ngắn hoặc chạm sửa' : 'Đọc từng chỉ số (vd “Nấm 2 cộng”) hoặc chạm sửa')
          : 'Chưa có chỉ số — hãy đọc kết quả';
        badge.classList.add('manual-confirm');
      } else if (pureNeg && (typeof appMeta === 'undefined' || appMeta.voiceAutoSaveNeg !== false)) {
        badge.textContent = isMulti
          ? 'Tất cả âm tính — tự lưu sau 3 giây'
          : 'Âm tính thuần — tự lưu sau 3 giây';
        badge.classList.add('auto-neg');
      } else if (isMulti && !draftState.reviewed) {
        badge.textContent = 'Đang nhập nhiều trường — đọc tiếp, chạm sửa, hoặc nói “Xong”';
        badge.classList.add('manual-confirm');
      } else {
        badge.textContent = 'Cần xác nhận — nói “Lưu” hoặc bấm Lưu';
        badge.classList.add('manual-confirm');
      }
    }

    const fieldsEl = el('voice-draft-fields');
    if (fieldsEl) {
      const escFn = typeof esc === 'function' ? esc : (s) => String(s == null ? '' : s);
      const previewRec = { typeId: draftState.typeId, results: draftState.results };
      const touchedSet = new Set(draftState.touchedKeys || []);
      const lastSet = new Set(draftState.lastTouchedKeys || []);
      fieldsEl.innerHTML = fields.map((f, idx) => {
        const rawVal = (draftState.results && draftState.results[f.key]) || '';
        const disp = typeof fieldDisplayValue === 'function' ? fieldDisplayValue(previewRec, f) : (rawVal || '—');
        const isGuidedFocus = isMulti && draftState.entryMode === 'guided' && !draftState.reviewed && idx === draftState.guidedIndex;
        const isActive = isGuidedFocus || lastSet.has(f.key);
        const isFilled = !!String(rawVal).trim();
        const isUntouched = isMulti && !isFilled && !touchedSet.has(f.key);
        const muted = !rawVal || rawVal === '(-)' || /^âm\s*tính$/i.test(rawVal);
        const rowCls = 'voice-draft-row'
          + (isActive ? ' vd-active' : '')
          + (isFilled ? ' vd-filled' : (isUntouched ? ' vd-untouched' : ''))
          + (muted && !isActive ? ' muted' : '');
        const idxHtml = isMulti ? '<span class="vd-idx">' + (idx + 1) + '</span>' : '';
        if (!isMulti) {
          return '<div class="' + rowCls + '">'
            + '<span class="vd-lbl-wrap">' + escFn(f.label) + '</span>'
            + '<span class="voice-draft-val">' + escFn(disp) + '</span>'
            + '</div>';
        }
        let ctrlHtml = '';
        if (f.type === 'chips') {
          const levels = Array.isArray(f.levels) ? f.levels : ['(+)', '(++)', '(+++)'];
          ctrlHtml = '<div class="vd-ctrl">' + levels.map((lv) =>
            '<button type="button" class="vd-chip' + (rawVal === lv ? ' on' : '') + '" data-vd-chip="' + escFn(f.key) + '" data-vd-val="' + escFn(lv) + '">' + escFn(lv) + '</button>'
          ).join('') + '</div>';
        } else if (f.type === 'tick') {
          ctrlHtml = '<div class="vd-ctrl"><button type="button" class="vd-tick' + (isFilled ? ' on' : '') + '" data-vd-tick="' + escFn(f.key) + '">'
            + (isFilled ? '✓ Đã có KQ' : 'Đánh dấu') + '</button></div>';
        } else {
          ctrlHtml = '<div class="vd-ctrl"><input type="text" class="vd-input" data-vd-input="' + escFn(f.key) + '" value="' + escFn(rawVal) + '" placeholder="Chạm nhập…" autocomplete="off"></div>';
        }
        return '<div class="' + rowCls + '" data-vd-row="' + idx + '">'
          + '<span class="vd-lbl-wrap" data-vd-jump="' + idx + '">' + idxHtml + '<span>' + escFn(f.label) + '</span></span>'
          + ctrlHtml
          + '</div>';
      }).join('');

      if (isMulti) {
        const markManualEdit = (key) => {
          clearCountdown();
          draftState.reviewed = false;
          draftState.explicitAllNegative = false;
          if (!Array.isArray(draftState.touchedKeys)) draftState.touchedKeys = [];
          if (!draftState.touchedKeys.includes(key)) draftState.touchedKeys.push(key);
          draftState.lastTouchedKeys = [key];
        };
        fieldsEl.querySelectorAll('[data-vd-chip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!draftState) return;
            const key = btn.dataset.vdChip;
            const val = btn.dataset.vdVal;
            draftState.results[key] = draftState.results[key] === val ? '' : val;
            markManualEdit(key);
            renderDraftBox();
          });
        });
        fieldsEl.querySelectorAll('[data-vd-tick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (!draftState) return;
            const key = btn.dataset.vdTick;
            draftState.results[key] = draftState.results[key] ? '' : 'Đã có KQ';
            markManualEdit(key);
            renderDraftBox();
          });
        });
        fieldsEl.querySelectorAll('[data-vd-input]').forEach((inp) => {
          inp.addEventListener('input', () => {
            if (!draftState) return;
            const key = inp.dataset.vdInput;
            draftState.results[key] = inp.value;
            markManualEdit(key);
            if (el('btn-voice-save')) {
              const hr = typeof store !== 'undefined' && store.hasResult({ typeId: draftState.typeId, results: draftState.results });
              el('btn-voice-save').disabled = !hr;
            }
          });
        });
        fieldsEl.querySelectorAll('[data-vd-jump]').forEach((lbl) => {
          lbl.addEventListener('click', () => {
            if (!draftState) return;
            draftState.entryMode = 'guided';
            draftState.reviewed = false;
            draftState.guidedIndex = Number(lbl.dataset.vdJump) || 0;
            renderDraftBox();
            renderStatusUi();
          });
        });
      }
    }

    const noteEl = el('voice-draft-note');
    if (noteEl) {
      const hasNote = !!(draftState.note && draftState.note.trim());
      noteEl.classList.toggle('hidden', !hasNote);
      noteEl.textContent = hasNote ? ('Ghi chú: ' + draftState.note.trim()) : '';
    }

    if (el('btn-voice-save')) el('btn-voice-save').disabled = !hasRes;
    if (el('btn-voice-skip')) el('btn-voice-skip').classList.toggle('hidden', !batchVoiceState.active);
    updateCountdownUi();
  }

  function updateCountdownUi() {
    const wrap = el('voice-cd-wrap');
    const txt = el('voice-cd-text');
    const bar = el('voice-cd-bar');
    if (!wrap) return;
    if (!countdownTimer) {
      wrap.classList.add('hidden');
      return;
    }
    const rem = Math.max(0, countdownEndAt - Date.now());
    const pct = Math.max(0, Math.min(100, (rem / NEG_COUNTDOWN_MS) * 100));
    wrap.classList.remove('hidden');
    if (txt) txt.textContent = '⏳ Tự lưu sau ' + (rem / 1000).toFixed(1) + ' giây — nói “Dừng” để giữ lại';
    if (bar) bar.style.width = pct.toFixed(1) + '%';
  }

  function openSheet() {
    const sheet = el('voice-sheet');
    if (!sheet) return;
    sheetOpen = true;
    sheet.classList.remove('hidden');
    renderPickBox();
    renderDraftBox();
    renderStatusUi();
  }

  function closeSheet() {
    clearCountdown();
    cancelStt(true);
    activeTtsSeq += 1;
    draftTokenSeq += 1;
    draftState = null;
    disambiguateState = null;
    batchVoiceState = { active: false, typeId: '', skippedUids: [], preferredMode: 'free' };
    sheetOpen = false;
    modeState = 'IDLE';
    const sheet = el('voice-sheet');
    if (sheet) sheet.classList.add('hidden');
    setFeedback('', false);
    renderPickBox();
    renderDraftBox();
    renderStatusUi();
    if (typeof manageWakeLock === 'function') manageWakeLock();
  }

  /* ---------------- Tầng thu âm STT (Native + Web Speech) ---------------- */

  function clearResumeTimer() {
    if (resumeMicTimer) {
      clearTimeout(resumeMicTimer);
      resumeMicTimer = null;
    }
  }

  function cancelStt(silent) {
    clearResumeTimer();
    sttGen += 1;
    const wasListening = sttListening || sttStarting;
    sttListening = false;
    sttStarting = false;
    if (webRec) {
      try { webRec.onresult = null; webRec.onerror = null; webRec.onend = null; webRec.abort(); } catch (e) {}
      webRec = null;
    }
    try {
      if (typeof window !== 'undefined' && window.LabSttNative && typeof window.LabSttNative.cancel === 'function') {
        window.LabSttNative.cancel();
      }
    } catch (e) {}
    if (dictationTarget && dictationTarget.btnEl) {
      dictationTarget.btnEl.classList.remove('listening');
    }
    if (silent && wasListening) dictationTarget = null;
    if (!ttsSpeaking && !countdownTimer && !draftState && !disambiguateState) modeState = 'IDLE';
    renderStatusUi();
  }

  function startStt(opts) {
    if (isLocked() || !isSupported()) return false;
    if (!dictationTarget && !isEnabled()) return false;
    if (ttsSpeaking) return false;
    clearResumeTimer();
    if (typeof stopThemeMusic === 'function') stopThemeMusic(0.08);

    if (sttListening || sttStarting) cancelStt(true);
    sttGen += 1;
    const myGen = sttGen;
    const reqOpts = getSttOptions(opts);
    if (!opts || !opts.preferOffline) offlineRetryUsed = false;

    if (nativeSttAvailable()) {
      try {
        const res = window.LabSttNative.start(JSON.stringify(reqOpts));
        if (res === 'OK' || res === 'NEED_PERM') {
          sttStarting = true;
          sttListening = false;
          modeState = countdownTimer ? 'COUNTDOWN_SAVE' : 'LISTENING';
          if (!dictationTarget && !isInVoiceReleaseView()) {
            setTranscript('', false);
            setFeedback('', false);
          }
          renderStatusUi();
          return true;
        }
      } catch (e) {}
    }

    if (webSttAvailable()) {
      try {
        const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
        const rec = new Ctor();
        rec.lang = 'vi-VN';
        rec.interimResults = true;
        rec.maxAlternatives = reqOpts.maxResults || 6;
        webRec = rec;
        sttStarting = false;
        sttListening = true;
        modeState = countdownTimer ? 'COUNTDOWN_SAVE' : 'LISTENING';

        let gotFinal = false;
        rec.onresult = (e) => {
          if (myGen !== sttGen) return;
          const res = e.results && e.results[e.results.length - 1];
          if (!res || !res[0]) return;
          const txt = String(res[0].transcript || '').trim();
          if (res.isFinal) {
            gotFinal = true;
            sttListening = false;
            sttStarting = false;
            webRec = null;
            const alts = [];
            const confs = [];
            for (let k = 0; k < Math.min(reqOpts.maxResults || 6, res.length); k++) {
              if (res[k] && res[k].transcript) {
                alts.push(String(res[k].transcript).trim());
                confs.push(typeof res[k].confidence === 'number' ? res[k].confidence : -1);
              }
            }
            handleSttFinal(txt, alts, confs);
          } else if (txt && !dictationTarget) {
            setTranscript(txt, true);
            tryUrgentPartial(txt);
          }
        };
        rec.onerror = (e) => {
          if (myGen !== sttGen) return;
          sttListening = false;
          sttStarting = false;
          webRec = null;
          const code = (e && e.error) ? String(e.error) : 'unknown';
          const mapped = (code === 'no-speech') ? 'speech_timeout'
            : (code === 'not-allowed' || code === 'service-not-allowed') ? 'permission'
            : (code === 'network') ? 'network'
            : 'no_match';
          handleSttError(mapped, mapped === 'permission' ? 'Chưa cấp quyền micro' : 'Không nghe rõ — thử nói lại');
        };
        rec.onend = () => {
          if (myGen !== sttGen) return;
          if (sttListening && !gotFinal) {
            sttListening = false;
            sttStarting = false;
            webRec = null;
            handleSttError('no_match', 'Không nghe rõ — thử nói lại');
          } else {
            sttListening = false;
            sttStarting = false;
            webRec = null;
            renderStatusUi();
          }
        };
        rec.start();
        if (!dictationTarget && !isInVoiceReleaseView()) {
          setTranscript('', false);
          setFeedback('', false);
        }
        renderStatusUi();
        return true;
      } catch (e) {
        webRec = null;
        sttListening = false;
        sttStarting = false;
      }
    }

    if (typeof toast === 'function') toast('Thiết bị chưa hỗ trợ nhận dạng giọng nói');
    else setFeedback('Thiết bị chưa hỗ trợ nhận dạng giọng nói.', false);
    renderStatusUi();
    return false;
  }

  function buildCmdCtx() {
    return {
      view: currentViewName(),
      voiceReleaseActive: isInVoiceReleaseView() && !draftState && !countdownTimer && !disambiguateState,
      draftActive: !!draftState,
      draftGuided: !!(draftState && draftState.isMultiField && draftState.entryMode === 'guided' && !draftState.reviewed),
      countdownActive: !!countdownTimer,
      disambiguateCount: disambiguateState ? disambiguateState.records.length : 0,
      batchVoiceActive: batchVoiceState.active,
      testTypes: typeof getTestTypes === 'function' ? getTestTypes() : [],
    };
  }

  function tryUrgentPartial(text) {
    if (!text || dictationTarget) return false;
    const urgent = LabVoiceCore.detectUrgentPartialCommand(text, buildCmdCtx());
    if (!urgent) return false;
    cancelStt(true);
    setTranscript(text, false);
    executeParsedCommand(urgent);
    return true;
  }

  function scheduleListenAfterTts(delayMs) {
    clearResumeTimer();
    if (!isHandsFreeActive() || ttsSpeaking || isLocked()) return;
    resumeMicTimer = setTimeout(() => {
      resumeMicTimer = null;
      if (!isHandsFreeActive() || ttsSpeaking || isLocked() || sttListening || sttStarting) return;
      startStt();
    }, typeof delayMs === 'number' ? delayMs : TTS_RESUME_GAP_MS);
  }

  if (typeof window !== 'undefined') {
    window.__onNativeSttEvent = function (raw) {
      let ev = raw;
      if (typeof raw === 'string') {
        try { ev = JSON.parse(raw); } catch (e) { return; }
      }
      if (!ev || typeof ev !== 'object') return;

      const type = ev.type;
      if (type === 'ready') {
        sttStarting = false;
        sttListening = true;
        playVoiceCue('ready');
        renderStatusUi();
        return;
      }
      if (type === 'rms') {
        const dot = el('voice-rms-dot');
        if (dot && sttListening) {
          const val = Math.max(0, Math.min(10, Number(ev.value) || 0));
          const scale = 1 + (val / 16);
          dot.style.transform = 'scale(' + scale.toFixed(2) + ')';
        }
        return;
      }
      if (type === 'partial') {
        if (!sttListening && !sttStarting) return;
        const t = String(ev.text || '').trim();
        if (t && !dictationTarget) {
          setTranscript(t, true);
          tryUrgentPartial(t);
        }
        return;
      }
      if (type === 'final') {
        sttStarting = false;
        sttListening = false;
        const text = String(ev.text || '').trim();
        const alts = Array.isArray(ev.alternatives) ? ev.alternatives : (text ? [text] : []);
        const confs = Array.isArray(ev.confidences) ? ev.confidences : [];
        if (!text) {
          handleSttError('no_match', 'Không nghe rõ — thử nói lại');
        } else {
          handleSttFinal(text, alts, confs);
        }
        return;
      }
      if (type === 'error') {
        sttStarting = false;
        sttListening = false;
        handleSttError(ev.code || 'unknown', ev.message || 'Không nghe rõ — thử nói lại');
        return;
      }
      if (type === 'end') {
        sttStarting = false;
        sttListening = false;
        if (dictationTarget && dictationTarget.btnEl) {
          dictationTarget.btnEl.classList.remove('listening');
          dictationTarget = null;
        }
        renderStatusUi();
      }
    };
  }

  /* ---------------- Phản hồi giọng đọc (Half-Duplex) ---------------- */

  function speakFeedback(textOrSegments, onFinished) {
    const segs = Array.isArray(textOrSegments)
      ? textOrSegments
      : [{ text: String(textOrSegments || ''), pauseMs: 0, rate: 0.96 }];
    const clean = segs.filter((s) => s && String(s.text || '').trim());
    if (!clean.length) {
      if (onFinished) onFinished();
      return;
    }

    activeTtsSeq += 1;
    const seq = activeTtsSeq;
    let doneCalled = false;
    const finish = () => {
      if (doneCalled) return;
      doneCalled = true;
      if (seq !== activeTtsSeq) return;
      if (onFinished) onFinished();
    };

    if (typeof speakSegmentsTracked === 'function') {
      const ok = speakSegmentsTracked(clean, {
        onDone: finish,
        onError: finish,
      }, { kind: 'voice-cmd', boostVolume: false });
      if (ok) return;
    }
    setTimeout(finish, 0);
  }

  function onTtsStart(kind) {
    ttsSpeaking = true;
    clearResumeTimer();
    if (sttListening || sttStarting) cancelStt(true);
    modeState = 'SPEAKING';
    renderStatusUi();
  }

  function onTtsEnd(kind) {
    ttsSpeaking = false;
    if (kind === 'release' && isInVoiceReleaseView() && !voiceReleaseState.paused) {
      if (voiceReleaseState.phase === 'waiting' || voiceReleaseState.phase === 'countdown') {
        handsFreeDeadline = Date.now() + HANDS_FREE_IDLE_MS;
        consecutiveNoMatch = 0;
        scheduleListenAfterTts(TTS_RESUME_GAP_MS);
      }
    }
    renderStatusUi();
  }

  /* ---------------- Luồng xử lý kết quả STT ---------------- */

  function handleSttError(code, msg) {
    if (dictationTarget) {
      if (dictationTarget.btnEl) dictationTarget.btnEl.classList.remove('listening');
      dictationTarget = null;
      if (typeof toast === 'function') toast(msg || 'Không nghe rõ — thử nói lại');
      renderStatusUi();
      return;
    }

    if (code === 'network' && nativeSttAvailable() && !offlineRetryUsed && !dictationTarget) {
      offlineRetryUsed = true;
      setFeedback('Mạng chậm — đang thử nhận dạng offline…', true);
      startStt({ preferOffline: true });
      return;
    }

    const canRetryQuiet = (code === 'no_match' || code === 'speech_timeout')
      && isHandsFreeActive()
      && Date.now() < handsFreeDeadline
      && consecutiveNoMatch < MAX_EMPTY_RETRIES;

    if (canRetryQuiet) {
      consecutiveNoMatch += 1;
      renderStatusUi();
      scheduleListenAfterTts(220);
      return;
    }

    playVoiceCue('err');
    if (sheetOpen || isInVoiceReleaseView()) {
      setFeedback(msg || 'Không nghe rõ — thử nói lại', false);
    } else if (typeof toast === 'function') {
      toast(msg || 'Không nghe rõ — thử nói lại');
    }
    renderStatusUi();
  }

  function handleSttFinal(text, alternatives, confidences) {
    if (isLocked()) {
      cancelStt(true);
      return;
    }
    if (typeof noteActivity === 'function') noteActivity();

    if (dictationTarget) {
      const { inputEl, btnEl, field } = dictationTarget;
      dictationTarget = null;
      if (btnEl) btnEl.classList.remove('listening');
      let outText = String(text || '').trim();
      if (outText && field && LabVoiceCore && typeof LabVoiceCore.parseFieldValue === 'function') {
        const pv = LabVoiceCore.parseFieldValue(outText, field);
        if (pv && pv.ok) outText = pv.value;
      }
      if (outText && inputEl) {
        inputEl.value = field ? outText : (inputEl.value && inputEl.value.trim() ? inputEl.value.trim() + ' ' + outText : outText);
        if (typeof window !== 'undefined' && typeof window.Event === 'function') {
          inputEl.dispatchEvent(new window.Event('input', { bubbles: true }));
        }
      }
      renderStatusUi();
      return;
    }

    consecutiveNoMatch = 0;
    handsFreeDeadline = Date.now() + currentIdleMs();
    const ctx = buildCmdCtx();
    const alts = Array.isArray(alternatives) && alternatives.length ? alternatives : [text];
    const draftType = draftState && typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    const guidedField = (ctx.draftGuided && draftType && Array.isArray(draftType.fields))
      ? (draftType.fields[draftState.guidedIndex] || null)
      : null;

    const picked = LabVoiceCore.selectBestCandidate(alts, confidences, ctx, {
      draftType,
      baseDraft: draftState,
      guidedField,
      resolveSample: (id, typeId, mode) => LabVoiceCore.resolveSampleForVoice(
        id,
        typeId,
        typeof store !== 'undefined' ? store.getAll() : [],
        typeof store !== 'undefined' ? store.statusOf : () => 'no-result',
        { mode, getTestType: typeof getTestType === 'function' ? getTestType : null }
      ),
    });
    if (!isInVoiceReleaseView()) setTranscript(picked.text || text, false);
    executeParsedCommand(picked.cmd);
  }

  /* ---------------- Nhập kết quả: Draft + Readback + 3s Countdown ---------------- */

  function clearCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    countdownEndAt = 0;
    updateCountdownUi();
  }

  function buildDraftAuditDetail(rec) {
    const type = typeof getTestType === 'function' ? getTestType(rec.typeId) : null;
    const parts = [];
    if (type && Array.isArray(type.fields)) {
      type.fields.forEach((f) => {
        const v = rec.results && rec.results[f.key];
        if (v) parts.push(f.label + ': ' + v);
      });
    }
    if (rec.note) parts.push('Ghi chú: ' + rec.note);
    if (rec.urgent) parts.push('KHẨN');
    return '[Giọng nói] ' + (parts.join('; ') || 'Cập nhật kết quả');
  }

  function recordTouched(keys) {
    if (!draftState || !Array.isArray(keys)) return;
    if (!Array.isArray(draftState.touchedKeys)) draftState.touchedKeys = [];
    const last = [];
    keys.forEach((k) => {
      if (k === 'note' || k === 'urgent') return;
      if (!draftState.touchedKeys.includes(k)) draftState.touchedKeys.push(k);
      if (!last.includes(k)) last.push(k);
    });
    draftState.lastTouchedKeys = last;
  }

  function formatSpokenFieldPair(f, rawVal) {
    const valText = typeof formatResultValueForSpeech === 'function'
      ? formatResultValueForSpeech(rawVal, f)
      : (rawVal || 'âm tính');
    return f.label + ' ' + valText;
  }

  function promptGuidedField() {
    if (!draftState) return;
    const type = typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    const fields = type && Array.isArray(type.fields) ? type.fields : [];
    if (!fields.length) return;
    if (draftState.guidedIndex < 0) draftState.guidedIndex = 0;
    if (draftState.guidedIndex >= fields.length) {
      presentMultiFieldSummary();
      return;
    }
    const f = fields[draftState.guidedIndex];
    draftState.reviewed = false;
    draftState.lastTouchedKeys = [];
    modeState = 'DRAFT_REVIEW';
    renderDraftBox();
    renderStatusUi();
    handsFreeDeadline = Date.now() + currentIdleMs();
    speakFeedback(f.label + '?', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
  }

  function presentMultiFieldSummary() {
    if (!draftState) return;
    clearCountdown();
    const hasRes = typeof store !== 'undefined' && store.hasResult({ typeId: draftState.typeId, results: draftState.results });
    if (!hasRes) {
      const msg = 'Chưa có chỉ số nào được ghi nhận — hãy đọc ít nhất 1 chỉ số hoặc chạm nhập.';
      setFeedback(msg, false);
      renderDraftBox();
      handsFreeDeadline = Date.now() + currentIdleMs();
      speakFeedback(msg, () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    draftState.reviewed = true;
    draftState.lastTouchedKeys = [];
    presentDraftReadback();
  }

  function openVoiceDraft(rec, inlineResultText) {
    clearCountdown();
    disambiguateState = null;
    draftTokenSeq += 1;
    const type = typeof getTestType === 'function' ? getTestType(rec.typeId) : null;
    const isMulti = !!(type && LabVoiceCore.isMultiFieldTestType(type));
    const entryMode = isMulti && batchVoiceState.active && batchVoiceState.preferredMode === 'guided' ? 'guided' : 'free';
    draftState = {
      uid: rec.uid,
      testId: rec.testId,
      typeId: rec.typeId,
      baseRv: rec.rv,
      createdAt: rec.createdAt,
      results: Object.assign({}, rec.results || {}),
      note: rec.note || '',
      urgent: !!rec.urgent,
      token: draftTokenSeq,
      isMultiField: isMulti,
      entryMode,
      guidedIndex: 0,
      reviewed: false,
      touchedKeys: [],
      lastTouchedKeys: [],
      explicitAllNegative: false,
    };
    modeState = 'DRAFT_REVIEW';
    setFeedback('', false);
    openSheet();

    if (inlineResultText) {
      applyDraftPatch(inlineResultText);
      return;
    }

    const idSegs = typeof buildVoiceReleaseIdSegments === 'function'
      ? buildVoiceReleaseIdSegments(rec, { idPauseMs: 220, rate: 0.96, nowDate: new Date() })
      : [{ text: 'Mẫu ' + rec.testId, pauseMs: 220, rate: 0.96 }];
    if (type && type.name) {
      const spokenType = typeof formatTypeNameForSpeech === 'function' ? formatTypeNameForSpeech(type.name) : type.name;
      idSegs.push({ text: spokenType + '.', pauseMs: 200, rate: 0.96 });
    }
    handsFreeDeadline = Date.now() + currentIdleMs();
    if (isMulti && entryMode === 'guided') {
      const fields = type && Array.isArray(type.fields) ? type.fields : [];
      if (fields.length) idSegs.push({ text: fields[0].label + '?', pauseMs: 0, rate: 0.96 });
    } else if (isMulti) {
      idSegs.push({ text: 'Mời đọc chỉ số.', pauseMs: 0, rate: 0.96 });
    } else {
      idSegs.push({ text: 'Mời đọc kết quả.', pauseMs: 0, rate: 0.96 });
    }
    speakFeedback(idSegs, () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
  }

  function applyDraftPatch(patchText) {
    if (!draftState) return;
    clearCountdown();
    const type = typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    const fields = type && Array.isArray(type.fields) ? type.fields : [];
    const isMulti = !!(type && LabVoiceCore.isMultiFieldTestType(type));

    /* Chế độ hỏi từng trường (Guided) */
    if (isMulti && draftState.entryMode === 'guided' && !draftState.reviewed) {
      const curField = fields[draftState.guidedIndex] || null;
      const g = LabVoiceCore.parseGuidedFieldUtterance(patchText, curField, type, draftState);
      if (g.kind === 'guided_finish') { presentMultiFieldSummary(); return; }
      if (g.kind === 'guided_prev') { draftState.guidedIndex = Math.max(0, draftState.guidedIndex - 1); promptGuidedField(); return; }
      if (g.kind === 'guided_skip') { draftState.guidedIndex += 1; promptGuidedField(); return; }
      if (g.kind === 'guided_mode_free') {
        draftState.entryMode = 'free';
        setFeedback('Đã chuyển sang đọc tự do nhiều lượt.', true);
        renderDraftBox();
        renderStatusUi();
        speakFeedback('Chế độ đọc tự do. Mời đọc chỉ số.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
        return;
      }
      if (g.kind === 'draft_cancel') { closeSheet(); return; }
      if (g.kind === 'draft_save') { presentMultiFieldSummary(); return; }
      if (g.kind === 'patch_other' && g.parsed) {
        draftState.results = g.parsed.results;
        draftState.note = g.parsed.note;
        draftState.urgent = g.parsed.urgent;
        draftState.reviewed = false;
        draftState.explicitAllNegative = false;
        recordTouched(g.parsed.touchedFields);
        playVoiceCue('ack');
        const map = new Map(fields.map((f) => [f.key, f]));
        const ackParts = (g.parsed.touchedFields || []).map((k) => {
          const f = map.get(k);
          return f ? formatSpokenFieldPair(f, draftState.results[k]) : '';
        }).filter(Boolean);
        renderDraftBox();
        setFeedback(g.parsed.partial ? ('Đã nhận một phần · ' + g.parsed.message) : ('Đã cập nhật: ' + ackParts.join(', ')), !g.parsed.partial);
        const prompt = (ackParts.length ? (ackParts.join(', ') + '. ') : '') + (curField ? ('Tiếp tục ' + curField.label + '?') : '');
        handsFreeDeadline = Date.now() + currentIdleMs();
        speakFeedback(prompt, () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
        return;
      }
      if (g.kind === 'set_current' && curField) {
        draftState.results[g.fieldKey] = g.value;
        draftState.reviewed = false;
        draftState.explicitAllNegative = false;
        recordTouched([g.fieldKey]);
        playVoiceCue('ack');
        draftState.guidedIndex += 1;
        setFeedback(formatSpokenFieldPair(curField, g.value), true);
        promptGuidedField();
        return;
      }
      playVoiceCue('err');
      setFeedback(g.message || 'Chưa nghe rõ — thử nói lại hoặc nói Qua', false);
      handsFreeDeadline = Date.now() + currentIdleMs();
      speakFeedback((g.message || 'Chưa nghe rõ') + '. ' + (curField ? (curField.label + '?') : ''), () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }

    const parsed = LabVoiceCore.parseResultPayload(patchText, type, draftState);
    if (!parsed.ok) {
      playVoiceCue('err');
      setFeedback(parsed.message || 'Không rõ kết quả — hãy đọc lại', false);
      renderDraftBox();
      renderStatusUi();
      handsFreeDeadline = Date.now() + currentIdleMs();
      speakFeedback(parsed.message || 'Chưa nghe rõ chỉ số, hãy đọc lại.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }

    draftState.results = parsed.results;
    draftState.note = parsed.note;
    draftState.urgent = parsed.urgent;
    draftState.explicitAllNegative = parsed.explicitAllNegative === true;
    draftState.reviewed = false;
    recordTouched(parsed.touchedFields);
    playVoiceCue('ack');
    renderDraftBox();

    const hasRes = typeof store !== 'undefined' && store.hasResult({ typeId: draftState.typeId, results: draftState.results });
    if (!hasRes) {
      setFeedback('Đã cập nhật ghi chú/cờ khẩn — hãy đọc thêm chỉ số kết quả.', true);
      handsFreeDeadline = Date.now() + currentIdleMs();
      speakFeedback('Đã ghi nhận, hãy đọc thêm chỉ số kết quả.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }

    /* Quy tắc A4: loại nhiều trường CHỈ đi Readback + 3s countdown khi nói rõ "Tất cả âm tính" và có quick Âm tính */
    if (isMulti && !(draftState.explicitAllNegative && LabVoiceCore.isPureNegativeDraft(draftState, type))) {
      const fMap = new Map(fields.map((f) => [f.key, f]));
      const ackList = [];
      (parsed.touchedFields || []).forEach((k) => {
        if (k === 'urgent') ackList.push(draftState.urgent ? 'mẫu khẩn' : 'bỏ khẩn');
        else if (k === 'note') ackList.push(draftState.note ? ('ghi chú ' + draftState.note) : 'xóa ghi chú');
        else {
          const f = fMap.get(k);
          if (f) ackList.push(formatSpokenFieldPair(f, draftState.results[k]));
        }
      });
      const shortAck = ackList.slice(0, 4).join(', ');
      if (parsed.partial) {
        setFeedback('Đã ghi: ' + (shortAck || 'một phần') + ' · Chưa rõ: ' + parsed.message, false);
        handsFreeDeadline = Date.now() + currentIdleMs();
        speakFeedback((shortAck ? shortAck + '. ' : '') + 'Chưa rõ ' + parsed.message + '. Mời đọc tiếp hoặc nói Xong.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      } else {
        setFeedback('Đã ghi: ' + (shortAck || 'cập nhật') + ' — đọc tiếp hoặc nói “Xong”.', true);
        handsFreeDeadline = Date.now() + currentIdleMs();
        speakFeedback((shortAck || 'Đã ghi nhận') + '. Đọc tiếp hoặc nói Xong.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      }
      renderStatusUi();
      return;
    }

    if (isMulti && draftState.explicitAllNegative && LabVoiceCore.isPureNegativeDraft(draftState, type)) {
      draftState.reviewed = true;
    }
    presentDraftReadback();
  }

  function presentDraftReadback() {
    if (!draftState) return;
    clearCountdown();
    const tok = draftState.token;
    const type = typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    const pureNeg = LabVoiceCore.isPureNegativeDraft(draftState, type)
      && (typeof appMeta === 'undefined' || appMeta.voiceAutoSaveNeg !== false);

    const previewRec = {
      testId: draftState.testId,
      typeId: draftState.typeId,
      results: draftState.results,
      note: draftState.note,
      urgent: draftState.urgent,
      createdAt: draftState.createdAt,
    };

    const built = typeof buildVoiceReleaseSegments === 'function'
      ? buildVoiceReleaseSegments(previewRec, { rate: 0.96, idPauseMs: 260, fieldPauseMs: 320, readAllFields: false, repeatId: false, nowDate: new Date() })
      : { segments: [{ text: 'Mẫu ' + draftState.testId, pauseMs: 0, rate: 0.96 }] };
    const segs = built.segments.slice();
    if (!pureNeg) {
      if (segs.length) segs[segs.length - 1].pauseMs = 220;
      segs.push({ text: 'Nói Lưu, Sửa lại, hoặc Hủy.', pauseMs: 0, rate: 0.96 });
    }

    setFeedback('', false);
    renderDraftBox();
    renderStatusUi();

    speakFeedback(segs, () => {
      if (!draftState || draftState.token !== tok || isLocked()) return;
      if (pureNeg) {
        startNegativeCountdown(tok);
      } else {
        modeState = 'DRAFT_REVIEW';
        handsFreeDeadline = Date.now() + currentIdleMs();
        scheduleListenAfterTts(TTS_RESUME_GAP_MS);
      }
    });
  }

  function startNegativeCountdown(expectedToken) {
    clearCountdown();
    if (!draftState || draftState.token !== expectedToken) return;
    modeState = 'COUNTDOWN_SAVE';
    countdownEndAt = Date.now() + NEG_COUNTDOWN_MS;
    renderDraftBox();
    renderStatusUi();

    /* Mở mic ngay để nghe "Dừng" / "Hủy" / "Sửa lại" trong 3 giây đếm ngược */
    handsFreeDeadline = Date.now() + NEG_COUNTDOWN_MS + 4000;
    scheduleListenAfterTts(150);

    countdownTimer = setInterval(() => {
      if (!draftState || draftState.token !== expectedToken || isLocked()) {
        clearCountdown();
        return;
      }
      const rem = countdownEndAt - Date.now();
      updateCountdownUi();
      if (rem <= 0) {
        clearCountdown();
        commitVoiceDraft();
      }
    }, 100);
  }

  function commitVoiceDraft() {
    clearCountdown();
    cancelStt(true);
    if (!draftState) return false;
    if (typeof requireOperator === 'function' && !requireOperator('nhập kết quả bằng giọng nói')) {
      return false;
    }

    const latest = typeof store !== 'undefined' ? store.getByUid(draftState.uid) : null;
    if (!latest) {
      setFeedback('Không tìm thấy bản ghi để lưu.', false);
      return false;
    }
    if ((typeof isRejected === 'function' && isRejected(latest))
      || (typeof isDeferred === 'function' && isDeferred(latest))
      || store.statusOf(latest) !== 'no-result') {
      const msg = 'Mẫu ' + latest.testId + ' đã được cập nhật hoặc xử lý ở máy khác, không ghi đè.';
      setFeedback(msg, false);
      draftState = null;
      renderDraftBox();
      speakFeedback(msg);
      return false;
    }

    const type = typeof getTestType === 'function' ? getTestType(draftState.typeId) : null;
    if (!store.hasResult({ typeId: draftState.typeId, results: draftState.results })) {
      setFeedback('Chưa có kết quả để lưu.', false);
      return false;
    }

    const payload = {
      results: Object.assign({}, draftState.results),
      note: draftState.note,
      urgent: draftState.urgent,
      timerEndsAt: null,
      performer: currentOperator,
    };

    if (typeof syncActive === 'function' && syncActive() && Number.isInteger(draftState.baseRv) && typeof labSync !== 'undefined' && labSync) {
      labSync.setBaseHint(draftState.uid, draftState.baseRv);
    }
    const res = store.update(draftState.uid, payload);
    if (typeof labSync !== 'undefined' && labSync) labSync.clearBaseHint(draftState.uid);

    if (!res.ok) {
      const errMsg = res.errors ? res.errors.join('. ') : 'Không lưu được kết quả';
      setFeedback(errMsg, false);
      speakFeedback(errMsg);
      return false;
    }

    if (typeof acknowledgeDueSample === 'function') acknowledgeDueSample(latest);
    if (typeof acknowledgeOverdueSample === 'function') acknowledgeOverdueSample(res.record.uid, true);
    if (typeof audit === 'function') audit('save', buildDraftAuditDetail(res.record), res.record);
    if (typeof beepOk === 'function') beepOk();
    if (typeof noteActivity === 'function') noteActivity();
    if (typeof syncNativeAlarms === 'function') syncNativeAlarms();
    if (typeof refreshCurrent === 'function') refreshCurrent();

    const savedId = res.record.testId;
    if (typeof toast === 'function') toast('Đã lưu kết quả ' + savedId + ' (giọng nói)');

    draftState = null;
    renderDraftBox();

    if (batchVoiceState.active) {
      advanceBatchVoice();
    } else {
      closeSheet();
    }
    return true;
  }

  function advanceBatchVoice() {
    if (!batchVoiceState.active) return;
    const pending = typeof batchPending === 'function' ? batchPending(batchVoiceState.typeId) : [];
    const next = pending.find((r) => !batchVoiceState.skippedUids.includes(r.uid));
    if (!next) {
      batchVoiceState = { active: false, typeId: '', skippedUids: [], preferredMode: 'free' };
      setFeedback('Đã nhập xong tất cả mẫu chưa có kết quả trong lô.', true);
      renderDraftBox();
      renderStatusUi();
      speakFeedback('Đã nhập xong tất cả mẫu trong lô.');
      return;
    }
    openVoiceDraft(next, '');
  }

  function chooseDisambiguatedRecord(rec) {
    if (!disambiguateState || !rec) return;
    const mode = disambiguateState.mode;
    const inlineText = disambiguateState.inlineResultText;
    disambiguateState = null;
    renderPickBox();
    if (mode === 'entry') {
      openVoiceDraft(rec, inlineText);
    } else {
      openSampleRecord(rec);
    }
  }

  function startEntryFlow(sampleId, typeId, inlineResultText) {
    if (typeof requireOperator === 'function' && !requireOperator('nhập kết quả bằng giọng nói')) {
      speakFeedback('Chưa chọn kỹ thuật viên trực.');
      return;
    }
    const res = LabVoiceCore.resolveSampleForVoice(sampleId, typeId, store.getAll(), store.statusOf, {
      mode: 'entry',
      getTestType: typeof getTestType === 'function' ? getTestType : null,
    });
    if (res.status === 'found') {
      openVoiceDraft(res.record, inlineResultText);
      return;
    }
    if (res.status === 'ambiguous') {
      disambiguateState = { mode: 'entry', records: res.records, inlineResultText };
      modeState = 'DISAMBIGUATE';
      openSheet();
      const promptParts = ['Có ' + res.records.length + ' mẫu ' + sampleId + ':'];
      res.records.forEach((r, i) => {
        const t = typeof getTestType === 'function' ? getTestType(r.typeId) : null;
        const tName = t ? (typeof formatTypeNameForSpeech === 'function' ? formatTypeNameForSpeech(t.name) : t.name) : r.typeId;
        promptParts.push((i + 1) + ' là ' + tName + '.');
      });
      promptParts.push('Nói số 1 hoặc số 2.');
      handsFreeDeadline = Date.now() + HANDS_FREE_IDLE_MS;
      speakFeedback(promptParts.join(' '), () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }

    let msg = 'Không tìm thấy mẫu chưa có kết quả với mã ' + sampleId + '.';
    if (res.status === 'blocked_has_result') {
      msg = 'Mẫu ' + res.record.testId + ' đã có kết quả, không sửa được bằng giọng nói.';
    } else if (res.status === 'blocked_rejected') {
      msg = 'Mẫu ' + res.record.testId + ' đã bị từ chối, vui lòng thao tác tay.';
    } else if (res.status === 'blocked_deferred') {
      msg = 'Mẫu ' + res.record.testId + ' đang hẹn lại, vui lòng thao tác tay.';
    }
    openSheet();
    setFeedback(msg, false);
    speakFeedback(msg);
  }

  function startBatchVoiceFlow(requestedTypeId) {
    if (typeof requireOperator === 'function' && !requireOperator('nhập kết quả theo lô bằng giọng nói')) {
      speakFeedback('Chưa chọn kỹ thuật viên trực.');
      return;
    }
    let typeId = requestedTypeId;
    if (!typeId && typeof batchTypesWithPending === 'function') {
      const withPend = batchTypesWithPending();
      if (withPend.length) {
        typeId = withPend.slice().sort((a, b) => b.n - a.n)[0].type.id;
      }
    }
    if (!typeId) {
      openSheet();
      setFeedback('Không còn mẫu nào chưa có kết quả.', false);
      speakFeedback('Không còn mẫu nào chưa có kết quả.');
      return;
    }
    const queue = typeof batchPending === 'function' ? batchPending(typeId) : [];
    if (!queue.length) {
      const t = typeof getTestType === 'function' ? getTestType(typeId) : null;
      const msg = 'Không còn mẫu nào chưa kết quả' + (t ? (' cho loại ' + t.name) : '') + '.';
      openSheet();
      setFeedback(msg, false);
      speakFeedback(msg);
      return;
    }
    batchVoiceState = { active: true, typeId, skippedUids: [] };
    if (typeof setManagePanel === 'function') setManagePanel('noresult');
    if (typeof switchView === 'function') switchView('manage');
    openVoiceDraft(queue[0], '');
  }

  /* ---------------- Thực thi các nhóm lệnh Allowlist ---------------- */

  function openSampleRecord(rec) {
    if (!rec) return;
    const st = store.statusOf(rec);
    if (st === 'no-result' && !(typeof isDeferred === 'function' && isDeferred(rec)) && !(typeof isRejected === 'function' && isRejected(rec))) {
      if (typeof openForm === 'function') openForm(rec.uid);
    } else if (typeof openSummary === 'function') {
      openSummary(rec.uid);
    }
  }

  function executeVoiceReleaseCmd(intent) {
    if (!isInVoiceReleaseView()) return false;
    if (intent === 'vr_play') {
      if (voiceReleaseState.paused && typeof speakCurrentVoiceSample === 'function') speakCurrentVoiceSample(false);
      return true;
    }
    if (intent === 'vr_release_next') {
      if (typeof releaseCurrentVoiceSample === 'function') releaseCurrentVoiceSample(true);
      return true;
    }
    if (intent === 'vr_replay_id') {
      if (typeof speakCurrentVoiceSample === 'function') speakCurrentVoiceSample(true);
      return true;
    }
    if (intent === 'vr_replay') {
      if (typeof speakCurrentVoiceSample === 'function') speakCurrentVoiceSample(false);
      return true;
    }
    if (intent === 'vr_skip') {
      if (typeof skipCurrentVoiceSample === 'function') skipCurrentVoiceSample();
      return true;
    }
    if (intent === 'vr_pause') {
      if (typeof pauseVoiceRelease === 'function') pauseVoiceRelease('Đã tạm dừng bằng giọng nói');
      return true;
    }
    if (intent === 'vr_undo') {
      if (typeof undoLastVoiceRelease === 'function') undoLastVoiceRelease();
      return true;
    }
    if (intent === 'vr_exit') {
      if (typeof stopVoiceRelease === 'function') stopVoiceRelease(true);
      if (typeof switchView === 'function') switchView('manage');
      if (typeof setManagePanel === 'function') setManagePanel('pending');
      return true;
    }
    return false;
  }

  function executeNav(target) {
    if (typeof closeNonBlockingModals === 'function') closeNonBlockingModals();
    if (target === 'back') {
      const sum = el('summary-modal');
      if (sum && !sum.classList.contains('hidden')) {
        if (typeof closeSummary === 'function') closeSummary();
        return;
      }
      if (typeof switchView === 'function') switchView(typeof mainView !== 'undefined' ? mainView : 'today');
      return;
    }
    if (target === 'voicerelease') {
      if (typeof openVoiceRelease === 'function') openVoiceRelease();
      return;
    }
    if (target === 'manage-noresult') {
      if (typeof setManagePanel === 'function') setManagePanel('noresult');
      if (typeof switchView === 'function') switchView('manage');
      return;
    }
    if (target === 'manage-pending') {
      if (typeof setManagePanel === 'function') setManagePanel('pending');
      if (typeof switchView === 'function') switchView('manage');
      return;
    }
    if (typeof switchView === 'function') switchView(target);
  }

  function executeStatsQuery(metric) {
    const all = store.getAll();
    const active = all.filter((r) => !(typeof isDeferred === 'function' && isDeferred(r)) && !(typeof isRejected === 'function' && isRejected(r)));
    let msg = '';
    if (metric === 'no-result') {
      const n = active.filter((r) => store.statusOf(r) === 'no-result').length;
      msg = n === 0 ? 'Hiện không còn mẫu nào chưa có kết quả.' : ('Hiện còn ' + n + ' mẫu chưa có kết quả.');
    } else if (metric === 'pending-release') {
      const n = active.filter((r) => store.statusOf(r) === 'pending-release').length;
      msg = n === 0 ? 'Không có mẫu nào đang chờ phát hành.' : ('Có ' + n + ' mẫu đang chờ phát hành.');
    } else if (metric === 'overdue') {
      const ov = typeof overdueRecords === 'function' ? overdueRecords(Date.now()) : [];
      msg = ov.length === 0 ? 'Không có mẫu nào quá hạn chờ.' : ('Có ' + ov.length + ' mẫu đang quá hạn chờ.');
    } else if (metric === 'released-today') {
      const td = typeof todayKey === 'function' ? todayKey() : '';
      const n = active.filter((r) => store.statusOf(r) === 'released' && LabStore.localDayKey(new Date(r.createdAt)) === td).length;
      msg = 'Hôm nay đã phát hành ' + n + ' mẫu.';
    } else {
      const td = typeof todayKey === 'function' ? todayKey() : '';
      const n = active.filter((r) => LabStore.localDayKey(new Date(r.createdAt)) === td).length;
      msg = 'Hôm nay đã tiếp nhận ' + n + ' mẫu.';
    }
    setFeedback(msg, true);
    if (typeof toast === 'function') toast(msg);
    speakFeedback(msg);
  }

  function executeTrayLookup(sampleId) {
    if (typeof LabTrayCore === 'undefined' || typeof trays === 'undefined') {
      setFeedback('Chức năng khay chưa sẵn sàng.', false);
      return;
    }
    let hit = LabTrayCore.findSample(trays, sampleId);
    if (!hit && /^\d{4}$/.test(sampleId)) {
      const resolved = LabVoiceCore.resolveSampleForVoice(sampleId, '', store.getAll(), store.statusOf, { mode: 'lookup' });
      const candidates = resolved.record ? [resolved.record] : (resolved.records || []);
      for (let i = 0; i < candidates.length && !hit; i++) {
        hit = LabTrayCore.findSample(trays, candidates[i].testId);
      }
    }
    if (!hit) {
      const msg = 'Chưa thấy mẫu ' + sampleId + ' trong khay lưu mẫu nào.';
      setFeedback(msg, false);
      speakFeedback(msg);
      return;
    }
    const pos = LabTrayCore.posLabel(hit.tray, hit.index);
    const trayName = typeof trayDisplayName === 'function' ? trayDisplayName(hit.tray) : (hit.tray.label || hit.tray.code);
    const msg = 'Mẫu ' + hit.entry.sampleId + ' ở khay ' + trayName + ', ô ' + pos + '.';
    setFeedback(msg, true);
    if (typeof openTray === 'function') openTray(hit.tray.code, hit.index);
    speakFeedback(msg);
  }

  function executeParsedCommand(cmd) {
    if (!cmd) return;

    /* 1. Ngữ cảnh chọn mẫu trùng */
    if (cmd.intent === 'disambiguate_cancel') {
      disambiguateState = null;
      renderPickBox();
      closeSheet();
      return;
    }
    if (cmd.intent === 'disambiguate_pick' && disambiguateState) {
      chooseDisambiguatedRecord(disambiguateState.records[cmd.index]);
      return;
    }
    if (cmd.intent === 'disambiguate_pick_type' && disambiguateState) {
      const match = disambiguateState.records.find((r) => r.typeId === cmd.typeId);
      if (match) chooseDisambiguatedRecord(match);
      else speakFeedback('Không thấy loại ' + cmd.typeName + ', hãy nói số thứ tự.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    if (cmd.intent === 'disambiguate_unknown' && disambiguateState) {
      speakFeedback('Hãy nói số 1, số 2 hoặc Hủy.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }

    /* 2. Ngữ cảnh đếm ngược 3 giây */
    if (cmd.intent === 'countdown_abort') {
      clearCountdown();
      modeState = 'DRAFT_REVIEW';
      setFeedback('Đã dừng tự lưu — nói “Lưu”, “Sửa lại”, hoặc “Hủy”.', true);
      renderDraftBox();
      renderStatusUi();
      speakFeedback('Đã dừng tự lưu. Nói Lưu hoặc Sửa lại.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    if (cmd.intent === 'countdown_edit') {
      clearCountdown();
      if (draftState) draftState.results = {};
      modeState = 'DRAFT_REVIEW';
      setFeedback('Mời đọc lại kết quả.', true);
      renderDraftBox();
      renderStatusUi();
      speakFeedback('Mời đọc lại kết quả.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    if (cmd.intent === 'countdown_commit_now') {
      commitVoiceDraft();
      return;
    }

    /* 3. Ngữ cảnh bản nháp */
    if (cmd.intent === 'draft_save') {
      if (draftState && draftState.isMultiField && !draftState.reviewed) {
        presentMultiFieldSummary();
        return;
      }
      commitVoiceDraft();
      return;
    }
    if (cmd.intent === 'draft_mode_guided' && draftState && draftState.isMultiField) {
      draftState.entryMode = 'guided';
      draftState.reviewed = false;
      draftState.guidedIndex = 0;
      if (batchVoiceState.active) batchVoiceState.preferredMode = 'guided';
      promptGuidedField();
      return;
    }
    if (cmd.intent === 'draft_mode_free' && draftState && draftState.isMultiField) {
      draftState.entryMode = 'free';
      draftState.reviewed = false;
      if (batchVoiceState.active) batchVoiceState.preferredMode = 'free';
      setFeedback('Chế độ đọc tự do — đọc từng chỉ số hoặc nói “Xong”.', true);
      renderDraftBox();
      renderStatusUi();
      handsFreeDeadline = Date.now() + currentIdleMs();
      speakFeedback('Chế độ đọc tự do. Mời đọc chỉ số.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    if (cmd.intent === 'draft_finish_review' && draftState) {
      if (draftState.isMultiField) presentMultiFieldSummary();
      else presentDraftReadback();
      return;
    }
    if (cmd.intent === 'draft_field_prev' && draftState && draftState.isMultiField) {
      draftState.entryMode = 'guided';
      draftState.guidedIndex = Math.max(0, draftState.guidedIndex - 1);
      promptGuidedField();
      return;
    }
    if (cmd.intent === 'draft_field_skip' && draftState && draftState.isMultiField) {
      draftState.entryMode = 'guided';
      draftState.guidedIndex += 1;
      promptGuidedField();
      return;
    }
    if (cmd.intent === 'draft_cancel') {
      closeSheet();
      return;
    }
    if (cmd.intent === 'batch_stop') {
      closeSheet();
      if (typeof toast === 'function') toast('Đã dừng nhập lô bằng giọng nói');
      return;
    }
    if (cmd.intent === 'batch_skip' && batchVoiceState.active && draftState) {
      batchVoiceState.skippedUids.push(draftState.uid);
      clearCountdown();
      advanceBatchVoice();
      return;
    }
    if (cmd.intent === 'draft_reset' && draftState) {
      clearCountdown();
      draftState.results = {};
      draftState.note = '';
      draftState.urgent = false;
      draftState.reviewed = false;
      draftState.touchedKeys = [];
      draftState.lastTouchedKeys = [];
      draftState.explicitAllNegative = false;
      draftState.guidedIndex = 0;
      renderDraftBox();
      setFeedback('Đã xóa nháp — mời đọc lại kết quả.', true);
      if (draftState.isMultiField && draftState.entryMode === 'guided') promptGuidedField();
      else speakFeedback('Mời đọc lại kết quả.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
      return;
    }
    if (cmd.intent === 'draft_readback' && draftState) {
      if (draftState.isMultiField) presentMultiFieldSummary();
      else presentDraftReadback();
      return;
    }
    if (cmd.intent === 'draft_patch' && draftState) {
      applyDraftPatch(cmd.text);
      return;
    }

    /* 4. Voice Release 2 chiều */
    if (cmd.intent && cmd.intent.startsWith('vr_')) {
      executeVoiceReleaseCmd(cmd.intent);
      return;
    }

    /* 5. Hàng rào cấm cứng */
    if (cmd.intent === 'forbidden') {
      if (sheetOpen) setFeedback(cmd.message, false);
      if (typeof toast === 'function') toast(cmd.message);
      speakFeedback(cmd.message);
      return;
    }

    /* 6. Tiện ích */
    if (cmd.intent === 'stop_speech') {
      if (typeof stopSpeaking === 'function') stopSpeaking();
      renderStatusUi();
      return;
    }
    if (cmd.intent === 'toggle_dark') {
      if (typeof appearance !== 'undefined') {
        appearance.mode = cmd.dark ? 'dark' : 'light';
        if (typeof saveAppearance === 'function') saveAppearance();
        if (typeof applyAppearance === 'function') applyAppearance();
      }
      if (typeof toast === 'function') toast(cmd.dark ? 'Đã bật chế độ tối' : 'Đã tắt chế độ tối');
      return;
    }

    /* 7. Hỏi thống kê */
    if (cmd.intent === 'query_stats') {
      executeStatsQuery(cmd.metric);
      return;
    }

    /* 8. Tra cứu khay */
    if (cmd.intent === 'find_tray_sample') {
      executeTrayLookup(cmd.sampleId);
      return;
    }

    /* 9. Nhập kết quả theo lô & theo ID */
    if (cmd.intent === 'start_batch_voice') {
      startBatchVoiceFlow(cmd.typeId);
      return;
    }
    if (cmd.intent === 'start_voice_entry') {
      startEntryFlow(cmd.sampleId, cmd.typeId, cmd.inlineResultText);
      return;
    }

    /* 10. Lọc danh sách ở tab Lọc & Xuất */
    if (cmd.intent === 'filter_export') {
      if (typeof switchView === 'function') switchView('export');
      if (cmd.range && typeof applyExportDateRange === 'function') applyExportDateRange(cmd.range);
      if (cmd.typeId !== undefined && el('f-type')) el('f-type').value = cmd.typeId;
      if (cmd.status !== undefined && el('f-status')) el('f-status').value = cmd.status;
      if (typeof applyExport === 'function') applyExport();
      setFeedback('Đã áp dụng bộ lọc.', true);
      if (typeof toast === 'function') toast('Đã lọc danh sách');
      return;
    }

    /* 11. Tìm / mở mẫu */
    if (cmd.intent === 'search_sample' || cmd.intent === 'open_sample') {
      const res = LabVoiceCore.resolveSampleForVoice(cmd.sampleId, '', store.getAll(), store.statusOf, { mode: 'lookup' });
      if (cmd.intent === 'open_sample') {
        if (res.status === 'found') {
          closeSheet();
          openSampleRecord(res.record);
          return;
        }
        if (res.status === 'ambiguous') {
          disambiguateState = { mode: 'lookup', records: res.records, inlineResultText: '' };
          modeState = 'DISAMBIGUATE';
          openSheet();
          speakFeedback('Có ' + res.records.length + ' mẫu ' + cmd.sampleId + ', hãy nói số thứ tự để mở.', () => scheduleListenAfterTts(TTS_RESUME_GAP_MS));
          return;
        }
      }
      if (typeof switchView === 'function') switchView('today');
      if (el('search-bar')) el('search-bar').classList.remove('hidden');
      if (el('input-search')) el('input-search').value = cmd.sampleId;
      if (typeof renderToday === 'function') renderToday();
      if (res.status === 'not_found') {
        setFeedback('Không tìm thấy mẫu ' + cmd.sampleId, false);
        speakFeedback('Không tìm thấy mẫu ' + cmd.sampleId);
      } else {
        setFeedback('Đã tìm mã ' + cmd.sampleId, true);
      }
      return;
    }

    /* 12. Điều hướng */
    if (cmd.intent === 'nav') {
      executeNav(cmd.target);
      if (cmd.target !== 'voicerelease') closeSheet();
      return;
    }

    setFeedback('Chưa hiểu lệnh: “' + cmd.raw + '”', false);
    if (sheetOpen) renderStatusUi();
  }

  /* ---------------- Móc vòng đời từ app.js ---------------- */

  function onVoiceReleasePhase(phase) {
    if (phase === 'speaking' || phase === 'idle' || phase === 'done' || phase === 'stopped') {
      clearResumeTimer();
      if (phase !== 'waiting' && phase !== 'countdown' && sttListening && isInVoiceReleaseView()) {
        cancelStt(true);
      }
    }
    if ((phase === 'waiting' || phase === 'countdown') && isInVoiceReleaseView() && !voiceReleaseState.paused) {
      if (isEnabled() && (typeof appMeta === 'undefined' || appMeta.vrVoiceControl !== false) && !ttsSpeaking) {
        handsFreeDeadline = Date.now() + HANDS_FREE_IDLE_MS;
        consecutiveNoMatch = 0;
        scheduleListenAfterTts(TTS_RESUME_GAP_MS);
      }
    }
    renderStatusUi();
  }

  function onLockChange(locked) {
    if (locked) {
      closeSheet();
      if (typeof stopSpeaking === 'function' && activeSpeechKind === 'voice-cmd') stopSpeaking();
    }
    syncFabVisibility();
  }

  function onAppVisibilityChange(hidden) {
    if (hidden) {
      clearCountdown();
      cancelStt(true);
    } else {
      syncFabVisibility();
    }
  }

  function onViewChange(viewName) {
    if (viewName !== 'voicerelease' && sttListening && !sheetOpen && !dictationTarget) {
      cancelStt(true);
    }
    syncFabVisibility();
  }

  function dictateInto(inputEl, btnEl, field) {
    if (!isSupported()) {
      if (typeof toast === 'function') toast('Thiết bị chưa hỗ trợ nhập giọng nói');
      return false;
    }
    if ((sttListening || sttStarting) && dictationTarget && dictationTarget.inputEl === inputEl) {
      cancelStt(true);
      return true;
    }
    closeSheet();
    dictationTarget = { inputEl, btnEl, field: field || null };
    if (btnEl) btnEl.classList.add('listening');
    return startStt();
  }

  function handleMicTrigger() {
    if (!isEnabled() || isLocked()) return;
    if (ttsSpeaking) {
      activeTtsSeq += 1;
      if (typeof stopSpeaking === 'function') stopSpeaking();
      ttsSpeaking = false;
    }
    if (sttListening || sttStarting) {
      cancelStt(true);
      return;
    }
    if (!isInVoiceReleaseView() && !sheetOpen) {
      openSheet();
    }
    handsFreeDeadline = Date.now() + currentIdleMs();
    consecutiveNoMatch = 0;
    startStt();
  }

  function init() {
    if (initialized) {
      syncFabVisibility();
      return;
    }
    initialized = true;

    const fab = el('voice-fab');
    if (fab) fab.addEventListener('click', handleMicTrigger);
    if (el('btn-voice-close')) el('btn-voice-close').addEventListener('click', closeSheet);
    if (el('btn-voice-listen')) {
      el('btn-voice-listen').addEventListener('click', () => {
        if (ttsSpeaking) {
          activeTtsSeq += 1;
          if (typeof stopSpeaking === 'function') stopSpeaking();
          ttsSpeaking = false;
        }
        if (sttListening) cancelStt(true);
        else {
          handsFreeDeadline = Date.now() + HANDS_FREE_IDLE_MS;
          consecutiveNoMatch = 0;
          startStt();
        }
      });
    }
    if (el('btn-voice-stop-tts')) {
      el('btn-voice-stop-tts').addEventListener('click', () => {
        activeTtsSeq += 1;
        if (typeof stopSpeaking === 'function') stopSpeaking();
        ttsSpeaking = false;
        renderStatusUi();
      });
    }
    if (el('btn-voice-save')) el('btn-voice-save').addEventListener('click', commitVoiceDraft);
    if (el('btn-voice-cancel')) el('btn-voice-cancel').addEventListener('click', closeSheet);
    if (el('btn-voice-mode-free')) {
      el('btn-voice-mode-free').addEventListener('click', () => {
        if (!draftState || !draftState.isMultiField) return;
        clearCountdown();
        draftState.entryMode = 'free';
        draftState.reviewed = false;
        if (batchVoiceState.active) batchVoiceState.preferredMode = 'free';
        setFeedback('Chế độ đọc tự do — đọc từng chỉ số hoặc nói “Xong”.', true);
        renderDraftBox();
        renderStatusUi();
      });
    }
    if (el('btn-voice-mode-guided')) {
      el('btn-voice-mode-guided').addEventListener('click', () => {
        if (!draftState || !draftState.isMultiField) return;
        clearCountdown();
        draftState.entryMode = 'guided';
        draftState.reviewed = false;
        draftState.guidedIndex = 0;
        if (batchVoiceState.active) batchVoiceState.preferredMode = 'guided';
        promptGuidedField();
      });
    }
    if (el('btn-voice-review')) {
      el('btn-voice-review').addEventListener('click', () => {
        if (!draftState) return;
        if (draftState.isMultiField) presentMultiFieldSummary();
        else presentDraftReadback();
      });
    }
    if (el('btn-voice-retry')) {
      el('btn-voice-retry').addEventListener('click', () => {
        clearCountdown();
        if (draftState) {
          draftState.results = {};
          draftState.reviewed = false;
          draftState.touchedKeys = [];
          draftState.lastTouchedKeys = [];
          draftState.explicitAllNegative = false;
          draftState.guidedIndex = 0;
        }
        renderDraftBox();
        handsFreeDeadline = Date.now() + currentIdleMs();
        startStt();
      });
    }
    if (el('btn-voice-skip')) {
      el('btn-voice-skip').addEventListener('click', () => {
        if (batchVoiceState.active && draftState) {
          batchVoiceState.skippedUids.push(draftState.uid);
          clearCountdown();
          advanceBatchVoice();
        }
      });
    }

    syncFabVisibility();
  }

  return {
    init,
    isSupported,
    isEnabled,
    isActiveSession,
    dictateInto,
    handleMicTrigger,
    closeSheet,
    onTtsStart,
    onTtsEnd,
    onVoiceReleasePhase,
    onLockChange,
    onAppVisibilityChange,
    onViewChange,
    syncFabVisibility,
    _getState: () => ({
      modeState,
      sttListening,
      ttsSpeaking,
      sheetOpen,
      draftState,
      countdownActive: !!countdownTimer,
      disambiguateState,
      batchVoiceState,
    }),
  };
})();

if (typeof window !== 'undefined') {
  window.LabVoiceCtrl = LabVoiceCtrl;
}
