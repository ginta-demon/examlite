// Màn hình học sinh: vào lớp bằng mã, làm bài (đáp án lưu tự động lên server), nộp và xem kết quả.
// Điểm do server chấm. Trình duyệt chỉ hiển thị.
import {
  joinClass, listMyAssignments, startAttempt, saveProgress,
  logTabSwitch, submitAttempt, getResult, friendlyError,
} from './store.js';
import { sanitizeImageUrl } from './parser.js';
import { relabelDisplayed } from './question-refs.js';
import { keepUnsent, readUnsent, dropUnsent } from './answer-backup.js';
import {
  escapeHtml, formatRichQuestionHtml, formatAnswerHtml, renderMath, formatDuration, formatDateTime, showToast,
} from './ui-helpers.js';

const PROFILE_KEY = 'examlite_student_profile_v2';
const MC_LETTERS = ['A', 'B', 'C', 'D'];
const SAVE_DEBOUNCE_MS = 800;
const TAB_SWITCH_COOLDOWN_MS = 3000;

// Lượt làm bài đang mở trong trình duyệt (chỉ một lượt tại một thời điểm)
let run = null;
// Kết quả vừa nộp, để trang kết quả không phải tải lại
const preloadedResults = new Map();

/* ==================== TIỆN ÍCH ==================== */

