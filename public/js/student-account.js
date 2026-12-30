// Tài khoản học sinh: thanh tài khoản ở trang chủ học sinh và biểu mẫu tạo/đăng nhập.
// Không nạp store.js để phần kiểm tra chạy được bằng Node; các lệnh gọi server được truyền vào.
import { escapeHtml, showToast } from './ui-helpers.js';

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

// Trả về câu báo lỗi, hoặc '' nếu hợp lệ. Quy tắc giống hàm create_student_account trên server.
export function checkAccountInput(username, password, confirmation) {
  if (!USERNAME_RE.test(String(username || '').trim().toLowerCase())) {
    return 'Tên đăng nhập gồm 3–32 ký tự: chữ không dấu, số, dấu chấm hoặc gạch; bắt đầu bằng chữ hoặc số.';
  }
  const pass = String(password || '');
  if (pass.length < 6 || new TextEncoder().encode(pass).length > 72) {
    return 'Mật khẩu cần từ 6 đến 72 ký tự (chữ có dấu được tính dài hơn).';
  }
  if (confirmation !== undefined && confirmation !== pass) return 'Hai mật khẩu không khớp.';
  return '';
}

export function accountBarHtml(account) {
  const info = account
    ? '<div>👤 Đã đăng nhập: <strong style="overflow-wrap:anywhere;">' + escapeHtml(account.username) + '</strong></div>' +
      '<div class="row" style="gap:0.5rem;flex-wrap:wrap;"><button type="button" class="btn btn-outline btn-sm" data-account="logout">Đăng xuất</button></div>'
    : '<div style="flex:1 1 240px;">Tạo tài khoản để xem lại bài làm trên máy khác.</div>' +
      '<div class="row" style="gap:0.5rem;flex-wrap:wrap;">' +
        '<button type="button" class="btn btn-outline btn-sm" data-account="login">Đăng nhập</button>' +
        '<button type="button" class="btn btn-primary btn-sm" data-account="create">Tạo tài khoản</button>' +
      '</div>';
  return '<div class="card stack" id="account-bar">' +
    '<div class="row-between" style="flex-wrap:wrap;gap:0.75rem;align-items:center;">' + info + '</div>' +
    '<div id="account-form-box"></div>' +
  '</div>';
}

function field(id, label, type, autocomplete) {
  return '<div class="field"><label for="' + id + '">' + label + '</label>' +
    '<input type="' + type + '" id="' + id + '" required autocomplete="' + autocomplete + '" autocapitalize="none" spellcheck="false" maxlength="72"></div>';
}

// Máy đã có bài làm chưa gắn tài khoản: hỏi rõ bài đó của ai, không chọn sẵn
function workChoiceHtml(ownerName) {
  const option = (value, text) => '<label style="display:flex;gap:0.5rem;align-items:flex-start;">' +
    '<input type="radio" name="account-work" value="' + value + '" style="margin-top:0.25rem;"><span>' + text + '</span></label>';
  return '<fieldset class="stack" style="border:1px solid #fcd34d;background:#fffbeb;border-radius:8px;padding:0.75rem;margin:0;">' +
    '<legend style="font-weight:600;">Máy này đang có bài làm' +
      (ownerName ? ' của <span style="overflow-wrap:anywhere;">' + escapeHtml(ownerName) + '</span>' : '') + '</legend>' +
    option('keep', 'Đó là bài của tôi: giữ trong tài khoản mới.') +
    option('fresh', 'Không phải của tôi: tạo tài khoản trống. Các bài đó sẽ không còn xem được trên máy này.') +
  '</fieldset>';
}

