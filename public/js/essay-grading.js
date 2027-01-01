// Giáo viên chấm câu tự luận: xem ảnh bài giải, đánh dấu trên ảnh, ghi nhận xét và dùng lại nhận xét đã lưu.
import {
  loadAnswerPhotos, listTeacherComments, addTeacherComment, deleteTeacherComment, friendlyError,
} from './store.js';
import { photoThumb, openPhoto } from './answer-photos.js';
import { escapeHtml, showToast } from './ui-helpers.js';

const HTML = '<div class="photo-list" data-role="photos"><span class="muted">Đang tải ảnh bài giải…</span></div>' +
  '<label class="essay-comment-label">Nhận xét cho học sinh' +
  '<textarea data-role="comment" rows="2" maxlength="1000" placeholder="VD: Thiếu điều kiện xác định"></textarea></label>' +
  '<div class="comment-chips" data-role="chips"></div>';

// Trả về hàm gom nhận xét để lưu cùng điểm. null: database chưa có chức năng này.
export function mountEssayGrading(root, detail, { onChange } = {}) {
  if (!detail.photo_prefix) return null;
  const essays = (detail.items || []).filter((item) => item.type === 'essay');
  const state = new Map();
  const chipRenderers = [];
  let snippets = null; // null: chưa tải được nên không hiện phần nhận xét mẫu

  const renderAllChips = () => chipRenderers.forEach((render) => render());

  essays.forEach((item) => {
    const host = root.querySelector('[data-essay-tools="' + item.question_id + '"]');
    if (!host) return;
    const entry = { comment: item.feedback?.comment || '', marks: { ...(item.feedback?.marks || {}) } };
    state.set(item.question_id, entry);
    host.innerHTML = HTML;

    const area = host.querySelector('[data-role="comment"]');
    area.value = entry.comment;
    area.addEventListener('input', () => {
      entry.comment = area.value;
      onChange?.();
    });

    const chips = host.querySelector('[data-role="chips"]');
    chipRenderers.push(() => {
      if (!snippets) return;
      chips.innerHTML = snippets.map((s) =>
        '<span class="comment-chip"><button type="button" data-use="' + escapeHtml(s.id) + '">' + escapeHtml(s.body) + '</button>' +
        '<button type="button" data-drop="' + escapeHtml(s.id) + '" aria-label="Xóa nhận xét mẫu">✕</button></span>').join('') +
        '<button type="button" class="btn btn-outline comment-save">＋ Lưu nhận xét này làm mẫu</button>';
    });
    chips.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      try {
        if (target.dataset.use) {
          const text = snippets.find((s) => s.id === target.dataset.use)?.body || '';
          area.value = (area.value.trim() ? area.value.trimEnd() + '\n' : '') + text;
          area.value = area.value.slice(0, 1000);
          entry.comment = area.value;
          onChange?.();
        } else if (target.dataset.drop) {
          if (!confirm('Xóa nhận xét mẫu này?')) return;
          await deleteTeacherComment(target.dataset.drop);
          snippets = snippets.filter((s) => s.id !== target.dataset.drop);
          renderAllChips();
        } else {
          const body = area.value.trim();
          if (!body || body.length > 300) {
            showToast('Nhận xét mẫu cần từ 1 đến 300 ký tự.', 'info');
            return;
          }
          if (snippets.some((s) => s.body === body)) {
            showToast('Nhận xét này đã có trong danh sách mẫu.', 'info');
            return;
          }
          target.disabled = true;
          snippets = [...snippets, await addTeacherComment(body)];
          renderAllChips();
        }
      } catch (err) {
        target.disabled = false;
        showToast(friendlyError(err), 'error');
      }
    });

    showPhotos(host.querySelector('[data-role="photos"]'), detail.photo_prefix + '/' + item.question_id, item, entry);
  });

  async function showPhotos(box, folder, item, entry) {
    let photos;
    try {
      photos = await loadAnswerPhotos(folder, { asTeacher: true });
    } catch {
      box.textContent = 'Chưa tải được ảnh bài giải. Đóng rồi mở lại chi tiết bài để thử lại.';
      return;
    }
    if (!box.isConnected) return;
    if (!photos.length) {
      box.innerHTML = '';
      return;
    }
    const answer = root.querySelector('[data-answer-of="' + item.question_id + '"]');
    if (answer && !String(item.user_answer || '').trim()) answer.textContent = '(Bài làm trong ảnh bên dưới)';
    const draw = () => box.replaceChildren(...photos.map((photo) => photoThumb(photo.url, entry.marks[photo.name] || [], () => {
      openPhoto(photo.url, {
        marks: entry.marks[photo.name] || [],
        onDone: (marks) => {
          if (JSON.stringify(marks) === JSON.stringify(entry.marks[photo.name] || [])) return;
          if (marks.length) entry.marks[photo.name] = marks;
          else delete entry.marks[photo.name];
          draw();
          onChange?.();
        },
      });
    })));
    draw();
  }

  listTeacherComments().then((data) => {
    snippets = data;
    renderAllChips();
  }, () => {});

  return () => Object.fromEntries([...state]
    .map(([id, entry]) => [id, { comment: entry.comment.trim(), marks: entry.marks }])
    .filter(([, entry]) => entry.comment || Object.keys(entry.marks).length));
}
