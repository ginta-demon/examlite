// Phần "Chống gian lận" và "Gia hạn cho từng học sinh" trong hộp thoại giao đề
import { listRoster, listAssignmentRules, saveOverride, deleteOverride, friendlyError } from './store.js';
import { escapeHtml, showToast, formatDateTime } from './ui-helpers.js';

const TAB_LIMITS = [0, 1, 2, 3, 5, 10];

export function rulesFieldsHtml(rules) {
  const current = rules?.max_tab_switches ?? null;
  const limits = current === null || TAB_LIMITS.includes(current) ? TAB_LIMITS : [...TAB_LIMITS, current].sort((a, b) => a - b);
  const option = (value, label) =>
    `<option value="${value}" ${String(current ?? '') === String(value) ? 'selected' : ''}>${label}</option>`;
  return `
    <fieldset class="assign-rules stack">
      <legend>Chống gian lận (tùy chọn)</legend>
      <div class="field"><label for="assign-tabs">Số lần được rời trang</label>
        <select id="assign-tabs">
          ${option('', 'Không giới hạn (chỉ đếm)')}
          ${limits.map((n) => option(n, n === 0 ? '0 lần (rời là nộp bài)' : n + ' lần')).join('')}
        </select></div>
      <div class="field"><label for="assign-password">Mật khẩu vào thi</label>
        <input type="text" id="assign-password" maxlength="40" autocomplete="off" placeholder="Để trống nếu không cần" value="${escapeHtml(rules?.exam_password || '')}"></div>
      <p class="muted assign-hint">Vượt số lần thì bài tự nộp. Chuyển tab, chuyển ứng dụng, khóa màn hình hay tải lại trang đều tính. Nên cho ít nhất 1–2 lần vì cuộc gọi đến cũng tính. Cách này không chặn được thiết bị thứ hai.</p>
    </fieldset>`;
}

export function readRules(root) {
  const tabs = root.querySelector('#assign-tabs').value;
  return {
    max_tab_switches: tabs === '' ? null : Number(tabs),
    password: root.querySelector('#assign-password').value.trim(),
  };
}

