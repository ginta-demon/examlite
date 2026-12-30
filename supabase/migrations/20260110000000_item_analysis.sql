-- Phân tích câu hỏi sau khi nộp bài. Chỉ giáo viên sở hữu đề gọi được.
-- Mỗi học sinh tính lượt nộp đầu tiên; chấm đúng/sai dùng chung _grade_attempt_payload với điểm thật.
create or replace function public.item_analysis(p_exam_id uuid, p_class_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  result jsonb;
begin
  if not public.owns_exam(p_exam_id) then raise exception 'not_found'; end if;

  with firsts as (
    select distinct on (t.student_id)
           t.id, t.student_id, t.question_order, coalesce(t.score / nullif(t.max_score, 0), 0) as ratio
      from public.attempts t
      join public.exam_assignments asg on asg.id = t.assignment_id
     where asg.exam_id = p_exam_id and t.submitted_at is not null
       and (p_class_id is null or asg.class_id = p_class_id)
     order by t.student_id, t.submitted_at, t.attempt_no
  ),
  ranked as (
    select f.id, f.question_order,
           row_number() over (order by f.ratio desc, f.student_id) as from_top,
           row_number() over (order by f.ratio, f.student_id desc) as from_bottom,
           count(*) over () as n
      from firsts f
  ),
  items as materialized (
    select (it ->> 'question_id')::uuid as question_id,
           r.from_top <= ceil(r.n * 0.27) as in_upper,
           r.from_bottom <= ceil(r.n * 0.27) as in_lower,
           it -> 'user_answer' as answer,
           btrim(coalesce(it #>> '{user_answer}', '')) as answer_text,
           it -> 'is_correct' = 'true'::jsonb as is_correct,
           (it ->> 'earned')::numeric as earned,
           (it ->> 'points')::numeric as points
      from ranked r
     cross join lateral jsonb_array_elements(public._grade_attempt_payload(r.id) -> 'items') as it
     where it ->> 'type' <> 'essay'
       -- Câu được thêm sau khi học sinh làm bài không tính cho bài đó
       and (jsonb_array_length(r.question_order) = 0 or r.question_order ? (it ->> 'question_id'))
  ),
  per_question as (
    select q.id, q.position, q.type, q.body,
           case when q.type = 'multiple_choice'
                then to_jsonb(upper(btrim(coalesce(nullif(k.answer #>> '{}', ''), 'A'))))
                else k.answer end as key,
           s.*
      from public.questions q
      left join public.question_keys k on k.question_id = q.id
     cross join lateral (
       select count(*) as students,
              count(*) filter (where i.in_upper) as upper_size,
              count(*) filter (where i.is_correct) as correct,
              round(sum(i.earned) / nullif(sum(i.points), 0), 4) as rate,
              round(sum(i.earned) filter (where i.in_upper) / nullif(sum(i.points) filter (where i.in_upper), 0), 4) as upper_rate,
              round(sum(i.earned) filter (where i.in_lower) / nullif(sum(i.points) filter (where i.in_lower), 0), 4) as lower_rate
         from items i where i.question_id = q.id
     ) s
     where q.exam_id = p_exam_id and q.type <> 'essay'
  )
  select jsonb_build_object(
    'students', (select count(*) from ranked),
    'group_size', coalesce((select ceil(count(*) * 0.27)::int from ranked), 0),
    'questions', coalesce(jsonb_agg(
      jsonb_build_object(
        'question_id', p.id, 'position', p.position, 'type', p.type,
        'students', p.students, 'upper_size', p.upper_size,
        'rate', p.rate, 'upper_rate', p.upper_rate, 'lower_rate', p.lower_rate,
        'key', p.key
      ) || case p.type
        when 'multiple_choice' then jsonb_build_object('choices', (
          select jsonb_object_agg(o.letter, jsonb_build_object('all', c.total, 'upper', c.top))
            from unnest(array['A', 'B', 'C', 'D', 'blank']) as o(letter)
           cross join lateral (
             select count(*) as total, count(*) filter (where i.in_upper) as top
               from items i
              where i.question_id = p.id
                and o.letter = case when upper(i.answer_text) in ('A', 'B', 'C', 'D') then upper(i.answer_text) else 'blank' end
           ) c
        ))
        when 'true_false' then jsonb_build_object('items', (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'key', si.value ->> 'key',
                   'answer', coalesce(p.key -> (si.value ->> 'key'), 'null'::jsonb),
                   'opposite', c.total, 'opposite_upper', c.top
                 ) order by si.ordinality), '[]'::jsonb)
            from jsonb_array_elements(p.body -> 'subItems') with ordinality as si(value, ordinality)
           cross join lateral (
             select count(*) as total, count(*) filter (where i.in_upper) as top
               from items i
              where i.question_id = p.id
                -- ý bỏ trống không tính là chọn ngược
                and i.answer ->> (si.value ->> 'key') <> p.key ->> (si.value ->> 'key')
           ) c
        ))
        else jsonb_build_object('correct', p.correct, 'wrong', (
          select coalesce(jsonb_agg(jsonb_build_object('answer', w.answer, 'count', w.total) order by w.total desc, w.answer), '[]'::jsonb)
            from (
              select left(min(i.answer_text), 80) as answer, count(*) as total
                from items i
               where i.question_id = p.id and not i.is_correct and i.answer_text <> ''
               group by lower(replace(regexp_replace(i.answer_text, '\s+', '', 'g'), '.', ','))
               order by count(*) desc, min(i.answer_text)
               limit 3
            ) w
        ))
      end
      order by p.position
    ), '[]'::jsonb)
  ) into result
  from per_question p;

  return result;
end $$;

revoke execute on function public.item_analysis(uuid, uuid) from public, anon, authenticated;
grant execute on function public.item_analysis(uuid, uuid) to authenticated;
