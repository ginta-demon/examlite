/**
 * Escape HTML tiêu chuẩn chống XSS và tránh việc trình duyệt nuốt biểu thức chứa dấu <, > (VD: $x < 3$ và $x > 1$)
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Thẻ được phép bên trong bảng số liệu. Mọi thuộc tính đều bị bỏ (trừ colspan/rowspan dạng số và src ảnh hợp lệ).
const TABLE_TAG_RE = /^<(\/?)(table|thead|tbody|tr|th|td|strong|em|b|i|sub|sup|br|img)(?=[\s/>])([^<>]*)>$/i;
const SAFE_IMG_SRC_RE = /\ssrc\s*=\s*(["'])(data:image\/[a-z0-9+.-]+;base64,[a-z0-9+/=]+|https?:\/\/[^"'<>\s]+)\1/i;

// Escape phần chữ nhưng giữ nguyên các entity đã được escape sẵn (tránh hiện "&amp;lt;").
function escapeTableText(text) {
  return text
    .replace(/&(?!(?:amp|lt|gt|quot|nbsp|#\d{1,6}|#x[0-9a-f]{1,6});)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function rebuildTableTag(token) {
  const m = token.match(TABLE_TAG_RE);
  if (!m) return escapeTableText(token);
  const closing = m[1];
  const name = m[2].toLowerCase();
  const attrs = m[3];
  if (closing) return name === 'br' || name === 'img' ? '' : '</' + name + '>';
  if (name === 'table') return '<table class="math-table">';
  if (name === 'img') {
    const src = attrs.match(SAFE_IMG_SRC_RE);
    return src ? '<img src="' + src[2] + '" alt="">' : '';
  }
  if (name === 'td' || name === 'th') {
    const spans = attrs.match(/\b(?:colspan|rowspan)\s*=\s*["']?\d{1,2}["']?/gi) || [];
    const clean = spans.map((s) => ' ' + s.replace(/\s|["']/g, '').replace('=', '="') + '"').join('');
    return '<' + name + clean + '>';
  }
  return '<' + name + '>';
}

// Dựng lại bảng số liệu chỉ từ các thẻ cho phép. Nội dung đến từ file import hoặc bài làm của học sinh.
function sanitizeMathTable(html) {
  return html
    .split(/(<[^<>]*>)/)
    .map((part, i) => (i % 2 ? rebuildTableTag(part) : escapeTableText(part)))
    .join('');
}

/**
 * Hiển thị nội dung câu hỏi có hỗ trợ xuống dòng VÀ giữ nguyên bảng số liệu <table class="math-table">...</table>
 * (được tạo từ bộ đọc .docx) nhưng vẫn escape an toàn mọi dấu <, > của bất phương trình Toán học.
 * Bảng được dựng lại qua danh sách thẻ cho phép, không bao giờ chèn HTML nguyên bản.
 */
