import {
  getTeacher as getCurrentAdmin,
  signInTeacher,
  signUpTeacher,
  signOutTeacher as signOutAdmin,
  friendlyError,
  listExams,
  getTeacherAccessToken,
  listBankQuestions,
  addBankQuestion,
  deleteBankQuestion,
  saveExam,
  deleteExam,
  listClasses,
  createClass,
  deleteClass,
  listRoster,
  listAssignments,
  listAssignmentRules,
  assignExam,
  unassignExam,
  listAttempts,
  getAttemptDetail,
  gradeAttempt,
  listExamAnswerPhotos,
  getPhotoUsage,
  removeAnswerPhotos,
  getExamStats,
  getItemAnalysis,
  getRedoStats,
  getMyPlan,
  redeemLicense,
  requestPasswordReset,
} from './store.js';
import { freeFeatures, proFeatures, proPriceHtml, contactHtml, FREE_VARIANTS } from './plans.js';
import { summarizeScores, classNamesOf } from './score-stats.js';
import { openPrintDialog } from './print-exam.js';
import { rulesFieldsHtml, readRules, mountOverrides } from './assign-rules.js';
import { MAX_VARIANTS } from './print-variants.js';
import { describeBlocks } from './question-refs.js';
import { mountEssayGrading } from './essay-grading.js';
import { formatBytes } from './photo-marks.js';
import {
  parseQuizContent,
  parseQuizFile,
  parseGoogleDocsUrl,
  cropCanvasRegion,
  sanitizeImageUrl
} from './parser.js';
import {
  escapeHtml,
  formatRichQuestionHtml,
  renderMath,
  compressImageToWebp,
  formatDuration,
  formatDateTime,
  formatExportTime,
  showToast,
  initFormValidation,
  enableDialogBackdropClose,
  csvCell,
  formatAnswerHtml
} from './ui-helpers.js';
import { itemAnalysisHtml, redoStatsHtml } from './item-analysis-view.js';
import { checkImportedQuestions, missingAnswerNumbers, CHECK_LEVEL_LABEL, CHECK_LEVEL_COLOR } from './import-check.js';
import { verifyFlaggedQuestionsWithAI, setSharedGeminiFetcher, SHARED_AI_KEY } from './parser.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SHARED_AI_ENABLED } from './config.js';
import { buildXlsx } from './xlsx-export.js';
import { resultVisibilityOf, RESULT_VISIBILITY } from './store.js';

const GEMINI_KEY_STORAGE = 'examlite_gemini_api_key_v1';

// Khóa AI đang dùng: khóa Gemini riêng nếu có; không có thì AI dùng chung (khi đã bật ở config.js)
function currentAiKey() {
  const own = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  if (own) return own;
  return SHARED_AI_ENABLED ? SHARED_AI_KEY : '';
}

// Gọi Gemini qua Edge Function gemini-proxy bằng token của giáo viên đang đăng nhập
async function sharedGeminiRequest(modelId, body) {
  const token = await getTeacherAccessToken();
  return fetch(`${SUPABASE_URL}/functions/v1/gemini-proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ model: modelId, body }),
  });
}
setSharedGeminiFetcher(sharedGeminiRequest);
const ONBOARDING_DISMISSED_STORAGE = 'examlite_onboarding_dismissed_v1';

let activeImportGuard = null;

function addImportLeaveWarning(container, fileName) {
  if (activeImportGuard) return activeImportGuard;
  const warning = document.createElement('div');
  warning.id = 'active-import-warning';
  warning.setAttribute('role', 'status');
  warning.setAttribute('aria-live', 'polite');
  warning.className = 'active-import-warning';
  warning.innerHTML = `
    <div class="active-import-warning-dot"></div>
    <div>
      <strong>Đang xử lý đề thi${fileName ? `: ${escapeHtml(fileName)}` : ''}</strong>
      <div>Có thể chuyển tab; import vẫn tiếp tục. Không đóng hoặc reload trang.</div>
    </div>
  `;
  document.body.append(warning);

  const originalTitle = document.title;
  const beforeUnload = (event) => {
    event.preventDefault();
    event.returnValue = 'Đề thi đang được import. Bạn có chắc muốn rời trang?';
  };
  const onVisibility = () => {
    if (document.hidden) {
      document.title = `⏳ ${fileName || 'Đang import đề thi'} - ExamLite`;
    } else {
      document.title = originalTitle;
      if (typeof showToast === 'function') {
        showToast('Quá trình import vẫn đang tiếp tục. Vui lòng không đóng trang.', 'info');
      }
    }
  };

  window.addEventListener('beforeunload', beforeUnload);
  document.addEventListener('visibilitychange', onVisibility);

  let wakeLock = null;
  if (navigator.wakeLock?.request) {
    navigator.wakeLock.request('screen').then((lock) => {
      wakeLock = lock;
    }).catch(() => {});
  }

  activeImportGuard = {
    warning,
    beforeUnload,
    onVisibility,
    originalTitle,
    get wakeLock() {
      return wakeLock;
    }
  };
  onVisibility();
  return activeImportGuard;
}

function removeImportLeaveWarning() {
  if (!activeImportGuard) return;
  window.removeEventListener('beforeunload', activeImportGuard.beforeUnload);
  document.removeEventListener('visibilitychange', activeImportGuard.onVisibility);
  document.title = activeImportGuard.originalTitle;
  activeImportGuard.warning?.remove();
  if (activeImportGuard.wakeLock?.release) {
    activeImportGuard.wakeLock.release().catch(() => {});
  }
  activeImportGuard = null;
}

const SAMPLE_QUIZ_TEXT = `PHẦN I. Trắc nghiệm nhiều phương án lựa chọn
Câu 1: Số điểm cực trị của hàm số $y = x^4 - 2x^2 + 3$ là
A. $1$
B. $2$
C. $3$
D. $0$
Đáp án: C
Điểm: 1
Lời giải: Ta có $y' = 4x^3 - 4x = 4x(x - 1)(x + 1)$ đổi dấu qua 3 nghiệm phân biệt $x = -1, x = 0, x = 1$.

PHẦN II. Trắc nghiệm Đúng / Sai
Câu 2: Cho cấp số cộng $(u_n)$ với $1; 5; 9; 13; \\dots$. Xét tính đúng sai của các mệnh đề:
a) Số $2025$ là một số hạng của cấp số cộng trên.
b) $u_7 = 25$.
c) Tổng $S_{20} = 784$.
d) Cấp số cộng có $u_1 = 1$ và công sai $d = 4$.
Đáp án: Đ, Đ, S, Đ
Điểm: 1
Lời giải: Số hạng tổng quát $u_n = 4n - 3$, tổng 20 số hạng đầu $S_{20} = 780$.

PHẦN III. Điền đáp án ngắn
Câu 3: Với $a > 0, a \\neq 1$, tính giá trị của $\\log_a(a^2\\sqrt[3]{a})$ (làm tròn đến hàng phần trăm nếu lẻ).
Loại: short_answer
Đáp án: 7/3 | 2,33
Điểm: 1
Lời giải: $\\log_a(a^{2 + 1/3}) = \\frac{7}{3} \\approx 2,33$.

PHẦN IV. Tự luận
Câu 4: Tính giới hạn $\\lim_{n \\to +\\infty} \\frac{2n^2 + n + 1}{n^2 + 2n}$.
Loại: essay
Điểm: 2
Lời giải: Chia cả tử và mẫu cho $n^2$, giới hạn bằng $2$.`;

let adminState = {
  activeTab: 'exams',
  editingExam: null,
  pdfPages: [],
  expectedCount: null,
  checkOnlyIssues: false,
  aiSuggestions: new Map(),
  submissionFilterExamId: 'all'
};

export async function renderAdminPortal(container) {
  container.innerHTML = '<div class="card"><p class="muted">Đang kiểm tra quyền Admin...</p></div>';
  const admin = await getCurrentAdmin();
  if (!admin) {
    renderAdminLogin(container);
    return;
  }
  await renderAdminDashboard(container, admin);
}

function renderAdminLogin(container, mode = 'login') {
  const isSignup = mode === 'signup';
  container.innerHTML = `
    <div class="card stack" style="max-width:460px; margin-inline:auto;">
      <div>
        <h1>${isSignup ? 'Đăng ký tài khoản Giáo viên' : 'Đăng nhập Giáo viên'}</h1>
        <p class="muted" style="margin-top:0.25rem;">
          ${isSignup
            ? 'Mỗi giáo viên có lớp học, đề thi và bài nộp riêng.'
            : 'Đăng nhập để quản lý lớp học, đề thi và bài nộp.'}
        </p>
      </div>

      <form id="admin-login-form" class="stack" novalidate>
        ${isSignup ? `
        <div class="field">
          <label for="admin-name">Họ và tên giáo viên</label>
          <input type="text" id="admin-name" maxlength="120" autocomplete="name">
        </div>` : ''}
        <div class="field">
          <label for="admin-email">Email</label>
          <input type="email" id="admin-email" name="email" autocomplete="username" required data-error="admin-email-error">
          <div id="admin-email-error" class="error-msg">Vui lòng nhập địa chỉ email hợp lệ.</div>
        </div>
        <div class="field">
          <label for="admin-password">Mật khẩu</label>
          <input type="password" id="admin-password" name="password"
            autocomplete="${isSignup ? 'new-password' : 'current-password'}" required minlength="6" data-error="admin-pass-error">
          <div id="admin-pass-error" class="error-msg">Mật khẩu tối thiểu 6 ký tự.</div>
        </div>
        <button type="submit" class="btn btn-primary" id="btn-admin-login">
          ${isSignup ? 'Tạo tài khoản' : 'Đăng nhập'}
        </button>
      </form>

      ${isSignup ? '' : '<p style="font-size:0.9rem; text-align:center; margin:0;"><a href="#" id="link-forgot">Quên mật khẩu?</a></p>'}

      <p class="muted" style="font-size:0.9rem; text-align:center; margin:0;">
        ${isSignup
          ? 'Đã có tài khoản? <a href="#" id="link-switch-mode">Đăng nhập</a>'
          : 'Chưa có tài khoản? <a href="#" id="link-switch-mode">Đăng ký giáo viên</a>'}
      </p>
    </div>
  `;

  const form = container.querySelector('#admin-login-form');
  initFormValidation(form);

  container.querySelector('#link-switch-mode').addEventListener('click', (e) => {
    e.preventDefault();
    renderAdminLogin(container, isSignup ? 'login' : 'signup');
  });

  container.querySelector('#link-forgot')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const emailInput = form.email;
    if (!emailInput.value.trim() || !emailInput.checkValidity()) {
      showToast('Hãy nhập email vào ô Email rồi bấm "Quên mật khẩu?".', 'info');
      emailInput.focus();
      return;
    }
    try {
      await requestPasswordReset(emailInput.value.trim());
      showToast('Nếu email này có tài khoản, liên kết đặt lại mật khẩu đã được gửi.', 'success');
    } catch (err) {
      showToast(friendlyError(err), 'error');
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.checkValidity()) return;
    const btn = form.querySelector('#btn-admin-login');
    btn.disabled = true;
    btn.textContent = 'Đang xử lý...';
    const email = form.email.value.trim();
    const pass = form.password.value;
    try {
      if (isSignup) {
        const name = form.querySelector('#admin-name').value.trim();
        const res = await signUpTeacher(email, pass, name);
        if (res.needsConfirmation) {
          showToast('Đã tạo tài khoản. Hãy mở email để xác nhận rồi đăng nhập.', 'info');
          renderAdminLogin(container, 'login');
          return;
        }
      } else {
        await signInTeacher(email, pass);
      }
      showToast('Đăng nhập thành công!', 'success');
      await renderAdminPortal(container);
    } catch (err) {
      showToast(friendlyError(err), 'error');
      btn.disabled = false;
      btn.textContent = isSignup ? 'Tạo tài khoản' : 'Đăng nhập';
    }
  });
}

// Đang dùng thử hoặc có gói Pro. Không lấy được thông tin gói thì để server quyết định.
const hasProAccess = () => !adminState.plan || adminState.plan.isPro || adminState.plan.inTrial;

function proLockHtml() {
  return `
    <div class="card stack" id="pro-lock" style="gap:0.5rem; border:1px dashed #93c5fd; background:#eff6ff;">
      <h3 style="margin:0; font-size:1.05rem;">🔒 Phân tích câu hỏi và thống kê sửa sai</h3>
      <p class="muted" style="margin:0; font-size:0.9rem;">Xem độ khó, độ phân biệt, phương án gây nhầm của từng câu và câu nào học sinh đã sửa được. Có trong gói Pro.</p>
      <div><button type="button" class="btn btn-primary">Xem gói Pro</button></div>
    </div>`;
}

// Thanh trạng thái gói: "Gói Pro đến ...", "Dùng thử còn N ngày" hoặc "Gói miễn phí: X/20 đề".
function renderPlanBar(plan) {
  if (!plan) return '';
  let label;
  if (plan.isPro) {
    label = `<strong>Gói Pro</strong> đến ${new Date(plan.proUntil).toLocaleDateString('vi-VN')}`;
  } else if (plan.inTrial) {
    const msLeft = new Date(plan.trialEndsAt).getTime() - Date.now();
    const daysLeft = Math.max(1, Math.ceil(msLeft / 86400000));
    label = `Dùng thử còn <strong>${daysLeft}</strong> ngày`;
  } else {
    label = `Gói miễn phí: <strong>${Number(plan.examCount)}/${Number(plan.examLimit)}</strong> đề`;
  }
  return `
    <div id="plan-bar" class="row" style="gap:0.5rem; align-items:center; flex-wrap:wrap; margin-top:0.35rem; font-size:0.9rem;">
      <span>${label}</span>
      <button type="button" class="btn btn-outline" id="btn-plans" style="padding:0.15rem 0.6rem; font-size:0.85rem;">Gói &amp; giá</button>
    </div>`;
}

// Thẻ "Bắt đầu nhanh": 3 bước, hoặc nút nhỏ "Hiện lại hướng dẫn" khi đã ẩn.
function renderOnboardingCard({ hasKey, hasClass, hasExam, dismissed }) {
  // Đã có lớp và đề thì không cần hướng dẫn nữa
  if (hasClass && hasExam) return '';
  if (dismissed) {
    return `<div><button type="button" class="btn btn-outline" id="btn-onboarding-show" style="padding:0.2rem 0.7rem; font-size:0.85rem;">Hiện lại hướng dẫn</button></div>`;
  }
  const steps = [
    { id: 'class', done: hasClass, text: 'Tạo lớp học đầu tiên để lấy mã tham gia cho học sinh', action: 'Tạo lớp' },
    { id: 'exam', done: hasExam, text: 'Tạo hoặc import đề thi đầu tiên', action: 'Tạo đề' },
    { id: 'key', done: hasKey, text: SHARED_AI_ENABLED ? 'Tùy chọn: nhập Gemini API Key riêng để import đề từ PDF/ảnh (nếu không có, dùng AI dùng chung)' : 'Tùy chọn: nhập Gemini API Key để AI đọc đề từ PDF/ảnh', action: 'Xem hướng dẫn lấy khóa' },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return `
    <div class="card stack" id="onboarding-card" style="gap:0.6rem; border:1px solid #bfdbfe; background:#f8fafc;">
      <div class="row-between" style="gap:0.5rem; flex-wrap:wrap;">
        <h2 style="margin:0; font-size:1.1rem;">🚀 Bắt đầu nhanh (${doneCount}/3)</h2>
        <button type="button" class="btn btn-outline" id="btn-onboarding-dismiss" style="padding:0.2rem 0.7rem; font-size:0.85rem;">Ẩn hướng dẫn</button>
      </div>
      <ol style="list-style:none; margin:0; padding:0; display:grid; gap:0.4rem;">
        ${steps.map((s, i) => `
          <li class="row" data-onb-step="${s.id}" data-done="${s.done ? 1 : 0}" style="gap:0.6rem; align-items:center; flex-wrap:wrap;">
            <span aria-hidden="true">${s.done ? '✅' : '⬜'}</span>
            <span style="${s.done ? 'text-decoration:line-through; color:#64748b;' : ''}">Bước ${i + 1}: ${s.text}</span>
            ${s.done ? '' : `<button type="button" class="btn btn-outline" data-onb-action="${s.id}" style="padding:0.15rem 0.6rem; font-size:0.85rem;">${s.action}</button>`}
          </li>`).join('')}
      </ol>
    </div>`;
}

function openPlansDialog(onRedeemed) {
  const old = document.getElementById('plans-dialog');
  if (old) old.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'plans-dialog';
  dialog.className = 'modal';
  dialog.style.cssText = 'max-width:620px; width:94%; border-radius:12px; border:1px solid #cbd5e1; padding:1.5rem;';
  const list = (items) => `<ul style="margin:0 0 0.75rem; padding-left:1.1rem; display:grid; gap:0.25rem; font-size:0.92rem;">${items.map((t) => '<li>' + escapeHtml(t) + '</li>').join('')}</ul>`;
  dialog.innerHTML = `
    <div class="stack">
      <h2 style="margin:0; font-size:1.2rem;">Gói &amp; giá</h2>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:0.75rem;">
        <div style="border:1px solid #cbd5e1; border-radius:10px; padding:1rem;">
          <h3 style="margin:0 0 0.5rem; font-size:1.05rem;">Miễn phí</h3>
          ${list(freeFeatures())}
        </div>
        <div style="border:2px solid #2563eb; border-radius:10px; padding:1rem;">
          <h3 style="margin:0 0 0.5rem; font-size:1.05rem;">Pro</h3>
          ${proPriceHtml()}
          ${list(proFeatures())}
          ${contactHtml()}
        </div>
      </div>
      <form id="redeem-form" class="row" style="gap:0.5rem; flex-wrap:wrap; align-items:center;">
        <label for="redeem-code" style="font-weight:600; font-size:0.92rem;">Mã kích hoạt:</label>
        <input type="text" id="redeem-code" required maxlength="40" autocomplete="off" placeholder="EXL-XXXX-XXXX-XXXX" style="flex:1; min-width:200px; text-transform:uppercase;">
        <button type="submit" class="btn btn-primary">Kích hoạt</button>
      </form>
      <div class="row" style="justify-content:flex-end;">
        <button type="button" class="btn btn-outline" id="btn-plans-close">Đóng</button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
  enableDialogBackdropClose(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('#btn-plans-close').addEventListener('click', () => dialog.close());
  dialog.querySelector('#redeem-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const plan = await redeemLicense(dialog.querySelector('#redeem-code').value);
      showToast('Đã kích hoạt gói Pro đến ' + new Date(plan.pro_until).toLocaleDateString('vi-VN') + '.', 'success');
      dialog.close();
      onRedeemed?.();
    } catch (err) {
      showToast(friendlyError(err), 'error');
      btn.disabled = false;
    }
  });
  dialog.showModal();
}

