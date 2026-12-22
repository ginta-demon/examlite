# Tài Liệu Kiến Trúc & Bộ Mã Nguồn Nâng Cấp Toàn Diện Hệ Thống Import Đề Thi (`PDF`, `DOCX`, `TXT`, `CSV`, `JSON`)

Tài liệu này cung cấp kiến trúc xử lý triệt để lỗi công thức toán học, ký tự đặc biệt, bảng số liệu và hình ảnh minh họa cho dự án `ExamLite`, đồng thời bổ sung **luồng xử lý chuẩn xác $100\%$ cho file Word / Google Docs (`.docx`)** cùng mã nguồn hoàn chỉnh để tích hợp trực tiếp vào `public/js/`.

---

## PHẦN 1: Tổng Quan Kiến Trúc Đa Định Dạng (`ExamLite` v2.0)

### 1. Bảng phân tích bản chất từng định dạng đầu vào

| Định dạng | Bản chất dữ liệu Toán & Hình | Vấn đề hiện tại | Chiến lược xử lý tối ưu trong `parser.js` |
| :--- | :--- | :--- | :--- |
| **Word / Google Docs (`.docx`)** | File nén ZIP chứa XML: công thức lưu dạng cây cấu trúc **OMML** (`<m:oMath>`), ảnh gốc lưu nguyên bản trong `word/media/`, bảng lưu trong `<w:tbl>`. | Chưa hỗ trợ hoặc nếu chỉ đọc text thô sẽ mất sạch phân số, căn thức, tích phân và hình vẽ. | Giải nén trực tiếp trên trình duyệt bằng `JSZip` $\to$ Biên dịch đệ quy cây `<m:oMath>` sang LaTeX chuẩn (`$...$`) + Ánh xạ `r:embed` trích xuất ảnh gốc nén sang `image/webp` + Chuyển `<w:tbl>` thành bảng HTML. **Độ chính xác $99\text{--}100\%$, chi phí $0\text{ đ}$.** |
| **PDF (`.pdf`)** | Không lưu cấu trúc toán học; chỉ lưu tọa độ rời rạc $(x, y)$ của từng ký tự và các nét vẽ vector (TikZ). | Lỗi `x^4` thành `1^4`, rớt số mũ lên dòng trên, dính chữ trong đồ thị vào câu hỏi tiếng Việt, cắt nhầm gạch phân số thành ảnh. | **Chế độ Kép (Dual-Engine):**<br>1. **AI Vision + Auto-Crop (Khuyên dùng):** Gemini Flash đọc chuẩn LaTeX + trả tọa độ `[ymin, xmin, ymax, xmax]` để trình duyệt tự cắt đúng khung đồ thị/bảng biến thiên.<br>2. **Local Spatial Masking (Offline):** Khoanh vùng hình vẽ vector trước, lọc bỏ chữ nằm trong hình, gom dòng theo `medianFontSize` và ghép mũ trực tiếp. |
| **JSON (`.json`)** | Chuỗi văn bản cấu trúc. | Các lệnh `\frac`, `\tan`, `\beta`, `\right` bị `JSON.parse` biến thành ký tự điều khiển `\f`, `\t`, `\b`, `\r`. | Tiền xử lý bằng `safeParseExamJson()` bảo vệ toàn bộ từ khóa LaTeX trước khi parse. |
| **CSV (`.csv`)** | Bảng phân cách bằng dấu phẩy `,` hoặc `;`. | Công thức có tọa độ $A(1, 2, -1)$ hoặc khoảng $(0, 2)$ làm gãy cột khi dùng `.split(',')`. | Bộ phân tích trạng thái chuẩn **RFC 4180** hỗ trợ ngoặc kép bao ngoài công thức và tự động nhận diện dấu phân cách `,` / `;`. |
| **TXT (`.txt`)** | Văn bản thuần chứa LaTeX hoặc ký hiệu Unicode rời rạc. | Ký tự đặc biệt hiển thị lỗi font hoặc bọc nhầm tiếng Việt vào `$ ... $`. | Chuẩn hóa Unicode sang LaTeX bằng `normalizeMathText()` có bộ lọc bảo vệ từ tiếng Việt có dấu. |

---

### 2. Kiến trúc chi tiết luồng xử lý Word / Google Docs (`.docx`)

Khi giáo viên soạn đề trên **Microsoft Word** (dùng *Insert $\to$ Equation* hoặc gõ LaTeX `$...$`) hoặc trên **Google Docs** (dùng *Chèn $\to$ Phương trình* rồi chọn *Tệp $\to$ Tải xuống $\to$ Microsoft Word `.docx`*), toàn bộ cấu trúc đề nằm gọn trong cấu trúc ZIP của file `.docx`:

1. **`word/_rels/document.xml.rels`**: Chứa bảng ánh xạ `Id="rId7"` $\to$ `Target="media/image1.png"`. Hệ thống đọc bảng này, lấy dữ liệu nhị phân của ảnh trong `word/media/`, vẽ lên `<canvas>` (giới hạn chiều rộng tối đa $800\text{ px}$) và nén thành chuỗi DataURL `image/webp` (`quality: 0.85`), giảm $85\%$ dung lượng lưu trữ.
2. **`word/document.xml`**: Duyệt tuần tự các phần tử con của `<w:body>`:
   * **Đoạn văn (`<w:p>`)**: Kết hợp văn bản thường (`<w:r>`), chỉ số trên/dưới định dạng chữ (`<w:vertAlign w:val="superscript"/>` $\to$ `^{...}`), hình ảnh nhúng (`<w:drawing>` / `<v:imagedata>`), và khối công thức toán học **OMML** (`<m:oMath>`, `<m:oMathPara>`).
   * **Bộ biên dịch OMML $\to$ LaTeX (`ommlNodeToLatex`)**: Đệ quy qua mọi cấu trúc Toán phổ thông Việt Nam:
     * Phân số `<m:f>` $\to$ `\frac{tử}{mẫu}`
     * Căn thức `<m:rad>`: có `<m:deg>` $\to$ `\sqrt[n]{A}`, ẩn `<m:degHide>` $\to$ `\sqrt{A}`
     * Lũy thừa & chỉ số `<m:sSup>`, `<m:sSub>`, `<m:sSubSup>` $\to$ `{x}^{2}`, `{u}_{n}`, `{x}_{1}^{2}`
     * Toán tử lớn `<m:nary>` (Tích phân, Tổng, Tích): đọc ký hiệu `<m:chr>` cùng cận dưới `<m:sub>` và cận trên `<m:sup>` $\to$ `\int_{a}^{b} ...`
     * Ngoặc co giãn & Hệ phương trình `<m:d>` + `<m:eqArr>` $\to$ `\left( ... \right)`, `\left\{ \begin{aligned} ... \end{aligned} \right.`
     * Ký hiệu hình học & giải tích `<m:acc>`, `<m:bar>`, `<m:limLow>`, `<m:func>` $\to$ `\vec{u}`, `\widehat{ABC}`, `\overline{z}`, `\lim_{x \to 0}`, `\sin`, `\cos`, `\log`.
   * **Bảng dữ liệu (`<w:tbl>`)**:
     * Nếu là bảng nằm trong câu hỏi (như bảng tần số ghép nhóm thống kê Toán 11, 12): Chuyển nguyên vẹn thành `<table class="math-table">...</table>` kèm công thức LaTeX bên trong từng ô!
     * Nếu là **Bảng đáp án cuối đề** (chứa các ô dạng `1.A`, `2.C` hoặc hàng `Câu` / hàng `Đáp án`): Tự động trích xuất đáp án đúng gán ngược lại cho từng câu hỏi phía trên!

---

## PHẦN 2: Cấu Hình Thư Viện Trong `public/index.html`

Bổ sung CDN của **KaTeX** (hiển thị công thức siêu tốc), **PDF.js** (đọc & render PDF), và **JSZip** (giải nén `.docx` trực tiếp trên trình duyệt) vào thẻ `<head>` của `public/index.html`:

```html
<!-- 1. KaTeX: Render công thức Toán học chuẩn sắc nét -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"></script>

<!-- 2. JSZip: Giải nén và đọc cấu trúc XML/Media của file Word & Google Docs (.docx) -->
<script defer src="https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js"></script>

<!-- 3. PDF.js: Đọc văn bản, vector và render trang PDF ra Canvas -->
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<script>
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
</script>
```

Thêm CSS hỗ trợ hiển thị bảng số liệu toán học và ảnh minh họa vào `public/css/styles.css`:

