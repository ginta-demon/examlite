// HTML cho khung "Phân tích câu hỏi" trên tab Bài nộp. Tên lớp và câu trả lời là dữ liệu người dùng nhập.
import { escapeHtml } from './ui-helpers.js';
import { analyzeItems, percent } from './item-analysis.js';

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
