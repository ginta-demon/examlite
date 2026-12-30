-- Quyền lợi gói Pro: phân tích câu hỏi và thống kê sửa sai chỉ mở khi có gói Pro hoặc đang dùng thử.
-- Hàm cũ được đổi tên và thu hồi quyền gọi; hàm cùng tên mới kiểm tra chủ đề, rồi kiểm tra gói.
-- Chỉ chạy một lần.

create or replace function public._teacher_has_pro(uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public._teacher_is_pro(uid) or public._teacher_in_trial(uid);
$$;
revoke execute on function public._teacher_has_pro(uuid) from public, anon, authenticated;

alter function public.item_analysis(uuid, uuid) rename to _item_analysis_full;
revoke execute on function public._item_analysis_full(uuid, uuid) from public, anon, authenticated;

create function public.item_analysis(p_exam_id uuid, p_class_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.owns_exam(p_exam_id) then raise exception 'not_found'; end if;
  if not public._teacher_has_pro(auth.uid()) then raise exception 'pro_required'; end if;
  return public._item_analysis_full(p_exam_id, p_class_id);
end $$;
revoke execute on function public.item_analysis(uuid, uuid) from public, anon, authenticated;
grant execute on function public.item_analysis(uuid, uuid) to authenticated;

alter function public.redo_stats(uuid, uuid) rename to _redo_stats_full;
revoke execute on function public._redo_stats_full(uuid, uuid) from public, anon, authenticated;

create function public.redo_stats(p_exam_id uuid, p_class_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.owns_exam(p_exam_id) then raise exception 'not_found'; end if;
  if not public._teacher_has_pro(auth.uid()) then raise exception 'pro_required'; end if;
  return public._redo_stats_full(p_exam_id, p_class_id);
end $$;
revoke execute on function public.redo_stats(uuid, uuid) from public, anon, authenticated;
grant execute on function public.redo_stats(uuid, uuid) to authenticated;