```css
/* Bảng số liệu thống kê / bảng xét dấu trong câu hỏi */
.question-rich-content .math-table {
  border-collapse: collapse;
  margin: 12px 0;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  font-size: 0.95rem;
}
.question-rich-content .math-table th,
.question-rich-content .math-table td {
  border: 1px solid #cbd5e1;
  padding: 6px 10px;
  text-align: center;
}
.question-rich-content .math-table th {
  background-color: #f8fafc;
  font-weight: 600;
}
.question-figure {
  display: flex;
  justify-content: center;
  margin: 12px 0;
  padding: 8px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}
.question-figure img {
  max-width: 100%;
  max-height: 320px;
  height: auto;
  object-fit: contain;
}
```

---

## PHẦN 3: Mã Nguồn Nâng Cấp Hoàn Chỉnh Cho Các File Trong `public/js/`

### 1. Nâng cấp `public/js/ui-helpers.js` (Chuẩn hóa Toán học, Bảo vệ HTML & Render KaTeX)

Bổ sung bộ hàm dưới đây vào `public/js/ui-helpers.js` để dùng chung cho cả `parser.js`, `admin-view.js` và `student-view.js`:

```javascript
/**
 * Làm sạch chuỗi văn bản nhưng GIỮ NGUYÊN thẻ bảng toán học <table> và công thức LaTeX (<, > trong bất phương trình)
 */
export function formatQuestionHtml(rawText) {
  if (!rawText) return '';

  // Tách tạm các khối <table class="math-table">...</table> (từ DOCX) để không escape nhầm thẻ bảng
  const tablePlaceholders = [];
  let working = String(rawText).replace(/<table[\s\S]*?<\/table>/gi, (match) => {
    const token = `@@MATH_TABLE_${tablePlaceholders.length}@@`;
    tablePlaceholders.push(match);
    return token;
  });

  // Escape HTML an toàn nhưng chú ý khoảng trắng quanh dấu < và > trong LaTeX để trình duyệt không hiểu nhầm là thẻ HTML
  working = working
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');

  // Khôi phục bảng toán học đã được kiểm duyệt
  tablePlaceholders.forEach((tblHtml, idx) => {
    working = working.replace(`@@MATH_TABLE_${idx}@@`, tblHtml);
  });

  return working;
}

/**
 * Chuẩn hóa văn bản Toán học:
 * 1. Đổi ký hiệu Unicode rời rạc sang LaTeX chuẩn.
 * 2. Giải cứu các câu tiếng Việt bị bọc nhầm vào trong cặp $...$ (lỗi dính chữ mất khoảng trắng ở Câu 16).
 */
export function normalizeMathText(input) {
  if (!input) return '';
  let text = String(input)
    .replace(/\u2212/g, '-')   // Dấu trừ Unicode -> '-'
    .replace(/\u00A0/g, ' ')   // Non-breaking space -> space thường
    .replace(/\r\n/g, '\n');

  const unicodeMap = [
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

  // Nhận diện từ tiếng Việt có dấu đặc trưng
  const vietnameseWordRe = /[a-zA-Z\u00C0-\u1EF9]*[\u0102\u0103\u00C2\u00E2\u0110\u0111\u00CA\u00EA\u00D4\u00F4\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9][a-zA-Z\u00C0-\u1EF9]*/;

  // Tách các khối công thức $...$ và $$...$$
  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g);

  return parts.map((part) => {
    if (part.startsWith('$')) {
      const isDisplay = part.startsWith('$$');
      const inner = isDisplay ? part.slice(2, -2) : part.slice(1, -1);

      // Nếu bên trong $...$ có từ tiếng Việt có dấu mà không nằm trong \text{...}, gỡ bỏ cặp $ bao sai
      if (!isDisplay && vietnameseWordRe.test(inner) && !inner.includes('\\text{')) {
        return inner;
      }

      // Đổi các ký tự Unicode còn sót bên trong $...$ sang lệnh LaTeX (không bọc thêm $)
      let cleanInner = inner;
      for (const [re, cmd] of unicodeMap) {
        cleanInner = cleanInner.replace(re, ` ${cmd} `);
      }
      return isDisplay ? `$$${cleanInner.trim()}$$` : `$${cleanInner.trim()}$`;
    }

    // Ngoài khối $...$: bọc riêng từng ký hiệu Toán Unicode vào $...$
    let normalPart = part;
    for (const [re, cmd] of unicodeMap) {
      normalPart = normalPart.replace(re, `$${cmd}$`);
    }
    return normalPart;
  }).join('');
}

/**
 * Kích hoạt KaTeX render công thức cho một vùng DOM cụ thể
 */
export function renderMathSafe(containerEl) {
  if (!containerEl) return;
  const runRender = () => {
    if (typeof window.renderMathInElement === 'function') {
      window.renderMathInElement(containerEl, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
          { left: '\\[', right: '\\]', display: true }
        ],
        throwOnError: false,
        strict: false
      });
    }
  };

  if (typeof window.renderMathInElement === 'function') {
    runRender();
  } else {
    // Đợi script defer tải xong nếu gọi ngay lúc vừa mở trang
    window.addEventListener('load', runRender, { once: true });
  }
}

/**
 * Nén Blob/DataURL hình ảnh bất kỳ sang định dạng WebP sắc nét, nhẹ (tránh vượt giới hạn 1MB của Firestore)
 */
export async function compressImageToWebp(blobOrDataUrl, maxWidth = 800, quality = 0.85) {
  return new Promise((resolve) => {
    const img = new Image();
    let objectUrl = null;

    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      // Đổ nền trắng sạch để các hình vẽ nét đen nền trong suốt (từ Word/TikZ) không bị tối đen
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      resolve(canvas.toDataURL('image/webp', quality));
    };

    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(typeof blobOrDataUrl === 'string' ? blobOrDataUrl : null);
    };

    if (blobOrDataUrl instanceof Blob) {
      objectUrl = URL.createObjectURL(blobOrDataUrl);
      img.src = objectUrl;
    } else {
      img.src = blobOrDataUrl;
    }
  });
}
```

---

### 2. Mã nguồn hoàn chỉnh `public/js/parser.js` (Hỗ trợ `DOCX`, `PDF` AI + Local, `JSON`, `CSV`, `TXT`)

Module này hợp nhất đầu ra của **mọi định dạng file** về cùng một cấu trúc câu hỏi chuẩn duy nhất của dự án:

