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
