-- Sẵn sàng thương mại: gói Pro bằng mã kích hoạt, đảo đáp án, và các sửa đổi theo Supabase advisor.

-- ---------------------------------------------------------------------
-- 1. Advisor: search_path cố định, chỉ mục khóa ngoại, RLS gọi auth.uid() một lần mỗi truy vấn
-- ---------------------------------------------------------------------
alter function public._free_exam_limit() set search_path = public, pg_temp;
alter function public._ai_monthly_limit() set search_path = public, pg_temp;

create index if not exists attempts_student_idx on public.attempts (student_id);
create index if not exists classes_teacher_idx on public.classes (teacher_id);
create index if not exists exams_teacher_idx on public.exams (teacher_id);

alter policy teachers_own_select on public.teachers using (id = (select auth.uid()));
alter policy teachers_own_update on public.teachers
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
alter policy classes_owner_all on public.classes
  using (teacher_id = (select auth.uid())) with check (teacher_id = (select auth.uid()));
alter policy exams_owner_all on public.exams
  using (teacher_id = (select auth.uid())) with check (teacher_id = (select auth.uid()));
alter policy question_bank_owner_all on public.question_bank
  using (teacher_id = (select auth.uid())) with check (teacher_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 2. Gói Pro
-- ---------------------------------------------------------------------
-- Giáo viên chỉ được UPDATE cột display_name (xem 20260104), nên không tự đổi được pro_until.
alter table public.teachers add column pro_until timestamptz;

create table public.license_codes (
  code text primary key,
  days int not null check (days between 1 and 3660),
  note text not null default '',
  created_at timestamptz not null default now(),
  redeemed_by uuid references public.teachers(id) on delete set null,
  redeemed_at timestamptz
);
create index license_codes_redeemed_by_idx on public.license_codes (redeemed_by);
alter table public.license_codes enable row level security;
revoke all on public.license_codes from anon, authenticated;

create or replace function public._teacher_is_pro(uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select t.pro_until > now() from public.teachers t where t.id = uid), false);
$$;
revoke execute on function public._teacher_is_pro(uuid) from public, anon, authenticated;

create or replace function public._ai_pro_monthly_limit() returns int
language sql immutable set search_path = public, pg_temp as $$ select 300 $$;
revoke execute on function public._ai_pro_monthly_limit() from public, anon, authenticated;