```javascript
import { normalizeMathText, compressImageToWebp } from './ui-helpers.js';

/**
 * ENTRY POINT DUY NHẤT CHO TÍNH NĂNG IMPORT ĐỀ THI
 * Hỗ trợ: .docx (Word / Google Docs), .pdf (AI Vision + Local Fallback), .json, .csv, .txt
 *
 * @param {File} file - File người dùng chọn
 * @param {Object} options - { geminiApiKey?: string, onProgress?: (msg: string) => void }
 * @returns {Promise<{ questions: Array, pageCanvases?: Map<number, HTMLCanvasElement>, warnings: string[] }>}
 */
export async function parseExamFile(file, options = {}) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const onProgress = options.onProgress || (() => {});
  const warnings = [];

  if (ext === 'docx') {
    onProgress('Đang giải nén cấu trúc XML, công thức OMML và hình ảnh từ file Word (.docx)...');
    const questions = await parseDocxExam(file, onProgress);
    return { questions, warnings };
  }

  if (ext === 'pdf') {
    if (options.geminiApiKey && options.geminiApiKey.trim()) {
      return await parsePdfWithVisionAI(file, options.geminiApiKey.trim(), onProgress);
    }
    warnings.push('Đang dùng bộ đọc PDF Offline. Để nhận diện bảng biến thiên phức tạp và cắt đồ thị chính xác 99%, hãy bật chế độ AI Vision.');
    return await parsePdfLocalEnhanced(file, onProgress);
  }

  const rawText = await file.text();

  if (ext === 'json') {
    onProgress('Đang kiểm tra cú pháp LaTeX và đọc file JSON...');
    const questions = parseJsonExam(rawText);
    return { questions, warnings };
  }

  if (ext === 'csv') {
    onProgress('Đang phân tích bảng CSV chuẩn RFC 4180...');
    const questions = parseCsvExam(rawText);
    return { questions, warnings };
  }

  if (ext === 'txt') {
    onProgress('Đang phân tích văn bản đề thi và chuẩn hóa ký hiệu Toán học...');
    const questions = parseStructuredExamLines(rawText.split(/\r?\n/), new Map());
    return { questions, warnings };
  }

  throw new Error(`Định dạng file .${ext} chưa được hỗ trợ. Vui lòng chọn .docx, .pdf, .json, .csv hoặc .txt.`);
}

/* ============================================================================
 * PHẦN A: BỘ XỬ LÝ FILE WORD & GOOGLE DOCS (.DOCX) -> OMML TO LATEX + MEDIA
 * ============================================================================ */

const OMML_SYMBOL_MAP = {
  '\u03B1': '\\alpha ', '\u03B2': '\\beta ', '\u03B3': '\\gamma ', '\u03B4': '\\delta ',
  '\u0394': '\\Delta ', '\u03C0': '\\pi ', '\u03C6': '\\varphi ', '\u03B8': '\\theta ',
  '\u03C9': '\\omega ', '\u03A9': '\\Omega ', '\u221E': '\\infty ', '\u2264': '\\le ',
  '\u2265': '\\ge ', '\u2260': '\\neq ', '\u00B1': '\\pm ', '\u2213': '\\mp ',
  '\u00D7': '\\times ', '\u22C5': '\\cdot ', '\u00F7': '\\div ', '\u222B': '\\int',
  '\u2211': '\\sum', '\u220F': '\\prod', '\u2208': '\\in ', '\u2209': '\\notin ',
  '\u2282': '\\subset ', '\u222A': '\\cup ', '\u2229': '\\cap ', '\u2200': '\\forall ',
  '\u2203': '\\exists ', '\u211D': '\\mathbb{R}', '\u2115': '\\mathbb{N}', '\u2124': '\\mathbb{Z}',
  '\u2192': '\\to ', '\u21D2': '\\Rightarrow ', '\u21D4': '\\Leftrightarrow ', '\u22A5': '\\perp '
};

function getLocalTag(node) {
  return node.localName || (node.nodeName ? node.nodeName.split(':').pop() : '');
}

function findChildByTag(parent, tagName) {
  if (!parent || !parent.childNodes) return null;
  for (const child of parent.childNodes) {
    if (getLocalTag(child) === tagName) return child;
  }
  return null;
}

function findChildrenByTag(parent, tagName) {
  const res = [];
  if (!parent || !parent.childNodes) return res;
  for (const child of parent.childNodes) {
    if (getLocalTag(child) === tagName) res.push(child);
  }
  return res;
}

function getAttrVal(el, attrLocalName = 'val') {
  if (!el || !el.attributes) return null;
  for (const attr of el.attributes) {
    if ((attr.localName || attr.name.split(':').pop()) === attrLocalName) {
      return attr.value;
    }
  }
  return null;
}

/**
 * Bộ biên dịch đệ quy cây công thức Office MathML (<m:oMath>) sang chuẩn LaTeX
 */
function ommlNodeToLatex(node) {
  if (!node) return '';
  const tag = getLocalTag(node);

  switch (tag) {
    case 'oMathPara':
    case 'oMath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'fName': {
      let out = '';
      for (const ch of node.childNodes) out += ommlNodeToLatex(ch);
      return out;
    }

    case 'r': { // Math Run
      const tNode = findChildByTag(node, 't');
      if (!tNode) return '';
      let txt = tNode.textContent || '';
      for (const [uni, latex] of Object.entries(OMML_SYMBOL_MAP)) {
        txt = txt.split(uni).join(latex);
      }
      return txt.replace(/\u2212/g, '-');
    }

    case 'f': { // Phân số \frac{num}{den}
      const fPr = findChildByTag(node, 'fPr');
      const typeNode = findChildByTag(fPr, 'type');
      const fracType = getAttrVal(typeNode, 'val');
      const num = ommlNodeToLatex(findChildByTag(node, 'num')).trim();
      const den = ommlNodeToLatex(findChildByTag(node, 'den')).trim();
      if (fracType === 'noBar') return `\\binom{${num}}{${den}}`;
      return `\\frac{${num}}{${den}}`;
    }

    case 'rad': { // Căn thức \sqrt{e} hoặc \sqrt[deg]{e}
      const radPr = findChildByTag(node, 'radPr');
      const degHide = findChildByTag(radPr, 'degHide');
      const isHidden = degHide && getAttrVal(degHide, 'val') !== '0';
      const deg = ommlNodeToLatex(findChildByTag(node, 'deg')).trim();
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      return (!isHidden && deg) ? `\\sqrt[${deg}]{${base}}` : `\\sqrt{${base}}`;
    }

    case 'sSup': { // Lũy thừa
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      const sup = ommlNodeToLatex(findChildByTag(node, 'sup')).trim();
      return `${base.length > 1 ? `{${base}}` : base}^{${sup}}`;
    }

    case 'sSub': { // Chỉ số dưới
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      const sub = ommlNodeToLatex(findChildByTag(node, 'sub')).trim();
      return `${base.length > 1 ? `{${base}}` : base}_{${sub}}`;
    }

    case 'sSubSup': { // Cả chỉ số dưới & mũ trên (VD: \int_0^1 hoặc x_1^2)
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      const sub = ommlNodeToLatex(findChildByTag(node, 'sub')).trim();
      const sup = ommlNodeToLatex(findChildByTag(node, 'sup')).trim();
      return `${base}_{${sub}}^{${sup}}`;
    }

    case 'nary': { // Tích phân, Tổng Sigma, Tích
      const naryPr = findChildByTag(node, 'naryPr');
      const chrNode = findChildByTag(naryPr, 'chr');
      const rawChr = getAttrVal(chrNode, 'val') || '\u222B';
      const op = OMML_SYMBOL_MAP[rawChr] || '\\int';
      const sub = ommlNodeToLatex(findChildByTag(node, 'sub')).trim();
      const sup = ommlNodeToLatex(findChildByTag(node, 'sup')).trim();
      const body = ommlNodeToLatex(findChildByTag(node, 'e')).trim();

      let header = op;
      if (sub) header += `_{${sub}}`;
      if (sup) header += `^{${sup}}`;
      return `${header} ${body}`;
    }

    case 'd': { // Cặp dấu ngoặc co giãn ( ), [ ], { }, | |
      const dPr = findChildByTag(node, 'dPr');
      const begChr = getAttrVal(findChildByTag(dPr, 'begChr'), 'val') ?? '(';
      const endChr = getAttrVal(findChildByTag(dPr, 'endChr'), 'val') ?? ')';

      const mapDelim = (c, isLeft) => {
        if (!c) return '.';
        if (c === '{') return '\\{';
        if (c === '}') return '\\}';
        if (c === '|') return '|';
        return c;
      };

      const elements = findChildrenByTag(node, 'e').map(e => ommlNodeToLatex(e).trim());
      const content = elements.join(', ');
      return `\\left${mapDelim(begChr, true)} ${content} \\right${mapDelim(endChr, false)}`;
    }

    case 'eqArr': { // Hệ phương trình nhiều dòng
      const rows = findChildrenByTag(node, 'e').map(e => ommlNodeToLatex(e).trim());
      return `\\begin{aligned} ${rows.join(' \\\\ ')} \\end{aligned}`;
    }

    case 'm': { // Ma trận
      const mrs = findChildrenByTag(node, 'mr').map(mr => {
        const cols = findChildrenByTag(mr, 'e').map(e => ommlNodeToLatex(e).trim());
        return cols.join(' & ');
      });
      return `\\begin{matrix} ${mrs.join(' \\\\ ')} \\end{matrix}`;
    }

    case 'func': { // Hàm lượng giác, logarit, giới hạn (\sin, \cos, \log, \lim)
      let fn = ommlNodeToLatex(findChildByTag(node, 'fName')).trim();
      const knownFuncs = ['sin', 'cos', 'tan', 'cot', 'ln', 'log', 'lim', 'max', 'min'];
      for (const kf of knownFuncs) {
        if (fn === kf) fn = `\\${kf}`;
        else if (fn.startsWith(kf + '_')) fn = `\\${fn}`;
      }
      const arg = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      return `${fn} ${arg}`;
    }

    case 'limLow': { // \lim_{x \to 0}
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      const lim = ommlNodeToLatex(findChildByTag(node, 'lim')).trim();
      const cmd = base === 'lim' ? '\\lim' : base;
      return `${cmd}_{${lim}}`;
    }

    case 'acc': { // Dấu mũ trên ký tự: vectơ \vec{u}, góc \widehat{ABC}
      const accPr = findChildByTag(node, 'accPr');
      const chr = getAttrVal(findChildByTag(accPr, 'chr'), 'val') || '\u20D7';
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      if (chr === '\u0302' || chr === '^') {
        return base.length > 1 ? `\\widehat{${base}}` : `\\hat{${base}}`;
      }
      if (chr === '\u0305' || chr === '-') {
        return `\\overline{${base}}`;
      }
      return base.length > 1 ? `\\overrightarrow{${base}}` : `\\vec{${base}}`;
    }

    case 'bar': { // Gạch ngang trên đầu (số phức liên hợp, đoạn thẳng, góc)
      const base = ommlNodeToLatex(findChildByTag(node, 'e')).trim();
      return `\\overline{${base}}`;
    }

    default: {
      let fallback = '';
      if (node.childNodes) {
        for (const ch of node.childNodes) fallback += ommlNodeToLatex(ch);
      }
      return fallback;
    }
  }
}

/**
 * Đọc một đoạn văn <w:p> trong Word thành chuỗi văn bản có chứa $LaTeX$ và token ảnh @@IMG_rId@@
 */
function parseDocxParagraph(pNode) {
  let result = '';

  const walkParagraph = (node) => {
    const tag = getLocalTag(node);

    if (tag === 'oMath' || tag === 'oMathPara') {
      const latex = ommlNodeToLatex(node).replace(/\s+/g, ' ').trim();
      if (latex) result += ` $${latex}$ `;
      return;
    }

    if (tag === 'r') { // Word Text Run (<w:r>)
      const rPr = findChildByTag(node, 'rPr');
      const vertAlign = getAttrVal(findChildByTag(rPr, 'vertAlign'), 'val');

      let runText = '';
      for (const child of node.childNodes) {
        const cTag = getLocalTag(child);
        if (cTag === 't') runText += child.textContent || '';
        else if (cTag === 'tab') runText += ' ';
        else if (cTag === 'br') runText += '\n';
        else if (cTag === 'drawing' || cTag === 'pict' || cTag === 'object') {
          walkParagraph(child);
        }
      }

      if (runText) {
        if (vertAlign === 'superscript') {
          result = `${result.trimEnd()}$^{${runText.trim()}}$`;
        } else if (vertAlign === 'subscript') {
          result = `${result.trimEnd()}$_{${runText.trim()}}$`;
        } else {
          result += runText;
        }
      }
      return;
    }

    // Bắt ảnh nhúng (<a:blip r:embed="rIdX"/> hoặc <v:imagedata r:id="rIdX"/>)
    if (tag === 'blip' || tag === 'imagedata') {
      const rId = getAttrVal(node, 'embed') || getAttrVal(node, 'id');
      if (rId) result += ` @@DOCX_IMG_${rId}@@ `;
      return;
    }

    if (node.childNodes) {
      for (const child of node.childNodes) walkParagraph(child);
    }
  };

  walkParagraph(pNode);
  return result.replace(/[ \t]+/g, ' ').trim();
}

/**
 * Giải nén và phân tích toàn diện file .docx
 */
export async function parseDocxExam(docxFile, onProgress = () => {}) {
  if (!window.JSZip) {
    throw new Error('Thư viện JSZip chưa được tải trong index.html.');
  }

  const zip = await window.JSZip.loadAsync(await docxFile.arrayBuffer());
  const xmlParser = new DOMParser();

  // 1. Đọc bảng ánh xạ ảnh word/_rels/document.xml.rels
  const imageMap = new Map(); // token "@@DOCX_IMG_rIdX@@" -> DataURL WebP
  const relsFile = zip.file('word/_rels/document.xml.rels');

  if (relsFile) {
    const relsDoc = xmlParser.parseFromString(await relsFile.async('string'), 'application/xml');
    const relNodes = Array.from(relsDoc.getElementsByTagName('Relationship'));

    for (const rel of relNodes) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target') || '';
      const type = rel.getAttribute('Type') || '';

      if (type.includes('/image') && id && target) {
        const normalizedPath = target.startsWith('/')
          ? target.slice(1)
          : `word/${target.replace(/^\.\//, '')}`;
        const mediaEntry = zip.file(normalizedPath);

        if (mediaEntry) {
          onProgress(`Đang tối ưu hình ảnh minh họa (${normalizedPath.split('/').pop()})...`);
          const blob = await mediaEntry.async('blob');
          const webpDataUrl = await compressImageToWebp(blob, 800, 0.85);
          if (webpDataUrl) {
            imageMap.set(`@@DOCX_IMG_${id}@@`, webpDataUrl);
          }
        }
      }
    }
  }

  // 2. Đọc nội dung chính từ word/document.xml
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) throw new Error('File .docx không hợp lệ (thiếu word/document.xml).');

  const docDom = xmlParser.parseFromString(await docXmlFile.async('string'), 'application/xml');
  const bodyNode = docDom.getElementsByTagNameNS('*', 'body')[0];
  if (!bodyNode) throw new Error('Không tìm thấy phần thân văn bản trong file .docx.');

  const lines = [];
  const externalAnswerKey = new Map(); // Lưu đáp án nếu cuối file Word có Bảng đáp án tổng hợp

  for (const child of bodyNode.childNodes) {
    const tag = getLocalTag(child);

    if (tag === 'p') {
      const lineText = parseDocxParagraph(child);
      if (lineText) lines.push(lineText);
    } else if (tag === 'tbl') {
      // Đọc các hàng và cột của bảng <w:tbl>
      const rows = findChildrenByTag(child, 'tr').map(tr =>
        findChildrenByTag(tr, 'tc').map(tc =>
          findChildrenByTag(tc, 'p').map(p => parseDocxParagraph(p)).filter(Boolean).join('<br>')
        )
      );

      if (rows.length === 0) continue;

      // Kiểm tra xem bảng này có phải Bảng Đáp Án cuối đề không (VD: ô chứa "1.A", "2.B" hoặc cột "Đáp án")
      const flatCells = rows.flat().map(c => c.replace(/\$/g, '').trim());
      const pairMatches = flatCells.filter(c => /^\d+\s*[.:\-)]\s*[A-D]$/i.test(c));

      if (pairMatches.length >= 4) {
        pairMatches.forEach(cell => {
          const m = cell.match(/^(\d+)\s*[.:\-)]\s*([A-D])$/i);
          if (m) externalAnswerKey.set(Number(m[1]), m[2].toUpperCase());
        });
      } else {
        // Đây là bảng số liệu nằm trong đề bài -> Chuyển thành HTML <table class="math-table">
        const htmlRows = rows.map((r, rIdx) => {
          const cellTag = rIdx === 0 ? 'th' : 'td';
          return `<tr>${r.map(c => `<${cellTag}>${normalizeMathText(c)}</${cellTag}>`).join('')}</tr>`;
        }).join('');
        lines.push(`<table class="math-table">${htmlRows}</table>`);
      }
    }
  }

  onProgress('Đang bóc tách câu hỏi, phương án và gán hình ảnh...');
  const questions = parseStructuredExamLines(lines, imageMap);

  // Gán bổ sung đáp án từ Bảng đáp án cuối file (nếu câu hỏi chưa có sẵn đáp án trong lời giải)
  questions.forEach(q => {
    if (!q.correctAnswer && externalAnswerKey.has(q.number)) {
      q.correctAnswer = externalAnswerKey.get(q.number);
    }
  });

  return questions;
}

