// Câu hỏi tham chiếu nhau ("Với hình chóp ở Câu 23"): đi thành một cụm khi đảo câu và được đánh lại số.
// Quy tắc nhận diện phải giống hàm _question_blocks trong supabase/migrations/20260109000000_linked_questions.sql.
// Module thuần (không phụ thuộc DOM) để kiểm thử bằng Node.

const MAX_SPAN = 10;
const NUM = '[0-9]{1,3}(?![0-9])';
// Sau "đến", "tới", "-" là số cuối của khoảng (không phải biến như "4x", không phải số thập phân)
const RANGE_END = '\\s*(?:(?:cho|CHO)\\s+)?(?:đến|ĐẾN|tới|-|–|—)\\s*(?:(?:hết|HẾT)\\s+)?(?:(?:[Cc]âu|CÂU)\\s+)?(?:số\\s+)?' + NUM + '(?![\\p{L}]|[.,][0-9])';
// Số viết tiếp sau dấu phẩy hay "và" mà không kèm chữ "câu" chỉ được tính khi theo sau là dấu câu hoặc từ nối,
// để "Câu 3, 4 đường thẳng" hay "Câu 2, 3,36 lít" không biến thành số câu
const LIST_END = '(?=\\s*$|[ \\t\\r]*\\n|\\s*(?:[.,](?![0-9])|[:;?!()\\]–—"”-])|\\s+(?:và|hoặc|đến|tới|cho|để|sau|dưới|trên|này|bên|là|thì|có|dùng|ở|theo|ta|bằng|với|trong|của|như|khi|về|đều|được|đã|sẽ|hãy|VÀ|ĐẾN)(?!\\p{L}))';
const LIST_ITEM = '\\s*(?:,|và|VÀ)\\s*(?:(?:[Cc]âu|CÂU)\\s+(?:số\\s+)?' + NUM + '|(?:số\\s+)?' + NUM + LIST_END + ')';
// "Câu 23", "ở câu 3", "Câu 2, 3 và 4", "các câu hỏi từ 2 đến 4", "kết quả câu 2"
const PHRASE_RE = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:Câu|CÂU|(?:[Ởở]|[Tt]rong|[Cc]ác|[Cc]ủa|[Nn]hư|[Tt]ại|[Tt]ừ|[Cc]ho|[Tt]heo|quả|kiện|lời|[Dd]ùng|dụng|CHO|CÁC|TỪ)\\s+(?:câu|CÂU))' +
  '(?:\\s+(?:hỏi|HỎI|số|SỐ|từ|TỪ))*(?:\\s*:\\s*|\\s+)' + NUM +
  '(?:' + RANGE_END + '|' + LIST_ITEM + ')*', 'gu');
const NUMBER_RE = /(,|và|VÀ|đến|ĐẾN|tới|-|–|—)?(\s*(?:(?:hết|HẾT)\s+)?(?:(?:[Cc]âu|CÂU)\s+)?(?:số\s+)?)([0-9]{1,3})/gu;
const RANGE_SEPARATORS = new Set(['đến', 'ĐẾN', 'tới', '-', '–', '—']);
// "2 điểm", "0,5 điểm", "4 phương án" là số lượng, không phải số câu
const MEASURE_RE = /[0-9]+(?:[.,][0-9]+)?\s*(?:điểm|phương án|lựa chọn|phút|%)/giu;
// "Câu 1)" ở đầu dòng là nhãn ý của câu tự luận
const LABEL_RE = /(^|\n)([ \t]*(?:Câu|CÂU)\s+)([0-9]{1,3})(?=\))/gu;

// Che các số không phải số câu bằng '#', giữ nguyên độ dài để vị trí trong chuỗi không đổi
const mask = (text) => text
  .replace(MEASURE_RE, (m) => '#'.repeat(m.length))
  .replace(LABEL_RE, (m, start, label, digits) => start + label + '#'.repeat(digits.length));

// Các số câu được nhắc tới. Số trong danh sách phải tăng dần và gần nhau.
function references(text) {
  const found = [];
  for (const phrase of mask(text).matchAll(PHRASE_RE)) {
    let previous = null;
    for (const m of phrase[0].matchAll(NUMBER_RE)) {
      const [, separator, gap, digits] = m;
      const number = Number(digits);
      if (previous !== null && !(number > previous && number <= previous + MAX_SPAN)) break;
      const start = phrase.index + m.index + (separator || '').length + gap.length;
      found.push({ start, end: start + digits.length, number, rangeFrom: RANGE_SEPARATORS.has(separator) ? previous : null });
      previous = number;
    }
  }
  return found;
}

