// Kiểm thử các module thuần của frontend, không cần Supabase hay trình duyệt.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Repo không khai báo "type": "module" nên nạp module qua data URL; import tương đối được thay đệ quy.
async function dataUrl(name) {
  let code = await readFile(new URL('../public/js/' + name, import.meta.url), 'utf8');
  for (const [line, dep] of [...code.matchAll(/from '\.\/([\w-]+\.js)'/g)].map((m) => [m[0], m[1]])) {
    const url = await dataUrl(dep);
    code = code.replace(line, () => 'from "' + url + '"');
  }
  return 'data:text/javascript,' + encodeURIComponent(code);
}
const load = async (name) => import(await dataUrl(name));

const { formatRichQuestionHtml, formatAnswerHtml, csvCell } = await load('ui-helpers.js');
const { buildVariants } = await load('print-variants.js');
const { summarizeScores, classNamesOf } = await load('score-stats.js');

const ALLOWED_TAG = /^<(\/?(table|thead|tbody|tr|th|td|strong|em|b|i|sub|sup)|table class="math-table"|(td|th)( (colspan|rowspan)="\d{1,2}")+|br|img src="(data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+|https?:\/\/[^"'<>\s]+)" alt="")>$/;
const assertSafe = (html) => {
  for (const tag of html.match(/<[^>]*>/g) || []) assert.match(tag, ALLOWED_TAG, 'thẻ không được phép: ' + tag);
};

test('bảng: thẻ và thuộc tính nguy hiểm không bao giờ thành HTML', () => {
  const attacks = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '<td onclick="alert(1)" style="x">a</td>',
    '<img src="javascript:alert(1)">',
    '<img src="data:image/png;base64,AAAA" onerror="alert(1)">',
    '<svg/onload=alert(1)>',
    '<iframe src="https://example.com"></iframe>',
    '<a href="javascript:alert(1)">x</a>',
    '<img src="https://x/a.png"onerror=alert(1)>',
    '<<img src=x onerror=alert(1)>>',
  ];
  for (const attack of attacks) {
    assertSafe(formatRichQuestionHtml('<table class="math-table"><tr><td>' + attack + '</td></tr></table>'));
    assertSafe(formatRichQuestionHtml(attack));
  }
});

test('bảng hợp lệ được giữ, $$ và entity không bị hỏng', () => {
  const html = formatRichQuestionHtml('<table class="math-table"><tr><td colspan="2">$$x^2$$ &lt; 1 và a < b</td></tr></table>');
  assert.match(html, /<table class="math-table"><tr><td colspan="2">\$\$x\^2\$\$ &lt; 1 và a &lt; b<\/td>/);
});

test('câu trả lời của học sinh chỉ là văn bản, kể cả bảng, ảnh và giá trị lạ', () => {
  const html = formatAnswerHtml('<table class="math-table"><tr><td><img src="https://x/a.png"></td></tr></table>\n$x<1$');
  assert.deepEqual(html.match(/<[^>]*>/g), ['<br>']);
  assert.equal(formatAnswerHtml({ toString: 1 }), '{&quot;toString&quot;:1}');
  assert.equal(formatAnswerHtml(null), '');
});

test('csvCell chặn công thức và nhân đôi dấu nháy', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('@a'), '"\'@a"');
  assert.equal(csvCell(-1), '"-1"');
  assert.equal(csvCell('Lan'), '"Lan"');
});

const QUESTIONS = [
  { type: 'multiple_choice', text: 'M1', options: ['a1', 'b1', 'c1', 'd1'], correctAnswer: 'B' },
  { type: 'multiple_choice', text: 'M2', options: ['a2', 'b2', 'c2', 'd2'], correctAnswer: 'D' },
  { type: 'multiple_choice', text: 'M3', options: ['a3', 'b3', 'c3', 'd3'], correctAnswer: 'A' },
  { type: 'true_false', text: 'T1', subItems: [{ key: 'a', text: 'x', correct: true }, { key: 'b', text: 'y', correct: false }] },
  { type: 'short_answer', text: 'S1', correctAnswer: '2|2,0' },
];
const CORRECT = { M1: 'b1', M2: 'd2', M3: 'a3' };