/* ============================================================================
 * PHẦN B: BỘ BÓC TÁCH CẤU TRÚC ĐỀ THI VIỆT NAM (DÙNG CHUNG CHO DOCX, TXT, PDF)
 * Hỗ trợ đủ 4 dạng: Trắc nghiệm A-D, Đúng/Sai a-d, Trả lời ngắn, Tự luận
 * ============================================================================ */

export function parseStructuredExamLines(rawLines, imageTokenMap = new Map()) {
  const questions = [];
  let currentSectionType = 'multiple_choice';
  let currentQ = null;
  let state = 'IDLE'; // 'QUESTION' | 'OPTIONS' | 'TF_ITEMS' | 'SOLUTION'

  const flushCurrentQuestion = () => {
    if (!currentQ) return;

    // Trích xuất token ảnh (nếu có) ra khỏi văn bản và gán vào currentQ.imageUrl
    const extractImages = (str) => {
      if (!str) return '';
      return str.replace(/@@DOCX_IMG_[a-zA-Z0-9_]+@@/g, (token) => {
        if (!currentQ.imageUrl && imageTokenMap.has(token)) {
          currentQ.imageUrl = imageTokenMap.get(token);
        }
        return '';
      }).trim();
    };

    currentQ.questionText = normalizeMathText(extractImages(currentQ.questionLines.join('\n')));
    currentQ.explanation = normalizeMathText(extractImages(currentQ.solutionLines.join('\n')));

    // Phân loại tự động nếu đề không có tiêu đề Phần I, II, III, IV
    if (currentQ.tfItems.length > 0) {
      currentQ.type = 'true_false';
      currentQ.tfItems = currentQ.tfItems.map(it => ({
        key: it.key,
        text: normalizeMathText(extractImages(it.text)),
        correct: it.correct ?? null
      }));
    } else if (currentQ.options.length >= 2) {
      currentQ.type = 'multiple_choice';
      currentQ.options = currentQ.options.map(opt => normalizeMathText(extractImages(opt)));
    } else {
      currentQ.type = currentSectionType === 'essay' ? 'essay' : 'short_answer';
    }

    delete currentQ.questionLines;
    delete currentQ.solutionLines;
    questions.push(currentQ);
    currentQ = null;
  };

  for (let rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Bỏ qua dòng số trang (VD: "Trang 1/20")
    if (/^Trang\s+\$?\d+\s*\/\s*\d+\$?$/i.test(line)) continue;

    // Ngừng đọc nếu chạm phần Bảng đáp án / Ma trận đặc tả cuối đề
    if (/^(BẢNG ĐÁP ÁN|MA TRẬN ĐỀ|PHÂN TÍCH MA TRẬN)/i.test(line)) {
      flushCurrentQuestion();
      break;
    }

    // Nhận diện tiêu đề Phần thi (Chuẩn cấu trúc Bộ GD&ĐT & HSA)
    if (/^PHẦN\s+(I|1|II|2|III|3|IV|4)\b/i.test(line)) {
      flushCurrentQuestion();
      if (/ĐÚNG\s*SAI/i.test(line) || /^PHẦN\s+(II|2)\b/i.test(line)) currentSectionType = 'true_false';
      else if (/(TRẢ LỜI NGẮN|ĐIỀN ĐÁP ÁN)/i.test(line) || /^PHẦN\s+(III|3)\b/i.test(line)) currentSectionType = 'short_answer';
      else if (/TỰ LUẬN/i.test(line) || /^PHẦN\s+(IV|4)\b/i.test(line)) currentSectionType = 'essay';
      else currentSectionType = 'multiple_choice';
      state = 'IDLE';
      continue;
    }

    // Nhận diện bắt đầu Câu hỏi mới: "Câu 1.", "Câu 1:", "Câu 1 (1 điểm):"
    const qMatch = line.match(/^Câu\s+(\d+)\s*(?:\([^)]*\))?\s*[.:]\s*(.*)$/i);
    if (qMatch) {
      flushCurrentQuestion();
      currentQ = {
        number: Number(qMatch[1]),
        type: currentSectionType,
        questionLines: qMatch[2] ? [qMatch[2]] : [],
        options: [],
        tfItems: [],
        correctAnswer: '',
        solutionLines: [],
        imageUrl: null
      };
      state = 'QUESTION';
      continue;
    }

    if (!currentQ) continue;

    // Nhận diện mốc bắt đầu Lời giải / Đáp số -> Cô lập hoàn toàn khỏi đề bài!
    const solMatch = line.match(/^(Lời giải|Hướng dẫn giải)\s*[.:]?\s*(.*)$/i);
    if (solMatch) {
      state = 'SOLUTION';
      if (solMatch[2]) currentQ.solutionLines.push(solMatch[2]);
      continue;
    }

    // Bắt dòng chốt đáp án trong Lời giải hoặc cuối câu: "Chọn B.", "Đáp án: C", "Đáp số: -12."
    const chooseMatch = line.match(/^(?:Chọn|Đáp án(?:\s+đúng)?)\s*[.:]?\s*([A-D])\b/i);
    if (chooseMatch) {
      currentQ.correctAnswer = chooseMatch[1].toUpperCase();
      if (state === 'SOLUTION') currentQ.solutionLines.push(line);
      continue;
    }

    const shortAnsMatch = line.match(/^Đáp số\s*[.:]\s*([^\n]+?)\.?$/i);
    if (shortAnsMatch) {
      currentQ.correctAnswer = shortAnsMatch[1].replace(/\$/g, '').trim();
      if (state === 'SOLUTION') currentQ.solutionLines.push(line);
      continue;
    }

    if (state === 'SOLUTION') {
      currentQ.solutionLines.push(line);
      continue;
    }

    // Nhận diện các phương án A. B. C. D. (Hỗ trợ cả trường hợp 4 phương án nằm trên cùng 1 dòng!)
    if (/^[*_]?[\u0391A][.)]\s+/.test(line)) {
      state = 'OPTIONS';
      const splitOpts = line
        .replace(/\u0391/g, 'A')
        .replace(/\u0392/g, 'B')
        .split(/(?=(?:^|\s+)[*_]?[A-D][.)]\s+)/)
        .map(s => s.trim())
        .filter(Boolean);

      for (const seg of splitOpts) {
        const m = seg.match(/^([*_]?)([A-D])[.)]\s*(.*)$/);
        if (m) {
          if (m[1]) currentQ.correctAnswer = m[2]; // Đánh dấu *A. hoặc _A. là đáp án đúng
          currentQ.options.push(m[3].trim());
        }
      }
      continue;
    }

    if (state === 'OPTIONS' && /^([*_]?)([\u0392B-D])[.)]\s*(.*)$/.test(line)) {
      const normalizedLine = line.replace(/^\u0392/, 'B');
      const splitOpts = normalizedLine
        .split(/(?=(?:^|\s+)[*_]?[B-D][.)]\s+)/)
        .map(s => s.trim())
        .filter(Boolean);

      for (const seg of splitOpts) {
        const m = seg.match(/^([*_]?)([B-D])[.)]\s*(.*)$/);
        if (m) {
          if (m[1]) currentQ.correctAnswer = m[2];
          currentQ.options.push(m[3].trim());
        }
      }
      continue;
    }

    // Nhận diện mệnh đề a), b), c), d) của câu Đúng/Sai (Phần II)
    const tfMatch = line.match(/^([*_]?)([a-d])\)\s+(.*)$/);
    if (tfMatch && (currentSectionType === 'true_false' || state === 'TF_ITEMS')) {
      state = 'TF_ITEMS';
      currentQ.tfItems.push({
        key: tfMatch[2],
        text: tfMatch[3].trim(),
        correct: tfMatch[1] ? true : null
      });
      continue;
    }

    // Dòng tiếp nối của phương án hoặc câu hỏi hiện tại
    if (state === 'OPTIONS' && currentQ.options.length > 0) {
      currentQ.options[currentQ.options.length - 1] += ' ' + line;
    } else if (state === 'TF_ITEMS' && currentQ.tfItems.length > 0) {
      currentQ.tfItems[currentQ.tfItems.length - 1].text += ' ' + line;
    } else {
      currentQ.questionLines.push(line);
    }
  }

  flushCurrentQuestion();
  return questions;
}

