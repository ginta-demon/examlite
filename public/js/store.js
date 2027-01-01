// Lớp truy cập dữ liệu: toàn bộ thao tác đi qua Supabase (Postgres + RLS + RPC).
// Giáo viên và học sinh dùng hai phiên đăng nhập riêng (storageKey khác nhau) để không ghi đè lên nhau.
// supabase-js 2.121.0 (UMD, tự host trong public/vendor để không phụ thuộc CDN)
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// Tài khoản học sinh không dùng email thật; miền .invalid không bao giờ nhận được thư
const STUDENT_DOMAIN = '@hocsinh.examlite.invalid';
const studentEmail = (username) => String(username || '').trim().toLowerCase() + STUDENT_DOMAIN;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let teacherClient = null;
let studentClient = null;
let studentToken = '';

function makeClient(storageKey) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { storageKey, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
}

function teacher() {
  if (!teacherClient) teacherClient = makeClient('examlite-teacher-auth');
  return teacherClient;
}

function student() {
  if (!studentClient) {
    studentClient = makeClient('examlite-student-auth');
    // Giữ sẵn token để gửi ghi nhận rời trang ngay lập tức (xem logTabSwitch)
    studentClient.auth.onAuthStateChange((_event, session) => { studentToken = session?.access_token || ''; });
  }
  return studentClient;
}

export function isBackendConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

/* ==================== LỖI ==================== */

// Mã lỗi do database ném ra (RAISE EXCEPTION) -> thông báo tiếng Việt
const ERROR_MESSAGES = {
  invalid_code: 'Mã lớp không đúng. Hãy kiểm tra lại với giáo viên.',
  password_required: 'Đề này cần mật khẩu vào thi.',
  wrong_password: 'Sai mật khẩu vào thi. Hãy hỏi lại giáo viên.',
  invalid_rules: 'Số lần rời trang hoặc mật khẩu vào thi không hợp lệ.',
  invalid_name: 'Vui lòng nhập họ và tên.',
  not_enrolled: 'Bạn chưa vào lớp của đề này.',
  not_open_yet: 'Đề chưa đến giờ mở.',
  closed: 'Đề đã đóng.',
  no_attempts_left: 'Bạn đã dùng hết số lượt làm bài.',
  client_outdated: 'Trang đã cũ. Hãy tải lại trang (F5) rồi làm tiếp bài.',
  exam_not_published: 'Đề này chưa được mở.',
  already_submitted: 'Bài làm đã được nộp.',
  deadline_passed: 'Đã hết giờ làm bài.',
  attempt_not_found: 'Không tìm thấy bài làm.',
  not_submitted: 'Bài làm chưa được nộp.',
  assignment_not_found: 'Không tìm thấy đề được giao.',
  exam_not_found: 'Không tìm thấy đề thi.',
  pro_required: 'Tính năng này thuộc gói Pro.',
  exam_quota_reached: 'Bạn đã đạt giới hạn số đề của gói miễn phí. Hãy xóa bớt đề cũ hoặc bấm "Gói & giá" để nâng cấp.',
  invalid_license: 'Mã kích hoạt không đúng hoặc đã được dùng.',
  ai_quota_reached: 'Bạn đã dùng hết lượt AI dùng chung trong tháng này.',
  not_teacher: 'Tài khoản này không phải tài khoản giáo viên.',
  not_authenticated: 'Phiên đăng nhập đã hết hạn. Hãy tải lại trang.',
  title_required: 'Vui lòng nhập tên đề thi.',
  invalid_manual_scores: 'Điểm chấm không hợp lệ.',
  invalid_feedback: 'Nhận xét hoặc dấu chấm quá dài. Hãy rút gọn.',
  invalid_answers: 'Dữ liệu bài làm không hợp lệ.',
  answers_too_large: 'Bài làm quá lớn để lưu.',
  question_id_conflict: 'Trùng mã câu hỏi. Hãy tải lại trang rồi thử lại.',
  invalid_username: 'Tên đăng nhập gồm 3–32 ký tự: chữ không dấu, số, dấu chấm hoặc gạch; bắt đầu bằng chữ hoặc số.',
  weak_password: 'Mật khẩu cần từ 6 đến 72 ký tự.',
  username_taken: 'Tên đăng nhập này đã có người dùng. Hãy chọn tên khác.',
  not_anonymous: 'Bạn đang đăng nhập rồi. Hãy đăng xuất trước khi tạo tài khoản mới.',
  'Invalid login credentials': 'Sai email hoặc mật khẩu.',
  wrong_student_login: 'Sai tên đăng nhập hoặc mật khẩu.',
  'rate limit': 'Có quá nhiều lượt thử. Hãy đợi ít phút rồi thử lại.',
  'Could not find the function': 'Chức năng này chưa sẵn sàng trên máy chủ. Hãy thử lại sau.',
  redo_not_allowed: 'Đề này chưa cho phép làm lại câu sai.',
  not_in_redo: 'Câu này không nằm trong danh sách câu cần sửa.',
  invalid_reason: 'Lý do không hợp lệ.',
  not_found: 'Không tìm thấy dữ liệu hoặc bạn không có quyền truy cập.',
};

