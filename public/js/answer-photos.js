// Ảnh bài giải tự luận: học sinh tải lên, giáo viên đánh dấu, cả hai cùng xem.
import { uploadAnswerPhoto, removeAnswerPhoto, discardAnswerPhoto, loadAnswerPhotos } from './store.js';
import { fitSize, marksSvg, cleanMarks } from './photo-marks.js';
import { showToast } from './ui-helpers.js';

const MAX_SIDE = 1600;
// Mạng đổi giữa Wi-Fi và 4G có thể làm yêu cầu tải lên treo mãi; quá hạn thì cho thử lại
const UPLOAD_TIMEOUT_MS = 45000;
// Một listener popstate cho cả module: đếm được lần popstate do chính khung ảnh gây ra khi đóng
let ownPops = 0;
let closeOnBack = null; // khung ảnh đang mở
window.addEventListener('popstate', () => {
  if (ownPops > 0) ownPops -= 1;
  else closeOnBack?.();
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

// Nén trên máy trước khi tải lên. Vẽ lại qua canvas cũng bỏ thông tin EXIF (gồm vị trí chụp).
export async function compressPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('Không đọc được ảnh này. Hãy chụp lại hoặc chọn ảnh JPG, PNG.'); });
    let blob = null;
    for (const [side, quality] of [[MAX_SIDE, 0.75], [1400, 0.6], [1100, 0.5]]) {
      const { width, height } = fitSize(img.naturalWidth, img.naturalHeight, side);
      const canvas = el('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 900 * 1024) return blob;
    }
    if (blob && blob.size <= 1024 * 1024) return blob;
    throw new Error('Ảnh quá lớn. Hãy chụp gần hơn vào phần bài làm.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Ảnh thu nhỏ có dấu chấm; bấm để xem lớn
export function photoThumb(url, marks, onOpen) {
  const thumb = button('photo-thumb', '', onOpen);
  thumb.setAttribute('aria-label', 'Xem ảnh bài làm');
  const frame = el('span', 'photo-frame');
  const img = el('img');
  img.alt = 'Ảnh bài làm';
  img.addEventListener('load', () => {
    frame.querySelector('svg')?.remove();
    frame.insertAdjacentHTML('beforeend', marksSvg(marks, img.naturalHeight / img.naturalWidth));
  });
  img.src = url;
  frame.append(img);
  thumb.append(frame);
  return thumb;
}

// Xem ảnh toàn màn hình. Có onDone thì là khung chấm của giáo viên.
export function openPhoto(url, { marks = [], onDone } = {}) {
  let list = cleanMarks(marks);
  let tool = onDone ? 'pen' : 'view';
  let stroke = null;
  let ratio = 1;

  const overlay = el('div', 'photo-viewer');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Ảnh bài làm');
  const bar = el('div', 'photo-toolbar');
  const stage = el('div', 'photo-stage');
  const canvas = el('div', 'photo-canvas');
  const img = el('img');
  img.alt = 'Ảnh bài làm';
  const layer = el('div');
  canvas.append(img, layer);
  stage.append(canvas);
  overlay.append(bar, stage);

  const draw = () => { layer.innerHTML = marksSvg(stroke ? [...list, stroke] : list, ratio); };
  img.addEventListener('load', () => { ratio = img.naturalHeight / img.naturalWidth; draw(); });
  img.src = url;

  const tools = [];
  const setTool = (next) => {
    tool = next;
    tools.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    canvas.classList.toggle('is-drawing', tool !== 'view');
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    if (closeOnBack === onBack) closeOnBack = null;
    overlay.remove();
  };
  const onKey = (event) => { if (event.key === 'Escape') finish(); };
  const finish = () => {
    const pushed = Boolean(history.state?.examlitePhoto);
    close();
    if (pushed) {
      ownPops += 1;
      history.back();
    }
    onDone?.(list);
  };
  // Nút Back của điện thoại đóng ảnh (giữ dấu đã vẽ) chứ không rời trang làm bài
  const onBack = () => {
    close();
    onDone?.(list);
  };

  if (onDone) {
    for (const [value, label] of [['view', '✋ Kéo'], ['pen', '✏️ Bút'], ['ok', '✓ Đúng'], ['no', '✗ Sai']]) {
      const b = button('btn btn-outline', label, () => setTool(value));
      b.dataset.tool = value;
      tools.push(b);
      bar.append(b);
    }
    bar.append(
      button('btn btn-outline', '↶ Hoàn tác', () => { list = list.slice(0, -1); draw(); }),
      button('btn btn-outline', 'Xóa hết', () => { if (!list.length || confirm('Xóa hết dấu trên ảnh này?')) { list = []; draw(); } }),
    );
  }
  bar.append(
    button('btn btn-outline', '🔍 Phóng to', () => canvas.classList.toggle('is-zoomed')),
    button('btn btn-primary', onDone ? 'Xong' : 'Đóng', finish),
  );

  const point = (event) => {
    const box = canvas.getBoundingClientRect();
    return [((event.clientX - box.left) / box.width) * 1000, ((event.clientY - box.top) / box.height) * 1000];
  };
  let strokePointer = null; // lòng bàn tay chạm thêm không được cắt ngang nét đang vẽ
  let strokeByTouch = false;
  canvas.addEventListener('pointerdown', (event) => {
    // Bút cảm ứng được ưu tiên: lòng bàn tay chạm trước không giành mất nét
    const penTakesOver = stroke && strokeByTouch && event.pointerType === 'pen';
    if (tool === 'view' || !event.isPrimary || (stroke && !penTakesOver)) return;
    event.preventDefault();
    const [x, y] = point(event);
    if (tool === 'pen') {
      canvas.setPointerCapture(event.pointerId);
      strokePointer = event.pointerId;
      strokeByTouch = event.pointerType === 'touch';
      stroke = { t: 'pen', p: [[x, y]] };
    } else {
      list = cleanMarks([...list, { t: tool, x, y }]);
    }
    draw();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!stroke || event.pointerId !== strokePointer) return;
    const [x, y] = point(event);
    const [lastX, lastY] = stroke.p[stroke.p.length - 1];
    // Bỏ các điểm quá sát nhau để nét vẽ không phình dữ liệu
    if (Math.hypot(x - lastX, y - lastY) < 5) return;
    stroke.p.push([x, y]);
    draw();
  });
  const endStroke = (event) => {
    if (!stroke || event.pointerId !== strokePointer) return;
    list = cleanMarks([...list, stroke]);
    stroke = null;
    draw();
  };
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  setTool(tool);
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  closeOnBack = onBack;
  history.pushState({ examlitePhoto: true }, '');
  document.body.append(overlay);
}

// Khung ảnh của một câu tự luận trên màn làm bài.
// onPick/onPickEnd báo cho trang làm bài biết học sinh đang mở máy ảnh (không tính là rời trang).
// limitNote: lời nhắc giới hạn mở máy ảnh (rỗng nếu còn thoải mái), phải bấm lần nữa mới mở.
export function createPhotoBox({ folder, max, onChange, onPick, onPickEnd, limitNote }) {
  const element = el('div', 'photo-box');
  const thumbs = el('div', 'photo-list');
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.hidden = true;
  const ADD_LABEL = '📷 Chụp hoặc chọn ảnh bài giải';
  let warned = false;
  const warning = el('div', 'photo-warning');
  warning.setAttribute('role', 'alert');
  warning.hidden = true;
  // Không dùng confirm(): trả lời chậm thì trình duyệt không cho mở hộp chọn ảnh nữa
  const add = button('btn btn-outline photo-add', ADD_LABEL, () => {
    const note = limitNote?.() || '';
    if (note && !warned) {
      warned = true;
      warning.textContent = note;
      warning.hidden = false;
      add.textContent = 'Vẫn mở máy ảnh';
      return;
    }
    warned = false;
    warning.hidden = true;
    add.textContent = ADD_LABEL;
    onPick?.();
    input.click();
  });
  const status = el('div', 'muted photo-status');
  status.setAttribute('role', 'status');
  element.append(warning, add, input, thumbs, status);

  let photos = []; // { name, url, status: 'done' | 'uploading' | 'failed', blob }; name là chỗ trên máy chủ
  let queue = Promise.resolve(); // tải lần lượt để không vượt số ảnh cho phép
  let adding = 0;

  function render() {
    thumbs.replaceChildren(...photos.map((photo) => {
      const item = el('div', 'photo-item is-' + photo.status);
      item.append(photoThumb(photo.url, [], () => openPhoto(photo.url)));
      if (photo.status === 'uploading') item.append(el('span', 'muted', 'Đang tải lên…'));
      if (photo.status === 'failed') item.append(button('btn btn-outline', 'Lỗi, thử lại', () => send(photo)));
      const remove = button('photo-remove', '✕', () => removePhoto(photo));
      remove.setAttribute('aria-label', 'Xóa ảnh này');
      remove.disabled = photo.status === 'uploading';
      item.append(remove);
      return item;
    }));
    add.disabled = photos.length >= max;
    status.textContent = photos.length ? photos.length + '/' + max + ' ảnh' : '';
  }

  function send(photo) {
    photo.status = 'uploading';
    render();
    queue = queue.then(async () => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), UPLOAD_TIMEOUT_MS);
      try {
        photo.name = await uploadAnswerPhoto(folder, photo.blob, {
          tried: photo.name,
          onSlot: (slot) => { photo.name = slot; },
          signal: abort.signal,
        });
        photo.status = 'done';
      } catch (err) {
        photo.status = 'failed';
        const message = String(err?.message);
        if (message === 'photo_limit') {
          // Máy chủ đã đủ ảnh (ví dụ thêm từ máy khác): bỏ ảnh này và hiện đúng những gì đang có
          photos = photos.filter((p) => p !== photo);
          showToast('Câu này đã đủ ' + max + ' ảnh.', 'info');
          await load();
        } else {
          showToast(/row-level security/i.test(message)
            ? 'Không tải được ảnh: đã hết giờ, đã nộp bài hoặc kho ảnh của giáo viên đã đầy.'
            : 'Chưa tải được ảnh. Kiểm tra mạng rồi bấm thử lại.', 'error');
        }
      } finally {
        clearTimeout(timer);
      }
      render();
      onChange?.();
    });
    return queue;
  }

  async function removePhoto(photo) {
    // Ảnh lỗi có thể vẫn đã tới máy chủ; không xóa được lúc này thì lần mở sau sẽ hiện lại
    if (photo.status === 'failed') discardAnswerPhoto(folder, photo.name, photo.blob.size).catch(() => {});
    if (photo.status === 'done') {
      if (!confirm('Xóa ảnh này?')) return;
      try {
        await removeAnswerPhoto(folder + '/' + photo.name);
      } catch {
        showToast('Chưa xóa được ảnh. Hãy thử lại.', 'error');
        return;
      }
    }
    photos = photos.filter((p) => p !== photo);
    render();
    onChange?.();
  }

  async function addFiles(files) {
    const chosen = files.slice(0, Math.max(0, max - photos.length));
    if (chosen.length < files.length) showToast('Mỗi câu tối đa ' + max + ' ảnh.', 'info');
    for (const file of chosen) {
      let blob;
      try {
        blob = await compressPhoto(file);
      } catch (err) {
        showToast(err.message, 'error');
        continue;
      }
      const photo = { name: '', blob, url: URL.createObjectURL(blob), status: 'uploading' };
      photos.push(photo);
      send(photo);
    }
  }

  input.addEventListener('change', async () => {
    onPickEnd?.();
    const files = [...input.files];
    input.value = '';
    adding += 1;
    try {
      await addFiles(files);
    } finally {
      adding -= 1;
    }
  });
  input.addEventListener('cancel', () => onPickEnd?.());

  async function load() {
    try {
      const saved = await loadAnswerPhotos(folder);
      // Ảnh vừa chụp có thể đã tải xong trước khi danh sách về: không hiện hai lần
      const known = new Set(photos.map((p) => p.name));
      photos = [...saved.filter((p) => !known.has(p.name)).map((p) => ({ name: p.name, url: p.url, status: 'done' })), ...photos];
      render();
      onChange?.();
    } catch {
      status.textContent = 'Chưa tải được danh sách ảnh đã nộp.';
      status.append(' ', button('btn btn-outline', 'Thử lại', load));
    }
  }

  render();
  load();

  return {
    element,
    count: () => photos.filter((p) => p.status !== 'failed').length,
    busy: () => adding > 0 || photos.some((p) => p.status === 'uploading'),
    failed: () => photos.some((p) => p.status === 'failed'),
  };
}
