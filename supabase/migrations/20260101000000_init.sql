-- =====================================================================
-- ExamLite - Giai đoạn 1: schema, phân quyền (RLS) và logic chấm điểm phía server
-- Chạy: npx supabase db reset (local) hoặc dán vào SQL Editor của Supabase.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Hàm tiện ích
-- ---------------------------------------------------------------------

-- Mã mời lớp: 8 ký tự, bỏ các ký tự dễ nhầm (0/O, 1/I/L)
create or replace function public.gen_join_code() returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  b bytea := extensions.gen_random_bytes(8);
  out_code text := '';
  i int;
begin
  for i in 0..7 loop
    out_code := out_code || substr(alphabet, (get_byte(b, i) % length(alphabet)) + 1, 1);
  end loop;
  return out_code;
end $$;

-- ---------------------------------------------------------------------
-- Bảng
-- ---------------------------------------------------------------------

-- Giáo viên: mỗi tài khoản email là một giáo viên (tenant riêng)
create table public.teachers (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  created_at timestamptz not null default now()
);

create table public.classes (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  join_code text not null unique default public.gen_join_code(),
  created_at timestamptz not null default now()
);

-- Học sinh: tài khoản ẩn danh (anonymous) được tạo khi vào lớp bằng mã mời
create table public.enrollments (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  student_name text not null check (char_length(btrim(student_name)) between 1 and 120),
  student_info text not null default '' check (char_length(student_info) <= 120),
  joined_at timestamptz not null default now(),
  unique (class_id, student_id)
);

create table public.exams (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text not null default '' check (char_length(description) <= 2000),
  duration_minutes int not null default 60 check (duration_minutes between 1 and 300),
  shuffle_questions boolean not null default false,
  show_solutions_after_submit boolean not null default true,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Nội dung câu hỏi (học sinh được đọc qua RPC, KHÔNG có đáp án)
create table public.questions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  position int not null,
  type text not null check (type in ('multiple_choice', 'true_false', 'short_answer', 'essay')),
  points numeric(6,2) not null default 1 check (points > 0),
  body jsonb not null default '{}'::jsonb,
  unique (exam_id, position) deferrable initially deferred
);

-- Đáp án và lời giải (chỉ giáo viên đọc trực tiếp; học sinh chỉ nhận khi RPC cho phép)
create table public.question_keys (
  question_id uuid primary key references public.questions(id) on delete cascade,
  answer jsonb,
  explanation text not null default '' check (char_length(explanation) <= 20000),
  explanation_image text not null default ''
);

create table public.exam_assignments (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  class_id uuid not null references public.classes(id) on delete cascade,
  opens_at timestamptz,
  closes_at timestamptz,
  max_attempts int not null default 1 check (max_attempts between 1 and 20),
  created_at timestamptz not null default now(),
  unique (exam_id, class_id),
  check (opens_at is null or closes_at is null or closes_at > opens_at)
);