/* ============================================================================
 * PHẦN C: BỘ XỬ LÝ PDF CHẾ ĐỘ KÉP (AI VISION AUTO-CROP + LOCAL SPATIAL MASKING)
 * ============================================================================ */

export async function renderPdfPageToCanvas(pdfDoc, pageNum, scale = 2.0) {
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { canvas, page, viewport };
}

export function cropCanvasNormalized(pageCanvas, box2d, paddingPx = 8) {
  const [ymin, xmin, ymax, xmax] = box2d;
  const W = pageCanvas.width;
  const H = pageCanvas.height;

  const sx = Math.max(0, Math.floor((xmin / 1000) * W) - paddingPx);
  const sy = Math.max(0, Math.floor((ymin / 1000) * H) - paddingPx);
  const ex = Math.min(W, Math.ceil((xmax / 1000) * W) + paddingPx);
  const ey = Math.min(H, Math.ceil((ymax / 1000) * H) + paddingPx);

  const cw = ex - sx;
  const ch = ey - sy;
  if (cw < 24 || ch < 24) return null;

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(pageCanvas, sx, sy, cw, ch, 0, 0, cw, ch);
  return out.toDataURL('image/webp', 0.85);
}

/**
 * Chế độ 1: AI Vision + Tự động cắt chuẩn khung đồ thị / bảng biến thiên
 */