export function friendlyError(err) {
  const msg = String(err?.message || err || '');
  const codes = Object.keys(ERROR_MESSAGES).sort((a, b) => b.length - a.length);
  const hit = codes.find((code) => msg.includes(code));
  if (hit) return ERROR_MESSAGES[hit];
  return msg || 'Có lỗi xảy ra. Hãy thử lại.';
}

function unwrap(res) {
  if (res.error) throw res.error;
  return res.data;
}

/* ==================== GIÁO VIÊN: XÁC THỰC ==================== */

export async function getTeacher() {
  const { data } = await teacher().auth.getUser();
  return data?.user ? { uid: data.user.id, email: data.user.email } : null;
}

export async function signInTeacher(email, password) {
  if (String(email || '').trim().toLowerCase().endsWith(STUDENT_DOMAIN)) throw new Error('not_teacher');
  const { data, error } = await teacher().auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { uid: data.user.id, email: data.user.email };
}

// Trả về { needsConfirmation: true } nếu dự án bật xác nhận email
export async function signUpTeacher(email, password, displayName) {
  const { data, error } = await teacher().auth.signUp({
    email,
    password,
    options: { data: { display_name: displayName || '' } },
  });
  if (error) throw error;
  if (!data.session) return { needsConfirmation: true };
  return { uid: data.user.id, email: data.user.email };
}

// Gửi email đặt lại mật khẩu. Liên kết quay về đúng trang đang mở (phải nằm trong danh sách URL cho phép của Supabase Auth).
export async function requestPasswordReset(email) {
  const { error } = await teacher().auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + window.location.pathname,
  });
  if (error) throw error;
}

// Đăng nhập bằng token trong liên kết đặt lại mật khẩu; trả về email của tài khoản.
export async function completeAuthRedirect(params) {
  const { data, error } = await teacher().auth.setSession({
    access_token: params.get('access_token'),
    refresh_token: params.get('refresh_token'),
  });
  if (error) throw error;
  return data.user?.email || '';
}

export async function updateTeacherPassword(password) {
  const { error } = await teacher().auth.updateUser({ password });
  if (error) throw error;
}

export async function signOutTeacher() {
  await teacher().auth.signOut();
}

async function teacherId() {
  const t = await getTeacher();
  if (!t) throw new Error('not_authenticated');
  return t.uid;
}

/* ==================== GIÁO VIÊN: LỚP HỌC ==================== */

export async function listClasses() {
  return unwrap(await teacher().from('classes')
    .select('id, name, join_code, created_at')
    .order('created_at', { ascending: false }));
}

export async function createClass(name) {
  const uid = await teacherId();
  return unwrap(await teacher().from('classes')
    .insert({ teacher_id: uid, name: String(name).trim() })
    .select()
    .single());
}

export async function deleteClass(classId) {
  const result = unwrap(await teacher().from('classes').delete().eq('id', classId));
  cleanupOrphanPhotos();
  return result;
}

export async function listRoster(classId) {
  return unwrap(await teacher().from('enrollments')
    .select('id, student_id, student_name, student_info, joined_at')
    .eq('class_id', classId)
    .order('joined_at', { ascending: true }));
}

/* ==================== GIÁO VIÊN: ĐỀ THI ==================== */