create or replace function public._ai_limit_for(uid uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public._teacher_is_pro(uid) then public._ai_pro_monthly_limit() else public._ai_monthly_limit() end;
$$;
revoke execute on function public._ai_limit_for(uuid) from public, anon, authenticated;

-- Chủ hệ thống tạo mã sau khi nhận thanh toán (SQL Editor hoặc service_role):
--   select public.create_license_code(365, 'Cô Lan - chuyển khoản 30/12');
create or replace function public.create_license_code(p_days int, p_note text default '') returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  b bytea := extensions.gen_random_bytes(12);
  v_code text := 'EXL';
  i int;
begin
  for i in 0..11 loop
    if i % 4 = 0 then v_code := v_code || '-'; end if;
    v_code := v_code || substr(alphabet, (get_byte(b, i) % length(alphabet)) + 1, 1);
  end loop;
  insert into public.license_codes (code, days, note) values (v_code, p_days, coalesce(p_note, ''));
  return v_code;
end $$;
revoke execute on function public.create_license_code(int, text) from public, anon, authenticated;
grant execute on function public.create_license_code(int, text) to service_role;

create or replace function public.my_plan() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t public.teachers;
begin
  select * into t from public.teachers where id = auth.uid();
  if not found then raise exception 'not_teacher'; end if;
  return jsonb_build_object(
    'in_trial', public._teacher_in_trial(t.id),
    'trial_ends_at', t.trial_started_at + interval '7 days',
    'exam_count', (select count(*) from public.exams where teacher_id = t.id),
    'exam_limit', public._free_exam_limit(),
    'is_pro', public._teacher_is_pro(t.id),
    'pro_until', t.pro_until,
    'ai_used', coalesce((select u.calls from public.ai_usage u
                          where u.teacher_id = t.id and u.month = date_trunc('month', now())::date), 0),
    'ai_limit', public._ai_limit_for(t.id)
  );
end $$;

create or replace function public.redeem_license(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  raw text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_code text;
  v_days int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.teachers where id = auth.uid()) then raise exception 'not_teacher'; end if;
  v_code := substr(raw, 1, 3) || '-' || substr(raw, 4, 4) || '-' || substr(raw, 8, 4) || '-' || substr(raw, 12);

  -- Một câu UPDATE có điều kiện: hai lượt đổi mã song song chỉ có một lượt thành công
  update public.license_codes
     set redeemed_by = auth.uid(), redeemed_at = now()
   where code = v_code and redeemed_at is null
  returning days into v_days;
  if not found then raise exception 'invalid_license'; end if;

  update public.teachers
     set pro_until = greatest(coalesce(pro_until, now()), now()) + make_interval(days => v_days)
   where id = auth.uid();
  return public.my_plan();
end $$;
revoke execute on function public.redeem_license(text) from public, anon, authenticated;
grant execute on function public.redeem_license(text) to authenticated;

create or replace function public._exams_quota_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Tuần tự hóa các lượt tạo đề của cùng một giáo viên để không vượt hạn mức khi gọi song song
  perform pg_advisory_xact_lock(hashtext(new.teacher_id::text));
  if not public._teacher_in_trial(new.teacher_id)
     and not public._teacher_is_pro(new.teacher_id)
     and (select count(*) from public.exams where teacher_id = new.teacher_id) >= public._free_exam_limit() then
    raise exception 'exam_quota_reached';
  end if;
  return new;
end $$;

create or replace function public.ai_consume() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_month date := date_trunc('month', now())::date;
  v_calls int;
  v_limit int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.teachers where id = auth.uid()) then raise exception 'not_teacher'; end if;
  v_limit := public._ai_limit_for(auth.uid());

  insert into public.ai_usage (teacher_id, month, calls) values (auth.uid(), v_month, 0)
  on conflict (teacher_id, month) do nothing;

  -- Cập nhật có điều kiện là nguyên tử: hai lượt song song không thể cùng vượt hạn mức
  update public.ai_usage set calls = calls + 1
   where teacher_id = auth.uid() and month = v_month and calls < v_limit
  returning calls into v_calls;

  if v_calls is null then raise exception 'ai_quota_reached'; end if;
  return jsonb_build_object('used', v_calls, 'limit', v_limit);
end $$;

-- ---------------------------------------------------------------------
-- 3. Đảo đáp án
-- ---------------------------------------------------------------------
alter table public.exams add column shuffle_options boolean not null default false;
alter table public.attempts add column option_order jsonb not null default '{}'::jsonb;

