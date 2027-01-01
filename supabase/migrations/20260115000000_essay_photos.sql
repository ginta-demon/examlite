-- Ảnh bài giải tự luận và chấm trên ảnh.
-- Chạy sau mọi file trước đó (sau 20260114000000_exam_controls.sql).

-- ---------------------------------------------------------------------
-- Kho ảnh: riêng tư, chỉ JPEG, tối đa 1 MB mỗi ảnh
-- Đường dẫn: <teacher_id>/<attempt_id>/<question_id>/<1|2|3>.jpg
-- Chỉ có 3 tên nên ràng buộc duy nhất của storage tự giới hạn số ảnh, kể cả khi tải song song.
-- Đoạn đầu là giáo viên nên giáo viên vẫn dọn được ảnh khi đề, lớp hoặc bài nộp đã bị xoá.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('answer-photos', 'answer-photos', false, 1048576, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Học sinh được thêm ảnh: lượt làm của mình còn mở, câu tự luận của đúng đề đó, kho của giáo viên còn chỗ
create or replace function public._can_add_answer_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uuid_re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  parts text[];
  t public.attempts;
begin
  if p_name !~ ('^' || uuid_re || '/' || uuid_re || '/' || uuid_re || '/[123][.]jpg$') then
    return false;
  end if;
  parts := string_to_array(p_name, '/');

  select * into t from public.attempts where id = parts[2]::uuid and student_id = auth.uid();
  if not found or t.submitted_at is not null or now() > t.deadline + interval '30 seconds' then
    return false;
  end if;

  if not exists (
    select 1
    from public.exam_assignments a
    join public.exams e on e.id = a.exam_id
    join public.questions q on q.exam_id = e.id
    where a.id = t.assignment_id and e.teacher_id = parts[1]::uuid
      and q.id = parts[3]::uuid and q.type = 'essay'
  ) then
    return false;
  end if;

  -- Mỗi giáo viên tối đa 300 MB để một người không dùng hết 1 GB chung của gói Free
  return (
    select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o
    where o.bucket_id = 'answer-photos' and o.name like parts[1] || '/%'
  ) < 300 * 1024 * 1024;
end $$;

-- Ảnh thuộc lượt làm của người đang đăng nhập; p_open = true thì lượt đó còn phải đang mở
create or replace function public._own_answer_photo(p_name text, p_open boolean) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.attempts t
    where t.id::text = split_part(p_name, '/', 2)
      and t.student_id = auth.uid()
      and (not p_open or (t.submitted_at is null and now() <= t.deadline + interval '30 seconds'))
  );
$$;

-- Chỉ cho tải trực tiếp: storage không kiểm tra lại quyền khi tải qua đường ký sẵn hay tải nối tiếp,
-- nên các đường đó sẽ cho thêm ảnh sau khi đã nộp bài
drop policy if exists answer_photos_add on storage.objects;
create policy answer_photos_add on storage.objects for insert to authenticated
  with check (bucket_id = 'answer-photos'
    and storage.allow_only_operation('object.upload')
    and public._can_add_answer_photo(name));

drop policy if exists answer_photos_read on storage.objects;
create policy answer_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'answer-photos'
    and (split_part(name, '/', 1) = (select auth.uid())::text or public._own_answer_photo(name, false)));

drop policy if exists answer_photos_delete on storage.objects;
create policy answer_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'answer-photos'
    and (split_part(name, '/', 1) = (select auth.uid())::text or public._own_answer_photo(name, true)));

-- Thư mục tải ảnh của một lượt làm
create or replace function public.photo_context(p_attempt_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_teacher uuid;
begin
  select e.teacher_id into v_teacher
    from public.attempts t
    join public.exam_assignments a on a.id = t.assignment_id
    join public.exams e on e.id = a.exam_id
    where t.id = p_attempt_id and t.student_id = auth.uid();
  if not found then raise exception 'attempt_not_found'; end if;
  return jsonb_build_object('prefix', v_teacher || '/' || p_attempt_id, 'max_photos', 3);
end $$;

-- Ảnh các bài đã xong của một đề (đã nộp hoặc hết giờ), để giáo viên giải phóng dung lượng
create or replace function public.exam_answer_photos(p_exam_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.exams where id = p_exam_id and teacher_id = auth.uid()) then
    raise exception 'not_found';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'name', o.name,
             'size', coalesce((o.metadata ->> 'size')::bigint, 0),
             'graded', t.manual_scores ? split_part(o.name, '/', 3))), '[]'::jsonb)
    from storage.objects o
    join public.attempts t on t.id::text = split_part(o.name, '/', 2)
    join public.exam_assignments a on a.id = t.assignment_id
    where o.bucket_id = 'answer-photos'
      and o.name like auth.uid()::text || '/%'
      and a.exam_id = p_exam_id
      and (t.submitted_at is not null or now() > t.deadline + interval '30 seconds')
  );
end $$;

-- Dung lượng ảnh giáo viên đang dùng, để biết trước khi đầy
create or replace function public.my_photo_usage() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'bytes', coalesce(sum((o.metadata ->> 'size')::bigint), 0),
    'limit', 300 * 1024 * 1024)
  from storage.objects o
  where o.bucket_id = 'answer-photos' and o.name like auth.uid()::text || '/%';
$$;