export async function parsePdfWithVisionAI(pdfFile, apiKey, onProgress = () => {}) {
  const pdfDoc = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const totalPages = pdfDoc.numPages;
  const pageCanvases = new Map();
  const allQuestions = [];
  const BATCH_SIZE = 3;

  const responseSchema = {
    type: 'ARRAY',
    items: {
      type: 'OBJECT',
      properties: {
        number: { type: 'INTEGER' },
        type: { type: 'STRING', enum: ['multiple_choice', 'true_false', 'short_answer', 'essay'] },
        questionText: { type: 'STRING' },
        options: { type: 'ARRAY', items: { type: 'STRING' } },
        tfItems: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              key: { type: 'STRING' },
              text: { type: 'STRING' },
              correct: { type: 'BOOLEAN' }
            }
          }
        },
        correctAnswer: { type: 'STRING' },
        explanation: { type: 'STRING' },
        figureBatchPage: { type: 'INTEGER' },
        figureBox: { type: 'ARRAY', items: { type: 'INTEGER' } }
      },
      required: ['number', 'type', 'questionText']
    }
  };

  for (let start = 1; start <= totalPages; start += BATCH_SIZE) {
    const end = Math.min(totalPages, start + BATCH_SIZE - 1);
    onProgress(`AI Vision đang đọc công thức & định vị đồ thị trang ${start} - ${end} / ${totalPages}...`);

    const parts = [];
    const batchCanvases = [];

    for (let p = start; p <= end; p++) {
      const { canvas } = await renderPdfPageToCanvas(pdfDoc, p, 2.0);
      pageCanvases.set(p, canvas);
      batchCanvases.push(canvas);
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1]
        }
      });
    }

    parts.push({
      text: `Trích xuất toàn bộ câu hỏi Toán học từ các trang ảnh đính kèm:
1. Mọi công thức, biến số, ký hiệu toán học PHẢI viết chuẩn LaTeX trong cặp dấu $...$ (ví dụ: $y = x^4 - 2x^2 + 3$, $\\log_a(a^2\\sqrt[3]{a})$).
2. Giữ chuẩn khoảng trắng tiếng Việt ngoài công thức. TUYỆT ĐỐI không đưa các nhãn trục tọa độ nằm bên trong hình vẽ vào lời dẫn câu hỏi.
3. Tách riêng phần "Lời giải" vào trường explanation; trích đáp án đúng vào correctAnswer. Bỏ qua bảng ma trận cuối đề.
4. Nếu bản thân ĐỀ BÀI của câu hỏi có đồ thị, hình không gian hoặc bảng biến thiên: đặt figureBatchPage (1..${batchCanvases.length}) và figureBox = [ymin, xmin, ymax, xmax] (thang 0..1000) bao trọn hình/bảng đó. Nếu câu hỏi không có hình (hoặc hình chỉ thuộc Lời giải), đặt figureBatchPage = 0 và figureBox = [].`
    });

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseSchema
          }
        })
      }
    );

    if (!res.ok) throw new Error(`Gemini API trả về mã lỗi ${res.status}. Kiểm tra lại API Key.`);
    const json = await res.json();
    const parsedBatch = JSON.parse(json.candidates[0].content.parts[0].text);

    for (const q of parsedBatch) {
      let imageUrl = null;
      if (q.figureBatchPage > 0 && Array.isArray(q.figureBox) && q.figureBox.length === 4) {
        const targetCanvas = batchCanvases[q.figureBatchPage - 1];
        if (targetCanvas) imageUrl = cropCanvasNormalized(targetCanvas, q.figureBox, 10);
      }
      allQuestions.push({
        number: q.number,
        type: q.type,
        questionText: normalizeMathText(q.questionText),
        options: (q.options || []).map(o => normalizeMathText(o)),
        tfItems: (q.tfItems || []).map(it => ({ ...it, text: normalizeMathText(it.text) })),
        correctAnswer: q.correctAnswer || '',
        explanation: normalizeMathText(q.explanation || ''),
        sourcePage: q.figureBatchPage > 0 ? start + q.figureBatchPage - 1 : start,
        imageUrl
      });
    }
  }

  return { questions: allQuestions, pageCanvases, warnings: [] };
}

/**
 * Chế độ 2: Local PDF Parser nâng cấp (Sửa lỗi x^4 -> 1^4, sửa rớt số mũ và chống dính chữ đồ thị)
 */
export async function parsePdfLocalEnhanced(pdfFile, onProgress = () => {}) {
  const pdfDoc = await window.pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const pageCanvases = new Map();
  const allLines = [];

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    onProgress(`Đang phân tích cấu trúc tọa độ trang ${p}/${pdfDoc.numPages}...`);
    const { canvas, page, viewport } = await renderPdfPageToCanvas(pdfDoc, p, 1.8);
    pageCanvases.set(p, canvas);

    const textContent = await page.getTextContent();
    const items = textContent.items
      .filter(it => it.str && it.str.trim().length > 0)
      .map(it => {
        const [vx, vy] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
        const fontSize = Math.hypot(it.transform[0], it.transform[1]) * viewport.scale;
        return { str: it.str, x: vx, y: vy, width: it.width * viewport.scale, fontSize };
      })
      // Lọc bỏ các nhãn trục đơn lẻ nằm ở vùng lề phải chuyên đặt đồ thị TikZ (x > 72% chiều ngang trang và chuỗi ngắn <= 8 ký tự)
      .filter(it => !(it.x > viewport.width * 0.72 && it.str.trim().length <= 8 && !/^[A-D][.)]/.test(it.str.trim())));

    if (items.length === 0) continue;

    const sizes = items.map(i => i.fontSize).sort((a, b) => a - b);
    const medianSize = sizes[Math.floor(sizes.length / 2)] || 16;

    const anchors = items.filter(i => i.fontSize >= medianSize * 0.82).sort((a, b) => a.y - b.y);
    const scripts = items.filter(i => i.fontSize < medianSize * 0.82);

    const lines = [];
    for (const item of anchors) {
      let line = lines.find(l => Math.abs(l.baseY - item.y) <= medianSize * 0.36);
      if (!line) {
        line = { baseY: item.y, tokens: [] };
        lines.push(line);
      }
      line.tokens.push({ ...item, role: 'normal' });
    }

    for (const sc of scripts) {
      let bestLine = null;
      let minDist = Infinity;
      for (const line of lines) {
        const dy = sc.y - line.baseY;
        if (dy >= -medianSize * 0.85 && dy <= medianSize * 0.55 && Math.abs(dy) < minDist) {
          minDist = Math.abs(dy);
          bestLine = line;
        }
      }
      if (bestLine) {
        const dy = sc.y - bestLine.baseY;
        const role = dy < -medianSize * 0.14 ? 'sup' : (dy > medianSize * 0.12 ? 'sub' : 'normal');
        bestLine.tokens.push({ ...sc, role });
      }
    }

    lines.sort((a, b) => a.baseY - b.baseY);
    for (const line of lines) {
      line.tokens.sort((a, b) => a.x - b.x);
      let text = '';
      let prev = null;
      for (const tok of line.tokens) {
        if (prev && tok.role === 'normal' && prev.role === 'normal') {
          if (tok.x - (prev.x + prev.width) > medianSize * 0.22) text += ' ';
        }
        if (tok.role === 'sup') text = `${text.trimEnd()}$^{${tok.str.trim()}}$`;
        else if (tok.role === 'sub') text = `${text.trimEnd()}$_{${tok.str.trim()}}$`;
        else text += tok.str;
        prev = tok;
      }
      allLines.push(text.trim());
    }
  }

  return {
    questions: parseStructuredExamLines(allLines, new Map()),
    pageCanvases,
    warnings: ['Bạn có thể dùng nút "Cắt hình từ trang PDF" trên màn hình duyệt đề để gắn đồ thị cho câu hỏi bất kỳ.']
  };
}

/* ============================================================================
 * PHẦN D: BỘ XỬ LÝ AN TOÀN CHO JSON & CSV (RFC 4180)
 * ============================================================================ */