test('trộn đề: đáp án luôn khớp phương án sau khi đảo, giữ thứ tự các phần', () => {
  const variants = buildVariants(QUESTIONS, { count: 8, seed: 7 });
  assert.deepEqual(variants.map((v) => v.code), ['101', '102', '103', '104', '105', '106', '107', '108']);
  for (const v of variants) {
    assert.deepEqual(v.questions.map((q) => q.type), QUESTIONS.map((q) => q.type));
    for (const q of v.questions.filter((x) => x.type === 'multiple_choice')) {
      assert.equal(q.options['ABCD'.indexOf(q.answer)], CORRECT[q.text]);
    }
    assert.equal(v.questions[3].answer, 'a Đ, b S');
    assert.equal(v.questions[4].answer, '2 hoặc 2,0');
  }
  assert.ok(new Set(variants.map((v) => JSON.stringify(v.questions))).size > 1, 'các mã đề phải khác nhau');
  assert.deepEqual(buildVariants(QUESTIONS, { count: 8, seed: 7 }), variants);
});

test('trộn đề: tắt trộn thì giữ nguyên, số mã đề bị chặn trong 1..8', () => {
  const [v] = buildVariants(QUESTIONS, { count: 0, shuffleQuestions: false, shuffleOptions: false });
  assert.deepEqual(v.questions.map((q) => q.text), ['M1', 'M2', 'M3', 'T1', 'S1']);
  assert.equal(v.questions[0].answer, 'B');
  assert.equal(buildVariants(QUESTIONS, { count: 99 }).length, 8);
});

const attempt = (student, cls, score, max = 20) => ({
  student_id: student, student_name: student, submitted_at: '2026-01-01', score, max_score: max,
  exam_assignments: { classes: { name: cls } },
});

test('phổ điểm: lấy lượt tốt nhất, quy thang 10, đồng hạng, lọc lớp', () => {
  const attempts = [
    attempt('an', '12A', 10), attempt('an', '12A', 18), attempt('binh', '12A', 18),
    attempt('chi', '12B', 20), attempt('dung', '12B', 8),
    { ...attempt('em', '12A', 20), submitted_at: null },
    attempt('giang', '12A', 0, 0),
  ];
  const all = summarizeScores(attempts);
  assert.equal(all.count, 4);
  assert.deepEqual(all.ranking.map((r) => [r.name, r.score10, r.rank]), [['chi', 10, 1], ['an', 9, 2], ['binh', 9, 2], ['dung', 4, 4]]);
  assert.equal(all.median, 9);
  assert.equal(all.passRate, 75);
  assert.equal(all.histogram[9], 3);
  assert.equal(all.histogram[4], 1);
  assert.equal(summarizeScores(attempts, { className: '12B' }).count, 2);
  assert.deepEqual(classNamesOf(attempts), ['12A', '12B']);
  assert.equal(summarizeScores([]).mean, null);
  // Hai học sinh dùng chung một máy (cùng phiên ẩn danh) vẫn là hai dòng
  const shared = summarizeScores([attempt('pc1', '12A', 18), { ...attempt('pc1', '12A', 8), student_name: 'Bình' }]);
  assert.deepEqual(shared.ranking.map((r) => [r.name, r.score10]), [['pc1', 9], ['Bình', 4]]);
});

const { linkedBlocks, relabelText, relabelDisplayed, describeBlocks } = await load('question-refs.js');
const { REF_CASES } = await import('./ref-cases.mjs');
const mcq = (text) => ({ type: 'multiple_choice', text });
const saq = (text) => ({ type: 'short_answer', text });

