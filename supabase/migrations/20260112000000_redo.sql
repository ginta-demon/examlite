-- Làm lại câu sai: học sinh trả lời lại sau khi nộp, giáo viên xem ai đã sửa được.
-- Không đụng tới bài nộp và điểm; chỉ ghi trạng thái "đã sửa" và lý do sai.
create table public.redo_items (
  student_id uuid not null references auth.users(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  tries int not null default 0,
  fixed_at timestamptz,
  reason text check (reason in ('careless', 'unknown', 'misread', 'time')),
  updated_at timestamptz not null default now(),
  primary key (student_id, question_id)
);
create index redo_items_question_idx on public.redo_items (question_id);
-- Không có policy: chỉ truy cập qua các hàm bên dưới
alter table public.redo_items enable row level security;
revoke all on public.redo_items from anon, authenticated;

-- Câu sai (kể cả bỏ trống) của một bài đã nộp; tự luận không tính
create or replace function public._wrong_questions(p_attempt uuid) returns setof uuid
language sql stable set search_path = public, pg_temp as $$
  select (it ->> 'question_id')::uuid
    from public.attempts a
   cross join lateral jsonb_array_elements(public._grade_attempt_payload(a.id) -> 'items') as it
   where a.id = p_attempt
     and it ->> 'type' <> 'essay'
     and it -> 'is_correct' = 'false'::jsonb
     -- Câu được thêm sau khi học sinh làm bài không tính cho bài đó
     and (jsonb_array_length(a.question_order) = 0 or a.question_order ? (it ->> 'question_id'))
$$;

-- Chỉ cho làm lại khi việc báo đúng/sai không giúp ai dò ra đáp án:
-- đề đã công bố lời giải, hoặc mọi đợt giao đề đã đóng và không còn ai đang làm.
-- Đề chỉ hiện điểm thì không bao giờ.
create or replace function public._redo_open(p_exam uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce(e.show_item_results, true) and (
           coalesce(e.show_solutions_after_submit, true)
           or (
             not exists (
               select 1 from public.exam_assignments o
                where o.exam_id = e.id and (o.closes_at is null or o.closes_at > now() - interval '1 minute')
             )
             -- Đóng đề sớm không rút ngắn hạn của lượt đang làm
             and not exists (
               select 1 from public.attempts x
                 join public.exam_assignments o on o.id = x.assignment_id
                where o.exam_id = e.id and x.submitted_at is null and x.deadline > now() - interval '1 minute'
             )
           )
         )
    from public.exams e
   where e.id = p_exam
$$;

create or replace function public._redo_allowed(p_attempt uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select public._redo_open(asg.exam_id)
    from public.attempts a
    join public.exam_assignments asg on asg.id = a.assignment_id
   where a.id = p_attempt
$$;

-- Bài đã nộp của chính người gọi
create or replace function public._own_submitted_attempt(p_attempt uuid) returns public.attempts
language plpgsql stable set search_path = public, pg_temp as $$
declare
  t public.attempts;
begin
  select * into t from public.attempts where id = p_attempt and student_id = auth.uid();
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is null then raise exception 'not_submitted'; end if;
  return t;
end $$;

create or replace function public.get_redo(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts := public._own_submitted_attempt(p_attempt_id);
  v_items jsonb;
begin
  if not coalesce(public._redo_allowed(t.id), false) then
    return jsonb_build_object('allowed', false, 'items', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'question_id', q.id,
           'tries', coalesce(r.tries, 0),
           -- "Đã sửa" chỉ tính cho bài này nếu sửa sau khi nộp nó
           'fixed', coalesce(r.fixed_at > t.submitted_at, false),
           'reason', r.reason
         ) order by q.position), '[]'::jsonb)
    into v_items
    from public._wrong_questions(t.id) as w(id)
    join public.questions q on q.id = w.id
    left join public.redo_items r on r.question_id = q.id and r.student_id = t.student_id;
  return jsonb_build_object('allowed', true, 'items', v_items);
end $$;

create or replace function public.submit_redo(p_attempt_id uuid, p_question_id uuid, p_answer jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts := public._own_submitted_attempt(p_attempt_id);
  q public.questions;
  v_key jsonb;
  v_ok boolean;
  v_tries int;
begin
  if not coalesce(public._redo_allowed(t.id), false) then raise exception 'redo_not_allowed'; end if;
  if p_question_id is null or p_question_id not in (select public._wrong_questions(t.id)) then
    raise exception 'not_in_redo';
  end if;
  if octet_length(coalesce(p_answer::text, '')) > 2000 then raise exception 'answers_too_large'; end if;

  select * into q from public.questions where id = p_question_id;
  select k.answer into v_key from public.question_keys k where k.question_id = q.id;
  v_ok := coalesce((public.grade_question(q.type, q.body, v_key, coalesce(p_answer, 'null'::jsonb), q.points) ->> 'isCorrect')::boolean, false);

  insert into public.redo_items as r (student_id, question_id, tries, fixed_at)
  values (t.student_id, q.id, 1, case when v_ok then now() end)
  on conflict (student_id, question_id) do update
    set tries = r.tries + 1,
        -- Giữ mốc sửa đầu tiên sau bài này
        fixed_at = case when v_ok and (r.fixed_at is null or r.fixed_at <= t.submitted_at) then now() else r.fixed_at end,
        updated_at = now()
  returning r.tries into v_tries;

  return jsonb_build_object('correct', v_ok, 'tries', v_tries);
end $$;

create or replace function public.set_redo_reason(p_attempt_id uuid, p_question_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts := public._own_submitted_attempt(p_attempt_id);
begin
  if not coalesce(public._redo_allowed(t.id), false) then raise exception 'redo_not_allowed'; end if;
  if p_question_id is null or p_question_id not in (select public._wrong_questions(t.id)) then
    raise exception 'not_in_redo';
  end if;
  if p_reason is not null and p_reason not in ('careless', 'unknown', 'misread', 'time') then
    raise exception 'invalid_reason';
  end if;
  insert into public.redo_items (student_id, question_id, reason)
  values (t.student_id, p_question_id, p_reason)
  on conflict (student_id, question_id) do update set reason = excluded.reason, updated_at = now();
end $$;

-- Giáo viên: theo lượt nộp đầu tiên của mỗi học sinh (cùng cách tính với item_analysis)
create or replace function public.redo_stats(p_exam_id uuid, p_class_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  result jsonb;
begin
  if not public.owns_exam(p_exam_id) then raise exception 'not_found'; end if;

  with firsts as (
    select distinct on (t.student_id) t.id, t.student_id, t.submitted_at
      from public.attempts t
      join public.exam_assignments asg on asg.id = t.assignment_id
     where asg.exam_id = p_exam_id and t.submitted_at is not null
       and (p_class_id is null or asg.class_id = p_class_id)
     order by t.student_id, t.submitted_at, t.attempt_no
  ),
  wrong as materialized (
    select f.id as attempt_id, w.id as question_id,
           coalesce(r.fixed_at > f.submitted_at, false) as fixed, r.reason
      from firsts f
     cross join lateral public._wrong_questions(f.id) as w(id)
      left join public.redo_items r on r.student_id = f.student_id and r.question_id = w.id
  ),
  per_question as (
    select w.question_id, q.position, count(*) as wrong, count(*) filter (where w.fixed) as fixed
      from wrong w
      join public.questions q on q.id = w.question_id
     group by w.question_id, q.position
  ),
  per_attempt as (
    select attempt_id, count(*) as wrong, count(*) filter (where fixed) as fixed
      from wrong group by attempt_id
  )
  select jsonb_build_object(
    'open', coalesce(public._redo_open(p_exam_id), false),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'question_id', p.question_id, 'position', p.position, 'wrong', p.wrong, 'fixed', p.fixed,
               'reasons', (
                 select coalesce(jsonb_object_agg(c.reason, c.n), '{}'::jsonb)
                   from (select w.reason, count(*) as n from wrong w
                          where w.question_id = p.question_id and w.reason is not null
                          group by w.reason) c
               )
             ) order by p.position)
        from per_question p), '[]'::jsonb),
    'attempts', coalesce((
      select jsonb_agg(jsonb_build_object('attempt_id', a.attempt_id, 'wrong', a.wrong, 'fixed', a.fixed))
        from per_attempt a), '[]'::jsonb)
  ) into result;

  return result;
end $$;

revoke execute on function public._wrong_questions(uuid) from public, anon, authenticated;
revoke execute on function public._redo_open(uuid) from public, anon, authenticated;
revoke execute on function public._redo_allowed(uuid) from public, anon, authenticated;
revoke execute on function public._own_submitted_attempt(uuid) from public, anon, authenticated;
revoke execute on function public.get_redo(uuid) from public, anon, authenticated;
revoke execute on function public.submit_redo(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.set_redo_reason(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.redo_stats(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_redo(uuid) to authenticated;
grant execute on function public.submit_redo(uuid, uuid, jsonb) to authenticated;
grant execute on function public.set_redo_reason(uuid, uuid, text) to authenticated;
grant execute on function public.redo_stats(uuid, uuid) to authenticated;
