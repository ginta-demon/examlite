// Màn hình học sinh: vào lớp bằng mã, làm bài (đáp án lưu tự động lên server), nộp và xem kết quả.
// Điểm do server chấm. Trình duyệt chỉ hiển thị.
import {
  joinClass, listMyAssignments, startAttempt, saveProgress,
  logTabSwitch, submitAttempt, getResult, friendlyError, getRedo,
  getStudentAccount, createStudentAccount, createSeparateStudentAccount, signInStudent, signOutStudent,
  getPhotoContext, loadAnswerPhotos,
} from './store.js';
import { createPhotoBox, photoThumb, openPhoto } from './answer-photos.js';
import { canPickExempt, settlePick, pickWarning, PICK_MAX_MS } from './leave-exempt.js';
import { accountBarHtml, bindAccountBar } from './student-account.js';
import { renderRedoPage } from './redo-view.js';
import { sanitizeImageUrl } from './parser.js';
import {
  isAnswered, renderQuestionCard, arrangeResultItems, formatUserAnswer, formatCorrectAnswer, explanationHtml, redoBoxHtml,
} from './question-card.js';
import { relabelDisplayed } from './question-refs.js';
import { keepUnsent, readUnsent, dropUnsent } from './answer-backup.js';
import {
  escapeHtml, formatRichQuestionHtml, renderMath, formatDuration, formatDateTime, showToast,
} from './ui-helpers.js';

const PROFILE_KEY = 'examlite_student_profile_v2';
const SAVE_DEBOUNCE_MS = 800;
const TAB_SWITCH_COOLDOWN_MS = 3000;
// Thời gian miễn đếm rời trang khi mở máy ảnh, ghi lại trên máy để đóng tab rồi mở lại vẫn bị tính
const pickKey = (attemptId) => 'examlite_photo_pick_' + attemptId;

// Lượt làm bài đang mở trong trình duyệt (chỉ một lượt tại một thời điểm)
let run = null;
// Đề học sinh vừa bấm nút để vào làm (khác với việc tải lại địa chỉ của đề)
let startRequested = null;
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

