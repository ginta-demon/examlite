// Kiểm thử các module thuần của frontend, không cần Supabase hay trình duyệt.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const katex = createRequire(import.meta.url)('../public/vendor/katex/katex.min.js');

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

test('CSV: nhận đúng cột phương án dù có cột id hoặc tiêu đề tiếng Việt', async () => {
  const { parseQuizContent } = await load('parser.js');
  const read = (csv) => {
    const [q] = parseQuizContent(csv, 'csv');
    return { text: q.text, options: q.options.map((o) => o.replace(/\$/g, '')), answer: q.correctAnswer, type: q.type };
  };
  const want = { text: 'Tính 2+2', options: ['3', '4', '5', '6'], answer: 'B', type: 'multiple_choice' };
  for (const [header, row] of [
    ['question,A,B,C,D,answer', 'Tính 2+2,3,4,5,6,B'],
    ['id,question,A,B,C,D,answer', '7,Tính 2+2,3,4,5,6,B'],
    ['STT;Câu hỏi;Đáp án A;Đáp án B;Đáp án C;Đáp án D;Đáp án đúng', '7;Tính 2+2;3;4;5;6;B'],
    ['STT;Nội dung;Phương án A;Phương án B;Phương án C;Phương án D;Đáp án', '7;Tính 2+2;3;4;5;6;B'],
    ['question_id,question,option_a,option_b,option_c,option_d,correct_answer', '9,Tính 2+2,3,4,5,6,B'],
    ['code,question,answer_a,answer_b,answer_c,answer_d,answer', 'x1,Tính 2+2,3,4,5,6,B'],
    ['Đề bài,A.,B.,C.,D.,Đáp án đúng,Lời giải', 'Tính 2+2,3,4,5,6,B,vì vậy'],
    ['question,Phuong an A,Phuong an B,Phuong an C,Phuong an D,answer', 'Tính 2+2,3,4,5,6,B'],
    ['Cau hoi,Dap an A,Dap an B,Dap an C,Dap an D,Dap an dung', 'Tính 2+2,3,4,5,6,B'],
    ['question,Option A text,Option B text,Option C text,Option D text,answer', 'Tính 2+2,3,4,5,6,B'],
    ['question,ans_a,ans_b,ans_c,ans_d,answer', 'Tính 2+2,3,4,5,6,B'],
    ['question,A/,B/,C/,D/,answer', 'Tính 2+2,3,4,5,6,B'],
  ]) assert.deepEqual(read(header + '\n' + row), want, header);
});

test('CSV: không có cột phương án thì là câu trả lời ngắn', async () => {
  const { parseQuizContent } = await load('parser.js');
  const [q] = parseQuizContent('id,question,answer,points\n3,Tính 2+2,4,2', 'csv');
  assert.deepEqual([q.type, q.text, q.correctAnswer, q.points, q.options], ['short_answer', 'Tính 2+2', '4', 2, []]);
});

test('CSV: không có cột đáp án thì để trống để bước kiểm tra báo lỗi, không tự chọn A', async () => {
  const { parseQuizContent } = await load('parser.js');
  const { checkQuestion } = await load('import-check.js');
  const [q] = parseQuizContent('question,A,B,C,D\nTính 2+2 bằng bao nhiêu,3,4,5,6', 'csv');
  assert.equal(q.correctAnswer, '');
  assert.ok(checkQuestion(q).some((i) => i.code === 'mc_answer'));
});

test('thời gian trong file xuất theo giờ máy, dạng ngày/tháng/năm giờ:phút', async () => {
  process.env.TZ = 'Asia/Ho_Chi_Minh';
  const { formatExportTime } = await load('ui-helpers.js');
  assert.equal(formatExportTime('2026-12-30T03:35:46.774663+00:00'), '30/12/2026 10:35');
  assert.equal(formatExportTime('2026-12-31T17:05:00+00:00'), '01/01/2027 00:05');
  assert.equal(formatExportTime(null), '');
  assert.equal(formatExportTime('không phải ngày'), '');
});

test('trắc nghiệm thiếu đáp án: liệt kê đúng số câu, chữ thường vẫn là đáp án', async () => {
  const { missingAnswerNumbers, checkQuestion } = await load('import-check.js');
  const mc = (correctAnswer) => ({ type: 'multiple_choice', text: 'Một câu hỏi đủ dài', options: ['1', '2', '3', '4'], correctAnswer });
  assert.deepEqual(missingAnswerNumbers([mc('A'), mc(''), mc('b'), mc(undefined), mc('4'), { type: 'essay', text: 'x' }, { type: 'short_answer', text: 'x', correctAnswer: '' }]), [2, 4, 5]);
  assert.deepEqual(missingAnswerNumbers([]), []);
  assert.ok(!checkQuestion(mc('b')).some((i) => i.code === 'mc_answer'));
});