export function formatRichQuestionHtml(rawText) {
  if (!rawText) return '';

  const preservedTables = [];
  let text = String(rawText).replace(
    /<table\s+class=["']math-table["']>[\s\S]*?<\/table>/gi,
    (tblHtml) => {
      const token = `@@SAFE_MATH_TABLE_${preservedTables.length}@@`;
      preservedTables.push(sanitizeMathTable(tblHtml));
      return token;
    }
  );

  text = escapeHtml(text)
    .replace(/\*\*([^*\n$]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');

  preservedTables.forEach((tblHtml, idx) => {
    // Dùng hàm thay thế để "$$" trong công thức không bị diễn giải thành "$"
    text = text.replace(`@@SAFE_MATH_TABLE_${idx}@@`, () => tblHtml);
  });

  return text;
}

// Câu trả lời của học sinh: chỉ là văn bản (KaTeX vẫn đọc $...$), không dựng bảng hay ảnh.
export function formatAnswerHtml(value) {
  const text = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
  return escapeHtml(text).replace(/\n/g, '<br>');
}

// Ô CSV: chặn công thức Excel (=, +, -, @) do học sinh đặt trong tên hay thông tin lớp.
export function csvCell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

/**
 * Chuẩn hóa văn bản Toán học:
 * 1. Đổi ký tự Toán học Unicode rời rạc sang lệnh LaTeX chuẩn.
 * 2. Gỡ bỏ cặp $...$ bọc nhầm lên cụm từ tiếng Việt có dấu (tránh lỗi dính chữ nghiêng mất khoảng trắng).
 */
export function normalizeMathText(input) {
  if (!input) return '';
  let text = String(input)
    .replace(/\u2212/g, '-') // Dấu trừ Unicode -> '-'
    .replace(/\u00A0/g, ' ') // Non-breaking space -> space chuẩn
    .replace(/\r\n/g, '\n');
  text = text.replace(
    /(?<!\$)\$(?!\$)\s*(\\begin\{(?:aligned|cases|matrix|pmatrix|bmatrix|array)\}[\s\S]*?\\end\{(?:aligned|cases|matrix|pmatrix|bmatrix|array)\})\s*\$(?!\$)/g,
    '$$$$$1$$$$'
  );

  const unicodeLatexPairs = [
    [/\u221E/g, '\\infty'],
    [/\u2260/g, '\\neq'],
    [/\u2264/g, '\\le'],
    [/\u2265/g, '\\ge'],
    [/\u00B1/g, '\\pm'],
    [/\u2248/g, '\\approx'],
    [/\u00D7/g, '\\times'],
    [/\u00F7/g, '\\div'],
    [/\u03C0/g, '\\pi'],
    [/\u03B1/g, '\\alpha'],
    [/\u03B2/g, '\\beta'],
    [/\u03C6/g, '\\varphi'],
    [/\u0394/g, '\\Delta'],
    [/\u2208/g, '\\in'],
    [/\u2209/g, '\\notin'],
    [/\u2282/g, '\\subset'],
    [/\u222A/g, '\\cup'],
    [/\u2229/g, '\\cap'],
    [/\u2200/g, '\\forall'],
    [/\u211D/g, '\\mathbb{R}'],
    [/\u2115/g, '\\mathbb{N}'],
    [/\u2124/g, '\\mathbb{Z}'],
    [/\u22A5/g, '\\perp'],
    [/\u2192/g, '\\to'],
    [/\u21D2/g, '\\Rightarrow'],
    [/\u21D4/g, '\\Leftrightarrow']
  ];

  // Từ tiếng Việt có dấu đặc trưng
  const vietnameseWordRe =
    /[a-zA-Z\u00C0-\u1EF9]*[\u0102\u0103\u00C2\u00E2\u0110\u0111\u00CA\u00EA\u00D4\u00F4\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9][a-zA-Z\u00C0-\u1EF9]*/;
  const latexCommandRe = /\\(?:frac|dfrac|sqrt|int|sum|prod|lim|log|ln|sin|cos|tan|cot|mathbb|vec|overrightarrow|widehat|overline|le|ge|neq|infty|in|notin|subset|cup|cap|to|Rightarrow|Leftrightarrow|begin)|[_^{}]/;

  const segments = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g);

  return segments
    .map((seg) => {
      if (seg.startsWith('$')) {
        const isDisplay = seg.startsWith('$$');
        const inner = isDisplay ? seg.slice(2, -2) : seg.slice(1, -1);

        // Giải cứu câu tiếng Việt bị bọc nhầm vào $...$
        if (!isDisplay && vietnameseWordRe.test(inner) && !inner.includes('\\text{') && !latexCommandRe.test(inner)) {
          return inner;
        }

        let cleanMath = inner.replace(/\\dfrac\b/g, '\\frac');
        for (const [re, latexCmd] of unicodeLatexPairs) {
          cleanMath = cleanMath.replace(re, ` ${latexCmd} `);
        }
        return isDisplay ? `$$${cleanMath.trim()}$$` : `$${cleanMath.trim()}$`;
      }

      // Văn bản ngoài $...$: bọc riêng từng ký tự Toán Unicode vào $...$
      let normalSeg = seg;
      for (const [re, latexCmd] of unicodeLatexPairs) {
        normalSeg = normalSeg.replace(re, `$${latexCmd}$`);
      }
      return normalSeg;
    })
    .join('');
}

/**
 * Render tất cả công thức LaTeX trong container bằng KaTeX
 */
export function renderMath(container) {
  if (!container) return;

  const doRender = () => {
    if (typeof window.renderMathInElement === 'function') {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
            { left: '\\[', right: '\\]', display: true }
          ],
          throwOnError: false,
          strict: false
        });
      } catch (err) {
        console.warn('KaTeX render warning:', err);
      }
    }
  };

  if (typeof window.renderMathInElement === 'function') {
    doRender();
  } else {
    window.addEventListener('load', doRender, { once: true });
  }
}