// Chuyển câu hỏi từ database sang định dạng "draft" mà trình soạn thảo đang dùng
function toDraftQuestion(row) {
  const body = row.body || {};
  const key = (Array.isArray(row.question_keys) ? row.question_keys[0] : row.question_keys) || {};
  const answer = key.answer;
  const base = {
    id: row.id,
    type: row.type,
    points: Number(row.points) || 1,
    text: body.text || '',
    imageUrl: body.imageUrl || '',
    explanation: key.explanation || '',
    explanationImageUrl: key.explanation_image || '',
  };
  if (row.type === 'multiple_choice') {
    return {
      ...base,
      options: Array.isArray(body.options) ? body.options : ['', '', '', ''],
      correctAnswer: typeof answer === 'string' ? answer : 'A',
    };
  }
  if (row.type === 'true_false') {
    return {
      ...base,
      subItems: (Array.isArray(body.subItems) ? body.subItems : []).map((s) => ({
        key: s.key,
        text: s.text || '',
        correct: Boolean(answer && answer[s.key]),
      })),
    };
  }
  if (row.type === 'short_answer') {
    return { ...base, correctAnswer: typeof answer === 'string' ? answer : '' };
  }
  return base;
}

// Chuyển câu hỏi từ trình soạn thảo sang payload của RPC save_exam
function fromDraftQuestion(q) {
  const type = q.type || 'multiple_choice';
  const body = { text: q.text || q.questionText || '' };
  if (q.imageUrl) body.imageUrl = q.imageUrl;
  let answer = null;
  if (type === 'multiple_choice') {
    body.options = [0, 1, 2, 3].map((i) => String(q.options?.[i] ?? ''));
    answer = String(q.correctAnswer || 'A').trim().toUpperCase();
  } else if (type === 'true_false') {
    const items = Array.isArray(q.subItems) ? q.subItems : [];
    body.subItems = items.map((it) => ({ key: it.key, text: it.text || '' }));
    answer = Object.fromEntries(items.map((it) => [it.key, Boolean(it.correct)]));
  } else if (type === 'short_answer') {
    answer = String(q.correctAnswer || '').trim();
  }
  return {
    id: UUID_RE.test(q.id || '') ? q.id : undefined,
    type,
    points: Math.max(0.01, Number(q.points) || 1),
    body,
    answer,
    explanation: q.explanation || '',
    explanationImage: q.explanationImageUrl || '',
  };
}