const mcItem = (over = {}) => {
  const { upper = {}, ...rest } = over;
  const choices = Object.fromEntries(['A', 'B', 'C', 'D', 'blank'].map((l) => [l, { all: upper[l] || 0, upper: upper[l] || 0 }]));
  return { question_id: 'q1', position: 1, type: 'multiple_choice', students: 10, upper_size: 3, rate: 0.5, upper_rate: 0.5, lower_rate: 0.5, key: 'C', choices, ...rest };
};
const run = async (...questions) => (await load('item-analysis.js')).analyzeItems({ students: 30, questions });
const kinds = async (q) => (await run(q)).warnings.map((w) => w.kind);

test('phân tích: trắc nghiệm nghi sai đáp án khi nhóm cao chọn phương án khác nhiều hơn', async () => {
  const { warnings } = await run(mcItem({ upper: { B: 2, C: 1 } }));
  assert.deepEqual(warnings, [{ questionId: 'q1', position: 1, kind: 'key_mc', message: 'Nghi sai đáp án: nhóm điểm cao chọn B (2/3), đáp án đang là C.' }]);
  assert.deepEqual(await kinds(mcItem({ upper: { B: 2, C: 1 }, students: 9 })), []);
  assert.deepEqual(await kinds(mcItem({ upper: { B: 1, C: 1 } })), []);
  assert.deepEqual(await kinds(mcItem({ upper: { blank: 3 } })), []);
  assert.match((await run(mcItem({ upper: { A: 1, D: 2 } }))).warnings[0].message, /chọn D \(2\/3\)/);
});

test('phân tích: Đúng/Sai nghi sai khi quá nửa nhóm cao chọn ngược', async () => {
  const tf = (opposite_upper, students = 10) => ({ question_id: 'q2', position: 2, type: 'true_false', students, upper_size: 4, rate: 0.5, upper_rate: 0.5, lower_rate: 0.5,
    items: [{ key: 'a', answer: true, opposite: 0, opposite_upper: 0 }, { key: 'b', answer: false, opposite: opposite_upper, opposite_upper }] });
  assert.deepEqual((await run(tf(3))).warnings, [{ questionId: 'q2', position: 2, kind: 'key_tf', message: 'Nghi sai đáp án ý b: 3/4 em nhóm điểm cao chọn ngược đáp án.' }]);
  assert.deepEqual(await kinds(tf(2)), []);
  assert.deepEqual(await kinds(tf(3, 9)), []);
});

test('phân tích: trả lời ngắn nghi sai khi một đáp số khác được ghi nhiều hơn số em đúng', async () => {
  const short = (count, correct, students = 10) => ({ question_id: 'q3', position: 3, type: 'short_answer', students, upper_size: 3, rate: 0.3, upper_rate: 0.5, lower_rate: 0, key: '1/3', correct,
    wrong: [{ answer: '0,5', count }] });
  assert.deepEqual((await run(short(14, 3))).warnings, [{ questionId: 'q3', position: 3, kind: 'key_short', message: '14 học sinh cùng trả lời "0,5", đáp án "1/3" chỉ 3 em đúng.' }]);
  assert.deepEqual(await kinds(short(3, 3)), []);
  assert.deepEqual(await kinds(short(1, 0)), []);
  assert.deepEqual(await kinds(short(2, 0)), ['key_short']);
  assert.deepEqual(await kinds(short(14, 3, 9)), []);
  assert.deepEqual(await kinds({ ...short(0, 0), wrong: [] }), []);
});

test('phân tích: câu phân biệt kém cần 20 học sinh', async () => {
  const weak = mcItem({ students: 20, upper_rate: 0.4, lower_rate: 0.6, upper: { C: 2 } });
  assert.deepEqual((await run(weak)).warnings.map((w) => w.message), ['Câu phân biệt kém: nhóm điểm thấp làm đúng 60%, nhóm điểm cao chỉ 40%.']);
  assert.deepEqual(await kinds({ ...weak, students: 19 }), []);
  assert.deepEqual(await kinds({ ...weak, lower_rate: 0.4 }), []);
});

test('phân tích: cảnh báo xếp theo câu, 3 câu yếu nhất, bỏ câu không ai làm', async () => {
  const q = (position, rate) => mcItem({ question_id: 'q' + position, position, rate, upper: { B: 2 } });
  const { warnings, weakest } = await run(q(4, 0.2), q(1, 0.9), q(3, 0.2), q(2, 0.5), mcItem({ position: 5, question_id: 'q5', students: 0, rate: null }));
  assert.deepEqual(warnings.map((w) => w.position), [1, 2, 3, 4]);
  assert.deepEqual(weakest, [{ questionId: 'q3', position: 3, rate: 0.2 }, { questionId: 'q4', position: 4, rate: 0.2 }, { questionId: 'q2', position: 2, rate: 0.5 }]);
});