-- Sắp lại phương án theo hoán vị và kèm optionKeys (chữ cái gốc của từng vị trí hiển thị)
create or replace function public._permute_body(p_body jsonb, p_keys jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select case when p_keys is null then p_body else
    p_body || jsonb_build_object(
      'options', (select jsonb_agg(coalesce(p_body -> 'options' -> (ascii(k.value) - 65), '""'::jsonb) order by k.ord)
                    from jsonb_array_elements_text(p_keys) with ordinality as k(value, ord)),
      'optionKeys', p_keys)
  end;
$$;
revoke execute on function public._permute_body(jsonb, jsonb) from public, anon, authenticated;

-- p_option_keys: trình duyệt hiểu body.optionKeys. Trang cũ (mở từ trước khi cập nhật) không gửi tham số này;
-- khi đó không đảo đáp án, nếu không nó sẽ lưu chữ cái theo vị trí và bị chấm sai.
drop function public.start_attempt(uuid);
create function public.start_attempt(p_assignment_id uuid, p_option_keys boolean default false) returns jsonb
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
  v_option_order jsonb := '{}'::jsonb;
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

    -- Đảo câu chỉ trong từng loại câu, giữ nguyên thứ tự các phần của đề
    select coalesce(jsonb_agg(s.id order by
             case when ex.shuffle_questions then s.part else s.position end,
             case when ex.shuffle_questions then random() else 0 end), '[]'::jsonb)
      into v_order
      from (
        select qu.id, qu.position, min(qu.position) over (partition by qu.type) as part
        from public.questions qu where qu.exam_id = ex.id
      ) s;

    -- Đảo đáp án: lưu hoán vị A-D cho từng câu trắc nghiệm đủ 4 phương án.
    -- Đáp án học sinh vẫn lưu theo chữ cái gốc nên việc chấm điểm không đổi.
    if ex.shuffle_options and p_option_keys then
      select coalesce(jsonb_object_agg(qu.id, (
               select jsonb_agg(l order by random())
               from unnest(array['A', 'B', 'C', 'D']) as l
               where qu.id is not null  -- tham chiếu dòng ngoài để mỗi câu có một hoán vị riêng
             )), '{}'::jsonb)
        into v_option_order
        from public.questions qu
       where qu.exam_id = ex.id and qu.type = 'multiple_choice'
         and jsonb_array_length(coalesce(qu.body -> 'options', '[]'::jsonb)) = 4
         and not exists (select 1 from jsonb_array_elements_text(qu.body -> 'options') o where btrim(o) = '');
    end if;

    v_deadline := now() + make_interval(mins => ex.duration_minutes);
    if asg.closes_at is not null then v_deadline := least(v_deadline, asg.closes_at); end if;

    insert into public.attempts (assignment_id, student_id, student_name, student_info, attempt_no, question_order, option_order, deadline)
    values (asg.id, auth.uid(), en.student_name, en.student_info, cnt + 1, v_order, v_option_order, v_deadline)
    returning id, deadline into v_id, v_deadline;
  end if;

  select * into cur from public.attempts where id = v_id;
  if cur.option_order <> '{}'::jsonb and not coalesce(p_option_keys, false) then
    raise exception 'client_outdated: Hãy tải lại trang (F5) rồi làm tiếp bài.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', qu.id, 'type', qu.type, 'points', qu.points,
           'body', public._permute_body(qu.body, cur.option_order -> (qu.id::text)))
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
-- Hàm tạo lại nên quyền trở về mặc định: thu hồi rồi cấp lại
revoke execute on function public.start_attempt(uuid, boolean) from public, anon, authenticated;
grant execute on function public.start_attempt(uuid, boolean) to authenticated;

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
    -- Thứ tự phương án mà học sinh đã thấy (nếu đề đảo đáp án)
    if a.option_order ? (e ->> 'question_id') then
      e := e || jsonb_build_object('option_keys', a.option_order -> (e ->> 'question_id'));
    end if;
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
    'question_order', a.question_order,
    'items', out_items
  );
end $$;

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
    -- Hạn mức đề do trigger exams_quota_check trên public.exams kiểm tra
    insert into public.exams (teacher_id, title, description, duration_minutes, shuffle_questions,
                              shuffle_options, show_solutions_after_submit, show_item_results, is_published, updated_at)
    values (auth.uid(), left(v_title, 200), left(coalesce(p_exam ->> 'description', ''), 2000),
            coalesce((p_exam ->> 'durationMinutes')::int, 60),
            coalesce((p_exam ->> 'shuffleQuestions')::boolean, false),
            coalesce((p_exam ->> 'shuffleOptions')::boolean, false),
            coalesce((p_exam ->> 'showSolutionAfterSubmit')::boolean, true),
            coalesce((p_exam ->> 'showItemResults')::boolean, true),
            coalesce((p_exam ->> 'isPublished')::boolean, false), now())
    returning id into v_id;
  else
    update public.exams
       set title = left(v_title, 200),
           description = left(coalesce(p_exam ->> 'description', ''), 2000),
           duration_minutes = coalesce((p_exam ->> 'durationMinutes')::int, duration_minutes),
           shuffle_questions = coalesce((p_exam ->> 'shuffleQuestions')::boolean, shuffle_questions),
           shuffle_options = coalesce((p_exam ->> 'shuffleOptions')::boolean, shuffle_options),
           show_solutions_after_submit = coalesce((p_exam ->> 'showSolutionAfterSubmit')::boolean, show_solutions_after_submit),
            show_item_results = coalesce((p_exam ->> 'showItemResults')::boolean, show_item_results),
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