async function renderAdminDashboard(container, admin) {
  const [exams, classes, plan] = await Promise.all([
    listExams(),
    listClasses(),
    // Thiếu thông tin gói không được làm hỏng cả bảng điều khiển.
    getMyPlan().catch((err) => {
      console.warn('getMyPlan failed', err);
      return null;
    }),
  ]);

  const savedApiKey = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  adminState.plan = plan;

  container.innerHTML = `
    <div class="stack">
      <div id="onboarding-slot"></div>
      <div class="card row-between admin-head" style="flex-wrap:wrap; gap:1rem;">
        <div>
          <h1 style="margin:0; font-size:1.35rem;">Bảng điều khiển giáo viên</h1>
          <p class="muted admin-greeting" style="margin:0.25rem 0 0; font-size:0.9rem;">
            Xin chào <strong>${escapeHtml(admin.email || 'Admin')}</strong> ·
            <strong>${classes.length}</strong> lớp · <strong>${exams.length}</strong> đề
          </p>
          ${renderPlanBar(plan)}
        </div>
        <div class="row admin-actions" style="gap:0.5rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" id="btn-ai-settings">
            ⚙️ AI đọc đề ${savedApiKey ? '✅' : ''}
          </button>
          <button type="button" class="btn btn-primary" id="btn-create-new-exam">
            + Tạo đề mới
          </button>
          <button type="button" class="btn btn-outline" id="btn-admin-logout">Đăng xuất</button>
        </div>
      </div>

      <div class="tabs admin-tabs" role="tablist">
        <button type="button" class="btn ${adminState.activeTab === 'exams' ? 'btn-primary' : 'btn-outline'}" data-tab="exams">
          <span class="tab-icon">📚</span> Đề thi (${exams.length})
        </button>
        <button type="button" class="btn ${adminState.activeTab === 'editor' ? 'btn-primary' : 'btn-outline'}" data-tab="editor">
          <span class="tab-icon">✏️</span> Soạn đề
        </button>
        <button type="button" class="btn ${adminState.activeTab === 'classes' ? 'btn-primary' : 'btn-outline'}" data-tab="classes">
          <span class="tab-icon">🏫</span> Lớp (${classes.length})
        </button>
        <button type="button" class="btn ${adminState.activeTab === 'submissions' ? 'btn-primary' : 'btn-outline'}" data-tab="submissions">
          <span class="tab-icon">📝</span> Bài nộp
        </button>
      </div>

      <div id="admin-tab-content"></div>
    </div>

    <dialog id="ai-key-dialog" class="modal" style="max-width:520px; width:92%; border-radius:12px; border:1px solid #cbd5e1; padding:1.5rem;">
      <form method="dialog" class="stack" id="ai-key-form">
        <h2 style="margin:0; font-size:1.2rem;">Cấu hình AI đọc đề PDF (Gemini)</h2>
        <p class="muted" style="font-size:0.9rem; line-height:1.5;">
          Khi nhập Gemini API Key, AI đọc công thức Toán, tách riêng lời giải và <strong>tự cắt hình đồ thị, bảng biến thiên</strong>. Hãy kiểm tra lại câu hỏi trước khi lưu. Nếu để trống, hệ thống đọc PDF ngay trên máy, kém chính xác hơn với công thức.
        </p>
        <details class="ai-key-guide" style="font-size:0.88rem; line-height:1.5; border:1px solid #dbeafe; border-radius:8px; padding:0.6rem 0.8rem; background:#f8fafc;">
          <summary style="cursor:pointer; font-weight:700; color:#1d4ed8;">Hướng dẫn lấy Gemini API Key (miễn phí)</summary>
          <ol style="margin:0.5rem 0 0 1.2rem; padding:0; display:grid; gap:0.3rem;">
            <li>Mở <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio - trang API Keys</a> và đăng nhập bằng tài khoản Google.</li>
            <li>Nhấn <strong>Create API key</strong>. Chọn một dự án Google Cloud có sẵn, hoặc để hệ thống tạo dự án mới.</li>
            <li>Sao chép khóa (thường bắt đầu bằng <code>AIza</code>), dán vào ô bên dưới rồi nhấn <strong>Lưu cấu hình</strong>.</li>
            <li>Khóa mới mặc định ở gói Free, không cần bật thanh toán cho các model miễn phí. Giới hạn số lượt gọi mỗi phút và mỗi ngày có thể thay đổi; xem trên trang API Keys.</li>
            <li>Một số model chỉ dùng được ở gói trả phí. Nếu nhập đề báo lỗi không truy cập được model, kiểm tra lại trạng thái gói của khóa trên trang API Keys.</li>
            <li>Khóa sai hoặc có khoảng trắng thừa sẽ bị từ chối. Hãy dán lại khóa, không sửa tay.</li>
          </ol>
          <p style="margin:0.5rem 0 0; color:#92400e;"><strong>Lưu ý:</strong> với gói Free, Google có thể dùng nội dung gửi đi để cải thiện sản phẩm. Chỉ tải lên đề thi, không tải lên thông tin cá nhân của học sinh. Khóa chỉ lưu trên trình duyệt này; không chia sẻ khóa cho người khác.</p>
        </details>
        <div class="field">
          <label for="gemini-api-key-input">Gemini API Key (Chỉ lưu cục bộ trên trình duyệt của bạn)</label>
          <input type="password" id="gemini-api-key-input" placeholder="AIzaSy..." value="${escapeHtml(savedApiKey)}">
        </div>
        <div class="row-between" style="margin-top:0.75rem;">
          <button type="button" class="btn btn-outline" id="btn-clear-ai-key">Xóa Key</button>
          <div class="row" style="gap:0.5rem;">
            <button type="button" class="btn btn-outline" id="btn-close-ai-dialog">Đóng</button>
            <button type="submit" class="btn btn-primary">Lưu cấu hình</button>
          </div>
        </div>
      </form>
    </dialog>

    <dialog id="pdf-crop-dialog" class="modal" style="max-width:900px; width:96%; border-radius:12px; border:1px solid #cbd5e1; padding:1.25rem;">
      <div class="stack">
        <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
          <div>
            <h3 style="margin:0;">✂️ Khoanh vùng cắt đồ thị / bảng biến thiên từ PDF</h3>
            <p class="muted" style="margin:0.2rem 0 0; font-size:0.85rem;">Nhấn giữ và kéo chuột trên trang đề thi bên dưới để cắt hình gắn vào câu hỏi.</p>
          </div>
          <div class="row" style="gap:0.5rem; align-items:center;">
            <label for="pdf-crop-page-select" style="font-size:0.9rem; font-weight:600;">Trang:</label>
            <select id="pdf-crop-page-select" style="padding:0.35rem 0.6rem; border-radius:6px; border:1px solid #cbd5e1;"></select>
            <button type="button" class="btn btn-outline" id="btn-cancel-crop">Hủy</button>
            <button type="button" class="btn btn-primary" id="btn-confirm-crop" disabled>Gắn vùng đã chọn</button>
          </div>
        </div>
        <div id="pdf-crop-stage" style="max-height:68vh; overflow:auto; background:#334155; padding:1rem; border-radius:8px; text-align:center;">
          <div id="pdf-crop-wrapper" style="position:relative; display:inline-block; cursor:crosshair; user-select:none;">
            <canvas id="pdf-crop-canvas" style="max-width:100%; height:auto; display:block; background:#fff; border-radius:4px;"></canvas>
            <div id="pdf-crop-box" style="display:none; position:absolute; border:2px dashed #2563eb; background:rgba(37,99,235,0.16); pointer-events:none;"></div>
          </div>
        </div>
      </div>
    </dialog>
  `;

  container.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (container.querySelector('[data-detail-of][data-dirty="1"]')
        && !confirm('Bạn chưa lưu điểm và nhận xét của bài đang chấm. Chuyển trang và bỏ thay đổi?')) return;
      adminState.activeTab = btn.dataset.tab;
      if (adminState.activeTab === 'editor' && !adminState.editingExam) {
        adminState.editingExam = createEmptyExamDraft();
      }
      renderAdminDashboard(container, admin);
    });
  });

  container.querySelector('#btn-create-new-exam').addEventListener('click', () => {
    adminState.editingExam = createEmptyExamDraft();
    adminState.pdfPages = [];
    adminState.expectedCount = null;
    adminState.aiSuggestions = new Map();
    adminState.activeTab = 'editor';
    renderAdminDashboard(container, admin);
  });

  container.querySelector('#btn-admin-logout').addEventListener('click', async () => {
    await signOutAdmin();
    adminState.editingExam = null;
    showToast('Đã đăng xuất.', 'info');
    renderAdminPortal(container);
  });

  const aiDialog = container.querySelector('#ai-key-dialog');
  enableDialogBackdropClose(aiDialog);

  const planBtn = container.querySelector('#btn-plans');
  if (planBtn) planBtn.addEventListener('click', () => openPlansDialog(() => renderAdminDashboard(container, admin)));

  // Thẻ hướng dẫn: ẩn/hiện chỉ vẽ lại riêng thẻ; lưu khóa AI vẽ lại cả bảng nên bước 1 tự cập nhật.
  const onboardingSlot = container.querySelector('#onboarding-slot');
  const paintOnboarding = () => {
    onboardingSlot.innerHTML = renderOnboardingCard({
      hasKey: Boolean(localStorage.getItem(GEMINI_KEY_STORAGE)),
      hasClass: classes.length > 0,
      hasExam: exams.length > 0,
      dismissed: localStorage.getItem(ONBOARDING_DISMISSED_STORAGE) === '1',
    });
    const dismissBtn = onboardingSlot.querySelector('#btn-onboarding-dismiss');
    if (dismissBtn) dismissBtn.addEventListener('click', () => {
      localStorage.setItem(ONBOARDING_DISMISSED_STORAGE, '1');
      paintOnboarding();
    });
    const showBtn = onboardingSlot.querySelector('#btn-onboarding-show');
    if (showBtn) showBtn.addEventListener('click', () => {
      localStorage.removeItem(ONBOARDING_DISMISSED_STORAGE);
      paintOnboarding();
    });
    onboardingSlot.querySelectorAll('[data-onb-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.onbAction;
        if (action === 'key') {
          const guide = container.querySelector('.ai-key-guide');
          if (guide) guide.open = true;
          aiDialog.showModal();
        } else if (action === 'class') {
          container.querySelector('[data-tab="classes"]').click();
        } else if (action === 'exam') {
          container.querySelector('#btn-create-new-exam').click();
        }
      });
    });
  };
  paintOnboarding();

  container.querySelector('#btn-ai-settings').addEventListener('click', () => aiDialog.showModal());
  container.querySelector('#btn-close-ai-dialog').addEventListener('click', () => aiDialog.close());
  container.querySelector('#btn-clear-ai-key').addEventListener('click', () => {
    localStorage.removeItem(GEMINI_KEY_STORAGE);
    container.querySelector('#gemini-api-key-input').value = '';
    aiDialog.close();
    showToast('Đã xóa Gemini API Key.', 'info');
    renderAdminDashboard(container, admin);
  });
  container.querySelector('#ai-key-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = container.querySelector('#gemini-api-key-input').value.trim();
    if (val) localStorage.setItem(GEMINI_KEY_STORAGE, val);
    else localStorage.removeItem(GEMINI_KEY_STORAGE);
    aiDialog.close();
    showToast('Đã lưu cấu hình AI!', 'success');
    renderAdminDashboard(container, admin);
  });

  const tabContainer = container.querySelector('#admin-tab-content');
  if (adminState.activeTab === 'exams') {
    renderExamsTab(tabContainer, exams, container, admin);
  } else if (adminState.activeTab === 'editor') {
    if (!adminState.editingExam) adminState.editingExam = createEmptyExamDraft();
    renderEditorTab(tabContainer, container, admin);
  } else if (adminState.activeTab === 'classes') {
    renderClassesTab(tabContainer, classes, container, admin);
  } else {
    renderSubmissionsTab(tabContainer, exams, container, admin);
  }
}

// Cảnh báo khi đóng hoặc tải lại trang mà đề đang soạn có thay đổi chưa lưu
function hasUnsavedDraft() {
  const draft = adminState.editingExam;
  const baseline = adminState.draftBaseline;
  return Boolean(draft) && baseline?.draft === draft && JSON.stringify(draft) !== baseline.json;
}

window.addEventListener('beforeunload', (event) => {
  if (!hasUnsavedDraft()) return;
  event.preventDefault();
  event.returnValue = '';
});

function createEmptyExamDraft() {
  return {
    id: '',
    title: '',
    description: '',
    durationMinutes: 60,
    published: true,
    shuffleQuestions: false,
    shuffleOptions: false,
    resultVisibility: 'full',
    questions: []
  };
}

function openExamInEditor(exam) {
  adminState.editingExam = structuredClone(exam);
  adminState.pdfPages = [];
  adminState.expectedCount = null;
  adminState.aiSuggestions = new Map();
  adminState.activeTab = 'editor';
}

async function openQuestionInEditor(exam, questionId, rootContainer, admin) {
  if (!exam) return;
  if (hasUnsavedDraft() && !window.confirm('Đề đang soạn có thay đổi chưa lưu. Bỏ thay đổi và mở câu này?')) return;
  openExamInEditor(exam);
  adminState.checkOnlyIssues = false;
  await renderAdminDashboard(rootContainer, admin);
  const index = adminState.editingExam.questions.findIndex((q) => q.id === questionId);
  document.querySelector(`#staging-questions-list [data-q-index="${index}"]`)?.scrollIntoView({ block: 'start' });
}