test('phân tích: khung hiển thị thoát HTML, đánh dấu đáp án, chọn lớp, và báo khi chưa ai nộp', async () => {
  const { itemAnalysisHtml } = await load('item-analysis-view.js');
  const attack = '<img src=x onerror=alert(1)>';
  const data = { students: 12, questions: [
    mcItem({ upper: { B: 2, C: 1 }, students: 12 }),
    { question_id: 'q"2', position: 2, type: 'short_answer', students: 12, upper_size: 4, rate: 0.25, upper_rate: 0.5, lower_rate: 0, key: '1/3', correct: 3, wrong: [{ answer: attack, count: 8 }] },
    { question_id: 'q3', position: 3, type: 'true_false', students: 12, upper_size: 4, rate: 0.6, upper_rate: 0.8, lower_rate: 0.4, items: [{ key: 'a', answer: true, opposite: 3, opposite_upper: 0 }] },
    { question_id: 'q4', position: 4, type: 'short_answer', students: 0, upper_size: 0, rate: null, upper_rate: null, lower_rate: null, key: '1', correct: 0, wrong: [] },
  ] };
  const html = itemAnalysisHtml(data, { classes: [{ id: 'c1', name: '12A' }, { id: 'c2', name: attack }], classId: 'c2' });
  assert.ok(!html.includes('<img'), 'không được có thẻ img');
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('Tính trên 12 học sinh, mỗi em lượt nộp đầu tiên.'));
  assert.ok(html.includes('Cần xem lại (2)'));
  assert.ok(html.includes('data-open-question="q1"') && html.includes('data-open-question="q&quot;2"'));
  assert.ok(html.includes('Câu cả lớp làm yếu nhất: 2 (25%), 1 (50%), 3 (60%)'));
  assert.ok(html.includes('Câu 1 · đúng 50% · A 0 · B 2 · C ✓ 1 · D 0 · bỏ trống 0'));
  assert.ok(html.includes('Câu 3 · đúng 60% · ý a: 3 em ngược'));
  assert.ok(html.includes('Câu 4 · chưa có học sinh làm'));
  assert.ok(html.includes('đúng 25% · 3 em đúng · &quot;&lt;img'));
  assert.match(html, /<option value="c2" selected>/);
  const empty = itemAnalysisHtml({ students: 0, questions: [] }, { classes: [{ id: 'c1', name: '12A' }], classId: '' });
  assert.ok(empty.includes('Chưa có học sinh nào nộp bài.'));
  assert.ok(!empty.includes('id="item-class"') && !empty.includes('Cần xem lại'));
});

test('bản lưu đáp án chưa gửi: ghi, đọc, xóa, và không làm hỏng khi bộ nhớ lỗi', async () => {
  const { keepUnsent, readUnsent, dropUnsent } = await load('answer-backup.js');
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
  keepUnsent('a1', { q1: 'B' }, storage);
  keepUnsent('a2', { q9: { a: true } }, storage);
  assert.deepEqual(readUnsent('a1', storage), { q1: 'B' });
  dropUnsent('a1', storage);
  assert.equal(readUnsent('a1', storage), null);
  assert.deepEqual(readUnsent('a2', storage), { q9: { a: true } });
  data.set([...data.keys()][0], '{hỏng');
  assert.equal(readUnsent('a2', storage), null);
  const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
  keepUnsent('a3', {}, broken);
  dropUnsent('a3', broken);
  assert.equal(readUnsent('a3', broken), null);
});

test('sửa sai: sắp câu theo thứ tự đã làm, đổi số được nhắc, và hiện đúng phương án đã đảo', async () => {
  const { arrangeResultItems, toDisplayQuestion, contextFor } = await load('question-card.js');
  const items = [
    { question_id: 'q1', type: 'multiple_choice', body: { text: 'Cho hàm số f.', options: ['a0', 'b0', 'c0', 'd0'] } },
    { question_id: 'q2', type: 'multiple_choice', body: { text: 'Câu khác', options: ['a1', 'b1', 'c1', 'd1'] } },
    { question_id: 'q3', type: 'multiple_choice', body: { text: 'Với hàm số ở Câu 1, chọn đáp án.', options: ['a2', 'b2', 'c2', 'd2'] }, option_keys: ['C', 'A', 'D', 'B'] },
  ];
  const arranged = arrangeResultItems({ question_order: ['q2', 'q1', 'q3'], items });
  assert.deepEqual(arranged.map((i) => i.question_id), ['q2', 'q1', 'q3']);
  assert.equal(arranged[2].body.text, 'Với hàm số ở Câu 2, chọn đáp án.');
  const shown = toDisplayQuestion(arranged[2]);
  assert.equal(shown.id, 'q3');
  assert.deepEqual(shown.body.options, ['c2', 'a2', 'd2', 'b2']);
  assert.deepEqual(shown.body.optionKeys, ['C', 'A', 'D', 'B']);
  assert.deepEqual(toDisplayQuestion(arranged[0]).body.options, ['a1', 'b1', 'c1', 'd1']);
  // Câu dùng chung dữ kiện: câu đã đúng trong cùng cụm được hiện lại để đọc đề
  assert.deepEqual(contextFor(items, arranged, 'q3', ['q3']).map((c) => c.number), [2]);
  assert.deepEqual(contextFor(items, arranged, 'q3', ['q1', 'q3']), []);
  assert.deepEqual(contextFor(items, arranged, 'q2', ['q2']), []);
});

