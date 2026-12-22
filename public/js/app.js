import { isBackendConfigured, friendlyError } from './store.js';
import { renderStudentPortal } from './student-view.js';
import { renderAdminPortal } from './admin-view.js';
import { escapeHtml } from './ui-helpers.js';

export const APP_VERSION = '1.2.0';

function getMainContainer() {
  return document.getElementById('app') || document.getElementById('main-content') || document.querySelector('main');
}

async function handleRoute() {
  const appContainer = getMainContainer();
  if (!appContainer) return;

  const hash = window.location.hash || '#student';
  const navStudent = document.getElementById('nav-student');
  const navAdmin = document.getElementById('nav-admin');
  const isAdminRoute = hash.startsWith('#admin');

  if (navStudent && navAdmin) {
    navAdmin.classList.toggle('btn-primary', isAdminRoute);
    navAdmin.classList.toggle('btn-outline', !isAdminRoute);
    navStudent.classList.toggle('btn-primary', !isAdminRoute);
    navStudent.classList.toggle('btn-outline', isAdminRoute);
  }

  try {
    if (isAdminRoute) {
      await renderAdminPortal(appContainer);
    } else {
      await renderStudentPortal(appContainer);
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