function renderExamsTab(tabContainer, exams, rootContainer, admin) {
  if (!exams.length) {
    tabContainer.innerHTML = `
      <div class="card" style="text-align:center; padding:2.5rem 1rem;">
        <h3>Chưa có đề thi nào</h3>
        <p class="muted">Hãy nhấn "+ Tạo đề mới" để nhập đề từ file DOCX, PDF, JSON, CSV hoặc văn bản.</p>
      </div>
    `;
    return;
  }

  tabContainer.innerHTML = `
    <div class="stack">
      ${exams
        .map(
          (exam) => `
          <div class="card row-between" style="flex-wrap:wrap; gap:1rem;">
            <div style="flex:1; min-width:240px;">
              <div class="row" style="gap:0.5rem; align-items:center; flex-wrap:wrap;">
                <h3 style="margin:0;">${escapeHtml(exam.title || 'Đề chưa đặt tên')}</h3>
                <span class="badge" style="padding:0.15rem 0.55rem; border-radius:999px; font-size:0.75rem; background:${exam.published !== false ? '#dcfce7' : '#f1f5f9'}; color:${exam.published !== false ? '#166534' : '#475569'};">
                  ${exam.published !== false ? 'Đang mở' : 'Bản nháp (chưa giao được)'}
                </span>
              </div>
              <p class="muted" style="margin:0.35rem 0 0; font-size:0.9rem;">
                Số câu: <strong>${(exam.questions || []).length}</strong> ·
                Thời gian: <strong>${exam.durationMinutes || 60} phút</strong> ·
                Cập nhật: ${formatDateTime(exam.updatedAt || exam.createdAt)}
              </p>
            </div>
            <div class="row exam-actions" style="gap:0.5rem; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" data-assign-exam="${escapeHtml(exam.id)}">📨 Giao cho lớp</button>
              <button type="button" class="btn btn-outline" data-edit-exam="${escapeHtml(exam.id)}">✏️ Sửa / Duyệt câu hỏi</button>
              <button type="button" class="btn btn-outline" data-print-exam="${escapeHtml(exam.id)}">🖨️ Trộn đề &amp; in</button>
              <button type="button" class="btn btn-outline" data-copy-exam="${escapeHtml(exam.id)}">📄 Nhân bản</button>
              <button type="button" class="btn btn-outline" data-delete-exam="${escapeHtml(exam.id)}" style="color:#dc2626;">🗑️ Xóa</button>
            </div>
          </div>
        `
        )
        .join('')}
    </div>
  `;

  tabContainer.querySelectorAll('[data-assign-exam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = exams.find((x) => x.id === btn.dataset.assignExam);
      if (found) openAssignDialog(found);
    });
  });

  tabContainer.querySelectorAll('[data-edit-exam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = exams.find((x) => x.id === btn.dataset.editExam);
      if (found) {
        openExamInEditor(found);
        renderAdminDashboard(rootContainer, admin);
      }
    });
  });

  tabContainer.querySelectorAll('[data-print-exam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = exams.find((x) => x.id === btn.dataset.printExam);
      if (!found) return;
      if (!found.questions?.length) return showToast('Đề chưa có câu hỏi nào để in.', 'info');
      openPrintDialog(found, {
        maxVariants: hasProAccess() ? MAX_VARIANTS : FREE_VARIANTS,
        onUpgrade: () => openPlansDialog(() => renderAdminDashboard(rootContainer, admin)),
      });
    });
  });

  tabContainer.querySelectorAll('[data-copy-exam]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const found = exams.find((x) => x.id === btn.dataset.copyExam);
      if (!found) return;
      btn.disabled = true;
      try {
        // Bỏ id để server tạo đề và câu hỏi mới; bản sao ở trạng thái nháp
        await saveExam({
          ...structuredClone(found),
          id: '',
          title: (found.title + ' (bản sao)').slice(0, 200),
          published: false,
          questions: found.questions.map((q) => ({ ...structuredClone(q), id: '' })),
        });
        showToast('Đã nhân bản đề (bản nháp).', 'success');
        renderAdminDashboard(rootContainer, admin);
      } catch (err) {
        showToast(friendlyError(err), 'error');
        if (String(err?.message || '').includes('exam_quota_reached')) openPlansDialog(() => renderAdminDashboard(rootContainer, admin));
        btn.disabled = false;
      }
    });
  });

  tabContainer.querySelectorAll('[data-delete-exam]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteExam;
      if (!confirm('Xóa đề thi này? Mọi lượt giao đề và bài nộp của đề này cũng sẽ bị xóa.')) return;
      try {
        await deleteExam(id);
        showToast('Đã xóa đề thi.', 'success');
        renderAdminDashboard(rootContainer, admin);
      } catch (err) {
        showToast(friendlyError(err), 'error');
      }
    });
  });
}

// Hộp thoại giao đề cho một hoặc nhiều lớp, kèm khung thời gian và số lượt làm bài
async function openAssignDialog(exam) {
  let classes;
  let existing;
  let rules;
  try {
    [classes, existing, rules] = await Promise.all([listClasses(), listAssignments(exam.id), listAssignmentRules(exam.id)]);
  } catch (err) {
    showToast(friendlyError(err), 'error');
    return;
  }
  const assignedByClass = new Map(existing.map((a) => [a.class_id, a]));
  const first = existing[0] || null;
  // Học sinh không thấy đề nháp: chỉ cho sửa hoặc gỡ lớp đã giao từ trước
  const isDraft = exam.published === false;

  const toLocalInput = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
  const toIso = (value) => (value ? new Date(value).toISOString() : null);

  const dialog = document.createElement('dialog');
  dialog.className = 'modal';
  dialog.style.cssText = 'max-width:540px; width:94%; border-radius:12px; border:1px solid #cbd5e1; padding:1.5rem;';
  dialog.innerHTML = `
    <form method="dialog" class="stack" id="assign-form">
      <h2 style="margin:0; font-size:1.2rem;">Giao đề: ${escapeHtml(exam.title)}</h2>
      ${isDraft ? '<p style="margin:0; color:#b45309; font-size:0.9rem;">Đề đang là bản nháp nên học sinh chưa thấy. Bấm "Sửa / Duyệt câu hỏi", đổi trạng thái sang đang mở rồi giao.</p>' : ''}
      ${classes.length
        ? `<div class="stack" style="gap:0.4rem;">
            <strong style="font-size:0.9rem;">Chọn lớp được làm đề này</strong>
            ${classes.map((c) => `
              <label style="display:flex; gap:0.5rem; align-items:center;">
                <input type="checkbox" class="assign-class" value="${escapeHtml(c.id)}" ${assignedByClass.has(c.id) ? 'checked' : isDraft ? 'disabled' : ''}>
                <span>${escapeHtml(c.name)} <span class="muted" style="font-size:0.85rem;">(mã ${escapeHtml(c.join_code)})</span></span>
              </label>`).join('')}
          </div>`
        : '<p class="muted">Bạn chưa có lớp nào. Hãy tạo lớp ở tab "Lớp học" trước.</p>'}
      <div class="assign-window-grid">
        <div class="field"><label for="assign-open">Mở từ (tùy chọn)</label>
          <input type="datetime-local" id="assign-open" value="${toLocalInput(first?.opens_at)}"></div>
        <div class="field"><label for="assign-close">Đóng lúc (tùy chọn)</label>
          <input type="datetime-local" id="assign-close" value="${toLocalInput(first?.closes_at)}"></div>
      </div>
      <div class="field"><label for="assign-max">Số lượt làm bài tối đa mỗi học sinh (1–20)</label>
        <input type="number" id="assign-max" min="1" max="20" value="${first?.max_attempts || 1}"></div>
      ${rules ? rulesFieldsHtml(rules.find((r) => r.id === first?.id)) + '<div id="assign-extend"></div>' : ''}
      <div class="row-between" style="margin-top:0.5rem;">
        <button type="button" class="btn btn-outline" id="assign-cancel">Hủy</button>
        <button type="submit" class="btn btn-primary" ${classes.length && (!isDraft || existing.length) ? '' : 'disabled'}>Lưu giao đề</button>
      </div>
    </form>
  `;
  document.body.appendChild(dialog);
  enableDialogBackdropClose(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('#assign-cancel').addEventListener('click', () => dialog.close());
  // Kho ảnh sắp đầy thì nhắc trước khi giao đề: đầy giữa giờ thi là học sinh không tải được ảnh
  if (exam.questions?.some((q) => q.type === 'essay')) {
    getPhotoUsage().then((usage) => {
      if (!usage || usage.bytes < usage.limit * 0.8 || !dialog.isConnected) return;
      const note = document.createElement('p');
      note.className = 'photo-warning';
      note.textContent = 'Kho ảnh bài làm đã dùng ' + usageText(usage) + '. Khi đầy, học sinh không tải được ảnh: hãy xóa ảnh của đề cũ ở tab Bài nộp.';
      dialog.querySelector('#assign-form')?.prepend(note);
    }, () => {});
  }
  if (rules && existing.length) {
    mountOverrides(dialog.querySelector('#assign-extend'), exam.id, existing.map((x) => ({
      id: x.id, classId: x.class_id, className: x.classes?.name || 'Lớp', closesAt: x.closes_at,
    })));
  }

  dialog.querySelector('#assign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const opensAt = toIso(dialog.querySelector('#assign-open').value);
    const closesAt = toIso(dialog.querySelector('#assign-close').value);
    const maxAttempts = Number(dialog.querySelector('#assign-max').value);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
      showToast('Số lượt làm bài phải từ 1 đến 20.', 'error');
      return;
    }
    if (opensAt && closesAt && new Date(closesAt) <= new Date(opensAt)) {
      showToast('Thời gian đóng phải sau thời gian mở.', 'error');
      return;
    }
    const chosen = [...dialog.querySelectorAll('.assign-class:checked')].map((el) => el.value);
    try {
      for (const classId of chosen) {
        await assignExam({ examId: exam.id, classId, opensAt, closesAt, maxAttempts, rules: rules ? readRules(dialog) : undefined });
      }
      for (const a of existing) {
        if (!chosen.includes(a.class_id)) await unassignExam(a.id);
      }
      showToast('Đã lưu giao đề.', 'success');
      dialog.close();
    } catch (err) {
      showToast(friendlyError(err), 'error');
    }
  });

  dialog.showModal();
}

