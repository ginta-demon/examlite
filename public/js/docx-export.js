// Xuất đề ra file Word (.docx) với công thức là công thức Word sửa được (OMML).
// Công thức: KaTeX đổi LaTeX sang MathML, rồi đổi MathML sang OMML ở đây.
// Phần dựng nội dung là module thuần để kiểm thử bằng Node; chỉ downloadDocx() cần trình duyệt.
import { PART_TITLES, ROMAN } from './print-variants.js';

const cp = (n) => String.fromCodePoint(n);
const ARROW_ACCENT = cp(0x20d7);
// Ký hiệu KaTeX đặt phía trên -> dấu phụ tương ứng của Word
const ACCENTS = new Map([
  ['→', ARROW_ACCENT], [ARROW_ACCENT, ARROW_ACCENT],
  ['^', cp(0x302)], [cp(0x2c6), cp(0x302)], ['~', cp(0x303)], [cp(0x2dc), cp(0x303)], ['˙', cp(0x307)],
  [cp(0x2322), cp(0x23dc)], // cung AB
]);
const STRIKES = [['horizontalstrike', 'm:strikeH'], ['updiagonalstrike', 'm:strikeBLTR'], ['downdiagonalstrike', 'm:strikeTLBR']];
const OVERLINES = new Set(['‾', '¯', cp(0x2015), '_']);
const BRACES = new Set(['⏞', '⏟']);
const LIMIT_NAMES = new Set(['lim', 'max', 'min', 'sup', 'inf']);
const LARGE_OPERATORS = new Set(['∫', '∬', '∭', '∮', '∑', '∏', '∐', '⋃', '⋂']);
const SCRIPTED = new Set(['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover']);
const RELATIONS = new Set(['=', '<', '>', '≤', '≥', '≠', '≈', '≡', '⇒', '⇔', '→']);
// Ký tự chỉ có ý nghĩa dàn trang trong MathML (áp dụng hàm, nhân ẩn...)
const INVISIBLE = new RegExp('[' + cp(0x2061) + '-' + cp(0x2064) + cp(0x200b) + ']', 'g');
// Ký tự XML 1.0 không cho phép (lọt vào từ file import) sẽ làm Word báo file hỏng
const XML_ILLEGAL = new RegExp('[' + cp(0) + '-' + cp(8) + cp(11) + cp(12) + cp(14) + '-' + cp(31) + cp(0xfffe) + cp(0xffff) + ']', 'g');