// Câu mang số `number` khi nhìn từ câu `from`. Đề có thể đánh số toàn đề hoặc đánh lại ở mỗi phần,
// nên trong hai câu cùng loại có thể mang số đó, chọn câu gần `from` nhất (ưu tiên câu đứng trước).
// Không có câu cùng loại thì hiểu là số toàn đề.
function resolve(originals, from, number) {
  const type = originals[from].type;
  const candidates = [];
  if (originals[number - 1]?.type === type) candidates.push(number - 1);
  let seen = 0;
  for (let i = 0; i < originals.length; i++) {
    if (originals[i].type === type && ++seen === number) {
      candidates.push(i);
      break;
    }
  }
  candidates.sort((a, b) => Math.abs(a - from) - Math.abs(b - from) || (a > from) - (b > from));
  if (candidates.length) return candidates[0];
  return originals[number - 1] ? number - 1 : -1;
}

// Với mỗi câu (theo thứ tự gốc), chỉ số câu đầu tiên của cụm chứa nó. Chỉ nối các câu cùng loại.
export function linkedBlocks(originals) {
  const block = originals.map((_, i) => i);
  const join = (a, b) => {
    const [keep, drop] = [Math.min(block[a], block[b]), Math.max(block[a], block[b])];
    if (keep !== drop) block.forEach((value, i) => { if (value === drop) block[i] = keep; });
  };
  originals.forEach((q, from) => {
    for (const ref of references(String(q.text || '').normalize('NFC'))) {
      for (let n = ref.rangeFrom === null ? ref.number : ref.rangeFrom + 1; n <= ref.number; n++) {
        const target = resolve(originals, from, n);
        if (target >= 0 && originals[target].type === q.type) join(from, target);
      }
    }
  });
  return block;
}

// Mô tả các cụm cho giáo viên kiểm tra, ví dụ "3–5; 40, 42"
export function describeBlocks(originals) {
  const groups = new Map();
  linkedBlocks(originals).forEach((first, i) => {
    if (!groups.has(first)) groups.set(first, []);
    groups.get(first).push(i + 1);
  });
  const ranges = (numbers) => numbers.reduce((runs, n) => {
    const last = runs[runs.length - 1];
    if (last && last[1] === n - 1) last[1] = n;
    else runs.push([n, n]);
    return runs;
  }, []).map(([a, b]) => (a === b ? String(a) : a + '–' + b)).join(', ');
  return [...groups.values()].filter((g) => g.length > 1).map(ranges).join('; ');
}

export function relabelText(text, from, originals, newNumberOf) {
  const source = String(text ?? '').normalize('NFC');
  let out = '';
  let done = 0;
  for (const ref of references(source)) {
    const target = resolve(originals, from, ref.number);
    if (target < 0) continue;
    out += source.slice(done, ref.start) + newNumberOf(target);
    done = ref.end;
  }
  return done ? out + source.slice(done) : String(text ?? '');
}

// Đánh lại số trong đề bài, phương án và mệnh đề của một câu (không sửa đối tượng gốc)
export function relabelFields(fields, from, originals, newNumberOf) {
  const relabel = (text) => relabelText(text, from, originals, newNumberOf);
  const out = { ...fields };
  if (typeof out.text === 'string') out.text = relabel(out.text);
  if (Array.isArray(out.options)) out.options = out.options.map((o) => (typeof o === 'string' ? relabel(o) : o));
  if (Array.isArray(out.subItems)) out.subItems = out.subItems.map((s) => ({ ...s, text: relabel(s.text) }));
  return out;
}

// displayed: câu ({type, body, explanation?}) theo thứ tự hiển thị; originalIndexes[d] là vị trí gốc của câu thứ d.
// Đề không đảo thì trả lại nguyên mảng, không đụng tới chữ.
export function relabelDisplayed(displayed, originalIndexes) {
  if (originalIndexes.every((from, d) => from === d)) return displayed;
  const originals = [];
  const newNumber = [];
  originalIndexes.forEach((from, d) => {
    originals[from] = { type: displayed[d].type, text: displayed[d].body?.text };
    newNumber[from] = d + 1;
  });
  const numberOf = (i) => newNumber[i] ?? i + 1;
  return displayed.map((q, d) => {
    const from = originalIndexes[d];
    const out = { ...q, body: relabelFields(q.body || {}, from, originals, numberOf) };
    if (q.explanation) out.explanation = relabelText(q.explanation, from, originals, numberOf);
    return out;
  });
}