function renderEditorTab(tabContainer, rootContainer, admin) {
  const draft = adminState.editingExam;
  const hasApiKey = Boolean(currentAiKey());

  tabContainer.innerHTML = `
    <div class="stack">
      <div class="card stack">
        <div class="row-between" style="flex-wrap:wrap; gap:0.75rem;">
          <h2 style="margin:0; font-size:1.2rem;">${draft.id ? 'Chỉnh sửa Đề thi' : 'Tạo & Import Đề thi Mới'}</h2>
          <div class="row" style="gap:0.5rem;">
            <button type="button" class="btn btn-outline" id="btn-cancel-edit">Quay lại danh sách</button>
            <button type="button" class="btn btn-primary" id="btn-save-exam">💾 Lưu Đề Thi (${draft.questions.length} câu)</button>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:1rem;">
          <div class="field">
            <label for="exam-title">Tên đề thi *</label>
            <input type="text" id="exam-title" placeholder="VD: Đề luyện thi HSA Toán - Đề số 01" value="${escapeHtml(draft.title || '')}" required>
          </div>
          <div class="field">
            <label for="exam-duration">Thời gian làm bài (phút)</label>
            <input type="number" id="exam-duration" min="5" max="300" value="${Number(draft.durationMinutes) || 75}">
          </div>
          <div class="field">
            <label for="exam-status">Trạng thái</label>
            <select id="exam-status">
              <option value="true" ${draft.published !== false ? 'selected' : ''}>Công khai (Học sinh thấy ngay)</option>
              <option value="false" ${draft.published === false ? 'selected' : ''}>Bản nháp (Ẩn)</option>
            </select>
          </div>
          <div class="field">
            <label for="exam-show-solutions">Học sinh thấy gì sau khi nộp bài</label>
            <select id="exam-show-solutions">
              <option value="full" ${resultVisibilityOf(draft) === 'full' ? 'selected' : ''}>Đáp án + lời giải + đúng/sai từng câu</option>
              <option value="marks" ${resultVisibilityOf(draft) === 'marks' ? 'selected' : ''}>Chỉ đúng/sai từng câu (ẩn đáp án, lời giải)</option>
              <option value="score" ${resultVisibilityOf(draft) === 'score' ? 'selected' : ''}>Chỉ tổng điểm (ẩn cả đúng/sai từng câu)</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="exam-desc">Mô tả / Hướng dẫn làm bài</label>
          <input type="text" id="exam-desc" placeholder="VD: 50 câu (35 trắc nghiệm + 15 điền đáp án), hỗ trợ công thức LaTeX..." value="${escapeHtml(draft.description || '')}">
        </div>

        <div class="row" style="gap:1.25rem; flex-wrap:wrap; font-size:0.92rem;">
          <label style="display:flex; align-items:center; gap:0.4rem; cursor:pointer;">
            <input type="checkbox" id="exam-shuffle-questions" ${draft.shuffleQuestions ? 'checked' : ''}>
            <span>Đảo thứ tự câu (trong từng phần) cho mỗi học sinh</span>
          </label>
          <label style="display:flex; align-items:center; gap:0.4rem; cursor:pointer;">
            <input type="checkbox" id="exam-shuffle-options" ${draft.shuffleOptions ? 'checked' : ''}>
            <span>Đảo đáp án A–D (không dùng nếu phương án nhắc đến nhau, ví dụ "Cả A và B"; chữ "Chọn B" trong lời giải vẫn theo đề gốc, trang kết quả có bảng quy đổi)</span>
          </label>
          ${linkedNoteHtml(draft.questions)}
        </div>
      </div>

      <div class="card stack" style="background:#f8fafc; border:1px dashed #94a3b8;">
        <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
          <div>
            <h3 style="margin:0; font-size:1.05rem;">📥 Import tự động từ File (DOCX, PDF, TXT, JSON, CSV) hoặc Google Docs</h3>
            <p class="muted" style="margin:0.2rem 0 0; font-size:0.85rem;">
              Giữ công thức của Word (đổi sang LaTeX <code>$...$</code>), bỏ chữ rác lẫn từ hình vẽ và nén ảnh cho nhẹ.
            </p>
          </div>
          <span style="font-size:0.8rem; padding:0.25rem 0.6rem; border-radius:6px; background:${hasApiKey ? '#dbeafe' : '#fef3c7'}; color:${hasApiKey ? '#1e40af' : '#92400e'}; font-weight:600;">
            Chế độ PDF: ${hasApiKey ? (localStorage.getItem(GEMINI_KEY_STORAGE) ? '✨ AI đọc đề và cắt hình (khóa riêng)' : '✨ AI đọc đề và cắt hình (AI dùng chung)') : '⚡ Đọc ngay trên máy (chưa nhập API Key)'}
          </span>
        </div>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1rem; align-items:end;">
          <div class="field" style="margin:0;">
            <label for="import-file-input">Chọn file đề thi (.docx, .pdf, .txt, .json, .csv)</label>
            <input type="file" id="import-file-input" accept=".docx,.pdf,.txt,.json,.csv">
          </div>

          <div class="row" style="gap:1.25rem; flex-wrap:wrap; font-size:0.86rem; color:#334155;">
            <label style="display:flex; align-items:center; gap:0.4rem; cursor:pointer;">
              <input type="checkbox" id="import-fast-mode" checked>
              <span>🧠 <strong>AI đọc toàn trang</strong> (Toán LaTeX + cắt đồ thị chính xác)</span>
            </label>
            <label style="display:flex; align-items:center; gap:0.4rem; cursor:pointer;">
              <input type="checkbox" id="import-skip-solution">
              <span>⏩ <strong>Bỏ qua Lời giải chi tiết</strong> (Tăng tốc ~2x khi chỉ cần lấy Đề & Đáp án)</span>
            </label>
          </div>
          <div class="field" style="margin:0;">
            <label for="import-gdoc-url">Hoặc dán link Google Docs (Bật quyền Xem công khai)</label>
            <div class="row" style="gap:0.4rem;">
              <input type="url" id="import-gdoc-url" placeholder="https://docs.google.com/document/d/...">
              <button type="button" class="btn btn-outline" id="btn-import-gdoc">Nạp Docs</button>
            </div>
          </div>
        </div>

        <div id="import-progress-box" style="display:none; padding:0.9rem 1rem; border-radius:10px; background:#ffffff; border:1px solid #bfdbfe; box-shadow:0 2px 8px rgba(37,99,235,0.08);">
          <div class="row-between" style="margin-bottom:0.45rem; gap:0.5rem;">
            <span id="import-progress-label" style="font-weight:600; font-size:0.9rem; color:#1e40af;">⏳ Đang chuẩn bị xử lý...</span>
            <span id="import-progress-pct" style="font-weight:800; font-size:0.9rem; color:#1d4ed8; font-variant-numeric:tabular-nums;">0%</span>
          </div>
          <div style="width:100%; height:10px; background:#e2e8f0; border-radius:999px; overflow:hidden;">
            <div id="import-progress-fill" style="width:0%; height:100%; background:#2563eb; border-radius:999px; transition:width 0.25s ease, background-color 0.25s ease;"></div>
          </div>
        </div>

        <details>
          <summary style="cursor:pointer; font-weight:600; font-size:0.9rem; color:#2563eb;">
            📋 Hoặc dán trực tiếp văn bản đề thi / Xem mẫu định dạng chuẩn
          </summary>
          <div class="stack" style="margin-top:0.75rem;">
            <textarea id="import-raw-textarea" rows="6" placeholder="Dán nội dung câu hỏi có chứa LaTeX $...$ vào đây..."></textarea>
            <div class="row" style="gap:0.5rem; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline" id="btn-fill-sample">Điền đề mẫu 4 phần</button>
              <button type="button" class="btn btn-primary" id="btn-parse-raw-text">Phân tích văn bản</button>
            </div>
          </div>
        </details>
      </div>

      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h3 style="margin:0;">Danh sách câu hỏi (${draft.questions.length} câu)</h3>
        <div class="row" style="gap:0.5rem; flex-wrap:wrap;">
          ${
            adminState.pdfPages.length
              ? `<span style="font-size:0.85rem; color:#059669; font-weight:600;">📄 Đã giữ ${adminState.pdfPages.length} trang PDF trong bộ nhớ để cắt hình</span>`
              : ''
          }
          <button type="button" class="btn btn-outline" id="btn-add-question">+ Thêm câu hỏi thủ công</button>
          <button type="button" class="btn btn-outline" id="btn-open-bank">📚 Ngân hàng câu hỏi</button>
          ${
            draft.questions.length
              ? `<button type="button" class="btn btn-outline" id="btn-clear-questions" style="color:#dc2626;">Xóa hết câu hỏi</button>`
              : ''
          }
        </div>
      </div>

      <div id="import-check-bar"></div>
      <div id="staging-questions-list" class="stack"></div>
      ${
        draft.questions.length
          ? `<div id="editor-bar" class="card editor-bar">
              <div id="question-index" class="question-index" hidden></div>
              <button type="button" class="btn btn-outline" id="btn-question-index" aria-expanded="false" aria-controls="question-index">☰ Mục lục câu</button>
              <button type="button" class="btn btn-primary" id="btn-save-exam-bottom">💾 Lưu đề (${draft.questions.length} câu)</button>
            </div>`
          : ''
      }
    </div>
  `;

  const syncHeaderFields = () => {
    draft.title = tabContainer.querySelector('#exam-title').value.trim();
    draft.durationMinutes = Math.max(1, Number(tabContainer.querySelector('#exam-duration').value) || 60);
    draft.published = tabContainer.querySelector('#exam-status').value === 'true';
    const visValue = tabContainer.querySelector('#exam-show-solutions')?.value;
    draft.resultVisibility = RESULT_VISIBILITY.includes(visValue) ? visValue : 'full';
    draft.description = tabContainer.querySelector('#exam-desc').value.trim();
    draft.shuffleQuestions = tabContainer.querySelector('#exam-shuffle-questions').checked;
    draft.shuffleOptions = tabContainer.querySelector('#exam-shuffle-options').checked;
  };

  ['#exam-title', '#exam-duration', '#exam-status', '#exam-show-solutions', '#exam-desc', '#exam-shuffle-questions', '#exam-shuffle-options'].forEach((sel) => {
    tabContainer.querySelector(sel).addEventListener('change', syncHeaderFields);
    // Đang gõ dở mà tải lại trang thì 'change' chưa kịp chạy
    tabContainer.querySelector(sel).addEventListener('input', syncHeaderFields);
  });

  tabContainer.querySelector('#btn-cancel-edit').addEventListener('click', () => {
    adminState.activeTab = 'exams';
    renderAdminDashboard(rootContainer, admin);
  });

  const progressBox = tabContainer.querySelector('#import-progress-box');
  const progressLabel = tabContainer.querySelector('#import-progress-label');
  const progressPct = tabContainer.querySelector('#import-progress-pct');
  const progressFill = tabContainer.querySelector('#import-progress-fill');

  const updateProgressBar = (msg, pct = 0) => {
    if (!msg) {
      progressBox.style.display = 'none';
      return;
    }
    const clamped = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
    progressBox.style.display = 'block';
    progressLabel.textContent = clamped >= 100 ? `✅ ${msg}` : `⏳ ${msg}`;
    progressPct.textContent = `${clamped}%`;
    progressFill.style.width = `${clamped}%`;
    progressFill.style.backgroundColor = clamped >= 100 ? '#16a34a' : '#2563eb';
    progressLabel.style.color = clamped >= 100 ? '#15803d' : '#1e40af';
  };

  tabContainer.querySelector('#import-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    syncHeaderFields();
    e.target.disabled = true;
    addImportLeaveWarning(tabContainer, file.name);

    try {
      updateProgressBar(`Bắt đầu đọc file "${file.name}"...`, 3);
      const apiKey = currentAiKey();
      const result = await parseQuizFile(file, {
        geminiApiKey: apiKey,
        fastMode: tabContainer.querySelector('#import-fast-mode')?.checked ?? true,
        skipExplanation: tabContainer.querySelector('#import-skip-solution')?.checked ?? false,
        onProgress: (statusText, pct) => updateProgressBar(statusText, pct)
      });

      const importedQuestions = Array.isArray(result) ? result : result.questions || [];
      if (result?.pdfPages?.length) {
        adminState.pdfPages = result.pdfPages;
      }
      adminState.expectedCount = Number(result?.meta?.expectedCount) || null;

      if (!importedQuestions.length) {
        showToast('Không tìm thấy câu hỏi hợp lệ trong file này.', 'error');
        updateProgressBar('', 0);
      } else {
        if (!draft.title) {
          draft.title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
        }
        draft.questions.push(...importedQuestions);
        const meta = result?.meta || {};
        const missingNumbers = Array.isArray(meta.missingNumbers) ? meta.missingNumbers : [];
        if (missingNumbers.length) {
          updateProgressBar(
            `Đã nạp ${importedQuestions.length}/${meta.expectedCount || importedQuestions.length} câu. Còn thiếu: Câu ${missingNumbers.join(', ')}.`,
            100
          );
          showToast(
            `Đã import ${importedQuestions.length} câu. Còn thiếu Câu ${missingNumbers.join(', ')}; có thể kiểm tra/thêm tay.`,
            'info'
          );
        } else {
          updateProgressBar(`Hoàn tất 100%! Đã nạp xong ${importedQuestions.length} câu hỏi.`, 100);
          showToast(`Đã import xong ${importedQuestions.length} câu hỏi!`, 'success');
        }
        await new Promise((r) => setTimeout(r, 650));
        renderEditorTab(tabContainer, rootContainer, admin);
      }
    } catch (err) {
      console.error(err);
      showToast(err.message || 'Lỗi khi phân tích file đề thi.', 'error');
      updateProgressBar('', 0);
    } finally {
      removeImportLeaveWarning();
      e.target.disabled = false;
      e.target.value = '';
    }
  });

  tabContainer.querySelector('#btn-import-gdoc').addEventListener('click', async () => {
    const url = tabContainer.querySelector('#import-gdoc-url').value.trim();
    if (!url) return showToast('Vui lòng dán link Google Docs.', 'error');
    syncHeaderFields();
    addImportLeaveWarning(tabContainer, 'Google Docs');
    try {
      updateProgressBar('Đang kết nối tới Google Docs...', 15);
      const result = await parseGoogleDocsUrl(url, (msg, pct) => updateProgressBar(msg, pct));
      const qs = Array.isArray(result) ? result : result.questions || [];
      if (!qs.length) {
        showToast('Không trích xuất được câu hỏi. Hãy kiểm tra quyền chia sẻ Công khai.', 'error');
        updateProgressBar('', 0);
      } else {
        draft.questions.push(...qs);
        updateProgressBar(`Hoàn tất 100%! Đã nạp ${qs.length} câu hỏi từ Google Docs.`, 100);
        showToast(`Đã nạp ${qs.length} câu hỏi từ Google Docs!`, 'success');
        await new Promise((r) => setTimeout(r, 600));
        renderEditorTab(tabContainer, rootContainer, admin);
      }
    } catch (err) {
      showToast(err.message || 'Không thể tải Google Docs.', 'error');
      updateProgressBar('', 0);
    } finally {
      removeImportLeaveWarning();
    }
  });

  tabContainer.querySelector('#btn-fill-sample').addEventListener('click', () => {
    tabContainer.querySelector('#import-raw-textarea').value = SAMPLE_QUIZ_TEXT;
  });

  tabContainer.querySelector('#btn-parse-raw-text').addEventListener('click', () => {
    const raw = tabContainer.querySelector('#import-raw-textarea').value.trim();
    if (!raw) return showToast('Vui lòng dán nội dung văn bản đề thi.', 'error');
    syncHeaderFields();
    const qs = parseQuizContent(raw, 'txt');
    if (!qs.length) {
      showToast('Không nhận diện được câu hỏi nào từ văn bản.', 'error');
      return;
    }
    draft.questions.push(...qs);
    showToast(`Đã thêm ${qs.length} câu hỏi từ văn bản!`, 'success');
    renderEditorTab(tabContainer, rootContainer, admin);
  });

  tabContainer.querySelector('#btn-add-question').addEventListener('click', () => {
    syncHeaderFields();
    draft.questions.push({
      id: `q_${Date.now()}`,
      type: 'multiple_choice',
      points: 1,
      text: 'Nhập nội dung câu hỏi (hỗ trợ công thức như $y = x^2$)...',
      options: ['$1$', '$2$', '$3$', '$4$'],
      correctAnswer: 'A',
      explanation: '',
      imageUrl: '',
      explanationImageUrl: ''
    });
    renderEditorTab(tabContainer, rootContainer, admin);
  });

  tabContainer.querySelector('#btn-open-bank').addEventListener('click', () => {
    openQuestionBankDialog((picked) => {
      syncHeaderFields();
      draft.questions.push(bankQuestionForDraft(picked));
      renderEditorTab(tabContainer, rootContainer, admin);
    });
  });

  const clearBtn = tabContainer.querySelector('#btn-clear-questions');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!confirm('Xóa toàn bộ câu hỏi đang có trong bản nháp này?')) return;
      syncHeaderFields();
      draft.questions = [];
      renderEditorTab(tabContainer, rootContainer, admin);
    });
  }

  tabContainer.querySelector('#btn-save-exam').addEventListener('click', async (e) => {
    syncHeaderFields();
    if (!draft.title) {
      showToast('Vui lòng nhập Tên đề thi trước khi lưu.', 'error');
      tabContainer.querySelector('#exam-title').focus();
      return;
    }
    if (!draft.questions.length) {
      showToast('Đề thi cần có ít nhất 1 câu hỏi.', 'error');
      return;
    }
    const missing = missingAnswerNumbers(draft.questions);
    if (missing.length) {
      showToast(`Câu ${missing.join(', ')} chưa chọn đáp án đúng.`, 'error');
      const card = tabContainer.querySelector(`#staging-questions-list [data-q-index="${missing[0] - 1}"]`);
      card?.scrollIntoView({ block: 'center' });
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';
    try {
      await saveExam(draft);
      showToast('Đã lưu đề thi thành công!', 'success');
      adminState.activeTab = 'exams';
      adminState.editingExam = null;
      adminState.pdfPages = [];
    adminState.expectedCount = null;
    adminState.aiSuggestions = new Map();
      await renderAdminDashboard(rootContainer, admin);
    } catch (err) {
      console.error(err);
      showToast(friendlyError(err), 'error');
      // Hết hạn mức đề: mở luôn hộp "Gói & giá" để giáo viên biết cách nâng cấp.
      if (String(err?.message || '').includes('exam_quota_reached')) openPlansDialog(() => showToast('Bấm "Lưu Đề Thi" lần nữa để lưu.', 'info'));
      btn.disabled = false;
      btn.textContent = `💾 Lưu Đề Thi (${draft.questions.length} câu)`;
    }
  });

  const indexBox = tabContainer.querySelector('#question-index');
  const indexToggle = tabContainer.querySelector('#btn-question-index');
  const showIndex = (open) => {
    // Sửa ngay trên thẻ không vẽ lại danh sách, nên kiểm tra lại mỗi lần mở mục lục
    if (open) renderQuestionIndex(indexBox, draft, checkImportedQuestions(draft.questions, { expectedCount: adminState.expectedCount }));
    indexBox.hidden = !open;
    indexToggle.setAttribute('aria-expanded', String(open));
  };
  indexToggle?.addEventListener('click', () => showIndex(indexBox.hidden));
  indexBox?.addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump]');
    if (!jump) return;
    const findCard = () => tabContainer.querySelector(`#staging-questions-list [data-q-index="${jump.dataset.jump}"]`);
    showIndex(false);
    let card = findCard();
    // Câu được chọn đang bị lọc "chỉ câu cần kiểm tra" ẩn đi thì tắt bộ lọc
    if (card && card.style.display === 'none') {
      tabContainer.querySelector('#import-check-only-issues')?.click();
      card = findCard();
    }
    if (!card) return;
    card.scrollIntoView({ block: 'start' });
  });

  const bottomSaveBtn = tabContainer.querySelector('#btn-save-exam-bottom');
  if (bottomSaveBtn) {
    bottomSaveBtn.addEventListener('click', () => {
      tabContainer.querySelector('#btn-save-exam').click();
    });
  }

  renderStagingQuestionCards(
    tabContainer.querySelector('#staging-questions-list'),
    draft,
    rootContainer,
    tabContainer,
    admin
  );

  // Mốc để biết đề có thay đổi chưa lưu hay không: chụp một lần khi mở đề
  if (adminState.draftBaseline?.draft !== draft) {
    syncHeaderFields();
    adminState.draftBaseline = { draft, json: JSON.stringify(draft) };
  }

  // Cập nhật ghi chú cụm câu khi giáo viên sửa đề bài
  tabContainer.querySelector('#staging-questions-list').addEventListener('input', () => {
    const note = tabContainer.querySelector('#linked-note');
    if (note) note.outerHTML = linkedNoteHtml(draft.questions);
  });
}

/** Thanh tóm tắt kết quả kiểm tra sau import */
function renderCheckBar(summary) {
  if (!summary.total) return '';
  const globals = summary.globalIssues
    .map((i) => `<div style="color:${CHECK_LEVEL_COLOR[i.level]}; font-size:0.88rem; font-weight:600;">⛔ ${escapeHtml(i.message)}</div>`)
    .join('');
  return `<div class="card stack" style="gap:0.45rem; border:1px solid #e2e8f0;">
    <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
      <strong>Kiểm tra sau import</strong>
      <span style="font-size:0.9rem;">✅ ${summary.ok} đạt · ⚠️ ${summary.warn} cảnh báo · ❌ ${summary.error} lỗi</span>
    </div>
    ${globals}
    ${renderAiButton(summary)}
    <label style="font-size:0.85rem; display:flex; gap:0.4rem; align-items:center; cursor:pointer;">
      <input type="checkbox" id="import-check-only-issues" ${adminState.checkOnlyIssues ? 'checked' : ''}> Chỉ hiện câu cần kiểm tra
    </label>
  </div>`;
}

