-- Gói miễn phí: tối đa 20 đề (trước đây 3). Đổi hằng số ở một chỗ duy nhất.
-- Trigger exams_quota_check và my_plan() đều đọc hằng số này, nên không cần sửa thêm.

create or replace function public._free_exam_limit() returns int
language sql immutable as $$ select 20 $$;
revoke execute on function public._free_exam_limit() from public, anon, authenticated;

create or replace function public._exams_quota_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Tuần tự hóa các lượt tạo đề của cùng một giáo viên để không vượt hạn mức khi gọi song song
  perform pg_advisory_xact_lock(hashtext(new.teacher_id::text));
  if not public._teacher_in_trial(new.teacher_id) and (
    select count(*) from public.exams where teacher_id = new.teacher_id
  ) >= public._free_exam_limit() then
    raise exception 'exam_quota_reached';
  end if;
  return new;
end $$;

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
    'exam_limit', public._free_exam_limit()
  );
end $$;