create table public.attempts (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.exam_assignments(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  student_name text not null,
  student_info text not null default '',
  attempt_no int not null,
  question_order jsonb not null default '[]'::jsonb,
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  started_at timestamptz not null default now(),
  deadline timestamptz not null,
  submitted_at timestamptz,
  score numeric(8,2),
  max_score numeric(8,2),
  manual_scores jsonb not null default '{}'::jsonb,
  tab_switches int not null default 0,
  unique (assignment_id, student_id, attempt_no)
);

create index attempts_assignment_idx on public.attempts (assignment_id);
create index exam_assignments_class_idx on public.exam_assignments (class_id);
create index enrollments_student_idx on public.enrollments (student_id);

-- ---------------------------------------------------------------------
-- Trigger: tạo hồ sơ giáo viên khi đăng ký bằng email (không áp dụng cho ẩn danh)
-- ---------------------------------------------------------------------
create or replace function public.handle_new_teacher() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.email is not null then
    insert into public.teachers (id, display_name)
    values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
    on conflict (id) do nothing;
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_teacher();

-- ---------------------------------------------------------------------
-- Hàm kiểm tra quyền sở hữu (dùng trong RLS)
-- ---------------------------------------------------------------------
create or replace function public.owns_exam(p_exam uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.exams e where e.id = p_exam and e.teacher_id = auth.uid());
$$;

create or replace function public.owns_class(p_class uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.classes c where c.id = p_class and c.teacher_id = auth.uid());
$$;

create or replace function public.owns_question(p_question uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.questions q join public.exams e on e.id = q.exam_id
    where q.id = p_question and e.teacher_id = auth.uid()
  );
$$;

create or replace function public.owns_assignment(p_assignment uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.exam_assignments a join public.exams e on e.id = a.exam_id
    where a.id = p_assignment and e.teacher_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.teachers enable row level security;
alter table public.classes enable row level security;
alter table public.enrollments enable row level security;
alter table public.exams enable row level security;
alter table public.questions enable row level security;
alter table public.question_keys enable row level security;
alter table public.exam_assignments enable row level security;
alter table public.attempts enable row level security;

create policy teachers_own_select on public.teachers for select to authenticated
  using (id = auth.uid());
create policy teachers_own_update on public.teachers for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

create policy classes_owner_all on public.classes for all to authenticated
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());

create policy enrollments_teacher_select on public.enrollments for select to authenticated
  using (public.owns_class(class_id));
create policy enrollments_teacher_delete on public.enrollments for delete to authenticated
  using (public.owns_class(class_id));

create policy exams_owner_all on public.exams for all to authenticated
  using (teacher_id = auth.uid()) with check (teacher_id = auth.uid());

create policy questions_owner_all on public.questions for all to authenticated
  using (public.owns_exam(exam_id)) with check (public.owns_exam(exam_id));

create policy question_keys_owner_all on public.question_keys for all to authenticated
  using (public.owns_question(question_id)) with check (public.owns_question(question_id));

create policy assignments_owner_all on public.exam_assignments for all to authenticated
  using (public.owns_exam(exam_id) and public.owns_class(class_id))
  with check (public.owns_exam(exam_id) and public.owns_class(class_id));

create policy attempts_teacher_select on public.attempts for select to authenticated
  using (public.owns_assignment(assignment_id));

-- Học sinh không có policy đọc trực tiếp bảng nào: mọi thao tác đi qua RPC bên dưới.

-- ---------------------------------------------------------------------
-- Chấm điểm (bản SQL của gradeQuestion trước đây, chạy trên server)
-- ---------------------------------------------------------------------

-- Chuyển chuỗi số/phân số (kể cả \frac, \dfrac, dấu phẩy thập phân) thành numeric; null nếu không đọc được
create or replace function public.parse_num(p_text text) returns numeric
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  t text;
  parts text[];
begin
  if p_text is null then return null; end if;
  t := replace(p_text, '$', '');
  t := regexp_replace(t,
    $r$\\d?frac\{(-?[0-9]+(?:[.,][0-9]+)?)\}\{(-?[0-9]+(?:[.,][0-9]+)?)\}$r$, '\1/\2', 'g');
  t := regexp_replace(t, '\s+', '', 'g');
  t := replace(t, ',', '.');
  if t ~ '^-?[0-9]+/-?[0-9]+$' then
    parts := regexp_split_to_array(t, '/');
    if parts[2]::numeric = 0 then return null; end if;
    return parts[1]::numeric / parts[2]::numeric;
  elsif t ~ '^-?[0-9]+(\.[0-9]+)?$' then
    return t::numeric;
  end if;
  return null;
end $$;

-- So khớp đáp số ngắn: p_variants là các đáp án chấp nhận, ngăn cách bằng "|"
create or replace function public.short_answer_ok(p_user text, p_variants text) returns boolean
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  u text := btrim(coalesce(p_user, ''));
  v text;
  uk text;
  un numeric;
  vn numeric;
begin
  if u = '' then return false; end if;
  uk := lower(replace(regexp_replace(u, '\s+', '', 'g'), '.', ','));
  un := public.parse_num(u);
  foreach v in array string_to_array(coalesce(p_variants, ''), '|') loop
    v := btrim(v);
    if v = '' then continue; end if;
    if lower(replace(regexp_replace(v, '\s+', '', 'g'), '.', ',')) = uk then return true; end if;
    vn := public.parse_num(v);
    if un is not null and vn is not null and abs(un - vn) <= 0.011 then return true; end if;
  end loop;
  return false;
end $$;

-- Chấm một câu. Trả về {isCorrect, earned, max, matched}
create or replace function public.grade_question(
  p_type text, p_body jsonb, p_key jsonb, p_answer jsonb, p_points numeric
) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  n int;
  matched int := 0;
  it jsonb;
  k text;
  ratio numeric;
  earned numeric;
  ua text;
  ka text;
  ok boolean;
  ratio_map numeric[] := array[0, 0.1, 0.25, 0.5, 1];
begin
  if p_type = 'multiple_choice' then
    ua := upper(btrim(coalesce(p_answer #>> '{}', '')));
    ka := upper(btrim(coalesce(nullif(p_key #>> '{}', ''), 'A')));
    ok := ua <> '' and ua = ka;
    earned := case when ok then p_points else 0 end;
    return jsonb_build_object('isCorrect', ok, 'earned', earned, 'max', p_points, 'matched', 0);

  elsif p_type = 'true_false' then
    n := coalesce(jsonb_array_length(p_body -> 'subItems'), 0);
    if n = 0 or p_answer is null or jsonb_typeof(p_answer) <> 'object' then
      return jsonb_build_object('isCorrect', false, 'earned', 0, 'max', p_points, 'matched', 0);
    end if;
    for it in select value from jsonb_array_elements(p_body -> 'subItems') loop
      k := it ->> 'key';
      if (p_answer ->> k) is not null and (p_key ->> k) is not null and (p_answer ->> k) = (p_key ->> k) then
        matched := matched + 1;
      end if;
    end loop;
    -- Thang điểm 4 ý (Bộ GD&ĐT): 1 ý = 10%, 2 ý = 25%, 3 ý = 50%, 4 ý = 100%
    if n = 4 then
      ratio := ratio_map[matched + 1];
    else
      ratio := matched::numeric / n;
    end if;
    earned := round(p_points * ratio, 2);
    return jsonb_build_object('isCorrect', matched = n, 'earned', earned, 'max', p_points, 'matched', matched);

  elsif p_type = 'short_answer' then
    ok := public.short_answer_ok(p_answer #>> '{}', p_key #>> '{}');
    earned := case when ok then p_points else 0 end;
    return jsonb_build_object('isCorrect', ok, 'earned', earned, 'max', p_points, 'matched', 0);

  end if;

  -- Tự luận: giáo viên chấm thủ công
  return jsonb_build_object('isCorrect', null, 'earned', 0, 'max', p_points, 'matched', 0);
end $$;

-- Tính toàn bộ điểm của một bài nộp (gồm điểm tự luận đã chấm tay). Chỉ dùng nội bộ.
create or replace function public._grade_attempt_payload(p_attempt uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  a public.attempts;
  ex public.exams;
  q record;
  g jsonb;
  manual jsonb;
  earned numeric;
  total numeric := 0;
  maxs numeric := 0;
  items jsonb := '[]'::jsonb;
begin
  select * into a from public.attempts where id = p_attempt;
  select e.* into ex
    from public.exams e
    join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = a.assignment_id;
  manual := coalesce(a.manual_scores, '{}'::jsonb);

  for q in
    select qu.id, qu.position, qu.type, qu.points, qu.body, qk.answer, qk.explanation, qk.explanation_image
    from public.questions qu
    left join public.question_keys qk on qk.question_id = qu.id
    where qu.exam_id = ex.id
    order by qu.position
  loop
    g := public.grade_question(
      q.type, q.body, q.answer,
      coalesce(a.answers -> q.id::text, 'null'::jsonb),
      q.points
    );
    earned := (g ->> 'earned')::numeric;
    if q.type = 'essay' and manual ? q.id::text then
      earned := least(greatest((manual ->> q.id::text)::numeric, 0), q.points);
    end if;
    total := total + earned;
    maxs := maxs + q.points;
    items := items || jsonb_build_array(jsonb_build_object(
      'question_id', q.id,
      'position', q.position,
      'type', q.type,
      'points', q.points,
      'body', q.body,
      'user_answer', coalesce(a.answers -> q.id::text, 'null'::jsonb),
      'is_correct', g -> 'isCorrect',
      'earned', earned,
      'manual', (q.type = 'essay' and manual ? q.id::text),
      'answer_key', q.answer,
      'explanation', coalesce(q.explanation, ''),
      'explanation_image', coalesce(q.explanation_image, '')
    ));
  end loop;

  return jsonb_build_object('items', items, 'score', round(total, 2), 'max_score', round(maxs, 2));
end $$;

create or replace function public._recompute_score(p_attempt uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare
  p jsonb := public._grade_attempt_payload(p_attempt);
begin
  update public.attempts
     set score = (p ->> 'score')::numeric,
         max_score = (p ->> 'max_score')::numeric
   where id = p_attempt;
end $$;

-- Kết quả trả về cho người dùng. Học sinh chỉ thấy đáp án/lời giải nếu giáo viên cho phép.
create or replace function public._shape_result(p_attempt uuid, p_reveal boolean) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  p jsonb := public._grade_attempt_payload(p_attempt);
  a public.attempts;
  e jsonb;
  ex_title text;
  out_items jsonb := '[]'::jsonb;
begin
  select * into a from public.attempts where id = p_attempt;
  select e.title into ex_title
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = a.assignment_id;
  for e in select value from jsonb_array_elements(p -> 'items') loop
    if p_reveal then
      out_items := out_items || jsonb_build_array(e);
    else
      out_items := out_items || jsonb_build_array(e - 'answer_key' - 'explanation' - 'explanation_image');
    end if;
  end loop;
  return jsonb_build_object(
    'attempt_id', p_attempt,
    'exam_title', ex_title,
    'student_name', a.student_name,
    'score', a.score,
    'max_score', a.max_score,
    'submitted_at', a.submitted_at,
    'items', out_items
  );
end $$;

-- ---------------------------------------------------------------------
-- RPC cho học sinh
-- ---------------------------------------------------------------------

-- Vào lớp bằng mã mời
create or replace function public.join_class(p_code text, p_name text, p_info text default '')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.classes;
  v_name text := btrim(coalesce(p_name, ''));
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if char_length(v_name) < 1 or char_length(v_name) > 120 then raise exception 'invalid_name'; end if;
  select * into c from public.classes where join_code = upper(btrim(coalesce(p_code, '')));
  if not found then raise exception 'invalid_code'; end if;

  insert into public.enrollments (class_id, student_id, student_name, student_info)
  values (c.id, auth.uid(), v_name, left(btrim(coalesce(p_info, '')), 120))
  on conflict (class_id, student_id) do update
    set student_name = excluded.student_name,
        student_info = excluded.student_info;

  return jsonb_build_object('class_id', c.id, 'class_name', c.name);
end $$;

-- Danh sách đề được giao cho các lớp của học sinh
create or replace function public.my_assignments() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r record;
  used int;
  last_s numeric;
  last_m numeric;
  inprog uuid;
  last_id uuid;
  st text;
  out jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  for r in
    select asg.id as assignment_id, asg.opens_at, asg.closes_at, asg.max_attempts,
           ex.id as exam_id, ex.title, ex.description, ex.duration_minutes, ex.is_published,
           c.name as class_name
    from public.exam_assignments asg
    join public.enrollments en on en.class_id = asg.class_id and en.student_id = auth.uid()
    join public.classes c on c.id = asg.class_id
    join public.exams ex on ex.id = asg.exam_id
    where ex.is_published
    order by asg.closes_at nulls last, asg.created_at
  loop
    select count(*) into used from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid();
    select t.id into inprog from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid()
        and t.submitted_at is null and t.deadline > now()
      order by t.attempt_no desc limit 1;
    select t.id, t.score, t.max_score into last_id, last_s, last_m from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid()
        and t.submitted_at is not null
      order by t.attempt_no desc limit 1;

    st := case
      when r.opens_at is not null and now() < r.opens_at then 'upcoming'
      when r.closes_at is not null and now() > r.closes_at and inprog is null then 'closed'
      else 'open' end;

    out := out || jsonb_build_array(jsonb_build_object(
      'assignment_id', r.assignment_id,
      'exam_id', r.exam_id,
      'title', r.title,
      'description', r.description,
      'duration_minutes', r.duration_minutes,
      'class_name', r.class_name,
      'opens_at', r.opens_at,
      'closes_at', r.closes_at,
      'max_attempts', r.max_attempts,
      'attempts_used', used,
      'in_progress_attempt_id', inprog,
      'status', st,
      'can_start', st = 'open' and (inprog is not null or used < r.max_attempts),
      'last_attempt_id', last_id,
      'last_score', last_s,
      'last_max_score', last_m
    ));
  end loop;
  return out;
end $$;

-- Bắt đầu (hoặc tiếp tục) một lượt làm bài
create or replace function public.start_attempt(p_assignment_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  asg public.exam_assignments;
  ex public.exams;
  cur public.attempts;
  cnt int;
  v_order jsonb;
  v_id uuid;
  v_deadline timestamptz;
  v_questions jsonb;
  en public.enrollments;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;

  select * into asg from public.exam_assignments where id = p_assignment_id;
  if not found then raise exception 'assignment_not_found'; end if;
  select * into en from public.enrollments where class_id = asg.class_id and student_id = auth.uid();
  if not found then raise exception 'not_enrolled'; end if;
  select * into ex from public.exams where id = asg.exam_id;
  if not ex.is_published then raise exception 'exam_not_published'; end if;

  -- Tiếp tục lượt đang làm dở (còn hạn)
  select * into cur from public.attempts t
    where t.assignment_id = asg.id and t.student_id = auth.uid() and t.submitted_at is null
    order by t.attempt_no desc limit 1;
  if found then
    if now() < cur.deadline then
      v_id := cur.id;
    else
      -- Hết giờ mà chưa nộp: chấm theo đáp án đã lưu
      update public.attempts set submitted_at = deadline where id = cur.id;
      perform public._recompute_score(cur.id);
    end if;
  end if;

  if v_id is null then
    if asg.opens_at is not null and now() < asg.opens_at then raise exception 'not_open_yet'; end if;
    if asg.closes_at is not null and now() > asg.closes_at then raise exception 'closed'; end if;

    select count(*) into cnt from public.attempts t
      where t.assignment_id = asg.id and t.student_id = auth.uid();
    if cnt >= asg.max_attempts then raise exception 'no_attempts_left'; end if;

    select coalesce(jsonb_agg(qu.id order by case when ex.shuffle_questions then random() else qu.position::float end), '[]'::jsonb)
      into v_order
      from public.questions qu where qu.exam_id = ex.id;

    v_deadline := now() + make_interval(mins => ex.duration_minutes);
    if asg.closes_at is not null then v_deadline := least(v_deadline, asg.closes_at); end if;

    insert into public.attempts (assignment_id, student_id, student_name, student_info, attempt_no, question_order, deadline)
    values (asg.id, auth.uid(), en.student_name, en.student_info, cnt + 1, v_order, v_deadline)
    returning id, deadline into v_id, v_deadline;
  end if;

  select * into cur from public.attempts where id = v_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', qu.id, 'type', qu.type, 'points', qu.points, 'body', qu.body)
         order by o.ord), '[]'::jsonb)
    into v_questions
    from jsonb_array_elements_text(cur.question_order) with ordinality as o(qid, ord)
    join public.questions qu on qu.id = o.qid::uuid;

  return jsonb_build_object(
    'attempt_id', cur.id,
    'deadline', cur.deadline,
    'title', ex.title,
    'description', ex.description,
    'duration_minutes', ex.duration_minutes,
    'answers', cur.answers,
    'questions', v_questions
  );
end $$;

-- Lưu đáp án tạm (gọi định kỳ khi học sinh làm bài)
create or replace function public.save_progress(p_attempt_id uuid, p_answers jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
begin
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'invalid_answers'; end if;
  if pg_column_size(p_answers) > 200000 then raise exception 'answers_too_large'; end if;

  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid() for update;
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is not null then raise exception 'already_submitted'; end if;
  if now() > t.deadline + interval '30 seconds' then raise exception 'deadline_passed'; end if;

  update public.attempts set answers = p_answers where id = p_attempt_id;
end $$;

-- Ghi nhận học sinh rời tab/cửa sổ làm bài (chỉ để giáo viên tham khảo)
create or replace function public.log_tab_switch(p_attempt_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.attempts
     set tab_switches = least(tab_switches + 1, 999)
   where id = p_attempt_id and student_id = auth.uid() and submitted_at is null;
$$;

-- Nộp bài: chấm trên server. Gọi lại nhiều lần vẫn an toàn (idempotent).
create or replace function public.submit_attempt(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
  ex_show boolean;
begin
  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid() for update;
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is null then
    update public.attempts set submitted_at = now() where id = p_attempt_id;
    perform public._recompute_score(p_attempt_id);
  end if;
  select e.show_solutions_after_submit into ex_show
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = t.assignment_id;
  return public._shape_result(p_attempt_id, coalesce(ex_show, true));
end $$;

-- Xem lại kết quả của một lượt đã nộp
create or replace function public.get_result(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
  ex_show boolean;
begin
  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid();
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is null then raise exception 'not_submitted'; end if;
  select e.show_solutions_after_submit into ex_show
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = t.assignment_id;
  return public._shape_result(p_attempt_id, coalesce(ex_show, true));
end $$;

-- ---------------------------------------------------------------------
-- RPC cho giáo viên
-- ---------------------------------------------------------------------

-- Lưu toàn bộ đề (một giao dịch). p_exam gồm: id?, title, description, durationMinutes,
-- shuffleQuestions, showSolutionAfterSubmit, isPublished, questions[{id?, type, points, body, answer, explanation, explanationImage}]
create or replace function public.save_exam(p_exam jsonb) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := nullif(p_exam ->> 'id', '')::uuid;
  q jsonb;
  qi int := 0;
  qid uuid;
  keep uuid[] := '{}';
  v_title text := btrim(coalesce(p_exam ->> 'title', ''));
  aid uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if char_length(v_title) < 1 then raise exception 'title_required'; end if;

  if v_id is null then
    insert into public.exams (teacher_id, title, description, duration_minutes, shuffle_questions,
                              show_solutions_after_submit, is_published, updated_at)
    values (auth.uid(), left(v_title, 200), left(coalesce(p_exam ->> 'description', ''), 2000),
            coalesce((p_exam ->> 'durationMinutes')::int, 60),
            coalesce((p_exam ->> 'shuffleQuestions')::boolean, false),
            coalesce((p_exam ->> 'showSolutionAfterSubmit')::boolean, true),
            coalesce((p_exam ->> 'isPublished')::boolean, false), now())
    returning id into v_id;
  else
    update public.exams
       set title = left(v_title, 200),
           description = left(coalesce(p_exam ->> 'description', ''), 2000),
           duration_minutes = coalesce((p_exam ->> 'durationMinutes')::int, duration_minutes),
           shuffle_questions = coalesce((p_exam ->> 'shuffleQuestions')::boolean, shuffle_questions),
           show_solutions_after_submit = coalesce((p_exam ->> 'showSolutionAfterSubmit')::boolean, show_solutions_after_submit),
           is_published = coalesce((p_exam ->> 'isPublished')::boolean, is_published),
           updated_at = now()
     where id = v_id and teacher_id = auth.uid();
    if not found then raise exception 'exam_not_found'; end if;
  end if;

  for q in select value from jsonb_array_elements(coalesce(p_exam -> 'questions', '[]'::jsonb)) loop
    qi := qi + 1;
    qid := coalesce(nullif(q ->> 'id', '')::uuid, gen_random_uuid());
    if exists (select 1 from public.questions where id = qid and exam_id <> v_id) then
      raise exception 'question_id_conflict';
    end if;

    insert into public.questions (id, exam_id, position, type, points, body)
    values (qid, v_id, qi,
            coalesce(q ->> 'type', 'multiple_choice'),
            greatest(coalesce((q ->> 'points')::numeric, 1), 0.01),
            coalesce(q -> 'body', '{}'::jsonb))
    on conflict (id) do update
      set position = excluded.position,
          type = excluded.type,
          points = excluded.points,
          body = excluded.body;

    insert into public.question_keys (question_id, answer, explanation, explanation_image)
    values (qid, q -> 'answer',
            left(coalesce(q ->> 'explanation', ''), 20000),
            coalesce(q ->> 'explanationImage', ''))
    on conflict (question_id) do update
      set answer = excluded.answer,
          explanation = excluded.explanation,
          explanation_image = excluded.explanation_image;

    keep := keep || qid;
  end loop;

  delete from public.questions where exam_id = v_id and id <> all(keep);

  -- Đề đã có bài nộp: chấm lại theo đáp án mới để điểm luôn khớp với đề
  for aid in
    select t.id from public.attempts t
      join public.exam_assignments asg on asg.id = t.assignment_id
     where asg.exam_id = v_id and t.submitted_at is not null
  loop
    perform public._recompute_score(aid);
  end loop;

  return v_id;
end $$;

-- Giao đề cho lớp (kiểm tra quyền sở hữu cả đề lẫn lớp)
create or replace function public.assign_exam(
  p_exam_id uuid, p_class_id uuid, p_opens_at timestamptz, p_closes_at timestamptz, p_max_attempts int
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  if not public.owns_exam(p_exam_id) or not public.owns_class(p_class_id) then
    raise exception 'not_found';
  end if;
  insert into public.exam_assignments (exam_id, class_id, opens_at, closes_at, max_attempts)
  values (p_exam_id, p_class_id, p_opens_at, p_closes_at, coalesce(p_max_attempts, 1))
  on conflict (exam_id, class_id) do update
    set opens_at = excluded.opens_at,
        closes_at = excluded.closes_at,
        max_attempts = excluded.max_attempts
  returning id into v_id;
  return v_id;
end $$;

-- Chấm tay tự luận (điểm tối đa của từng câu được giới hạn ở server)
create or replace function public.grade_attempt(p_attempt_id uuid, p_manual jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  k text;
  v jsonb;
begin
  if not public.owns_assignment((select assignment_id from public.attempts where id = p_attempt_id)) then
    raise exception 'not_found';
  end if;
  if p_manual is null or jsonb_typeof(p_manual) <> 'object' then raise exception 'invalid_manual_scores'; end if;
  for k, v in select key, value from jsonb_each(p_manual) loop
    if jsonb_typeof(v) <> 'number' then raise exception 'invalid_manual_scores'; end if;
  end loop;

  update public.attempts set manual_scores = p_manual where id = p_attempt_id;
  perform public._recompute_score(p_attempt_id);
  return public._shape_result(p_attempt_id, true);
end $$;

-- Chi tiết một bài nộp cho giáo viên (luôn thấy đáp án)
create or replace function public.get_attempt_detail(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.owns_assignment((select assignment_id from public.attempts where id = p_attempt_id)) then
    raise exception 'not_found';
  end if;
  return public._shape_result(p_attempt_id, true);
end $$;

-- Thống kê đề: số bài, điểm trung bình, tỉ lệ đúng theo từng câu
create or replace function public.exam_stats(p_exam_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  p jsonb;
  it jsonb;
  qid text;
  tot jsonb := '{}'::jsonb;
  cur jsonb;
  n_attempts int := 0;
  sum_scores numeric := 0;
  qs jsonb := '[]'::jsonb;
  q record;
begin
  if not public.owns_exam(p_exam_id) then raise exception 'not_found'; end if;

  for r in
    select t.id, t.score from public.attempts t
      join public.exam_assignments asg on asg.id = t.assignment_id
     where asg.exam_id = p_exam_id and t.submitted_at is not null
  loop
    n_attempts := n_attempts + 1;
    sum_scores := sum_scores + coalesce(r.score, 0);
    p := public._grade_attempt_payload(r.id);
    for it in select value from jsonb_array_elements(p -> 'items') loop
      qid := it ->> 'question_id';
      cur := coalesce(tot -> qid, '{"n":0,"ok":0}'::jsonb);
      cur := jsonb_build_object(
        'n', (cur ->> 'n')::int + 1,
        'ok', (cur ->> 'ok')::int + (case when it -> 'is_correct' = 'true'::jsonb then 1 else 0 end)
      );
      tot := jsonb_set(tot, array[qid], cur);
    end loop;
  end loop;

  for q in
    select qu.id, qu.position, qu.type, qu.points from public.questions qu
    where qu.exam_id = p_exam_id order by qu.position
  loop
    cur := coalesce(tot -> q.id::text, '{"n":0,"ok":0}'::jsonb);
    qs := qs || jsonb_build_array(jsonb_build_object(
      'question_id', q.id, 'position', q.position, 'type', q.type, 'points', q.points,
      'answered', (cur ->> 'n')::int,
      'correct', (cur ->> 'ok')::int,
      'correct_rate', case when (cur ->> 'n')::int = 0 then null
                           else round(((cur ->> 'ok')::numeric / (cur ->> 'n')::numeric), 4) end
    ));
  end loop;

  return jsonb_build_object(
    'submitted', n_attempts,
    'average_score', case when n_attempts = 0 then null else round(sum_scores / n_attempts, 2) end,
    'questions', qs
  );
end $$;

-- ---------------------------------------------------------------------
-- Quyền thực thi: khóa mọi hàm nội bộ, chỉ mở RPC cần thiết cho người dùng đã đăng nhập
-- ---------------------------------------------------------------------
-- Supabase cấp EXECUTE cho anon/authenticated theo mặc định, nên phải thu hồi cả hai.
revoke execute on all functions in schema public from public, anon, authenticated;

-- Hàm kiểm tra quyền dùng trong RLS được gọi bởi người dùng đã đăng nhập
grant execute on function public.owns_exam(uuid) to authenticated;
grant execute on function public.owns_class(uuid) to authenticated;
grant execute on function public.owns_question(uuid) to authenticated;
grant execute on function public.owns_assignment(uuid) to authenticated;

grant execute on function public.join_class(text, text, text) to authenticated;
grant execute on function public.my_assignments() to authenticated;
grant execute on function public.start_attempt(uuid) to authenticated;
grant execute on function public.save_progress(uuid, jsonb) to authenticated;
grant execute on function public.log_tab_switch(uuid) to authenticated;
grant execute on function public.submit_attempt(uuid) to authenticated;
grant execute on function public.get_result(uuid) to authenticated;
grant execute on function public.save_exam(jsonb) to authenticated;
grant execute on function public.assign_exam(uuid, uuid, timestamptz, timestamptz, int) to authenticated;
grant execute on function public.grade_attempt(uuid, jsonb) to authenticated;
grant execute on function public.get_attempt_detail(uuid) to authenticated;
grant execute on function public.exam_stats(uuid) to authenticated;
grant execute on function public.gen_join_code() to authenticated;
