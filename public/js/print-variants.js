// Trộn đề để in: tạo nhiều mã đề từ cùng một đề, kèm đáp án của từng mã.
// Module thuần (không phụ thuộc DOM) để kiểm thử bằng Node.
import { linkedBlocks, relabelFields } from './question-refs.js';

const LETTERS = ['A', 'B', 'C', 'D'];
export const MAX_VARIANTS = 8;

// Tên các phần của đề, dùng chung cho bản in và file Word
export const PART_TITLES = {
  multiple_choice: 'Trắc nghiệm nhiều phương án lựa chọn',
  true_false: 'Trắc nghiệm đúng sai',
  short_answer: 'Trả lời ngắn',
  essay: 'Tự luận',
};
export const ROMAN = ['I', 'II', 'III', 'IV'];

// Bộ sinh số giả ngẫu nhiên mulberry32: cùng seed cho cùng kết quả, nên in lại ra đúng đề cũ.
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled(items, rnd) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function prepare(q, rnd, shuffleOptions) {
  const type = q.type || 'multiple_choice';
  const base = { type, text: q.text || q.questionText || '', imageUrl: q.imageUrl || '', points: Number(q.points) || 1 };
  if (type === 'multiple_choice') {
    let options = LETTERS.map((_, i) => String(q.options?.[i] ?? ''));
    let correct = LETTERS.indexOf(String(q.correctAnswer || '').trim().toUpperCase());
    if (shuffleOptions && options.every((o) => o.trim())) {
      const order = shuffled([0, 1, 2, 3], rnd);
      options = order.map((i) => options[i]);
      correct = order.indexOf(correct);
    }
    return { ...base, options, answer: LETTERS[correct] || '' };
  }
  if (type === 'true_false') {
    const subItems = (q.subItems || []).map((s) => ({ key: s.key, text: s.text || '' }));
    return { ...base, subItems, answer: (q.subItems || []).map((s) => s.key + (s.correct ? ' Đ' : ' S')).join(', ') };
  }
  if (type === 'short_answer') {
    return { ...base, answer: String(q.correctAnswer || '').split('|').map((s) => s.trim()).filter(Boolean).join(' hoặc ') };
  }
  return { ...base, answer: '' };
}

// Câu chỉ được đảo trong cùng một loại, nên thứ tự các phần của đề được giữ nguyên.
// Các câu tham chiếu nhau đi thành một cụm. Trả về vị trí gốc của các câu theo thứ tự mới.
function orderQuestions(originals, rnd) {
  const block = linkedBlocks(originals);
  const parts = new Map();
  originals.forEach((q, i) => {
    if (!parts.has(q.type)) parts.set(q.type, new Map());
    const blocks = parts.get(q.type);
    if (!blocks.has(block[i])) blocks.set(block[i], []);
    blocks.get(block[i]).push(i);
  });
  return [...parts.values()].flatMap((blocks) => shuffled([...blocks.values()], rnd).flat());
}

export function buildVariants(questions, { count = 1, shuffleQuestions = true, shuffleOptions = true, seed = 1 } = {}) {
  const n = Math.min(MAX_VARIANTS, Math.max(1, Math.trunc(Number(count)) || 1));
  return Array.from({ length: n }, (_, v) => {
    const rnd = seededRandom((Number(seed) || 1) * 1009 + v);
    const originals = questions.map((q) => ({ type: q.type || 'multiple_choice', text: q.text || q.questionText || '' }));
    const order = shuffleQuestions ? orderQuestions(originals, rnd) : originals.map((_, i) => i);
    const moved = order.some((from, d) => from !== d);
    const newNumber = [];
    order.forEach((from, d) => { newNumber[from] = d + 1; });
    return {
      code: String(101 + v),
      questions: order.map((from) => {
        const q = prepare(questions[from], rnd, shuffleOptions);
        return moved ? relabelFields(q, from, originals, (i) => newNumber[i]) : q;
      }),
    };
  });
}
