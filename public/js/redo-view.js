// Làm lại câu sai sau khi nộp bài. Server chấm từng câu; điểm bài đã nộp không đổi.
import { getResult, getRedo, submitRedo, setRedoReason, friendlyError } from './store.js';
import {
  REDO_REASONS, arrangeResultItems, toDisplayQuestion, contextFor, questionInputHtml, figureHtml,
  formatCorrectAnswer, explanationHtml, isAnswered,
} from './question-card.js';
import { escapeHtml, formatRichQuestionHtml, renderMath, showToast } from './ui-helpers.js';

function messageCard(message, backHash) {
  return '<div class="card stack"><p>' + escapeHtml(message) + '</p>' +
    '<div><a class="btn btn-primary" href="' + backHash + '">← Quay lại</a></div></div>';
}

function questionText(item, label) {
  return '<div class="question-rich-content" style="line-height:1.65;">' + formatRichQuestionHtml(item.body?.text || '') + '</div>' +
    figureHtml(item.body?.imageUrl, 'Hình ' + label);
}

function solutionHtml(item, idx) {
  return '<details><summary style="cursor:pointer;">Xem đáp án và lời giải</summary>' +
    '<div class="stack" style="margin-top:0.5rem;">' +
      '<div style="color:#15803d;"><strong>Đáp án đúng:</strong> ' + formatCorrectAnswer(item) + '</div>' +
      explanationHtml(item, idx) +
    '</div></details>';
}

function reasonHtml(reason) {
  return '<div class="row" style="gap:0.4rem;flex-wrap:wrap;align-items:center;">' +
    '<span class="muted" style="font-size:0.88rem;">Vì sao sai?</span>' +
    REDO_REASONS.map(([value, label]) =>
      '<button type="button" class="btn btn-sm ' + (reason === value ? 'btn-primary' : 'btn-outline') + '" data-reason="' + value + '" aria-pressed="' + (reason === value) + '">' + label + '</button>').join('') +
  '</div>';
}

function statusHtml(fixed) {
  return '<span style="font-weight:700;font-size:0.9rem;color:' + (fixed ? '#16a34a' : '#b45309') + ';">' + (fixed ? '✓ Đã sửa' : 'Chưa sửa') + '</span>';
}

function cardHtml({ item, idx, state, context, showSolutions }) {
  const number = idx + 1;
  return '<div class="card stack" data-redo="' + escapeHtml(item.question_id) + '">' +
    '<div class="row-between" style="flex-wrap:wrap;gap:0.5rem;"><strong>Câu ' + number + '</strong><span data-redo-status>' + statusHtml(state.fixed) + '</span></div>' +
    context.map((c) =>
      '<div style="padding:0.6rem 0.8rem;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;">' +
        '<div class="muted" style="font-size:0.82rem;">Dữ kiện dùng chung (Câu ' + c.number + ')</div>' + questionText(c.item, 'câu ' + c.number) +
      '</div>').join('') +
    questionText(item, 'câu ' + number) +
    (state.fixed
      ? '<div data-redo-solution>' + (showSolutions ? solutionHtml(item, idx) : '') + '</div>'
      : '<div data-redo-inputs>' + questionInputHtml(toDisplayQuestion(item)) + '</div>' +
        '<div><button type="button" class="btn btn-primary" data-redo-check>Kiểm tra</button></div>' +
        '<div data-redo-feedback aria-live="polite" style="font-weight:600;"></div>' +
        '<div data-redo-solution></div>') +
    reasonHtml(state.reason) +
  '</div>';
}

// Câu trả lời đang chọn; null nếu chưa trả lời đủ
function readAnswer(card, item) {
  if (item.type === 'multiple_choice') return card.querySelector('input.stu-mc:checked')?.value ?? null;
  if (item.type === 'true_false') {
    const chosen = Object.fromEntries([...card.querySelectorAll('input.stu-tf:checked')].map((el) => [el.dataset.subkey, el.value === 'true']));
    return Object.keys(chosen).length === (item.body?.subItems || []).length ? chosen : null;
  }
  const text = card.querySelector('.stu-text')?.value.trim() || '';
  return isAnswered(item.type, text) ? text : null;
}