function loadProfile() {
  try {
    return JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function saveProfile(profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Không cần thiết cho việc làm bài
  }
}

function loadingCard(text) {
  return '<div class="card"><p class="muted">' + escapeHtml(text) + '</p></div>';
}

function errorCard(message, backHash = '#student') {
  return '<div class="card stack"><h2 style="color:var(--danger, #dc2626);">Không thể mở trang này</h2>' +
    '<p class="muted">' + escapeHtml(message) + '</p>' +
    '<div><a class="btn btn-primary" href="' + backHash + '">← Quay lại</a></div></div>';
}

function isOpenQuestionAnswered(type, value) {
  if (type === 'true_false') {
    return value && typeof value === 'object' && Object.keys(value).length > 0;
  }
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function countAnswered() {
  if (!run) return 0;
  return run.questions.filter((q) => isOpenQuestionAnswered(q.type, run.answers[q.id])).length;
}

/* ==================== ĐIỀU HƯỚNG ==================== */

export async function renderStudentPortal(container) {
  const hash = window.location.hash || '';
  const examMatch = hash.match(/^#student-exam=(.+)$/);
  const resultMatch = hash.match(/^#exam-result=(.+)$/);

  if (examMatch) {
    await startExam(container, decodeURIComponent(examMatch[1]));
    return;
  }
  if (resultMatch) {
    await showResultPage(container, decodeURIComponent(resultMatch[1]));
    return;
  }
  stopRun();
  // Link mời của giáo viên: điền sẵn mã lớp
  const invite = hash.match(/^#student-join=([A-Za-z0-9]{4,12})$/);
  await renderHome(container, invite ? invite[1].toUpperCase() : '');
}

/* ==================== TRANG CHỦ: DANH SÁCH ĐỀ & VÀO LỚP ==================== */

function renderAssignmentCard(a) {
  const statusText = { open: 'Đang mở', upcoming: 'Chưa mở', closed: 'Đã đóng' }[a.status] || a.status;
  const statusColor = { open: '#166534', upcoming: '#92400e', closed: '#475569' }[a.status] || '#475569';
  const statusBg = { open: '#dcfce7', upcoming: '#fef3c7', closed: '#f1f5f9' }[a.status] || '#f1f5f9';
  const windowText = [
    a.opens_at ? 'Mở: ' + formatDateTime(a.opens_at) : '',
    a.closes_at ? 'Đóng: ' + formatDateTime(a.closes_at) : '',
  ].filter(Boolean).join(' · ');

  let action;
  if (a.in_progress_attempt_id || a.can_start) {
    const label = a.in_progress_attempt_id ? 'Tiếp tục làm bài →' : 'Bắt đầu làm bài →';
    action = '<button type="button" class="btn btn-primary" style="width:100%;" data-start="' + escapeHtml(a.assignment_id) + '">' + label + '</button>';
  } else {
    const reason = a.status === 'closed' ? 'Đã đóng' : a.status === 'upcoming' ? 'Chưa mở' : 'Đã hết lượt làm bài';
    action = '<button type="button" class="btn btn-outline" style="width:100%;" disabled>' + reason + '</button>';
  }
  const review = a.last_attempt_id
    ? '<button type="button" class="btn btn-outline" style="width:100%;margin-top:0.5rem;" data-review="' + escapeHtml(a.last_attempt_id) + '">Xem kết quả gần nhất</button>'
    : '';
  const score = a.last_score !== null && a.last_score !== undefined
    ? '<div style="font-size:0.9rem;">Điểm gần nhất: <strong>' + Number(a.last_score).toFixed(2) + ' / ' + Number(a.last_max_score).toFixed(2) + '</strong></div>'
    : '';

  return '<div class="card stack" style="justify-content:space-between;">' +
    '<div>' +
      '<div class="row" style="gap:0.5rem;align-items:center;flex-wrap:wrap;">' +
        '<h3 style="margin:0;font-size:1.1rem;color:#0f172a;">' + escapeHtml(a.title) + '</h3>' +
        '<span style="padding:0.15rem 0.55rem;border-radius:999px;font-size:0.75rem;background:' + statusBg + ';color:' + statusColor + ';">' + statusText + '</span>' +
      '</div>' +
      '<p class="muted" style="margin:0.35rem 0 0;font-size:0.88rem;">Lớp ' + escapeHtml(a.class_name) + ' · ' + a.duration_minutes + ' phút</p>' +
      (windowText ? '<p class="muted" style="margin:0.25rem 0 0;font-size:0.84rem;">' + escapeHtml(windowText) + '</p>' : '') +
      '<p class="muted" style="margin:0.25rem 0 0;font-size:0.84rem;">Đã làm: ' + a.attempts_used + '/' + a.max_attempts + ' lượt</p>' +
      score +
    '</div>' +
    '<div style="margin-top:0.75rem;">' + action + review + '</div>' +
  '</div>';
}

function joinFormHtml(profile, inviteCode = '') {
  return '<div class="card stack" style="max-width:520px;">' +
    '<h3 style="margin:0;">Vào lớp bằng mã</h3>' +
    '<p class="muted" style="margin:0;font-size:0.9rem;">Nhập mã lớp do giáo viên cung cấp. Bạn có thể vào nhiều lớp.</p>' +
    '<form id="join-class-form" class="stack">' +
      '<div class="field"><label for="join-code">Mã lớp *</label>' +
        '<input type="text" id="join-code" required maxlength="12" autocomplete="off" style="text-transform:uppercase;" placeholder="VD: K7MQ2XHP" value="' + escapeHtml(inviteCode) + '"></div>' +
      '<div class="field"><label for="join-name">Họ và tên học sinh *</label>' +
        '<input type="text" id="join-name" required maxlength="120" value="' + escapeHtml(profile.name || '') + '" placeholder="VD: Nguyễn Văn An"></div>' +
      '<div class="field"><label for="join-info">Lớp / Trường (tùy chọn)</label>' +
        '<input type="text" id="join-info" maxlength="120" value="' + escapeHtml(profile.info || '') + '" placeholder="VD: 12A1"></div>' +
      '<div><button type="submit" class="btn btn-primary">Vào lớp</button></div>' +
    '</form>' +
  '</div>';
}

async function renderHome(container, inviteCode = '') {
  container.innerHTML = loadingCard('Đang tải danh sách đề...');
  let items;
  try {
    items = await listMyAssignments();
  } catch (err) {
    container.innerHTML = errorCard(friendlyError(err));
    return;
  }
  const profile = loadProfile();

  container.innerHTML = '<div class="stack">' +
    '<div class="card" style="background:linear-gradient(135deg,#1e40af,#2563eb);color:#ffffff;border:none;">' +
      '<h1 style="margin:0;font-size:1.5rem;color:#ffffff;">Đề thi của tôi</h1>' +
      '<p style="margin:0.4rem 0 0;opacity:0.9;font-size:0.95rem;">Chọn đề được giao để bắt đầu làm bài. Bài làm được lưu tự động.</p>' +
    '</div>' +
    // Đến từ link mời: đưa ô vào lớp lên đầu
    (inviteCode ? joinFormHtml(profile, inviteCode) : '') +
    (items.length
      ? '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:1rem;">' + items.map(renderAssignmentCard).join('') + '</div>'
      : '<div class="card muted" style="text-align:center;padding:2rem;">Bạn chưa có đề nào. Hãy nhập mã lớp bên dưới.</div>') +
    (inviteCode ? '' : joinFormHtml(profile)) +
  '</div>';

  container.querySelectorAll('[data-start]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.location.hash = 'student-exam=' + encodeURIComponent(btn.dataset.start);
    });
  });
  container.querySelectorAll('[data-review]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.location.hash = 'exam-result=' + encodeURIComponent(btn.dataset.review);
    });
  });

  container.querySelector('#join-class-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = container.querySelector('#join-code').value.trim();
    const name = container.querySelector('#join-name').value.trim();
    const info = container.querySelector('#join-info').value.trim();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const joined = await joinClass(code, name, info);
      saveProfile({ name, info });
      showToast('Đã vào lớp ' + joined.class_name + '!', 'success');
      if (inviteCode) window.history.replaceState(null, '', window.location.pathname + '#student');
      await renderHome(container);
    } catch (err) {
      showToast(friendlyError(err), 'error');
      submitBtn.disabled = false;
    }
  });
}