/** Khung cảnh báo trong từng thẻ câu hỏi */
function renderCardCheck(item) {
  if (!item || !item.issues.length) return '';
  const color = CHECK_LEVEL_COLOR[item.level];
  return `<div class="import-check-banner" style="border:1px solid ${color}; background:#ffffff; border-radius:8px; padding:0.5rem 0.7rem; font-size:0.85rem; margin-bottom:0.4rem;">
    <strong style="color:${color};">${CHECK_LEVEL_LABEL[item.level]}</strong>
    <ul style="margin:0.3rem 0 0 1.1rem; padding:0;">
      ${item.issues.map((i) => `<li style="color:${CHECK_LEVEL_COLOR[i.level]};">${escapeHtml(i.message)}</li>`).join('')}
    </ul>
  </div>`;
}

/** Nút chạy AI trên các câu cảnh báo/lỗi (chỉ khi có key và có trang PDF) */
function renderAiButton(summary) {
  const flagged = summary.warn + summary.error;
  if (!flagged) return '';
  const hasKey = Boolean(currentAiKey());
  const hasPages = adminState.pdfPages.length > 0;
  const canRun = hasKey && hasPages;
  const reason = !hasKey
    ? 'Cần nhập Gemini API Key trong phần cấu hình Gemini.'
    : 'Cần import PDF để AI đối chiếu với trang gốc (file DOCX không có trang).';
  return `<div class="row" style="gap:0.6rem; flex-wrap:wrap; align-items:center;">
    <button type="button" class="btn btn-outline" id="btn-ai-check-flagged" ${canRun ? '' : 'disabled'}>🤖 Kiểm tra AI ${flagged} câu cảnh báo/lỗi</button>
    <span id="import-check-ai-status" class="muted" style="font-size:0.85rem;">${canRun ? 'AI chỉ đọc lại các trang có câu cần xem. Gợi ý không tự ghi đè.' : escapeHtml(reason)}</span>
  </div>`;
}

/** Khung gợi ý của AI trong thẻ câu hỏi; giáo viên phải bấm "Áp dụng" mới ghi vào đề */
function renderAiSuggestion(s) {
  if (!s) return '';
  const options = s.options.length
    ? s.options.map((o, i) => `<div>${'ABCD'[i] || ''}. ${escapeHtml(o)}</div>`).join('')
    : '';
  return `<div class="ai-suggestion" style="border:1px dashed #7c3aed; background:#faf5ff; border-radius:8px; padding:0.6rem 0.8rem; font-size:0.88rem; margin-bottom:0.4rem;">
    <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
      <strong style="color:#6d28d9;">🤖 Gợi ý từ AI (chưa áp dụng)</strong>
      <span class="row" style="gap:0.4rem;">
        <button type="button" class="btn btn-primary btn-ai-apply" style="font-size:0.8rem;">Áp dụng gợi ý</button>
        <button type="button" class="btn btn-outline btn-ai-dismiss" style="font-size:0.8rem;">Bỏ qua</button>
      </span>
    </div>
    <div style="white-space:pre-wrap; margin-top:0.4rem;">${escapeHtml(s.text)}</div>
    ${options}
    <div><strong>Đáp án:</strong> ${escapeHtml(s.correctAnswer || '(chưa có)')}</div>
    ${s.imageUrl ? '<div class="muted" style="font-size:0.8rem;">Có ảnh hình được cắt từ trang PDF.</div>' : ''}
  </div>`;
}

/** Gửi các câu cảnh báo/lỗi cùng trang PDF tương ứng lên AI để đọc lại */
async function runAiCheckFlagged(draft, listEl, rootContainer, tabContainer, admin) {
  const check = checkImportedQuestions(draft.questions, { expectedCount: adminState.expectedCount });
  const flagged = check.items
    .filter((item) => item.level !== 'ok')
    .map((item) => {
      const q = draft.questions[item.index];
      return {
        number: Number(q.number) || item.number,
        sourcePage: q.sourcePage || 1,
        text: q.text || q.questionText || '',
        type: q.type,
        options: Array.isArray(q.options) ? q.options : []
      };
    });
  if (!flagged.length) return;
  const apiKey = currentAiKey();
  const statusEl = tabContainer.querySelector('#import-check-ai-status');
  try {
    const suggestions = await verifyFlaggedQuestionsWithAI(
      flagged,
      adminState.pdfPages,
      apiKey,
      (msg) => {
        if (statusEl) statusEl.textContent = msg;
      },
      { fastMode: true }
    );
    adminState.aiSuggestions = suggestions;
    showToast(`AI đọc lại được ${suggestions.size}/${flagged.length} câu. Xem gợi ý trong từng thẻ câu hỏi.`, 'success');
  } catch (err) {
    console.error(err);
    showToast(err.message || 'AI không kiểm tra được.', 'error');
  }
  renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
}

/** Mở trang PDF gốc bên cạnh nội dung đã import để đối chiếu */
async function openPdfPageViewer(pageNum, q) {
  let dialog = document.getElementById('pdf-page-view-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'pdf-page-view-dialog';
    dialog.className = 'modal';
    dialog.style.cssText = 'max-width:1100px; width:96%; border-radius:12px; border:1px solid #cbd5e1; padding:1.25rem;';
    document.body.appendChild(dialog);
  }
  const page = adminState.pdfPages.find((p) => p.pageNumber === pageNum) || adminState.pdfPages[0];
  if (!page) {
    showToast('Không còn trang PDF trong bộ nhớ. Hãy import lại file.', 'error');
    return;
  }
  if (!page.canvas && typeof page.getCanvas === 'function') {
    page.canvas = await page.getCanvas();
  }
  const opts = Array.isArray(q?.options) ? q.options : [];
  dialog.innerHTML = `
    <form method="dialog" class="stack" style="gap:0.75rem;">
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h3 style="margin:0;">Đối chiếu Câu ${q?.number ?? ''} với trang ${pageNum} của PDF</h3>
        <button type="submit" class="btn btn-outline">Đóng</button>
      </div>
      <div style="display:grid; grid-template-columns:minmax(0,1.2fr) minmax(0,1fr); gap:1rem; align-items:start;">
        <div id="pdf-page-view-scroll" style="overflow:auto; max-height:75vh; border:1px solid #e2e8f0; border-radius:8px;"></div>
        <div class="stack" style="gap:0.5rem; max-height:75vh; overflow:auto; font-size:0.9rem;">
          <div class="muted" style="font-size:0.78rem; font-weight:700;">NỘI DUNG ĐÃ IMPORT (LaTeX thô)</div>
          <div style="white-space:pre-wrap; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.6rem;">${escapeHtml(q?.text || '')}</div>
          ${opts.map((o, i) => `<div>${'ABCD'[i] || ''}. ${escapeHtml(o)}</div>`).join('')}
          <div><strong>Đáp án:</strong> ${escapeHtml(q?.correctAnswer || '(chưa có)')}</div>
        </div>
      </div>
    </form>`;
  if (page.canvas) {
    const copy = document.createElement('canvas');
    copy.width = page.canvas.width;
    copy.height = page.canvas.height;
    copy.getContext('2d').drawImage(page.canvas, 0, 0);
    copy.style.width = '100%';
    copy.style.height = 'auto';
    dialog.querySelector('#pdf-page-view-scroll').appendChild(copy);
  }
  dialog.showModal();
}

// Mục lục câu ở thanh dưới của trình soạn đề, viền màu theo kết quả kiểm tra từng câu
function renderQuestionIndex(indexBox, draft, check) {
  indexBox.innerHTML = draft.questions.map((_, i) => {
    const level = check.items[i]?.level || 'ok';
    return `<button type="button" data-jump="${i}" aria-label="Đi tới câu ${i + 1}" style="border-left:4px solid ${CHECK_LEVEL_COLOR[level]};">${i + 1}</button>`;
  }).join('');
}

function renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin) {
  const check = checkImportedQuestions(draft.questions, { expectedCount: adminState.expectedCount });
  const barEl = listEl.parentElement?.querySelector('#import-check-bar');
  if (barEl) {
    barEl.innerHTML = renderCheckBar(check.summary);
    barEl.querySelector('#btn-ai-check-flagged')?.addEventListener('click', () => runAiCheckFlagged(draft, listEl, rootContainer, tabContainer, admin));
    barEl.querySelector('#import-check-only-issues')?.addEventListener('change', (e) => {
      adminState.checkOnlyIssues = e.target.checked;
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });
  }

  const indexBox = tabContainer.querySelector('#question-index');
  if (indexBox) renderQuestionIndex(indexBox, draft, check);

  if (!draft.questions.length) {
    listEl.innerHTML = `
      <div class="card muted" style="text-align:center; padding:2rem;">
        Chưa có câu hỏi nào. Hãy tải lên file DOCX/PDF/JSON/CSV ở khung trên hoặc bấm "+ Thêm câu hỏi thủ công".
      </div>
    `;
    return;
  }

  const canCropPdf = adminState.pdfPages.length > 0;

  listEl.innerHTML = draft.questions
    .map((q, idx) => {
      const qType = q.type || 'multiple_choice';
      const safeImg = sanitizeImageUrl(q.imageUrl || '');
      const safeExpImg = sanitizeImageUrl(q.explanationImageUrl || '');
      const subItems =
        Array.isArray(q.subItems) && q.subItems.length === 4
          ? q.subItems
          : [
              { key: 'a', text: q.options?.[0] || '', correct: true },
              { key: 'b', text: q.options?.[1] || '', correct: false },
              { key: 'c', text: q.options?.[2] || '', correct: true },
              { key: 'd', text: q.options?.[3] || '', correct: false }
            ];

      return `
        <div class="card stack" data-q-index="${idx}" data-check-level="${check.items[idx]?.level || 'ok'}" style="border-left:4px solid ${CHECK_LEVEL_COLOR[check.items[idx]?.level || 'ok']};${adminState.checkOnlyIssues && check.items[idx]?.level === 'ok' ? 'display:none;' : ''}">${renderCardCheck(check.items[idx])}${renderAiSuggestion(adminState.aiSuggestions.get(Number(q.number)))}
          <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
            <div class="row" style="gap:0.5rem; align-items:center; flex-wrap:wrap;">
              <strong>Câu ${idx + 1}</strong>
              <select class="q-type-select" style="padding:0.25rem 0.5rem; border-radius:6px; border:1px solid #cbd5e1;">
                <option value="multiple_choice" ${qType === 'multiple_choice' ? 'selected' : ''}>Trắc nghiệm 4 lựa chọn (A/B/C/D)</option>
                <option value="true_false" ${qType === 'true_false' ? 'selected' : ''}>Đúng / Sai (a, b, c, d)</option>
                <option value="short_answer" ${qType === 'short_answer' ? 'selected' : ''}>Điền đáp án ngắn (HSA / THPT)</option>
                <option value="essay" ${qType === 'essay' ? 'selected' : ''}>Tự luận</option>
              </select>
              <label style="font-size:0.85rem;">Điểm:
                <input type="number" class="q-points-input" step="0.25" min="0.25" style="width:70px; padding:0.2rem 0.4rem;" value="${Number(q.points) || 1}">
              </label>
            </div>
            <div class="row" style="gap:0.4rem; flex-wrap:wrap;">
              ${
                canCropPdf
                  ? `<button type="button" class="btn btn-outline btn-crop-pdf" data-page="${Number(q.sourcePage) || 1}" style="font-size:0.82rem;">✂️ Cắt hình từ PDF</button>`
                  : ''
              }
              ${canCropPdf && q.sourcePage ? `<button type="button" class="btn btn-outline btn-view-page" data-page="${Number(q.sourcePage) || 1}" style="font-size:0.82rem;">🔍 Xem trang PDF</button>` : ''}
              <label class="btn btn-outline" style="font-size:0.82rem; cursor:pointer; margin:0;">
                🖼️ Tải ảnh
                <input type="file" class="q-image-upload" accept="image/*" style="display:none;">
              </label>
              <button type="button" class="btn btn-outline btn-save-bank" style="font-size:0.82rem;">💾 Lưu vào ngân hàng</button>
              <button type="button" class="btn btn-outline btn-remove-q" style="color:#dc2626; font-size:0.82rem;">Xóa câu</button>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1rem;">
            <div class="field" style="margin:0;">
              <label style="font-size:0.82rem;">Mã nguồn câu hỏi (LaTeX trong <code>$...$</code>, hỗ trợ Ctrl+V dán ảnh)</label>
              <textarea class="q-text-input" rows="4">${escapeHtml(q.text || q.questionText || '')}</textarea>
            </div>
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.75rem; overflow-x:auto;">
              <div style="font-size:0.75rem; font-weight:700; color:#64748b; text-transform:uppercase; margin-bottom:0.4rem;">Xem trước hiển thị Toán học</div>
              <div class="q-math-preview" style="line-height:1.6;"></div>
              ${
                safeImg
                  ? `<div style="margin-top:0.6rem; text-align:center;">
                      <img src="${safeImg}" alt="Hình câu ${idx + 1}" style="max-height:210px; max-width:100%; border-radius:6px; border:1px solid #cbd5e1; background:#fff; padding:4px;">
                      <div style="margin-top:0.25rem;">
                        <button type="button" class="btn btn-outline btn-clear-img" style="font-size:0.75rem; padding:0.15rem 0.5rem; color:#dc2626;">Gỡ hình ảnh</button>
                      </div>
                    </div>`
                  : ''
              }
            </div>
          </div>

          ${
            qType === 'multiple_choice'
              ? `<div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.6rem;">
                  ${['A', 'B', 'C', 'D']
                    .map((letter, optIdx) => {
                      const optVal = q.options?.[optIdx] ?? '';
                      const isCorrect = String(q.correctAnswer || '').trim().toUpperCase() === letter;
                      return `
                        <div class="row" style="gap:0.4rem; align-items:center;">
                          <input type="radio" name="correct_${idx}" value="${letter}" class="q-mc-correct" ${isCorrect ? 'checked' : ''} title="Đáp án đúng">
                          <strong>${letter}.</strong>
                          <input type="text" class="q-mc-opt" data-opt-idx="${optIdx}" value="${escapeHtml(optVal)}" placeholder="Phương án ${letter} ($...$)" style="flex:1;">
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
              : qType === 'true_false'
              ? `<div class="stack" style="gap:0.45rem;">
                  ${subItems
                    .map(
                      (item, sIdx) => `
                      <div class="row" style="gap:0.5rem; align-items:center;">
                        <strong>${escapeHtml(item.key)})</strong>
                        <input type="text" class="q-tf-text" data-sub-idx="${sIdx}" value="${escapeHtml(item.text)}" placeholder="Mệnh đề ${escapeHtml(item.key)}" style="flex:1;">
                        <select class="q-tf-correct" data-sub-idx="${sIdx}" style="width:95px; padding:0.25rem;">
                          <option value="true" ${item.correct ? 'selected' : ''}>Đúng</option>
                          <option value="false" ${!item.correct ? 'selected' : ''}>Sai</option>
                        </select>
                      </div>
                    `
                    )
                    .join('')}
                </div>`
              : qType === 'short_answer'
              ? `<div class="field" style="margin:0;">
                  <label style="font-size:0.85rem;">Đáp số chuẩn (ngăn cách cách viết tương đương bằng <code>|</code>, VD: <code>7/3 | 2,33</code>)</label>
                  <input type="text" class="q-short-correct" value="${escapeHtml(q.correctAnswer || '')}" placeholder="VD: -12">
                </div>`
              : `<p class="muted" style="margin:0; font-size:0.85rem;">Câu hỏi Tự luận: Học sinh trình bày lời giải, Giáo viên chấm điểm ở tab Bài nộp.</p>`
          }

          <details ${q.explanation || safeExpImg ? 'open' : ''} style="border-top:1px solid #e2e8f0; padding-top:0.65rem;">
            <summary style="cursor:pointer; font-size:0.88rem; color:#0f766e; font-weight:600;">💡 Lời giải chi tiết / Hướng dẫn chấm</summary>
            <div class="stack" style="margin-top:0.65rem;">
              <div class="row" style="gap:0.4rem; flex-wrap:wrap; justify-content:flex-end;">
                ${
                  canCropPdf
                    ? `<button type="button" class="btn btn-outline btn-crop-exp-pdf" data-page="${Number(q.sourcePage) || 1}" style="font-size:0.82rem;">✂️ Cắt hình lời giải từ PDF</button>`
                    : ''
                }
                <label class="btn btn-outline" style="font-size:0.82rem; cursor:pointer; margin:0;">
                  🖼️ Tải ảnh lời giải
                  <input type="file" class="q-exp-image-upload" accept="image/*" style="display:none;">
                </label>
              </div>
              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1rem;">
                <div class="field" style="margin:0;">
                  <label style="font-size:0.82rem;">Mã nguồn lời giải (LaTeX trong <code>$...$</code>, hỗ trợ Ctrl+V dán ảnh)</label>
                  <textarea class="q-exp-input" rows="4" placeholder="Nhập lời giải chi tiết có hỗ trợ LaTeX $...$">${escapeHtml(q.explanation || '')}</textarea>
                </div>
                <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:0.75rem; overflow-x:auto;">
                  <div style="font-size:0.75rem; font-weight:700; color:#15803d; text-transform:uppercase; margin-bottom:0.4rem;">Xem trước hiển thị Lời giải</div>
                  <div class="q-exp-preview" style="line-height:1.6;"></div>
                  ${
                    safeExpImg
                      ? `<div style="margin-top:0.6rem; text-align:center;">
                          <img src="${safeExpImg}" alt="Hình lời giải câu ${idx + 1}" style="max-height:210px; max-width:100%; border-radius:6px; border:1px solid #86efac; background:#fff; padding:4px;">
                          <button type="button" class="btn btn-outline btn-clear-exp-img" style="display:block; margin:0.25rem auto 0; font-size:0.75rem; padding:0.15rem 0.5rem; color:#dc2626;">Gỡ hình ảnh lời giải</button>
                        </div>`
                      : ''
                  }
                </div>
              </div>
            </div>
          </details>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('.btn-view-page').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.closest('[data-q-index]')?.dataset.qIndex);
      openPdfPageViewer(Number(btn.dataset.page) || 1, draft.questions[idx]);
    });
  });

  listEl.querySelectorAll('[data-q-index]').forEach((cardEl) => {
    const idx = Number(cardEl.dataset.qIndex);
    const q = draft.questions[idx];
    cardEl.querySelector('.btn-ai-apply')?.addEventListener('click', () => {
      const s = adminState.aiSuggestions.get(Number(q.number));
      if (!s) return;
      if (s.text) {
        q.text = s.text;
        delete q.questionText;
      }
      if (q.type === 'multiple_choice' && s.options.length === 4) q.options = [...s.options];
      if (s.correctAnswer) {
        q.correctAnswer = q.type === 'multiple_choice' && /^[A-D]$/i.test(s.correctAnswer)
          ? s.correctAnswer.toUpperCase()
          : s.correctAnswer;
      }
      if (s.imageUrl && !q.imageUrl) q.imageUrl = s.imageUrl;
      adminState.aiSuggestions.delete(Number(q.number));
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });
    cardEl.querySelector('.btn-ai-dismiss')?.addEventListener('click', () => {
      adminState.aiSuggestions.delete(Number(q.number));
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });
    const previewEl = cardEl.querySelector('.q-math-preview');
    const textInput = cardEl.querySelector('.q-text-input');

    const updateMathPreview = () => {
      const currentText = q.text || q.questionText || '';
      let previewHtml = `<div>${formatRichQuestionHtml(currentText)}</div>`;
      if ((q.type || 'multiple_choice') === 'multiple_choice' && Array.isArray(q.options)) {
        previewHtml += `<div style="margin-top:0.5rem; display:grid; grid-template-columns:1fr 1fr; gap:0.25rem 0.75rem; font-size:0.9rem;">
          ${['A', 'B', 'C', 'D']
            .map((L, i) => `<div><strong>${L}.</strong> ${formatRichQuestionHtml(q.options[i] || '')}</div>`)
            .join('')}
        </div>`;
      }
      previewEl.innerHTML = previewHtml;
      renderMath(previewEl);
    };
    updateMathPreview();

    textInput.addEventListener('input', () => {
      q.text = textInput.value;
      delete q.questionText;
      updateMathPreview();
    });

    textInput.addEventListener('paste', async (e) => {
      const items = e.clipboardData?.items || [];
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          const blob = item.getAsFile();
          if (blob) {
            q.imageUrl = await compressImageToWebp(blob, 900, 0.85);
            showToast(`Đã dán hình minh họa vào Câu ${idx + 1}!`, 'success');
            renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
          }
          break;
        }
      }
    });

    cardEl.querySelector('.q-type-select').addEventListener('change', (e) => {
      q.type = e.target.value;
      if (q.type === 'multiple_choice' && (!Array.isArray(q.options) || q.options.length < 4)) {
        q.options = ['', '', '', ''];
        q.correctAnswer = 'A';
      } else if (q.type === 'true_false' && !Array.isArray(q.subItems)) {
        q.subItems = [
          { key: 'a', text: q.options?.[0] || '', correct: true },
          { key: 'b', text: q.options?.[1] || '', correct: false },
          { key: 'c', text: q.options?.[2] || '', correct: true },
          { key: 'd', text: q.options?.[3] || '', correct: false }
        ];
      }
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });

    ['change', 'input'].forEach((type) => cardEl.querySelector('.q-points-input').addEventListener(type, (e) => {
      q.points = Math.max(0.1, Number(e.target.value) || 1);
    }));

    cardEl.querySelectorAll('.q-mc-opt').forEach((optInput) => {
      optInput.addEventListener('input', () => {
        if (!Array.isArray(q.options)) q.options = ['', '', '', ''];
        q.options[Number(optInput.dataset.optIdx)] = optInput.value;
        updateMathPreview();
      });
    });

    cardEl.querySelectorAll('.q-mc-correct').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (radio.checked) q.correctAnswer = radio.value;
      });
    });

    cardEl.querySelectorAll('.q-tf-text').forEach((tfIn) => {
      tfIn.addEventListener('input', () => {
        q.subItems[Number(tfIn.dataset.subIdx)].text = tfIn.value;
      });
    });

    cardEl.querySelectorAll('.q-tf-correct').forEach((tfSel) => {
      tfSel.addEventListener('change', () => {
        q.subItems[Number(tfSel.dataset.subIdx)].correct = tfSel.value === 'true';
      });
    });

    const shortInput = cardEl.querySelector('.q-short-correct');
    if (shortInput) {
      shortInput.addEventListener('input', () => {
        q.correctAnswer = shortInput.value.trim();
      });
    }

    const expPreviewEl = cardEl.querySelector('.q-exp-preview');
    const expInput = cardEl.querySelector('.q-exp-input');
    const updateExpPreview = () => {
      if (!expPreviewEl) return;
      expPreviewEl.innerHTML = q.explanation
        ? formatRichQuestionHtml(q.explanation)
        : '<span class="muted" style="font-size:0.85rem;">Chưa có nội dung lời giải.</span>';
      renderMath(expPreviewEl);
    };
    updateExpPreview();
    expInput.addEventListener('input', (e) => {
      q.explanation = e.target.value;
      updateExpPreview();
    });
    expInput.addEventListener('paste', async (e) => {
      for (const item of e.clipboardData?.items || []) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          const blob = item.getAsFile();
          if (blob) {
            q.explanationImageUrl = await compressImageToWebp(blob, 900, 0.85);
            showToast(`Đã dán hình minh họa lời giải vào Câu ${idx + 1}!`, 'success');
            renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
          }
          break;
        }
      }
    });

    const expUpload = cardEl.querySelector('.q-exp-image-upload');
    expUpload?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      q.explanationImageUrl = await compressImageToWebp(file, 900, 0.85);
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });

    cardEl.querySelector('.btn-clear-exp-img')?.addEventListener('click', () => {
      q.explanationImageUrl = '';
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });

    const cropExpBtn = cardEl.querySelector('.btn-crop-exp-pdf');
    cropExpBtn?.addEventListener('click', () => {
      openPdfCropperModal(rootContainer, Number(cropExpBtn.dataset.page) || 1, (croppedDataUrl) => {
        q.explanationImageUrl = croppedDataUrl;
        showToast(`Đã cập nhật hình cắt lời giải từ PDF cho Câu ${idx + 1}!`, 'success');
        renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
      });
    });

    cardEl.querySelector('.q-image-upload').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      q.imageUrl = await compressImageToWebp(file, 900, 0.85);
      renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
    });

    const clearImgBtn = cardEl.querySelector('.btn-clear-img');
    if (clearImgBtn) {
      clearImgBtn.addEventListener('click', () => {
        q.imageUrl = '';
        renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
      });
    }

    const cropBtn = cardEl.querySelector('.btn-crop-pdf');
    if (cropBtn) {
      cropBtn.addEventListener('click', () => {
        openPdfCropperModal(rootContainer, Number(cropBtn.dataset.page) || 1, (croppedDataUrl) => {
          q.imageUrl = croppedDataUrl;
          showToast(`Đã cập nhật hình cắt từ PDF cho Câu ${idx + 1}!`, 'success');
          renderStagingQuestionCards(listEl, draft, rootContainer, tabContainer, admin);
        });
      });
    }

    cardEl.querySelector('.btn-save-bank').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await addBankQuestion(bankQuestionForDraft(q));
        showToast(`Đã lưu Câu ${idx + 1} vào ngân hàng.`, 'success');
      } catch (err) {
        showToast(friendlyError(err), 'error');
      } finally {
        btn.disabled = false;
      }
    });

    cardEl.querySelector('.btn-remove-q').addEventListener('click', () => {
      draft.questions.splice(idx, 1);
      renderEditorTab(tabContainer, rootContainer, admin);
    });
  });
}

function openPdfCropperModal(rootContainer, initialPageNum, onCropped) {
  const dialog = rootContainer.querySelector('#pdf-crop-dialog');
  const pageSelect = dialog.querySelector('#pdf-crop-page-select');
  const displayCanvas = dialog.querySelector('#pdf-crop-canvas');
  const boxEl = dialog.querySelector('#pdf-crop-box');
  const wrapper = dialog.querySelector('#pdf-crop-wrapper');
  const confirmBtn = dialog.querySelector('#btn-confirm-crop');
  const cancelBtn = dialog.querySelector('#btn-cancel-crop');

  if (!adminState.pdfPages.length) return;

  pageSelect.innerHTML = adminState.pdfPages
    .map(
      (p) =>
        `<option value="${p.pageNumber}" ${p.pageNumber === initialPageNum ? 'selected' : ''}>Trang ${p.pageNumber}</option>`
    )
    .join('');

  let activeSourceCanvas = null;
  let selectionNorm = null;
  let isDragging = false;
  let startX = 0;
  let startY = 0;

  const drawSelectedPage = async (pageNum) => {
    confirmBtn.disabled = true;
    const found =
      adminState.pdfPages.find((p) => p.pageNumber === pageNum) || adminState.pdfPages[0];
    if (!found.canvas && typeof found.getCanvas === 'function') {
      found.canvas = await found.getCanvas();
    }
    activeSourceCanvas = found.canvas;
    if (!activeSourceCanvas) return;
    displayCanvas.width = activeSourceCanvas.width;
    displayCanvas.height = activeSourceCanvas.height;
    displayCanvas.getContext('2d').drawImage(activeSourceCanvas, 0, 0);
    boxEl.style.display = 'none';
    selectionNorm = null;
    confirmBtn.disabled = true;
  };

  drawSelectedPage(initialPageNum);
  pageSelect.onchange = () => drawSelectedPage(Number(pageSelect.value));

  const getRelCoords = (clientX, clientY) => {
    const rect = displayCanvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, clientY - rect.top)),
      w: rect.width,
      h: rect.height
    };
  };

  wrapper.onpointerdown = (e) => {
    e.preventDefault();
    wrapper.setPointerCapture(e.pointerId);
    const pos = getRelCoords(e.clientX, e.clientY);
    isDragging = true;
    startX = pos.x;
    startY = pos.y;
    boxEl.style.left = `${startX}px`;
    boxEl.style.top = `${startY}px`;
    boxEl.style.width = '0px';
    boxEl.style.height = '0px';
    boxEl.style.display = 'block';
  };

  wrapper.onpointermove = (e) => {
    if (!isDragging) return;
    const pos = getRelCoords(e.clientX, e.clientY);
    const x1 = Math.min(startX, pos.x);
    const y1 = Math.min(startY, pos.y);
    const x2 = Math.max(startX, pos.x);
    const y2 = Math.max(startY, pos.y);

    boxEl.style.left = `${x1}px`;
    boxEl.style.top = `${y1}px`;
    boxEl.style.width = `${x2 - x1}px`;
    boxEl.style.height = `${y2 - y1}px`;

    if (x2 - x1 > 12 && y2 - y1 > 12) {
      selectionNorm = [
        Math.round((y1 / pos.h) * 1000),
        Math.round((x1 / pos.w) * 1000),
        Math.round((y2 / pos.h) * 1000),
        Math.round((x2 / pos.w) * 1000)
      ];
      confirmBtn.disabled = false;
    }
  };

  wrapper.onpointerup = () => {
    isDragging = false;
  };

  cancelBtn.onclick = () => dialog.close();
  confirmBtn.onclick = () => {
    if (activeSourceCanvas && selectionNorm) {
      const dataUrl = cropCanvasRegion(activeSourceCanvas, selectionNorm, 6);
      if (dataUrl) onCropped(dataUrl);
    }
    dialog.close();
  };

  enableDialogBackdropClose(dialog);
  dialog.showModal();
}

function renderClassesTab(tabContainer, classes, rootContainer, admin) {
  const joinLink = window.location.origin + window.location.pathname + '#student';
  tabContainer.innerHTML = `
    <div class="stack">
      <div class="card stack">
        <h3 style="margin:0;">Tạo lớp học mới</h3>
        <p class="muted" style="margin:0; font-size:0.9rem;">Học sinh mở trang <code>${escapeHtml(joinLink)}</code> và nhập mã lớp để vào lớp.</p>
        <form id="create-class-form" class="row" style="gap:0.5rem; flex-wrap:wrap;">
          <input type="text" id="new-class-name" maxlength="120" required placeholder="VD: Toán 12A1 - HK1" style="flex:1; min-width:240px;">
          <button type="submit" class="btn btn-primary">+ Tạo lớp</button>
        </form>
      </div>

      ${classes.length ? classes.map((c) => `
        <div class="card stack">
          <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
            <div>
              <h3 style="margin:0;">${escapeHtml(c.name)}</h3>
              <p class="muted" style="margin:0.25rem 0 0; font-size:0.9rem;">Mã mời: <strong style="font-size:1.1rem; letter-spacing:0.12em; color:#1d4ed8;">${escapeHtml(c.join_code)}</strong></p>
            </div>
            <div class="row" style="gap:0.5rem; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" data-invite="${escapeHtml(c.join_code)}" data-class-name="${escapeHtml(c.name)}">🔗 Sao chép link mời</button>
              <button type="button" class="btn btn-outline" data-delete-class="${escapeHtml(c.id)}" style="color:#dc2626;">Xóa lớp</button>
            </div>
          </div>
          <details data-roster="${escapeHtml(c.id)}">
            <summary style="cursor:pointer; font-weight:600; color:#2563eb;">Danh sách học sinh</summary>
            <div class="roster-body" style="margin-top:0.5rem;"><span class="muted">Đang tải...</span></div>
          </details>
        </div>`).join('') : '<div class="card muted" style="text-align:center; padding:2rem;">Chưa có lớp nào.</div>'}
    </div>
  `;

  tabContainer.querySelector('#create-class-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = tabContainer.querySelector('#new-class-name').value.trim();
    if (!name) return;
    try {
      await createClass(name);
      showToast('Đã tạo lớp.', 'success');
      renderAdminDashboard(rootContainer, admin);
    } catch (err) {
      showToast(friendlyError(err), 'error');
    }
  });

  tabContainer.querySelectorAll('[data-invite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const link = window.location.origin + window.location.pathname + '#student-join=' + btn.dataset.invite;
      const message = 'Vào lớp ' + btn.dataset.className + ' trên ExamLite: ' + link + ' (mã lớp ' + btn.dataset.invite + ')';
      try {
        await navigator.clipboard.writeText(message);
        showToast('Đã sao chép lời mời. Dán vào Zalo hoặc nhóm lớp.', 'success');
      } catch {
        window.prompt('Sao chép lời mời:', message);
      }
    });
  });

  tabContainer.querySelectorAll('[data-delete-class]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Xóa lớp này? Danh sách học sinh và các lượt giao đề của lớp sẽ bị xóa.')) return;
      try {
        await deleteClass(btn.dataset.deleteClass);
        showToast('Đã xóa lớp.', 'info');
        renderAdminDashboard(rootContainer, admin);
      } catch (err) {
        showToast(friendlyError(err), 'error');
      }
    });
  });

  tabContainer.querySelectorAll('details[data-roster]').forEach((det) => {
    det.addEventListener('toggle', async () => {
      if (!det.open || det.dataset.loaded) return;
      det.dataset.loaded = '1';
      const body = det.querySelector('.roster-body');
      try {
        const rows = await listRoster(det.dataset.roster);
        body.innerHTML = rows.length
          ? '<table class="math-table"><thead><tr><th style="text-align:left;">Họ và tên</th><th>Lớp / Trường</th><th>Vào lớp lúc</th></tr></thead><tbody>' +
            rows.map((r) => '<tr><td style="text-align:left;">' + escapeHtml(r.student_name) + '</td><td>' + escapeHtml(r.student_info || '—') + '</td><td>' + formatDateTime(r.joined_at) + '</td></tr>').join('') +
            '</tbody></table>'
          : '<span class="muted">Chưa có học sinh nào vào lớp.</span>';
      } catch (err) {
        body.innerHTML = '<span style="color:#dc2626;">' + escapeHtml(friendlyError(err)) + '</span>';
      }
    });
  });
}

async function renderSubmissionsTab(tabContainer, exams, rootContainer, admin) {
  if (!exams.length) {
    tabContainer.innerHTML = '<div class="card muted" style="text-align:center; padding:2rem;">Chưa có đề thi nào để xem bài nộp.</div>';
    return;
  }
  const examId = exams.some((e) => e.id === adminState.submissionFilterExamId)
    ? adminState.submissionFilterExamId
    : exams[0].id;
  adminState.submissionFilterExamId = examId;

  tabContainer.innerHTML = `
    <div class="stack">
      <div class="card row-between" style="flex-wrap:wrap; gap:0.75rem;">
        <div class="row" style="gap:0.5rem; align-items:center;">
          <label for="sub-exam-filter" style="font-weight:600;">Đề thi:</label>
          <select id="sub-exam-filter" style="padding:0.4rem 0.7rem; border-radius:6px; border:1px solid #cbd5e1;">
            ${exams.map((ex) => `<option value="${escapeHtml(ex.id)}" ${ex.id === examId ? 'selected' : ''}>${escapeHtml(ex.title)}</option>`).join('')}
          </select>
        </div>
        <div class="row" style="gap:0.5rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" id="btn-export-xlsx">📊 Xuất Excel (.xlsx)</button>
<button type="button" class="btn btn-outline" id="btn-drop-photos" hidden></button>
          <span class="muted" id="photo-usage" hidden></span>
          <button type="button" class="btn btn-outline" id="btn-export-csv">⬇️ Xuất CSV điểm</button>
          <button type="button" class="btn btn-outline" id="btn-jump-stats" hidden>📈 Xem thống kê</button>
        </div>
      </div>
      <div id="attempt-list" class="stack"><div class="muted">Đang tải bài nộp...</div></div>
      <div id="analytics" class="stack" hidden>
        <div id="score-box"></div>
        <div id="item-box"></div>
        <div id="redo-stats-box"></div>
        <div id="stats-box" class="card muted">Đang tính thống kê...</div>
      </div>
    </div>
  `;

  tabContainer.querySelector('#sub-exam-filter').addEventListener('change', (e) => {
    adminState.submissionFilterExamId = e.target.value;
    renderAdminDashboard(rootContainer, admin);
  });

  const typeLabel = { multiple_choice: 'Trắc nghiệm', true_false: 'Đúng/Sai', short_answer: 'Điền đáp số', essay: 'Tự luận' };
  let attemptsCache = [];
  let statsCache = null;

  const showStats = (stats) => {
    const statsBox = tabContainer.querySelector('#stats-box');
    // Chưa ai nộp thì không hiện gì thêm: bảng toàn số 0 không giúp được giáo viên
    tabContainer.querySelector('#analytics').hidden = !stats.submitted;
    tabContainer.querySelector('#btn-jump-stats').hidden = !stats.submitted;
    if (!stats.submitted) {
      statsBox.innerHTML = '';
      return;
    }
    const wasOpen = statsBox.querySelector('details')?.open;
    statsBox.className = 'card stack';
    statsBox.innerHTML = `
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h3 style="margin:0;">Thống kê đề</h3>
        <span class="muted">Bài đã nộp: <strong>${stats.submitted}</strong> · Điểm trung bình: <strong>${stats.average_score ?? '—'}</strong></span>
      </div>
      ${stats.questions.length ? `<details ${wasOpen ? 'open' : ''}><summary style="cursor:pointer; font-weight:600; color:#2563eb;">Tỉ lệ đúng từng câu</summary>
      <div style="overflow-x:auto;"><table class="math-table">
        <thead><tr><th>Câu</th><th>Loại</th><th>Điểm</th><th>Số bài làm</th><th>Tỉ lệ đúng</th></tr></thead>
        <tbody>
          ${stats.questions.map((q) => `<tr>
            <td>Câu ${q.position}</td>
            <td>${typeLabel[q.type] || q.type}</td>
            <td>${q.points}</td>
            <td>${q.answered}</td>
            <td>${q.type === 'essay' || q.correct_rate === null ? '—' : Math.round(q.correct_rate * 100) + '%'}</td>
          </tr>`).join('')}
        </tbody>
      </table></div></details>` : ''}
    `;
  };
  tabContainer.querySelector('#btn-jump-stats').addEventListener('click', () => {
    tabContainer.querySelector('#analytics').scrollIntoView({ block: 'start' });
  });

  // Phân tích câu hỏi tải riêng: lỗi ở đây không làm hỏng phần còn lại của tab
  const itemBox = tabContainer.querySelector('#item-box');
  let itemClassId = '';
  let itemRequest = 0;
  const redoBox = tabContainer.querySelector('#redo-stats-box');
  const showProLock = () => {
    redoBox.innerHTML = '';
    itemBox.innerHTML = proLockHtml();
    itemBox.querySelector('button').addEventListener('click', () => openPlansDialog(() => renderAdminDashboard(rootContainer, admin)));
  };
  const loadItemAnalysis = async () => {
    if (!hasProAccess()) return showProLock();
    const request = ++itemRequest;
    // Thống kê sửa sai là phần thêm: lỗi (ví dụ server chưa có chức năng này) thì chỉ ẩn đi
    getRedoStats(examId, itemClassId).then(
      (data) => { if (request === itemRequest) redoBox.innerHTML = redoStatsHtml(data); },
      () => { if (request === itemRequest) redoBox.innerHTML = ''; },
    );
    try {
      const [data, assignments] = await Promise.all([getItemAnalysis(examId, itemClassId), listAssignments(examId)]);
      if (request !== itemRequest) return; // đã có yêu cầu mới hơn
      const classes = assignments.map((a) => ({ id: a.class_id, name: a.classes?.name || '' }));
      itemBox.innerHTML = itemAnalysisHtml(data, { classes, classId: itemClassId });
      itemBox.querySelector('#item-class')?.addEventListener('change', (e) => {
        itemClassId = e.target.value;
        loadItemAnalysis();
      });
      itemBox.querySelectorAll('[data-open-question]').forEach((btn) => {
        btn.addEventListener('click', () => openQuestionInEditor(exams.find((x) => x.id === examId), btn.dataset.openQuestion, rootContainer, admin));
      });
    } catch (err) {
      if (request !== itemRequest) return;
      // Gói vừa hết hạn trong lúc đang mở trang
      if (String(err?.message || '').includes('pro_required')) return showProLock();
      itemBox.innerHTML = '<div class="card muted">Chưa tải được phân tích câu hỏi: ' + escapeHtml(friendlyError(err)) + '</div>';
    }
  };
  loadItemAnalysis();

  // Sau khi chấm tự luận: điểm trên màn hình và trong file xuất phải là điểm mới
  const refresh = async () => {
    loadItemAnalysis();
    const [attempts, stats] = await Promise.all([listAttempts(examId), getExamStats(examId)]);
    attemptsCache = attempts;
    statsCache = stats;
    showStats(stats);
    const box = tabContainer.querySelector('#score-box');
    renderScoreSummary(box, attempts, box.querySelector('#score-class')?.value || '');
  };

  try {
    const [attempts, stats] = await Promise.all([listAttempts(examId), getExamStats(examId)]);
    attemptsCache = attempts;
    statsCache = stats;

    showStats(stats);

    renderScoreSummary(tabContainer.querySelector('#score-box'), attempts);

    const listEl = tabContainer.querySelector('#attempt-list');
    if (!attempts.length) {
      listEl.innerHTML = '<div class="card muted" style="text-align:center; padding:2rem;">Chưa có bài nộp nào cho đề này.</div>';
    } else {
      listEl.innerHTML = attempts.map((a) => {
        const className = a.exam_assignments?.classes?.name || '';
        const submitted = Boolean(a.submitted_at);
        return `
          <div class="card stack" data-attempt-id="${escapeHtml(a.id)}">
            <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
              <div>
                <strong>${escapeHtml(a.student_name || 'Học sinh ẩn danh')}</strong>
                ${className ? `<span class="muted">(Lớp ${escapeHtml(className)}${a.student_info ? ' · ' + escapeHtml(a.student_info) : ''})</span>` : ''}
                · Lượt ${a.attempt_no}
                <div class="muted" style="font-size:0.85rem; margin-top:0.2rem;">
                  ${submitted ? 'Nộp lúc: ' + formatDateTime(a.submitted_at) : 'Đang làm (chưa nộp)'}
                  ${a.tab_switches > 0 ? ` · <span style="color:#b45309;">⚠️ Rời tab ${a.tab_switches} lần</span>` : ''}
                  <span data-redo-of="${escapeHtml(a.id)}"></span>
                </div>
              </div>
              <div class="row" style="gap:0.6rem; align-items:center;">
                <span data-score-of="${escapeHtml(a.id)}" style="font-size:1.1rem; font-weight:800; color:#16a34a;">
                  ${submitted ? Number(a.score ?? 0).toFixed(2) + ' / ' + Number(a.max_score ?? 0).toFixed(2) + ' đ' : '—'}
                </span>
                <button type="button" class="btn btn-outline" data-open-attempt="${escapeHtml(a.id)}">Chi tiết & chấm tự luận</button>
              </div>
            </div>
            <div data-detail-of="${escapeHtml(a.id)}"></div>
          </div>`;
      }).join('');

      listEl.querySelectorAll('[data-open-attempt]').forEach((btn) => {
        btn.addEventListener('click', () => toggleAttemptDetail(listEl, btn.dataset.openAttempt, refresh));
      });

      // Ghi "đã sửa x/y" trên lượt nộp đầu tiên của mỗi em, không phụ thuộc bộ lọc lớp ở trên
      if (hasProAccess()) getRedoStats(examId, '').then((data) => {
        data.attempts.forEach((row) => {
          if (data.open === false && !row.fixed) return;
          const el = listEl.querySelector('[data-redo-of="' + CSS.escape(row.attempt_id) + '"]');
          if (el) el.textContent = ' · Đã sửa ' + row.fixed + '/' + row.wrong + ' câu sai';
        });
      }, () => {});
    }
  } catch (err) {
    // Phân tích câu hỏi tải riêng nên vẫn hiện dù danh sách hoặc thống kê bị lỗi
    tabContainer.querySelector('#analytics').hidden = false;
    if (!statsCache) tabContainer.querySelector('#stats-box').remove();
    tabContainer.querySelector('#attempt-list').innerHTML =
      '<div class="card" style="color:#dc2626;">' + escapeHtml(friendlyError(err)) + '</div>';
  }

  // Ảnh bài giải chiếm dung lượng nhiều nhất: cho giáo viên xóa ảnh của đề đã chấm xong.
  // Database chưa có chức năng ảnh (hoặc lỗi mạng) thì nút cứ ẩn.
  const dropBtn = tabContainer.querySelector('#btn-drop-photos');
  let examPhotos = [];
  const showUsage = () => getPhotoUsage().then((usage) => {
    const el = tabContainer.querySelector('#photo-usage');
    if (!el || !usage) return;
    el.textContent = 'Kho ảnh bài làm: đã dùng ' + usageText(usage);
    el.hidden = !usage.bytes;
  }, () => {});
  showUsage();
  listExamAnswerPhotos(examId).then((photos) => {
    examPhotos = photos || [];
    if (!examPhotos.length) return;
    const size = examPhotos.reduce((sum, p) => sum + p.size, 0);
    dropBtn.textContent = '🗑 Xóa ảnh bài làm (' + examPhotos.length + ' ảnh, ' + formatBytes(size) + ')';
    dropBtn.hidden = false;
  }, () => {});
  const ungradedNote = () => {
    const ungraded = examPhotos.filter((p) => !p.graded).length;
    return ungraded ? ' Trong đó ' + ungraded + ' ảnh thuộc câu chưa chấm điểm.' : '';
  };
  dropBtn.addEventListener('click', async () => {
    if (!confirm('Xóa ' + examPhotos.length + ' ảnh của các bài đã nộp hoặc hết giờ?' + ungradedNote() + ' Điểm và nhận xét vẫn giữ, nhưng bạn và học sinh không xem lại được ảnh. Không hoàn tác được.')) return;
    dropBtn.disabled = true;
    try {
      await removeAnswerPhotos(examPhotos.map((p) => p.name));
      dropBtn.hidden = true;
      showUsage();
      showToast('Đã xóa ảnh bài làm của đề này.', 'success');
    } catch (err) {
      showToast(friendlyError(err), 'error');
    } finally {
      dropBtn.disabled = false;
    }
  });

  tabContainer.querySelector('#btn-export-csv').addEventListener('click', () => {
    if (!attemptsCache.length) {
      showToast('Chưa có bài nộp để xuất.', 'info');
      return;
    }
    downloadCsv(attemptsCache, examId);
  });

  tabContainer.querySelector('#btn-export-xlsx').addEventListener('click', async (e) => {
    if (!attemptsCache.length) {
      showToast('Chưa có bài nộp để xuất.', 'info');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await downloadXlsx(attemptsCache, statsCache, examId);
    } catch (err) {
      showToast(friendlyError(err), 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

// Phổ điểm và bảng xếp hạng, lọc được theo lớp
function renderScoreSummary(box, attempts, className = '') {
  const s = summarizeScores(attempts, { className });
  const classNames = classNamesOf(attempts);
  if (!s.count && !className) {
    box.innerHTML = '';
    return;
  }
  const peak = Math.max(1, ...s.histogram);
  const bars = s.histogram.map((n, i) =>
    `<div class="score-bar" title="${i}–${i + 1} điểm: ${n} học sinh"><span>${n || ''}</span><i style="height:${Math.round(n / peak * 85)}%"></i></div>`).join('');
  box.innerHTML = `
    <div class="card stack" id="score-summary">
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h3 style="margin:0;">Phổ điểm (thang 10)</h3>
        ${classNames.length > 1 ? `<select id="score-class" aria-label="Lọc theo lớp">
          <option value="">Tất cả lớp</option>
          ${classNames.map((c) => `<option value="${escapeHtml(c)}" ${c === className ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>` : ''}
      </div>
      <div class="muted" style="font-size:0.9rem;">
        Học sinh: <strong>${s.count}</strong> · Trung bình: <strong>${s.mean ?? '—'}</strong> · Trung vị: <strong>${s.median ?? '—'}</strong>
        · Cao nhất: <strong>${s.max ?? '—'}</strong> · Thấp nhất: <strong>${s.min ?? '—'}</strong>
        · Đạt từ 5 trở lên: <strong>${s.passRate ?? '—'}${s.passRate === null ? '' : '%'}</strong>
      </div>
      <div class="score-chart">${bars}</div>
      <div class="score-axis">${s.histogram.map((_, i) => `<span>${i}–${i + 1}</span>`).join('')}</div>
      <details>
        <summary style="cursor:pointer; font-weight:600; color:#2563eb;">Bảng xếp hạng (lượt cao nhất của mỗi học sinh)</summary>
        <div style="overflow-x:auto; margin-top:0.5rem;"><table class="math-table">
          <thead><tr><th>Hạng</th><th>Họ và tên</th><th>Lớp</th><th>Điểm</th><th>Số lượt</th></tr></thead>
          <tbody>${s.ranking.map((r) => `<tr><td>${r.rank}</td><td style="text-align:left;">${escapeHtml(r.name)}</td><td>${escapeHtml(r.className)}</td><td>${r.score10}</td><td>${r.attempts}</td></tr>`).join('')}</tbody>
        </table></div>
      </details>
    </div>`;
  box.querySelector('#score-class')?.addEventListener('change', (e) => renderScoreSummary(box, attempts, e.target.value));
}

const usageText = (usage) => formatBytes(usage.bytes) + ' / ' + Math.round(usage.limit / (1024 * 1024)) + ' MB';

async function toggleAttemptDetail(listEl, attemptId, onGraded) {
  const box = listEl.querySelector('[data-detail-of="' + attemptId + '"]');
  if (box.dataset.open === '1') {
    if (box.dataset.dirty === '1' && !confirm('Bạn chưa lưu điểm và nhận xét của bài này. Đóng lại và bỏ thay đổi?')) return;
    box.dataset.dirty = '';
    box.innerHTML = '';
    box.dataset.open = '';
    return;
  }
  box.dataset.open = '1';
  box.innerHTML = '<div class="muted" style="margin-top:0.75rem;">Đang tải chi tiết...</div>';
  try {
    const detail = await getAttemptDetail(attemptId);
    renderAttemptDetail(box, detail, attemptId, listEl, onGraded);
  } catch (err) {
    box.innerHTML = '<div style="color:#dc2626; margin-top:0.75rem;">' + escapeHtml(friendlyError(err)) + '</div>';
  }
}

function formatTeacherAnswer(item) {
  const ua = item.user_answer;
  if (item.type === 'true_false') {
    if (!ua || typeof ua !== 'object') return '(Bỏ trống)';
    return Object.entries(ua).map(([k, v]) => escapeHtml(k) + ': ' + (v ? 'Đúng' : 'Sai')).join(' · ');
  }
  const html = formatAnswerHtml(ua).trim();
  if (!html) return '(Bỏ trống)';
  if (item.type !== 'multiple_choice' || typeof ua !== 'string') return html;
  const letter = ua.trim().toUpperCase();
  if (!/^[A-D]$/.test(letter)) return html;
  const text = item.body?.options?.['ABCD'.indexOf(letter)];
  return html + (text ? '. ' + formatRichQuestionHtml(text) : '') + seenLetterHtml(item, letter);
}

// Đề đảo đáp án: chữ cái học sinh đã thấy cho một phương án gốc
function seenLetterHtml(item, letter) {
  const shown = Array.isArray(item.option_keys) ? 'ABCD'[item.option_keys.indexOf(letter)] : '';
  return shown && shown !== letter ? ' <span class="muted">(học sinh thấy là ' + shown + ')</span>' : '';
}

function formatTeacherKey(item) {
  const key = item.answer_key;
  if (item.type === 'essay') return '';
  if (item.type === 'true_false') {
    return key && typeof key === 'object'
      ? Object.entries(key).map(([k, v]) => escapeHtml(k) + ': ' + (v ? 'Đúng' : 'Sai')).join(' · ')
      : '';
  }
  return formatRichQuestionHtml(String(key ?? '')) + (item.type === 'multiple_choice' ? seenLetterHtml(item, String(key ?? '')) : '');
}

// Các câu nhắc đến nhau sẽ đi cùng nhau khi đảo câu; hiện ra để giáo viên kiểm tra
function linkedNoteHtml(questions) {
  const groups = describeBlocks(questions.map((q) => ({ type: q.type || 'multiple_choice', text: q.text || q.questionText || '' })));
  return '<div class="muted" id="linked-note" style="font-size:0.85rem;">' + (groups
    ? 'Khi đảo câu, các câu sau đi thành cụm: <strong>' + escapeHtml(groups) + '</strong>. '
    : 'Không thấy câu nào nhắc đến câu khác. ') +
    'Nếu còn câu dùng chung dữ kiện mà chưa được gom, hãy tắt đảo câu.</div>';
}

function figureHtml(url, alt) {
  const safe = sanitizeImageUrl(url || '');
  return safe ? '<div class="question-figure"><img src="' + safe + '" alt="' + escapeHtml(alt) + '" loading="lazy"></div>' : '';
}

function renderAttemptDetail(box, detail, attemptId, listEl, onGraded) {
  const items = detail.items || [];
  box.dataset.open = '1';
  // Đề đảo câu: ghi thêm số câu mà học sinh đã thấy để đối chiếu khi phúc khảo
  const seen = Array.isArray(detail.question_order) ? detail.question_order : [];
  const seenLabel = (item, idx) => {
    const pos = seen.indexOf(item.question_id);
    return pos >= 0 && pos !== idx ? ' <span class="muted" style="font-weight:400;">(học sinh thấy là câu ' + (pos + 1) + ')</span>' : '';
  };
  box.innerHTML = `
    <div class="stack" style="margin-top:0.75rem; padding-top:0.75rem; border-top:1px solid #e2e8f0;">
      ${items.map((item, idx) => {
        const isEssay = item.type === 'essay';
        const scoreControl = isEssay
          ? `<div class="row" style="gap:0.4rem; align-items:center;">
               <label style="font-size:0.85rem;">Điểm tự luận (tối đa ${item.points}):</label>
               <input type="number" class="essay-grade-input" data-q-id="${escapeHtml(item.question_id)}" step="0.25" min="0" max="${item.points}" value="${item.manual ? item.earned : ''}" placeholder="chưa chấm" style="width:96px; padding:0.2rem 0.4rem;">
             </div>`
          : `<span style="font-size:0.85rem; font-weight:600; color:${item.is_correct ? '#16a34a' : '#dc2626'};">${item.earned} / ${item.points} đ</span>`;
        return `
          <div style="padding:0.65rem; background:#f8fafc; border-radius:8px; border:1px solid #e2e8f0;">
            <div class="row-between" style="gap:0.5rem; flex-wrap:wrap;">
              <strong>Câu ${idx + 1}${seenLabel(item, idx)}</strong>
              ${scoreControl}
            </div>
            <div style="margin-top:0.3rem;" class="sub-detail-math">${formatRichQuestionHtml(item.body?.text || '')}</div>
            ${figureHtml(item.body?.imageUrl, 'Hình câu ' + (idx + 1))}
            <div style="margin-top:0.35rem; font-size:0.9rem;"><strong>Bài làm:</strong> <span data-answer-of="${escapeHtml(item.question_id)}">${formatTeacherAnswer(item)}</span></div>
            ${isEssay ? `<div class="essay-tools" data-essay-tools="${escapeHtml(item.question_id)}"></div>` : ''}
            ${isEssay ? '' : `<div style="font-size:0.9rem; color:#15803d;"><strong>Đáp án:</strong> ${formatTeacherKey(item)}</div>`}
            ${item.explanation ? `<div style="font-size:0.85rem; color:#334155; margin-top:0.25rem;"><strong>Lời giải:</strong> ${formatRichQuestionHtml(item.explanation)}</div>` : ''}
            ${figureHtml(item.explanation_image, 'Hình lời giải câu ' + (idx + 1))}
          </div>`;
      }).join('')}
      <div class="row" style="justify-content:flex-end;">
        <button type="button" class="btn btn-primary" data-save-grade="${escapeHtml(attemptId)}">Lưu điểm chấm</button>
      </div>
    </div>`;
  renderMath(box);
  box.dataset.dirty = '';
  const markDirty = () => { box.dataset.dirty = '1'; };
  const collectFeedback = mountEssayGrading(box, detail, { onChange: markDirty });
  box.querySelectorAll('.essay-grade-input').forEach((inp) => inp.addEventListener('input', markDirty));

  box.querySelector('[data-save-grade]').addEventListener('click', async (e) => {
    // Ô để trống là câu chưa chấm: học sinh vẫn thấy "Chờ giáo viên chấm" thay vì 0 điểm
    const manual = {};
    box.querySelectorAll('.essay-grade-input').forEach((inp) => {
      if (inp.value.trim() !== '') manual[inp.dataset.qId] = Math.max(0, Number(inp.value) || 0);
    });
    const saveBtn = e.currentTarget;
    saveBtn.disabled = true;
    // Khóa khung chấm tới khi vẽ lại xong: sửa trong lúc đang lưu sẽ mất khi vẽ lại
    const panel = box.firstElementChild;
    const feedback = collectFeedback?.();
    panel.inert = true;
    try {
      const result = await gradeAttempt(attemptId, manual, feedback);
      box.dataset.dirty = '';
      await onGraded().catch(() => showToast('Đã lưu điểm nhưng chưa làm mới được bảng điểm. Hãy tải lại trang trước khi xuất file.', 'error'));
      const scoreEl = listEl.querySelector('[data-score-of="' + attemptId + '"]');
      if (scoreEl) scoreEl.textContent = Number(result.score).toFixed(2) + ' / ' + Number(result.max_score).toFixed(2) + ' đ';
      showToast('Đã lưu điểm chấm.', 'success');
      renderAttemptDetail(box, await getAttemptDetail(attemptId), attemptId, listEl, onGraded);
    } catch (err) {
      showToast(friendlyError(err), 'error');
      saveBtn.disabled = false;
      panel.inert = false;
    }
  });
}

const QUESTION_TYPE_LABEL = { multiple_choice: 'Trắc nghiệm', true_false: 'Đúng/Sai', short_answer: 'Điền đáp số', essay: 'Tự luận' };

// Excel: sheet "Điểm" theo từng bài nộp, sheet "Theo câu" theo tỉ lệ đúng từng câu
async function downloadXlsx(attempts, stats, examId) {
  const header = ['Họ tên', 'Lớp', 'Thông tin', 'Lượt', 'Bắt đầu', 'Nộp lúc', 'Điểm', 'Điểm tối đa', 'Số lần rời tab'];
  const rows = attempts.map((a) => [
    a.student_name || '',
    a.exam_assignments?.classes?.name || '',
    a.student_info || '',
    a.attempt_no,
    formatExportTime(a.started_at),
    formatExportTime(a.submitted_at),
    a.score ?? '',
    a.max_score ?? '',
    a.tab_switches,
  ]);
  const sheets = [{ name: 'Điểm', rows: [header, ...rows] }];
  const summary = summarizeScores(attempts);
  if (summary.count) {
    sheets.push({
      name: 'Xếp hạng',
      rows: [
        ['Hạng', 'Họ tên', 'Lớp', 'Thông tin', 'Điểm (thang 10)', 'Số lượt'],
        ...summary.ranking.map((r) => [r.rank, r.name, r.className, r.info, r.score10, r.attempts]),
      ],
    });
  }
  if (stats?.questions?.length) {
    sheets.push({
      name: 'Theo câu',
      rows: [
        ['Câu', 'Loại', 'Điểm', 'Số bài làm', 'Tỉ lệ đúng (%)'],
        ...stats.questions.map((q) => [
          q.position,
          QUESTION_TYPE_LABEL[q.type] || q.type,
          q.points,
          q.answered,
          q.type === 'essay' || q.correct_rate == null ? '' : Math.round(q.correct_rate * 1000) / 10,
        ]),
      ],
    });
  }
  const blob = await buildXlsx(sheets);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'diem-' + String(examId).slice(0, 8) + '.xlsx';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// Câu lấy từ ngân hàng: bỏ id/số thứ tự/trang PDF để đề mới có thứ tự và id riêng
function bankQuestionForDraft(q) {
  const { id, number, sourcePage, vectorFigure, ...rest } = q || {};
  return JSON.parse(JSON.stringify(rest));
}

function openQuestionBankDialog(onPick) {
  const old = document.getElementById('bank-dialog');
  if (old) old.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'bank-dialog';
  dialog.className = 'modal';
  dialog.style.cssText = 'max-width:760px; width:95%; border-radius:12px; border:1px solid #cbd5e1; padding:1.25rem;';
  dialog.innerHTML = `
    <div class="stack">
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <h2 style="margin:0; font-size:1.15rem;">📚 Ngân hàng câu hỏi của bạn</h2>
        <button type="button" class="btn btn-outline" id="bank-close">Đóng</button>
      </div>
      <input type="search" id="bank-search" placeholder="Tìm theo nội dung câu hỏi..." style="width:100%;">
      <div id="bank-list" class="stack" style="max-height:60vh; overflow-y:auto;"><div class="muted">Đang tải...</div></div>
    </div>`;
  document.body.appendChild(dialog);
  enableDialogBackdropClose(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('#bank-close').addEventListener('click', () => dialog.close());
  dialog.showModal();

  const listEl = dialog.querySelector('#bank-list');
  let items = [];
  const textOf = (q) => String(q.text || q.questionText || '');
  const render = () => {
    const term = dialog.querySelector('#bank-search').value.trim().toLowerCase();
    const shown = items.filter((it) => !term || textOf(it.question).toLowerCase().includes(term));
    if (!shown.length) {
      listEl.innerHTML = '<div class="muted">' + (items.length
        ? 'Không có câu nào khớp.'
        : 'Ngân hàng đang trống. Bấm "💾 Lưu vào ngân hàng" trên một câu hỏi để thêm vào đây.') + '</div>';
      return;
    }
    listEl.innerHTML = shown.map((it) => `
      <div class="card" style="padding:0.6rem 0.8rem;">
        <div class="row-between" style="gap:0.5rem; flex-wrap:wrap;">
          <strong style="font-size:0.85rem;">${escapeHtml(QUESTION_TYPE_LABEL[it.question.type] || 'Trắc nghiệm')} · ${Number(it.question.points) || 1} điểm</strong>
          <div class="row" style="gap:0.4rem;">
            <button type="button" class="btn btn-primary" data-bank-pick="${escapeHtml(it.id)}" style="font-size:0.85rem;">Thêm vào đề</button>
            <button type="button" class="btn btn-outline" data-bank-del="${escapeHtml(it.id)}" style="color:#dc2626; font-size:0.85rem;">Xóa</button>
          </div>
        </div>
        <div class="muted" style="font-size:0.85rem; margin-top:0.3rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(textOf(it.question).slice(0, 160))}</div>
      </div>`).join('');
    listEl.querySelectorAll('[data-bank-pick]').forEach((btn) => btn.addEventListener('click', () => {
      const picked = items.find((x) => x.id === btn.dataset.bankPick);
      dialog.close();
      if (picked) onPick(picked.question);
    }));
    listEl.querySelectorAll('[data-bank-del]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Xóa câu này khỏi ngân hàng? Các đề đã thêm câu này trước đó không bị ảnh hưởng.')) return;
      try {
        await deleteBankQuestion(btn.dataset.bankDel);
        items = items.filter((x) => x.id !== btn.dataset.bankDel);
        render();
      } catch (err) {
        showToast(friendlyError(err), 'error');
      }
    }));
  };
  dialog.querySelector('#bank-search').addEventListener('input', render);
  listBankQuestions()
    .then((rows) => { items = rows; render(); })
    .catch((err) => { listEl.innerHTML = '<div style="color:#dc2626;">' + escapeHtml(friendlyError(err)) + '</div>'; });
}
function downloadCsv(attempts, examId) {
  const header = ['Họ tên', 'Lớp', 'Thông tin', 'Lượt', 'Bắt đầu', 'Nộp lúc', 'Điểm', 'Điểm tối đa', 'Số lần rời tab'];
  const rows = attempts.map((a) => [
    a.student_name,
    a.exam_assignments?.classes?.name || '',
    a.student_info || '',
    a.attempt_no,
    formatExportTime(a.started_at),
    formatExportTime(a.submitted_at),
    a.score ?? '',
    a.max_score ?? '',
    a.tab_switches,
  ]);
  // BOM giúp Excel hiển thị đúng tiếng Việt
  const csv = String.fromCharCode(0xfeff) + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'diem-' + String(examId).slice(0, 8) + '.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