function toDraftExam(row) {
  const questions = (row.questions || [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .map(toDraftQuestion);
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    durationMinutes: row.duration_minutes,
    published: row.is_published,
    shuffleQuestions: row.shuffle_questions,
    shuffleOptions: row.shuffle_options,
    showSolutionAfterSubmit: row.show_solutions_after_submit,
    showItemResults: row.show_item_results !== false,
    resultVisibility: resultVisibilityOf({ showSolutionAfterSubmit: row.show_solutions_after_submit, showItemResults: row.show_item_results }),
    createdAt: Date.parse(row.created_at) || 0,
    updatedAt: Date.parse(row.updated_at) || 0,
    questions,
  };
}

const EXAM_SELECT = 'id, title, description, duration_minutes, shuffle_questions, shuffle_options, show_solutions_after_submit, show_item_results, is_published, created_at, updated_at, questions(id, type, points, position, body, question_keys(answer, explanation, explanation_image))';

export async function listExams() {
  const rows = unwrap(await teacher().from('exams').select(EXAM_SELECT).order('updated_at', { ascending: false }));
  return rows.map(toDraftExam);
}

// Gói dùng thử / miễn phí của giáo viên đang đăng nhập (RPC my_plan).
export async function getMyPlan() {
  const p = unwrap(await teacher().rpc('my_plan'));
  return {
    inTrial: p.in_trial,
    trialEndsAt: p.trial_ends_at,
    examCount: p.exam_count,
    examLimit: p.exam_limit,
    isPro: Boolean(p.is_pro),
    proUntil: p.pro_until,
    aiUsed: p.ai_used,
    aiLimit: p.ai_limit,
  };
}

// Đổi mã kích hoạt Pro. Mã chỉ dùng được một lần (kiểm tra ở server).
export async function redeemLicense(code) {
  return unwrap(await teacher().rpc('redeem_license', { p_code: String(code || '') }));
}

// Token phiên giáo viên, dùng cho AI dùng chung (Edge Function gemini-proxy đọc token này để trừ lượt).
export async function getTeacherAccessToken() {
  const { data } = await teacher().auth.getSession();
  return data?.session?.access_token || '';
}

// Ngân hàng câu hỏi cá nhân (bảng question_bank, RLS chỉ cho chủ sở hữu).
// body giữ nguyên hình dạng bản nháp câu hỏi trong editor (text, options, subItems, correctAnswer...).
function bankBodyOf(question) {
  const { id, number, sourcePage, vectorFigure, ...rest } = question || {};
  return JSON.parse(JSON.stringify(rest));
}

export async function listBankQuestions() {
  const rows = unwrap(await teacher().from('question_bank').select('id, body, created_at').order('created_at', { ascending: false }));
  return rows.map((r) => ({ id: r.id, question: r.body || {} }));
}

export async function addBankQuestion(question) {
  const { data } = await teacher().auth.getUser();
  const uid = data?.user?.id;
  if (!uid) throw new Error('not_authenticated');
  return unwrap(await teacher().from('question_bank').insert({ teacher_id: uid, body: bankBodyOf(question) }).select('id').single());
}

export async function deleteBankQuestion(bankId) {
  return unwrap(await teacher().from('question_bank').delete().eq('id', bankId));
}

// 'full': đáp án + lời giải + đúng/sai từng câu; 'marks': chỉ đúng/sai từng câu;
// 'score': chỉ hiện tổng điểm. Đề cũ (chưa có show_item_results) suy ra từ show_solutions_after_submit.
export const RESULT_VISIBILITY = ['full', 'marks', 'score'];
export function resultVisibilityOf(draft) {
  if (RESULT_VISIBILITY.includes(draft.resultVisibility)) return draft.resultVisibility;
  if (draft.showItemResults === false) return 'score';
  return draft.showSolutionAfterSubmit === false ? 'marks' : 'full';
}

export async function getExamDraft(examId) {
  const rows = unwrap(await teacher().from('exams').select(EXAM_SELECT).eq('id', examId));
  return rows[0] ? toDraftExam(rows[0]) : null;
}

export async function saveExam(draft) {
  const payload = {
    id: UUID_RE.test(draft.id || '') ? draft.id : null,
    title: String(draft.title || '').trim(),
    description: draft.description || '',
    durationMinutes: Number(draft.durationMinutes) || 60,
    shuffleQuestions: Boolean(draft.shuffleQuestions),
    shuffleOptions: Boolean(draft.shuffleOptions),
    showSolutionAfterSubmit: resultVisibilityOf(draft) === 'full',
    showItemResults: resultVisibilityOf(draft) !== 'score',
    isPublished: draft.published !== false,
    questions: (draft.questions || []).map(fromDraftQuestion),
  };
  return unwrap(await teacher().rpc('save_exam', { p_exam: payload }));
}

export async function deleteExam(examId) {
  const result = unwrap(await teacher().from('exams').delete().eq('id', examId));
  cleanupOrphanPhotos();
  return result;
}

/* ==================== GIÁO VIÊN: GIAO ĐỀ, BÀI NỘP, THỐNG KÊ ==================== */

export async function listAssignments(examId) {
  return unwrap(await teacher().from('exam_assignments')
    .select('id, class_id, opens_at, closes_at, max_attempts, classes(name)')
    .eq('exam_id', examId));
}

// Quy định thi và gia hạn riêng. Trả về null khi database chưa chạy migration kiểm soát thi:
// giao diện giáo viên khi đó ẩn các mục này thay vì báo lỗi.
export async function listAssignmentRules(examId) {
  const res = await teacher().from('exam_assignments')
    .select('id, max_tab_switches, exam_password, assignment_overrides(student_id, closes_at, extra_attempts)')
    .eq('exam_id', examId);
  if (res.error && /^(42703|PGRST200)$/.test(res.error.code)) return null;
  return unwrap(res);
}

export async function assignExam({ examId, classId, opensAt, closesAt, maxAttempts, rules }) {
  return unwrap(await teacher().rpc('assign_exam', {
    p_exam_id: examId,
    p_class_id: classId,
    p_opens_at: opensAt || null,
    p_closes_at: closesAt || null,
    p_max_attempts: Number(maxAttempts) || 1,
    ...(rules ? { p_rules: rules } : {}),
  }));
}

export async function saveOverride({ assignmentId, studentId, closesAt, extraAttempts }) {
  unwrap(await teacher().from('assignment_overrides').upsert({
    assignment_id: assignmentId,
    student_id: studentId,
    closes_at: closesAt || null,
    extra_attempts: Number(extraAttempts) || 0,
  }));
}

export async function deleteOverride(assignmentId, studentId) {
  unwrap(await teacher().from('assignment_overrides').delete()
    .eq('assignment_id', assignmentId).eq('student_id', studentId));
}

export async function listAttempts(examId) {
  return unwrap(await teacher().from('attempts')
    .select('id, student_id, student_name, student_info, attempt_no, started_at, submitted_at, score, max_score, tab_switches, exam_assignments!inner(exam_id, classes(name))')
    .eq('exam_assignments.exam_id', examId)
    .order('submitted_at', { ascending: false, nullsFirst: false }));
}

export async function getAttemptDetail(attemptId) {
  return unwrap(await teacher().rpc('get_attempt_detail', { p_attempt_id: attemptId }));
}

// feedback chỉ gửi khi database đã chạy migration ảnh bài giải
export async function gradeAttempt(attemptId, manualScores, feedback) {
  return unwrap(await teacher().rpc('grade_attempt', {
    p_attempt_id: attemptId,
    p_manual: manualScores,
    ...(feedback ? { p_feedback: feedback } : {}),
  }));
}

/* ==================== ẢNH BÀI GIẢI ==================== */

const PHOTO_BUCKET = 'answer-photos';

// Mỗi câu có 3 chỗ để ảnh; tên cố định nên máy chủ không bao giờ giữ quá 3 ảnh
const PHOTO_SLOTS = ['1.jpg', '2.jpg', '3.jpg'];

// Trả về các ảnh trong thư mục của một câu, theo thứ tự tải lên, kèm đường dẫn xem có hạn 4 giờ
export async function loadAnswerPhotos(folder, { asTeacher = false } = {}) {
  const bucket = (asTeacher ? teacher() : student()).storage.from(PHOTO_BUCKET);
  const files = unwrap(await bucket.list(folder, { limit: 20 }))
    .filter((f) => PHOTO_SLOTS.includes(f.name))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  if (!files.length) return [];
  const signed = unwrap(await bucket.createSignedUrls(files.map((f) => folder + '/' + f.name), 4 * 3600));
  return files
    .map((f, i) => ({ name: f.name, size: f.metadata?.size, url: signed[i]?.signedUrl || '' }))
    .filter((photo) => photo.url);
}

// signal: lần liệt kê trước khi tải cũng phải hủy được, nếu không ảnh kẹt mãi ở "Đang tải lên" khi mạng treo
const listSlots = async (folder, signal) => unwrap(await student().storage.from(PHOTO_BUCKET).list(folder, { limit: 20 }, { signal }));
const holds = (files, name, size) => files.some((f) => f.name === name && f.metadata?.size === size);

// Gọi thẳng API storage thay vì qua supabase-js: cần hủy được yêu cầu đang gửi (signal), nếu không
// một lần tải quá chậm vẫn lên tới máy chủ sau khi học sinh đã thử lại hoặc đã xóa ảnh
async function postPhoto(path, blob, signal) {
  const { data } = await student().auth.getSession();
  const res = await fetch(SUPABASE_URL + '/storage/v1/object/' + PHOTO_BUCKET + '/' + path, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + (data.session?.access_token || ''), 'Content-Type': 'image/jpeg' },
    body: blob,
    signal,
  });
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  throw new Error(body?.message || 'upload ' + res.status);
}