test('sửa sai: ô nhắc ở trang kết quả theo số câu còn lại và quyền làm lại', async () => {
  const { redoBoxHtml } = await load('question-card.js');
  const items = (fixed) => fixed.map((value, i) => ({ question_id: 'q' + i, fixed: value }));
  const open = redoBoxHtml('a"1', { allowed: true, items: items([false, true, false]) });
  assert.ok(open.includes('Làm lại 2 câu sai') && open.includes('href="#redo=a%221"'), open);
  assert.ok(redoBoxHtml('a1', { allowed: true, items: items([true, true]) }).includes('đã sửa hết 2 câu sai'));
  assert.equal(redoBoxHtml('a1', { allowed: true, items: [] }), '');
  const locked = redoBoxHtml('a1', { allowed: false, items: [] });
  assert.ok(locked.includes('sau khi đề đã đóng') && !locked.includes('#redo='));
});

test('thống kê sửa sai cho giáo viên: câu sai nhiều trước, kèm số đã sửa và lý do hay gặp', async () => {
  const { redoStatsHtml } = await load('item-analysis-view.js');
  const questions = [
    { question_id: 'a', position: 3, wrong: 2, fixed: 0, reasons: {} },
    { question_id: 'b', position: 12, wrong: 18, fixed: 11, reasons: { misread: 7, careless: 3 } },
    { question_id: 'c', position: 5, wrong: 2, fixed: 1, reasons: { careless: 1, time: 1 } },
  ];
  const html = redoStatsHtml({ questions, attempts: [] });
  assert.ok(html.includes('Câu 12: 18 em sai · 11 đã sửa được · hay gặp nhất: Đọc nhầm đề (7)'), html);
  assert.ok(html.includes('Câu 3: 2 em sai · 0 đã sửa được<'), html);
  assert.ok(html.includes('hay gặp nhất: Ẩu, Hết giờ (1)'), html);
  assert.ok(html.indexOf('Câu 12:') < html.indexOf('Câu 3:') && html.indexOf('Câu 3:') < html.indexOf('Câu 5:'));
  assert.equal(redoStatsHtml({ questions: [], attempts: [] }), '');
  const many = redoStatsHtml({ questions: Array.from({ length: 8 }, (_, i) => ({ question_id: 'q' + i, position: i + 1, wrong: 1, fixed: 0, reasons: {} })), attempts: [] });
  assert.ok(many.includes('<details') && many.includes('Còn 3 câu'), many);
});

test('thống kê sửa sai: đề chưa cho làm lại thì nói rõ, không ghi "0 đã sửa được"', async () => {
  const { redoStatsHtml } = await load('item-analysis-view.js');
  const questions = [{ question_id: 'a', position: 3, wrong: 18, fixed: 0, reasons: {} }];
  const locked = redoStatsHtml({ open: false, questions, attempts: [] });
  assert.ok(locked.includes('chưa được làm lại') && !locked.includes('đã sửa được'), locked);
  const wasOpen = redoStatsHtml({ open: false, questions: [{ ...questions[0], fixed: 2 }], attempts: [] });
  assert.ok(wasOpen.includes('2 đã sửa được'), wasOpen);
});

test('tài khoản học sinh: kiểm tra tên, mật khẩu và thanh tài khoản không chèn được HTML', async () => {
  const { checkAccountInput, accountBarHtml } = await load('student-account.js');
  assert.equal(checkAccountInput('  An.Nguyen ', 'matkhau', 'matkhau'), '');
  assert.equal(checkAccountInput('an_12-a', '123456'), '');
  for (const bad of ['ab', 'a b c', 'Ánh', '.an', 'x'.repeat(33), '']) {
    assert.match(checkAccountInput(bad, '123456'), /Tên đăng nhập/, bad);
  }
  assert.match(checkAccountInput('an.nguyen', '12345'), /Mật khẩu cần/);
  assert.match(checkAccountInput('an.nguyen', 'ầ'.repeat(30)), /Mật khẩu cần/);
  assert.match(checkAccountInput('an.nguyen', '123456', '123457'), /không khớp/);
  const signedIn = accountBarHtml({ username: '<img src=x onerror=alert(1)>' });
  assert.ok(!signedIn.includes('<img'));
  assert.ok(signedIn.includes('data-account="logout"'));
  assert.ok(!signedIn.includes('data-account="login"'));
  const guest = accountBarHtml(null);
  assert.ok(guest.includes('data-account="login"') && guest.includes('data-account="create"'));
});

const publicFile = (name) => readFile(new URL('../public/' + name, import.meta.url), 'utf8');

