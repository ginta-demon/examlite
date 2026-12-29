// Câu hỏi tham chiếu nhau ("Với hình chóp ở Câu 23"): đi thành một cụm khi đảo câu và được đánh lại số.
// Quy tắc nhận diện phải giống hàm _question_blocks trong supabase/migrations/20260109000000_linked_questions.sql.
// Module thuần (không phụ thuộc DOM) để kiểm thử bằng Node.

const MAX_SPAN = 10;
// "Câu 23", "ở câu 3", "Câu 2, 3 và 4", "từ Câu 2 đến Câu 4"
const PHRASE_RE = /(?<![\p{L}\p{N}])(?:Câu|(?:[Ởở]|[Tt]rong|[Cc]ác)\s+câu)\s+\d{1,3}(?!\d)(?:\s*(?:,|và|đến|tới|-|–|—)\s*(?:[Cc]âu\s+)?\d{1,3}(?!\d))*/gu;
const NUMBER_RE = /(,|và|đến|tới|-|–|—)?(\s*(?:[Cc]âu\s+)?)(\d{1,3})/gu;
const RANGE_SEPARATORS = new Set(['đến', 'tới', '-', '–', '—']);

// Các số câu được nhắc tới. Số trong danh sách phải tăng dần và gần nhau, để "Câu 3, 2 điểm M" chỉ tính Câu 3.
function references(text) {
  const found = [];
  for (const phrase of text.matchAll(PHRASE_RE)) {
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

// Câu mang số `number` khi nhìn từ câu `from`: ưu tiên số thứ tự toàn đề cùng loại câu,
// rồi số thứ tự trong phần (đề đánh lại số ở mỗi phần), cuối cùng là số toàn đề khác loại.
function resolve(originals, from, number) {
  const type = originals[from].type;
  const global = originals[number - 1];
  if (global && global.type === type) return number - 1;
  let seen = 0;
  for (let i = 0; i < originals.length; i++) {
    if (originals[i].type === type && ++seen === number) return i;
  }
  return global ? number - 1 : -1;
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