// Tải một ảnh vào chỗ còn trống, trả về tên đã dùng.
// tried là chỗ của lần thử trước (lỗi mạng): ảnh có thể đã tới máy chủ dù không nhận được kết quả.
export async function uploadAnswerPhoto(folder, blob, { tried, onSlot, signal } = {}) {
  let previous = tried;
  for (let attempt = 0; attempt < 3; attempt++) {
    const files = await listSlots(folder, signal);
    if (previous && holds(files, previous, blob.size)) return previous;
    const used = new Set(files.map((f) => f.name));
    const name = previous && !used.has(previous) ? previous : PHOTO_SLOTS.find((slot) => !used.has(slot));
    if (!name) break;
    signal?.throwIfAborted?.();
    onSlot?.(name);
    try {
      await postPhoto(folder + '/' + name, blob, signal);
      return name;
    } catch (err) {
      if (!/already exists|duplicate/i.test(err.message)) throw err;
    }
    // Chỗ đã có ảnh: là chính ảnh này (yêu cầu trước tới trễ) hoặc ảnh khác
    if (holds(await listSlots(folder, signal), name, blob.size)) return name;
    previous = '';
  }
  throw new Error('photo_limit');
}

// Bỏ một ảnh tải lỗi: nếu thật ra nó đã tới máy chủ thì xóa luôn
export async function discardAnswerPhoto(folder, name, size) {
  if (name && holds(await listSlots(folder), name, size)) await removeAnswerPhoto(folder + '/' + name);
}

