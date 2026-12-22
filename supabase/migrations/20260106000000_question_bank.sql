-- Ngân hàng câu hỏi cá nhân của giáo viên: lưu câu hỏi ở dạng draft (giống bản nháp trong editor)
-- để dùng lại giữa các đề. Chỉ chủ sở hữu được đọc/ghi (RLS), học sinh không có quyền nào.

create table public.question_bank (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete cascade,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index question_bank_teacher_idx on public.question_bank (teacher_id, created_at desc);

alter table public.question_bank enable row level security;

create policy question_bank_owner_all on public.question_bank for all to authenticated
  using (teacher_id = auth.uid())
  with check (teacher_id = auth.uid());

grant select, insert, update, delete on public.question_bank to authenticated;