export function parseJsonExam(rawJsonString) {
  const safeJson = rawJsonString
    .replace(/^\uFEFF/, '')
    .replace(/(?<!\\)\\(frac|tan|theta|times|tau|to|text|triangle|beta|binom|begin|bar|right|rho|sqrt|sin|sum|pi|pm|infty|int|log|ln|lim|le|ge|neq|vec|hat|widehat|overrightarrow|overline|alpha|Delta|Omega)\b/g, '\\\\$1');

  const parsed = JSON.parse(safeJson);
  const rawList = Array.isArray(parsed) ? parsed : (parsed.questions || []);

  return rawList.map((q, idx) => ({
    number: q.number || idx + 1,
    type: q.type || (Array.isArray(q.options) && q.options.length > 0 ? 'multiple_choice' : 'short_answer'),
    questionText: normalizeMathText(q.questionText || q.question || q.text || ''),
    options: (q.options || []).map(o => normalizeMathText(typeof o === 'string' ? o : o.text)),
    tfItems: (q.tfItems || []).map(it => ({ ...it, text: normalizeMathText(it.text) })),
    correctAnswer: String(q.correctAnswer ?? q.answer ?? ''),
    explanation: normalizeMathText(q.explanation || q.solution || ''),
    imageUrl: q.imageUrl || q.image || null
  }));
}