test('câu tham chiếu nhau thành một cụm (mẫu "ở Câu 23" trong đề thật)', () => {
  const qs = [mcq('Câu mở đầu'), mcq('Khác'), mcq('Cho hình chóp $S.ABCD$.'),
    mcq('Với hình chóp $S.ABCD$ ở Câu 3, thể tích khối chóp'), mcq('Với hình chóp ở câu 3, khoảng cách'), mcq('Khác nữa')];
  assert.deepEqual(linkedBlocks(qs), [0, 1, 2, 2, 2, 5]);
});

test('danh sách và khoảng "Câu 2 đến Câu 4" nối cả câu ở giữa', () => {
  assert.deepEqual(linkedBlocks([mcq('a'), mcq('Dùng dữ kiện này cho Câu 3 và 4.'), mcq('c'), mcq('d')]), [0, 1, 1, 1]);
  assert.deepEqual(linkedBlocks([mcq('Đọc đoạn sau rồi trả lời từ Câu 2 đến Câu 4'), mcq('b'), mcq('c'), mcq('d'), mcq('e')]), [0, 0, 0, 0, 4]);
  assert.deepEqual(linkedBlocks([mcq('Trả lời các câu 2-3'), mcq('b'), mcq('c')]), [0, 0, 0]);
});

test('không nhận nhầm số trong đề bài thường', () => {
  const qs = [mcq('a'), mcq('Mỗi câu 1 điểm, đúng câu 1 được thưởng'), mcq('Câu lạc bộ có 1 người'),
    mcq('Xét 1 điểm trong câu chuyện'), mcq('Ở Câu 99 không tồn tại')];
  assert.deepEqual(linkedBlocks(qs), [0, 1, 2, 3, 4]);
  // "Câu 3, 2 điểm": số 2 đứng sau dấu phẩy không phải câu tham chiếu
  assert.deepEqual(linkedBlocks([mcq('a'), mcq('b'), mcq('c'), mcq('Ở Câu 3, 2 điểm M, N')]), [0, 1, 2, 2]);
});

test('các cách viết tham chiếu và các con số không phải số câu', () => {
  for (const c of REF_CASES) {
    assert.deepEqual(linkedBlocks(c.qs.map(([type, text]) => ({ type, text }))), c.expected, c.name);
  }
});

test('con số không phải số câu thì giữ nguyên khi đánh lại số', () => {
  const qs = Array.from({ length: 30 }, () => mcq('a'));
  const plusTwenty = (i) => i + 21;
  for (const [before, after] of [
    ['ở Câu 3, 4 điểm S, A, B, C', 'ở Câu 23, 4 điểm S, A, B, C'],
    ['các câu 2 điểm và các câu 1 điểm', 'các câu 2 điểm và các câu 1 điểm'],
    ['Trong các câu 0,5 điểm', 'Trong các câu 0,5 điểm'],
    ['Câu 1) Tính.\nCâu 2) Vẽ.', 'Câu 1) Tính.\nCâu 2) Vẽ.'],
    ['(xem Câu 2)', '(xem Câu 22)'],
    ['các câu từ 2 đến 4.', 'các câu từ 22 đến 24.'],
    ['các câu từ 2 đến 4 ở bên dưới', 'các câu từ 22 đến 24 ở bên dưới'],
    ['các câu 2-4 (SGK)', 'các câu 22-24 (SGK)'],
    ['từ câu số 2 đến câu số 4', 'từ câu số 22 đến câu số 24'],
    ['ở câu 2, 3,36 lít khí', 'ở câu 22, 3,36 lít khí'],
    ['ở câu 2, 4.48 lít', 'ở câu 22, 4.48 lít'],
    ['ở câu 2 và 3.5 lít', 'ở câu 22 và 3.5 lít'],
    ['Trả lời câu 2 và 3 ở trên.', 'Trả lời câu 22 và 23 ở trên.'],
    ['kết quả câu 2 và 3 ta được', 'kết quả câu 22 và 23 ta được'],
    ['các câu 2, 3, 4 theo đoạn', 'các câu 22, 23, 24 theo đoạn'],
    ['từ câu 2 đến hết câu 4', 'từ câu 22 đến hết câu 24'],
    ['từ câu 2 cho đến câu 4', 'từ câu 22 cho đến câu 24'],
  ]) assert.equal(relabelText(before, 9, qs, plusTwenty), after);
});

