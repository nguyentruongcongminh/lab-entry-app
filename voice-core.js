'use strict';
/*
 * voice-core.js — v131: logic THUẦN (không chạm DOM) phân tích khẩu lệnh & kết quả
 * xét nghiệm tiếng Việt cho LabEntry.
 * Chạy được cả trên trình duyệt (window.LabVoiceCore) và trong Node (module.exports)
 * để kiểm thử tự động giống store.js / tray-core.js / sync-core.js.
 */
const LabVoiceCore = (() => {
  /* ---------------- Chuẩn hóa văn bản tiếng Việt ---------------- */

  function stripDiacritics(str) {
    return String(str == null ? '' : str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');
  }

  function normalizeText(str) {
    return stripDiacritics(str)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}+\-/<>≥≤=%.]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* Tách token giữ song song bản gốc (có dấu) và bản chuẩn hóa (không dấu),
     loại bỏ dấu phẩy/chấm/chấm phẩy ở biên từ (giữ dấu chấm thập phân 5.2). */
  function tokenizeDual(rawStr) {
    const cleaned = String(rawStr == null ? '' : rawStr)
      .replace(/[,;!?()[\]{}"]/g, ' ')
      .replace(/(\S)[.:]+(?=\s|$)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return [];
    return cleaned.split(' ').map((raw) => ({
      raw,
      lower: raw.toLowerCase(),
      norm: stripDiacritics(raw).toLowerCase(),
    }));
  }

  /* Map từ đọc chữ số tiếng Việt CÓ DẤU để không nhầm "nấm" (nấm) với "năm" (5),
     "tư" được chấp nhận nhưng không đổi trước "cộng/ngày/phút/giây/lần/đến". */
  const DIGIT_WORD_STRICT = Object.freeze({
    'không': '0', 'linh': '0', 'lẻ': '0',
    'một': '1', 'mốt': '1',
    'hai': '2',
    'ba': '3',
    'bốn': '4', 'tư': '4',
    'năm': '5', 'lăm': '5',
    'sáu': '6',
    'bảy': '7', 'bẩy': '7',
    'tám': '8',
    'chín': '9',
  });
  const DIGIT_WORD_UNACCENTED = Object.freeze({
    khong: '0', mot: '1', bon: '4', tam: '8', chin: '9',
  });
  const ID_PREFIX_NORM = new Set(['mau', 'id', 'ma', 'so', 'benh', 'nhan']);
  const UNIT_AFTER_NORM = new Set(['cong', 'ngay', 'phut', 'giay', 'tieng', 'lan', 'den', 'toi', 'quang', 'vi', 'truong', 'mau', 'phan', 'tram']);

  function readSpokenTwoDigitPair(tokens, idx) {
    if (idx >= tokens.length) return null;
    const t0 = tokens[idx];
    if (t0.lower === 'mười' && (idx + 1 >= tokens.length || !UNIT_AFTER_NORM.has(tokens[idx + 1].norm))) {
      if (idx + 1 < tokens.length && DIGIT_WORD_STRICT[tokens[idx + 1].lower] !== undefined) {
        return { digits: '1' + DIGIT_WORD_STRICT[tokens[idx + 1].lower], next: idx + 2 };
      }
      return { digits: '10', next: idx + 1 };
    }
    if (idx + 1 < tokens.length && tokens[idx + 1].lower === 'mươi') {
      const d0 = DIGIT_WORD_STRICT[t0.lower];
      if (d0 !== undefined && Number(d0) >= 2) {
        if (idx + 2 < tokens.length && DIGIT_WORD_STRICT[tokens[idx + 2].lower] !== undefined) {
          return { digits: d0 + DIGIT_WORD_STRICT[tokens[idx + 2].lower], next: idx + 3 };
        }
        return { digits: d0 + '0', next: idx + 2 };
      }
    }
    return null;
  }

  /* Chuyển chuỗi chữ số đọc rời hoặc ghép 2 chữ số (vd "bốn bảy ba tư", "bốn mươi bảy ba mươi tư",
     "4 7 3 4", "không tám một hai") thành dãy số liền khi đủ >= 4 chữ số HOẶC đứng ngay sau từ khóa ID.
     Không bao giờ làm hỏng "một cộng", "hai cộng", "ba cộng", "7 ngày", "5 đến 10". */
  function spokenDigitsToNumberString(str) {
    const tokens = tokenizeDual(str);
    if (!tokens.length) return '';

    const out = [];
    let i = 0;
    while (i < tokens.length) {
      const prevNorm = i > 0 ? tokens[i - 1].norm : '';
      const hasIdPrefix = ID_PREFIX_NORM.has(prevNorm);

      let j = i;
      let digitsBuf = '';
      let tokenCount = 0;
      let hasMultiDigitToken = false;
      while (j < tokens.length) {
        const tk = tokens[j];
        if (/^\d+$/.test(tk.raw)) {
          digitsBuf += tk.raw;
          if (tk.raw.length > 1) hasMultiDigitToken = true;
          tokenCount += 1;
          j += 1;
          continue;
        }
        const pair = readSpokenTwoDigitPair(tokens, j);
        if (pair && (tokenCount > 0 || hasIdPrefix || readSpokenTwoDigitPair(tokens, pair.next) || (pair.next < tokens.length && (/^\d+$/.test(tokens[pair.next].raw) || DIGIT_WORD_STRICT[tokens[pair.next].lower] !== undefined)))) {
          digitsBuf += pair.digits;
          hasMultiDigitToken = true;
          tokenCount += (pair.next - j);
          j = pair.next;
          continue;
        }
        const strictD = DIGIT_WORD_STRICT[tk.lower];
        const chinhAs9 = (tokenCount > 0 || hasIdPrefix) && tk.lower === 'chính' ? '9' : undefined;
        const unaccentedD = (tokenCount > 0 || hasIdPrefix) && tk.lower === tk.norm
          ? DIGIT_WORD_UNACCENTED[tk.lower]
          : undefined;
        const d = strictD !== undefined ? strictD : (chinhAs9 !== undefined ? chinhAs9 : unaccentedD);
        if (d !== undefined) {
          digitsBuf += d;
          tokenCount += 1;
          j += 1;
          continue;
        }
        break;
      }

      if (tokenCount > 0) {
        const nextNorm = j < tokens.length ? tokens[j].norm : '';
        const blockedByUnit = tokenCount === 1 && !hasMultiDigitToken && UNIT_AFTER_NORM.has(nextNorm);
        const blockedByRange = tokenCount >= 1 && (nextNorm === 'den' || nextNorm === 'toi') && !hasIdPrefix && digitsBuf.length < 4;
        const shouldCollapse = !blockedByUnit && !blockedByRange && (
          digitsBuf.length >= 4 ||
          (hasIdPrefix && digitsBuf.length >= 2 && !UNIT_AFTER_NORM.has(nextNorm))
        );
        if (shouldCollapse && (tokenCount > 1 || DIGIT_WORD_STRICT[tokens[i].lower] !== undefined || hasMultiDigitToken)) {
          out.push(digitsBuf);
          i = j;
          continue;
        }
      }

      out.push(tokens[i].raw);
      i += 1;
    }
    return out.join(' ');
  }

  function extractSampleIdQuery(str) {
    const collapsed = spokenDigitsToNumberString(str);
    if (!collapsed) return '';
    const norm = stripDiacritics(collapsed);

    /* 1. Mã dạng chữ + số như B24-0008458 / B24 0008458 / B240008458 / XN-001 */
    const docMatch = /\b([A-Za-z]\d{2})\s*[-\s.]?\s*(\d{5,9})\b/.exec(norm);
    if (docMatch) {
      return (docMatch[1] + '-' + docMatch[2]).toUpperCase();
    }
    const alphaHyphen = /\b([A-Za-z]{1,4})-(\d{2,8})\b/.exec(norm);
    if (alphaHyphen) {
      return (alphaHyphen[1] + '-' + alphaHyphen[2]).toUpperCase();
    }

    /* 2. Mã 10 số dạng YYMMDD-NNNN / YYMMDD.NNNN / YYMMDDNNNN */
    const dated10 = /\b(\d{6})\s*[-.\s]\s*(\d{4})\b/.exec(norm);
    if (dated10) {
      return dated10[1] + dated10[2];
    }

    /* 3. Dãy >= 4 chữ số (10 số, 4 số cuối...) */
    const numSeq = /\b(\d{4,14})\b/.exec(norm);
    if (numSeq) {
      return numSeq[1];
    }

    /* 4. Mã 4 số bị STT tách dấu chấm/gạch/phẩy như "47.34", "47-34", "47,34" (tổng đúng 4 chữ số) */
    const split4 = /\b(\d{2})[-.,](\d{2})\b/.exec(norm);
    if (split4) {
      return split4[1] + split4[2];
    }

    /* 5. Sau từ khóa mẫu/id/mã với chữ+số ngắn (vd "mẫu ab12") */
    const afterKw = /\b(?:mau|id|ma)\s+([A-Za-z]{1,3}\d{2,6})\b/i.exec(norm);
    if (afterKw) {
      return afterKw[1].toUpperCase();
    }
    return '';
  }

  /* ---------------- Từ điển loại xét nghiệm động ---------------- */

  const BUILTIN_TYPE_ALIASES = Object.freeze({
    'cao-tim-nam': ['cao tim nam', 'tim nam', 'cao nam'],
    'soi-muc-tau-dnt': ['soi nhuom muc tau dnt', 'soi nhuom muc tau', 'muc tau', 'dich nao tuy', 'nhuom muc tau', 'dnt'],
    'soi-tinh-the-dich': ['soi tinh the dich', 'tinh the dich', 'tinh the'],
    'soi-tuoi-huyet-trang': ['soi tuoi huyet trang', 'huyet trang', 'soi tuoi', 'ht'],
    'mau-an': ['mau an', 'tim mau an', 'xet nghiem mau an', 'fob'],
    sp: ['soi phan', 's p', 'sp'],
    'ksk-nuoc-tieu': ['ksk nuoc tieu', 'kham suc khoe nuoc tieu', 'nuoc tieu ksk', 'ksk nt', 'ong nuoc tieu', 'nuoc tieu'],
    'ksk-shmd': ['ksk mau ong sh md', 'ksk sh md', 'ksk shmd', 'sinh hoa mien dich', 'sh md', 'shmd', 'ksk sinh hoa'],
    'ksk-ctm': ['ksk ong ctm', 'ksk ctm', 'cong thuc mau', 'ctm', 'ksk huyet hoc'],
  });

  function hasPhraseBoundary(haystack, phrase) {
    if (!phrase) return false;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(?:^|\\s)' + escaped + '(?=\\s|$)');
    return re.test(haystack);
  }

  function findTestTypeMatch(text, testTypes) {
    const norm = normalizeText(text).replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
    if (!norm) return null;
    const list = Array.isArray(testTypes) ? testTypes : [];
    let best = null;

    list.forEach((t) => {
      if (!t || !t.id) return;
      const aliases = new Set();
      if (t.name) aliases.add(normalizeText(t.name).replace(/-/g, ' ').replace(/\s+/g, ' ').trim());
      aliases.add(normalizeText(String(t.id).replace(/-/g, ' ')));
      const extra = BUILTIN_TYPE_ALIASES[t.id];
      if (Array.isArray(extra)) extra.forEach((a) => aliases.add(a));

      aliases.forEach((alias) => {
        if (!alias || alias.length < 2) return;
        if (!hasPhraseBoundary(norm, alias)) return;
        const wordScore = alias.split(' ').length * 100 + alias.length;
        if (!best || wordScore > best.score) {
          best = { type: t, matchedPhrase: alias, score: wordScore };
        }
      });
    });

    return best;
  }

  function matchTestType(text, testTypes) {
    const hit = findTestTypeMatch(text, testTypes);
    return hit ? hit.type : null;
  }

  /* ---------------- Hàng rào cấm cứng (Allowlist enforcement) ---------------- */

  function detectForbiddenCommand(text, ctx) {
    const norm = normalizeText(text);
    if (!norm) return null;
    const c = ctx || {};

    /* Hẹn lại / Từ chối mẫu: chỉ cho phép mở trang xem ("mở mẫu hẹn lại", "mở mẫu từ chối"),
       mọi ý định thao tác hẹn lại / từ chối đều bị khóa cứng. */
    const isNavOpenOnly = /^(?:mo|xem|vao|chuyen sang|hien|tab|trang|danh sach)\s+(?:tab\s+|trang\s+|danh sach\s+)?(?:cac\s+)?(?:mau\s+)?(?:hen lai|tu choi)$/.test(norm)
      || /^(?:mau\s+)?(?:hen lai|tu choi)$/.test(norm);
    if (!isNavOpenOnly) {
      if (/\b(?:bo\s+)?hen\s+lai\b/.test(norm) || /\bhoan\s+mau\b/.test(norm)) {
        return {
          blocked: true,
          category: 'defer',
          message: 'Thao tác Hẹn lại mẫu bị khóa với giọng nói, vui lòng bấm tay.',
        };
      }
      if (/\b(?:bo\s+)?tu\s+choi\b/.test(norm)) {
        return {
          blocked: true,
          category: 'reject',
          message: 'Thao tác Từ chối mẫu bị khóa với giọng nói, vui lòng bấm tay.',
        };
      }
    }

    /* Danh mục xét nghiệm */
    if (/\b(?:tao|them|sua|chinh|cap nhat|doi|xoa|khoi phuc|reset|nhap)\s+(?:moi\s+)?(?:danh muc|loai xet nghiem|xet nghiem moi|truong ket qua|chi so)\b/.test(norm)
      || /\b(?:danh muc|loai)\s+xet nghiem\s+(?:moi|mac dinh)\b/.test(norm)
      || /\bquan ly\s+(?:danh muc|loai\s+xet\s+nghiem)\b/.test(norm)) {
      return {
        blocked: true,
        category: 'types',
        message: 'Thao tác quản lý Danh mục xét nghiệm bị khóa với giọng nói, vui lòng bấm tay.',
      };
    }

    /* In ấn, xuất PDF/CSV, tùy chỉnh bản in */
    if (/\b(?:in\s+(?:ket qua|phieu|ban giao|tem|danh sach|bao cao|tat ca)|xuat\s+(?:pdf|csv|excel|file)|tuy chinh\s+(?:ban\s+)?in|bo cuc\s+in|cai dat\s+in|cau hinh\s+in|bang\s+in|mau\s+in|kho\s+giay|in\s+an)\b/.test(norm)
      || norm === 'in') {
      return {
        blocked: true,
        category: 'print',
        message: 'Thao tác In ấn và Cấu hình in bị khóa với giọng nói, vui lòng bấm tay.',
      };
    }

    /* Xóa dữ liệu / hủy mẫu khay / hủy phát hành (ngoài màn hình Voice Release) */
    const isDeleteRecord = /\b(?:xoa\s+(?:mau|ban ghi|tat ca|da chon|khay|ktv|ky thuat vien|du lieu)|huy\s+mau\s+(?:trong\s+)?khay|rut\s+mau|don\s+khay|huy\s+phat\s+hanh)\b/.test(norm);
    const isDeleteResultOutsideDraft = !c.draftActive && /\bxoa\s+ket\s+qua\b/.test(norm);
    if (isDeleteRecord || isDeleteResultOutsideDraft) {
      return {
        blocked: true,
        category: 'delete',
        message: 'Thao tác Xóa hoặc Hủy phát hành bị khóa với giọng nói, vui lòng bấm tay.',
      };
    }

    /* Sửa kết quả đã nhập (chỉ được chỉnh khi đang ở bản nháp chưa lưu) */
    if (!c.draftActive && /\b(?:sua|chinh|cap nhat|thay doi)\s+(?:lai\s+)?(?:ket qua|chi so|mau)\b/.test(norm)) {
      return {
        blocked: true,
        category: 'edit_result',
        message: 'Không thể sửa kết quả đã nhập bằng giọng nói, vui lòng sửa tay trên form.',
      };
    }

    /* Quản trị hệ thống: PIN, khóa/mở khóa, KTV, chữ ký, sao lưu, phục hồi, LAN, chuyển đổi SP */
    if (/\b(?:ma\s+pin|doi\s+pin|dat\s+lai\s+pin|nhap\s+pin|mo\s+khoa|khoa\s+man\s+hinh|khoa\s+app|them\s+(?:ktv|ky thuat vien)|doi\s+(?:ktv|nguoi\s+truc)|chu\s+ky|sao\s+luu|phuc\s+hoi|gop\s+du\s+lieu|dong\s+bo\s+lan|may\s+chu\s+lan|chuyen\s+(?:doi\s+)?sp)\b/.test(norm)) {
      return {
        blocked: true,
        category: 'admin',
        message: 'Thao tác quản trị hệ thống bị khóa với giọng nói, vui lòng bấm tay.',
      };
    }

    return null;
  }

  /* ---------------- Chuẩn hóa & phân tích giá trị trường ---------------- */

  const VALUE_NUM_UNIT = Object.freeze({
    'không': 0, 'linh': 0, 'lẻ': 0,
    'một': 1, 'mốt': 1,
    'hai': 2,
    'ba': 3,
    'bốn': 4, 'tư': 4,
    'năm': 5, 'lăm': 5,
    'sáu': 6,
    'bảy': 7, 'bẩy': 7,
    'tám': 8,
    'chín': 9,
  });

  /* Đổi số đọc tiếng Việt trong cụm giá trị kết quả (vd "năm đến mười", "hai phẩy năm", "hai mươi lăm") */
  function spokenNumbersForValue(rawStr) {
    const tokens = tokenizeDual(rawStr);
    if (!tokens.length) return '';
    const out = [];
    let i = 0;

    function readNumberSpan(start) {
      const t0 = tokens[start];
      if (/^\d+(?:[.,]\d+)?$/.test(t0.raw)) {
        return { text: t0.raw.replace(',', '.'), next: start + 1 };
      }
      /* Hàng chục: "mười [lăm/một..chín]" hoặc "<2..9> mươi [mốt/tư/lăm..]" */
      if (t0.norm === 'muoi' && (t0.lower === 'mười' || t0.lower === 'muoi')) {
        let val = 10;
        let next = start + 1;
        if (next < tokens.length && VALUE_NUM_UNIT[tokens[next].lower] !== undefined) {
          val += VALUE_NUM_UNIT[tokens[next].lower];
          next += 1;
        }
        return { text: String(val), next };
      }
      const d0 = VALUE_NUM_UNIT[t0.lower];
      if (d0 !== undefined) {
        if (start + 1 < tokens.length && tokens[start + 1].norm === 'muoi' && tokens[start + 1].lower === 'mươi' && d0 >= 2) {
          let val = d0 * 10;
          let next = start + 2;
          if (next < tokens.length && VALUE_NUM_UNIT[tokens[next].lower] !== undefined) {
            val += VALUE_NUM_UNIT[tokens[next].lower];
            next += 1;
          }
          return { text: String(val), next };
        }
        /* Dạng rút gọn "hai lăm", "ba tư" sau hàng chục hoặc đứng đôi? Chỉ xử lý "hai mốt/tư/lăm" nếu liền lăm/mốt */
        if (start + 1 < tokens.length && (tokens[start + 1].lower === 'lăm' || tokens[start + 1].lower === 'mốt') && d0 >= 2) {
          return { text: String(d0 * 10 + VALUE_NUM_UNIT[tokens[start + 1].lower]), next: start + 2 };
        }
        return { text: String(d0), next: start + 1 };
      }
      return null;
    }

    while (i < tokens.length) {
      const span = readNumberSpan(i);
      if (span) {
        let numStr = span.text;
        let j = span.next;
        /* Số thập phân: "<số> phẩy/chấm <số>" */
        if (j + 1 < tokens.length && (tokens[j].norm === 'phay' || tokens[j].norm === 'cham')) {
          const frac = readNumberSpan(j + 1);
          if (frac) {
            numStr += '.' + frac.text;
            j = frac.next;
          }
        }
        out.push(numStr);
        i = j;
        continue;
      }
      out.push(tokens[i].raw);
      i += 1;
    }
    return out.join(' ');
  }

  function normalizeMedicalSttTypos(str) {
    return String(str == null ? '' : str)
      .replace(/(^|[\s,;:.!?()])(?:âm|am|ấm|an)\s*(?:tín|tin|tiếng|tieng|tính|tinh)(?=$|[\s,;:.!?()])/gi, '$1âm tính')
      .replace(/(^|[\s,;:.!?()])(?:dương|duong|giương)\s*(?:tín|tin|tiếng|tieng|tính|tinh|tỉnh)(?=$|[\s,;:.!?()])/gi, '$1dương tính')
      .replace(/(^|[\s,;:.!?()])(1|2|3|một|hai|ba|mot)\s*công(?=$|[\s,;:.!?()])/gi, '$1$2 cộng');
  }

  function parsePlusLevel(normPhrase) {
    if (/\b(?:3|ba)\s*cong\b|(?:^|[\s(,])(?:3|ba)\s*\+(?=$|[\s),.;])|\(\s*\+\+\+\s*\)|(?:^|\s)\+\+\+(?=\s|$)/.test(normPhrase)) return '(+++)';
    if (/\b(?:2|hai)\s*cong\b|(?:^|[\s(,])(?:2|hai)\s*\+(?=$|[\s),.;])|\(\s*\+\+\s*\)|(?:^|\s)\+\+(?=\s|$)/.test(normPhrase)) return '(++)';
    if (/\b(?:1|mot)\s*cong\b|(?:^|[\s(,])(?:1|mot)\s*\+(?=$|[\s),.;])|\(\s*\+\s*\)|(?:^|\s)\+(?=\s|$)/.test(normPhrase)) return '(+)';
    return '';
  }

  function parseFieldValue(rawPhrase, field) {
    const raw = normalizeMedicalSttTypos(String(rawPhrase == null ? '' : rawPhrase).trim());
    const norm = normalizeText(raw);
    if (!norm) return { ok: false, error: 'Chưa nghe rõ giá trị cho ' + (field ? field.label : 'trường') };

    const kind = field && field.type ? field.type : 'text';

    if (kind === 'tick') {
      if (/\b(?:bo tick|bo danh dau|bo chon|chua co|xoa|huy)\b/.test(norm)) {
        return { ok: true, value: '' };
      }
      if (/\b(?:da co ket qua|da co kq|co ket qua|co kq|da xong|xong|hoan thanh|tick|danh dau|dat|co)\b/.test(norm)) {
        return { ok: true, value: 'Đã có KQ' };
      }
      return { ok: false, error: 'Loại KSK chỉ nhận "Đã có kết quả" hoặc "Bỏ tick"' };
    }

    if (kind === 'chips') {
      if (/^(?:am tinh|am|khong co|khong|binh thuong|bo chon|xoa|\(-\)|-)$/.test(norm) || /\bam\s+tinh\b/.test(norm)) {
        return { ok: true, value: '' };
      }
      let lvl = parsePlusLevel(norm);
      if (!lvl && /\bduong\s+tinh\b/.test(norm)) lvl = '(+)';
      if (!lvl) {
        return { ok: false, error: (field ? field.label : 'Trường') + ' cần mức (+), (++), (+++) hoặc âm tính' };
      }
      const allowed = Array.isArray(field.levels) ? field.levels : ['(+)', '(++)', '(+++)'];
      if (!allowed.includes(lvl)) {
        return {
          ok: false,
          error: (field ? field.label : 'Trường') + ' chỉ hỗ trợ mức ' + allowed.join(', '),
        };
      }
      return { ok: true, value: lvl };
    }

    /* Kiểu text tự do */
    if (/^(?:bo trong|xoa|de trong)$/.test(norm)) {
      return { ok: true, value: '' };
    }
    if (/^(?:am tinh|am)$/.test(norm) || norm === '(-)') {
      return { ok: true, value: 'Âm tính' };
    }
    if (/\bduong\s+tinh\s+yeu\b|\(\s*\+\/-\s*\)/.test(norm)) {
      return { ok: true, value: '(+/-)' };
    }
    if (/^duong\s+tinh$/.test(norm)) {
      return { ok: true, value: 'Dương tính' };
    }
    if (/^binh\s+thuong$/.test(norm)) {
      return { ok: true, value: 'Bình thường' };
    }

    /* Chuyển đổi số + ký hiệu kỹ thuật trong kết quả chữ */
    let formatted = spokenNumbersForValue(raw)
      .replace(/(\d+(?:[.,]\d+)?)\s+(?:đến|den|tới|toi)\s+(\d+(?:[.,]\d+)?)/gi, '$1-$2')
      .replace(/\s*\/\s*(?:qt|quang\s*trường|quang\s*truong)\b/gi, '/QT')
      .replace(/\b(?:trên|tren)\s+(?:quang\s*trường|quang\s*truong)\b/gi, '/QT')
      .replace(/\b(?:quang\s*trường|quang\s*truong)\b/gi, '/QT')
      .replace(/\s*\/\s*(?:vt|vi\s*trường|vi\s*truong)\b/gi, '/VT')
      .replace(/\b(?:trên|tren)\s+(?:vi\s*trường|vi\s*truong)\b/gi, '/VT')
      .replace(/\b(?:vi\s*trường|vi\s*truong)\b/gi, '/VT')
      .replace(/\blớn\s+hơn\s+hoặc\s+bằng\b/gi, '>=')
      .replace(/\bnhỏ\s+hơn\s+hoặc\s+bằng\b/gi, '<=')
      .replace(/\blớn\s+hơn\b/gi, '>')
      .replace(/\bnhỏ\s+hơn\b/gi, '<')
      .replace(/\s+phần\s+trăm\b/gi, '%')
      .replace(/\(\s*\+\+\+\s*\)|\b3\s*cộng\b/gi, '(+++)')
      .replace(/\(\s*\+\+\s*\)|\b2\s*cộng\b/gi, '(++)')
      .replace(/\(\s*\+\s*\)|\b1\s*cộng\b/gi, '(+)')
      .replace(/\bâm\s+tính\b/gi, 'Âm tính')
      .replace(/\bdương\s+tính\b/gi, 'Dương tính')
      .replace(/\s+\/QT\b/g, '/QT')
      .replace(/\s+\/VT\b/g, '/VT')
      .replace(/\s+%/g, '%')
      .replace(/\s*([<>]=?)\s*/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    /* Viết hoa chữ cái đầu nếu bắt đầu bằng chữ thường */
    if (/^[a-zàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/.test(formatted)) {
      formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1);
    }
    return { ok: true, value: formatted };
  }

  /* ---------------- Từ điển trường + đánh số 1..N + sửa lỗi STT & khớp mờ ---------------- */

  const FIELD_STT_ALIASES = Object.freeze({
    nam: ['nam', 'soi nam', 'vi nam', 'nam men'],
    tapTrung: ['tap trung', 'tap khuan', 'tap trung am dao', 'tap trung khuan'],
    trichomonas: ['trichomonas', 'tri co mo nat', 'tri co', 'chi co', 'trung roi', 'tri co mo nas', 'trich'],
    bachCau: ['bach cau', 'bc', 'bach cau da nhan'],
    teBao: ['te bao', 'tb', 'te bao bieu mo'],
    hongCau: ['hong cau', 'hc'],
    clueCell: ['clue cell', 'co lu seo', 'lu seo', 'cluseo', 'te bao clue', 'clu seo', 'co lu cell'],
    lactobacilli: ['lactobacilli', 'lac to ba xi li', 'lac to ba ci li', 'lac to', 'lacto', 'lac to bac', 'truc khuan do'],
    kySinhTrung: ['ky sinh trung', 'kst', 'ki sinh trung'],
    khac: ['khac', 'chi so khac', 'ghi chu khac'],
    ketQua: ['ket qua', 'kq'],
  });
  const INDEX_WORD_LIST = ['mot', 'hai', 'ba', 'bon', 'nam', 'sau', 'bay', 'tam', 'chin', 'muoi'];
  const FUZZY_SKIP_NORMS = new Set(['am', 'tinh', 'duong', 'cong', 'khong', 'co', 'va', 'la', 'muc', 'so', 'truong', 'chi', 'xoa', 'bo', 'sua', 'doi', 'them', 'ghi', 'chu', 'khan', 'huy', 'xong', 'qua', 'tiep', 'den', 'toi', 'tren', 'quang', 'vi', 'mau', 'binh', 'thuong']);

  function phoneticFold(str) {
    return normalizeText(str)
      .replace(/\btr/g, 'ch')
      .replace(/\bgi|\br/g, 'd')
      .replace(/\bx/g, 's')
      .replace(/k/g, 'c')
      .replace(/y/g, 'i')
      .replace(/\s+/g, '');
  }

  function editDistance(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (!m) return n;
    if (!n) return m;
    const prev = new Array(n + 1);
    const cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      for (let j = 0; j <= n; j++) prev[j] = cur[j];
    }
    return prev[n];
  }

  function buildFieldDictionary(testType) {
    const fields = testType && Array.isArray(testType.fields) ? testType.fields : [];
    const entries = [];
    const isMulti = fields.length >= 2;
    /* Tạo chữ viết tắt tự động nếu duy nhất cho các loại tự tạo */
    const abbrCount = new Map();
    const fieldAbbr = fields.map((f) => {
      const words = normalizeText(f.label || '').split(' ').filter(Boolean);
      if (words.length < 2) return '';
      const ab = words.map((w) => w[0]).join('');
      abbrCount.set(ab, (abbrCount.get(ab) || 0) + 1);
      return ab;
    });

    fields.forEach((f, idx) => {
      const aliases = new Set();
      if (f.label) aliases.add(normalizeText(f.label));
      aliases.add(normalizeText(String(f.key).replace(/([A-Z])/g, ' $1')));
      const extra = FIELD_STT_ALIASES[f.key];
      if (Array.isArray(extra)) extra.forEach((a) => aliases.add(a));
      if (fieldAbbr[idx] && abbrCount.get(fieldAbbr[idx]) === 1 && fieldAbbr[idx].length >= 2) {
        aliases.add(fieldAbbr[idx]);
      }
      if (isMulti) {
        const n = idx + 1;
        ['muc', 'so', 'truong', 'chi so'].forEach((pfx) => {
          aliases.add(pfx + ' ' + n);
          if (n <= INDEX_WORD_LIST.length) aliases.add(pfx + ' ' + INDEX_WORD_LIST[n - 1]);
        });
      }
      aliases.forEach((alias) => {
        if (alias) {
          entries.push({
            kind: 'field',
            field: f,
            phrase: alias,
            words: alias.split(' '),
            folded: phoneticFold(alias),
            allowFuzzy: !/^(?:muc|so|truong|chi so)\s/.test(alias) && alias.replace(/\s+/g, '').length >= 5,
          });
        }
      });
    });

    /* Các marker đặc biệt của bản nháp */
    ['ghi chu', 'luu y'].forEach((p) => entries.push({ kind: 'note', phrase: p, words: p.split(' '), allowFuzzy: false }));
    ['mau khan', 'danh dau khan', 'khan cap', 'khan', 'stat'].forEach((p) => entries.push({ kind: 'urgent_on', phrase: p, words: p.split(' '), allowFuzzy: false }));
    ['bo khan', 'khong khan', 'tat khan'].forEach((p) => entries.push({ kind: 'urgent_off', phrase: p, words: p.split(' '), allowFuzzy: false }));

    /* Sắp xếp dài nhất trước để ưu tiên cụm nhiều từ */
    entries.sort((a, b) => (b.words.length - a.words.length) || (b.phrase.length - a.phrase.length));
    return entries;
  }

  function findTokensMarkers(tokens, entries) {
    const hits = [];
    const used = new Array(tokens.length).fill(false);

    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      let matched = null;
      /* 1. Khớp chính xác dài nhất trước */
      for (let e = 0; e < entries.length; e++) {
        const entry = entries[e];
        const wLen = entry.words.length;
        if (i + wLen > tokens.length) continue;
        let ok = true;
        for (let k = 0; k < wLen; k++) {
          if (used[i + k] || tokens[i + k].norm !== entry.words[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          /* Phân biệt "nấm" (field nấm) vs "năm" (số 5) */
          if (entry.kind === 'field' && entry.field.key === 'nam' && tokens[i].lower === 'năm') {
            continue;
          }
          matched = { entry, start: i, end: i + wLen, fuzzy: false };
          break;
        }
      }
      /* 2. Khớp mờ ngữ âm giới hạn trong đúng danh mục hiện tại */
      if (!matched && !FUZZY_SKIP_NORMS.has(tokens[i].norm) && !/^\d/.test(tokens[i].raw)) {
        let bestDist = 99;
        for (let e = 0; e < entries.length; e++) {
          const entry = entries[e];
          if (!entry.allowFuzzy || entry.kind !== 'field') continue;
          const wLen = entry.words.length;
          if (i + wLen > tokens.length) continue;
          let skip = false;
          const spanWords = [];
          for (let k = 0; k < wLen; k++) {
            if (used[i + k] || /^\d/.test(tokens[i + k].raw) || (k > 0 && FUZZY_SKIP_NORMS.has(tokens[i + k].norm))) {
              skip = true;
              break;
            }
            spanWords.push(tokens[i + k].norm);
          }
          const spanNorm = spanWords.join(' ');
          if (skip || spanWords.join('').length < 4) continue;
          const foldSpan = phoneticFold(spanNorm);
          const dist = editDistance(foldSpan, entry.folded);
          const maxDist = entry.folded.length >= 7 ? 2 : 1;
          if (dist <= maxDist && dist < bestDist) {
            bestDist = dist;
            matched = { entry, start: i, end: i + wLen, fuzzy: true };
          }
        }
      }
      if (matched) {
        hits.push(matched);
        for (let k = matched.start; k < matched.end; k++) used[k] = true;
        i = matched.end - 1;
      }
    }
    return hits;
  }

  const FILLER_START_WORDS = new Set(['la', 'co', 'muc', 'thanh', 'bang', 'sang', 'len', 'xuong', 'chuyen']);

  function trimLeadConnectors(sliceTokens) {
    let idx = 0;
    while (idx < sliceTokens.length && FILLER_START_WORDS.has(sliceTokens[idx].norm)) {
      idx += 1;
    }
    return sliceTokens.slice(idx).map((t) => t.raw).join(' ').trim();
  }

  function isMultiFieldTestType(testType) {
    return !!(testType && Array.isArray(testType.fields) && testType.fields.length >= 2);
  }

  /* v133: hỗ trợ nhập kết quả bằng giọng nói cho cả danh mục 1 trường lẫn nhiều trường */
  function isVoiceResultEntrySupported(testType) {
    return !!(testType && Array.isArray(testType.fields) && testType.fields.length >= 1);
  }

  function findNegativeQuick(testType) {
    if (!testType || !Array.isArray(testType.quick)) return null;
    return testType.quick.find((q) => q && q.values && normalizeText(q.label) === 'am tinh') || null;
  }

  /* Phân tích chuỗi kết quả vào bản nháp (hỗ trợ cả 1 trường & nhiều trường, Partial Commit,
     nút nhanh `quick`, và câu ngoại lệ "Tất cả âm tính trừ ..."). */
  function parseResultPayload(text, testType, baseDraft) {
    if (!testType) return { ok: false, errors: ['Chưa xác định loại xét nghiệm'], message: 'Chưa xác định loại xét nghiệm.' };
    const base = baseDraft || {};
    const nextResults = Object.assign({}, base.results || {});
    let nextNote = typeof base.note === 'string' ? base.note : '';
    let nextUrgent = base.urgent === true;
    let explicitAllNegative = false;

    const raw = normalizeMedicalSttTypos(String(text == null ? '' : text).trim());
    const norm = normalizeText(raw);
    if (!norm) {
      return { ok: false, errors: ['Chưa nghe thấy kết quả'], message: 'Chưa nghe thấy kết quả.' };
    }

    const fields = Array.isArray(testType.fields) ? testType.fields : [];
    const entries = buildFieldDictionary(testType);
    const errors = [];
    const touchedFields = [];

    /* 1. Lệnh xóa ghi chú / sửa cờ khẩn */
    if (/^(?:xoa|bo)\s+ghi\s+chu$/.test(norm)) {
      return { ok: true, results: nextResults, note: '', urgent: nextUrgent, touchedFields: ['note'], explicitAllNegative: false };
    }
    if (/^(?:them|dat|sua)\s+ghi\s+chu\b/.test(norm)) {
      const idx = raw.search(/ghi\s*chú/i);
      const val = idx >= 0 ? raw.slice(idx).replace(/^ghi\s*chú[:\s]*/i, '').trim() : '';
      return { ok: true, results: nextResults, note: val, urgent: nextUrgent, touchedFields: ['note'], explicitAllNegative: false };
    }
    if (/^(?:danh dau\s+)?(?:mau\s+)?khan(?:\s+cap)?$|^stat$/.test(norm)) {
      return { ok: true, results: nextResults, note: nextNote, urgent: true, touchedFields: ['urgent'], explicitAllNegative: false };
    }
    if (/^(?:bo|tat|khong)\s+khan$/.test(norm)) {
      return { ok: true, results: nextResults, note: nextNote, urgent: false, touchedFields: ['urgent'], explicitAllNegative: false };
    }

    /* 2. Câu ngoại lệ: "tất cả âm tính trừ ..." / "âm tính hết chỉ có ..." */
    let workRaw = raw;
    const excMatch = /^(?:tat ca(?:\s+deu)?\s+am tinh|am tinh het|cac chi so khac am tinh)\s*(?:,|;|\btru\b|\bchi co\b|\bnhung\b)\s*(.+)$/.exec(norm);
    const negQuick = findNegativeQuick(testType);
    if (excMatch && excMatch[1]) {
      if (negQuick) {
        fields.forEach((f) => { nextResults[f.key] = ''; });
        Object.keys(negQuick.values).forEach((k) => { nextResults[k] = negQuick.values[k]; });
      } else {
        fields.forEach((f) => {
          if (f.type === 'chips') nextResults[f.key] = '';
        });
      }
      /* Tách phần sau từ khóa ngoại lệ trong chuỗi gốc để giữ dấu tiếng Việt */
      const rawExc = raw.replace(/^.*?(?:\btrừ\b|\bchỉ\s+có\b|\bnhưng\b|[,;])\s*/i, '').trim();
      if (rawExc) workRaw = rawExc;
    } else if (/^(?:tat ca\s+(?:deu\s+)?)?am\s+tinh(?:\s+het)?$/.test(norm) || norm === 'am') {
      /* 3. Câu tổng quát "Âm tính" / "Tất cả âm tính" */
      if (negQuick) {
        fields.forEach((f) => { nextResults[f.key] = ''; });
        Object.keys(negQuick.values).forEach((k) => { nextResults[k] = negQuick.values[k]; });
        explicitAllNegative = true;
        return {
          ok: true,
          results: nextResults,
          note: nextNote,
          urgent: nextUrgent,
          touchedFields: fields.map((f) => f.key),
          explicitAllNegative,
        };
      }
      if (fields.length === 1 && fields[0].type === 'tick') {
        return {
          ok: false,
          errors: ['Loại KSK không dùng "Âm tính"'],
          message: 'Loại KSK chỉ xác nhận Đã có kết quả — hãy nói "Đã có kết quả".',
        };
      }
      if (fields.length === 1 && fields[0].type === 'text') {
        nextResults[fields[0].key] = 'Âm tính';
        return { ok: true, results: nextResults, note: nextNote, urgent: nextUrgent, touchedFields: [fields[0].key], explicitAllNegative: true };
      }
      return {
        ok: false,
        needFieldPrompt: true,
        errors: ['Loại xét nghiệm nhiều chỉ số không có mẫu nhanh Âm tính'],
        message: 'Loại này chưa có mẫu nhanh Âm tính — hãy đọc rõ tên/số chỉ số và kết quả, hoặc chuyển sang Hỏi từng trường.',
      };
    }

    /* 4. Tách đoạn theo dấu phẩy/chấm phẩy và marker */
    const clauses = workRaw.split(/[;]+|\s*,\s*(?!\d)/).map((s) => s.trim()).filter(Boolean);
    let anyRecognized = !!excMatch;

    const applySliceAction = (kind, field, phrase, isDeleteVerb) => {
      if (kind === 'urgent_on') { nextUrgent = true; anyRecognized = true; touchedFields.push('urgent'); return; }
      if (kind === 'urgent_off') { nextUrgent = false; anyRecognized = true; touchedFields.push('urgent'); return; }
      if (kind === 'note') {
        nextNote = phrase ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : '';
        anyRecognized = true;
        touchedFields.push('note');
        return;
      }
      if (kind === 'field' && field) {
        if (isDeleteVerb && !phrase) {
          nextResults[field.key] = '';
          anyRecognized = true;
          touchedFields.push(field.key);
          return;
        }
        const parsed = parseFieldValue(phrase, field);
        if (!parsed.ok) {
          errors.push(parsed.error);
        } else {
          nextResults[field.key] = parsed.value;
          anyRecognized = true;
          touchedFields.push(field.key);
        }
      }
    };

    clauses.forEach((clause) => {
      const tokens = tokenizeDual(clause);
      if (!tokens.length) return;
      const hits = findTokensMarkers(tokens, entries);

      if (!hits.length) {
        if (fields.length === 1) {
          const parsed = parseFieldValue(clause, fields[0]);
          if (parsed.ok) {
            nextResults[fields[0].key] = parsed.value;
            anyRecognized = true;
            touchedFields.push(fields[0].key);
          } else {
            errors.push(parsed.error);
          }
        } else {
          errors.push('Không rõ chỉ số cho "' + clause + '"');
        }
        return;
      }

      if (fields.length === 1 && hits[0].start > 0 && hits[0].entry.kind !== 'field') {
        const preTokens = tokens.slice(0, hits[0].start);
        while (preTokens.length > 0 && ['xoa', 'bo', 'doi', 'sua', 'chinh', 'them', 'va', 'roi'].includes(preTokens[preTokens.length - 1].norm)) {
          preTokens.pop();
        }
        const prePhrase = trimLeadConnectors(preTokens);
        if (prePhrase && !/^(?:xoa|bo|them|dat|sua|chinh|doi|tat|huy|danh dau|khong)$/.test(normalizeText(prePhrase))) {
          applySliceAction('field', fields[0], prePhrase, false);
        }
      }

      for (let h = 0; h < hits.length; h++) {
        const cur = hits[h];
        const nextStart = h + 1 < hits.length ? hits[h + 1].start : tokens.length;
        const beforeVerb = cur.start > 0 ? tokens[cur.start - 1].norm : '';
        const isDeleteVerb = beforeVerb === 'xoa' || beforeVerb === 'bo';
        const valTokens = tokens.slice(cur.end, nextStart);
        if (h + 1 < hits.length) {
          while (valTokens.length > 0 && ['xoa', 'bo', 'doi', 'sua', 'chinh', 'them', 'va', 'roi'].includes(valTokens[valTokens.length - 1].norm)) {
            valTokens.pop();
          }
        }
        const phrase = trimLeadConnectors(valTokens);
        applySliceAction(cur.entry.kind, cur.entry.field, phrase, isDeleteVerb);
      }
    });

    if (!anyRecognized) {
      return { ok: false, errors: errors.length ? errors : ['Không nhận diện được chỉ số nào'], message: errors[0] || 'Chưa nhận diện được chỉ số kết quả nào.' };
    }
    if (errors.length) {
      /* Partial Commit: giữ nguyên các chỉ số đã nhận đúng, báo cảnh báo rõ phần lỗi */
      return {
        ok: true,
        partial: true,
        warnings: errors,
        message: errors[0],
        results: nextResults,
        note: nextNote,
        urgent: nextUrgent,
        touchedFields,
        explicitAllNegative: false,
      };
    }

    return { ok: true, results: nextResults, note: nextNote, urgent: nextUrgent, touchedFields, explicitAllNegative };
  }

  /* Quy tắc A4 (v133):
     - Loại 1 trường: âm tính thuần sạch (không ghi chú, không khẩn, không tick).
     - Loại >= 2 trường: CHỈ tự lưu 3s khi người dùng nói rõ "Tất cả âm tính"
       (explicitAllNegative === true) VÀ loại có nút nhanh 'Âm tính' (vd SP)
       VÀ toàn bộ giá trị khớp đúng mẫu âm tính đó, không ghi chú, không khẩn. */
  function isPureNegativeDraft(draft, testType) {
    if (!draft || !testType) return false;
    if (!isVoiceResultEntrySupported(testType)) return false;
    if (draft.note && String(draft.note).trim() !== '') return false;
    if (draft.urgent === true) return false;

    const fields = Array.isArray(testType.fields) ? testType.fields : [];
    if (!fields.length) return false;
    if (fields.some((f) => f.type === 'tick')) return false;

    const res = draft.results || {};
    if (isMultiFieldTestType(testType)) {
      if (draft.explicitAllNegative !== true) return false;
      const negQuick = findNegativeQuick(testType);
      if (!negQuick) return false;
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const cur = String(res[f.key] == null ? '' : res[f.key]).trim();
        const expected = String(negQuick.values[f.key] == null ? '' : negQuick.values[f.key]).trim();
        if (cur !== expected) return false;
      }
      return true;
    }

    let hasPositiveText = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const raw = String(res[f.key] == null ? '' : res[f.key]).trim();
      if (f.type === 'chips') {
        if (raw && raw !== '(-)') return false;
      } else {
        if (!raw || raw === '(-)') continue;
        if (/^âm\s*tính$/i.test(raw)) {
          hasPositiveText = true;
          continue;
        }
        return false;
      }
    }
    return hasPositiveText;
  }

  function stripCommandPoliteness(normStr) {
    return String(normStr || '')
      .replace(/^(?:hay|vui long|lam on|giup|cho|ok|oke)\s+/g, '')
      .replace(/\s+(?:di|nhe|nha|a|gium|giup|luon|mau nay|nay)$/g, '')
      .trim();
  }

  /* Phân tích câu nói trong chế độ Hỏi từng trường (Guided Step-by-Step) */
  function parseGuidedFieldUtterance(rawText, field, testType, baseDraft) {
    const raw = normalizeMedicalSttTypos(String(rawText == null ? '' : rawText).trim());
    const norm = stripCommandPoliteness(normalizeText(raw));
    if (!norm) return { kind: 'empty', message: 'Chưa nghe rõ giá trị.' };

    if (/^(?:xong|het roi|kiem tra|chot|con lai am tinh|cac chi so khac am tinh|doc tong)$/.test(norm)) {
      return { kind: 'guided_finish', raw };
    }
    if (/^(?:quay lai|truong truoc|lui lai|truoc do)$/.test(norm)) {
      return { kind: 'guided_prev', raw };
    }
    if (/^(?:qua|tiep|bo qua|de trong|khong co ghi nhan)$/.test(norm)) {
      return { kind: 'guided_skip', raw };
    }
    if (/^(?:doc tu do|tu do|chuyen tu do)$/.test(norm)) {
      return { kind: 'guided_mode_free', raw };
    }
    if (/^(?:huy|huy bo|dong|thoat)$/.test(norm)) {
      return { kind: 'draft_cancel', raw };
    }
    if (/^(?:luu|xac nhan|dong y|luu lai|luu ket qua)$/.test(norm)) {
      return { kind: 'draft_save', raw };
    }

    /* Cho phép gọi đích danh/số 1 trường khác khi đang hỏi (vd "sửa nấm 1 cộng") */
    const entries = buildFieldDictionary(testType);
    const tokens = tokenizeDual(raw);
    const hits = findTokensMarkers(tokens, entries);
    if (hits.length > 0 && (hits[0].entry.kind !== 'field' || (field && hits[0].entry.field.key !== field.key) || /^(?:sua|doi|chinh|xoa|bo)\b/.test(norm))) {
      const parsed = parseResultPayload(raw, testType, baseDraft);
      if (parsed.ok) return { kind: 'patch_other', parsed };
    }

    /* Ngược lại áp trực tiếp vào trường đang hỏi */
    if (!field) return { kind: 'error', message: 'Không xác định được trường đang hỏi.' };
    if (field.type === 'text' && /^(?:am|am tinh|khong co|khong|binh thuong)$/.test(norm)) {
      const val = /^(?:khong co|khong)$/.test(norm) ? '' : (/^binh thuong$/.test(norm) ? 'Bình thường' : 'Âm tính');
      return { kind: 'set_current', fieldKey: field.key, value: val };
    }
    const pv = parseFieldValue(raw, field);
    if (!pv.ok) return { kind: 'error', message: pv.error };
    return { kind: 'set_current', fieldKey: field.key, value: pv.value };
  }

  /* Fast Partial Barge-in: chỉ kích hoạt các lệnh DỪNG AN TOÀN trên partial,
     tuyệt đối không phát hành / lưu / xóa trên kết quả tạm. */
  function detectUrgentPartialCommand(partialText, ctx) {
    const norm = normalizeText(partialText);
    if (!norm) return null;
    const c = ctx || {};
    if (c.countdownActive) {
      if (/\b(?:dung|huy|bo|khoan|doi|khong)\b/.test(norm)) {
        return { intent: 'countdown_abort', raw: partialText, fromPartial: true };
      }
      if (/\bsua\b/.test(norm)) {
        return { intent: 'countdown_edit', raw: partialText, fromPartial: true };
      }
    }
    if (c.voiceReleaseActive) {
      if (/\b(?:tam dung|ngung doc|dung doc|im lang)\b/.test(norm)) {
        return { intent: 'vr_pause', raw: partialText, fromPartial: true };
      }
    }
    return null;
  }

  /* ---------------- Phân giải ID mẫu ---------------- */

  function compactId(id) {
    return String(id == null ? '' : id).trim().toUpperCase().replace(/[-\s.]/g, '');
  }

  function localDayKey(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate());
  }

  function datePrefixYYMMDD(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return String(dt.getFullYear()).slice(-2) + p(dt.getMonth() + 1) + p(dt.getDate());
  }

  function isRecordFromToday(rec, nowDate) {
    if (!rec) return false;
    const now = nowDate instanceof Date ? nowDate : new Date();
    const todayPrefix = datePrefixYYMMDD(now);
    const comp = compactId(rec.testId);
    const m = /^(\d{6})\d{4}$/.exec(comp);
    if (m) return m[1] === todayPrefix;
    return localDayKey(rec.createdAt) === localDayKey(now);
  }

  function matchRecordByQuery(rec, queryId) {
    const q = compactId(queryId);
    const r = compactId(rec && rec.testId);
    if (!q || !r) return false;
    if (r === q) return true;
    if (/^\d{4}$/.test(q) && r.length >= 4 && r.endsWith(q)) {
      if (r.length === 4 || /^\d{6}\d{4}$/.test(r)) return true;
      /* Hỗ trợ mã có chữ + số cuối trùng 4 số cuối như B24-0008458 nếu hỏi 8458? Tránh match nhầm chỉ lấy dạng dated hoặc 4 số */
      return false;
    }
    return false;
  }

  function resolveSampleForVoice(queryId, typeHintId, records, statusFn, opts) {
    const o = opts || {};
    const mode = o.mode || 'entry';
    const getTypeFn = typeof o.getTestType === 'function' ? o.getTestType : null;
    const now = o.nowDate instanceof Date ? o.nowDate : new Date();
    const qComp = compactId(queryId);
    const isShort4 = /^\d{4}$/.test(qComp);
    const list = Array.isArray(records) ? records : [];

    let matches = list.filter((r) => matchRecordByQuery(r, queryId));
    if (typeHintId) {
      matches = matches.filter((r) => r.typeId === typeHintId);
    }
    if (!matches.length) return { status: 'not_found', records: [] };

    /* Ưu tiên khớp chính xác hoàn toàn trước, sau đó với 4 số cuối ưu tiên mẫu trong ngày hôm nay */
    const exact = matches.filter((r) => compactId(r.testId) === qComp);
    const pool = exact.length ? exact : matches;
    const todayPool = isShort4 && !exact.length ? pool.filter((r) => isRecordFromToday(r, now)) : [];
    const activePool = todayPool.length ? todayPool : pool;

    if (mode === 'lookup') {
      if (activePool.length === 1) return { status: 'found', record: activePool[0], records: activePool };
      return { status: 'ambiguous', records: activePool };
    }

    /* mode === 'entry' (v133: mở lại hỗ trợ cả loại nhiều trường) */
    const editable = activePool.filter((r) => !r.deferReason && !r.rejectReason && statusFn(r) === 'no-result');
    if (editable.length === 1) {
      return { status: 'found', record: editable[0], records: editable };
    }
    if (editable.length > 1) {
      return { status: 'ambiguous', records: editable };
    }

    const hasResult = activePool.filter((r) => !r.deferReason && !r.rejectReason && statusFn(r) !== 'no-result');
    if (hasResult.length > 0) return { status: 'blocked_has_result', record: hasResult[0], records: hasResult };

    const rejected = activePool.filter((r) => !!r.rejectReason);
    if (rejected.length > 0) return { status: 'blocked_rejected', record: rejected[0], records: rejected };

    const deferred = activePool.filter((r) => !!r.deferReason);
    if (deferred.length > 0) return { status: 'blocked_deferred', record: deferred[0], records: deferred };

    return { status: 'not_found', records: [] };
  }

  /* ---------------- Bộ phân tích khẩu lệnh chính ---------------- */

  const SMALL_CHOICE_WORDS = Object.freeze({
    mot: 1, '1': 1, dau: 1, 'thu nhat': 1,
    hai: 2, '2': 2, 'thu hai': 2,
    ba: 3, '3': 3, 'thu ba': 3,
    bon: 4, tu: 4, '4': 4, 'thu tu': 4,
    nam: 5, '5': 5, 'thu nam': 5,
    sau: 6, '6': 6,
  });

  function parseVoiceCommand(rawText, ctx) {
    const raw = String(rawText == null ? '' : rawText).trim();
    const normRaw = normalizeText(raw);
    const norm = stripCommandPoliteness(normRaw);
    const c = ctx || {};
    const testTypes = Array.isArray(c.testTypes) ? c.testTypes : [];
    if (!normRaw) return { intent: 'empty', raw };

    /* 1. Ngữ cảnh đang chọn mẫu trùng (DISAMBIGUATE) */
    if (Number(c.disambiguateCount) > 0) {
      if (/^(?:huy|bo|dong|thoat|khong)$/.test(norm)) {
        return { intent: 'disambiguate_cancel', raw };
      }
      const numM = /^(?:chon\s+|mau\s+|so\s+|cai\s+)?(\d+|mot|hai|ba|bon|tu|nam|sau|thu nhat|thu hai|thu ba|thu tu|thu nam|dau)$/.exec(norm);
      if (numM && SMALL_CHOICE_WORDS[numM[1]]) {
        const idx = SMALL_CHOICE_WORDS[numM[1]] - 1;
        if (idx >= 0 && idx < c.disambiguateCount) {
          return { intent: 'disambiguate_pick', index: idx, raw };
        }
      }
      const tHit = findTestTypeMatch(raw, testTypes);
      if (tHit) {
        return { intent: 'disambiguate_pick_type', typeId: tHit.type.id, typeName: tHit.type.name, raw };
      }
      return { intent: 'disambiguate_unknown', raw };
    }

    /* 2. Ngữ cảnh đang đếm ngược 3s tự lưu âm tính thuần (COUNTDOWN_SAVE) */
    if (c.countdownActive) {
      if (/\b(?:dung|huy|bo|sua|khoan|doi|khong)\b/.test(normRaw)) {
        if (/\bsua\b/.test(normRaw)) return { intent: 'countdown_edit', raw };
        return { intent: 'countdown_abort', raw };
      }
      if (/\b(?:luu|xac nhan|dong y|tiep|ok)\b/.test(normRaw)) {
        return { intent: 'countdown_commit_now', raw };
      }
      return { intent: 'countdown_abort', raw };
    }

    /* 3. Ngữ cảnh đang xem thẻ nháp kết quả (DRAFT_REVIEW) */
    if (c.draftActive) {
      if (/^(?:luu|xac nhan|dong y|chot|luu lai|luu ket qua|ok)$/.test(norm)) {
        return { intent: 'draft_save', raw };
      }
      if (/^(?:huy|huy bo|bo qua mau nay|dong|thoat)$/.test(norm)) {
        return { intent: 'draft_cancel', raw };
      }
      if (/^(?:dung nhap lo|dung lo|thoat lo)$/.test(norm)) {
        return { intent: 'batch_stop', raw };
      }
      if (c.batchVoiceActive && /^(?:bo qua|qua mau|mau khac|de sau)$/.test(norm)) {
        return { intent: 'batch_skip', raw };
      }
      if (/^(?:sua|sua lai|nhap lai|xoa het|lam lai)$/.test(norm)) {
        return { intent: 'draft_reset', raw };
      }
      if (/^(?:doc lai|nhac lai|doc|doc tong)$/.test(norm)) {
        return { intent: 'draft_readback', raw };
      }
      if (/^(?:hoi tung truong|tung truong|che do hoi|dan duong|chuyen sang hoi tung truong)$/.test(norm)) {
        return { intent: 'draft_mode_guided', raw };
      }
      if (/^(?:doc tu do|tu do|che do tu do|chuyen sang doc tu do)$/.test(norm)) {
        return { intent: 'draft_mode_free', raw };
      }
      if (/^(?:xong|kiem tra|het roi|con lai am tinh|cac chi so khac am tinh)$/.test(norm)) {
        return { intent: 'draft_finish_review', raw };
      }
      if (c.draftGuided && /^(?:quay lai|truong truoc|lui lai)$/.test(norm)) {
        return { intent: 'draft_field_prev', raw };
      }
      if (c.draftGuided && /^(?:qua|tiep|bo qua)$/.test(norm)) {
        return { intent: 'draft_field_skip', raw };
      }
      /* Mọi lệnh cấm vẫn chặn kể cả đang mở nháp (trừ sửa nháp) */
      const forbiddenInDraft = detectForbiddenCommand(raw, c);
      if (forbiddenInDraft) return Object.assign({ intent: 'forbidden', raw }, forbiddenInDraft);

      return { intent: 'draft_patch', text: raw, raw };
    }

    /* 4. Ngữ cảnh Phát hành giọng đọc 2 chiều (view-voicerelease) */
    if (c.voiceReleaseActive) {
      if (/^(?:hoan tac|quay lai mau vua roi|undo|huy phat hanh mau vua roi)$/.test(norm)) {
        return { intent: 'vr_undo', raw };
      }
      if (/^(?:doc lai id|doc lai ma|lai id|doc ma)$/.test(norm)) {
        return { intent: 'vr_replay_id', raw };
      }
      if (/^(?:doc lai|doc lai mau|nhac lai|nghe lai)$/.test(norm)) {
        return { intent: 'vr_replay', raw };
      }
      if (/^(?:bo qua|qua|de sau|skip)$/.test(norm)) {
        return { intent: 'vr_skip', raw };
      }
      if (/^(?:tam dung|dung|ngung|stop|pause)$/.test(norm)) {
        return { intent: 'vr_pause', raw };
      }
      if (/^(?:bat dau|doc|tiep tuc doc|play)$/.test(norm)) {
        return { intent: 'vr_play', raw };
      }
      if (/^(?:tiep|phat hanh|phat hanh va tiep|xong|xong va tiep|duyet|ok|tiep theo|mau tiep theo)$/.test(norm)) {
        return { intent: 'vr_release_next', raw };
      }
      if (/^(?:thoat|quay lai|dong|tro ve)$/.test(norm)) {
        return { intent: 'vr_exit', raw };
      }
    }

    /* 5. Kiểm tra nhóm cấm cứng trước khi phân giải lệnh toàn cục */
    const forbidden = detectForbiddenCommand(raw, c);
    if (forbidden) {
      return Object.assign({ intent: 'forbidden', raw }, forbidden);
    }

    /* 6. Ngừng đọc / Tiện ích */
    if (/^(?:ngung doc|dung doc|im lang|tat tieng|tat doc)$/.test(norm)) {
      return { intent: 'stop_speech', raw };
    }
    if (/\b(?:bat|mo)\s+(?:che do toi|giao dien toi|nen toi|dark mode)\b/.test(norm)) {
      return { intent: 'toggle_dark', dark: true, raw };
    }
    if (/\b(?:tat)\s+(?:che do toi|giao dien toi|nen toi|dark mode)\b/.test(norm)) {
      return { intent: 'toggle_dark', dark: false, raw };
    }

    /* 7. Hỏi thống kê & tình trạng ca trực */
    if (/\b(?:qua han|tre|muon)\b/.test(norm) && /\b(?:khong|bao nhieu|may|co|nao)\b/.test(norm)) {
      return { intent: 'query_stats', metric: 'overdue', raw };
    }
    if (/\b(?:chua ket qua|chua co ket qua|chua nhap)\b/.test(norm) && /\b(?:bao nhieu|may|con|so luong)\b/.test(norm)) {
      return { intent: 'query_stats', metric: 'no-result', raw };
    }
    if (/\b(?:cho phat hanh|chua phat hanh)\b/.test(norm) && /\b(?:bao nhieu|may|con|so luong)\b/.test(norm)) {
      return { intent: 'query_stats', metric: 'pending-release', raw };
    }
    if (/\b(?:da phat hanh|phat hanh hom nay)\b/.test(norm) && /\b(?:bao nhieu|may|duoc|so luong)\b/.test(norm)) {
      return { intent: 'query_stats', metric: 'released-today', raw };
    }
    if (/\b(?:hom nay nhan|nhan hom nay|tong mau)\b/.test(norm) && /\b(?:bao nhieu|may|so luong)\b/.test(norm)) {
      return { intent: 'query_stats', metric: 'received-today', raw };
    }

    /* 8. Tìm vị trí mẫu trong khay lưu mẫu */
    const idInUtterance = extractSampleIdQuery(raw);
    if (idInUtterance && /\b(?:khay nao|o khay|trong khay|vi tri khay|tim khay|o dau)\b/.test(norm)) {
      return { intent: 'find_tray_sample', sampleId: idInUtterance, raw };
    }

    /* 9. Nhập kết quả theo lô rảnh tay */
    if (/\b(?:nhap lo|nhap ket qua theo lo|nhap theo lo)\b/.test(norm)) {
      const tMatch = findTestTypeMatch(raw, testTypes);
      return {
        intent: 'start_batch_voice',
        typeId: tMatch ? tMatch.type.id : '',
        raw,
      };
    }

    /* 10. Lọc danh sách ở tab Lọc & Xuất */
    if (/^(?:loc|bo loc)\b/.test(norm)) {
      if (/\bhom nay\b/.test(norm)) return { intent: 'filter_export', range: 'today', raw };
      if (/\bhom qua\b/.test(norm)) return { intent: 'filter_export', range: 'yesterday', raw };
      if (/\b7 ngay\b|\bbay ngay\b|\btuan\b/.test(norm)) return { intent: 'filter_export', range: 'week', raw };
      if (/\bthang nay\b/.test(norm)) return { intent: 'filter_export', range: 'month', raw };
      if (/\btat ca\b/.test(norm)) return { intent: 'filter_export', range: 'all', status: '', typeId: '', raw };
      if (/\bchua ket qua\b|\bchua co ket qua\b/.test(norm)) return { intent: 'filter_export', status: 'no-result', raw };
      if (/\bcho phat hanh\b/.test(norm)) return { intent: 'filter_export', status: 'pending-release', raw };
      if (/\bda phat hanh\b/.test(norm)) return { intent: 'filter_export', status: 'released', raw };
      const tFilter = findTestTypeMatch(raw, testTypes);
      if (tFilter) return { intent: 'filter_export', typeId: tFilter.type.id, raw };
    }

    /* 11. Nhập kết quả theo ID (lệnh mở mẫu hoặc nói gộp "<ID> <kết quả>") */
    if (idInUtterance) {
      const hasSearchVerb = /^(?:tim|kiem|tra|mo|xem)\b/.test(norm) && !/\bnhap\b/.test(norm);
      if (hasSearchVerb) {
        return {
          intent: /^(?:mo|xem)\b/.test(norm) ? 'open_sample' : 'search_sample',
          sampleId: idInUtterance,
          raw,
        };
      }

      const typeMatch = findTestTypeMatch(raw, testTypes);
      const hasEntryVerb = /\b(?:nhap|doc ket qua|dien|ghi|ket qua)\b/.test(norm);

      /* Tách phần kết quả đi kèm sau khi bỏ động từ mở đầu, mã mẫu và tên loại XN (bảo toàn dấu tiếng Việt) */
      const stripInlineParts = (sourceStr, idStr, typeHit) => {
        const toks = tokenizeDual(spokenDigitsToNumberString(sourceStr));
        const idComp = compactId(idStr);
        const typeWords = typeHit ? typeHit.matchedPhrase.split(' ') : [];
        const dropMask = new Array(toks.length).fill(false);

        /* Bước A: bỏ token mã ID (kể cả ghép 2 token liền nhau như "B24 0008458") và từ chỉ định ngay trước/sau ID */
        for (let i = 0; i < toks.length; i++) {
          if (compactId(toks[i].raw) === idComp) {
            dropMask[i] = true;
            if (i > 0 && toks[i - 1].lower !== 'máu' && ['mau', 'id', 'ma', 'so'].includes(toks[i - 1].norm)) dropMask[i - 1] = true;
            if (i + 1 < toks.length && ['cho', 'cua'].includes(toks[i + 1].norm)) dropMask[i + 1] = true;
            break;
          }
          if (i + 1 < toks.length && compactId(toks[i].raw + toks[i + 1].raw) === idComp) {
            dropMask[i] = true;
            dropMask[i + 1] = true;
            if (i > 0 && toks[i - 1].lower !== 'máu' && ['mau', 'id', 'ma', 'so'].includes(toks[i - 1].norm)) dropMask[i - 1] = true;
            if (i + 2 < toks.length && ['cho', 'cua'].includes(toks[i + 2].norm)) dropMask[i + 2] = true;
            break;
          }
        }
        /* Bước B: bỏ cụm tên loại xét nghiệm nếu có */
        if (typeWords.length) {
          for (let i = 0; i <= toks.length - typeWords.length; i++) {
            let ok = true;
            for (let k = 0; k < typeWords.length; k++) {
              if (dropMask[i + k] || toks[i + k].norm !== typeWords[k]) { ok = false; break; }
            }
            if (ok) {
              for (let k = 0; k < typeWords.length; k++) dropMask[i + k] = true;
              if (i > 0 && ['loai', 'xet', 'nghiem', 'cho', 'cua'].includes(toks[i - 1].norm)) dropMask[i - 1] = true;
              if (i >= 2 && toks[i - 2].norm === 'xet' && toks[i - 1].norm === 'nghiem') dropMask[i - 2] = true;
              break;
            }
          }
        }
        /* Bước C: bỏ động từ và từ nối mở đầu câu (bỏ qua các token đã drop ở trên, không drop "máu") */
        const leadDrop = new Set(['nhap', 'doc', 'dien', 'ghi', 'ket', 'qua', 'mau', 'id', 'ma', 'so', 'loai', 'xet', 'nghiem', 'cho', 'cua']);
        for (let p = 0; p < toks.length; p++) {
          if (dropMask[p]) continue;
          if (toks[p].lower === 'máu') break;
          if (!leadDrop.has(toks[p].norm)) break;
          if (toks[p].norm === 'ket' && p > 0 && toks[p - 1].norm === 'co') break;
          dropMask[p] = true;
        }
        return toks.filter((_, idx) => !dropMask[idx]).map((t) => t.raw).join(' ').trim();
      };

      const inlineCandidate = stripInlineParts(raw, idInUtterance, typeMatch);
      if (inlineCandidate && normalizeText(inlineCandidate) !== '') {
        return {
          intent: 'start_voice_entry',
          sampleId: idInUtterance,
          typeId: typeMatch ? typeMatch.type.id : '',
          inlineResultText: inlineCandidate,
          raw,
        };
      }

      if (hasEntryVerb || typeMatch) {
        return {
          intent: 'start_voice_entry',
          sampleId: idInUtterance,
          typeId: typeMatch ? typeMatch.type.id : '',
          inlineResultText: '',
          raw,
        };
      }
      /* Chỉ nói trơn mã số (vd "4734"): nếu đang ở view manage/noresult có thể mở tìm hoặc mặc định search_sample */
      return { intent: 'search_sample', sampleId: idInUtterance, raw };
    }

    /* 12. Điều hướng màn hình (Allowlist) */
    if (/^(?:quay lai|tro ve|lui|back)$/.test(norm)) return { intent: 'nav', target: 'back', raw };
    if (/\b(?:phat hanh giong doc|doc phat hanh|phat hanh bang giong|mo phat hanh giong)\b/.test(norm)) return { intent: 'nav', target: 'voicerelease', raw };
    if (/\b(?:chua ket qua|chua co ket qua)\b/.test(norm)) return { intent: 'nav', target: 'manage-noresult', raw };
    if (/\b(?:cho phat hanh)\b/.test(norm)) return { intent: 'nav', target: 'manage-pending', raw };
    if (/\b(?:ban giao|ban giao ca)\b/.test(norm)) return { intent: 'nav', target: 'handover', raw };
    if (/\b(?:hen lai)\b/.test(norm)) return { intent: 'nav', target: 'deferred', raw };
    if (/\b(?:tu choi)\b/.test(norm)) return { intent: 'nav', target: 'rejected', raw };
    if (/\b(?:nhat ky|lich su thao tac)\b/.test(norm)) return { intent: 'nav', target: 'audit', raw };
    if (/\b(?:luu mau|khay|danh sach khay)\b/.test(norm)) return { intent: 'nav', target: 'trays', raw };
    if (/\b(?:giao dien|cai dat am thanh|hien thi)\b/.test(norm)) return { intent: 'nav', target: 'display', raw };
    if (/\b(?:loc|xuat ket qua)\b/.test(norm)) return { intent: 'nav', target: 'export', raw };
    if (/\b(?:quan ly)\b/.test(norm)) return { intent: 'nav', target: 'manage', raw };
    if (/\b(?:hom nay|trang chinh|trang chu)\b/.test(norm)) return { intent: 'nav', target: 'today', raw };

    return { intent: 'unknown', raw };
  }

  /* Chấm điểm N-best alternatives theo ngữ cảnh thực (ID tồn tại trong store, số trường parse được, confidence) */
  function selectBestCandidate(alternatives, confidences, ctx, helpers) {
    const alts = Array.isArray(alternatives)
      ? alternatives.map((s) => String(s == null ? '' : s).trim()).filter(Boolean)
      : [];
    if (!alts.length) return { text: '', cmd: { intent: 'empty', raw: '' } };
    const confs = Array.isArray(confidences) ? confidences : [];
    const h = helpers || {};
    let best = null;

    alts.forEach((candText, i) => {
      const cmd = parseVoiceCommand(candText, ctx);
      let score = 0;
      const conf = Number(confs[i]);
      if (isFinite(conf) && conf >= 0 && conf <= 1) score += conf * 18;
      score += Math.max(0, 6 - i); /* ưu tiên nhẹ thứ hạng STT gốc */

      if (cmd.intent === 'empty' || cmd.intent === 'unknown' || cmd.intent === 'disambiguate_unknown') {
        score -= 50;
      } else if (cmd.intent === 'forbidden') {
        score += 35;
      } else if (cmd.intent === 'draft_patch' && h.draftType) {
        if (ctx && ctx.draftGuided && h.guidedField) {
          const g = parseGuidedFieldUtterance(candText, h.guidedField, h.draftType, h.baseDraft);
          if (g.kind === 'error' || g.kind === 'empty') score -= 40;
          else if (g.kind === 'patch_other') score += 45 + ((g.parsed.touchedFields || []).length * 12) - ((g.parsed.warnings || []).length * 6);
          else score += 50;
        } else {
          const p = parseResultPayload(candText, h.draftType, h.baseDraft);
          if (!p.ok) score -= 40;
          else score += 45 + ((p.touchedFields || []).length * 14) - ((p.warnings || []).length * 8);
        }
      } else if ((cmd.intent === 'start_voice_entry' || cmd.intent === 'open_sample' || cmd.intent === 'search_sample') && typeof h.resolveSample === 'function') {
        const res = h.resolveSample(cmd.sampleId, cmd.typeId || '', cmd.intent === 'start_voice_entry' ? 'entry' : 'lookup');
        if (res && (res.status === 'found' || res.status === 'ambiguous')) score += 60;
        else if (res && res.status && res.status.startsWith('blocked_')) score += 20;
        else score -= 10;
        if (cmd.typeId) score += 10;
      } else {
        score += 40;
      }

      if (!best || score > best.score) {
        best = { text: candText, cmd, score };
      }
    });

    return { text: best.text, cmd: best.cmd };
  }

  return {
    stripDiacritics,
    normalizeText,
    normalizeMedicalSttTypos,
    spokenDigitsToNumberString,
    extractSampleIdQuery,
    findTestTypeMatch,
    matchTestType,
    isMultiFieldTestType,
    isVoiceResultEntrySupported,
    detectForbiddenCommand,
    spokenNumbersForValue,
    parseFieldValue,
    parseResultPayload,
    parseGuidedFieldUtterance,
    detectUrgentPartialCommand,
    selectBestCandidate,
    isPureNegativeDraft,
    resolveSampleForVoice,
    parseVoiceCommand,
  };
})();

if (typeof window !== 'undefined') {
  window.LabVoiceCore = LabVoiceCore;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = LabVoiceCore;
}
