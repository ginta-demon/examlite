-- Dùng thử 7 ngày, sau đó gói miễn phí giới hạn 3 đề (chỉ tính đề mới).
-- Hạn mức được kiểm tra ở server bằng trigger BEFORE INSERT trên exams; giao diện chỉ hiển thị trạng thái qua my_plan().

alter table public.teachers
  add column trial_started_at timestamptz not null default now();

-- Giáo viên không được tự sửa mốc dùng thử qua API bảng (policy teachers_own_update cho phép UPDATE cả dòng).
revoke update on public.teachers from authenticated;
grant update (display_name) on public.teachers to authenticated;

-- Còn trong thời gian dùng thử? Trả về false khi không có hồ sơ giáo viên.
create or replace function public._teacher_in_trial(uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select t.trial_started_at + interval '7 days' > now() from public.teachers t where t.id = uid),
    false);
$$;
revoke execute on function public._teacher_in_trial(uuid) from public, anon, authenticated;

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
    'exam_limit', 3
  );
end $$;
revoke execute on function public.my_plan() from public, anon, authenticated;
grant execute on function public.my_plan() to authenticated;

-- Hạn mức đề mới: kiểm tra bằng trigger để mọi đường INSERT (save_exam lẫn PostgREST trực tiếp) đều bị chặn.
create or replace function public._exams_quota_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Tuần tự hóa các lượt tạo đề của cùng một giáo viên để không vượt hạn mức khi gọi song song
  perform pg_advisory_xact_lock(hashtext(new.teacher_id::text));
  if not public._teacher_in_trial(new.teacher_id) and (
    select count(*) from public.exams where teacher_id = new.teacher_id
  ) >= 3 then
    raise exception 'exam_quota_reached';
  end if;
  return new;
end $$;
revoke execute on function public._exams_quota_check() from public, anon, authenticated;

create trigger exams_quota_check before insert on public.exams
  for each row execute function public._exams_quota_check();

-- save_exam: giữ nguyên thân từ 20260103000000_result_visibility.sql (hạn mức do trigger ở trên đảm nhiệm).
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
                              show_solutions_after_submit, show_item_results, is_published, updated_at)
    values (auth.uid(), left(v_title, 200), left(coalesce(p_exam ->> 'description', ''), 2000),
            coalesce((p_exam ->> 'durationMinutes')::int, 60),
            coalesce((p_exam ->> 'shuffleQuestions')::boolean, false),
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
revoke execute on function public.save_exam(jsonb) from public, anon, authenticated;
grant execute on function public.save_exam(jsonb) to authenticated;
