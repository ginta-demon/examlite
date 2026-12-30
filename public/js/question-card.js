// HTML của một câu hỏi: dùng chung cho trang làm bài, trang kết quả và trang làm lại câu sai.
// Không phụ thuộc Supabase để kiểm thử được bằng Node.
import { sanitizeImageUrl } from './parser.js';
import { relabelDisplayed, linkedBlocks } from './question-refs.js';
import { escapeHtml, formatRichQuestionHtml, formatAnswerHtml } from './ui-helpers.js';

export const MC_LETTERS = ['A', 'B', 'C', 'D'];

export const REDO_REASONS = [
  ['careless', 'Ẩu'],
  ['unknown', 'Chưa biết làm'],
  ['misread', 'Đọc nhầm đề'],
  ['time', 'Hết giờ'],
];

// Ô nhắc làm lại câu sai ở trang kết quả. redo là kết quả của get_redo.
export function redoBoxHtml(attemptId, redo) {
  if (!redo.allowed) {
    return '<div class="card muted">Bạn có thể làm lại câu sai sau khi đề đã đóng.</div>';
  }
  const total = redo.items.length;
  if (!total) return '';
  const left = redo.items.filter((item) => !item.fixed).length;
  const href = '#redo=' + encodeURIComponent(attemptId);
  return '<div class="card row-between" style="flex-wrap:wrap;gap:0.75rem;align-items:center;border:1px solid #fcd34d;background:#fffbeb;">' +
    (left
      ? '<div>Làm lại để chắc rằng bạn đã hiểu. Điểm bài đã nộp không đổi.</div>' +
        '<a class="btn btn-primary" href="' + href + '">Làm lại ' + left + ' câu sai</a>'
      : '<div>✓ Bạn đã sửa hết ' + total + ' câu sai.</div>' +
        '<a class="btn btn-outline" href="' + href + '">Xem lại</a>') +
  '</div>';
}

export function isAnswered(type, value) {
  if (type === 'true_false') {
    return Boolean(value) && typeof value === 'object' && Object.keys(value).length > 0;
  }
  return value !== undefined && value !== null && String(value).trim() !== '';
}

export function figureHtml(url, alt) {
  const safe = sanitizeImageUrl(url || '');
  return safe ? '<div class="question-figure"><img src="' + safe + '" alt="' + escapeHtml(alt) + '" loading="lazy"></div>' : '';
}

export function questionInputHtml(q) {
  const body = q.body || {};
  let inputHtml = '';

  if (q.type === 'multiple_choice') {
    // Đề đảo đáp án: hiển thị A-D theo vị trí, nhưng giá trị lưu là chữ cái gốc (optionKeys)
    const optionKeys = Array.isArray(body.optionKeys) ? body.optionKeys : MC_LETTERS;
    inputHtml = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0.65rem;margin-top:0.75rem;">' +
      MC_LETTERS.map((letter, i) =>
        '<label style="display:flex;align-items:flex-start;gap:0.55rem;padding:0.75rem;border:1px solid #cbd5e1;border-radius:8px;cursor:pointer;background:#ffffff;">' +
          '<input type="radio" class="stu-mc" name="q_' + escapeHtml(q.id) + '" data-qid="' + escapeHtml(q.id) + '" value="' + escapeHtml(optionKeys[i]) + '" style="margin-top:0.25rem;">' +
          '<div><strong>' + letter + '.</strong> ' + formatRichQuestionHtml(body.options?.[i] ?? '') + '</div>' +
        '</label>').join('') + '</div>';
  } else if (q.type === 'true_false') {
    const items = Array.isArray(body.subItems) ? body.subItems : [];
    inputHtml = '<div style="overflow-x:auto;margin-top:0.75rem;"><table class="math-table"><thead><tr>' +
      '<th style="text-align:left;">Mệnh đề</th><th style="width:80px;">Đúng</th><th style="width:80px;">Sai</th></tr></thead><tbody>' +
      items.map((it) => {
        const name = 'tf_' + escapeHtml(q.id) + '_' + escapeHtml(it.key);
        return '<tr><td style="text-align:left;"><strong>' + escapeHtml(it.key) + ')</strong> ' + formatRichQuestionHtml(it.text || '') + '</td>' +
          '<td><input type="radio" class="stu-tf" name="' + name + '" data-qid="' + escapeHtml(q.id) + '" data-subkey="' + escapeHtml(it.key) + '" value="true"></td>' +
          '<td><input type="radio" class="stu-tf" name="' + name + '" data-qid="' + escapeHtml(q.id) + '" data-subkey="' + escapeHtml(it.key) + '" value="false"></td></tr>';
      }).join('') +
      '</tbody></table></div>';
  } else if (q.type === 'short_answer') {
    inputHtml = '<div class="field" style="margin-top:0.75rem;max-width:320px;"><label style="font-size:0.85rem;font-weight:600;">Nhập đáp số của bạn:</label>' +
      '<input type="text" class="stu-text" data-qid="' + escapeHtml(q.id) + '" placeholder="VD: -12 hoặc 5,42"></div>';
  } else {
    inputHtml = '<div class="field" style="margin-top:0.75rem;"><label style="font-size:0.85rem;font-weight:600;">Bài giải tự luận:</label>' +
      '<textarea class="stu-text" data-qid="' + escapeHtml(q.id) + '" rows="4" placeholder="Trình bày lời giải của bạn tại đây..."></textarea></div>';
  }

  return inputHtml;
}

