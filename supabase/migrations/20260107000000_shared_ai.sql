-- AI dùng chung: giáo viên không có khóa Gemini riêng vẫn dùng được AI qua Edge Function gemini-proxy.
-- Khóa GEMINI_API_KEY nằm trong secret của Supabase Functions, không nằm trong repo hay frontend.
-- Hàm ai_consume() trừ lượt của giáo viên trước khi function gọi Gemini; hết lượt thì raise ai_quota_reached.

create table public.ai_usage (
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  month date not null,
  calls int not null default 0 check (calls >= 0),
  primary key (teacher_id, month)
);

-- Không có policy nào: chỉ hàm security definer bên dưới được ghi vào bảng này.
alter table public.ai_usage enable row level security;

create or replace function public._ai_monthly_limit() returns int
language sql immutable as $$ select 30 $$;
revoke execute on function public._ai_monthly_limit() from public, anon, authenticated;

create or replace function public.ai_consume() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_month date := date_trunc('month', now())::date;
  v_calls int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.teachers where id = auth.uid()) then raise exception 'not_teacher'; end if;

  insert into public.ai_usage (teacher_id, month, calls) values (auth.uid(), v_month, 0)
  on conflict (teacher_id, month) do nothing;

  -- Cập nhật có điều kiện là nguyên tử: hai lượt song song không thể cùng vượt hạn mức
  update public.ai_usage set calls = calls + 1
   where teacher_id = auth.uid() and month = v_month and calls < public._ai_monthly_limit()
  returning calls into v_calls;

  if v_calls is null then raise exception 'ai_quota_reached'; end if;
  return jsonb_build_object('used', v_calls, 'limit', public._ai_monthly_limit());
end $$;
revoke execute on function public.ai_consume() from public, anon, authenticated;
grant execute on function public.ai_consume() to authenticated;