// assigned: các lớp đã giao [{ id, classId, className, closesAt }]
export function mountOverrides(box, examId, assigned) {
  box.innerHTML = `
    <details class="assign-extend">
      <summary>Gia hạn cho từng học sinh</summary>
      <div class="stack">
        <p class="muted assign-hint">Dùng cho em vắng thi hoặc bị mất mạng. Gia hạn lưu ngay, không cần bấm "Lưu giao đề".</p>
        <div class="field"><label for="ov-class">Lớp</label>
          <select id="ov-class">${assigned.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.className)}</option>`).join('')}</select></div>
        <div class="field"><label for="ov-student">Học sinh</label><select id="ov-student"></select></div>
        <div class="assign-window-grid">
          <div class="field"><label for="ov-close">Đóng lúc (riêng em này)</label><input type="datetime-local" id="ov-close"></div>
          <div class="field"><label for="ov-extra">Thêm lượt</label><input type="number" id="ov-extra" min="0" max="20" value="0"></div>
        </div>
        <button type="button" class="btn btn-outline" id="ov-save">Gia hạn</button>
        <ul id="ov-list" class="assign-extend-list"></ul>
      </div>
    </details>`;

  const $ = (selector) => box.querySelector(selector);
  const rosters = new Map();
  let overrides = [];
  let loaded = false;

  const toLocal = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const assignment = () => assigned.find((a) => a.id === $('#ov-class').value);
  const current = () => overrides.find((o) => o.assignmentId === $('#ov-class').value && o.studentId === $('#ov-student').value);
  const nameOf = (o) => (rosters.get(o.assignmentId) || []).find((s) => s.student_id === o.studentId)?.student_name || 'Học sinh đã rời lớp';

  const fill = () => {
    $('#ov-close').value = toLocal(current()?.closes_at);
    $('#ov-extra').value = current()?.extra_attempts || 0;
  };

  const showStudents = () => {
    const rows = rosters.get($('#ov-class').value) || [];
    $('#ov-student').innerHTML = rows.length
      ? rows.map((s) => `<option value="${escapeHtml(s.student_id)}">${escapeHtml(s.student_name)}${s.student_info ? ' · ' + escapeHtml(s.student_info) : ''}</option>`).join('')
      : '<option value="">Lớp chưa có học sinh</option>';
    $('#ov-save').disabled = !rows.length;
    fill();
  };

  const showList = () => {
    $('#ov-list').innerHTML = overrides.map((o, i) => {
      const parts = [
        o.closes_at ? 'đóng lúc ' + formatDateTime(o.closes_at) : '',
        o.extra_attempts ? 'thêm ' + o.extra_attempts + ' lượt' : '',
      ].filter(Boolean).join(', ');
      return `<li class="row-between"><span><strong>${escapeHtml(nameOf(o))}</strong> (${escapeHtml(assigned.find((a) => a.id === o.assignmentId).className)}): ${escapeHtml(parts)}</span>
        <button type="button" class="btn btn-outline" data-remove="${i}">Bỏ</button></li>`;
    }).join('');
  };

  const reload = async () => {
    const rules = await listAssignmentRules(examId);
    overrides = (rules || []).flatMap((r) => (r.assignment_overrides || []).map((o) => ({
      assignmentId: r.id, studentId: o.student_id, closes_at: o.closes_at, extra_attempts: o.extra_attempts,
    }))).filter((o) => assigned.some((a) => a.id === o.assignmentId));
    showList();
  };

  box.querySelector('details').addEventListener('toggle', async (e) => {
    if (!e.target.open || loaded) return;
    loaded = true;
    try {
      const rows = await Promise.all(assigned.map((a) => listRoster(a.classId)));
      assigned.forEach((a, i) => rosters.set(a.id, rows[i]));
      await reload();
      showStudents();
    } catch (err) {
      loaded = false;
      showToast(friendlyError(err), 'error');
    }
  });
  $('#ov-class').addEventListener('change', showStudents);
  $('#ov-student').addEventListener('change', fill);

  const save = async () => {
    const studentId = $('#ov-student').value;
    if (!studentId) return;
    const { id: assignmentId, closesAt: classClose } = assignment();
    const value = $('#ov-close').value;
    const closesAt = value ? new Date(value) : null;
    const extra = Number($('#ov-extra').value);
    let problem = '';
    if (!Number.isInteger(extra) || extra < 0 || extra > 20) problem = 'Số lượt thêm phải từ 0 đến 20.';
    else if (!closesAt && !extra) problem = 'Chọn giờ đóng riêng hoặc số lượt thêm.';
    else if (closesAt && !classClose) problem = 'Lớp này không đặt giờ đóng nên chỉ cần thêm lượt.';
    else if (closesAt && (closesAt <= new Date(classClose) || closesAt <= new Date())) {
      problem = 'Giờ đóng riêng phải muộn hơn giờ đóng chung (' + formatDateTime(classClose) + ') và ở tương lai.';
    } else if (!closesAt && classClose && new Date(classClose) <= new Date()) {
      problem = 'Đề đã đóng: hãy đặt thêm giờ đóng riêng để em này vào được.';
    }
    if (problem) {
      showToast(problem, 'error');
      return;
    }
    $('#ov-save').disabled = true;
    try {
      await saveOverride({ assignmentId, studentId, closesAt: closesAt?.toISOString(), extraAttempts: extra });
      await reload();
      showToast('Đã gia hạn.', 'success');
    } catch (err) {
      showToast(friendlyError(err), 'error');
    }
    $('#ov-save').disabled = false;
  };
  $('#ov-save').addEventListener('click', save);
  // Enter trong khối này không được gửi cả form giao đề
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      save();
    }
  });
  $('#ov-list').addEventListener('click', async (e) => {
    const button = e.target.closest('[data-remove]');
    if (!button) return;
    const target = overrides[Number(button.dataset.remove)];
    button.disabled = true;
    try {
      await deleteOverride(target.assignmentId, target.studentId);
      await reload();
      fill();
      showToast('Đã bỏ gia hạn.', 'success');
    } catch (err) {
      button.disabled = false;
      showToast(friendlyError(err), 'error');
    }
  });
}
