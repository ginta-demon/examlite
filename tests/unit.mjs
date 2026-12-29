// Kiểm thử các module thuần của frontend, không cần Supabase hay trình duyệt.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Repo không khai báo "type": "module" nên nạp module (không có import) qua data URL.
async function load(name) {
  const code = await readFile(new URL('../public/js/' + name, import.meta.url), 'utf8');
  return import('data:text/javascript,' + encodeURIComponent(code));
}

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
