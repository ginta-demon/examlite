-- Câu dùng chung dữ kiện ("Với hình chóp ở Câu 23") đi thành một cụm khi đảo câu.
-- Quy tắc nhận diện phải giống public/js/question-refs.js (trình duyệt dùng nó để đánh lại số câu khi hiển thị).

-- Với mỗi câu của đề: số thứ tự của câu đầu tiên trong cụm chứa nó. Chỉ nối các câu cùng loại.
create or replace function public._question_blocks(p_exam_id uuid)
returns table (question_id uuid, block int)
language plpgsql stable set search_path = public, pg_temp as $$
declare
  ids uuid[];
  types text[];
  texts text[];
  labels int[];
  masked text;
  phrase text;
  tok text[];
  num int;
  prev int;
  target int;
  total int;
  -- Chỉ dùng [0-9]: \d còn khớp chữ số full-width, Ả Rập và làm lỗi khi đổi sang int
  num_re constant text := '[0-9]{1,3}(?![0-9])';
  -- Số cuối của khoảng: không phải biến như "4x", không phải số thập phân
  range_end constant text := '\s*(?:(?:cho|CHO)\s+)?(?:đến|ĐẾN|tới|-|–|—)\s*(?:(?:hết|HẾT)\s+)?(?:(?:[Cc]âu|CÂU)\s+)?(?:số\s+)?' || num_re || '(?![[:alpha:]]|[.,][0-9])';
  list_end constant text := '(?=\s*$|[ \t\r]*\n|\s*(?:[.,](?![0-9])|[]:;?!()–—"”-])|\s+(?:và|hoặc|đến|tới|cho|để|sau|dưới|trên|này|bên|là|thì|có|dùng|ở|theo|ta|bằng|với|trong|của|như|khi|về|đều|được|đã|sẽ|hãy|VÀ|ĐẾN)(?![[:alpha:]]))';
  list_item constant text := '\s*(?:,|và|VÀ)\s*(?:(?:[Cc]âu|CÂU)\s+(?:số\s+)?' || num_re || '|(?:số\s+)?' || num_re || list_end || ')';
  phrase_re constant text := '(?:^|[^[:alnum:]])((?:Câu|CÂU|(?:[Ởở]|[Tt]rong|[Cc]ác|[Cc]ủa|[Nn]hư|[Tt]ại|[Tt]ừ|[Cc]ho|[Tt]heo|quả|kiện|lời|[Dd]ùng|dụng|CHO|CÁC|TỪ)\s+(?:câu|CÂU))'
    || '(?:\s+(?:hỏi|HỎI|số|SỐ|từ|TỪ))*(?:\s*:\s*|\s+)' || num_re
    || '(?:' || range_end || '|' || list_item || ')*)';
begin
  select array_agg(q.id order by q.position), array_agg(q.type order by q.position),
         array_agg(normalize(coalesce(q.body ->> 'text', ''), NFC) order by q.position)
    into ids, types, texts
    from public.questions q where q.exam_id = p_exam_id;
  total := coalesce(cardinality(ids), 0);
  labels := array(select generate_series(1, total));

  for i in 1..total loop
    -- Che số lượng ("2 điểm", "4 phương án") và nhãn ý "Câu 1)" ở đầu dòng
    masked := regexp_replace(texts[i], '[0-9]+(?:[.,][0-9]+)?\s*(?:điểm|phương án|lựa chọn|phút|%)', '#', 'gi');
    masked := regexp_replace(masked, '(^|\n)([ \t]*(?:Câu|CÂU)\s+)[0-9]{1,3}(?=\))', '\1\2#', 'g');
    for phrase in select m[1] from regexp_matches(masked, phrase_re, 'g') as m loop
      prev := null;
      for tok in
        select regexp_matches(phrase, '(,|và|VÀ|đến|ĐẾN|tới|-|–|—)?\s*(?:(?:hết|HẾT)\s+)?(?:(?:[Cc]âu|CÂU)\s+)?(?:số\s+)?([0-9]{1,3})', 'g')
      loop
        num := tok[2]::int;
        exit when prev is not null and not (num > prev and num <= prev + 10);
        for n in (case when tok[1] in ('đến', 'ĐẾN', 'tới', '-', '–', '—') and prev is not null then prev + 1 else num end)..num loop
          -- Trong câu mang số n theo toàn đề và theo phần (cùng loại), chọn câu gần nhất, ưu tiên câu đứng trước
          select c.idx into target from (
            select n as idx where n between 1 and total and types[n] = types[i]
            union all
            select s.idx from (
              select g.idx, row_number() over (order by g.idx) as rn
                from generate_series(1, total) as g(idx) where types[g.idx] = types[i]
            ) s where s.rn = n
          ) c order by abs(c.idx - i), (c.idx > i) limit 1;
          if target is not null and labels[target] <> labels[i] then
            labels := array_replace(labels, greatest(labels[target], labels[i]), least(labels[target], labels[i]));
          end if;
        end loop;
        prev := num;
      end loop;
    end loop;
  end loop;

  for i in 1..total loop
    question_id := ids[i];
    block := labels[i];
    return next;
  end loop;
end $$;
revoke execute on function public._question_blocks(uuid) from public, anon, authenticated;

-- create or replace giữ nguyên chữ ký nên giữ nguyên quyền đã cấp ở migration trước
create or replace function public.start_attempt(p_assignment_id uuid, p_option_keys boolean default false) returns jsonb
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
  v_seed text := gen_random_uuid()::text;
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

    -- Đảo câu chỉ trong từng loại câu, giữ nguyên thứ tự các phần của đề.
    -- Các câu tham chiếu nhau (cùng block) được đảo như một cụm, giữ thứ tự gốc bên trong.
    select coalesce(jsonb_agg(s.id order by
             case when ex.shuffle_questions then s.part else s.position end,
             case when ex.shuffle_questions then md5(v_seed || s.block::text) end,
             s.position), '[]'::jsonb)
      into v_order
      from (
        select qu.id, qu.position, min(qu.position) over (partition by qu.type) as part, b.block
        from public.questions qu
        join public._question_blocks(ex.id) b on b.question_id = qu.id
        where qu.exam_id = ex.id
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
           'id', qu.id, 'type', qu.type, 'points', qu.points, 'position', qu.position,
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