/**
 * Nén Blob hoặc DataURL ảnh sang định dạng WebP nền trắng, nhẹ và sắc nét
 */
export async function compressImageToWebp(blobOrDataUrl, maxWidth = 900, quality = 0.85) {
  return new Promise((resolve) => {
    const img = new Image();
    let objectUrl = null;

    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      let width = img.naturalWidth || img.width || 600;
      let height = img.naturalHeight || img.height || 400;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      // Đổ nền trắng để hình vẽ vector nét đen nền trong suốt hiển thị rõ ràng
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      resolve(canvas.toDataURL('image/webp', quality));
    };

    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(typeof blobOrDataUrl === 'string' ? blobOrDataUrl : '');
    };

    if (blobOrDataUrl instanceof Blob) {
      objectUrl = URL.createObjectURL(blobOrDataUrl);
      img.src = objectUrl;
    } else {
      img.src = String(blobOrDataUrl || '');
    }
  });
}

export function formatDuration(totalSeconds = 0) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// Thời gian trong file CSV/Excel: giờ trên máy giáo viên, không phải chuỗi UTC
export function formatExportTime(ts) {
  const date = new Date(ts || NaN);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return pad(date.getDate()) + '/' + pad(date.getMonth() + 1) + '/' + date.getFullYear() + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function formatDateTime(ts) {
  if (!ts) return 'Vừa xong';
  try {
    const date = typeof ts?.toDate === 'function' ? ts.toDate() : new Date(ts);
    if (Number.isNaN(date.getTime())) return 'Vừa xong';
    return date.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  } catch {
    return 'Vừa xong';
  }
}

export function showToast(message, type = 'info') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  container.style.cssText =
    'position:fixed; bottom:var(--toast-bottom, 1.25rem); right:1.25rem; z-index:9999; display:flex; flex-direction:column; gap:0.5rem; max-width:360px;';

  const bgMap = {
    success: '#16a34a',
    error: '#dc2626',
    info: '#1e293b'
  };

  const toast = document.createElement('div');
  toast.style.cssText = `background:${bgMap[type] || bgMap.info}; color:#fff; padding:0.75rem 1rem; border-radius:8px; box-shadow:0 8px 20px rgba(0,0,0,0.18); font-size:0.9rem; font-weight:500; transition:opacity 0.25s ease;`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 260);
  }, 3200);
}

export function initFormValidation(formEl) {
  if (!formEl) return;
  const inputs = formEl.querySelectorAll('input[data-error], textarea[data-error], select[data-error]');
  inputs.forEach((inp) => {
    const errEl = document.getElementById(inp.dataset.error);
    if (errEl) errEl.style.display = 'none';

    const validate = () => {
      if (!errEl) return;
      errEl.style.display = inp.checkValidity() ? 'none' : 'block';
    };

    inp.addEventListener('blur', validate);
    inp.addEventListener('input', () => {
      if (errEl && inp.checkValidity()) errEl.style.display = 'none';
    });
  });
}

export function enableDialogBackdropClose(dialogEl) {
  if (!dialogEl) return;
  dialogEl.addEventListener('click', (e) => {
    const rect = dialogEl.getBoundingClientRect();
    const clickedOutside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (clickedOutside) dialogEl.close();
  });
}