export function xmlEscape(value) {
  return String(value ?? '').replace(XML_ILLEGAL, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: cp(0xa0) };
function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/* ==================== MathML -> OMML ==================== */

// MathML do KaTeX sinh ra là XML đơn giản, không cần bộ đọc XML đầy đủ
function parseXml(source) {
  const root = { tag: 'root', attrs: {}, children: [] };
  const stack = [root];
  for (const token of source.match(/<[^>]*>|[^<]+/g) || []) {
    const top = stack[stack.length - 1];
    if (token[0] !== '<') { top.children.push({ text: decodeEntities(token) }); continue; }
    if (token[1] === '/') { stack.pop(); continue; }
    const selfClosing = token.endsWith('/>');
    const tag = /^<\s*([\w-]+)/.exec(token)?.[1];
    if (!tag) continue;
    const attrs = {};
    for (const m of token.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[m[1]] = decodeEntities(m[2]);
    const node = { tag, attrs, children: [] };
    top.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

const textOf = (node) => (node.text !== undefined ? node.text : node.children.map(textOf).join(''));
const elements = (node) => node.children.filter((c) => c.tag);
const find = (node, tag) => (node.tag === tag ? node : elements(node).map((c) => find(c, tag)).find(Boolean));

const MATH_FONT = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
function mathRun(text, props = '') {
  const clean = text.replace(INVISIBLE, '');
  if (!clean) return '';
  return '<m:r>' + (props ? '<m:rPr>' + props + '</m:rPr>' : '') + MATH_FONT +
    '<m:t xml:space="preserve">' + xmlEscape(clean) + '</m:t></m:r>';
}

const SCRIPTS = [
  ['double-struck', 'double-struck'], ['fraktur', 'fraktur'], ['script', 'script'],
  ['sans-serif', 'sans-serif'], ['monospace', 'monospace'],
];
function identifier(node) {
  const text = textOf(node).replace(INVISIBLE, '');
  const variant = node.attrs.mathvariant || '';
  const script = SCRIPTS.find(([name]) => variant.includes(name));
  if (script) return mathRun(text, '<m:scr m:val="' + script[1] + '"/><m:sty m:val="p"/>');
  if (variant === 'bold-italic') return mathRun(text, '<m:sty m:val="bi"/>');
  if (variant === 'bold') return mathRun(text, '<m:sty m:val="b"/>');
  // Word tự in nghiêng chữ cái; tên hàm (sin, lim) và chữ thường quy phải đứng thẳng
  return mathRun(text, variant === 'normal' || [...text].length > 1 ? '<m:sty m:val="p"/>' : '');
}

const wrap = (tag, inner) => '<' + tag + '>' + inner + '</' + tag + '>';
const arg = (tag, node) => wrap(tag, node ? convert(node) : '');
const val = (tag, value) => '<' + tag + ' m:val="' + xmlEscape(value) + '"/>';

const isFence = (node) => node?.tag === 'mo' && node.attrs.fence === 'true';
function delimited(begin, end, inner) {
  return '<m:d><m:dPr>' + val('m:begChr', begin) + val('m:endChr', end) + '</m:dPr><m:e>' + inner + '</m:e></m:d>';
}

function row(node) {
  const kids = elements(node);
  const first = kids[0], last = kids[kids.length - 1];
  // \left( ... \right) và hệ phương trình: ngoặc co giãn theo nội dung
  if (kids.length > 1 && (isFence(first) || isFence(last))) {
    const open = isFence(first) ? textOf(first) : '';
    const close = isFence(last) ? textOf(last) : '';
    const body = kids.slice(isFence(first) ? 1 : 0, isFence(last) ? -1 : kids.length);
    return delimited(open, close, body.map(convert).join(''));
  }
  return sequence(kids);
}

const isLargeOperator = (node) => node?.tag === 'mo' && LARGE_OPERATORS.has(textOf(node).trim());

// Tích phân, tổng: Word cần biểu thức đứng sau nằm bên trong toán tử, nếu không sẽ hiện ô trống
function sequence(nodes) {
  for (let i = 0; i < nodes.length - 1; i++) {
    const node = nodes[i];
    const scripted = SCRIPTED.has(node.tag);
    const operator = scripted ? elements(node)[0] : node;
    if (!isLargeOperator(operator)) continue;
    const [, first, second] = scripted ? elements(node) : [];
    const low = node.tag === 'msup' || node.tag === 'mover' ? null : first;
    const high = node.tag === 'msup' || node.tag === 'mover' ? first : second;
    const place = node.tag === 'munder' || node.tag === 'mover' || node.tag === 'munderover' ? 'undOvr' : 'subSup';
    // Biểu thức của toán tử dừng trước dấu quan hệ: "∑ ... = 2" thì "= 2" nằm ngoài
    const relation = nodes.findIndex((n, j) => j > i && n.tag === 'mo' && RELATIONS.has(textOf(n).trim()));
    const end = relation < 0 ? nodes.length : relation;
    const operand = sequence(nodes.slice(i + 1, end));
    if (!operand) continue;
    return nodes.slice(0, i).map(convert).join('') +
      '<m:nary><m:naryPr>' + val('m:chr', textOf(operator).trim()) + val('m:limLoc', place) +
      (low ? '' : val('m:subHide', 1)) + (high ? '' : val('m:supHide', 1)) + '</m:naryPr>' +
      wrap('m:sub', low ? convert(low) : '') + wrap('m:sup', high ? convert(high) : '') + wrap('m:e', operand) + '</m:nary>' +
      sequence(nodes.slice(end));
  }
  return nodes.map(convert).join('');
}

function over(base, mark) {
  const symbol = textOf(mark).trim();
  if (ACCENTS.has(symbol)) return '<m:acc><m:accPr>' + val('m:chr', ACCENTS.get(symbol)) + '</m:accPr>' + arg('m:e', base) + '</m:acc>';
  if (OVERLINES.has(symbol)) return '<m:bar><m:barPr>' + val('m:pos', 'top') + '</m:barPr>' + arg('m:e', base) + '</m:bar>';
  if (BRACES.has(symbol)) {
    return '<m:groupChr><m:groupChrPr>' + val('m:chr', symbol) + val('m:pos', 'top') + val('m:vertJc', 'bot') +
      '</m:groupChrPr>' + arg('m:e', base) + '</m:groupChr>';
  }
  return '<m:limUpp>' + arg('m:e', base) + arg('m:lim', mark) + '</m:limUpp>';
}

function under(base, mark) {
  const symbol = textOf(mark).trim();
  if (OVERLINES.has(symbol)) return '<m:bar><m:barPr>' + val('m:pos', 'bot') + '</m:barPr>' + arg('m:e', base) + '</m:bar>';
  if (BRACES.has(symbol)) {
    return '<m:groupChr><m:groupChrPr>' + val('m:chr', symbol) + val('m:pos', 'bot') + val('m:vertJc', 'top') +
      '</m:groupChrPr>' + arg('m:e', base) + '</m:groupChr>';
  }
  return '<m:limLow>' + arg('m:e', base) + arg('m:lim', mark) + '</m:limLow>';
}

const plainText = (text) => mathRun(text.replaceAll(cp(0xa0), ' '), '<m:nor/>');

// \cancel, \boxed. Đường kẻ ngoài của array không có trong công thức Word nên bỏ qua.
function enclose(node) {
  const notation = String(node.attrs.notation || '').split(' ');
  const inner = elements(node).map(convert).join('');
  if (notation.includes('box')) return '<m:borderBox><m:e>' + inner + '</m:e></m:borderBox>';
  const strikes = STRIKES.filter(([name]) => notation.includes(name));
  if (!strikes.length) return inner;
  const hidden = ['m:hideTop', 'm:hideBot', 'm:hideLeft', 'm:hideRight'].map((tag) => val(tag, 1)).join('');
  return '<m:borderBox><m:borderBoxPr>' + hidden + strikes.map(([, tag]) => val(tag, 1)).join('') +
    '</m:borderBoxPr><m:e>' + inner + '</m:e></m:borderBox>';
}

function table(node) {
  const rows = elements(node).filter((r) => r.tag === 'mtr');
  const cells = rows.map((r) => elements(r).filter((c) => c.tag === 'mtd'));
  const align = String(node.attrs.columnalign || '').split(' ');
  // aligned / split: mỗi dòng là một phương trình
  if (align[0] === 'right' && align[1] === 'left') {
    return '<m:eqArr>' + cells.map((c) => wrap('m:e', c.map(convert).join(''))).join('') + '</m:eqArr>';
  }
  const columns = Math.max(1, ...cells.map((c) => c.length));
  const specs = Array.from({ length: columns }, (_, i) =>
    '<m:mc><m:mcPr>' + val('m:count', 1) + val('m:mcJc', align[i] === 'left' || align[i] === 'right' ? align[i] : 'center') + '</m:mcPr></m:mc>').join('');
  return '<m:m><m:mPr><m:mcs>' + specs + '</m:mcs></m:mPr>' +
    cells.map((c) => wrap('m:mr', Array.from({ length: columns }, (_, i) => wrap('m:e', c[i] ? convert(c[i]) : '')).join(''))).join('') + '</m:m>';
}

function convert(node) {
  if (node.text !== undefined) return mathRun(node.text);
  const [a, b, c] = elements(node);
  // \underset, \overset, \mathop: KaTeX bọc cả cấu trúc trong <mi> hoặc <mo>
  if (a && /^(mi|mo|mn|mtext)$/.test(node.tag)) return node.children.map(convert).join('');
  switch (node.tag) {
    case 'annotation': return '';
    case 'mphantom': return '';
    case 'semantics': return a ? convert(a) : '';
    case 'mrow': return row(node);
    case 'mi': return identifier(node);
    case 'mtext': return plainText(textOf(node));
    case 'menclose': return enclose(node);
    case 'mspace': return parseFloat(node.attrs.width) > 0.1 ? mathRun(' ') : '';
    case 'mn':
    case 'mo': return mathRun(textOf(node));
    case 'msup': return '<m:sSup>' + arg('m:e', a) + arg('m:sup', b) + '</m:sSup>';
    case 'msub':
      if (LIMIT_NAMES.has(textOf(a).replace(INVISIBLE, ''))) return under(a, b);
      return '<m:sSub>' + arg('m:e', a) + arg('m:sub', b) + '</m:sSub>';
    case 'msubsup': return '<m:sSubSup>' + arg('m:e', a) + arg('m:sub', b) + arg('m:sup', c) + '</m:sSubSup>';
    case 'mfrac': {
      const noBar = parseFloat(node.attrs.linethickness) === 0;
      return '<m:f>' + (noBar ? '<m:fPr>' + val('m:type', 'noBar') + '</m:fPr>' : '') + arg('m:num', a) + arg('m:den', b) + '</m:f>';
    }
    case 'msqrt': return '<m:rad><m:radPr>' + val('m:degHide', 1) + '</m:radPr><m:deg/><m:e>' + elements(node).map(convert).join('') + '</m:e></m:rad>';
    case 'mroot': return '<m:rad>' + arg('m:deg', b) + arg('m:e', a) + '</m:rad>';
    case 'mover': return over(a, b);
    case 'munder': return under(a, b);
    case 'munderover': return '<m:limUpp><m:e>' + under(a, b) + '</m:e>' + arg('m:lim', c) + '</m:limUpp>';
    case 'mtable': return table(node);
    default: return node.children.map(convert).join('');
  }
}

const isNewline = (node) => node.tag === 'mspace' && node.attrs.linebreak === 'newline';
// Đường kẻ của array (bảng xét dấu...) không có chỗ tương ứng trong công thức Word
const LINES_RE = /(?:columnlines|rowlines)="[^"]*(?:solid|dashed)|notation="(?:left|right|top|bottom)\b/;

// Các dòng cách nhau bằng \\ ở ngoài cùng thành các công thức riêng, ngắt dòng giữa chúng
function mathLines(math) {
  let top = math;
  for (;;) {
    const kids = elements(top).filter((c) => c.tag !== 'annotation');
    if (kids.length !== 1 || !/^(semantics|mrow|mstyle)$/.test(kids[0].tag)) break;
    top = kids[0];
  }
  if (!elements(top).some(isNewline)) return [elements(math).map(convert).join('')];
  const lines = [[]];
  for (const node of elements(top)) {
    if (isNewline(node)) lines.push([]);
    else lines[lines.length - 1].push(node);
  }
  return lines.map((children) => row({ tag: 'mrow', attrs: {}, children }));
}

// KaTeX vẽ "ế" bằng chữ e chồng hai dấu. Thay chữ có dấu bằng ký tự tạm mà KaTeX giữ nguyên
// (âm tiết Hàn), rồi trả lại chữ gốc trong MathML.
const ACCENTED_RE = /[À-ÖØ-öø-ɏḀ-ỹ]/g;
function protectLetters(latex) {
  const letters = [];
  const source = latex.normalize('NFC').replace(ACCENTED_RE, (letter) => {
    let i = letters.indexOf(letter);
    if (i < 0) i = letters.push(letter) - 1;
    return cp(0xac00 + i);
  });
  return { source, restore: (html) => letters.reduce((out, letter, i) => out.replaceAll(cp(0xac00 + i), letter), html) };
}

// Trả về <m:oMath> hoặc null khi công thức không đọc được. notes.simplified: công thức bị lược đường kẻ.
export function latexToOmml(latex, display, katex, notes = {}) {
  try {
    const { source, restore } = protectLetters(String(latex));
    const html = restore(katex.renderToString(source, { output: 'mathml', displayMode: display, throwOnError: true, strict: 'ignore' }));
    const math = find(parseXml(html), 'math');
    const lines = (math ? mathLines(math) : []).filter(Boolean);
    if (!lines.length) return null;
    notes.simplified = LINES_RE.test(html.replace(/<annotation[\s\S]*?<\/annotation>/, ''));
    return lines.map((line) => '<m:oMath>' + line + '</m:oMath>').join(BREAK);
  } catch (err) {
    return null;
  }
}

/* ==================== Văn bản đề -> đoạn Word ==================== */

const PAGE_WIDTH_TWIPS = 9638; // A4 trừ lề 2 cm mỗi bên
const MAX_IMAGE_EMU = 4320000; // 12 cm
const EMU_PER_PIXEL = 9525;
const MATH_RE = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$]+?\$)/;
const TABLE_RE = /(<table\s+class=["']math-table["']>[\s\S]*?<\/table>)/i;

function textRun(text, { bold = false, italic = false, vertical = '' } = {}) {
  if (!text) return '';
  const props = (bold ? '<w:b/>' : '') + (italic ? '<w:i/>' : '') + (vertical ? '<w:vertAlign w:val="' + vertical + '"/>' : '');
  return '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + text.split('\t')
    .map((part) => '<w:t xml:space="preserve">' + xmlEscape(part) + '</w:t>').join('<w:tab/>') + '</w:r>';
}
const BREAK = '<w:r><w:br/></w:r>';

function paragraph(content, { align = '', before = 0, after = 60, keepNext = false, pageBreak = false, tab = 0 } = {}) {
  const props = (keepNext ? '<w:keepNext/>' : '') + (pageBreak ? '<w:pageBreakBefore/>' : '') +
    (tab ? '<w:tabs><w:tab w:val="right" w:pos="' + tab + '"/></w:tabs>' : '') +
    '<w:spacing w:before="' + before + '" w:after="' + after + '"/>' + (align ? '<w:jc w:val="' + align + '"/>' : '');
  return '<w:p><w:pPr>' + props + '</w:pPr>' + content + '</w:p>';
}

function createContext(katex, images) {
  const media = new Map(); // src -> { id, name, base64 }
  // Đếm theo công thức và hình khác nhau, không nhân theo số mã đề
  const failed = new Set();
  const simplified = new Set();
  const missing = new Set();
  let drawingId = 0;

  function image(src, maxEmu = MAX_IMAGE_EMU) {
    const info = images.get(src);
    if (!info) {
      missing.add(src);
      return textRun('[Hình không nhúng được]', { italic: true });
    }
    if (!media.has(src)) media.set(src, { id: 'rImg' + (media.size + 1), name: 'image' + (media.size + 1) + '.png', base64: info.base64 });
    const item = media.get(src);
    let cx = Math.round(info.width * EMU_PER_PIXEL), cy = Math.round(info.height * EMU_PER_PIXEL);
    // Ảnh dọc cũng phải vừa một trang: cao tối đa bằng 5/6 bề rộng tối đa
    const scale = Math.min(1, maxEmu / cx, (maxEmu * 5 / 6) / cy);
    cx = Math.round(cx * scale);
    cy = Math.round(cy * scale);
    const id = ++drawingId;
    return '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
      '<wp:docPr id="' + id + '" name="Hinh ' + id + '"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + item.name + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + item.id + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  }

  function formula(source) {
    const display = source.startsWith('$$') || source.startsWith('\\[');
    const inner = source.slice(source.startsWith('$$') || source[0] === '\\' ? 2 : 1, source.startsWith('$$') || source[0] === '\\' ? -2 : -1);
    const notes = {};
    const omml = latexToOmml(inner, display, katex, notes);
    if (!omml) {
      failed.add(source);
      return textRun(source);
    }
    if (notes.simplified) simplified.add(source);
    return display ? BREAK + omml + BREAK : omml;
  }

  // Chữ thường có công thức, **in đậm** và xuống dòng (giống formatRichQuestionHtml)
  function rich(text, style = {}) {
    return String(text ?? '').split(MATH_RE).map((part, i) => {
      if (i % 2) return formula(part);
      return part.split(/\*\*([^*\n$]+?)\*\*/).map((piece, j) =>
        piece.split('\n').map((line) => textRun(line, j % 2 ? { ...style, bold: true } : style)).join(BREAK)).join('');
    }).join('');
  }

  // Nội dung một ô bảng: chỉ các thẻ mà sanitizeMathTable cho phép
  function cellContent(html, header) {
    const style = { bold: header, italic: false, vertical: '' };
    let out = '';
    // Công thức có thể chứa dấu < và >, nên tách công thức ra trước khi đọc thẻ
    html.split(MATH_RE).forEach((chunk, i) => {
      if (i % 2) { out += formula(decodeEntities(chunk)); return; }
      for (const token of chunk.split(/(<\/?(?:strong|em|b|i|sub|sup|br|img)\b[^<>]*>)/i)) {
        const tag = /^<(\/?)(strong|em|b|i|sub|sup|br|img)\b([^<>]*)>$/i.exec(token);
        if (!tag) { out += textRun(decodeEntities(token.replace(/\s+/g, ' ')), style); continue; }
        const [, closing, name, attrs] = tag;
        const key = name.toLowerCase();
        if (key === 'br') out += BREAK;
        else if (key === 'img') {
          const src = /\ssrc\s*=\s*(["'])([^"']+)\1/i.exec(attrs);
          if (src) out += image(src[2], 2160000);
        } else if (key === 'b' || key === 'strong') style.bold = header || !closing;
        else if (key === 'i' || key === 'em') style.italic = !closing;
        else style.vertical = closing ? '' : key === 'sub' ? 'subscript' : 'superscript';
      }
    });
    return out;
  }

  function dataTable(html) {
    const grid = []; // grid[r][c] = { content, span, merge }
    const rows = html.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    if (!rows.length) return ''; // Word không mở được bảng không có hàng
    rows.forEach((tr, r) => {
      grid[r] = grid[r] || [];
      let c = 0;
      for (const m of tr.matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
        while (grid[r][c]) c++;
        const span = Math.min(20, Number(/colspan\s*=\s*["']?(\d+)/i.exec(m[2])?.[1]) || 1);
        const down = Math.min(rows.length - r, Number(/rowspan\s*=\s*["']?(\d+)/i.exec(m[2])?.[1]) || 1);
        const content = cellContent(m[3].trim(), m[1].toLowerCase() === 'th');
        for (let dr = 0; dr < down; dr++) {
          grid[r + dr] = grid[r + dr] || [];
          grid[r + dr][c] = { content: dr ? '' : content, span, merge: down > 1 ? (dr ? 'continue' : 'restart') : '' };
          for (let dc = 1; dc < span; dc++) grid[r + dr][c + dc] = { covered: true };
        }
        c += span;
      }
    });
    const columns = Math.max(1, ...grid.map((r) => r.length));
    return wordTable(grid.map((r) => Array.from({ length: columns }, (_, c) => r[c] || { content: '', span: 1 })), columns, true);
  }

  // Bảng Word: borders = false dùng để xếp các phương án A-D thành cột
  function wordTable(grid, columns, borders) {
    const width = Math.floor(PAGE_WIDTH_TWIPS / columns);
    const line = borders ? 'w:val="single" w:sz="4" w:space="0" w:color="999999"' : 'w:val="nil"';
    const sides = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => '<w:' + s + ' ' + line + '/>').join('');
    const body = grid.map((cells) => '<w:tr>' + cells.filter((cell) => !cell.covered).map((cell) => {
      const span = cell.span > 1 ? '<w:gridSpan w:val="' + cell.span + '"/>' : '';
      const merge = cell.merge === 'restart' ? '<w:vMerge w:val="restart"/>' : cell.merge === 'continue' ? '<w:vMerge/>' : '';
      return '<w:tc><w:tcPr><w:tcW w:w="' + width * (cell.span || 1) + '" w:type="dxa"/>' + span + merge + '</w:tcPr>' +
        paragraph(cell.content, { align: borders ? 'center' : '', after: borders ? 0 : 40 }) + '</w:tc>';
    }).join('') + '</w:tr>').join('');
    return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' + sides + '</w:tblBorders></w:tblPr><w:tblGrid>' +
      ('<w:gridCol w:w="' + width + '"/>').repeat(columns) + '</w:tblGrid>' + body + '</w:tbl>';
  }

  // Một khối nội dung: các đoạn chữ xen bảng số liệu. prefix đứng đầu đoạn chữ đầu tiên.
  function block(text, prefix = '', options = {}) {
    let lead = prefix;
    let out = '';
    String(text ?? '').split(TABLE_RE).forEach((part, i) => {
      if (i % 2) {
        if (lead) { out += paragraph(lead, options); lead = ''; }
        out += dataTable(part);
        return;
      }
      const clean = part.replace(/^\n+|\n+$/g, '');
      if (!clean && !lead) return;
      out += paragraph(lead + rich(clean), options);
      lead = '';
    });
    return out;
  }

  const stats = () => ({ failedFormulas: failed.size, simplifiedFormulas: simplified.size, missingImages: missing.size });
  return { media, stats, image, rich, block, wordTable };
}

// Độ dài ước lượng khi hiển thị, để chọn số phương án trên một dòng
const visualLength = (text) => String(text).replace(/\\[a-zA-Z]+/g, 'x').replace(/[{}$^_\\]/g, '').length;

function questionXml(ctx, q, number) {
  const label = textRun('Câu ' + number + '. ', { bold: true });
  let out = ctx.block(q.text, label, { before: 120, keepNext: true });
  if (q.imageUrl) out += paragraph(ctx.image(q.imageUrl), { align: 'center' });
  if (q.type === 'multiple_choice' && q.options.some((o) => TABLE_RE.test(o))) {
    // Phương án có bảng số liệu: mỗi phương án một khối, không xếp cột
    q.options.forEach((o, i) => { out += ctx.block(o, textRun('ABCD'[i] + '. ', { bold: true })); });
  } else if (q.type === 'multiple_choice') {
    const longest = Math.max(...q.options.map(visualLength));
    const hasBlock = q.options.some((o) => /<table|\n|\$\$/.test(o));
    const perRow = hasBlock || longest > 34 ? 1 : longest > 14 ? 2 : 4;
    const cells = q.options.map((o, i) => ({ content: textRun('ABCD'[i] + '. ', { bold: true }) + ctx.rich(o), span: 1 }));
    const grid = [];
    for (let i = 0; i < cells.length; i += perRow) grid.push(cells.slice(i, i + perRow));
    out += ctx.wordTable(grid, perRow, false);
  } else if (q.type === 'true_false') {
    for (const s of q.subItems) {
      const key = textRun(s.key + ') ', { bold: true });
      const boxes = textRun('\tĐ ☐   S ☐');
      out += TABLE_RE.test(s.text)
        ? ctx.block(s.text, key) + paragraph(boxes, { tab: PAGE_WIDTH_TWIPS })
        : paragraph(key + ctx.rich(s.text) + boxes, { tab: PAGE_WIDTH_TWIPS });
    }
  } else if (q.type === 'short_answer') {
    out += paragraph(textRun('Đáp số: ..............................'));
  } else {
    out += paragraph('') + paragraph('') + paragraph('') + paragraph('');
  }
  return out;
}

function variantXml(ctx, variant, meta, partIndex, first) {
  let out = paragraph(textRun(meta.title, { bold: true }), { align: 'center', pageBreak: !first }) +
    paragraph(textRun('Thời gian: ' + Number(meta.durationMinutes) + ' phút · ') + textRun('Mã đề ' + variant.code, { bold: true }), { align: 'center' }) +
    paragraph(textRun('Họ và tên: ................................................ Lớp: ....................'), { align: 'center', after: 160 });
  let lastType = null;
  variant.questions.forEach((q, i) => {
    if (q.type !== lastType) {
      lastType = q.type;
      out += paragraph(textRun('PHẦN ' + ROMAN[partIndex.get(q.type)] + '. ' + (PART_TITLES[q.type] || ''), { bold: true }), { before: 160, keepNext: true });
    }
    out += questionXml(ctx, q, i + 1);
  });
  return out;
}

function answerKeyXml(ctx, variants, title) {
  const cell = (content) => ({ content, span: 1 });
  const grid = [[cell(textRun('Câu', { bold: true }))].concat(variants.map((v) => cell(textRun('Mã ' + v.code, { bold: true }))))];
  variants[0].questions.forEach((_, i) => {
    grid.push([cell(textRun(String(i + 1)))].concat(variants.map((v) => {
      const q = v.questions[i];
      return cell(q.type === 'essay' ? textRun('Tự luận') : ctx.rich(q.answer));
    })));
  });
  return paragraph(textRun('Đáp án: ' + title, { bold: true }), { align: 'center', pageBreak: true }) +
    ctx.wordTable(grid, variants.length + 1, true) + paragraph('');
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

const STYLES = XML_HEAD + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/>' +
  '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="vi-VN"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>';

// images: Map src -> { base64 (PNG), width, height }
export function buildDocxFiles(variants, meta, { includeKey = true, katex, images = new Map() }) {
  const ctx = createContext(katex, images);
  const partIndex = new Map();
  for (const q of variants[0].questions) if (!partIndex.has(q.type)) partIndex.set(q.type, partIndex.size);
  let body = variants.map((v, i) => variantXml(ctx, v, meta, partIndex, i === 0)).join('');
  if (includeKey) body += answerKeyXml(ctx, variants, meta.title);
  // Word gộp hai bảng đứng sát nhau, và ô bảng phải kết thúc bằng một đoạn
  body = body.replace(/<\/w:tbl>(?=<w:tbl>|<\/w:tc>|$)/g, '</w:tbl><w:p/>');

  const media = [...ctx.media.values()];
  const files = {
    '[Content_Types].xml': XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    '_rels/.rels': XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="' + REL_NS + 'officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rStyles" Type="' + REL_NS + 'styles" Target="styles.xml"/>' +
      media.map((m) => '<Relationship Id="' + m.id + '" Type="' + REL_NS + 'image" Target="media/' + m.name + '"/>').join('') + '</Relationships>',
    'word/styles.xml': STYLES,
    'word/document.xml': XML_HEAD + '<w:document ' + NS + '><w:body>' + body +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  };
  for (const m of media) files['word/media/' + m.name] = { base64: m.base64 };
  return { files, ...ctx.stats() };
}
