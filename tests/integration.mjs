// Kiểm thử tích hợp cho backend Supabase (chạy trên stack local: npm test)
// Yêu cầu: "npx supabase start" đã chạy và schema đã được áp dụng ("npx supabase db reset").
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY) {
    return {
      url: process.env.SUPABASE_URL,
      anon: process.env.SUPABASE_ANON_KEY,
      service: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
  }
  const raw = execSync('npx supabase status -o env', {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const map = {};
  for (const line of raw.split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/);
    if (m) map[m[1]] = m[2];
  }
  return { url: map.API_URL, anon: map.ANON_KEY, service: map.SERVICE_ROLE_KEY };
}

const env = loadEnv();
const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const mk = () => createClient(env.url, env.anon, opts);
const admin = createClient(env.url, env.service, opts);

const lines = [];
let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; lines.push('  ok    ' + name); }
  else { fail++; lines.push('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}
async function expectError(name, call, needle) {
  const { data, error } = await call;
  check(name, !!error && String(error.message).includes(needle), error ? error.message : 'no error, data=' + JSON.stringify(data));
}
function must(res, what) {
  if (res.error) throw new Error(what + ': ' + res.error.message);
  return res.data;
}

const stamp = Date.now();
const PW = 'Test-12345!';
const past = new Date(Date.now() - 3600_000).toISOString();

async function main() {
  // ---------- Giáo viên A ----------
  const tA = mk();
  must(await tA.auth.signUp({ email: 'ta' + stamp + '@example.test', password: PW }), 'signup A');
  const uidA = (await tA.auth.getUser()).data.user.id;
  const tRow = must(await tA.from('teachers').select('id').eq('id', uidA), 'teacher row');
  check('đăng ký email tạo hồ sơ giáo viên', tRow.length === 1);

  const classA = must(await tA.from('classes').insert({ teacher_id: uidA, name: 'Lớp 12A1' }).select().single(), 'class A');
  const classA2 = must(await tA.from('classes').insert({ teacher_id: uidA, name: 'Lớp 12A2' }).select().single(), 'class A2');
  check('mã mời được sinh tự động (8 ký tự)', /^[A-Z2-9]{8}$/.test(classA.join_code), classA.join_code);

  const questionsIn = (ids) => ({
    id: ids?.[0], type: 'multiple_choice', points: 1,
    body: { text: '1 + 1 = ?', options: ['1', '2', '3', '4'] }, answer: 'B', explanation: '', explanationImage: '',
  });
  const buildExam = (ids, mcAnswer = 'B') => ({
    id: ids?.examId,
    title: 'Đề thử nghiệm ' + stamp,
    description: 'Mô tả',
    durationMinutes: 60,
    shuffleQuestions: false,
    showSolutionAfterSubmit: true,
    isPublished: true,
    questions: [
      { id: ids?.q?.[0], type: 'multiple_choice', points: 1,
        body: { text: '1 + 1 = ?', options: ['1', '2', '3', '4'] }, answer: mcAnswer, explanation: '', explanationImage: '' },
      { id: ids?.q?.[1], type: 'true_false', points: 1,
        body: { text: 'Mệnh đề', subItems: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }, { key: 'd', text: 'D' }] },
        answer: { a: true, b: false, c: true, d: false }, explanation: '', explanationImage: '' },
      { id: ids?.q?.[2], type: 'short_answer', points: 1,
        body: { text: 'Tính log' }, answer: '7/3 | 2,33', explanation: '', explanationImage: '' },
      { id: ids?.q?.[3], type: 'essay', points: 2,
        body: { text: 'Trình bày' }, answer: null, explanation: 'Lời giải bí mật XYZ', explanationImage: '' },
    ],
  });

  const examId = must(await tA.rpc('save_exam', { p_exam: buildExam() }), 'save_exam');
  const qRows = must(await tA.from('questions').select('id, type, position').eq('exam_id', examId).order('position'), 'questions');
  check('lưu đề tạo đủ 4 câu', qRows.length === 4, String(qRows.length));
  const qid = Object.fromEntries(qRows.map((r) => [r.type, r.id]));
  const keysRows = must(await tA.from('question_keys').select('question_id'), 'keys');
  check('giáo viên đọc được đáp án của mình', keysRows.length === 4);

  const asg = must(await tA.rpc('assign_exam', {
    p_exam_id: examId, p_class_id: classA.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 2,
  }), 'assign');

  // ---------- Học sinh S1 ----------
  const s1 = mk();
  must(await s1.auth.signInAnonymously(), 'anon S1');
  const uidS1 = (await s1.auth.getUser()).data.user.id;
  await expectError('mã mời sai bị từ chối', s1.rpc('join_class', { p_code: 'ZZZZZZZZ', p_name: 'X', p_info: '' }), 'invalid_code');
  must(await s1.rpc('join_class', { p_code: classA.join_code.toLowerCase(), p_name: 'Nguyễn Văn A', p_info: '12A1' }), 'join S1');
  const mine = must(await s1.rpc('my_assignments'), 'my_assignments');
  check('học sinh thấy đề được giao', mine.length === 1 && mine[0].can_start === true, JSON.stringify(mine));

  const dq = await s1.from('questions').select('id');
  check('học sinh không đọc được bảng questions', !dq.error && dq.data.length === 0);
  const dk = await s1.from('question_keys').select('question_id');
  check('học sinh không đọc được đáp án (question_keys)', !dk.error && dk.data.length === 0);
  const de = await s1.from('exams').select('id');
  check('học sinh không đọc được bảng exams', !de.error && de.data.length === 0);
  const da = await s1.from('attempts').select('id');
  check('học sinh không đọc được bảng attempts', !da.error && da.data.length === 0);

  const st1 = must(await s1.rpc('start_attempt', { p_assignment_id: asg }), 'start S1');
  const raw1 = JSON.stringify(st1);
  check('đề gửi cho học sinh không chứa đáp án hay lời giải',
    !raw1.includes('answer_key') && !raw1.includes('"answer"') && !raw1.includes('XYZ') && !raw1.includes('explanation'));
  check('start_attempt trả đủ 4 câu', st1.questions.length === 4);
  const sq = Object.fromEntries(st1.questions.map((q) => [q.type, q.id]));

  const ans1 = {
    [sq.multiple_choice]: 'B',
    [sq.true_false]: { a: true, b: false, c: true, d: false },
    [sq.short_answer]: '2,33',
    [sq.essay]: 'Bài làm tự luận',
  };
  must(await s1.rpc('save_progress', { p_attempt_id: st1.attempt_id, p_answers: ans1 }), 'save S1');
  await s1.rpc('log_tab_switch', { p_attempt_id: st1.attempt_id });
  const r1 = must(await s1.rpc('submit_attempt', { p_attempt_id: st1.attempt_id }), 'submit S1');
  check('chấm tự động: 3/5 (tự luận chưa chấm)', r1.score === 3 && r1.max_score === 5, JSON.stringify({ s: r1.score, m: r1.max_score }));
  check('nộp lại vẫn an toàn (idempotent)', (await s1.rpc('submit_attempt', { p_attempt_id: st1.attempt_id })).data.score === 3);
  check('show_solutions bật: học sinh thấy đáp án sau khi nộp', r1.items.every((i) => i.answer_key !== undefined));
  check('show_solutions bật: học sinh thấy lời giải tự luận', r1.items.some((i) => i.explanation === 'Lời giải bí mật XYZ'));
  await expectError('không lưu tiến độ sau khi nộp', s1.rpc('save_progress', { p_attempt_id: st1.attempt_id, p_answers: {} }), 'already_submitted');

  // Lượt 2: toàn sai (TF khớp 1 ý -> 0.1 điểm)
  const st2 = must(await s1.rpc('start_attempt', { p_assignment_id: asg }), 'start S1 #2');
  check('lượt 2 là bài làm mới', st2.attempt_id !== st1.attempt_id);
  const sq2 = Object.fromEntries(st2.questions.map((q) => [q.type, q.id]));
  must(await s1.rpc('save_progress', { p_attempt_id: st2.attempt_id, p_answers: {
    [sq2.multiple_choice]: 'A',
    [sq2.true_false]: { a: false, b: false, c: false, d: true },
    [sq2.short_answer]: '5',
  } }), 'save S1 #2');
  const r2 = must(await s1.rpc('submit_attempt', { p_attempt_id: st2.attempt_id }), 'submit S1 #2');
  check('thang điểm đúng/sai: khớp 1/4 ý = 0.1 điểm', Math.abs(r2.score - 0.1) < 1e-9, String(r2.score));
  await expectError('hết lượt làm bài bị chặn', s1.rpc('start_attempt', { p_assignment_id: asg }), 'no_attempts_left');

  // Tự luận: giáo viên chấm
  const essayId = sq.essay;
  const g1 = must(await tA.rpc('grade_attempt', { p_attempt_id: st1.attempt_id, p_manual: { [essayId]: 1.5 } }), 'grade');
  check('chấm tay tự luận 1.5 -> tổng 4.5', g1.score === 4.5, String(g1.score));
  const g2 = must(await tA.rpc('grade_attempt', { p_attempt_id: st1.attempt_id, p_manual: { [essayId]: 9 } }), 'grade cap');
  check('điểm tự luận bị giới hạn ở mức tối đa (2)', g2.score === 5, String(g2.score));
  await expectError('điểm tự luận không hợp lệ bị từ chối', tA.rpc('grade_attempt', { p_attempt_id: st1.attempt_id, p_manual: { [essayId]: 'x' } }), 'invalid_manual_scores');
  must(await tA.rpc('grade_attempt', { p_attempt_id: st1.attempt_id, p_manual: { [essayId]: 1.5 } }), 'grade reset');

  const detail = must(await tA.rpc('get_attempt_detail', { p_attempt_id: st1.attempt_id }), 'detail');
  check('giáo viên xem được đáp án trong bài nộp', detail.items.length === 4 && detail.items[0].answer_key !== undefined);

  const stats = must(await tA.rpc('exam_stats', { p_exam_id: examId }), 'stats');
  const mcStat = stats.questions.find((q) => q.type === 'multiple_choice');
  check('thống kê: 2 bài nộp, câu trắc nghiệm đúng 50%', stats.submitted === 2 && mcStat.correct_rate === 0.5, JSON.stringify({ n: stats.submitted, r: mcStat?.correct_rate }));

  // Chỉnh sửa đáp án: điểm bài đã nộp phải được tính lại
  const ids = { examId, q: [qid.multiple_choice, qid.true_false, qid.short_answer, qid.essay] };
  must(await tA.rpc('save_exam', { p_exam: buildExam(ids, 'C') }), 'save_exam edit');
  const afterEdit = must(await tA.from('attempts').select('score').eq('id', st1.attempt_id).single(), 'score after edit');
  check('sửa đáp án -> chấm lại bài đã nộp (3.5 = 4.5 - 1)', afterEdit.score === 3.5, String(afterEdit.score));
  must(await tA.rpc('save_exam', { p_exam: buildExam(ids, 'B') }), 'save_exam revert');

  // Hạn mức gói miễn phí: dùng thử 7 ngày, sau đó tối đa 20 đề (chỉ tính đề mới)
  const tQ = mk();
  must(await tQ.auth.signUp({ email: 'tq' + stamp + '@example.test', password: PW }), 'signup Q');
  const uidQ = (await tQ.auth.getUser()).data.user.id;
  const planQ0 = must(await tQ.rpc('my_plan'), 'my_plan Q0');
  check('1a. giáo viên mới đang dùng thử, 0/20 đề', planQ0.in_trial === true && planQ0.exam_count === 0 && planQ0.exam_limit === 20, JSON.stringify(planQ0));
  // Đang dùng thử: không giới hạn số đề (tạo 4 đề đều thành công)
  const trialExamRes = [];
  for (const n of [1, 2, 3, 4]) trialExamRes.push(await tQ.rpc('save_exam', { p_exam: { title: 'Đề dùng thử ' + n, questions: [] } }));
  check('1a. đang dùng thử: tạo được 4 đề, không bị chặn', trialExamRes.every((r) => !r.error), JSON.stringify(trialExamRes.map((r) => r.error?.message ?? 'ok')));
  const planQ0b = must(await tQ.rpc('my_plan'), 'my_plan Q0b');
  check('1a. đang dùng thử: my_plan báo in_trial true, 4 đề', planQ0b.in_trial === true && planQ0b.exam_count === 4, JSON.stringify(planQ0b));
  const daysAgo = (d, extraMs = 0) => new Date(Date.now() - d * 86400_000 - extraMs).toISOString();
  must(await admin.from('teachers').update({ trial_started_at: daysAgo(8) }).eq('id', uidQ), 'trial Q 8 ngày');
  const planQ1 = must(await tQ.rpc('my_plan'), 'my_plan Q1');
  check('1b. hết dùng thử sau 8 ngày', planQ1.in_trial === false, JSON.stringify(planQ1));
  // Quá mốc 7 ngày 1 giây thì đã hết (so sánh nghiêm ngặt: đúng 7 ngày cũng là hết, nhưng không thể ghim chính xác theo đồng hồ).
  must(await admin.from('teachers').update({ trial_started_at: daysAgo(7, 1000) }).eq('id', uidQ), 'trial Q 7 ngày');
  check('1b. đúng 7 ngày thì đã hết dùng thử', must(await tQ.rpc('my_plan'), 'my_plan Q2').in_trial === false);
  must(await admin.from('teachers').update({ trial_started_at: daysAgo(7, -60_000) }).eq('id', uidQ), 'trial Q gần 7 ngày');
  check('1b. còn 1 phút thì vẫn đang dùng thử', must(await tQ.rpc('my_plan'), 'my_plan Q3').in_trial === true);
  await expectError('1b. giáo viên không tự đổi được mốc dùng thử', tQ.from('teachers').update({ trial_started_at: new Date().toISOString() }).eq('id', uidQ).select(), 'permission denied');

  const tR = mk();
  must(await tR.auth.signUp({ email: 'tr' + stamp + '@example.test', password: PW }), 'signup R');
  const uidR = (await tR.auth.getUser()).data.user.id;
  must(await admin.from('teachers').update({ trial_started_at: daysAgo(8) }).eq('id', uidR), 'trial R 8 ngày');
  // Đặt sẵn 19 đề (qua admin, từng dòng một) để còn đúng 1 lượt trước khi chạm hạn mức 20
  for (let i = 1; i <= 19; i++) must(await admin.from('exams').insert({ teacher_id: uidR, title: 'Đề nền ' + i }), 'đề nền ' + i);
  const quotaRes = await Promise.all([1, 2, 3, 4].map((n) => tR.rpc('save_exam', { p_exam: { title: 'Đề hạn mức ' + n, questions: [] } })));
  const quotaOk = quotaRes.filter((r) => !r.error);
  const quotaRejected = quotaRes.filter((r) => r.error && String(r.error.message).includes('exam_quota_reached'));
  check('1c. 4 lượt tạo đề song song khi còn 1 lượt (19/20): đúng 1 thành công, 3 bị chặn exam_quota_reached',
    quotaOk.length === 1 && quotaRejected.length === 3, JSON.stringify(quotaRes.map((r) => r.error?.message ?? 'ok')));
  const rExams = must(await tR.from('exams').select('id'), 'exams R');
  check('1c. giáo viên R có đúng 20 đề', rExams.length === 20, String(rExams.length));
  await expectError('1c. chèn thẳng vào bảng exams khi đã đủ 20 đề bị chặn (không qua save_exam)',
    tR.from('exams').insert({ teacher_id: uidR, title: 'Chèn trực tiếp' }), 'exam_quota_reached');
  await expectError('1c. tạo thêm đề mới khi đã đủ 20 bị chặn', tR.rpc('save_exam', { p_exam: { title: 'Đề thứ 21', questions: [] } }), 'exam_quota_reached');
  check('1c. my_plan báo 20/20 và hết dùng thử', await (async () => { const p = must(await tR.rpc('my_plan'), 'my_plan R'); return p.exam_count === 20 && p.in_trial === false && p.exam_limit === 20; })());
  const editedId = must(await tR.rpc('save_exam', { p_exam: { id: rExams[0].id, title: 'Đã sửa khi đủ hạn mức', questions: [] } }), 'sửa đề khi đủ hạn mức');
  check('1d. sửa đề đã có khi đủ 20 đề và hết dùng thử vẫn được', editedId === rExams[0].id);
  must(await tR.from('exams').delete().eq('id', rExams[1].id), 'xóa đề R');
  must(await tR.rpc('save_exam', { p_exam: { title: 'Đề mới sau khi xóa', questions: [] } }), 'tạo đề sau khi xóa');
  check('1e. xóa 1 đề thì tạo được đề mới', must(await tR.rpc('my_plan'), 'my_plan R2').exam_count === 20);
  await expectError('1f. học sinh ẩn danh gọi my_plan bị từ chối not_teacher', s1.rpc('my_plan'), 'not_teacher');

  // Ngân hàng câu hỏi: chỉ chủ sở hữu đọc/ghi được
  const bankRow = must(await tQ.from('question_bank').insert({ teacher_id: uidQ, body: { text: 'Câu ngân hàng', type: 'multiple_choice' } }).select('id').single(), 'bank insert');
  check('ngân hàng: giáo viên ghi được câu của chính mình', Boolean(bankRow.id));
  const otherBank = must(await tR.from('question_bank').select('id').eq('teacher_id', uidQ), 'bank other read');
  check('ngân hàng: giáo viên khác không đọc được', otherBank.length === 0, String(otherBank.length));
  await expectError('ngân hàng: giáo viên khác không ghi được vào ngân hàng của người khác',
    tR.from('question_bank').insert({ teacher_id: uidQ, body: { text: 'Chen trom' } }), 'row-level security');
  const studentBank = must(await s1.from('question_bank').select('id'), 'bank student read');
  check('ngân hàng: học sinh không đọc được', studentBank.length === 0, String(studentBank.length));
  must(await tQ.from('question_bank').delete().eq('id', bankRow.id), 'bank delete');
  check('ngân hàng: chủ sở hữu xóa được câu', must(await tQ.from('question_bank').select('id').eq('id', bankRow.id), 'bank after delete').length === 0);

  // AI dùng chung: trừ lượt theo tháng, chặn học sinh, chặn khi hết lượt
  const ai1 = must(await tQ.rpc('ai_consume'), 'ai_consume giáo viên');
  check('AI dùng chung: giáo viên được trừ 1 lượt (1/30)', ai1.used === 1 && ai1.limit === 30, JSON.stringify(ai1));
  await expectError('AI dùng chung: học sinh ẩn danh không gọi được', s1.rpc('ai_consume'), 'not_teacher');
  for (let i = 2; i <= 30; i++) must(await tQ.rpc('ai_consume'), 'ai_consume ' + i);
  await expectError('AI dùng chung: hết 30 lượt trong tháng thì bị chặn ai_quota_reached', tQ.rpc('ai_consume'), 'ai_quota_reached');

  // Chế độ hiển thị kết quả sau nộp bài
  const setVisibility = (showSolutions, showItems) => tA.rpc('save_exam', { p_exam: { ...buildExam(ids, 'B'), showSolutionAfterSubmit: showSolutions, showItemResults: showItems } });
  must(await setVisibility(false, true), 'visibility marks');
  const marks = must(await s1.rpc('get_result', { p_attempt_id: st1.attempt_id }), 'get_result marks');
  check('chế độ chỉ đúng/sai: thấy từng câu nhưng không có đáp án hay lời giải',
    marks.items.length === 4 && marks.items.every((i) => i.answer_key === undefined && i.explanation === undefined) && !JSON.stringify(marks).includes('XYZ'));
  must(await setVisibility(false, false), 'visibility score');
  const scoreOnly = must(await s1.rpc('get_result', { p_attempt_id: st1.attempt_id }), 'get_result score');
  check('chế độ chỉ điểm: không có chi tiết từng câu, vẫn có tổng điểm',
    scoreOnly.items.length === 0 && scoreOnly.score === 4.5 && !JSON.stringify(scoreOnly).includes('XYZ'), JSON.stringify({ n: scoreOnly.items?.length, s: scoreOnly.score }));
  const scoreSubmit = must(await s1.rpc('submit_attempt', { p_attempt_id: st1.attempt_id }), 'submit score');
  check('chế độ chỉ điểm: nộp lại cũng không trả chi tiết', scoreSubmit.items.length === 0 && scoreSubmit.score === 4.5);
  const teacherDetail = must(await tA.rpc('get_attempt_detail', { p_attempt_id: st1.attempt_id }), 'detail score mode');
  check('chế độ chỉ điểm: giáo viên vẫn thấy đủ chi tiết', teacherDetail.items.length === 4 && teacherDetail.items[0].answer_key !== undefined);
  must(await setVisibility(true, true), 'visibility restore');
  const restored = must(await s1.rpc('get_result', { p_attempt_id: st1.attempt_id }), 'get_result restored');
  check('khôi phục chế độ đầy đủ: học sinh thấy lại đáp án', restored.items.length === 4 && restored.items.every((i) => i.answer_key !== undefined));

  // ---------- Gói Pro bằng mã kích hoạt ----------
  // tR: hết dùng thử và đã đủ 20 đề (mục 1c)
  await expectError('pro: giáo viên không tự tạo được mã', tR.rpc('create_license_code', { p_days: 30, p_note: 'x' }), 'permission denied');
  await expectError('pro: giáo viên không đọc được bảng license_codes', tR.from('license_codes').select('code'), 'permission denied');
  await expectError('pro: giáo viên không tự đặt được pro_until', tR.from('teachers').update({ pro_until: new Date(Date.now() + 86400_000).toISOString() }).eq('id', uidR).select(), 'permission denied');
  await expectError('pro: mã không tồn tại bị từ chối', tR.rpc('redeem_license', { p_code: 'EXL-AAAA-AAAA-AAAA' }), 'invalid_license');
  await expectError('pro: học sinh không đổi được mã', s1.rpc('redeem_license', { p_code: 'EXL-AAAA-AAAA-AAAA' }), 'not_teacher');
  const code = must(await admin.rpc('create_license_code', { p_days: 30, p_note: 'test ' + stamp }), 'create code');
  check('pro: mã có dạng EXL-XXXX-XXXX-XXXX', /^EXL(-[A-Z2-9]{4}){3}$/.test(code), code);
  // Đổi song song bằng hai giáo viên: đúng một người thành công. Nhập chữ thường, không gạch nối vẫn nhận.
  const typed = code.toLowerCase().replace(/-/g, ' ');
  const race = await Promise.all([tR.rpc('redeem_license', { p_code: typed }), tQ.rpc('redeem_license', { p_code: code })]);
  check('pro: một mã chỉ đổi được một lần dù gọi song song',
    race.filter((r) => !r.error).length === 1 && race.filter((r) => r.error?.message.includes('invalid_license')).length === 1,
    JSON.stringify(race.map((r) => r.error?.message ?? 'ok')));
  const winner = race[0].error ? tQ : tR;
  const proPlan = must(await winner.rpc('my_plan'), 'my_plan pro');
  const daysLeft = (Date.parse(proPlan.pro_until) - Date.now()) / 86400_000;
  check('pro: my_plan báo is_pro, còn khoảng 30 ngày, AI 300 lượt', proPlan.is_pro === true && daysLeft > 29.9 && daysLeft <= 30 && proPlan.ai_limit === 300, JSON.stringify(proPlan));
  const code2 = must(await admin.rpc('create_license_code', { p_days: 30, p_note: 'gia hạn' }), 'create code 2');
  const extended = must(await winner.rpc('redeem_license', { p_code: code2 }), 'redeem 2');
  check('pro: đổi mã lần nữa thì cộng dồn thời hạn', (Date.parse(extended.pro_until) - Date.now()) / 86400_000 > 59.9, extended.pro_until);
  // Pro bỏ qua hạn mức đề; hết hạn thì quay về gói miễn phí và không mất dữ liệu
  must(await admin.from('teachers').update({ pro_until: new Date(Date.now() + 86400_000).toISOString() }).eq('id', uidR), 'pro R');
  must(await tR.rpc('save_exam', { p_exam: { title: 'Đề thứ 21 khi Pro', questions: [] } }), 'pro vượt hạn mức');
  must(await admin.from('teachers').update({ pro_until: past }).eq('id', uidR), 'pro R hết hạn');
  await expectError('pro: hết hạn thì bị chặn tạo đề mới', tR.rpc('save_exam', { p_exam: { title: 'Đề thứ 22', questions: [] } }), 'exam_quota_reached');
  check('pro: hết hạn không mất đề đã có', must(await tR.from('exams').select('id'), 'exams R after').length === 21);
  must(await admin.from('teachers').update({ pro_until: new Date(Date.now() + 86400_000).toISOString() }).eq('id', uidQ), 'pro Q');
  check('pro: AI dùng chung tăng lên 300 lượt sau khi nâng cấp', must(await tQ.rpc('ai_consume'), 'ai pro').used === 31);

  // ---------- Đảo đáp án và đảo câu theo phần ----------
  const mc = (i) => ({ type: 'multiple_choice', points: 1, body: { text: 'Câu MC ' + i, options: ['w' + i, 'x' + i, 'y' + i, 'z' + i] }, answer: 'C' });
  const shufId = must(await tA.rpc('save_exam', { p_exam: {
    title: 'Đề đảo ' + stamp, durationMinutes: 30, isPublished: true, shuffleOptions: true, shuffleQuestions: true, showSolutionAfterSubmit: true,
    questions: [...Array.from({ length: 12 }, (_, i) => mc(i)),
      { type: 'short_answer', points: 1, body: { text: 'SA 1' }, answer: '1' },
      { type: 'short_answer', points: 1, body: { text: 'SA 2' }, answer: '2' }],
  } }), 'save shuffle');
  const shufAsg = must(await tA.rpc('assign_exam', { p_exam_id: shufId, p_class_id: classA.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 1 }), 'assign shuffle');
  const sh = must(await s1.rpc('start_attempt', { p_assignment_id: shufAsg, p_option_keys: true }), 'start shuffle');
  const shMc = sh.questions.filter((q) => q.type === 'multiple_choice');
  check('đảo: mỗi câu trắc nghiệm có optionKeys là hoán vị A-D',
    shMc.length === 12 && shMc.every((q) => [...q.body.optionKeys].sort().join('') === 'ABCD'));
  check('đảo: phương án đi đúng theo optionKeys', shMc.every((q) => {
    const i = q.body.text.split(' ').pop();
    return q.body.optionKeys.every((k, pos) => q.body.options[pos] === 'wxyz'['ABCD'.indexOf(k)] + i);
  }));
  check('đảo: các câu có hoán vị riêng (không dùng chung một hoán vị)', new Set(shMc.map((q) => q.body.optionKeys.join(''))).size > 1);
  check('đảo: câu được đảo trong từng phần, trắc nghiệm vẫn đứng trước điền đáp số',
    sh.questions.slice(0, 12).every((q) => q.type === 'multiple_choice') && sh.questions.slice(12).every((q) => q.type === 'short_answer'));
  check('đảo: đề gửi học sinh không chứa đáp án', !JSON.stringify(sh).includes('"answer"'));
  const again = must(await s1.rpc('start_attempt', { p_assignment_id: shufAsg, p_option_keys: true }), 'resume shuffle');
  check('đảo: tải lại trang giữ nguyên thứ tự câu và phương án', JSON.stringify(again.questions) === JSON.stringify(sh.questions));
  // Học sinh bấm vào phương án có nội dung đúng (y_i, khóa gốc C) ở bất kỳ vị trí nào
  const picks = Object.fromEntries(shMc.map((q) => [q.id, q.body.optionKeys[q.body.options.findIndex((o) => o.startsWith('y'))]]));
  must(await s1.rpc('save_progress', { p_attempt_id: sh.attempt_id, p_answers: picks }), 'save shuffle');
  const shRes = must(await s1.rpc('submit_attempt', { p_attempt_id: sh.attempt_id }), 'submit shuffle');
  check('đảo: chấm đúng theo nội dung học sinh chọn (12/14)', shRes.score === 12 && shRes.max_score === 14, JSON.stringify({ s: shRes.score, m: shRes.max_score }));
  check('đảo: kết quả trả option_keys đúng thứ tự đã hiển thị',
    shRes.items.filter((i) => i.type === 'multiple_choice').every((i) => JSON.stringify(i.option_keys) === JSON.stringify(shMc.find((q) => q.id === i.question_id).body.optionKeys)));

  check('đảo: kết quả có thứ tự câu học sinh đã thấy',
    JSON.stringify(shRes.question_order) === JSON.stringify(sh.questions.map((q) => q.id)));

  // ---------- Giáo viên B: không được đụng vào dữ liệu của A ----------
  const tB = mk();
  must(await tB.auth.signUp({ email: 'tb' + stamp + '@example.test', password: PW }), 'signup B');
  const uidB = (await tB.auth.getUser()).data.user.id;
  check('giáo viên B không thấy đề của A', (await tB.from('exams').select('id').eq('id', examId)).data.length === 0);
  check('giáo viên B không thấy bài nộp của A', (await tB.from('attempts').select('id')).data.length === 0);
  check('giáo viên B không thấy học sinh của lớp A', (await tB.from('enrollments').select('id').eq('class_id', classA.id)).data.length === 0);
  await expectError('giáo viên B không sửa được đề của A', tB.rpc('save_exam', { p_exam: { id: examId, title: 'hack', questions: [] } }), 'exam_not_found');
  await expectError('giáo viên B không xem được chi tiết bài nộp của A', tB.rpc('get_attempt_detail', { p_attempt_id: st1.attempt_id }), 'not_found');
  await expectError('giáo viên B không xem được thống kê của A', tB.rpc('exam_stats', { p_exam_id: examId }), 'not_found');
  await expectError('giáo viên B không giao được đề của A', tB.rpc('assign_exam', { p_exam_id: examId, p_class_id: classA.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 1 }), 'not_found');
  check('giáo viên A thấy đúng 1 học sinh đã vào lớp', (await tA.from('enrollments').select('id').eq('class_id', classA.id)).data.length === 1);

  // ---------- Học sinh ẩn danh không được thành giáo viên ----------
  const s1Teacher = await admin.from('teachers').select('id').eq('id', uidS1);
  check('tài khoản ẩn danh không tạo hồ sơ giáo viên', s1Teacher.data.length === 0);
  await expectError('học sinh không tạo được đề', s1.rpc('save_exam', { p_exam: { title: 'x', questions: [] } }), 'violates');

  // ---------- Học sinh S2: nộp quá giờ, chống lấy bài của người khác ----------
  const s2 = mk();
  must(await s2.auth.signInAnonymously(), 'anon S2');
  must(await s2.rpc('join_class', { p_code: classA.join_code, p_name: 'Trần Thị B', p_info: '12A1' }), 'join S2');
  const st3 = must(await s2.rpc('start_attempt', { p_assignment_id: asg }), 'start S2');
  check('học sinh khác không xem được kết quả của S1', (await s2.rpc('get_result', { p_attempt_id: st1.attempt_id })).error !== null);
  await admin.from('attempts').update({ deadline: past }).eq('id', st3.attempt_id);
  await expectError('không lưu tiến độ sau giờ làm bài', s2.rpc('save_progress', { p_attempt_id: st3.attempt_id, p_answers: {} }), 'deadline_passed');
  const r3 = must(await s2.rpc('submit_attempt', { p_attempt_id: st3.attempt_id }), 'submit S2 expired');
  check('nộp sau giờ vẫn được chấm theo đáp án đã lưu (0 điểm)', r3.score === 0, String(r3.score));

  // ---------- Lớp và đề đã đóng ----------
  const pastAsg = must(await tA.rpc('assign_exam', { p_exam_id: examId, p_class_id: classA2.id, p_opens_at: null, p_closes_at: past, p_max_attempts: 1 }), 'assign closed');
  const s3 = mk();
  must(await s3.auth.signInAnonymously(), 'anon S3');
  must(await s3.rpc('join_class', { p_code: classA2.join_code, p_name: 'Lê Văn C', p_info: '12A2' }), 'join S3');
  const mine3 = must(await s3.rpc('my_assignments'), 'my_assignments S3');
  check('đề đã đóng hiển thị trạng thái closed và không cho làm', mine3[0].status === 'closed' && mine3[0].can_start === false);
  await expectError('không bắt đầu được đề đã đóng', s3.rpc('start_attempt', { p_assignment_id: pastAsg }), 'closed');

  // Ghi nhận rời tab trên lượt đang làm của S2
  const st4 = must(await s2.rpc('start_attempt', { p_assignment_id: asg }), 'start S2 #2');
  must(await s2.rpc('log_tab_switch', { p_attempt_id: st4.attempt_id }), 'tab switch');
  const t4 = must(await admin.from('attempts').select('tab_switches').eq('id', st4.attempt_id).single(), 'tab row');
  check('ghi nhận số lần rời tab', t4.tab_switches === 1, String(t4.tab_switches));

  // Quyền xem kết quả của chính mình
  const own = must(await s1.rpc('get_result', { p_attempt_id: st1.attempt_id }), 'own result');
  check('học sinh xem lại kết quả của mình (4.5 sau khi chấm lại đúng)', own.score === 4.5, String(own.score));

  // Trang học sinh bản cũ (không gửi p_option_keys) không được nhận đề đảo đáp án, vì sẽ bị chấm sai
  const join = async (name) => {
    const s = mk();
    must(await s.auth.signInAnonymously(), 'anon ' + name);
    must(await s.rpc('join_class', { p_code: classA.join_code, p_name: name, p_info: '' }), 'join ' + name);
    return s;
  };
  const sOld = await join('Trang cũ');
  const oldView = must(await sOld.rpc('start_attempt', { p_assignment_id: shufAsg }), 'start old client');
  check('trang cũ: nhận phương án theo thứ tự gốc',
    oldView.questions.filter((q) => q.type === 'multiple_choice').every((q) => !q.body.optionKeys && q.body.options[0].startsWith('w')));
  const sNew = await join('Trang mới');
  must(await sNew.rpc('start_attempt', { p_assignment_id: shufAsg, p_option_keys: true }), 'start new client');
  await expectError('start_attempt không cấp cho người chưa đăng nhập', mk().rpc('start_attempt', { p_assignment_id: shufAsg }), 'permission denied');
  await expectError('trang cũ: không làm tiếp được lượt đã đảo đáp án', sNew.rpc('start_attempt', { p_assignment_id: shufAsg }), 'client_outdated');

  // ---------- Câu dùng chung dữ kiện đi thành cụm khi đảo ----------
  const link = (type, text, answer) => ({ type, points: 1, answer,
    body: type === 'multiple_choice' ? { text, options: ['w', 'x', 'y', 'z'] } : { text } });
  const groupTexts = ['M1', 'M2', 'Cho hình chóp S.ABCD.', 'Thể tích khối chóp ở Câu 3 là', 'Ở câu 3, khoảng cách là', 'M6', 'M7', 'Câu lạc bộ có 2 người'];
  const groupId = must(await tA.rpc('save_exam', { p_exam: {
    title: 'Đề cụm ' + stamp, durationMinutes: 30, isPublished: true, shuffleQuestions: true,
    questions: [...groupTexts.map((t) => link('multiple_choice', t, 'A')),
      link('short_answer', 'S1', '1'), link('short_answer', 'Dùng kết quả ở Câu 1.', '1'), link('short_answer', 'S3', '1'), link('short_answer', 'S4', '1')],
  } }), 'save group');
  const groupAsg = must(await tA.rpc('assign_exam', { p_exam_id: groupId, p_class_id: classA.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 8 }), 'assign group');
  const sGroup = await join('Cụm');
  const runs = [];
  for (let n = 0; n < 8; n++) {
    const a = must(await sGroup.rpc('start_attempt', { p_assignment_id: groupAsg, p_option_keys: true }), 'start group ' + n);
    runs.push(a.questions);
    must(await sGroup.rpc('submit_attempt', { p_attempt_id: a.attempt_id }), 'submit group ' + n);
  }
  const textsOf = (qs) => qs.map((q) => q.body.text);
  check('cụm: câu tham chiếu đứng liền sau câu gốc, đúng thứ tự', runs.every((qs) => {
    const t = textsOf(qs), at = t.indexOf(groupTexts[2]);
    return t[at + 1] === groupTexts[3] && t[at + 2] === groupTexts[4];
  }), JSON.stringify(textsOf(runs[0])));
  check('cụm: đánh số theo từng phần vẫn nối đúng (Câu 1 của phần trả lời ngắn)', runs.every((qs) => {
    const t = textsOf(qs);
    return t[t.indexOf('S1') + 1] === 'Dùng kết quả ở Câu 1.';
  }));
  check('cụm: cả cụm vẫn đổi vị trí giữa các lượt', new Set(runs.map((qs) => textsOf(qs).indexOf(groupTexts[2]))).size > 1);
  check('cụm: thứ tự các phần giữ nguyên', runs.every((qs) => qs.slice(0, 8).every((q) => q.type === 'multiple_choice')));
  check('cụm: mỗi câu kèm vị trí gốc để đánh lại số tham chiếu',
    runs.every((qs) => qs.every((q) => textsOf(qs).length === 12 && Number.isInteger(q.position)) && qs.find((q) => q.body.text === groupTexts[2]).position === 3));

  // ---------- SQL nhận diện cụm giống hệt trình duyệt ----------
  const { REF_CASES } = await import('./ref-cases.mjs');
  const wrong = [];
  for (const [n, c] of REF_CASES.entries()) {
    const id = must(await tA.rpc('save_exam', { p_exam: { title: 'Ca ' + n + ' ' + stamp,
      questions: c.qs.map(([type, text]) => ({ type, points: 1, answer: 'A', body: { text } })) } }), 'save case ' + n);
    const res = await admin.rpc('_question_blocks', { p_exam_id: id });
    const ids = must(await tA.from('questions').select('id').eq('exam_id', id).order('position'), 'case ids').map((q) => q.id);
    const got = res.error ? res.error.message
      : ids.map((qid) => res.data.find((r) => r.question_id === qid).block - 1);
    if (JSON.stringify(got) !== JSON.stringify(c.expected)) wrong.push(c.name + ' → ' + JSON.stringify(got));
  }
  check('cụm: SQL cho đúng kết quả mong đợi trên mọi ca', !wrong.length, wrong.join(' | '));

  // ---------- Phân tích câu hỏi sau khi nộp bài ----------
  const tI = mk();
  must(await tI.auth.signUp({ email: 'ti' + stamp + '@example.test', password: PW }), 'signup I');
  const uidI = (await tI.auth.getUser()).data.user.id;
  const iA = must(await tI.from('classes').insert({ teacher_id: uidI, name: 'PT A' }).select().single(), 'class iA');
  const iB = must(await tI.from('classes').insert({ teacher_id: uidI, name: 'PT B' }).select().single(), 'class iB');
  const iQuestions = [
    { type: 'multiple_choice', points: 1, body: { text: 'Câu chọn phương án', options: ['1', '2', '3', '4'] }, answer: 'B' },
    { type: 'true_false', points: 1, body: { text: 'Câu đúng sai', subItems: ['a', 'b', 'c', 'd'].map((key) => ({ key, text: key })) }, answer: { a: true, b: false, c: true, d: false } },
    { type: 'short_answer', points: 1, body: { text: 'Câu điền đáp số' }, answer: '1/3' },
    { type: 'essay', points: 2, body: { text: 'Câu tự luận' }, answer: null },
  ];
  const iExam = { title: 'Phân tích ' + stamp, shuffleOptions: true, isPublished: true, questions: iQuestions };
  const examI = must(await tI.rpc('save_exam', { p_exam: iExam }), 'save exam I');
  const iIds = must(await tI.from('questions').select('id').eq('exam_id', examI).order('position'), 'ids I').map((r) => r.id);
  const asgI = {};
  for (const c of [iA, iB]) {
    asgI[c.id] = must(await tI.rpc('assign_exam', { p_exam_id: examI, p_class_id: c.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 2 }), 'assign I');
  }
  const pupil = async (name, klass) => {
    const s = mk();
    must(await s.auth.signInAnonymously(), 'anon ' + name);
    must(await s.rpc('join_class', { p_code: klass.join_code, p_name: name, p_info: '' }), 'join ' + name);
    return s;
  };
  const take = async (s, klass, [mc, tf, short], submit = true) => {
    const a = must(await s.rpc('start_attempt', { p_assignment_id: asgI[klass.id], p_option_keys: true }), 'start I');
    const answers = {};
    if (mc !== undefined) answers[iIds[0]] = mc;
    if (tf !== undefined) answers[iIds[1]] = tf;
    if (short !== undefined) answers[iIds[2]] = short;
    must(await s.rpc('save_progress', { p_attempt_id: a.attempt_id, p_answers: answers }), 'save I');
    if (submit) must(await s.rpc('submit_attempt', { p_attempt_id: a.attempt_id }), 'submit I');
  };
  const right = { a: true, b: false, c: true, d: false };
  const p1 = await pupil('PT1', iA);
  await take(p1, iA, ['B', right, '1/3']);
  await take(await pupil('PT2', iA), iA, ['C', { ...right, a: false }, '0,5']);
  await take(await pupil('PT3', iA), iA, ['C', { a: true }, '0.5']);
  await take(await pupil('PT4', iB), iB, []);
  await take(p1, iA, ['A', right, '1/3']); // lượt 2 của PT1 không được tính
  await take(await pupil('PT5', iA), iA, ['D', right, '9'], false); // chưa nộp

  const analysis = async (classId = null) => must(await tI.rpc('item_analysis', { p_exam_id: examI, p_class_id: classId }), 'item_analysis');
  const d = await analysis();
  const [iq1, iq2, iq3] = d.questions;
  const choice = (all, upper) => ({ all, upper });
  const same = (a, b) => ['A', 'B', 'C', 'D', 'blank'].every((l) => a[l]?.all === b[l].all && a[l]?.upper === b[l].upper);
  check('phân tích: chỉ lượt đầu, bỏ bài chưa nộp', d.students === 4 && d.group_size === 2, JSON.stringify([d.students, d.group_size]));
  check('phân tích: bỏ câu tự luận', d.questions.length === 3 && iq1.type === 'multiple_choice' && iq3.type === 'short_answer');
  check('phân tích: đếm theo phương án gốc', same(iq1.choices, { A: choice(0, 0), B: choice(1, 1), C: choice(2, 1), D: choice(0, 0), blank: choice(1, 0) }), JSON.stringify(iq1.choices));
  check('phân tích: tỉ lệ đúng và nhóm cao/thấp', iq1.key === 'B' && iq1.rate === 0.25 && iq1.upper_rate === 0.5 && iq1.lower_rate === 0 && iq2.rate === 0.4 && iq2.upper_size === 2, JSON.stringify([iq1.key, iq1.rate, iq1.upper_rate, iq1.lower_rate, iq2.rate, iq2.upper_size]));
  check('phân tích: ý bỏ trống không tính là chọn ngược', iq2.items[0].key === 'a' && iq2.items[0].opposite === 1 && iq2.items[0].opposite_upper === 1 && iq2.items[1].opposite === 0, JSON.stringify(iq2.items));
  check('phân tích: gộp 0,5 và 0.5', iq3.correct === 1 && iq3.wrong.length === 1 && iq3.wrong[0].count === 2, JSON.stringify([iq3.correct, iq3.wrong]));
  const onlyA = await analysis(iA.id);
  const onlyB = await analysis(iB.id);
  check('phân tích: lọc theo lớp', onlyA.students === 3 && onlyA.questions[0].choices.blank.all === 0 && onlyB.students === 1, JSON.stringify([onlyA.students, onlyB.students]));

  must(await tI.rpc('save_exam', { p_exam: { ...iExam, id: examI, questions: [
    ...iQuestions.map((q, i) => ({ ...q, id: iIds[i] })),
    { type: 'multiple_choice', points: 1, body: { text: 'Câu thêm sau', options: ['1', '2', '3', '4'] }, answer: 'A' },
  ] } }), 'add question I');
  const added = (await analysis()).questions.at(-1);
  check('phân tích: câu thêm sau không tính người chưa thấy', added.students === 0 && added.rate === null, JSON.stringify(added));
  await expectError('phân tích: giáo viên khác không xem được', tB.rpc('item_analysis', { p_exam_id: examI }), 'not_found');
  await expectError('phân tích: học sinh không xem được', p1.rpc('item_analysis', { p_exam_id: examI }), 'not_found');
  await expectError('phân tích: chưa đăng nhập không gọi được', mk().rpc('item_analysis', { p_exam_id: examI }), 'permission denied');
  // ---------- Quyền lợi Pro: phân tích câu hỏi và thống kê sửa sai ----------
  const gated = [['phân tích câu hỏi', 'item_analysis'], ['thống kê sửa sai', 'redo_stats']];
  const gate = (name) => tI.rpc(name, { p_exam_id: examI, p_class_id: null });
  const setPlan = async (patch) => must(await admin.from('teachers').update(patch).eq('id', uidI), 'gói I');
  await setPlan({ trial_started_at: new Date(Date.now() - 8 * 86400_000).toISOString() });
  for (const [label, name] of gated) {
    await expectError('pro: ' + label + ' bị khóa khi hết dùng thử', gate(name), 'pro_required');
    await expectError('pro: ' + label + ' của người khác vẫn báo không tìm thấy', tB.rpc(name, { p_exam_id: examI, p_class_id: null }), 'not_found');
  }
  check('pro: tỉ lệ đúng từng câu vẫn miễn phí', !(await tI.rpc('exam_stats', { p_exam_id: examI })).error);
  for (const [label, name] of [['phân tích', '_item_analysis_full'], ['sửa sai', '_redo_stats_full']]) {
    await expectError('pro: không gọi thẳng được hàm ' + label + ' phía sau', gate(name), 'permission denied');
  }
  await setPlan({ pro_until: new Date(Date.now() + 86400_000).toISOString() });
  for (const [label, name] of gated) check('pro: có gói thì xem được ' + label, !(await gate(name)).error);
  await setPlan({ pro_until: new Date(Date.now() - 1000).toISOString() });
  await expectError('pro: hết hạn gói thì khóa lại', gate('item_analysis'), 'pro_required');

  await admin.auth.admin.deleteUser(uidI);

  // ---------- Tài khoản học sinh ----------
  const tS = mk();
  must(await tS.auth.signUp({ email: 'ts' + stamp + '@example.test', password: PW }), 'signup S teacher');
  const uidTS = (await tS.auth.getUser()).data.user.id;
  const sClass = must(await tS.from('classes').insert({ teacher_id: uidTS, name: 'TK 12' }).select().single(), 'class S');
  const sExam = must(await tS.rpc('save_exam', { p_exam: { title: 'Đề tài khoản ' + stamp, isPublished: true, questions: [
    { type: 'multiple_choice', points: 1, body: { text: 'Chọn B', options: ['1', '2', '3', '4'] }, answer: 'B' }] } }), 'save S');
  const sAsg = must(await tS.rpc('assign_exam', { p_exam_id: sExam, p_class_id: sClass.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 3 }), 'assign S');
  const anonUser = async () => {
    const c = mk();
    must(await c.auth.signInAnonymously(), 'anon account');
    return c;
  };
  const dev1 = await anonUser();
  must(await dev1.rpc('join_class', { p_code: sClass.join_code, p_name: 'Trần Thị B', p_info: '' }), 'join dev1');
  const a1 = must(await dev1.rpc('start_attempt', { p_assignment_id: sAsg }), 'start dev1');
  must(await dev1.rpc('submit_attempt', { p_attempt_id: a1.attempt_id }), 'submit dev1');
  const uname = 'hs.' + stamp;
  const email = uname + '@hocsinh.examlite.invalid';
  const uid1 = (await dev1.auth.getUser()).data.user.id;

  await expectError('tài khoản: tên không hợp lệ', dev1.rpc('create_student_account', { p_username: 'a b', p_password: 'matkhau1' }), 'invalid_username');
  await expectError('tài khoản: tên quá ngắn', dev1.rpc('create_student_account', { p_username: 'ab', p_password: 'matkhau1' }), 'invalid_username');
  await expectError('tài khoản: mật khẩu ngắn', dev1.rpc('create_student_account', { p_username: uname, p_password: '12345' }), 'weak_password');
  await expectError('tài khoản: mật khẩu quá dài', dev1.rpc('create_student_account', { p_username: uname, p_password: 'x'.repeat(73) }), 'weak_password');
  const made = must(await dev1.rpc('create_student_account', { p_username: '  ' + uname.toUpperCase() + ' ', p_password: 'matkhau1' }), 'create account');
  check('tài khoản: tên được chuẩn hoá chữ thường', made === uname, made);
  await expectError('tài khoản: phiên đã có tài khoản không tạo thêm', dev1.rpc('create_student_account', { p_username: uname + 'x', p_password: 'matkhau1' }), 'not_anonymous');
  await expectError('tài khoản: giáo viên không tạo được', tS.rpc('create_student_account', { p_username: uname + 't', p_password: 'matkhau1' }), 'not_anonymous');
  await expectError('tài khoản: chưa đăng nhập không gọi được', mk().rpc('create_student_account', { p_username: uname + 'z', p_password: 'matkhau1' }), 'permission denied');
  await expectError('tài khoản: trùng tên', (await anonUser()).rpc('create_student_account', { p_username: uname, p_password: 'matkhau1' }), 'username_taken');

  const dev2 = mk();
  const login = await dev2.auth.signInWithPassword({ email, password: 'matkhau1' });
  check('tài khoản: đăng nhập trên máy khác, đúng người', !login.error && login.data.user.id === uid1, login.error?.message);
  const seen = must(await dev2.rpc('my_assignments'), 'assignments dev2');
  check('tài khoản: máy khác thấy đề và lượt đã làm', seen.length === 1 && seen[0].attempts_used === 1 && seen[0].last_attempt_id === a1.attempt_id, JSON.stringify(seen));
  check('tài khoản: máy khác xem được kết quả cũ', !(await dev2.rpc('get_result', { p_attempt_id: a1.attempt_id })).error);
  check('tài khoản: sai mật khẩu bị từ chối', !!(await mk().auth.signInWithPassword({ email, password: 'sai-mat-khau' })).error);
  check('tài khoản: không trở thành giáo viên', must(await admin.from('teachers').select('id').eq('id', uid1), 'teacher row S').length === 0);
  await expectError('tài khoản: học sinh không lưu được đề', dev2.rpc('save_exam', { p_exam: { title: 'x', questions: [] } }), 'exams_teacher_id_fkey');
  check('tài khoản: học sinh không đọc được đáp án', (await dev2.from('question_keys').select('question_id')).data.length === 0);
  await admin.auth.admin.deleteUser(uid1);
  await admin.auth.admin.deleteUser(uidTS);

  // ---------- Làm lại câu sai ----------
  {
    const tR = mk();
    must(await tR.auth.signUp({ email: 'redo' + stamp + '@example.test', password: PW }), 'signup redo teacher');
    const tRid = (await tR.auth.getUser()).data.user.id;
    const cls = must(await tR.from('classes').insert({ teacher_id: tRid, name: 'Lớp sửa sai' }).select().single(), 'class R');
    const cls2 = must(await tR.from('classes').insert({ teacher_id: tRid, name: 'Lớp khác' }).select().single(), 'class R2');
    const exam = must(await tR.rpc('save_exam', { p_exam: buildExam() }), 'save R');
    const rows = must(await tR.from('questions').select('id, type').eq('exam_id', exam), 'questions R');
    const q = Object.fromEntries(rows.map((r) => [r.type, r.id]));
    const asg = must(await tR.rpc('assign_exam', { p_exam_id: exam, p_class_id: cls.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 3 }), 'assign R');

    const hs = mk();
    must(await hs.auth.signInAnonymously(), 'anon R1');
    must(await hs.rpc('join_class', { p_code: cls.join_code, p_name: 'Sửa Sai', p_info: '' }), 'join R');
    const first = must(await hs.rpc('start_attempt', { p_assignment_id: asg }), 'start R1').attempt_id;
    await expectError('sửa sai: chưa nộp thì chưa xem được', hs.rpc('get_redo', { p_attempt_id: first }), 'not_submitted');
    must(await hs.rpc('save_progress', { p_attempt_id: first, p_answers: {
      [q.multiple_choice]: 'A',
      [q.true_false]: { a: true, b: true, c: true, d: false },
      [q.short_answer]: '2,33',
      [q.essay]: 'bài làm',
    } }), 'save R1');
    must(await hs.rpc('submit_attempt', { p_attempt_id: first }), 'submit R1');

    const redo = must(await hs.rpc('get_redo', { p_attempt_id: first }), 'get_redo');
    check('sửa sai: chỉ gồm câu sai, không có tự luận', redo.allowed === true && redo.items.length === 2
      && redo.items.every((i) => [q.multiple_choice, q.true_false].includes(i.question_id) && i.tries === 0 && i.fixed === false && i.reason === null), JSON.stringify(redo));
    check('sửa sai: get_redo không trả đáp án', !/answer|explanation/.test(JSON.stringify(redo)));

    const answer = (client, attempt, question, value) => client.rpc('submit_redo', { p_attempt_id: attempt, p_question_id: question, p_answer: value });
    await expectError('sửa sai: câu đã đúng không làm lại', answer(hs, first, q.short_answer, '2,33'), 'not_in_redo');
    await expectError('sửa sai: câu tự luận không làm lại', answer(hs, first, q.essay, 'x'), 'not_in_redo');
    await expectError('sửa sai: câu trả lời quá dài bị từ chối', answer(hs, first, q.multiple_choice, 'B'.repeat(5000)), 'answers_too_large');
    const wrongTry = must(await answer(hs, first, q.multiple_choice, 'C'), 'redo wrong');
    const rightTry = must(await answer(hs, first, q.multiple_choice, 'B'), 'redo right');
    check('sửa sai: server chấm và đếm lượt thử', wrongTry.correct === false && wrongTry.tries === 1 && rightTry.correct === true && rightTry.tries === 2, JSON.stringify([wrongTry, rightTry]));
    const tfPart = must(await answer(hs, first, q.true_false, { a: true, b: true, c: true, d: false }), 'redo tf');
    check('sửa sai: đúng/sai phải đúng cả bốn ý', tfPart.correct === false);

    must(await hs.rpc('set_redo_reason', { p_attempt_id: first, p_question_id: q.multiple_choice, p_reason: 'careless' }), 'reason');
    await expectError('sửa sai: lý do lạ bị từ chối', hs.rpc('set_redo_reason', { p_attempt_id: first, p_question_id: q.multiple_choice, p_reason: 'bogus' }), 'invalid_reason');
    await expectError('sửa sai: không ghi lý do cho câu đúng', hs.rpc('set_redo_reason', { p_attempt_id: first, p_question_id: q.short_answer, p_reason: 'time' }), 'not_in_redo');
    const after = must(await hs.rpc('get_redo', { p_attempt_id: first }), 'get_redo 2');
    const mcState = after.items.find((i) => i.question_id === q.multiple_choice);
    check('sửa sai: lưu trạng thái đã sửa và lý do', mcState.fixed === true && mcState.tries === 2 && mcState.reason === 'careless', JSON.stringify(mcState));

    const hs2 = mk();
    must(await hs2.auth.signInAnonymously(), 'anon R2');
    await expectError('sửa sai: không xem được bài người khác', hs2.rpc('get_redo', { p_attempt_id: first }), 'attempt_not_found');
    await expectError('sửa sai: không trả lời hộ bài người khác', answer(hs2, first, q.multiple_choice, 'B'), 'attempt_not_found');
    await expectError('sửa sai: khách chưa đăng nhập bị từ chối', mk().rpc('get_redo', { p_attempt_id: first }), 'permission denied');
    const direct = await hs.from('redo_items').select('*');
    check('sửa sai: học sinh không đọc trực tiếp bảng', !!direct.error || direct.data.length === 0, JSON.stringify(direct.data));
    const forged = await hs.from('redo_items').insert({ student_id: tRid, question_id: q.essay });
    check('sửa sai: học sinh không ghi trực tiếp bảng', !!forged.error);

    const statsOf = async (classId = null) => must(await tR.rpc('redo_stats', { p_exam_id: exam, p_class_id: classId }), 'redo_stats');
    const stats = await statsOf();
    const statMc = stats.questions.find((x) => x.question_id === q.multiple_choice);
    const statTf = stats.questions.find((x) => x.question_id === q.true_false);
    check('thống kê sửa sai: đề công bố lời giải thì đang mở', stats.open === true);
    check('thống kê sửa sai theo câu', stats.questions.length === 2 && statMc.wrong === 1 && statMc.fixed === 1 && statMc.reasons.careless === 1 && statTf.wrong === 1 && statTf.fixed === 0, JSON.stringify(stats));
    check('thống kê sửa sai theo bài nộp', stats.attempts.length === 1 && stats.attempts[0].attempt_id === first && stats.attempts[0].wrong === 2 && stats.attempts[0].fixed === 1, JSON.stringify(stats.attempts));
    const otherClass = await statsOf(cls2.id);
    check('thống kê sửa sai lọc theo lớp', otherClass.questions.length === 0 && otherClass.attempts.length === 0);
    await expectError('thống kê sửa sai: giáo viên khác không xem được', tB.rpc('redo_stats', { p_exam_id: exam, p_class_id: null }), 'not_found');
    await expectError('thống kê sửa sai: học sinh không xem được', hs.rpc('redo_stats', { p_exam_id: exam, p_class_id: null }), 'not_found');

    // Lượt 2 lại sai câu trắc nghiệm: phải sửa lại
    const second = must(await hs.rpc('start_attempt', { p_assignment_id: asg }), 'start R2').attempt_id;
    must(await hs.rpc('submit_attempt', { p_attempt_id: second }), 'submit R2');
    const redo2 = must(await hs.rpc('get_redo', { p_attempt_id: second }), 'get_redo lượt 2');
    check('sửa sai: câu bỏ trống tính là sai, lượt mới phải sửa lại', redo2.items.length === 3 && redo2.items.every((i) => i.fixed === false), JSON.stringify(redo2));

    // Đề chỉ hiện đúng/sai: chỉ làm lại được khi mọi đợt giao đã đóng
    const allowed = async () => must(await hs.rpc('get_redo', { p_attempt_id: first }), 'allowed');
    must(await tR.from('exams').update({ show_solutions_after_submit: false }).eq('id', exam), 'hide solutions');
    const hidden = await allowed();
    check('sửa sai: đề chưa đóng và ẩn lời giải thì chưa cho làm lại', hidden.allowed === false && hidden.items.length === 0, JSON.stringify(hidden));
    await expectError('sửa sai: không dò đáp án khi đề chưa đóng', answer(hs, first, q.multiple_choice, 'B'), 'redo_not_allowed');
    await expectError('sửa sai: không ghi lý do khi chưa cho làm lại', hs.rpc('set_redo_reason', { p_attempt_id: first, p_question_id: q.multiple_choice, p_reason: 'time' }), 'redo_not_allowed');
    check('thống kê sửa sai: báo đề đang chưa cho làm lại', (await statsOf()).open === false);
    // Giáo viên đóng đề sớm khi còn bạn đang làm dở: hạn của lượt đó không rút ngắn theo
    must(await hs2.rpc('join_class', { p_code: cls.join_code, p_name: 'Còn Đang Thi', p_info: '' }), 'join R2');
    const busy = must(await hs2.rpc('start_attempt', { p_assignment_id: asg }), 'start busy').attempt_id;
    must(await tR.from('exam_assignments').update({ closes_at: past }).eq('id', asg), 'close');
    check('sửa sai: còn bạn đang làm dở thì chưa cho dò đáp án', (await allowed()).allowed === false && (await statsOf()).open === false);
    await expectError('sửa sai: không trả lời lại khi còn bạn đang thi', answer(hs, first, q.multiple_choice, 'B'), 'redo_not_allowed');
    must(await hs2.rpc('submit_attempt', { p_attempt_id: busy }), 'submit busy');
    check('sửa sai: đề đã đóng và không còn ai đang làm thì cho', (await allowed()).allowed === true && (await statsOf()).open === true);
    const asg2 = must(await tR.rpc('assign_exam', { p_exam_id: exam, p_class_id: cls2.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 1 }), 'assign R2');
    check('sửa sai: còn lớp khác đang làm thì chưa cho', (await allowed()).allowed === false, asg2);
    must(await tR.from('exam_assignments').delete().eq('id', asg2), 'unassign');
    must(await tR.from('exams').update({ show_solutions_after_submit: true, show_item_results: false }).eq('id', exam), 'score only');
    check('sửa sai: chỉ hiện điểm thì không cho làm lại', (await allowed()).allowed === false);

    for (const c of [hs, hs2, tR]) await admin.auth.admin.deleteUser((await c.auth.getUser()).data.user.id);
  }

  // ---------- Kiểm soát thi: mật khẩu, giới hạn rời trang, gia hạn riêng ----------
  {
    const made = [];
    const account = async (name) => {
      const email = name + stamp + '@example.test';
      const user = must(await admin.auth.admin.createUser({ email, password: PW, email_confirm: true }), 'tạo ' + name).user;
      const client = mk();
      must(await client.auth.signInWithPassword({ email, password: PW }), 'đăng nhập ' + name);
      made.push(user.id);
      return { client, id: user.id };
    };
    const tc = await account('tc');
    const tOther = await account('tco');
    const [e1, e2, e3, e4] = [await account('e1'), await account('e2'), await account('e3'), await account('e4')];
    const teacher = tc.client;
    const cls = must(await teacher.from('classes').insert({ teacher_id: tc.id, name: 'Lớp kiểm soát' }).select().single(), 'class C');
    for (const [i, s] of [e1, e2, e3, e4].entries()) {
      must(await s.client.rpc('join_class', { p_code: cls.join_code, p_name: 'HS ' + (i + 1), p_info: '' }), 'join C');
    }
    const exam = must(await teacher.rpc('save_exam', { p_exam: { ...buildExam(), title: 'Đề kiểm soát ' + stamp, showSolutionAfterSubmit: false } }), 'save C');
    const mcId = must(await teacher.from('questions').select('id').eq('exam_id', exam).eq('type', 'multiple_choice'), 'mc C')[0].id;

    const inMin = (m) => new Date(Date.now() + m * 60_000).toISOString();
    const assign = (rules, window = {}) => teacher.rpc('assign_exam', {
      p_exam_id: exam, p_class_id: cls.id, p_opens_at: null, p_closes_at: window.closes ?? null, p_max_attempts: window.max ?? 3,
      ...(rules === undefined ? {} : { p_rules: rules }),
    });
    const rulesOf = async (id) => must(await teacher.from('exam_assignments').select('max_tab_switches, exam_password').eq('id', id).single(), 'rules');
    const start = (s, id, password) => s.client.rpc('start_attempt', { p_assignment_id: id, p_option_keys: true, ...(password === undefined ? {} : { p_password: password }) });
    const attemptRow = async (id) => must(await admin.from('attempts').select('*').eq('id', id).single(), 'attempt row');

    // Mật khẩu vào thi
    const asg = must(await assign({ password: ' Toan12 ', max_tab_switches: null }), 'assign mật khẩu');
    check('mật khẩu thi: lưu đã cắt khoảng trắng', (await rulesOf(asg)).exam_password === 'Toan12', JSON.stringify(await rulesOf(asg)));
    const hidden = await e1.client.from('exam_assignments').select('exam_password');
    check('mật khẩu thi: học sinh không đọc được bảng giao đề', !hidden.data?.length, JSON.stringify(hidden.data));
    const listed = must(await e1.client.rpc('my_assignments'), 'my_assignments C').find((a) => a.assignment_id === asg);
    check('mật khẩu thi: danh sách báo cần mật khẩu mà không lộ mật khẩu', listed.needs_password === true && !JSON.stringify(listed).includes('Toan12'), JSON.stringify(listed));
    await expectError('mật khẩu thi: thiếu mật khẩu bị từ chối', start(e1, asg), 'password_required');
    await expectError('mật khẩu thi: sai mật khẩu bị từ chối', start(e1, asg, 'toan13'), 'wrong_password');
    const opened = must(await start(e1, asg, ' toan12 '), 'start đúng mật khẩu');
    check('mật khẩu thi: không phân biệt hoa thường', Boolean(opened.attempt_id));
    const resumed = must(await start(e1, asg), 'resume không mật khẩu');
    check('mật khẩu thi: làm tiếp không hỏi lại', resumed.attempt_id === opened.attempt_id);
    must(await e1.client.rpc('submit_attempt', { p_attempt_id: opened.attempt_id }), 'submit e1 đầu');
    must(await assign(undefined), 'assign kiểu cũ (5 tham số)');
    check('giao lại đề không gửi quy định thì quy định được giữ nguyên', (await rulesOf(asg)).exam_password === 'Toan12');
    await expectError('quy định: số lần rời trang âm bị từ chối', assign({ max_tab_switches: -1, password: '' }), 'invalid_rules');
    await expectError('quy định: số lần rời trang không phải số bị từ chối', assign({ max_tab_switches: 'abc', password: '' }), 'invalid_rules');
    await expectError('quy định: mật khẩu quá dài bị từ chối', assign({ max_tab_switches: null, password: 'x'.repeat(41) }), 'invalid_rules');

    // Mật khẩu có dấu: bộ gõ dạng tổ hợp và dựng sẵn là một
    for (const [set, typed] of [['đề số', 'đề số'.normalize('NFD')], ['ôn tập'.normalize('NFD'), 'ôn tập']]) {
      must(await assign({ password: set.normalize(set === set.normalize('NFD') ? 'NFD' : 'NFC'), max_tab_switches: null }), 'assign mật khẩu dấu');
      const run = await start(e1, asg, typed);
      check('mật khẩu thi: chấp nhận cùng chữ khác dạng Unicode', !run.error, run.error?.message);
      if (!run.error) must(await e1.client.rpc('submit_attempt', { p_attempt_id: run.data.attempt_id }), 'submit nfc');
    }

    // Giới hạn số lần rời trang
    must(await assign({ max_tab_switches: 1, password: '' }), 'assign giới hạn');
    check('quy định: mật khẩu rỗng là bỏ mật khẩu', (await rulesOf(asg)).exam_password === null);
    const run2 = must(await start(e2, asg), 'start e2');
    check('giới hạn rời trang: học sinh được báo giới hạn', run2.max_tab_switches === 1 && run2.tab_switches === 0, JSON.stringify([run2.max_tab_switches, run2.tab_switches]));
    const leave = (s, id, answers, rev = Date.now()) => s.client.rpc('log_tab_switch', { p_attempt_id: id, ...(answers === undefined ? {} : { p_answers: answers }), ...(answers === undefined || rev === null ? {} : { p_rev: rev }) });
    const first = must(await leave(e2, run2.attempt_id, { [mcId]: 'B' }), 'rời trang 1');
    check('giới hạn rời trang: lần trong hạn chỉ đếm', first.tab_switches === 1 && first.max_tab_switches === 1 && first.submitted === false, JSON.stringify(first));
    const foreign = must(await leave(e1, run2.attempt_id, { [mcId]: 'A' }), 'rời trang hộ');
    check('giới hạn rời trang: không tác động được bài người khác', foreign === null && (await attemptRow(run2.attempt_id)).tab_switches === 1, JSON.stringify(foreign));
    const second = must(await leave(e2, run2.attempt_id, { [mcId]: 'B' }), 'rời trang 2');
    const after = await attemptRow(run2.attempt_id);
    check('giới hạn rời trang: vượt hạn thì server tự nộp và chấm bài đã lưu', second.submitted === true && after.submitted_at !== null && Number(after.score) === 1, JSON.stringify([second, after.score]));
    await expectError('giới hạn rời trang: đã tự nộp thì không lưu thêm', e2.client.rpc('save_progress', { p_attempt_id: run2.attempt_id, p_answers: {} }), 'already_submitted');
    const again = must(await leave(e2, run2.attempt_id), 'rời trang sau khi nộp');
    check('giới hạn rời trang: bài đã nộp không đếm thêm', again.submitted === true && again.tab_switches === 2, JSON.stringify(again));

    const run2b = must(await start(e2, asg), 'start e2 lượt 2');
    const junk = must(await leave(e2, run2b.attempt_id, [1]), 'đáp án sai dạng');
    check('giới hạn rời trang: đáp án sai dạng vẫn đếm, không ghi đè', junk.tab_switches === 1 && JSON.stringify((await attemptRow(run2b.attempt_id)).answers) === '{}');
    must(await admin.from('attempts').update({ deadline: inMin(-5) }).eq('id', run2b.attempt_id), 'ép hết giờ');
    must(await leave(e2, run2b.attempt_id, { [mcId]: 'B' }), 'rời trang sau hạn');
    const late = await attemptRow(run2b.attempt_id);
    check('giới hạn rời trang: quá hạn thì không nhận thêm đáp án', JSON.stringify(late.answers) === '{}' && Date.parse(late.submitted_at) <= Date.now() - 4 * 60_000, JSON.stringify(late));

    // Báo rời trang chỉ gộp các câu chưa lưu, không bao giờ đè bản mới hơn
    must(await assign({ max_tab_switches: 50, password: '' }), 'giới hạn rộng');
    const run5 = must(await start(e2, asg), 'start e2 lượt 3');
    const save = (answers, rev) => e2.client.rpc('save_progress', { p_attempt_id: run5.attempt_id, p_answers: answers, p_rev: rev });
    const answersNow = async () => (await attemptRow(run5.attempt_id)).answers;
    const [qa, qb] = [mcId, '00000000-0000-4000-8000-000000000001'];
    must(await save({ [qa]: 'A' }, 100), 'lưu rev 100');
    must(await leave(e2, run5.attempt_id, { [qb]: 'x' }, 200), 'rời trang kèm câu chưa lưu');
    check('rời trang: gộp câu chưa lưu vào bài, giữ các câu đã lưu', (await answersNow())[qa] === 'A' && (await answersNow())[qb] === 'x', JSON.stringify(await answersNow()));
    must(await save({ [qa]: 'B', [qb]: 'y' }, 300), 'lưu rev 300');
    must(await leave(e2, run5.attempt_id, { [qa]: 'C' }, 200), 'lệnh cũ đến trễ');
    check('rời trang: lệnh đến trễ không đè bản mới hơn', (await answersNow())[qa] === 'B', JSON.stringify(await answersNow()));
    // Máy thứ hai có đồng hồ chậm hơn vẫn đếm tiếp từ mốc đã lưu
    check('làm tiếp: server trả mốc của bản đã lưu', must(await start(e2, asg), 'resume rev').answers_rev === 300);
    must(await leave(e2, run5.attempt_id, {}, 400), 'máy không có gì mới');
    check('rời trang: máy không có câu mới thì không đổi bài (mở trên hai máy)', JSON.stringify(Object.keys(await answersNow()).sort()) === JSON.stringify([qa, qb].sort()), JSON.stringify(await answersNow()));
    must(await leave(e2, run5.attempt_id, { [qa]: 'D' }, null), 'không có mốc');
    check('rời trang: đáp án không có mốc thời gian thì bỏ qua', (await answersNow())[qa] === 'B' && (await attemptRow(run5.attempt_id)).tab_switches === 4, JSON.stringify(await attemptRow(run5.attempt_id)));
    must(await e2.client.rpc('submit_attempt', { p_attempt_id: run5.attempt_id }), 'submit e2 lượt 3');

    must(await assign({ max_tab_switches: null, password: '' }), 'bỏ giới hạn');
    const run4 = must(await start(e4, asg), 'start e4');
    for (let i = 0; i < 3; i++) must(await leave(e4, run4.attempt_id), 'rời trang không giới hạn');
    check('không giới hạn: chỉ đếm, không tự nộp', (await attemptRow(run4.attempt_id)).submitted_at === null && (await attemptRow(run4.attempt_id)).tab_switches === 3);
    must(await e4.client.rpc('submit_attempt', { p_attempt_id: run4.attempt_id }), 'submit e4');
    must(await assign({ max_tab_switches: 0, password: '' }), 'giới hạn 0');
    const run4b = must(await start(e4, asg), 'start e4 lượt 2');
    check('giới hạn 0: rời trang lần đầu là nộp', must(await leave(e4, run4b.attempt_id), 'rời trang').submitted === true);

    // Gia hạn riêng
    must(await assign({ max_tab_switches: null, password: '' }, { closes: inMin(-1), max: 1 }), 'đóng đề');
    await expectError('gia hạn: đề đóng thì không vào được', start(e3, asg), 'closed');
    const grant = (who, values, client = teacher) => client.from('assignment_overrides')
      .upsert({ assignment_id: asg, student_id: who.id, closes_at: null, extra_attempts: 0, ...values });
    check('gia hạn: học sinh không tự gia hạn được', Boolean((await grant(e3, { closes_at: inMin(120) }, e3.client)).error));
    check('gia hạn: giáo viên khác không gia hạn được', Boolean((await grant(e3, { closes_at: inMin(120) }, tOther.client)).error));
    check('gia hạn: không gia hạn cho người ngoài lớp', Boolean((await grant(tOther, { closes_at: inMin(120) })).error));
    must(await grant(e3, { closes_at: inMin(30) }), 'gia hạn e3');
    const peek = await e3.client.from('assignment_overrides').select('*');
    check('gia hạn: học sinh không đọc được bảng gia hạn', !peek.data?.length, JSON.stringify(peek.data));
    const mine = must(await e3.client.rpc('my_assignments'), 'my_assignments e3').find((a) => a.assignment_id === asg);
    check('gia hạn: học sinh được gia hạn thấy đề mở lại với hạn của mình', mine.status === 'open' && mine.can_start === true && Date.parse(mine.closes_at) > Date.now() + 25 * 60_000, JSON.stringify(mine));
    const other = must(await e1.client.rpc('my_assignments'), 'my_assignments e1').find((a) => a.assignment_id === asg);
    check('gia hạn: học sinh khác vẫn thấy hạn chung', Date.parse(other.closes_at) < Date.now(), JSON.stringify(other));
    const run3 = must(await start(e3, asg), 'start e3 được gia hạn');
    check('gia hạn: hạn làm bài theo hạn riêng', Math.abs(Date.parse(run3.deadline) - Date.parse(mine.closes_at)) < 2000, run3.deadline);

    must(await grant(e3, { closes_at: inMin(180) }), 'gia hạn thêm');
    const extended = await attemptRow(run3.attempt_id);
    check('gia hạn khi đang làm: hạn của lượt kéo dài tới đủ thời lượng', Math.abs(Date.parse(extended.deadline) - Date.parse(extended.started_at) - 60 * 60_000) < 2000, JSON.stringify([extended.started_at, extended.deadline]));
    const saved = must(await e3.client.rpc('save_progress', { p_attempt_id: run3.attempt_id, p_answers: { [mcId]: 'A' } }), 'save e3');
    check('lưu bài trả về hạn hiện tại để máy học sinh cập nhật', Math.abs(Date.parse(saved?.deadline) - Date.parse(extended.deadline)) < 1000, JSON.stringify(saved));
    const asked = must(await e3.client.rpc('save_progress', { p_attempt_id: run3.attempt_id, p_answers: null }), 'hỏi hạn');
    check('hỏi hạn (không gửi đáp án) không ghi đè bài làm', asked.deadline === saved.deadline && (await attemptRow(run3.attempt_id)).answers[mcId] === 'A', JSON.stringify(asked));
    await expectError('hỏi hạn: không xem được lượt của người khác', e1.client.rpc('save_progress', { p_attempt_id: run3.attempt_id, p_answers: null }), 'attempt_not_found');
    must(await grant(e3, { closes_at: inMin(5) }), 'rút ngắn');
    check('gia hạn: sửa hạn ngắn lại không cắt giờ lượt đang làm', (await attemptRow(run3.attempt_id)).deadline === extended.deadline);
    must(await e3.client.rpc('submit_attempt', { p_attempt_id: run3.attempt_id }), 'submit e3');

    await expectError('gia hạn: hết lượt thì không làm thêm', start(e3, asg), 'no_attempts_left');
    must(await grant(e3, { closes_at: inMin(30), extra_attempts: 1 }), 'thêm lượt');
    const more = must(await e3.client.rpc('my_assignments'), 'my_assignments e3 b').find((a) => a.assignment_id === asg);
    check('gia hạn: cộng thêm lượt làm', more.max_attempts === 2 && more.can_start === true, JSON.stringify(more));

    // Còn người được gia hạn thì đề chưa đóng: chưa cho dò đáp án khi làm lại câu sai
    const redoAllowed = async () => must(await e3.client.rpc('get_redo', { p_attempt_id: run3.attempt_id }), 'get_redo C').allowed;
    check('sửa sai: còn bạn được gia hạn thì chưa cho làm lại', (await redoAllowed()) === false);
    const run3b = must(await start(e3, asg), 'start e3 lượt thêm');
    must(await e3.client.rpc('submit_attempt', { p_attempt_id: run3b.attempt_id }), 'submit e3b');
    must(await teacher.from('assignment_overrides').delete().eq('assignment_id', asg), 'bỏ gia hạn');
    check('sửa sai: bỏ gia hạn rồi thì đề đã đóng hẳn', (await redoAllowed()) === true);
    await expectError('gia hạn: bỏ gia hạn là đóng lại', start(e3, asg), 'closed');

    // Hạn riêng sớm hơn hạn chung không rút ngắn
    must(await assign({ max_tab_switches: null, password: '' }, { closes: inMin(120), max: 9 }), 'mở lại');
    must(await grant(e1, { closes_at: inMin(1) }), 'hạn riêng sớm hơn');
    must(await e1.client.rpc('submit_attempt', { p_attempt_id: opened.attempt_id }), 'submit e1');
    const run1b = must(await start(e1, asg), 'start e1');
    check('gia hạn: hạn riêng không làm ngắn hạn chung', Date.parse(run1b.deadline) > Date.now() + 55 * 60_000, run1b.deadline);

    await expectError('khách chưa đăng nhập không giao được đề', mk().rpc('assign_exam', { p_exam_id: exam, p_class_id: cls.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 1 }), 'permission denied');
    await expectError('khách chưa đăng nhập không ghi được rời trang', mk().rpc('log_tab_switch', { p_attempt_id: run1b.attempt_id }), 'permission denied');
    await expectError('khách chưa đăng nhập không bắt đầu được lượt', mk().rpc('start_attempt', { p_assignment_id: asg }), 'permission denied');

    for (const id of made) await admin.auth.admin.deleteUser(id);
  }

  // ---------- Ảnh bài giải tự luận và chấm trên ảnh ----------
  {
    const made = [];
    const account = async (name) => {
      const email = name + stamp + '@example.test';
      const user = must(await admin.auth.admin.createUser({ email, password: PW, email_confirm: true }), 'tạo ' + name).user;
      const client = mk();
      must(await client.auth.signInWithPassword({ email, password: PW }), 'đăng nhập ' + name);
      made.push(user.id);
      return { client, id: user.id };
    };
    const tp = await account('tp');
    const tq = await account('tpo');
    const p1 = await account('p1');
    const p2 = await account('p2');
    const teacher = tp.client;
    const cls = must(await teacher.from('classes').insert({ teacher_id: tp.id, name: 'Lớp ảnh' }).select().single(), 'class P');
    for (const s of [p1, p2]) must(await s.client.rpc('join_class', { p_code: cls.join_code, p_name: 'HS ảnh', p_info: '' }), 'join P');
    const exam = must(await teacher.rpc('save_exam', { p_exam: { ...buildExam(), title: 'Đề ảnh ' + stamp } }), 'save P');
    const qs = must(await teacher.from('questions').select('id, type').eq('exam_id', exam), 'câu hỏi P');
    const essay = qs.find((q) => q.type === 'essay').id;
    const mc = qs.find((q) => q.type === 'multiple_choice').id;
    const asg = must(await teacher.rpc('assign_exam', { p_exam_id: exam, p_class_id: cls.id, p_opens_at: null, p_closes_at: null, p_max_attempts: 3 }), 'assign P');
    const run1 = must(await p1.client.rpc('start_attempt', { p_assignment_id: asg }), 'start p1');

    const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64');
    const bucket = (s) => s.client.storage.from('answer-photos');
    const put = (s, path, data = JPEG, opts = {}) => bucket(s).upload(path, data, { contentType: 'image/jpeg', ...opts });
    const rejected = async (name, call) => {
      const res = await call;
      check(name, Boolean(res.error), res.error ? '' : JSON.stringify(res.data));
    };
    const stored = async (folder) => must(await admin.storage.from('answer-photos').list(folder), 'liệt kê').map((f) => f.name).sort();

    const ctx = must(await p1.client.rpc('photo_context', { p_attempt_id: run1.attempt_id }), 'photo_context');
    check('ảnh: học sinh được cấp thư mục của lượt làm', ctx.prefix === tp.id + '/' + run1.attempt_id && ctx.max_photos === 3, JSON.stringify(ctx));
    await expectError('ảnh: không lấy được thư mục lượt của người khác', p2.client.rpc('photo_context', { p_attempt_id: run1.attempt_id }), 'attempt_not_found');
    await expectError('ảnh: khách chưa đăng nhập không gọi được', mk().rpc('photo_context', { p_attempt_id: run1.attempt_id }), 'permission denied');

    const folder = ctx.prefix + '/' + essay;
    const path = (slot) => folder + '/' + slot + '.jpg';
    const up = await put(p1, path(1));
    check('ảnh: học sinh tải ảnh câu tự luận của mình', !up.error, up.error?.message);
    await rejected('ảnh: không tải cho câu không phải tự luận', put(p1, ctx.prefix + '/' + mc + '/1.jpg'));
    await rejected('ảnh: không tải vào thư mục giáo viên khác', put(p1, tq.id + '/' + run1.attempt_id + '/' + essay + '/1.jpg'));
    await rejected('ảnh: không tải vào lượt làm của bạn khác', put(p2, path(2)));
    await rejected('ảnh: tên file lạ bị từ chối', put(p1, folder + '/bai lam.png'));
    await rejected('ảnh: thư mục lồng thêm bị từ chối', put(p1, folder + '/x/1.jpg'));
    await rejected('ảnh: chỉ 3 tên cố định mỗi câu', put(p1, path(4)));
    await rejected('ảnh: không đặt tên tự do', put(p1, path('aaaaaaaa')));
    await rejected('ảnh: chỉ nhận JPEG', put(p1, path(3), JPEG, { contentType: 'image/png' }));
    await rejected('ảnh: file trên 1 MB bị từ chối', put(p1, path(3), Buffer.concat([JPEG, Buffer.alloc(1024 * 1024)])));
    await rejected('ảnh: không ghi đè ảnh đã tải', put(p1, path(1), JPEG, { upsert: true }));
    // Đường tải ký sẵn không bị kiểm tra lại lúc tải, nên xin trước rồi nộp bài là thêm được ảnh sau giờ
    await rejected('ảnh: không xin được đường tải ký sẵn', bucket(p1).createSignedUploadUrl(path(2)));
    await rejected('ảnh: không xin được đường tải ghi đè', bucket(p1).createSignedUploadUrl(path(1), { upsert: true }));
    await Promise.all([2, 3, 2, 3, 2, 3, 1, 1].map((slot) => put(p1, path(slot))));
    check('ảnh: tải song song cũng không quá 3 ảnh', (await stored(folder)).join() === '1.jpg,2.jpg,3.jpg', (await stored(folder)).join());

    const mine = await bucket(p1).createSignedUrl(path(1), 60);
    check('ảnh: học sinh xem được ảnh của mình', Boolean(mine.data?.signedUrl), mine.error?.message);
    await rejected('ảnh: bạn khác không xem được', bucket(p2).createSignedUrl(path(1), 60));
    await rejected('ảnh: giáo viên khác không xem được', bucket(tq).createSignedUrl(path(1), 60));
    await rejected('ảnh: khách không tải về được', mk().storage.from('answer-photos').download(path(1)));
    const signed = must(await bucket(tp).createSignedUrls([path(1), path(2)], 60), 'giáo viên ký link');
    check('ảnh: giáo viên của đề xem được', signed.every((s) => s.signedUrl), JSON.stringify(signed));

    await bucket(p2).remove([path(3)]);
    check('ảnh: bạn khác không xoá được', (await stored(folder)).length === 3);
    await bucket(p1).remove([path(3)]);
    check('ảnh: học sinh xoá được ảnh khi đang làm', (await stored(folder)).join() === '1.jpg,2.jpg', (await stored(folder)).join());

    const listPhotos = async () => must(await teacher.rpc('exam_answer_photos', { p_exam_id: exam }), 'exam_answer_photos');
    check('dọn ảnh: không đụng tới ảnh của bài đang làm', (await listPhotos()).length === 0);
    await expectError('ảnh: giáo viên khác không liệt kê được', tq.client.rpc('exam_answer_photos', { p_exam_id: exam }), 'not_found');
    await expectError('ảnh: học sinh không liệt kê được', p1.client.rpc('exam_answer_photos', { p_exam_id: exam }), 'not_found');
    check('ảnh: ảnh còn bài nộp thì không tính là mồ côi', must(await teacher.rpc('orphan_answer_photos'), 'orphan').length === 0);

    const usage = must(await teacher.rpc('my_photo_usage'), 'my_photo_usage');
    check('ảnh: giáo viên xem được dung lượng đã dùng', usage.bytes === 2 * JPEG.length && usage.limit === 300 * 1024 * 1024, JSON.stringify(usage));
    check('ảnh: giáo viên khác không thấy dung lượng của nhau', must(await tq.client.rpc('my_photo_usage'), 'usage khác').bytes === 0);
    await expectError('ảnh: khách không xem được dung lượng', mk().rpc('my_photo_usage'), 'permission denied');

    must(await p1.client.rpc('submit_attempt', { p_attempt_id: run1.attempt_id }), 'submit p1');
    await rejected('ảnh: đã nộp thì không tải thêm', put(p1, path(3)));
    await bucket(p1).remove([path(1)]);
    check('ảnh: đã nộp thì không xoá được', (await stored(folder)).length === 2);
    const listed = await listPhotos();
    check('ảnh: giáo viên liệt kê ảnh bài đã nộp kèm dung lượng', listed.length === 2 && listed.every((f) => f.size === JPEG.length && f.graded === false && f.name.startsWith(folder + '/')), JSON.stringify(listed));

    const run2 = must(await p2.client.rpc('start_attempt', { p_assignment_id: asg }), 'start p2');
    must(await admin.from('attempts').update({ deadline: new Date(Date.now() - 60_000).toISOString() }).eq('id', run2.attempt_id), 'ép hết giờ p2');
    await rejected('ảnh: quá hạn làm bài thì không tải thêm', put(p2, tp.id + '/' + run2.attempt_id + '/' + essay + '/1.jpg'));

    // Chấm trên ảnh
    const detail = must(await teacher.rpc('get_attempt_detail', { p_attempt_id: run1.attempt_id }), 'detail');
    check('chấm: chi tiết bài có thư mục ảnh', detail.photo_prefix === ctx.prefix, String(detail.photo_prefix));
    const note = { comment: 'Thiếu điều kiện xác định', marks: { '1.jpg': [{ t: 'ok', x: 100, y: 200 }, { t: 'pen', p: [[0, 0], [10, 20]] }] } };
    const grade = (manual, feedback, who = teacher) => who.rpc('grade_attempt', {
      p_attempt_id: run1.attempt_id, p_manual: manual, ...(feedback === undefined ? {} : { p_feedback: feedback }),
    });
    const graded = must(await grade({ [essay]: 1.5 }, { [essay]: note }), 'grade');
    const essayItem = (r) => (r.items || []).find((i) => i.question_id === essay);
    check('chấm: lưu điểm kèm nhận xét và dấu chấm', essayItem(graded).earned === 1.5 && essayItem(graded).feedback?.comment === note.comment, JSON.stringify(essayItem(graded)));
    const seen = must(await p1.client.rpc('get_result', { p_attempt_id: run1.attempt_id }), 'result p1');
    check('chấm: học sinh thấy nhận xét, dấu chấm và thư mục ảnh', seen.photo_prefix === ctx.prefix && JSON.stringify(essayItem(seen).feedback.marks['1.jpg'][0]) === JSON.stringify({ t: 'ok', x: 100, y: 200 }), JSON.stringify(essayItem(seen)));
    must(await grade({ [essay]: 2 }), 'grade kiểu cũ');
    const kept = must(await p1.client.rpc('get_result', { p_attempt_id: run1.attempt_id }), 'result p1 b');
    check('chấm: gọi kiểu cũ (không gửi nhận xét) giữ nguyên nhận xét', essayItem(kept).feedback?.comment === note.comment && essayItem(kept).earned === 2, JSON.stringify(essayItem(kept)));
    check('dọn ảnh: ảnh của bài đã chấm được đánh dấu là đã chấm', (await listPhotos()).every((f) => f.graded === true));
    const strokes = (n) => ({ [essay]: { comment: '', marks: { '1.jpg': Array.from({ length: n }, () => ({ t: 'pen', p: Array.from({ length: 40 }, (_, i) => [900 + (i % 9), 900]) })) } } });
    must(await grade({ [essay]: 2 }, strokes(600)), 'chấm nhiều nét');
    await expectError('chấm: dữ liệu dấu chấm quá lớn bị từ chối', grade({ [essay]: 2 }, strokes(2000)), 'invalid_feedback');
    must(await grade({ [essay]: 2 }, { [essay]: note }), 'khôi phục nhận xét');
    await expectError('chấm: nhận xét sai dạng bị từ chối', grade({}, { [essay]: 'chữ' }), 'invalid_feedback');
    await expectError('chấm: nhận xét quá dài bị từ chối', grade({}, { [essay]: { comment: 'x'.repeat(1001) } }), 'invalid_feedback');
    await expectError('chấm: giáo viên khác không chấm được', grade({}, {}, tq.client), 'not_found');
    must(await teacher.from('exams').update({ show_item_results: false }).eq('id', exam), 'chỉ công bố tổng điểm');
    const totalOnly = must(await p1.client.rpc('get_result', { p_attempt_id: run1.attempt_id }), 'result chỉ điểm');
    check('chấm: đề chỉ công bố tổng điểm thì không lộ nhận xét', totalOnly.items.length === 0 && !JSON.stringify(totalOnly).includes(note.comment), JSON.stringify(totalOnly));

    // Nhận xét mẫu
    const saved = await teacher.from('teacher_comments').insert({ teacher_id: tp.id, body: 'Trình bày rõ ràng' });
    check('nhận xét mẫu: giáo viên lưu được', !saved.error, saved.error?.message);
    check('nhận xét mẫu: giáo viên khác không đọc được', must(await tq.client.from('teacher_comments').select('*'), 'đọc mẫu').length === 0);
    await rejected('nhận xét mẫu: không ghi hộ giáo viên khác', tq.client.from('teacher_comments').insert({ teacher_id: tp.id, body: 'x' }));
    await rejected('nhận xét mẫu: quá 300 ký tự bị từ chối', teacher.from('teacher_comments').insert({ teacher_id: tp.id, body: 'x'.repeat(301) }));
    await rejected('nhận xét mẫu: khách không đọc được', mk().from('teacher_comments').select('*'));

    // Dọn ảnh sau khi xoá lớp (bài nộp bị xoá theo)
    must(await teacher.from('classes').delete().eq('id', cls.id), 'xoá lớp P');
    const orphans = must(await teacher.rpc('orphan_answer_photos'), 'orphan');
    check('dọn ảnh: xoá lớp rồi thì ảnh thành mồ côi', orphans.length === 2, JSON.stringify(orphans));
    check('dọn ảnh: giáo viên khác không thấy', must(await tq.client.rpc('orphan_answer_photos'), 'orphan khác').length === 0);
    must(await bucket(tp).remove(orphans), 'xoá ảnh mồ côi');
    check('dọn ảnh: giáo viên xoá được ảnh của bài đã xoá', (await stored(folder)).length === 0 && must(await teacher.rpc('orphan_answer_photos'), 'orphan sau').length === 0);

    for (const id of made) await admin.auth.admin.deleteUser(id);
  }

  // Dọn dẹp dữ liệu thử nghiệm
  await admin.auth.admin.deleteUser(uidA);
  await admin.auth.admin.deleteUser(uidB);
  await admin.auth.admin.deleteUser(uidQ);
  await admin.auth.admin.deleteUser(uidR);
}

try {
  await main();
} catch (e) {
  fail++;
  lines.push('  FAIL  lỗi không mong đợi: ' + (e?.stack || e));
}
console.log(lines.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