export async function removeAnswerPhoto(path) {
  const removed = unwrap(await student().storage.from(PHOTO_BUCKET).remove([path]));
  if (!removed.length) throw new Error('photo_not_removed');
}

// null nghĩa là database chưa chạy migration ảnh bài giải
export async function getPhotoContext(attemptId) {
  const { data, error } = await student().rpc('photo_context', { p_attempt_id: attemptId });
  if (error?.code === 'PGRST202') return null;
  if (error) throw error;
  return data;
}

// null nghĩa là database chưa có chức năng ảnh
export async function getPhotoUsage() {
  const { data, error } = await teacher().rpc('my_photo_usage');
  if (error?.code === 'PGRST202') return null;
  if (error) throw error;
  return data;
}

export async function listExamAnswerPhotos(examId) {
  const { data, error } = await teacher().rpc('exam_answer_photos', { p_exam_id: examId });
  if (error?.code === 'PGRST202') return null;
  if (error) throw error;
  return data;
}

export async function removeAnswerPhotos(names) {
  for (let i = 0; i < names.length; i += 100) {
    unwrap(await teacher().storage.from(PHOTO_BUCKET).remove(names.slice(i, i + 100)));
  }
}

// Sau khi xóa đề, lớp hoặc gỡ giao đề: dọn ảnh không còn thuộc bài nộp nào. Lỗi thì lần xóa sau dọn tiếp.
async function cleanupOrphanPhotos() {
  try {
    const { data, error } = await teacher().rpc('orphan_answer_photos');
    if (!error && data.length) await removeAnswerPhotos(data);
  } catch {
    // Không ảnh hưởng đến thao tác xóa đã thành công
  }
}

// null nghĩa là database chưa có bảng nhận xét mẫu
export async function listTeacherComments() {
  const { data, error } = await teacher().from('teacher_comments').select('id, body').order('created_at');
  if (error?.code === 'PGRST205' || error?.code === '42P01') return null;
  if (error) throw error;
  return data;
}

export async function addTeacherComment(body) {
  return unwrap(await teacher().from('teacher_comments').insert({ body }).select('id, body').single());
}

export async function deleteTeacherComment(id) {
  return unwrap(await teacher().from('teacher_comments').delete().eq('id', id));
}

export async function unassignExam(assignmentId) {
  const result = unwrap(await teacher().from('exam_assignments').delete().eq('id', assignmentId));
  cleanupOrphanPhotos();
  return result;
}

export async function getExamStats(examId) {
  return unwrap(await teacher().rpc('exam_stats', { p_exam_id: examId }));
}

// Số liệu từng câu: mỗi học sinh tính lượt nộp đầu tiên; classId rỗng = mọi lớp
export async function getItemAnalysis(examId, classId) {
  return unwrap(await teacher().rpc('item_analysis', { p_exam_id: examId, p_class_id: classId || null }));
}

export async function getRedoStats(examId, classId) {
  return unwrap(await teacher().rpc('redo_stats', { p_exam_id: examId, p_class_id: classId || null }));
}

/* ==================== HỌC SINH (ẨN DANH) ==================== */

// Tạo phiên ẩn danh nếu chưa có. Mỗi trình duyệt là một học sinh.
async function ensureStudent() {
  const { data } = await student().auth.getSession();
  if (!data.session) {
    unwrap(await student().auth.signInAnonymously());
  }
}

export async function getStudentAccount() {
  const { data } = await student().auth.getSession();
  const email = data.session?.user?.email || '';
  return email.endsWith(STUDENT_DOMAIN) ? { username: email.slice(0, -STUDENT_DOMAIN.length) } : null;
}

export async function createStudentAccount(username, password) {
  await ensureStudent();
  unwrap(await student().rpc('create_student_account', { p_username: username, p_password: password }));
  // Lấy phiên mới để trình duyệt biết đây không còn là phiên ẩn danh
  unwrap(await student().auth.refreshSession());
}