-- Ảnh không còn thuộc bài nộp nào (đề, lớp hoặc lần giao đề đã bị xoá)
create or replace function public.orphan_answer_photos() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(o.name), '[]'::jsonb)
  from storage.objects o
  where o.bucket_id = 'answer-photos'
    and o.name like auth.uid()::text || '/%'
    and not exists (select 1 from public.attempts t where t.id::text = split_part(o.name, '/', 2));
$$;

-- ---------------------------------------------------------------------
-- Nhận xét và dấu chấm trên ảnh
-- ---------------------------------------------------------------------
-- { "<question_id>": { "comment": "...", "marks": { "<tên ảnh>": [nét vẽ] } } }
alter table public.attempts add column if not exists essay_feedback jsonb not null default '{}'::jsonb;

create or replace function public._shape_result(p_attempt uuid, p_reveal boolean) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  p jsonb := public._grade_attempt_payload(p_attempt);
  a public.attempts;
  e jsonb;
  ex_title text;
  ex_teacher uuid;
  out_items jsonb := '[]'::jsonb;
begin
  select * into a from public.attempts where id = p_attempt;
  select e.title, e.teacher_id into ex_title, ex_teacher
    from public.exams e join public.exam_assignments asg on asg.exam_id = e.id
    where asg.id = a.assignment_id;
  for e in select value from jsonb_array_elements(p -> 'items') loop
    -- Thứ tự phương án mà học sinh đã thấy (nếu đề đảo đáp án)
    if a.option_order ? (e ->> 'question_id') then
      e := e || jsonb_build_object('option_keys', a.option_order -> (e ->> 'question_id'));
    end if;
    -- Nhận xét của giáo viên không phải lời giải nên vẫn hiện khi đề ẩn lời giải
    if e ->> 'type' = 'essay' and a.essay_feedback ? (e ->> 'question_id') then
      e := e || jsonb_build_object('feedback', a.essay_feedback -> (e ->> 'question_id'));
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
    'photo_prefix', ex_teacher || '/' || p_attempt,
    'items', out_items
  );
end $$;

-- Chấm tay tự luận. p_feedback = null thì giữ nguyên nhận xét đã có (web bản cũ chỉ gửi điểm).
drop function if exists public.grade_attempt(uuid, jsonb);
create or replace function public.grade_attempt(p_attempt_id uuid, p_manual jsonb, p_feedback jsonb default null) returns jsonb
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

  if p_feedback is not null then
    if jsonb_typeof(p_feedback) <> 'object' or octet_length(p_feedback::text) > 600000 then
      raise exception 'invalid_feedback';
    end if;
    for k, v in select key, value from jsonb_each(p_feedback) loop
      if jsonb_typeof(v) <> 'object'
         or (v ? 'comment' and (jsonb_typeof(v -> 'comment') <> 'string' or char_length(v ->> 'comment') > 1000))
         or (v ? 'marks' and jsonb_typeof(v -> 'marks') <> 'object') then
        raise exception 'invalid_feedback';
      end if;
    end loop;
  end if;

  update public.attempts
     set manual_scores = p_manual,
         essay_feedback = coalesce(p_feedback, essay_feedback)
   where id = p_attempt_id;
  perform public._recompute_score(p_attempt_id);
  return public._shape_result(p_attempt_id, true);
end $$;

-- ---------------------------------------------------------------------
-- Nhận xét mẫu của giáo viên
-- ---------------------------------------------------------------------
create table if not exists public.teacher_comments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null default auth.uid() references public.teachers(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists teacher_comments_owner on public.teacher_comments (teacher_id, created_at);
alter table public.teacher_comments enable row level security;
drop policy if exists teacher_comments_owner_all on public.teacher_comments;
create policy teacher_comments_owner_all on public.teacher_comments for all to authenticated
  using (teacher_id = (select auth.uid()))
  with check (teacher_id = (select auth.uid()));
revoke all on public.teacher_comments from anon, authenticated;
grant select, insert, delete on public.teacher_comments to authenticated;

-- ---------------------------------------------------------------------
-- Quyền gọi hàm
-- ---------------------------------------------------------------------
revoke execute on function public._can_add_answer_photo(text) from public, anon, authenticated;
revoke execute on function public._own_answer_photo(text, boolean) from public, anon, authenticated;
revoke execute on function public.photo_context(uuid) from public, anon, authenticated;
revoke execute on function public.exam_answer_photos(uuid) from public, anon, authenticated;
revoke execute on function public.orphan_answer_photos() from public, anon, authenticated;
revoke execute on function public.my_photo_usage() from public, anon, authenticated;
revoke execute on function public.grade_attempt(uuid, jsonb, jsonb) from public, anon, authenticated;
-- Hai hàm đầu được gọi trong chính sách của storage nên người đăng nhập phải có quyền chạy
grant execute on function public._can_add_answer_photo(text) to authenticated;
grant execute on function public._own_answer_photo(text, boolean) to authenticated;
grant execute on function public.photo_context(uuid) to authenticated;
grant execute on function public.exam_answer_photos(uuid) to authenticated;
grant execute on function public.orphan_answer_photos() to authenticated;
grant execute on function public.my_photo_usage() to authenticated;
grant execute on function public.grade_attempt(uuid, jsonb, jsonb) to authenticated;
