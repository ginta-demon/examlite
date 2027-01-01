// Xem trước và in đề (hoặc lưu PDF bằng hộp thoại in của trình duyệt). Công thức hiển thị bằng KaTeX.
import { buildVariants, MAX_VARIANTS, PART_TITLES, ROMAN } from './print-variants.js';
import { describeBlocks } from './question-refs.js';
import { buildDocxFiles } from './docx-export.js';
import { sanitizeImageUrl } from './parser.js';
import { escapeHtml, formatRichQuestionHtml, renderMath, enableDialogBackdropClose, showToast } from './ui-helpers.js';

function questionHtml(q, number) {
  const img = sanitizeImageUrl(q.imageUrl);
  let body = '';
  if (q.type === 'multiple_choice') {
    body = '<div class="print-options">' + q.options.map((o, i) =>
      '<div><strong>' + 'ABCD'[i] + '.</strong> ' + formatRichQuestionHtml(o) + '</div>').join('') + '</div>';
  } else if (q.type === 'true_false') {
    body = q.subItems.map((s) =>
      '<div class="print-tf"><span><strong>' + escapeHtml(s.key) + ')</strong> ' + formatRichQuestionHtml(s.text) + '</span><span>Đ ☐&nbsp; S ☐</span></div>').join('');
  } else if (q.type === 'short_answer') {
    body = '<div class="print-line">Đáp số: ..............................</div>';
  } else {
    body = '<div class="print-essay"></div>';
  }
  return '<div class="print-question"><div><strong>Câu ' + number + '.</strong> ' + formatRichQuestionHtml(q.text) + '</div>' +
    (img ? '<img src="' + img + '" alt="Hình câu ' + number + '">' : '') + body + '</div>';
}

function variantHtml(variant, meta, partIndex) {
  let lastType = null;
  const questions = variant.questions.map((q, i) => {
    let heading = '';
    if (q.type !== lastType) {
      lastType = q.type;
      heading = '<h3>PHẦN ' + ROMAN[partIndex.get(q.type)] + '. ' + (PART_TITLES[q.type] || '') + '</h3>';
    }
    return heading + questionHtml(q, i + 1);
  }).join('');
  return '<section class="print-variant">' +
    '<header><h2>' + escapeHtml(meta.title) + '</h2>' +
    '<div>Thời gian: ' + Number(meta.durationMinutes) + ' phút · <strong>Mã đề ' + variant.code + '</strong></div>' +
    '<div>Họ và tên: ................................................ Lớp: ....................</div></header>' +
    questions + '</section>';
}

function answerKeyHtml(variants, title) {
  const rows = variants[0].questions.map((_, i) =>
    '<tr><td>' + (i + 1) + '</td>' + variants.map((v) => {
      const q = v.questions[i];
      return '<td>' + (q.type === 'essay' ? 'Tự luận' : formatRichQuestionHtml(q.answer)) + '</td>';
    }).join('') + '</tr>').join('');
  return '<section class="print-variant"><h2>Đáp án: ' + escapeHtml(title) + '</h2>' +
    '<table class="math-table"><thead><tr><th>Câu</th>' + variants.map((v) => '<th>Mã ' + v.code + '</th>').join('') +
    '</tr></thead><tbody>' + rows + '</tbody></table></section>';
}

export function renderPrintHtml(variants, meta, includeKey) {
  const partIndex = new Map();
  for (const q of variants[0].questions) if (!partIndex.has(q.type)) partIndex.set(q.type, partIndex.size);
  return variants.map((v) => variantHtml(v, meta, partIndex)).join('') +
    (includeKey ? answerKeyHtml(variants, meta.title) : '');
}

const MAX_IMAGE_PIXELS = 1600; // đủ nét khi in rộng 12 cm mà file không quá nặng