/* ==================== LÀM BÀI ==================== */

function stopRun() {
  if (run) {
    clearInterval(run.timerId);
    clearTimeout(run.saveTimer);
    run.submitted = true;
  }
  if (run) {
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  run = null;
}

function onBeforeUnload(event) {
  if (run && !run.submitted) {
    event.preventDefault();
    event.returnValue = '';
  }
}

function onVisibilityChange() {
  if (!run || run.submitted || !document.hidden) return;
  const now = Date.now();
  if (now - run.lastSwitchLog < TAB_SWITCH_COOLDOWN_MS) return;
  run.lastSwitchLog = now;
  logTabSwitch(run.attemptId).catch(() => {});
}

async function startExam(container, assignmentId) {
  if (run && run.assignmentId === assignmentId && !run.submitted) {
    renderTaking(container);
    return;
  }
  stopRun();
  container.innerHTML = loadingCard('Đang mở đề thi...');

  let data;
  try {
    data = await startAttempt(assignmentId);
  } catch (err) {
    container.innerHTML = errorCard(friendlyError(err));
    return;
  }

  // Đáp án chưa kịp gửi ở lần trước mới hơn bản trên server
  const unsent = readUnsent(data.attempt_id);
  const saved = data.answers && typeof data.answers === 'object' ? data.answers : {};

  run = {
    assignmentId,
    attemptId: data.attempt_id,
    title: data.title,
    durationMinutes: data.duration_minutes,
    questions: relabelTaking(data.questions || []),
    answers: { ...saved, ...unsent },
    deadlineMs: Date.parse(data.deadline),
    dirty: Boolean(unsent),
    saving: false,
    savingPromise: null,
    submitting: false,
    submitted: false,
    timerId: null,
    saveTimer: null,
    lastSwitchLog: 0,
    container: null,
    studentName: loadProfile().name || '',
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('visibilitychange', onVisibilityChange);
  renderTaking(container);
  if (run.dirty) scheduleSave();
}

// Đề đảo câu: số câu được nhắc trong đề ("ở Câu 23") đổi theo số đang hiển thị
function relabelTaking(questions) {
  if (!questions.every((q) => Number.isInteger(q.position))) return questions;
  const positions = questions.map((q) => q.position).sort((a, b) => a - b);
  return relabelDisplayed(questions, questions.map((q) => positions.indexOf(q.position)));
}

function renderQuestionCard(q, idx) {
  const body = q.body || {};
  const safeImg = sanitizeImageUrl(body.imageUrl || '');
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

  return '<div class="card stack" id="qcard-' + idx + '">' +
    '<div class="row-between"><strong style="color:#1e40af;">Câu ' + (idx + 1) + ' (' + (Number(q.points) || 1) + ' điểm)</strong></div>' +
    '<div class="question-rich-content" style="line-height:1.65;font-size:1rem;">' + formatRichQuestionHtml(body.text || '') + '</div>' +
    (safeImg ? '<div class="question-figure"><img src="' + safeImg + '" alt="Hình minh họa câu ' + (idx + 1) + '" loading="lazy"></div>' : '') +
    inputHtml +
  '</div>';
}

function renderTaking(container) {
  run.container = container;
  const total = run.questions.length;

  container.innerHTML = '<div class="stack exam-taking-root">' +
    '<div class="card row-between exam-taking-head">' +
      '<div><h2 class="exam-taking-title">' + escapeHtml(run.title) + '</h2>' +
        '<div class="muted" style="font-size:0.85rem;">Thí sinh: <strong>' + escapeHtml(run.studentName) + '</strong> · <span id="save-status">Bài làm được lưu tự động</span></div></div>' +
      '<div class="row" style="gap:0.75rem;align-items:center;">' +
        '<div id="student-timer" style="padding:0.4rem 0.85rem;border-radius:8px;background:#eff6ff;border:1px solid #93c5fd;font-weight:800;font-size:1.1rem;color:#1d4ed8;font-variant-numeric:tabular-nums;">⏱️ --:--</div>' +
        '<button type="button" class="btn btn-primary" id="btn-submit-exam">Nộp bài</button>' +
      '</div>' +
    '</div>' +
    '<div class="exam-taking-layout">' +
      '<div class="stack" id="student-questions-list">' + run.questions.map(renderQuestionCard).join('') + '</div>' +
      '<aside class="exam-progress-sidebar"><div class="card exam-progress-card">' +
        '<div class="exam-progress-summary">' +
          '<div class="exam-progress-head"><div><strong id="exam-progress-text"></strong>' +
          '<div class="muted" id="exam-progress-remaining" style="font-size:0.82rem;"></div></div>' +
          '<button type="button" class="btn btn-outline exam-nav-toggle" id="btn-exam-nav-toggle" aria-expanded="false">Danh sách câu</button></div>' +
          '<div class="exam-progress-track" aria-hidden="true" style="margin-top:0.55rem;"><div id="exam-progress-bar" class="exam-progress-bar"></div></div>' +
        '</div>' +
        '<div class="exam-question-nav">' + run.questions.map((_, i) =>
          '<button type="button" class="exam-progress-dot" data-progress-question="' + i + '" data-jump-question="' + i + '">' + (i + 1) + '</button>').join('') + '</div>' +
      '</div></aside>' +
    '</div>' +
    '<div class="card row-between" style="flex-wrap:wrap;gap:0.75rem;">' +
      '<button type="button" class="btn btn-outline" id="btn-exit-exam">Thoát (làm tiếp sau)</button>' +
      '<button type="button" class="btn btn-primary" id="btn-submit-exam-bottom">✅ Hoàn thành &amp; Nộp bài</button>' +
    '</div>' +
  '</div>';

  const list = container.querySelector('#student-questions-list');
  // Khôi phục đáp án đã lưu
  run.questions.forEach((q) => {
    const value = run.answers[q.id];
    if (q.type === 'multiple_choice') {
      list.querySelectorAll('.stu-mc[data-qid="' + q.id + '"]').forEach((r) => { r.checked = r.value === value; });
    } else if (q.type === 'true_false') {
      list.querySelectorAll('.stu-tf[data-qid="' + q.id + '"]').forEach((r) => {
        const v = value && typeof value === 'object' ? value[r.dataset.subkey] : undefined;
        r.checked = v !== undefined && r.value === String(v);
      });
    } else {
      const input = list.querySelector('.stu-text[data-qid="' + q.id + '"]');
      if (input && typeof value === 'string') input.value = value;
    }
  });

  list.querySelectorAll('.stu-mc').forEach((r) => {
    r.addEventListener('change', () => { if (r.checked) setAnswer(r.dataset.qid, r.value); });
  });
  list.querySelectorAll('.stu-tf').forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      const current = run.answers[r.dataset.qid] && typeof run.answers[r.dataset.qid] === 'object'
        ? { ...run.answers[r.dataset.qid] } : {};
      current[r.dataset.subkey] = r.value === 'true';
      setAnswer(r.dataset.qid, current);
    });
  });
  list.querySelectorAll('.stu-text').forEach((input) => {
    input.addEventListener('input', () => setAnswer(input.dataset.qid, input.value));
  });

  // Điện thoại: danh sách câu là ngăn kéo mở/đóng, tự đóng sau khi chọn câu
  const sidebarEl = container.querySelector('.exam-progress-sidebar');
  const navToggleEl = container.querySelector('#btn-exam-nav-toggle');
  const setNavOpen = (open) => {
    sidebarEl?.classList.toggle('is-open', open);
    navToggleEl?.setAttribute('aria-expanded', String(open));
  };
  navToggleEl?.addEventListener('click', () => setNavOpen(!sidebarEl.classList.contains('is-open')));
  container.querySelectorAll('[data-jump-question]').forEach((btn) => btn.addEventListener('click', () => {
    if (window.matchMedia('(max-width: 959px)').matches) setNavOpen(false);
  }));
  container.querySelectorAll('[data-jump-question]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = list.querySelector('#qcard-' + btn.dataset.jumpQuestion);
      card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  container.querySelector('#btn-submit-exam').addEventListener('click', () => submitNow(false));
  container.querySelector('#btn-submit-exam-bottom').addEventListener('click', () => submitNow(false));
  container.querySelector('#btn-exit-exam').addEventListener('click', async () => {
    if (!confirm('Bài làm đã được lưu tự động. Bạn có thể quay lại làm tiếp trước khi hết giờ. Thoát bây giờ?')) return;
    await flushSave();
    window.location.hash = 'student';
  });

  renderMath(list);
  updateProgressUi();
  tick();
  clearInterval(run.timerId);
  run.timerId = setInterval(tick, 1000);
}