function accountFormHtml(mode, hasWork, ownerName) {
  const creating = mode === 'create';
  return '<form id="account-form" class="stack" data-mode="' + mode + '" style="max-width:420px;" novalidate>' +
    '<h3 style="margin:0;">' + (creating ? 'Tạo tài khoản' : 'Đăng nhập') + '</h3>' +
    field('account-username', 'Tên đăng nhập', 'text', 'username') +
    field('account-password', 'Mật khẩu', 'password', creating ? 'new-password' : 'current-password') +
    (creating && hasWork ? workChoiceHtml(ownerName) : '') +
    (creating
      ? field('account-confirm', 'Nhập lại mật khẩu', 'password', 'new-password') +
        '<p class="muted" style="margin:0;font-size:0.85rem;">Hãy ghi nhớ mật khẩu: hiện chưa có cách lấy lại khi quên. ' +
        'Đừng dùng họ tên đầy đủ hay số điện thoại làm tên đăng nhập. <a href="privacy.html" target="_blank" rel="noopener">Quyền riêng tư</a></p>'
      : '') +
    '<div><button type="submit" class="btn btn-primary">' + (creating ? 'Tạo tài khoản' : 'Đăng nhập') + '</button></div>' +
  '</form>';
}

// api: { createStudentAccount, createSeparateStudentAccount, signInStudent, signOutStudent, friendlyError }
// hasWork: phiên ẩn danh hiện tại đã có lớp/bài làm (đăng nhập tài khoản khác sẽ không mang theo)
// ownerName: họ tên đã dùng để vào lớp trên máy này
export function bindAccountBar(container, { api, account, hasWork, ownerName, onChange }) {
  const box = container.querySelector('#account-form-box');
  if (!box) return;

  container.querySelector('[data-account="logout"]')?.addEventListener('click', async (e) => {
    if (!window.confirm('Đăng xuất khỏi tài khoản "' + account.username + '" trên máy này?')) return;
    e.target.disabled = true;
    try {
      await api.signOutStudent();
      showToast('Đã đăng xuất.', 'success');
      await onChange('logout');
    } catch (err) {
      showToast(api.friendlyError(err), 'error');
      e.target.disabled = false;
    }
  });

  container.querySelectorAll('[data-account="login"], [data-account="create"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.account;
      // Bấm lại đúng nút đang mở thì đóng biểu mẫu
      if (box.querySelector('#account-form')?.dataset.mode === mode) {
        box.innerHTML = '';
        return;
      }
      box.innerHTML = accountFormHtml(mode, hasWork, ownerName);
      bindForm(box.querySelector('#account-form'), mode);
      box.querySelector('#account-username').focus();
    });
  });

  function bindForm(form, mode) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = (id) => form.querySelector('#' + id)?.value;
      const username = value('account-username').trim();
      const password = value('account-password');
      // Đăng nhập thì để server quyết định; tạo mới thì kiểm tra trước cho câu báo rõ ràng
      const problem = mode === 'create'
        ? checkAccountInput(username, password, value('account-confirm'))
        : (!username || !password ? 'Hãy nhập tên đăng nhập và mật khẩu.' : '');
      if (problem) {
        showToast(problem, 'error');
        return;
      }
      const work = form.querySelector('input[name="account-work"]:checked')?.value;
      if (mode === 'create' && hasWork && !work) {
        showToast('Hãy chọn các bài trên máy này có phải của bạn không.', 'error');
        return;
      }
      const fresh = work === 'fresh';
      if (mode === 'login' && hasWork && !window.confirm(
        'Máy này đang có bài làm chưa gắn với tài khoản nào. Đăng nhập tài khoản khác thì các bài đó sẽ không còn xem được. Tiếp tục đăng nhập?')) {
        return;
      }
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        if (mode !== 'create') await api.signInStudent(username, password);
        else if (fresh) await api.createSeparateStudentAccount(username, password);
        else await api.createStudentAccount(username, password);
        showToast(mode !== 'create' ? 'Đã đăng nhập.'
          : work === 'keep' ? 'Đã tạo tài khoản. Bài làm trên máy này được giữ nguyên.' : 'Đã tạo tài khoản.', 'success');
        await onChange(fresh ? 'create-fresh' : mode);
      } catch (err) {
        showToast(api.friendlyError(err), 'error');
        submit.disabled = false;
      }
    });
  }
}
