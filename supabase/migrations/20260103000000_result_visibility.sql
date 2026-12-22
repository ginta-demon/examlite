-- Chế độ hiển thị kết quả sau khi nộp bài.
--
-- Thêm cột show_item_results: khi tắt, học sinh chỉ thấy tổng điểm
-- (submit_attempt và get_result trả items rỗng). Kết hợp với
-- show_solutions_after_submit đã có:
--   * đáp án + lời giải bật, chi tiết từng câu bật  -> "Hiện đầy đủ"
--   * đáp án + lời giải tắt, chi tiết từng câu bật  -> "Chỉ đúng/sai từng câu"
--   * đáp án + lời giải tắt, chi tiết từng câu tắt  -> "Chỉ tổng điểm"
-- Giáo viên (grade_attempt, get_attempt_detail) không bị ảnh hưởng.
-- save_exam và các hàm trả kết quả được tạo lại nguyên thân từ init,
-- chỉ thêm đúng phần liên quan. Quyền EXECUTE được giữ nguyên khi
-- create or replace.

alter table public.exams
  add column if not exists show_item_results boolean not null default true;

create or replace function public.submit_attempt(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
  ex_show boolean;
  ex_items boolean;
  v jsonb;
begin
  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid() for update;
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is null then
    update public.attempts set submitted_at = now() where id = p_attempt_id;
    perform public._recompute_score(p_attempt_id);
  end if;
  select e.show_solutions_after_submit, e.show_item_results into ex_show, ex_items
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = t.assignment_id;
  v := public._shape_result(p_attempt_id, coalesce(ex_show, true));
  if not coalesce(ex_items, true) then
    v := jsonb_set(v, '{items}', '[]'::jsonb);
  end if;
  return v;
end $$;

-- Xem lại kết quả của một lượt đã nộp
create or replace function public.get_result(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
  ex_show boolean;
  ex_items boolean;
  v jsonb;
begin
  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid();
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is null then raise exception 'not_submitted'; end if;
  select e.show_solutions_after_submit, e.show_item_results into ex_show, ex_items
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = t.assignment_id;
  v := public._shape_result(p_attempt_id, coalesce(ex_show, true));
  if not coalesce(ex_items, true) then
    v := jsonb_set(v, '{items}', '[]'::jsonb);
  end if;
  return v;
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