function removeProfile() {
  try {
    localStorage.removeItem(PROFILE_KEY);
  } catch {
    // Trình duyệt chặn lưu trữ thì cũng không có hồ sơ nào để xóa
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

// Câu tự luận có ảnh cũng là đã làm
function isDone(q) {
  return isAnswered(q.type, run.answers[q.id]) || (run.photoBoxes.get(q.id)?.count() || 0) > 0;
}

function readPick(attemptId) {
  try {
    return { usedMs: 0, hiddenAt: 0, ...JSON.parse(localStorage.getItem(pickKey(attemptId)) || '{}') };
  } catch {
    return { usedMs: 0, hiddenAt: 0 };
  }
}

function writePick(attemptId, usedMs, hiddenAt) {
  try {
    localStorage.setItem(pickKey(attemptId), JSON.stringify({ usedMs, hiddenAt }));
  } catch {
    // Trình duyệt chặn lưu trữ: chỉ giới hạn được trong lúc trang còn mở
  }
}

// Kết thúc lần ẩn trang do mở máy ảnh (quay lại trang, hoặc mở lại đề sau khi tab bị đóng)
function endPickExemption(current) {
  if (!current.pickHiddenAt) return;
  const { counted, usedMs } = settlePick(Date.now() - current.pickHiddenAt, current.pickUsedMs);
  current.pickUsedMs = usedMs;
  current.pickHiddenAt = 0;
  current.pickStartedAt = 0; // mỗi lần bấm nút ảnh chỉ được miễn một lần ẩn trang
  writePick(current.attemptId, usedMs, 0);
  if (counted && !current.away) countLeave(current);
}

// Bài đã nộp thì không cần nhớ thời gian mở máy ảnh nữa
function forgetPick(attemptId) {
  try {
    localStorage.removeItem(pickKey(attemptId));
  } catch {
    // Không ảnh hưởng gì
  }
}

function countAnswered() {
  if (!run) return 0;
  return run.questions.filter(isDone).length;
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
  const redoMatch = hash.match(/^#redo=(.+)$/);
  if (redoMatch) {
    await renderRedoPage(container, decodeURIComponent(redoMatch[1]));
    return;
  }
  // Link mời của giáo viên: điền sẵn mã lớp
  const invite = hash.match(/^#student-join=([A-Za-z0-9]{4,12})$/);
  await renderHome(container, invite ? invite[1].toUpperCase() : '');
}

/* ==================== TRANG CHỦ: DANH SÁCH ĐỀ & VÀO LỚP ==================== */

// Quy định giáo viên đặt, báo trước khi học sinh bắt đầu (database cũ không trả các trường này)
function rulesNote(a) {
  const lines = [];
  if (a.needs_password && !a.in_progress_attempt_id && a.can_start) lines.push('🔒 Cần mật khẩu vào thi');
  const max = a.max_tab_switches ?? null;
  if (max !== null && a.status !== 'closed') {
    lines.push(max === 0
      ? '⚠️ Cấm rời trang: chỉ rời một lần là bài tự nộp'
      : '⚠️ Rời trang quá ' + max + ' lần là bài tự nộp');
  }
  return lines.map((text) => '<p class="exam-rule-note">' + text + '</p>').join('');
}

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
      rulesNote(a) +
    '</div>' +
    '<div style="margin-top:0.75rem;">' + action + review + '</div>' +
  '</div>';
}

function joinFormHtml(profile, inviteCode = '', offerSignIn = false) {
  return '<div class="card stack" style="max-width:520px;">' +
    '<h3 style="margin:0;">Vào lớp bằng mã</h3>' +
    '<p class="muted" style="margin:0;font-size:0.9rem;">Nhập mã lớp do giáo viên cung cấp. Bạn có thể vào nhiều lớp.</p>' +
    (offerSignIn
      ? '<p style="margin:0;font-size:0.9rem;">Đã có tài khoản? <button type="button" id="join-have-account" ' +
        'style="background:none;border:none;padding:0.25rem 0;font:inherit;color:#1d4ed8;text-decoration:underline;cursor:pointer;">Đăng nhập</button> trước khi vào lớp.</p>'
      : '') +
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
  const account = await getStudentAccount().catch(() => null);
  const profile = loadProfile();
  // Người mới (chưa đăng nhập, chưa có đề, chưa từng vào lớp trên máy này): ô vào lớp lên trước
  const isNew = !account && !items.length && !profile.name;
  const cards = items.length
    ? '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:1rem;">' + items.map(renderAssignmentCard).join('') + '</div>'
    : '<div class="card muted" style="text-align:center;padding:2rem;">' +
      (inviteCode ? 'Chưa có đề nào được giao cho bạn.' : 'Bạn chưa có đề nào. Hãy nhập mã lớp bên dưới.') + '</div>';

  container.innerHTML = '<div class="stack">' +
    '<div class="card" style="background:linear-gradient(135deg,#1e40af,#2563eb);color:#ffffff;border:none;">' +
      '<h1 style="margin:0;font-size:1.5rem;color:#ffffff;">Đề thi của tôi</h1>' +
      '<p style="margin:0.4rem 0 0;opacity:0.9;font-size:0.95rem;">Chọn đề được giao để bắt đầu làm bài. Bài làm được lưu tự động.</p>' +
    '</div>' +
    (isNew
      ? joinFormHtml(profile, inviteCode, true) + accountBarHtml(account)
      : accountBarHtml(account) +
        // Đến từ link mời: đưa ô vào lớp lên đầu
        (inviteCode ? joinFormHtml(profile, inviteCode) : '') +
        cards +
        (inviteCode ? '' : joinFormHtml(profile))) +
  '</div>';

  container.querySelector('#join-have-account')?.addEventListener('click', () => {
    const box = container.querySelector('#account-form-box');
    if (box.querySelector('#account-form')?.dataset.mode !== 'login') container.querySelector('[data-account="login"]').click();
    const field = box.querySelector('#account-username');
    field.scrollIntoView({ block: 'center' });
    field.focus();
  });
  bindAccountBar(container, {
    api: { createStudentAccount, createSeparateStudentAccount, signInStudent, signOutStudent, friendlyError },
    account,
    // Đã vào lớp nhưng chưa có đề nào đang mở cũng là có dữ liệu trên máy
    hasWork: items.length > 0 || Boolean(profile.name),
    ownerName: profile.name || '',
    onChange: async (action) => {
      // Máy dùng chung: không để họ tên của người trước lại cho người sau
      if (action !== 'create') {
        removeProfile();
        preloadedResults.clear();
      }
      await renderHome(container, inviteCode);
    },
  });
  container.querySelectorAll('[data-start]').forEach((btn) => {
    btn.addEventListener('click', () => {
      startRequested = btn.dataset.start;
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
  if (run) leaveScreen(run);
  run?.wakeLock?.release().catch(() => {});
  if (run) {
    clearInterval(run.timerId);
    clearTimeout(run.saveTimer);
    run.submitted = true;
  }
  if (run) {
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('hashchange', onHashChange);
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
  if (!run || run.submitted) return;
  if (document.hidden) {
    if (run.pickStartedAt && Date.now() - run.pickStartedAt < PICK_MAX_MS && canPickExempt(run.pickUsedMs)) {
      run.pickHiddenAt = Date.now();
      writePick(run.attemptId, run.pickUsedMs, run.pickHiddenAt);
    } else if (!run.away) countLeave(run);
  } else {
    endPickExemption(run);
    showLeaveWarning(run);
    keepScreenOn(run);
  }
}

// Bấm logo hay sang trang quản trị: lượt làm vẫn mở nhưng học sinh đã rời màn làm bài
function onHashChange() {
  if (run && !run.submitted && !window.location.hash.startsWith('#student-exam=')) leaveScreen(run);
}

// Đề giới hạn rời trang: rời màn làm bài trong ứng dụng cũng tính, mỗi lần rời tính một lần
function leaveScreen(current) {
  if (current.away || current.done || current.maxTabSwitches === null) return;
  current.away = true;
  countLeave(current);
}

// Màn hình điện thoại tự tắt khi đang giải ra giấy cũng là rời trang, nên giữ màn hình sáng
async function keepScreenOn(current) {
  if (current.maxTabSwitches === null || document.hidden) return;
  if (current.wakeLock && !current.wakeLock.released) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (run !== current) {
      lock.release().catch(() => {});
      return;
    }
    current.wakeLock = lock;
    current.screenHeld = true;
  } catch {
    current.screenHeld = false; // trình duyệt không hỗ trợ hoặc đang tiết kiệm pin
  }
  updateLeaveBanner(current);
}

/* ==================== RỜI TRANG ==================== */

function countLeave(current) {
  const now = Date.now();
  if (now - current.lastSwitchLog < TAB_SWITCH_COOLDOWN_MS) return;
  current.lastSwitchLog = now;
  reportLeave(current);
}

// Mất mạng thì gửi khi có mạng lại. Lỗi khác không gửi lại để tránh đếm một lần thành hai.
function reportLeave(current) {
  if (current.done) return;
  if (navigator.onLine === false) {
    window.addEventListener('online', () => reportLeave(current), { once: true });
    return;
  }
  // Chỉ gửi kèm các câu chưa được xác nhận đã lưu, để không đè đáp án mới hơn (mở trên hai máy)
  let unsaved;
  if (current.maxTabSwitches !== null) {
    const changed = Object.entries(current.answers)
      .filter(([id, value]) => JSON.stringify(value) !== JSON.stringify(current.saved[id]));
    if (changed.length) unsaved = Object.fromEntries(changed);
  }
  logTabSwitch(current.attemptId, unsaved, current.rev).then((res) => {
    if (!res) return;
    if (res.submitted) {
      // Học sinh đang tự nộp thì luồng nộp bài tự lo
      if (res.max_tab_switches !== null && !current.submitting) {
        endedByServer(current, res.tab_switches > res.max_tab_switches
          ? 'Bạn rời trang quá số lần cho phép nên bài đã được nộp.'
          : 'Bài làm đã được nộp.');
      }
      return;
    }
    if (res.max_tab_switches === null) return;
    current.maxTabSwitches = res.max_tab_switches;
    current.tabSwitches = res.tab_switches;
    current.pendingWarning = true;
    updateLeaveBanner(current);
    if (!document.hidden) showLeaveWarning(current);
  }).catch(() => {});
}

function leaveBannerText(current) {
  const max = current.maxTabSwitches;
  return '⚠️ Chuyển tab, chuyển ứng dụng, khóa màn hình, tải lại hay thoát trang đều tính là rời trang. ' +
    (max === 0
      ? 'Đề này không cho rời trang: rời một lần là bài tự nộp.'
      : 'Đã rời ' + current.tabSwitches + '/' + max + ' lần, quá ' + max + ' lần là bài tự nộp.') +
    (current.screenHeld === false ? ' Máy này không giữ được màn hình sáng: hãy tắt tự khóa màn hình.' : '');
}

function updateLeaveBanner(current) {
  const el = current.container?.querySelector('#leave-warning');
  if (el) el.textContent = leaveBannerText(current);
}

function showLeaveWarning(current) {
  if (!current.pendingWarning) return;
  current.pendingWarning = false;
  const left = current.maxTabSwitches - current.tabSwitches;
  showToast('Bạn vừa rời trang làm bài (lần ' + current.tabSwitches + '/' + current.maxTabSwitches + '). ' +
    (left > 0 ? 'Còn được rời ' + left + ' lần.' : 'Rời thêm một lần nữa là bài tự nộp.'), 'error');
}

// Server đã nộp bài (vượt số lần rời trang, hoặc nộp từ nơi khác)
function endedByServer(current, message) {
  if (current.done) return;
  current.done = true;
  current.submitted = true;
  dropUnsent(current.attemptId);
  forgetPick(current.attemptId);
  showToast(message, 'info');
  if (run === current) {
    stopRun();
    window.location.hash = 'exam-result=' + encodeURIComponent(current.attemptId);
  } else if (window.location.hash === '#student') {
    // Học sinh đã thoát ra: vẽ lại danh sách để không còn nút "Tiếp tục làm bài"
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}

function renderPasswordForm(container, assignmentId, wrong) {
  container.innerHTML = '<form id="exam-password-form" class="card stack" style="max-width:420px;margin-inline:auto;">' +
    '<h2 style="margin:0;">🔒 Đề này cần mật khẩu</h2>' +
    '<p class="muted" style="margin:0;">Giáo viên sẽ cho mật khẩu khi đến giờ thi.</p>' +
    '<div class="field"><label for="exam-password">Mật khẩu vào thi</label>' +
      '<input type="text" id="exam-password" maxlength="40" required autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
    (wrong ? '<p role="alert" style="margin:0;color:#dc2626;">' + escapeHtml(friendlyError('wrong_password')) + '</p>' : '') +
    '<button type="submit" class="btn btn-primary">Vào thi</button>' +
    '<a href="#student">← Quay lại</a></form>';
  const input = container.querySelector('#exam-password');
  input.focus();
  container.querySelector('#exam-password-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const password = input.value.trim();
    if (password) startExam(container, assignmentId, password);
  });
}

// Lượt mới chỉ mở khi học sinh bấm nút: tải lại địa chỉ đề sau khi bài đã nộp
// (hết giờ, rời trang quá số lần) không được tự ăn mất một lượt
async function finishedBefore(assignmentId) {
  try {
    const item = (await listMyAssignments()).find((x) => x.assignment_id === assignmentId);
    return item && !item.in_progress_attempt_id && item.can_start && item.attempts_used > 0 ? item : null;
  } catch {
    return null;
  }
}

function renderNewAttemptConfirm(container, item) {
  container.innerHTML = '<div class="card stack" style="max-width:480px;margin-inline:auto;">' +
    '<h2 style="margin:0;">' + escapeHtml(item.title) + '</h2>' +
    '<p style="margin:0;">Lượt làm trước đã kết thúc. Bạn còn ' + (item.max_attempts - item.attempts_used) + ' lượt.</p>' +
    rulesNote(item) +
    '<button type="button" class="btn btn-primary" id="btn-new-attempt">Làm lượt mới</button>' +
    (item.last_attempt_id
      ? '<a class="btn btn-outline" href="#exam-result=' + encodeURIComponent(item.last_attempt_id) + '">Xem kết quả gần nhất</a>'
      : '') +
    '<a href="#student">← Quay lại</a></div>';
  container.querySelector('#btn-new-attempt').addEventListener('click', () => {
    startRequested = item.assignment_id;
    startExam(container, item.assignment_id);
  });
}

async function startExam(container, assignmentId, password) {
  if (run && run.assignmentId === assignmentId && !run.submitted) {
    renderTaking(container);
    return;
  }
  stopRun();
  container.innerHTML = loadingCard('Đang mở đề thi...');

  const requested = password !== undefined || startRequested === assignmentId;
  startRequested = null;
  if (!requested) {
    const item = await finishedBefore(assignmentId);
    if (item) {
      renderNewAttemptConfirm(container, item);
      return;
    }
  }

  let data;
  try {
    data = await startAttempt(assignmentId, password);
  } catch (err) {
    const message = String(err?.message || '');
    if (/password_required|wrong_password/.test(message)) {
      renderPasswordForm(container, assignmentId, message.includes('wrong_password'));
      return;
    }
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
    maxTabSwitches: data.max_tab_switches ?? null,
    // Database đã chạy migration kiểm soát thi mới trả trường này (kể cả khi là null)
    hasExamControls: data.max_tab_switches !== undefined,
    saved: { ...saved }, // đáp án server đã xác nhận
    // Đếm tiếp từ mốc server đang giữ: máy này có đồng hồ chậm hơn máy trước vẫn gửi được câu mới
    rev: unsent ? Math.max(Date.now(), Number(data.answers_rev || 0) + 1) : Number(data.answers_rev || 0),
    away: false,
    wakeLock: null,
    screenHeld: undefined,
    tabSwitches: data.tab_switches || 0,
    pendingWarning: false,
    photoBoxes: new Map(), // câu tự luận -> khung ảnh, giữ lại khi vẽ lại màn làm bài
    photoContext: undefined, // undefined: chưa hỏi; null: database chưa có chức năng ảnh
    pickStartedAt: 0,
    pickHiddenAt: readPick(data.attempt_id).hiddenAt,
    pickUsedMs: readPick(data.attempt_id).usedMs,
    done: false,
    container: null,
    studentName: loadProfile().name || '',
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('hashchange', onHashChange);
  renderTaking(container);
  if (run.dirty) scheduleSave();
  endPickExemption(run); // tab bị đóng giữa lúc chụp ảnh: giờ mới tính
}

// Đề đảo câu: số câu được nhắc trong đề ("ở Câu 23") đổi theo số đang hiển thị
function relabelTaking(questions) {
  if (!questions.every((q) => Number.isInteger(q.position))) return questions;
  const positions = questions.map((q) => q.position).sort((a, b) => a - b);
  return relabelDisplayed(questions, questions.map((q) => positions.indexOf(q.position)));
}

function renderTaking(container) {
  run.container = container;
  run.away = false;
  keepScreenOn(run);
  const total = run.questions.length;

  container.innerHTML = '<div class="stack exam-taking-root">' +
    '<div class="card row-between exam-taking-head">' +
      '<div><h2 class="exam-taking-title">' + escapeHtml(run.title) + '</h2>' +
        '<div class="muted" style="font-size:0.85rem;">' +
          // Đăng nhập trên máy khác thì máy này chưa lưu họ tên
          (run.studentName ? 'Thí sinh: <strong>' + escapeHtml(run.studentName) + '</strong> · ' : '') +
          '<span id="save-status">Bài làm được lưu tự động</span></div></div>' +
      '<div class="row" style="gap:0.75rem;align-items:center;">' +
        '<div id="student-timer" style="padding:0.4rem 0.85rem;border-radius:8px;background:#eff6ff;border:1px solid #93c5fd;font-weight:800;font-size:1.1rem;color:#1d4ed8;font-variant-numeric:tabular-nums;">⏱️ --:--</div>' +
        '<button type="button" class="btn btn-primary" id="btn-submit-exam">Nộp bài</button>' +
      '</div>' +
    '</div>' +
    (run.maxTabSwitches !== null
      ? '<div id="leave-warning" class="card leave-warning" role="status">' + escapeHtml(leaveBannerText(run)) + '</div>'
      : '') +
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
    const counted = run.maxTabSwitches === null ? '' : 'Đề này giới hạn số lần rời trang nên thoát ra cũng tính một lần. ';
    if (!confirm('Bài làm đã được lưu tự động. Bạn có thể quay lại làm tiếp trước khi hết giờ. ' + counted + 'Thoát bây giờ?')) return;
    await flushSave();
    window.location.hash = 'student';
  });

  renderMath(list);
  mountPhotoBoxes(run, list);
  updateProgressUi();
  tick();
  clearInterval(run.timerId);
  run.timerId = setInterval(tick, 1000);
}

// Thêm khung chụp ảnh dưới mỗi câu tự luận
async function mountPhotoBoxes(current, list) {
  const essays = current.questions.map((q, idx) => ({ q, idx })).filter(({ q }) => q.type === 'essay');
  if (!essays.length || current.photoContext === null) return;
  const cards = essays.map(({ idx }) => list.querySelector('#qcard-' + idx));
  if (!current.photoContext) {
    try {
      current.photoContext = await getPhotoContext(current.attemptId);
    } catch {
      if (run !== current) return;
      cards.forEach((card) => {
        const note = document.createElement('button');
        note.type = 'button';
        note.className = 'btn btn-outline';
        note.textContent = 'Chưa tải được phần ảnh bài giải. Bấm để thử lại';
        note.addEventListener('click', () => {
          list.querySelectorAll('.photo-retry').forEach((n) => n.remove());
          mountPhotoBoxes(current, list);
        });
        note.classList.add('photo-retry');
        card?.append(note);
      });
      return;
    }
  }
  if (run !== current || !current.photoContext || !list.isConnected) return;
  essays.forEach(({ q }, i) => {
    let box = current.photoBoxes.get(q.id);
    if (!box) {
      box = createPhotoBox({
        folder: current.photoContext.prefix + '/' + q.id,
        max: current.photoContext.max_photos,
        onChange: () => { if (run === current) updateProgressUi(); },
        onPick: () => { current.pickStartedAt = Date.now(); },
        limitNote: () => (current.maxTabSwitches === null ? '' : pickWarning(current.pickUsedMs)),
        // Đóng hộp chọn file mà trang không hề bị ẩn (máy tính) thì thôi miễn trừ
        onPickEnd: () => { current.pickStartedAt = 0; },
      });
      current.photoBoxes.set(q.id, box);
    }
    cards[i]?.append(box.element);
  });
  updateProgressUi();
}

// Đợi ảnh đang tải lên xong trước khi nộp (quá lâu thì thôi)
async function photosSettled(current, timeoutMs) {
  const end = Date.now() + timeoutMs;
  const busy = () => [...current.photoBoxes.values()].some((box) => box.busy());
  while (busy() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 200));
  return !busy();
}

function setAnswer(questionId, value) {
  if (!run || run.submitted) return;
  run.answers[questionId] = value;
  run.rev = Math.max(run.rev + 1, Date.now());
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
  run.savingPromise = saveProgress(attemptId, snapshot, run.hasExamControls ? run.rev : undefined)
    .then((res) => {
      if (run && run.attemptId === attemptId) {
        run.saved = snapshot;
        applyDeadline(run, res);
        // Chỉ xóa khi bản tạm đúng là bản vừa gửi: học sinh (hoặc tab khác) có thể đã chọn thêm
        if (JSON.stringify(readUnsent(attemptId)) === JSON.stringify(snapshot)) dropUnsent(attemptId);
        setSaveStatus('Đã lưu lúc ' + new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      }
    })
    .catch((err) => {
      const msg = String(err?.message || '');
      if (/already_submitted/.test(msg) && run && run.attemptId === attemptId && !run.submitting) {
        endedByServer(run, friendlyError(err));
        return;
      }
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
    const done = isDone(q);
    container.querySelectorAll('[data-progress-question="' + idx + '"]').forEach((dot) => dot.classList.toggle('is-answered', done));
  });
}

// Giáo viên gia hạn giữa giờ: server trả hạn mới khi lưu bài
function applyDeadline(current, res) {
  const next = Date.parse(res?.deadline);
  if (!(next > current.deadlineMs + 1000)) return;
  current.deadlineMs = next;
  const el = current.container?.querySelector('#student-timer');
  if (el) {
    el.style.color = '#1d4ed8';
    el.style.background = '#eff6ff';
  }
  showToast('Giáo viên đã gia hạn giờ làm bài cho bạn.', 'success');
  tick();
}

// Hết giờ trên máy: hỏi lại server (không ghi đáp án) rồi mới nộp
async function onTimeUp(current) {
  current.checkingDeadline = true;
  try {
    const res = await Promise.race([
      saveProgress(current.attemptId, null),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
    if (run === current) applyDeadline(current, res);
  } catch {
    // Database cũ, mất mạng hoặc bài đã nộp: cứ nộp như bình thường
  }
  current.checkingDeadline = false;
  if (run !== current || Date.now() < current.deadlineMs) return;
  showToast('Đã hết thời gian làm bài. Hệ thống tự động nộp bài.', 'info');
  submitNow(true);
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
  if (remain <= 0 && !run.submitting && !run.checkingDeadline) onTimeUp(run);
}

async function submitNow(auto) {
  if (!run || run.submitting || run.submitted) return;
  const current = run;
  current.submitting = true;
  const buttons = () => current.container?.querySelectorAll('#btn-submit-exam, #btn-submit-exam-bottom') || [];
  const release = () => {
    current.submitting = false;
    buttons().forEach((b) => { b.disabled = false; });
  };
  buttons().forEach((b) => { b.disabled = true; });

  // Ảnh đang tải phải lên xong trước khi nộp: nộp rồi thì máy chủ không nhận thêm
  if ([...current.photoBoxes.values()].some((box) => box.busy())) {
    showToast('Đang tải ảnh bài giải, vui lòng đợi…', 'info');
    // Không đợi quá giờ làm bài: hết giờ thì máy chủ không nhận ảnh nữa
    const done = await photosSettled(current, auto ? 15000 : Math.min(60000, Math.max(5000, current.deadlineMs - Date.now())));
    if (run !== current || current.done) return;
    if (!done && !auto && !confirm('Có ảnh bài giải chưa tải lên xong. Nộp bài ngay mà không có ảnh đó?')) {
      release();
      return;
    }
  }

  if (!auto) {
    if ([...current.photoBoxes.values()].some((box) => box.failed())
      && !confirm('Có ảnh bài giải chưa tải lên được và sẽ không được chấm. Vẫn nộp bài?')) {
      release();
      return;
    }
    const answered = countAnswered();
    const total = run.questions.length;
    const msg = answered < total
      ? 'Bạn mới làm ' + answered + '/' + total + ' câu. Còn ' + (total - answered) + ' câu chưa hoàn thành. Bạn có chắc chắn muốn nộp bài ngay không?'
      : 'Bạn đã trả lời tất cả câu hỏi. Xác nhận nộp bài ngay?';
    if (!confirm(msg)) {
      release();
      return;
    }
  }

  // Lưu đáp án còn lại trước khi chấm
  for (let i = 0; i < 3; i++) {
    if (await flushSave()) break;
  }

  try {
    const result = await submitAttempt(current.attemptId);
    current.submitted = true;
    current.done = true;
    dropUnsent(current.attemptId);
    forgetPick(current.attemptId);
    preloadedResults.set(current.attemptId, result);
    clearInterval(current.timerId);
    clearTimeout(current.saveTimer);
    const attemptId = current.attemptId;
    stopRun();
    showToast('Đã nộp bài và chấm điểm!', 'success');
    window.location.hash = 'exam-result=' + encodeURIComponent(attemptId);
  } catch (err) {
    release();
    if (/already_submitted/.test(String(err?.message || ''))) {
      current.submitted = true;
      current.done = true;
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

function renderResultView(container, result) {
  const items = arrangeResultItems(result);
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
    '<div id="redo-box"></div>' +
    (items.length ? '<div class="stack">' + items.map((item, idx) => renderResultItem(item, idx, showSolutions)).join('') + '</div>' : '<div class="card muted" style="text-align:center;">Giáo viên chỉ công bố tổng điểm cho đề này.</div>') +
  '</div>';

  renderMath(container);
  container.querySelector('#btn-back-exam-list').addEventListener('click', () => {
    window.location.hash = 'student';
  });
  showRedoBox(container, result);
  showResultPhotos(container, result, items);
}

// Ảnh bài giải kèm dấu chấm của giáo viên
async function showResultPhotos(container, result, items) {
  if (!result.photo_prefix) return;
  await Promise.all(items.filter((item) => item.type === 'essay').map(async (item) => {
    const box = container.querySelector('[data-photos-of="' + item.question_id + '"]');
    if (!box) return;
    try {
      const photos = await loadAnswerPhotos(result.photo_prefix + '/' + item.question_id);
      if (!box.isConnected) return;
      const answer = container.querySelector('[data-answer-of="' + item.question_id + '"]');
      if (answer && photos.length && !String(item.user_answer || '').trim()) answer.textContent = '(Bài làm trong ảnh bên dưới)';
      box.replaceChildren(...photos.map((photo) => {
        const marks = item.feedback?.marks?.[photo.name] || [];
        return photoThumb(photo.url, marks, () => openPhoto(photo.url, { marks }));
      }));
    } catch {
      box.textContent = 'Chưa tải được ảnh bài giải. Hãy tải lại trang.';
    }
  }));
}

// Ô "Làm lại câu sai". Lỗi (ví dụ server chưa có chức năng này) thì bỏ qua, trang kết quả vẫn dùng được.
async function showRedoBox(container, result) {
  const box = container.querySelector('#redo-box');
  const hasWrong = (result.items || []).some((item) => item.type !== 'essay' && item.is_correct === false);
  if (!box || !hasWrong) return;
  let redo;
  try {
    redo = await getRedo(result.attempt_id);
  } catch {
    return;
  }
  if (box.isConnected) box.innerHTML = redoBoxHtml(result.attempt_id, redo);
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

  return '<div class="card stack" style="border-left:4px solid ' + badge.color + ';">' +
    '<div class="row-between" style="flex-wrap:wrap;gap:0.5rem;"><strong>Câu ' + (idx + 1) + '</strong>' +
      '<span style="font-weight:700;color:' + badge.color + ';font-size:0.9rem;">' + badge.text + '</span></div>' +
    '<div class="question-rich-content">' + formatRichQuestionHtml(body.text || '') + '</div>' +
    (safeImg ? '<div class="question-figure"><img src="' + safeImg + '" alt="Hình câu ' + (idx + 1) + '"></div>' : '') +
    '<div style="font-size:0.92rem;padding:0.6rem 0.8rem;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;">' +
      '<div><strong>Bài làm của bạn:</strong> <span data-answer-of="' + escapeHtml(item.question_id) + '">' + formatUserAnswer(item) + '</span></div>' +
      (showSolutions && item.type !== 'essay'
        ? '<div style="margin-top:0.25rem;color:#15803d;"><strong>Đáp án đúng:</strong> ' + formatCorrectAnswer(item) + '</div>'
        : '') +
    '</div>' +
    (item.type === 'essay' ? essayFeedbackHtml(item) : '') +
    (showSolutions ? explanationHtml(item, idx) : '') +
  '</div>';
}

function essayFeedbackHtml(item) {
  const comment = String(item.feedback?.comment || '').trim();
  return '<div class="photo-list" data-photos-of="' + escapeHtml(item.question_id) + '"></div>' +
    (comment ? '<div class="teacher-comment"><strong>Nhận xét của giáo viên:</strong> ' + escapeHtml(comment) + '</div>' : '');
}