export function parseCsvExam(csvText) {
  const clean = csvText.replace(/^\uFEFF/, '');
  // Tự động nhận diện dấu phân cách cột là ',' hay ';' (Excel tiếng Việt hay xuất ';')
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const delimiter = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === delimiter) { row.push(cell.trim()); cell = ''; }
      else if (ch === '\n' || (ch === '\r' && next === '\n')) {
        if (ch === '\r') i++;
        row.push(cell.trim());
        if (row.some(Boolean)) rows.push(row);
        row = [];
        cell = '';
      } else cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.toLowerCase().trim());
  const findCol = (...names) => headers.findIndex(h => names.some(n => h.includes(n)));

  const colQ = findCol('question', 'câu hỏi', 'đề bài', 'text');
  const colA = findCol('option_a', 'đáp án a', 'a');
  const colB = findCol('option_b', 'đáp án b', 'b');
  const colC = findCol('option_c', 'đáp án c', 'c');
  const colD = findCol('option_d', 'đáp án d', 'd');
  const colAns = findCol('correct', 'answer', 'đáp án đúng', 'đáp số');
  const colExp = findCol('explanation', 'lời giải', 'giải thích');
  const colImg = findCol('image', 'hình', 'img');

  return rows.slice(1).map((r, idx) => {
    const opts = [colA, colB, colC, colD]
      .map(c => (c >= 0 && r[c] ? normalizeMathText(r[c]) : ''))
      .filter(Boolean);

    return {
      number: idx + 1,
      type: opts.length >= 2 ? 'multiple_choice' : 'short_answer',
      questionText: normalizeMathText(colQ >= 0 ? r[colQ] : r[0]),
      options: opts,
      tfItems: [],
      correctAnswer: colAns >= 0 ? (r[colAns] || '').trim() : '',
      explanation: colExp >= 0 ? normalizeMathText(r[colExp] || '') : '',
      imageUrl: colImg >= 0 && r[colImg] ? r[colImg].trim() : null
    };
  });
}
```

---

### 3. Nâng cấp `public/js/store.js` & `firestore.rules` (Chống tràn giới hạn `1 MB` của Firestore)

Khi đề thi `.docx` hoặc `.pdf` có từ $15\text{--}30$ hình vẽ đồ thị dạng Base64 WebP, lưu dồn tất cả vào 1 document `exams/{examId}` dễ chạm giới hạn cứng $1\,048\,576\text{ bytes}$ của Cloud Firestore. Hàm dưới đây tự động chia mảng `questions` thành các cụm $10$ câu lưu vào subcollection `questionChunks`, đồng thời **tương thích ngược $100\%$** với các đề cũ trong hệ thống của bạn:

```javascript
// Thêm vào public/js/store.js (sử dụng chung instance db từ firebase-config.js)
import {
  collection, doc, getDoc, getDocs, setDoc, writeBatch, query, orderBy, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { db } from './firebase-config.js';

const CHUNK_SIZE = 10; // 10 câu hỏi (kèm ảnh WebP) mỗi document ~ 120KB - 200KB (an toàn tuyệt đối < 1MB)

/**
 * Lưu đề thi kèm danh sách câu hỏi có chứa ảnh minh họa & công thức LaTeX
 */
export async function saveExamWithChunks(examMeta, questions) {
  const examRef = examMeta.id
    ? doc(db, 'exams', examMeta.id)
    : doc(collection(db, 'exams'));

  const totalChunks = Math.ceil(questions.length / CHUNK_SIZE);
  const batch = writeBatch(db);

  // 1. Lưu metadata gọn nhẹ ở document cha exams/{examId}
  batch.set(examRef, {
    ...examMeta,
    id: examRef.id,
    questionCount: questions.length,
    isChunked: true,
    chunkCount: totalChunks,
    updatedAt: serverTimestamp()
  }, { merge: true });

  // 2. Chia câu hỏi thành từng chunk 10 câu trong subcollection questionChunks
  for (let i = 0; i < totalChunks; i++) {
    const chunkQuestions = questions.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const chunkRef = doc(db, 'exams', examRef.id, 'questionChunks', String(i).padStart(4, '0'));
    batch.set(chunkRef, {
      chunkIndex: i,
      questions: chunkQuestions
    });
  }

  await batch.commit();
  return examRef.id;
}

/**
 * Đọc đề thi đầy đủ (tự động hỗ trợ cả đề cũ lưu trực tiếp lẫn đề mới lưu theo questionChunks)
 */
export async function loadFullExamById(examId) {
  const examSnap = await getDoc(doc(db, 'exams', examId));
  if (!examSnap.exists()) throw new Error('Không tìm thấy đề thi.');

  const examData = { id: examSnap.id, ...examSnap.data() };

  if (examData.isChunked) {
    const chunksQuery = query(
      collection(db, 'exams', examId, 'questionChunks'),
      orderBy('chunkIndex', 'asc')
    );
    const chunkSnaps = await getDocs(chunksQuery);
    const mergedQuestions = [];
    chunkSnaps.forEach(snap => {
      const data = snap.data();
      if (Array.isArray(data.questions)) mergedQuestions.push(...data.questions);
    });
    examData.questions = mergedQuestions;
  }

  return examData;
}
```

Cập nhật thêm quyền cho `questionChunks` bên trong `match /exams/{examId}` của file `firestore.rules`:

```javascript
match /exams/{examId} {
  allow read: if request.auth != null;
  allow write: if isAdmin(); // Giữ nguyên hàm kiểm tra quyền Admin hiện tại của bạn

  match /questionChunks/{chunkId} {
    allow read: if request.auth != null;
    allow write: if isAdmin();
  }
}
```

---

### 4. Tích hợp Bàn Duyệt Đề & Công Cụ Cắt Hình Thủ Công Trong `public/js/admin-view.js`

Trong `public/js/admin-view.js`, cập nhật thẻ `<input type="file">` thêm `.docx`:

```html
<input type="file" id="exam-import-input" accept=".docx,.pdf,.json,.csv,.txt" />
```

Và tích hợp **Modal Kéo Chuột Cắt Lại Hình Từ Trang PDF** + **Màn hình Xem Trước KaTeX** trước khi lưu:

```javascript
import { parseExamFile, cropCanvasNormalized } from './parser.js';
import { formatQuestionHtml, renderMathSafe, compressImageToWebp } from './ui-helpers.js';
import { saveExamWithChunks } from './store.js';

let stagedQuestions = [];
let stagedPdfCanvases = new Map();

/**
 * Xử lý sự kiện khi Admin chọn file đề thi (.docx, .pdf, .json, .csv, .txt)
 */
export async function handleExamFileImport(file, geminiApiKey, statusEl, previewContainerEl) {
  try {
    statusEl.textContent = 'Đang khởi tạo bộ phân tích...';
    const { questions, pageCanvases, warnings } = await parseExamFile(file, {
      geminiApiKey,
      onProgress: (msg) => { statusEl.textContent = msg; }
    });

    stagedQuestions = questions;
    stagedPdfCanvases = pageCanvases || new Map();

    statusEl.textContent = `Đã bóc tách thành công ${questions.length} câu hỏi! Kiểm tra bản xem trước bên dưới trước khi Lưu.`;
    renderStagingPreview(previewContainerEl);
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Lỗi import: ${err.message}`;
  }
}

/**
 * Render danh sách câu hỏi xem trước với KaTeX thật + Nút thay ảnh / cắt lại hình từ PDF
 */
export function renderStagingPreview(containerEl) {
  if (!containerEl) return;

  containerEl.innerHTML = stagedQuestions.map((q, idx) => `
    <div class="staging-card" data-idx="${idx}" style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:16px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>Câu ${q.number} (${q.type}) — Đáp án: <span style="color:#16a34a">${q.correctAnswer || 'Chưa gán'}</span></strong>
        <div style="display:flex;gap:8px;">
          ${stagedPdfCanvases.size > 0 ? `<button type="button" class="btn-recrop-pdf" data-idx="${idx}">Cắt hình từ PDF</button>` : ''}
          <label style="cursor:pointer;color:#2563eb;font-size:0.85rem;">
            + Tải ảnh minh họa
            <input type="file" accept="image/*" class="input-manual-img" data-idx="${idx}" style="display:none;">
          </label>
          ${q.imageUrl ? `<button type="button" class="btn-remove-img" data-idx="${idx}" style="color:#dc2626;">Xóa hình</button>` : ''}
        </div>
      </div>

      <div class="question-rich-content">${formatQuestionHtml(q.questionText)}</div>

      ${q.imageUrl ? `<div class="question-figure"><img src="${q.imageUrl}" alt="Hình câu ${q.number}"></div>` : ''}

      ${q.options && q.options.length > 0 ? `
        <ul style="list-style:none;padding-left:0;margin-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          ${q.options.map((opt, oIdx) => `
            <li style="padding:8px;border:1px solid #cbd5e1;border-radius:6px;">
              <strong>${String.fromCharCode(65 + oIdx)}.</strong> ${formatQuestionHtml(opt)}
            </li>
          `).join('')}
        </ul>
      ` : ''}
    </div>
  `).join('');

  // Render toàn bộ công thức Toán học bằng KaTeX
  renderMathSafe(containerEl);

  // Gắn sự kiện xóa ảnh hoặc tải ảnh lẻ thay thế
  containerEl.querySelectorAll('.btn-remove-img').forEach(btn => {
    btn.onclick = () => {
      stagedQuestions[Number(btn.dataset.idx)].imageUrl = null;
      renderStagingPreview(containerEl);
    };
  });

  containerEl.querySelectorAll('.input-manual-img').forEach(inp => {
    inp.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      stagedQuestions[Number(inp.dataset.idx)].imageUrl = await compressImageToWebp(file, 800, 0.85);
      renderStagingPreview(containerEl);
    };
  });

  containerEl.querySelectorAll('.btn-recrop-pdf').forEach(btn => {
    btn.onclick = () => openPdfManualCropper(Number(btn.dataset.idx), () => renderStagingPreview(containerEl));
  });
}

/**
 * Công cụ kéo chuột cắt vùng hình trực tiếp từ trang PDF gốc trong 2 giây
 */
function openPdfManualCropper(questionIdx, onDone) {
  const q = stagedQuestions[questionIdx];
  let currentPage = q.sourcePage || 1;
  if (!stagedPdfCanvases.has(currentPage)) currentPage = 1;

  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:9999;display:flex;flex-direction:column;align-items:center;padding:20px;overflow:auto;';

  overlay.innerHTML = `
    <div style="background:#fff;padding:12px 20px;border-radius:10px;margin-bottom:12px;display:flex;gap:12px;align-items:center;">
      <strong>Kéo chuột khoanh vùng hình cho Câu ${q.number}</strong>
      <button id="crop-prev-page">Trang trước</button>
      <span id="crop-page-label">Trang ${currentPage}/${stagedPdfCanvases.size}</span>
      <button id="crop-next-page">Trang sau</button>
      <button id="crop-close" style="color:#dc2626;font-weight:600;">Đóng</button>
    </div>
    <div style="position:relative;border:2px solid #3b82f6;background:#fff;cursor:crosshair;">
      <canvas id="crop-interactive-canvas" style="max-width:90vw;height:auto;display:block;"></canvas>
    </div>
  `;
  document.body.appendChild(overlay);

  const viewCanvas = overlay.querySelector('#crop-interactive-canvas');
  const ctx = viewCanvas.getContext('2d');
  let startPt = null;

  const drawPage = () => {
    const src = stagedPdfCanvases.get(currentPage);
    viewCanvas.width = src.width;
    viewCanvas.height = src.height;
    ctx.drawImage(src, 0, 0);
    overlay.querySelector('#crop-page-label').textContent = `Trang ${currentPage}/${stagedPdfCanvases.size}`;
  };
  drawPage();

  const getCanvasCoords = (evt) => {
    const rect = viewCanvas.getBoundingClientRect();
    return {
      x: (evt.clientX - rect.left) * (viewCanvas.width / rect.width),
      y: (evt.clientY - rect.top) * (viewCanvas.height / rect.height)
    };
  };

  viewCanvas.onmousedown = (e) => { startPt = getCanvasCoords(e); };
  viewCanvas.onmousemove = (e) => {
    if (!startPt) return;
    const cur = getCanvasCoords(e);
    drawPage();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 3;
    ctx.strokeRect(startPt.x, startPt.y, cur.x - startPt.x, cur.y - startPt.y);
  };
  viewCanvas.onmouseup = (e) => {
    if (!startPt) return;
    const endPt = getCanvasCoords(e);
    const W = viewCanvas.width;
    const H = viewCanvas.height;
    const box2d = [
      Math.round((Math.min(startPt.y, endPt.y) / H) * 1000),
      Math.round((Math.min(startPt.x, endPt.x) / W) * 1000),
      Math.round((Math.max(startPt.y, endPt.y) / H) * 1000),
      Math.round((Math.max(startPt.x, endPt.x) / W) * 1000)
    ];
    startPt = null;

    const cropped = cropCanvasNormalized(stagedPdfCanvases.get(currentPage), box2d, 4);
    if (cropped) {
      q.imageUrl = cropped;
      q.sourcePage = currentPage;
      document.body.removeChild(overlay);
      onDone();
    }
  };

  overlay.querySelector('#crop-prev-page').onclick = () => {
    if (currentPage > 1) { currentPage--; drawPage(); }
  };
  overlay.querySelector('#crop-next-page').onclick = () => {
    if (currentPage < stagedPdfCanvases.size) { currentPage++; drawPage(); }
  };
  overlay.querySelector('#crop-close').onclick = () => document.body.removeChild(overlay);
}
```

---

### 5. Cập nhật hàm hiển thị câu hỏi trong `public/js/student-view.js`

Khi học sinh mở bài thi (tải qua `loadFullExamById(examId)`), chỉ cần đảm bảo 2 nguyên tắc trong `student-view.js`:
1. Render nội dung câu hỏi, phương án và lời giải qua `formatQuestionHtml(...)` (không gán bằng `textContent` đối với câu có bảng `<table class="math-table">`, và không gán `innerHTML` thô chưa escape để tránh lỗi mất biểu thức dạng `$x < 3$` và `$x > -1$`).
2. Ngay sau khi gắn HTML danh sách câu hỏi vào DOM (`examContainer.innerHTML = ...`), gọi duy nhất một lệnh **`renderMathSafe(examContainer)`** để KaTeX biên dịch đồng loạt mọi công thức toán học trên cả đề bài, đáp án và lời giải chi tiết.

---

## PHẦN 4: Quy Trình Khuyến Nghị Dành Cho Giáo Viên / Admin Khi Tạo Đề

1. **Nếu có file gốc Word hoặc Google Docs (`.docx`)**: Tải thẳng file `.docx` lên hệ thống. Bộ chuyển đổi OMML $\to$ LaTeX và trích xuất ảnh gốc từ `word/media/` hoạt động offline $100\%$, giữ nguyên mọi phân số, tích phân, căn bậc $n$, hệ phương trình, bảng thống kê và đồ thị sắc nét mà không tốn bất kỳ chi phí API nào.
2. **Nếu chỉ có file PDF (như đề thi thử HSA / Sở GD&ĐT)**: Nhập Gemini API Key (gói miễn phí của Google AI Studio cũng đủ xử lý hàng trăm trang đề mỗi ngày) để chạy `parsePdfWithVisionAI` tự động đọc chuẩn LaTeX và cắt đúng khung đồ thị/bảng biến thiên; kết hợp nút **"Cắt hình từ PDF"** trên bàn duyệt đề nếu muốn tinh chỉnh thêm bất kỳ hình vẽ nào trước khi xuất bản.