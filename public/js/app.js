import {
  isBackendConfigured, friendlyError, completeAuthRedirect, updateTeacherPassword, getTeacher, signOutTeacher,
} from './store.js';
import { renderStudentPortal } from './student-view.js';
import { renderAdminPortal } from './admin-view.js';
import { renderLanding } from './landing-view.js';
import { escapeHtml, showToast } from './ui-helpers.js';

export const APP_VERSION = '1.3.0';

function getMainContainer() {
  return document.getElementById('app') || document.getElementById('main-content') || document.querySelector('main');
}

// Liên kết trong email của Supabase Auth trả token hoặc lỗi trong phần hash
function readAuthRedirect(hash) {
  const raw = hash.replace(/^#/, '');
  return /(^|&)(access_token|error_description)=/.test(raw) ? new URLSearchParams(raw) : null;
}

// Email ghi trong access token (JWT), chỉ dùng để hỏi xác nhận
function tokenEmail(token) {
  try {
    return JSON.parse(atob(String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || '';
  } catch {
    return '';
  }
}

function renderNewPassword(container, email) {
  container.innerHTML = `
    <form id="new-password-form" class="card stack" style="max-width:420px; margin-inline:auto;">
      <h1 style="margin:0; font-size:1.3rem;">Đặt mật khẩu mới</h1>
      <p class="muted" style="margin:0;">Tài khoản: <strong>${escapeHtml(email)}</strong></p>
      <div class="field"><label for="new-password">Mật khẩu mới (tối thiểu 6 ký tự)</label>
        <input type="password" id="new-password" required minlength="6" autocomplete="new-password"></div>
      <button type="submit" class="btn btn-primary">Lưu mật khẩu</button>
      <button type="button" class="btn btn-outline" id="btn-cancel-recovery">Tôi không yêu cầu việc này, đăng xuất</button>
    </form>`;
  container.querySelector('#btn-cancel-recovery').addEventListener('click', async () => {
    await signOutTeacher();
    await renderAdminPortal(container);
  });
  container.querySelector('#new-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await updateTeacherPassword(container.querySelector('#new-password').value);
      showToast('Đã đổi mật khẩu.', 'success');
      // Địa chỉ đã là #admin nên không có hashchange: vẽ lại trực tiếp
      await renderAdminPortal(container);
    } catch (err) {
      showToast(friendlyError(err), 'error');
      btn.disabled = false;
    }
  });
}

async function handleAuthRedirect(container, params) {
  // Xóa token khỏi thanh địa chỉ và lịch sử trước khi làm gì khác
  window.history.replaceState(null, '', window.location.pathname + '#admin');
  if (params.get('error_description')) {
    showToast('Liên kết đã hết hạn hoặc không hợp lệ. Hãy yêu cầu gửi lại.', 'error');
    await renderAdminPortal(container);
    return;
  }
  if (params.get('type') === 'recovery') {
    // Liên kết do người khác tạo có thể đổi tài khoản đang đăng nhập: hỏi trước
    const current = await getTeacher();
    const linkEmail = tokenEmail(params.get('access_token'));
    if (current && current.email !== linkEmail &&
        !window.confirm('Liên kết này đăng nhập tài khoản ' + (linkEmail || 'khác') + ', không phải ' + current.email + '. Tiếp tục?')) {
      await renderAdminPortal(container);
      return;
    }
    const email = await completeAuthRedirect(params);
    renderNewPassword(container, email);
    return;
  }
  // Xác nhận email đăng ký: không tự đăng nhập bằng token trong liên kết
  showToast('Đã xác nhận email. Hãy đăng nhập.', 'success');
  await renderAdminPortal(container);
}

async function handleRoute() {
  const appContainer = getMainContainer();
  if (!appContainer) return;

  const hash = window.location.hash || '#home';
  const navStudent = document.getElementById('nav-student');
  const navAdmin = document.getElementById('nav-admin');
  const isAdminRoute = hash.startsWith('#admin');
  const isStudentRoute = hash.startsWith('#student') || hash.startsWith('#exam-result');

  if (navStudent && navAdmin) {
    navAdmin.classList.toggle('btn-primary', isAdminRoute);
    navAdmin.classList.toggle('btn-outline', !isAdminRoute);
    navStudent.classList.toggle('btn-primary', isStudentRoute);
    navStudent.classList.toggle('btn-outline', !isStudentRoute);
  }

  try {
    const redirect = readAuthRedirect(hash);
    if (redirect) {
      await handleAuthRedirect(appContainer, redirect);
    } else if (isAdminRoute) {
      await renderAdminPortal(appContainer);
    } else if (isStudentRoute) {
      await renderStudentPortal(appContainer);
    } else {
      renderLanding(appContainer);
    }
  } catch (err) {
    console.error('Lỗi khi hiển thị giao diện:', err);
    appContainer.innerHTML = `
      <div class="card stack">
        <h2 style="color:var(--danger, #dc2626);">Đã xảy ra lỗi khi tải trang</h2>
        <p class="muted">${escapeHtml(friendlyError(err))}</p>
      </div>
    `;
  }
}

function initBackToTop() {
  const btn = document.getElementById('btn-back-to-top');
  if (!btn) return;
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}

function bootstrap() {
  initBackToTop();
  const versionPill = document.getElementById('app-version-pill');
  if (versionPill) versionPill.textContent = 'v' + APP_VERSION;

  const appContainer = getMainContainer();
  if (!isBackendConfigured()) {
    if (appContainer) {
      appContainer.innerHTML = '<div class="card stack"><h2>Chưa cấu hình Supabase</h2>' +
        '<p class="muted">Hãy điền SUPABASE_URL và SUPABASE_ANON_KEY trong public/js/config.js.</p></div>';
    }
    return;
  }
  handleRoute();
}

window.addEventListener('hashchange', handleRoute);
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