function setAnswer(questionId, value) {
  if (!run || run.submitted) return;
  run.answers[questionId] = value;
  run.dirty = true;
  keepUnsent(run.attemptId, run.answers);
  scheduleSave();
  updateProgressUi();
}

function setSaveStatus(text, isError = false) {
  const el = run?.container?.querySelector('#save-status');
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? '#dc2626' : '';
}

function scheduleSave() {
  clearTimeout(run.saveTimer);
  run.saveTimer = setTimeout(() => { flushSave(); }, SAVE_DEBOUNCE_MS);
}

// Gửi đáp án hiện tại lên server. Trả về true nếu không còn thay đổi chưa lưu.
async function flushSave() {
  if (!run || run.submitted) return true;
  if (run.saving) {
    await run.savingPromise;
    return !run.dirty;
  }
  if (!run.dirty) return true;

  run.dirty = false;
  run.saving = true;
  const snapshot = JSON.parse(JSON.stringify(run.answers));
  const attemptId = run.attemptId;
  run.savingPromise = saveProgress(attemptId, snapshot)
    .then(() => {
      if (run && run.attemptId === attemptId) {
        // Chỉ xóa khi bản tạm đúng là bản vừa gửi: học sinh (hoặc tab khác) có thể đã chọn thêm
        if (JSON.stringify(readUnsent(attemptId)) === JSON.stringify(snapshot)) dropUnsent(attemptId);
        setSaveStatus('Đã lưu lúc ' + new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      }
    })
    .catch((err) => {
      const msg = String(err?.message || '');
      if (/deadline_passed|already_submitted/.test(msg)) {
        dropUnsent(attemptId);
        setSaveStatus(friendlyError(err), true);
        return;
      }
      if (run && run.attemptId === attemptId) {
        run.dirty = true;
        setSaveStatus('Chưa lưu được, đang thử lại...', true);
        clearTimeout(run.saveTimer);
        run.saveTimer = setTimeout(() => { flushSave(); }, 3000);
      }
    })
    .finally(() => {
      if (run && run.attemptId === attemptId) run.saving = false;
    });
  await run.savingPromise;
  return !run || !run.dirty;
}

function updateProgressUi() {
  const container = run?.container;
  if (!container || !run) return;
  const total = run.questions.length;
  const answered = countAnswered();
  const remaining = Math.max(0, total - answered);

  const text = container.querySelector('#exam-progress-text');
  const remainingText = container.querySelector('#exam-progress-remaining');
  const bar = container.querySelector('#exam-progress-bar');
  if (text) text.textContent = 'Đã làm: ' + answered + '/' + total + ' câu';
  if (remainingText) remainingText.textContent = remaining ? 'Còn ' + remaining + ' câu' : 'Đã làm đủ';
  if (bar) bar.style.width = (total ? (answered / total) * 100 : 0) + '%';

  run.questions.forEach((q, idx) => {
    const value = run.answers[q.id];
    const done = isOpenQuestionAnswered(q.type, value);
    container.querySelectorAll('[data-progress-question="' + idx + '"]').forEach((dot) => dot.classList.toggle('is-answered', done));
  });
}

function tick() {
  if (!run || run.submitted || !run.container) return;
  const remain = Math.max(0, Math.floor((run.deadlineMs - Date.now()) / 1000));
  const el = run.container.querySelector('#student-timer');
  if (el) {
    el.textContent = '⏱️ ' + formatDuration(remain);
    if (remain <= 300) {
      el.style.color = '#dc2626';
      el.style.background = '#fef2f2';
    }
  }
  if (remain <= 0 && !run.submitting) {
    showToast('Đã hết thời gian làm bài. Hệ thống tự động nộp bài.', 'info');
    submitNow(true);
  }
}

async function submitNow(auto) {
  if (!run || run.submitting || run.submitted) return;
  if (!auto) {
    const answered = countAnswered();
    const total = run.questions.length;
    const msg = answered < total
      ? 'Bạn mới làm ' + answered + '/' + total + ' câu. Còn ' + (total - answered) + ' câu chưa hoàn thành. Bạn có chắc chắn muốn nộp bài ngay không?'
      : 'Bạn đã trả lời tất cả câu hỏi. Xác nhận nộp bài ngay?';
    if (!confirm(msg)) return;
  }

  const current = run;
  current.submitting = true;
  const container = current.container;
  container?.querySelectorAll('#btn-submit-exam, #btn-submit-exam-bottom').forEach((b) => { b.disabled = true; });

  // Lưu đáp án còn lại trước khi chấm
  for (let i = 0; i < 3; i++) {
    if (await flushSave()) break;
  }

  try {
    const result = await submitAttempt(current.attemptId);
    current.submitted = true;
    dropUnsent(current.attemptId);
    preloadedResults.set(current.attemptId, result);
    clearInterval(current.timerId);
    clearTimeout(current.saveTimer);
    const attemptId = current.attemptId;
    stopRun();
    showToast('Đã nộp bài và chấm điểm!', 'success');
    window.location.hash = 'exam-result=' + encodeURIComponent(attemptId);
  } catch (err) {
    current.submitting = false;
    container?.querySelectorAll('#btn-submit-exam, #btn-submit-exam-bottom').forEach((b) => { b.disabled = false; });
    if (/already_submitted/.test(String(err?.message || ''))) {
      current.submitted = true;
      const attemptId = current.attemptId;
      stopRun();
      window.location.hash = 'exam-result=' + encodeURIComponent(attemptId);
      return;
    }
    showToast(friendlyError(err) + ' Bài làm vẫn được giữ, hãy thử nộp lại.', 'error');
  }
}

/* ==================== KẾT QUẢ ==================== */

async function showResultPage(container, attemptId) {
  stopRun();
  container.innerHTML = loadingCard('Đang tải kết quả...');
  let result = preloadedResults.get(attemptId);
  preloadedResults.delete(attemptId);
  if (!result) {
    try {
      result = await getResult(attemptId);
    } catch (err) {
      container.innerHTML = errorCard(friendlyError(err));
      return;
    }
  }
  // Chỉ lượt đã nộp mới có kết quả, nên lúc này bản tạm không còn cần
  dropUnsent(attemptId);
  renderResultView(container, result);
}

// Chữ cái mà học sinh đã thấy trên màn hình cho một phương án gốc (đề đảo đáp án)
function shownLetter(item, originalLetter) {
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

function formatUserAnswer(item) {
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

function formatCorrectAnswer(item) {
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

function renderResultView(container, result) {
  // Hiện theo đúng thứ tự câu học sinh đã làm (đề có đảo câu)
  const order = Array.isArray(result.question_order) ? result.question_order : [];
  const rank = (item) => { const i = order.indexOf(item.question_id); return i < 0 ? order.length : i; };
  const original = Array.isArray(result.items) ? result.items : [];
  const sorted = [...original].sort((a, b) => rank(a) - rank(b));
  const items = relabelDisplayed(sorted, sorted.map((item) => original.indexOf(item)));
  const showSolutions = items.length > 0 && items[0].answer_key !== undefined;
  const score = Number(result.score) || 0;
  const maxScore = Number(result.max_score) || 0;

  container.innerHTML = '<div class="stack">' +
    '<div class="card stack" style="border:2px solid #16a34a;background:#f0fdf4;">' +
      '<div class="row-between" style="flex-wrap:wrap;gap:1rem;">' +
        '<div>' +
          '<span style="background:#16a34a;color:#fff;padding:0.2rem 0.6rem;border-radius:999px;font-size:0.78rem;font-weight:700;">ĐÃ NỘP BÀI</span>' +
          '<h2 style="margin:0.4rem 0 0;">' + escapeHtml(result.student_name || '') + '</h2>' +
          '<p class="muted" style="margin:0.25rem 0 0;">Đề thi: <strong>' + escapeHtml(result.exam_title || '') + '</strong>' +
            (result.submitted_at ? ' · Nộp lúc: ' + formatDateTime(result.submitted_at) : '') + '</p>' +
        '</div>' +
        '<div style="text-align:right;">' +
          '<div style="font-size:0.85rem;color:#15803d;font-weight:700;">TỔNG ĐIỂM</div>' +
          '<div style="font-size:2rem;font-weight:800;color:#15803d;">' + score.toFixed(2) +
            ' <span style="font-size:1.1rem;font-weight:500;">/ ' + maxScore.toFixed(2) + ' đ</span></div>' +
        '</div>' +
      '</div>' +
      '<div><button type="button" class="btn btn-primary" id="btn-back-exam-list">← Quay về danh sách đề</button></div>' +
    '</div>' +
    (items.length ? '<div class="stack">' + items.map((item, idx) => renderResultItem(item, idx, showSolutions)).join('') + '</div>' : '<div class="card muted" style="text-align:center;">Giáo viên chỉ công bố tổng điểm cho đề này.</div>') +
  '</div>';

  renderMath(container);
  container.querySelector('#btn-back-exam-list').addEventListener('click', () => {
    window.location.hash = 'student';
  });
}

function renderResultItem(item, idx, showSolutions) {
  const badge = item.is_correct === true
    ? { color: '#16a34a', text: '✓ Đúng (+' + item.earned + 'đ)' }
    : item.is_correct === false
      ? { color: '#dc2626', text: '✗ Chưa đúng (+' + item.earned + '/' + item.points + 'đ)' }
      : item.manual
        ? { color: '#16a34a', text: 'Giáo viên chấm: ' + item.earned + '/' + item.points + 'đ' }
        : { color: '#ca8a04', text: 'Chờ giáo viên chấm tự luận' };
  const body = item.body || {};
  const safeImg = sanitizeImageUrl(body.imageUrl || '');
  const safeExpImg = sanitizeImageUrl(item.explanation_image || '');
  const hasExplanation = Boolean(item.explanation) || Boolean(safeExpImg);

  return '<div class="card stack" style="border-left:4px solid ' + badge.color + ';">' +
    '<div class="row-between" style="flex-wrap:wrap;gap:0.5rem;"><strong>Câu ' + (idx + 1) + '</strong>' +
      '<span style="font-weight:700;color:' + badge.color + ';font-size:0.9rem;">' + badge.text + '</span></div>' +
    '<div class="question-rich-content">' + formatRichQuestionHtml(body.text || '') + '</div>' +
    (safeImg ? '<div class="question-figure"><img src="' + safeImg + '" alt="Hình câu ' + (idx + 1) + '"></div>' : '') +
    '<div style="font-size:0.92rem;padding:0.6rem 0.8rem;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;">' +
      '<div><strong>Bài làm của bạn:</strong> ' + formatUserAnswer(item) + '</div>' +
      (showSolutions && item.type !== 'essay'
        ? '<div style="margin-top:0.25rem;color:#15803d;"><strong>Đáp án đúng:</strong> ' + formatCorrectAnswer(item) + '</div>'
        : '') +
    '</div>' +
    (showSolutions && hasExplanation
      ? '<div style="padding:0.75rem;border-radius:8px;background:#ecfdf5;border:1px solid #a7f3d0;font-size:0.92rem;line-height:1.6;">' +
          '<strong style="color:#065f46;">💡 Lời giải chi tiết:</strong>' +
          optionLetterNote(item) +
          (item.explanation ? '<div style="margin-top:0.25rem;">' + formatRichQuestionHtml(item.explanation) + '</div>' : '') +
          (safeExpImg ? '<div class="question-figure" style="margin-top:0.5rem;"><img src="' + safeExpImg + '" alt="Hình lời giải câu ' + (idx + 1) + '" loading="lazy"></div>' : '') +
        '</div>'
      : '') +
  '</div>';
}