test('trang web có favicon và ảnh xem trước khi chia sẻ link', async () => {
  for (const page of ['index.html', 'privacy.html', 'terms.html']) {
    const icon = (await publicFile(page)).match(/<link rel="icon"[^>]*href="\.?\/?([^"]+)"/);
    assert.ok(icon, page + ' thiếu favicon');
    await publicFile(icon[1]);
  }
  const index = await publicFile('index.html');
  for (const key of ['og:title', 'og:description', 'og:url']) {
    assert.ok(index.includes('property="' + key + '"'), 'thiếu ' + key);
  }
  const image = index.match(/property="og:image" content="https:\/\/[^/"]+\/([^"]+)"/);
  assert.ok(image, 'og:image phải là địa chỉ https đầy đủ');
  await publicFile(image[1]);
});

test('chữ hiển thị cho giáo viên không dùng từ kỹ thuật', async () => {
  const jargon = /Backend:|\/ Admin|Spatial|Masking|TikZ|WebP|OMML|99%|AI OCR|AI Vision|Flash Vision|Auto-Crop/;
  for (const line of (await publicFile('js/admin-view.js')).split('\n')) assert.doesNotMatch(line, jargon);
  const parser = await publicFile('js/parser.js');
  for (const [call] of parser.matchAll(/onProgress\(\s*['`][^\n]*/g)) assert.doesNotMatch(call, jargon);
});

test('gói Pro có giá và cách liên hệ mua, trang bảo mật có địa chỉ liên hệ', async () => {
  const { proPriceHtml, contactHtml } = await load('plans.js');
  assert.match(proPriceHtml(), /119\.000đ\/tháng hoặc 799\.000đ\/năm/);
  const contact = contactHtml();
  for (const href of ['https://zalo.me/0967241329', 'tel:0967241329', 'mailto:tranduyhai4156@gmail.com']) {
    assert.ok(contact.includes('href="' + href + '"'), 'thiếu ' + href);
  }
  assert.doesNotMatch(contact, /quản trị viên/);
  const privacy = await publicFile('privacy.html');
  assert.doesNotMatch(privacy, /sẽ được bổ sung/);
  assert.ok(privacy.includes('href="mailto:tranduyhai4156@gmail.com"'));
});

test('quyền lợi Pro và giới hạn mã đề được nói rõ trong bảng gói', async () => {
  const { freeFeatures, proFeatures, FREE_VARIANTS } = await load('plans.js');
  assert.equal(FREE_VARIANTS, 2);
  const free = freeFeatures().join('\n'), pro = proFeatures().join('\n');
  assert.match(free, /tối đa 2 mã đề/);
  assert.match(pro, /Phân tích câu hỏi/);
  assert.match(pro, /sửa sai/);
  assert.match(pro, /8 mã đề/);
  assert.doesNotMatch(free, /Phân tích câu hỏi/);
});

/* ---------- Xuất Word ---------- */

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWK1fAAAAABJRU5ErkJggg==';
const wordVariants = () => buildVariants([
  { type: 'multiple_choice', text: 'Cho $y=x^2$ và a<b & c. Chọn **đúng**.\nDòng hai', options: ['$\\frac{1}{2}$', '2', '3', '4'], correctAnswer: 'A', imageUrl: 'data:image/webp;base64,AAAA' },
  { type: 'true_false', text: 'Xét hàm số', subItems: ['a', 'b', 'c', 'd'].map((key) => ({ key, text: 'ý ' + key, correct: key === 'a' })) },
  { type: 'short_answer', text: 'Bảng: <table class="math-table"><tr><th colspan="2">$x$</th></tr><tr><td rowspan="2">1</td><td>2</td></tr><tr><td>3 &lt; 4</td></tr></table>', correctAnswer: '$5$|5,0' },
  { type: 'essay', text: 'Chứng minh $\\khongco{1}$' },
], { count: 2, shuffleQuestions: false, shuffleOptions: false });
const meta = { title: 'Đề <thử> & "Toán"', durationMinutes: 45 };
const images = new Map([['data:image/webp;base64,AAAA', { base64: PNG_1PX, width: 1600, height: 800 }]]);

test('Word: công thức thành công thức Word sửa được', async () => {
  const { latexToOmml } = await load('docx-export.js');
  const om = (tex, display = false) => latexToOmml(tex, display, katex);
  assert.match(om('\\frac{1}{2}'), /^<m:oMath><m:f><m:num>.*1.*<\/m:num><m:den>.*2.*<\/m:den><\/m:f><\/m:oMath>$/);
  assert.match(om('x^2'), /<m:sSup><m:e>.*x.*<\/m:e><m:sup>.*2.*<\/m:sup><\/m:sSup>/);
  assert.match(om('\\sqrt[3]{x}'), /<m:rad><m:deg>.*3.*<\/m:deg><m:e>.*x.*<\/m:e><\/m:rad>/);
  assert.match(om('\\sqrt{x}'), /<m:degHide m:val="1"\/>/);
  assert.ok(om('\\overrightarrow{AB}').includes('<m:acc><m:accPr><m:chr m:val="' + String.fromCodePoint(0x20d7) + '"/>'));
  assert.match(om('\\overline{z}'), /<m:bar><m:barPr><m:pos m:val="top"\/>/);
  assert.match(om('\\begin{cases} x=1\\\\ y=2\\end{cases}'), /<m:d><m:dPr><m:begChr m:val="\{"\/><m:endChr m:val=""\/><\/m:dPr><m:e><m:m>/);
  assert.match(om('\\begin{pmatrix}1&2\\end{pmatrix}'), /<m:begChr m:val="\("\/><m:endChr m:val="\)"\/>.*<m:mr><m:e>.*1.*<\/m:e><m:e>.*2/);
  assert.match(om('\\lim_{x\\to 0} f'), /<m:limLow><m:e>.*lim.*<\/m:e><m:lim>/);
  assert.match(om('\\lim_{x\\to 0} f', true), /<m:limLow>/);
  // Tích phân, tổng dùng toán tử lớn của Word; biểu thức đứng sau nằm trong toán tử
  assert.match(om('\\int_0^1 x\\,dx'), /<m:nary><m:naryPr><m:chr m:val="∫"\/><m:limLoc m:val="subSup"\/><\/m:naryPr><m:sub>.*0.*<\/m:sub><m:sup>.*1.*<\/m:sup><m:e>.*x.*d.*<\/m:e><\/m:nary>/);
  assert.match(om('\\sum_{k=1}^{n} k', true), /<m:chr m:val="∑"\/><m:limLoc m:val="undOvr"\/>/);
  assert.match(om('\\sum x = 2'), /<\/m:e><\/m:nary><m:r>.*=/); // vế phải nằm ngoài toán tử
  assert.match(om('\\int f(x)'), /<m:nary>.*<m:subHide m:val="1"\/><m:supHide m:val="1"\/>/);
  assert.match(om('\\int_0^1'), /<m:sSubSup>/); // không có gì đứng sau thì không để ô trống
  assert.match(om('\\mathbb{R}'), /<m:scr m:val="double-struck"\/>/);
  assert.match(om('a<b'), /&lt;/);
  assert.equal(om('\\khongco{1}'), null);
  assert.equal(om('\\frac{1'), null);
});

test('Word: file có đủ mã đề, đáp án, hình, bảng và thoát ký tự đúng', async () => {
  const { buildDocxFiles } = await load('docx-export.js');
  const { files, failedFormulas, missingImages } = buildDocxFiles(wordVariants(), meta, { includeKey: true, katex, images });
  for (const path of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']) {
    assert.ok(typeof files[path] === 'string', 'thiếu ' + path);
  }
  const doc = files['word/document.xml'];
  const text = doc.replace(/<[^>]+>/g, '');
  for (const s of ['Mã đề 101', 'Mã đề 102', 'Câu 1.', 'PHẦN I.', 'PHẦN IV.', 'Đáp án', 'Đề &lt;thử&gt; &amp; &quot;Toán&quot;', 'a&lt;b &amp; c', '3 &lt; 4', '\\khongco{1}']) {
    assert.ok(text.includes(s), 'thiếu chữ: ' + s);
  }
  assert.doesNotMatch(text, /\*\*|<table|@@/);
  assert.match(doc, /<w:b\/>(?:(?!<\/w:r>).)*đúng/);
  assert.match(doc, /<w:gridSpan w:val="2"\/>/);
  assert.match(doc, /<w:vMerge w:val="restart"\/>/);
  assert.match(doc, /<w:vMerge\/>/);
  assert.match(doc, /<m:oMath>/);
  assert.equal(failedFormulas, 1); // cùng một công thức ở hai mã đề chỉ tính một
  assert.equal(missingImages, 0);
  assert.deepEqual(files['word/media/image1.png'], { base64: PNG_1PX });
  assert.match(files['word/_rels/document.xml.rels'], /Target="media\/image1\.png"/);
  assert.match(files['[Content_Types].xml'], /Extension="png"/);
  // Ảnh rộng được thu lại, giữ tỉ lệ 2:1
  const [, cx, cy] = doc.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
  assert.ok(Number(cx) <= 4320000 && Math.abs(Number(cx) / Number(cy) - 2) < 0.01);

  const noKey = buildDocxFiles(wordVariants(), meta, { includeKey: false, katex, images: new Map() });
  assert.doesNotMatch(noKey.files['word/document.xml'], /Đáp án/);
  assert.equal(noKey.missingImages, 1);
  assert.match(noKey.files['word/document.xml'].replace(/<[^>]+>/g, ''), /không nhúng được/);
});

test('Word: tiếng Việt trong công thức giữ nguyên chữ có dấu', async () => {
  const { latexToOmml } = await load('docx-export.js');
  const om = (tex) => latexToOmml(tex, false, katex);
  const text = (xml) => xml.replace(/<[^>]+>/g, '');
  for (const word of ['nếu số', 'và khi đó', 'bán kính đáy', 'ấn ế ố ớ ứ ắ']) {
    const out = om('\\text{' + word + '}');
    assert.equal(text(out), word, out);
    assert.doesNotMatch(out, /<m:acc>|<m:limUpp>/);
  }
  assert.equal(text(om('x_{đỉnh}')), 'xđỉnh');
  // Gõ ngoài \\text vẫn giữ đủ dấu, kể cả khi gõ dạng tổ hợp
  assert.equal(text(om('S_{đáy} + x_{ã}')), 'Sđáy+xã');
  assert.equal(text(om('h_{đáy}'.normalize('NFD'))), 'hđáy');
  assert.equal(text(om('\\textbf{Số}')), 'Số');
  // Dấu phụ toán học vẫn là dấu phụ
  assert.match(om('\\hat{e}'), /<m:acc>/);
});

test('Word: \\underset, \\overset, \\mathop giữ đúng cấu trúc', async () => {
  const { latexToOmml } = await load('docx-export.js');
  const om = (tex) => latexToOmml(tex, false, katex);
  assert.match(om('\\underset{x\\to 0}{\\lim} f(x)'), /<m:limLow><m:e>.*lim.*<\/m:e><m:lim>.*x.*0.*<\/m:lim><\/m:limLow>/);
  assert.match(om('\\underset{[1;3]}{\\max} y'), /<m:limLow>/);
  assert.match(om('\\overset{\\frown}{AB}'), new RegExp('<m:acc><m:accPr><m:chr m:val="' + String.fromCodePoint(0x23dc) + '"/>'));
  assert.match(om('\\mathop{\\frac{a}{b}}'), /<m:f>/);
  assert.match(om('a \\stackrel{f}{\\to} b'), /<m:limUpp>/);
});

test('Word: xuống dòng, gạch bỏ, khung và đường kẻ bảng trong công thức', async () => {
  const { latexToOmml, buildDocxFiles } = await load('docx-export.js');
  const om = (tex) => latexToOmml(tex, false, katex);
  assert.match(om('a \\\\ b'), /<\/m:oMath><w:r><w:br\/><\/w:r><m:oMath>/);
  assert.match(om('\\cancel{x}'), /<m:borderBox><m:borderBoxPr><m:hideTop m:val="1"\/><m:hideBot m:val="1"\/><m:hideLeft m:val="1"\/><m:hideRight m:val="1"\/><m:strikeBLTR m:val="1"\/>/);
  assert.match(om('\\boxed{y}'), /<m:borderBox><m:e>/);
  // Đường kẻ của array không có trong công thức Word: phải báo để giáo viên kiểm tra
  const variants = buildVariants([{ type: 'short_answer', text: '$\\begin{array}{c|c} x & 1 \\\\ \\hline y & 2 \\end{array}$', correctAnswer: '1' }], { count: 2 });
  const built = buildDocxFiles(variants, meta, { katex, images: new Map() });
  assert.equal(built.simplifiedFormulas, 1);
  assert.equal(built.failedFormulas, 0);
});

test('Word: bảng liền nhau được tách, bảng rỗng bị bỏ, ảnh cao được thu lại', async () => {
  const { buildDocxFiles } = await load('docx-export.js');
  const variants = buildVariants([
    { type: 'multiple_choice', text: 'Cho bảng <table class="math-table"><tr><td>1</td></tr></table>', options: ['a', 'b', 'c', 'd'], correctAnswer: 'A' },
    { type: 'short_answer', text: 'Rỗng <table class="math-table"></table> hết', correctAnswer: '1', imageUrl: 'tall' },
  ], { count: 1 });
  const { files } = buildDocxFiles(variants, meta, { katex, images: new Map([['tall', { base64: PNG_1PX, width: 900, height: 4000 }]]) });
  const doc = files['word/document.xml'];
  assert.doesNotMatch(doc, /<\/w:tbl><w:tbl>/);
  assert.doesNotMatch(doc, /<\/w:tbl><\/w:tc>/);
  assert.doesNotMatch(doc, /<\/w:tblGrid><\/w:tbl>/);
  const [, cx, cy] = doc.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
  assert.ok(Number(cy) <= 3600000 && Math.abs(Number(cy) / Number(cx) - 4000 / 900) < 0.01, cx + 'x' + cy);
});

test('Word: bảng trong phương án và ý đúng sai thành bảng Word, không lộ mã HTML', async () => {
  const { buildDocxFiles } = await load('docx-export.js');
  const t = '<table class="math-table"><tr><td>7</td></tr></table>';
  const variants = buildVariants([
    { type: 'multiple_choice', text: 'Chọn bảng', options: [t, 'b', 'c', 'd'], correctAnswer: 'A' },
    { type: 'true_false', text: 'Xét', subItems: ['a', 'b', 'c', 'd'].map((key) => ({ key, text: key === 'a' ? 'bảng ' + t : 'ý', correct: true })) },
  ], { count: 1 });
  const doc = buildDocxFiles(variants, meta, { katex, images: new Map() }).files['word/document.xml'];
  assert.doesNotMatch(doc.replace(/<[^>]+>/g, ''), /&lt;table|math-table/);
  assert.equal((doc.match(/<w:tbl>/g) || []).length >= 3, true);
});

test('Ảnh bài làm: thu nhỏ theo cạnh dài, không phóng to ảnh nhỏ', async () => {
  const { fitSize } = await load('photo-marks.js');
  assert.deepEqual(fitSize(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fitSize(3000, 4000, 1600), { width: 1200, height: 1600 });
  assert.deepEqual(fitSize(800, 600, 1600), { width: 800, height: 600 });
  assert.deepEqual(fitSize(5000, 1, 1600), { width: 1600, height: 1 });
});

test('Dấu chấm trên ảnh: chỉ giữ nét hợp lệ, toạ độ là số trong 0..1000', async () => {
  const { cleanMarks } = await load('photo-marks.js');
  assert.deepEqual(cleanMarks([
    { t: 'ok', x: 100.6, y: -5 },
    { t: 'no', x: 2000, y: '30' },
    { t: 'pen', p: [[0, 0], ['x', 1], [10, 20]] },
    { t: 'pen', p: [] },
    { t: 'ok', x: NaN, y: 1 },
    { t: 'script', x: 1, y: 1 },
    null,
  ]), [{ t: 'ok', x: 101, y: 0 }, { t: 'no', x: 1000, y: 30 }, { t: 'pen', p: [[0, 0], [10, 20]] }]);
  assert.deepEqual(cleanMarks('hỏng'), []);
  assert.deepEqual(cleanMarks(undefined), []);
  // Một nét quá dài hay quá nhiều nét không làm dữ liệu phình ra
  const long = { t: 'pen', p: Array.from({ length: 5000 }, (_, i) => [i % 1000, 0]) };
  assert.equal(cleanMarks([long])[0].p.length, 600);
  assert.equal(cleanMarks(Array.from({ length: 1000 }, () => ({ t: 'ok', x: 1, y: 1 }))).length, 200);
});

test('Dấu chấm trên ảnh: SVG theo tỉ lệ ảnh, dữ liệu lạ không thành mã', async () => {
  const { marksSvg } = await load('photo-marks.js');
  const svg = marksSvg([{ t: 'pen', p: [[0, 0], [500, 1000]] }, { t: 'ok', x: 100, y: 500 }], 1.5);
  assert.match(svg, /^<svg [^>]*viewBox="0 0 1000 1500"/);
  assert.match(svg, /points="0,0 500,1500"/);
  assert.equal((svg.match(/<polyline/g) || []).length, 2);
  // Một chấm đơn vẫn nhìn thấy được
  assert.match(marksSvg([{ t: 'pen', p: [[5, 5]] }], 1), /points="5,5 5,5"/);
  const evil = marksSvg([{ t: 'pen', p: [['"/><script>alert(1)</script>', 1]] }, { t: 'ok', x: '"><img onerror=1>', y: 1 }], '"><x');
  assert.doesNotMatch(evil, /script|onerror|<img|<x/);
  assert.match(evil, /viewBox="0 0 1000 1000"/);
});

test('Dung lượng ảnh hiển thị dễ đọc', async () => {
  const { formatBytes } = await load('photo-marks.js');
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(150 * 1024), '150 KB');
  assert.equal(formatBytes(48.25 * 1024 * 1024), '48,3 MB');
});

test('Mở máy ảnh: không tính là rời trang trong 3 phút mỗi lần và 10 phút mỗi lượt làm', async () => {
  const { settlePick, canPickExempt } = await load('leave-exempt.js');
  const min = 60_000;
  assert.deepEqual(settlePick(1 * min, 0), { counted: false, usedMs: 1 * min });
  assert.deepEqual(settlePick(3 * min, 0), { counted: false, usedMs: 3 * min });
  // Quá 3 phút thì tính, và chỉ trừ vào phần miễn trừ tối đa của một lần
  assert.deepEqual(settlePick(20 * min, 0), { counted: true, usedMs: 3 * min });
  // Hết 10 phút cộng dồn thì các lần ngắn cũng bị tính
  assert.deepEqual(settlePick(2 * min, 9 * min), { counted: true, usedMs: 11 * min });
  assert.equal(canPickExempt(9 * min), true);
  assert.equal(canPickExempt(10 * min), false);
  // Đồng hồ máy bị chỉnh lùi không trả lại thời gian miễn trừ
  assert.deepEqual(settlePick(-5 * min, 2 * min), { counted: false, usedMs: 2 * min });
});

test('Mở máy ảnh: gần hết hay hết thời gian miễn thì cảnh báo trước khi mở', async () => {
  const { pickWarning, PICK_TOTAL_MS } = await load('leave-exempt.js');
  assert.equal(pickWarning(0), '');
  assert.equal(pickWarning(PICK_TOTAL_MS - 3 * 60_000), '');
  assert.match(pickWarning(PICK_TOTAL_MS - 2 * 60_000), /còn 2 phút/i);
  assert.match(pickWarning(PICK_TOTAL_MS - 30_000), /còn chưa đầy 1 phút/i);
  assert.match(pickWarning(PICK_TOTAL_MS), /tính là một lần rời trang/);
});