// Word cũ không đọc được WebP, nên mọi ảnh đều đổi sang PNG
function loadPng(src) {
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const scale = Math.min(1, MAX_IMAGE_PIXELS / img.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const g = canvas.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve({ base64: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height });
      } catch {
        resolve(null); // ảnh từ trang khác không cho phép đọc
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Ảnh của câu hỏi và ảnh nằm trong bảng số liệu
async function loadImages(variants) {
  const sources = new Set();
  const inTables = (text) => {
    for (const m of String(text ?? '').matchAll(/<img\b[^<>]*?\ssrc\s*=\s*(["'])([^"']+)\1/gi)) sources.add(m[2]);
  };
  for (const q of variants[0].questions) {
    if (q.imageUrl) sources.add(q.imageUrl);
    [q.text, ...(q.options || []), ...(q.subItems || []).map((s) => s.text)].forEach(inTables);
  }
  const loaded = await Promise.all([...sources].map(async (src) => {
    const safe = sanitizeImageUrl(src);
    return [src, safe ? await loadPng(safe) : null];
  }));
  return new Map(loaded.filter(([, data]) => data));
}

async function downloadDocx(variants, meta, includeKey) {
  const images = await loadImages(variants);
  const { files, failedFormulas, simplifiedFormulas, missingImages } = buildDocxFiles(variants, meta, { includeKey, katex: window.katex, images });
  const zip = new window.JSZip();
  for (const [path, content] of Object.entries(files)) {
    if (typeof content === 'string') zip.file(path, content);
    else zip.file(path, content.base64, { base64: true });
  }
  const blob = await zip.generateAsync({
    type: 'blob', compression: 'DEFLATE',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (String(meta.title || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'De thi') + '.docx';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);

  const notes = [];
  if (failedFormulas) notes.push(failedFormulas + ' công thức giữ nguyên dạng LaTeX');
  if (simplifiedFormulas) notes.push(simplifiedFormulas + ' công thức mất đường kẻ (bảng xét dấu...)');
  if (missingImages) notes.push(missingImages + ' hình không nhúng được');
  showToast(notes.length ? 'Đã tải file Word. Hãy kiểm tra: ' + notes.join(', ') + '.' : 'Đã tải file Word.', notes.length ? 'info' : 'success');
}

function showPreview(html) {
  document.getElementById('print-root')?.remove();
  const root = document.createElement('div');
  root.id = 'print-root';
  root.innerHTML = '<div class="print-toolbar"><button type="button" class="btn btn-primary" id="btn-do-print">🖨️ In / Lưu PDF</button>' +
    '<button type="button" class="btn btn-outline" id="btn-close-print">Đóng xem trước</button></div>' + html;
  document.body.appendChild(root);
  document.body.classList.add('printing');
  renderMath(root);
  const close = () => {
    root.remove();
    document.body.classList.remove('printing');
    window.removeEventListener('hashchange', close);
  };
  root.querySelector('#btn-do-print').addEventListener('click', () => window.print());
  root.querySelector('#btn-close-print').addEventListener('click', close);
  window.addEventListener('hashchange', close);
  window.scrollTo(0, 0);
}

export function openPrintDialog(exam, { maxVariants = MAX_VARIANTS, onUpgrade } = {}) {
  const limited = maxVariants < MAX_VARIANTS;
  document.getElementById('print-dialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'print-dialog';
  dialog.className = 'modal';
  dialog.style.cssText = 'max-width:460px; width:94%; border-radius:12px; border:1px solid #cbd5e1; padding:1.5rem;';
  const groups = describeBlocks((exam.questions || []).map((q) => ({ type: q.type || 'multiple_choice', text: q.text || q.questionText || '' })));
  dialog.innerHTML = `
    <form class="stack" id="print-form">
      <h2 style="margin:0; font-size:1.15rem;">In đề: ${escapeHtml(exam.title)}</h2>
      <div class="field"><label for="print-count">Số mã đề (1–${maxVariants})</label>
        <input type="number" id="print-count" min="1" max="${maxVariants}" value="${Math.min(4, maxVariants)}" required></div>
      ${limited ? '<p class="muted" style="margin:0; font-size:0.85rem;">Gói miễn phí in tối đa ' + maxVariants + ' mã đề. ' +
        '<button type="button" class="btn btn-outline btn-sm" id="print-upgrade">Gói Pro in tới ' + MAX_VARIANTS + ' mã</button></p>' : ''}
      <label class="row" style="gap:0.4rem;"><input type="checkbox" id="print-shuffle-q" checked> Đảo thứ tự câu trong từng phần</label>
      ${groups ? '<p class="muted" style="margin:0; font-size:0.85rem;">Các câu đi thành cụm: <strong>' + escapeHtml(groups) + '</strong></p>' : ''}
      <label class="row" style="gap:0.4rem;"><input type="checkbox" id="print-shuffle-o" checked> Đảo đáp án A–D</label>
      <label class="row" style="gap:0.4rem;"><input type="checkbox" id="print-key" checked> Kèm bảng đáp án (trang cuối)</label>
      <p class="muted" style="margin:0; font-size:0.85rem;">Tắt đảo đáp án nếu có phương án nhắc đến nhau ("Cả A và B"). Sửa đề (thêm, bớt câu) sẽ làm các mã đề đổi theo, nên hãy in đề và đáp án cùng một lần.</p>
      <div class="row-between" style="flex-wrap:wrap; gap:0.5rem;">
        <button type="button" class="btn btn-outline" id="print-cancel">Hủy</button>
        <div class="row" style="gap:0.5rem; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" id="print-word">⬇️ Tải Word</button>
          <button type="submit" class="btn btn-primary">Xem trước</button>
        </div>
      </div>
    </form>`;
  document.body.appendChild(dialog);
  enableDialogBackdropClose(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('#print-cancel').addEventListener('click', () => dialog.close());
  dialog.querySelector('#print-upgrade')?.addEventListener('click', () => {
    dialog.close();
    onUpgrade?.();
  });
  // Bản in và file Word dùng chung tùy chọn nên ra cùng mã đề, cùng thứ tự câu
  const makeVariants = () => {
    // Seed theo mã đề thi: in lại đề chưa sửa với cùng tùy chọn sẽ ra đúng các mã đề cũ.
    const seed = [...String(exam.id || exam.title)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) % 100000;
    const variants = buildVariants(exam.questions || [], {
      count: Math.min(Number(dialog.querySelector('#print-count').value) || 1, maxVariants),
      shuffleQuestions: dialog.querySelector('#print-shuffle-q').checked,
      shuffleOptions: dialog.querySelector('#print-shuffle-o').checked,
      seed: seed + 1,
    });
    return {
      variants,
      meta: { title: exam.title, durationMinutes: exam.durationMinutes || 60 },
      includeKey: dialog.querySelector('#print-key').checked,
    };
  };
  dialog.querySelector('#print-word').addEventListener('click', async (e) => {
    if (!dialog.querySelector('#print-form').reportValidity()) return;
    const button = e.currentTarget;
    button.disabled = true;
    const { variants, meta, includeKey } = makeVariants();
    try {
      await downloadDocx(variants, meta, includeKey);
      dialog.close();
    } catch (err) {
      console.error(err);
      button.disabled = false;
      showToast('Không tạo được file Word. Hãy thử lại hoặc dùng "Xem trước" để in.', 'error');
    }
  });
  dialog.querySelector('#print-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const { variants, meta, includeKey } = makeVariants();
    const html = renderPrintHtml(variants, meta, includeKey);
    dialog.close();
    showPreview(html);
  });
  dialog.showModal();
}