// Tạo tài khoản trống cho người khác dùng chung máy: tạo trên một phiên tạm rồi mới chuyển sang,
// nên nếu không tạo được (trùng tên, mất mạng) thì phiên đang dùng trên máy vẫn còn nguyên
export async function createSeparateStudentAccount(username, password) {
  const temp = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { storageKey: 'examlite-new-student', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  unwrap(await temp.auth.signInAnonymously());
  unwrap(await temp.rpc('create_student_account', { p_username: username, p_password: password }));
  await signInStudent(username, password);
}

export async function signInStudent(username, password) {
  const { error } = await student().auth.signInWithPassword({ email: studentEmail(username), password });
  if (!error) return;
  // Học sinh nhập tên đăng nhập chứ không nhập email như giáo viên
  if (String(error.message).includes('Invalid login credentials')) throw new Error('wrong_student_login');
  throw error;
}

export async function signOutStudent() {
  await student().auth.signOut({ scope: 'local' });
}

export async function joinClass(code, name, info) {
  await ensureStudent();
  return unwrap(await student().rpc('join_class', {
    p_code: String(code || '').trim(),
    p_name: String(name || '').trim(),
    p_info: String(info || '').trim(),
  }));
}

export async function listMyAssignments() {
  // Chưa có phiên thì chưa vào lớp nào. Không tạo phiên ẩn danh chỉ để xem trang chủ:
  // hết lượt tạo phiên thì người đã có tài khoản vẫn phải đăng nhập được
  const { data, error } = await student().auth.getSession();
  if (error) throw error;
  if (!data.session) return [];
  return unwrap(await student().rpc('my_assignments'));
}

export async function startAttempt(assignmentId, password) {
  await ensureStudent();
  return unwrap(await student().rpc('start_attempt', {
    p_assignment_id: assignmentId,
    p_option_keys: true,
    ...(password ? { p_password: password } : {}),
  }));
}

// rev: mốc thay đổi mới nhất, chỉ gửi khi database đã chạy migration kiểm soát thi
export async function saveProgress(attemptId, answers, rev) {
  return unwrap(await student().rpc('save_progress', {
    p_attempt_id: attemptId,
    p_answers: answers,
    ...(rev ? { p_rev: rev } : {}),
  }));
}

// answers chỉ gửi khi đề có giới hạn rời trang: server lưu rồi mới đếm, trong cùng một lệnh
// Gọi fetch ngay, không qua supabase-js: thư viện đọc phiên đăng nhập bất đồng bộ nên khi tải lại
// hoặc đóng trang thì request chưa kịp phát đi. keepalive giữ request sau khi trang đóng, nhưng
// trình duyệt giới hạn thân request loại này ở 64KB nên bài quá dài thì gửi như thường.
export async function logTabSwitch(attemptId, answers, rev) {
  const args = { p_attempt_id: attemptId, ...(answers ? { p_answers: answers, p_rev: rev } : {}) };
  const viaClient = async () => unwrap(await student().rpc('log_tab_switch', args));
  if (!studentToken) return viaClient();
  const body = JSON.stringify(args);
  const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/log_tab_switch', {
    method: 'POST',
    keepalive: body.length < 20000,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + studentToken, 'Content-Type': 'application/json' },
    body,
  });
  if (res.status === 401) return viaClient();
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || 'log_tab_switch ' + res.status);
  return data;
}

export async function submitAttempt(attemptId) {
  return unwrap(await student().rpc('submit_attempt', { p_attempt_id: attemptId }));
}

export async function getResult(attemptId) {
  await ensureStudent();
  return unwrap(await student().rpc('get_result', { p_attempt_id: attemptId }));
}

export async function getRedo(attemptId) {
  await ensureStudent();
  return unwrap(await student().rpc('get_redo', { p_attempt_id: attemptId }));
}

export async function submitRedo(attemptId, questionId, answer) {
  await ensureStudent();
  return unwrap(await student().rpc('submit_redo', { p_attempt_id: attemptId, p_question_id: questionId, p_answer: answer }));
}

export async function setRedoReason(attemptId, questionId, reason) {
  await ensureStudent();
  unwrap(await student().rpc('set_redo_reason', { p_attempt_id: attemptId, p_question_id: questionId, p_reason: reason }));
}