export async function renderRedoPage(container, attemptId) {
  const back = '#exam-result=' + encodeURIComponent(attemptId);
  container.innerHTML = '<div class="card"><p class="muted">Đang tải câu cần làm lại...</p></div>';

  let result;
  let redo;
  try {
    [result, redo] = await Promise.all([getResult(attemptId), getRedo(attemptId)]);
  } catch (err) {
    container.innerHTML = messageCard(friendlyError(err), back);
    return;
  }
  if (!redo.allowed) {
    container.innerHTML = messageCard(friendlyError(new Error('redo_not_allowed')), back);
    return;
  }

  const original = Array.isArray(result.items) ? result.items : [];
  const arranged = arrangeResultItems(result);
  const states = new Map(redo.items.map((r) => [r.question_id, { ...r }]));
  const redoIds = [...states.keys()];
  const entries = arranged
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => states.has(item.question_id));
  if (!entries.length) {
    container.innerHTML = messageCard('Bạn không có câu sai nào cần làm lại.', back);
    return;
  }
  const showSolutions = original.length > 0 && original[0].answer_key !== undefined;
  const progressText = () => 'Đã sửa ' + [...states.values()].filter((s) => s.fixed).length + '/' + states.size + ' câu';

  container.innerHTML = '<div class="stack">' +
    '<div class="card stack">' +
      '<div class="row-between" style="flex-wrap:wrap;gap:0.75rem;">' +
        '<div><h2 style="margin:0;">Làm lại câu sai</h2>' +
          '<p class="muted" style="margin:0.25rem 0 0;">' + escapeHtml(result.exam_title || '') + '</p></div>' +
        '<strong id="redo-progress">' + progressText() + '</strong>' +
      '</div>' +
      '<p class="muted" style="margin:0;font-size:0.88rem;">Điểm bài đã nộp không đổi. Chọn lý do sai để giáo viên biết bạn vướng ở đâu.</p>' +
      '<div><a class="btn btn-outline" href="' + back + '">← Về kết quả</a></div>' +
    '</div>' +
    entries.map(({ item, idx }) => cardHtml({
      item, idx, showSolutions,
      state: states.get(item.question_id),
      context: contextFor(original, arranged, item.question_id, redoIds),
    })).join('') +
  '</div>';
  renderMath(container);

  entries.forEach(({ item, idx }) => {
    const card = [...container.querySelectorAll('[data-redo]')].find((el) => el.dataset.redo === item.question_id);
    const state = states.get(item.question_id);
    const check = card.querySelector('[data-redo-check]');

    check?.addEventListener('click', async () => {
      const answer = readAnswer(card, item);
      if (answer === null) {
        showToast(item.type === 'true_false' ? 'Hãy chọn Đúng hoặc Sai cho đủ các ý.' : 'Hãy trả lời câu này trước.', 'info');
        return;
      }
      check.disabled = true;
      let outcome;
      try {
        outcome = await submitRedo(attemptId, item.question_id, answer);
      } catch (err) {
        showToast(friendlyError(err), 'error');
        check.disabled = false;
        return;
      }
      if (!card.isConnected) return;
      const feedback = card.querySelector('[data-redo-feedback]');
      feedback.textContent = outcome.correct ? '✓ Đúng rồi!' : '✗ Chưa đúng. Xem lại rồi thử lần nữa.';
      feedback.style.color = outcome.correct ? '#16a34a' : '#dc2626';
      const solution = card.querySelector('[data-redo-solution]');
      if (showSolutions && !solution.innerHTML) {
        solution.innerHTML = solutionHtml(item, idx);
        renderMath(solution);
      }
      if (!outcome.correct) {
        check.disabled = false;
        return;
      }
      state.fixed = true;
      card.querySelectorAll('[data-redo-inputs] input, [data-redo-inputs] textarea').forEach((el) => { el.disabled = true; });
      check.hidden = true;
      card.querySelector('[data-redo-status]').innerHTML = statusHtml(true);
      container.querySelector('#redo-progress').textContent = progressText();
    });

    card.querySelector('[data-redo-inputs] .stu-text')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!check.disabled) check.click();
      }
    });

    card.querySelectorAll('[data-reason]').forEach((btn) => btn.addEventListener('click', async () => {
      // Bấm lại lý do đang chọn thì bỏ chọn
      const reason = state.reason === btn.dataset.reason ? null : btn.dataset.reason;
      try {
        await setRedoReason(attemptId, item.question_id, reason);
      } catch (err) {
        showToast(friendlyError(err), 'error');
        return;
      }
      state.reason = reason;
      card.querySelectorAll('[data-reason]').forEach((other) => {
        const on = other.dataset.reason === reason;
        other.classList.toggle('btn-primary', on);
        other.classList.toggle('btn-outline', !on);
        other.setAttribute('aria-pressed', String(on));
      });
    }));
  });
}
