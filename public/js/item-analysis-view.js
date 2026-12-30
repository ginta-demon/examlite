// HTML cho khung "Phân tích câu hỏi" trên tab Bài nộp. Tên lớp và câu trả lời là dữ liệu người dùng nhập.
import { escapeHtml } from './ui-helpers.js';
import { analyzeItems, percent } from './item-analysis.js';
import { REDO_REASONS } from './question-card.js';

function detailRow(q) {
  const head = 'Câu ' + q.position;
  if (q.rate === null) return head + ' · chưa có học sinh làm';
  const parts = [head, 'đúng ' + percent(q.rate) + '%'];
  if (q.type === 'multiple_choice') {
    for (const letter of ['A', 'B', 'C', 'D']) {
      parts.push(letter + (letter === q.key ? ' ✓' : '') + ' ' + q.choices[letter].all);
    }
    parts.push('bỏ trống ' + q.choices.blank.all);
  } else if (q.type === 'true_false') {
    parts.push(...q.items.map((item) => 'ý ' + item.key + ': ' + item.opposite + ' em ngược'));
  } else {
    parts.push(q.correct + ' em đúng', ...q.wrong.map((w) => '"' + w.answer + '" ' + w.count));
  }
  return parts.join(' · ');
}

function bodyHtml(data) {
  if (!data.students) return '<div class="muted">Chưa có học sinh nào nộp bài.</div>';
  const { warnings, weakest } = analyzeItems(data);
  return `
    <div class="muted" style="font-size:0.9rem;">Tính trên ${data.students} học sinh, mỗi em lượt nộp đầu tiên.</div>
    ${warnings.length ? `
      <strong>Cần xem lại (${warnings.length})</strong>
      ${warnings.map((w) => `
        <div class="row-between item-warning" style="flex-wrap:wrap; gap:0.5rem;">
          <span style="overflow-wrap:anywhere;">⚠️ Câu ${w.position} · ${escapeHtml(w.message)}</span>
          <button type="button" class="btn btn-outline" data-open-question="${escapeHtml(w.questionId)}">Mở câu này</button>
        </div>`).join('')}` : ''}
    ${weakest.length ? `<div>Câu cả lớp làm yếu nhất: ${weakest.map((q) => q.position + ' (' + percent(q.rate) + '%)').join(', ')}</div>` : ''}
    <details>
      <summary style="cursor:pointer; font-weight:600; color:#2563eb;">Chi tiết từng câu</summary>
      ${data.questions.map((q) => `<div style="padding:0.25rem 0; overflow-wrap:anywhere;">${escapeHtml(detailRow(q))}</div>`).join('')}
    </details>`;
}

export function itemAnalysisHtml(data, { classes, classId }) {
  return `
    <div class="card stack" id="item-analysis">
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h3 style="margin:0;">Phân tích câu hỏi</h3>
        ${classes.length > 1 ? `<select id="item-class" aria-label="Lọc phân tích theo lớp">
          <option value="">Tất cả lớp</option>
          ${classes.map((c) => `<option value="${escapeHtml(c.id)}"${c.id === classId ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>` : ''}
      </div>
      ${bodyHtml(data)}
    </div>`;
}

const SHOWN_REDO = 5;

function redoRow(q) {
  const counts = Object.entries(q.reasons || {});
  const top = Math.max(0, ...counts.map(([, n]) => n));
  const names = REDO_REASONS.filter(([value]) => top && q.reasons[value] === top).map(([, label]) => label);
  const text = 'Câu ' + q.position + ': ' + q.wrong + ' em sai · ' + q.fixed + ' đã sửa được' +
    (names.length ? ' · hay gặp nhất: ' + names.join(', ') + ' (' + top + ')' : '');
  return '<div style="padding:0.25rem 0; overflow-wrap:anywhere;">' + escapeHtml(text) + '</div>';
}

// Khung "Sửa sai" trên tab Bài nộp: câu nhiều em sai lên đầu
export function redoStatsHtml(data) {
  const questions = [...data.questions].sort((a, b) => b.wrong - a.wrong || a.position - b.position);
  if (!questions.length) return '';
  const rest = questions.slice(SHOWN_REDO);
  // Chưa mở cho làm lại thì "0 đã sửa được" sẽ bị hiểu là học sinh không làm
  const locked = data.open === false && questions.every((q) => !q.fixed && !Object.keys(q.reasons || {}).length);
  if (locked) {
    return '<div class="card stack" id="redo-stats">' +
      '<h3 style="margin:0;">Sửa sai</h3>' +
      '<div class="muted">Học sinh chưa được làm lại câu sai của đề này. Chức năng mở khi đề hiện đầy đủ đáp án, ' +
      'hoặc khi đề hiện đúng/sai từng câu và mọi lượt giao đã đóng.</div>' +
    '</div>';
  }
  return '<div class="card stack" id="redo-stats">' +
    '<h3 style="margin:0;">Sửa sai</h3>' +
    '<div class="muted" style="font-size:0.9rem;">Theo lượt nộp đầu tiên của mỗi học sinh. "Đã sửa được" là đã làm lại đúng sau lượt đó.</div>' +
    '<div>' + questions.slice(0, SHOWN_REDO).map(redoRow).join('') + '</div>' +
    (rest.length
      ? '<details><summary style="cursor:pointer; font-weight:600; color:#2563eb;">Còn ' + rest.length + ' câu</summary>' + rest.map(redoRow).join('') + '</details>'
      : '') +
  '</div>';
}