export function renderQuestionCard(q, idx) {
  const body = q.body || {};
  return '<div class="card stack" id="qcard-' + idx + '">' +
    '<div class="row-between"><strong style="color:#1e40af;">Câu ' + (idx + 1) + ' (' + (Number(q.points) || 1) + ' điểm)</strong></div>' +
    '<div class="question-rich-content" style="line-height:1.65;font-size:1rem;">' + formatRichQuestionHtml(body.text || '') + '</div>' +
    figureHtml(body.imageUrl, 'Hình minh họa câu ' + (idx + 1)) +
    questionInputHtml(q) +
  '</div>';
}

// Câu của kết quả theo đúng thứ tự học sinh đã làm (đề có đảo câu), số câu được nhắc trong đề đổi theo
export function arrangeResultItems(result) {
  const order = Array.isArray(result.question_order) ? result.question_order : [];
  const rank = (item) => { const i = order.indexOf(item.question_id); return i < 0 ? order.length : i; };
  const original = Array.isArray(result.items) ? result.items : [];
  const sorted = [...original].sort((a, b) => rank(a) - rank(b));
  return relabelDisplayed(sorted, sorted.map((item) => original.indexOf(item)));
}

// Câu trong kết quả dưới dạng câu làm bài: phương án theo đúng thứ tự đã thấy, giá trị là chữ cái gốc
export function toDisplayQuestion(item) {
  const body = { ...(item.body || {}) };
  if (item.type === 'multiple_choice' && Array.isArray(item.option_keys)) {
    body.options = item.option_keys.map((key) => item.body?.options?.[MC_LETTERS.indexOf(key)] ?? '');
    body.optionKeys = item.option_keys;
  }
  return { id: item.question_id, type: item.type, points: item.points, body };
}

// Các câu cùng cụm dữ kiện với một câu sai mà bản thân không nằm trong danh sách làm lại.
// original: items theo thứ tự của đề; arranged: items theo thứ tự hiển thị.
export function contextFor(original, arranged, questionId, redoIds) {
  const blocks = linkedBlocks(original.map((item) => ({ type: item.type, text: item.body?.text })));
  const own = blocks[original.findIndex((item) => item.question_id === questionId)];
  const linked = new Set(original.filter((_, i) => blocks[i] === own).map((item) => item.question_id));
  return arranged
    .map((item, i) => ({ number: i + 1, item }))
    .filter(({ item }) => linked.has(item.question_id) && !redoIds.includes(item.question_id));
}

// Chữ cái mà học sinh đã thấy trên màn hình cho một phương án gốc (đề đảo đáp án)
export function shownLetter(item, originalLetter) {
  const keys = Array.isArray(item.option_keys) ? item.option_keys : null;
  const pos = keys ? keys.indexOf(originalLetter) : -1;
  return pos >= 0 ? MC_LETTERS[pos] : originalLetter;
}

// Lời giải ghi chữ cái theo đề gốc; khi đáp án bị đảo thì kèm bảng quy đổi
function optionLetterNote(item) {
  const moved = item.type === 'multiple_choice' && MC_LETTERS.some((l) => shownLetter(item, l) !== l);
  if (!moved) return '';
  return '<div class="muted" style="margin-top:0.25rem;font-size:0.82rem;">Đề đã đảo đáp án. Chữ cái trong lời giải theo đề gốc: ' +
    MC_LETTERS.map((l) => l + ' → ' + escapeHtml(shownLetter(item, l))).join(', ') + ' (chữ bạn thấy).</div>';
}

export function formatUserAnswer(item) {
  const ua = item.user_answer;
  const body = item.body || {};
  if (item.type === 'multiple_choice') {
    const letter = typeof ua === 'string' ? ua.trim().toUpperCase() : '';
    const idx = MC_LETTERS.indexOf(letter);
    const text = idx >= 0 ? body.options?.[idx] : '';
    return text
      ? '<strong>' + escapeHtml(shownLetter(item, letter)) + '.</strong> ' + formatRichQuestionHtml(text)
      : (formatAnswerHtml(ua) || '(Bỏ trống)');
  }
  if (item.type === 'true_false') {
    if (!ua || typeof ua !== 'object') return '(Bỏ trống)';
    return (body.subItems || []).map((s) =>
      escapeHtml(s.key) + ') ' + (ua[s.key] === true ? 'Đúng' : ua[s.key] === false ? 'Sai' : '—')).join(' · ');
  }
  return formatAnswerHtml(ua).trim() || '(Bỏ trống)';
}

export function formatCorrectAnswer(item) {
  const key = item.answer_key;
  const body = item.body || {};
  if (item.type === 'multiple_choice') {
    const letter = String(key || 'A').trim().toUpperCase();
    const text = body.options?.[MC_LETTERS.indexOf(letter)] || '';
    return '<strong>' + escapeHtml(shownLetter(item, letter)) + '.</strong> ' + formatRichQuestionHtml(text);
  }
  if (item.type === 'true_false') {
    return (body.subItems || []).map((s) =>
      escapeHtml(s.key) + ') ' + (key && key[s.key] ? 'Đúng' : 'Sai')).join(' · ');
  }
  return formatRichQuestionHtml(String(key || ''));
}

export function explanationHtml(item, idx) {
  const safeExpImg = sanitizeImageUrl(item.explanation_image || '');
  if (!item.explanation && !safeExpImg) return '';
  return '<div style="padding:0.75rem;border-radius:8px;background:#ecfdf5;border:1px solid #a7f3d0;font-size:0.92rem;line-height:1.6;">' +
    '<strong style="color:#065f46;">💡 Lời giải chi tiết:</strong>' +
    optionLetterNote(item) +
    (item.explanation ? '<div style="margin-top:0.25rem;">' + formatRichQuestionHtml(item.explanation) + '</div>' : '') +
    (safeExpImg ? '<div class="question-figure" style="margin-top:0.5rem;"><img src="' + safeExpImg + '" alt="Hình lời giải câu ' + (idx + 1) + '" loading="lazy"></div>' : '') +
  '</div>';
}