test('mô tả các cụm cho giáo viên', () => {
  const qs = [mcq('a'), mcq('b'), mcq('c'), mcq('Ở Câu 3'), mcq('Ở Câu 3'), mcq('f'), mcq('Ở Câu 1')];
  assert.equal(describeBlocks(qs), '1, 7; 3–5');
  assert.equal(describeBlocks([mcq('a'), mcq('b')]), '');
});

test('đề đánh số lại theo từng phần và chữ có dấu dạng tổ hợp', () => {
  const qs = [mcq('a'), mcq('b'), saq('c'), saq('d'), saq('Dùng kết quả ở Câu 1.'.normalize('NFD'))];
  assert.deepEqual(linkedBlocks(qs), [0, 1, 2, 3, 2]);
});

test('đánh lại số tham chiếu theo số câu mới', () => {
  const qs = [mcq('a'), mcq('b'), mcq('c'), mcq('d'), mcq('e')];
  const newNumber = (i) => [3, 4, 5, 1, 2][i];
  assert.equal(relabelText('Ở Câu 2, xem thêm Câu 4 và 5; Câu 99; 2 điểm', 0, qs, newNumber), 'Ở Câu 4, xem thêm Câu 1 và 2; Câu 99; 2 điểm');
});

test('đề đã đảo: sửa cả lời giải; đề giữ nguyên thứ tự thì không đụng tới chữ', () => {
  const item = (text, extra = {}) => ({ type: 'multiple_choice', body: { text, options: ['Như Câu 1', 'x', 'y', 'z'] }, ...extra });
  const [first, second] = [item('Cho hình.'), item('Ở Câu 1, tính', { explanation: 'Theo Câu 1 ta có' })];
  const same = [first, second];
  assert.equal(relabelDisplayed(same, [0, 1]), same);
  // Hiển thị: một câu khác đứng đầu, rồi tới cụm
  const other = item('Khác');
  const shown = relabelDisplayed([other, first, second], [2, 0, 1]);
  assert.equal(shown[2].body.text, 'Ở Câu 2, tính');
  assert.equal(shown[2].explanation, 'Theo Câu 2 ta có');
  assert.equal(shown[2].body.options[0], 'Như Câu 2');
  assert.equal(second.body.text, 'Ở Câu 1, tính', 'không sửa dữ liệu gốc');
});

test('trộn đề in: cụm câu đi liền nhau và số tham chiếu trỏ đúng câu', () => {
  const m = (text) => ({ type: 'multiple_choice', text, options: ['a', 'b', 'c', 'd'], correctAnswer: 'A' });
  const paper = [m('M1'), m('M2'), m('HINH'), m('Ở Câu 3, V = ?'), m('Ở Câu 3, d = ?'), m('M6'), m('M7'), m('M8')];
  const variants = buildVariants(paper, { count: 8, seed: 5 });
  const starts = new Set();
  for (const v of variants) {
    const texts = v.questions.map((q) => q.text);
    const at = texts.indexOf('HINH');
    starts.add(at);
    assert.deepEqual(texts.slice(at + 1, at + 3), ['Ở Câu ' + (at + 1) + ', V = ?', 'Ở Câu ' + (at + 1) + ', d = ?']);
  }
  assert.ok(starts.size > 1, 'cả cụm vẫn được đảo vị trí');
  const [plain] = buildVariants(paper, { shuffleQuestions: false });
  assert.equal(plain.questions[3].text, 'Ở Câu 3, V = ?');
});
