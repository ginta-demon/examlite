-- Kiểm soát thi (miễn phí cho mọi gói): mật khẩu vào thi, giới hạn số lần rời trang,
-- gia hạn riêng cho từng học sinh.
-- Web cũ vẫn chạy sau khi chạy file này: mọi tham số mới đều có giá trị mặc định.
-- Chạy một lần.

alter table public.exam_assignments
  add column max_tab_switches int check (max_tab_switches between 0 and 100),
  add column exam_password text check (char_length(exam_password) between 1 and 40);

-- Mốc thay đổi mới nhất của đáp án đã lưu (đồng hồ máy học sinh), để bỏ qua lệnh đến trễ
alter table public.attempts add column answers_rev bigint;

-- =====================================================================
-- Gia hạn riêng: đóng muộn hơn và/hoặc thêm lượt cho một học sinh
-- =====================================================================

create table public.assignment_overrides (
  assignment_id uuid not null references public.exam_assignments(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  closes_at timestamptz,
  extra_attempts int not null default 0 check (extra_attempts between 0 and 20),
  created_at timestamptz not null default now(),
  primary key (assignment_id, student_id)
);
create index assignment_overrides_student_idx on public.assignment_overrides (student_id);

alter table public.assignment_overrides enable row level security;
create policy overrides_owner_all on public.assignment_overrides for all to authenticated
  using (public.owns_assignment(assignment_id))
  with check (
    public.owns_assignment(assignment_id)
    and exists (
      select 1 from public.exam_assignments a
        join public.enrollments en on en.class_id = a.class_id
       where a.id = assignment_overrides.assignment_id and en.student_id = assignment_overrides.student_id
    )
  );
revoke all on public.assignment_overrides from anon, authenticated;
grant select, insert, update, delete on public.assignment_overrides to authenticated;

-- Hạn đóng và số lượt áp dụng cho một học sinh. Gia hạn chỉ nới ra, không bao giờ rút ngắn.
create function public._student_limits(p_assignment uuid, p_student uuid)
returns table (closes_at timestamptz, max_attempts int)
language sql stable set search_path = public, pg_temp as $$
  select case when a.closes_at is null then null else greatest(a.closes_at, o.closes_at) end,
         a.max_attempts + coalesce(o.extra_attempts, 0)
    from public.exam_assignments a
    left join public.assignment_overrides o on o.assignment_id = a.id and o.student_id = p_student
   where a.id = p_assignment
$$;
revoke execute on function public._student_limits(uuid, uuid) from public, anon, authenticated;

-- Gia hạn khi học sinh đang làm: kéo dài lượt đó, tối đa đủ thời lượng của đề
create function public._override_extend_attempts() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.attempts t
     set deadline = greatest(t.deadline,
           least(t.started_at + make_interval(mins => e.duration_minutes), greatest(a.closes_at, new.closes_at)))
    from public.exam_assignments a
    join public.exams e on e.id = a.exam_id
   where a.id = new.assignment_id and a.closes_at is not null and new.closes_at is not null
     and t.assignment_id = a.id and t.student_id = new.student_id and t.submitted_at is null;
  return new;
end $$;
revoke execute on function public._override_extend_attempts() from public, anon, authenticated;

create trigger assignment_overrides_extend after insert or update on public.assignment_overrides
  for each row execute function public._override_extend_attempts();

-- =====================================================================
-- Giao đề: thêm p_rules = {"max_tab_switches": số hoặc null, "password": "..."}
-- Không gửi p_rules (web cũ) thì quy định đang có được giữ nguyên.
-- =====================================================================

drop function public.assign_exam(uuid, uuid, timestamptz, timestamptz, int);
create function public.assign_exam(
  p_exam_id uuid, p_class_id uuid, p_opens_at timestamptz, p_closes_at timestamptz, p_max_attempts int,
  p_rules jsonb default null
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_type text;
  v_num numeric;
  v_password text;
begin
  if not public.owns_exam(p_exam_id) or not public.owns_class(p_class_id) then
    raise exception 'not_found';
  end if;
  if p_rules is not null then
    if jsonb_typeof(p_rules) <> 'object' then raise exception 'invalid_rules'; end if;
    v_type := coalesce(jsonb_typeof(p_rules -> 'max_tab_switches'), 'null');
    if v_type = 'number' then
      v_num := (p_rules ->> 'max_tab_switches')::numeric;
      if v_num <> trunc(v_num) or v_num < 0 or v_num > 100 then raise exception 'invalid_rules'; end if;
    elsif v_type <> 'null' then
      raise exception 'invalid_rules';
    end if;
    v_password := nullif(btrim(normalize(coalesce(p_rules ->> 'password', ''), NFC)), '');
    if char_length(v_password) > 40 then raise exception 'invalid_rules'; end if;
  end if;

  insert into public.exam_assignments as cur (exam_id, class_id, opens_at, closes_at, max_attempts, max_tab_switches, exam_password)
  values (p_exam_id, p_class_id, p_opens_at, p_closes_at, coalesce(p_max_attempts, 1), v_num::int, v_password)
  on conflict (exam_id, class_id) do update
    set opens_at = excluded.opens_at,
        closes_at = excluded.closes_at,
        max_attempts = excluded.max_attempts,
        max_tab_switches = case when p_rules is null then cur.max_tab_switches else excluded.max_tab_switches end,
        exam_password = case when p_rules is null then cur.exam_password else excluded.exam_password end
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.assign_exam(uuid, uuid, timestamptz, timestamptz, int, jsonb) from public, anon, authenticated;
grant execute on function public.assign_exam(uuid, uuid, timestamptz, timestamptz, int, jsonb) to authenticated;

-- =====================================================================
-- Học sinh
-- =====================================================================

create or replace function public.my_assignments() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r record;
  used int;
  last_s numeric;
  last_m numeric;
  inprog uuid;
  last_id uuid;
  st text;
  out jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  for r in
    select asg.id as assignment_id, asg.opens_at, lim.closes_at, lim.max_attempts,
           asg.max_tab_switches, asg.exam_password is not null as needs_password,
           ex.id as exam_id, ex.title, ex.description, ex.duration_minutes, ex.is_published,
           c.name as class_name
    from public.exam_assignments asg
    join public.enrollments en on en.class_id = asg.class_id and en.student_id = auth.uid()
    join public.classes c on c.id = asg.class_id
    join public.exams ex on ex.id = asg.exam_id
    cross join lateral public._student_limits(asg.id, auth.uid()) lim
    where ex.is_published
    order by lim.closes_at nulls last, asg.created_at
  loop
    select count(*) into used from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid();
    select t.id into inprog from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid()
        and t.submitted_at is null and t.deadline > now()
      order by t.attempt_no desc limit 1;
    select t.id, t.score, t.max_score into last_id, last_s, last_m from public.attempts t
      where t.assignment_id = r.assignment_id and t.student_id = auth.uid()
        and t.submitted_at is not null
      order by t.attempt_no desc limit 1;

    st := case
      when r.opens_at is not null and now() < r.opens_at then 'upcoming'
      when r.closes_at is not null and now() > r.closes_at and inprog is null then 'closed'
      else 'open' end;

    out := out || jsonb_build_array(jsonb_build_object(
      'assignment_id', r.assignment_id,
      'exam_id', r.exam_id,
      'title', r.title,
      'description', r.description,
      'duration_minutes', r.duration_minutes,
      'class_name', r.class_name,
      'opens_at', r.opens_at,
      'closes_at', r.closes_at,
      'max_attempts', r.max_attempts,
      'max_tab_switches', r.max_tab_switches,
      'needs_password', r.needs_password,
      'attempts_used', used,
      'in_progress_attempt_id', inprog,
      'status', st,
      'can_start', st = 'open' and (inprog is not null or used < r.max_attempts),
      'last_attempt_id', last_id,
      'last_score', last_s,
      'last_max_score', last_m
    ));
  end loop;
  return out;
end $$;

drop function public.start_attempt(uuid, boolean);
create function public.start_attempt(
  p_assignment_id uuid, p_option_keys boolean default false, p_password text default null
) returns jsonb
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
  v_closes timestamptz;
  v_max int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;

  select * into asg from public.exam_assignments where id = p_assignment_id;
  if not found then raise exception 'assignment_not_found'; end if;
  select * into en from public.enrollments where class_id = asg.class_id and student_id = auth.uid();
  if not found then raise exception 'not_enrolled'; end if;
  select * into ex from public.exams where id = asg.exam_id;
  if not ex.is_published then raise exception 'exam_not_published'; end if;
  -- Hạn đóng và số lượt của riêng học sinh này (có thể được gia hạn)
  select l.closes_at, l.max_attempts into v_closes, v_max from public._student_limits(asg.id, auth.uid()) l;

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
    if v_closes is not null and now() > v_closes then raise exception 'closed'; end if;

    select count(*) into cnt from public.attempts t
      where t.assignment_id = asg.id and t.student_id = auth.uid();
    if cnt >= v_max then raise exception 'no_attempts_left'; end if;

    -- Mật khẩu chỉ hỏi khi mở lượt mới, không phân biệt hoa thường
    if asg.exam_password is not null then
      if btrim(coalesce(p_password, '')) = '' then
        raise exception 'password_required: Đề này cần mật khẩu vào thi. Hãy tải lại trang (F5).';
      end if;
      if lower(normalize(btrim(p_password), NFC)) <> lower(asg.exam_password) then
        raise exception 'wrong_password: Sai mật khẩu vào thi.';
      end if;
    end if;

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
    if v_closes is not null then v_deadline := least(v_deadline, v_closes); end if;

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
    'answers_rev', cur.answers_rev,
    'max_tab_switches', asg.max_tab_switches,
    'tab_switches', cur.tab_switches,
    'questions', v_questions
  );
end $$;
revoke execute on function public.start_attempt(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.start_attempt(uuid, boolean, text) to authenticated;

-- Lưu đáp án tạm. Trả về hạn hiện tại để máy học sinh biết khi được gia hạn giữa giờ.
-- p_answers = null: chỉ hỏi hạn, không ghi gì (dùng lúc đồng hồ trên máy chạm 0).
drop function public.save_progress(uuid, jsonb);
create function public.save_progress(p_attempt_id uuid, p_answers jsonb, p_rev bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
begin
  if p_answers is null then
    select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid();
    if not found then raise exception 'attempt_not_found'; end if;
    if t.submitted_at is not null then raise exception 'already_submitted'; end if;
    return jsonb_build_object('deadline', t.deadline);
  end if;
  if jsonb_typeof(p_answers) <> 'object' then raise exception 'invalid_answers'; end if;
  if pg_column_size(p_answers) > 200000 then raise exception 'answers_too_large'; end if;

  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid() for update;
  if not found then raise exception 'attempt_not_found'; end if;
  if t.submitted_at is not null then raise exception 'already_submitted'; end if;
  if now() > t.deadline + interval '30 seconds' then raise exception 'deadline_passed'; end if;

  update public.attempts set answers = p_answers, answers_rev = coalesce(p_rev, answers_rev) where id = p_attempt_id;
  return jsonb_build_object('deadline', t.deadline);
end $$;
revoke execute on function public.save_progress(uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.save_progress(uuid, jsonb, bigint) to authenticated;

-- Ghi nhận học sinh rời trang làm bài. Vượt giới hạn giáo viên đặt thì nộp bài luôn.
-- p_answers chỉ gồm các câu máy học sinh chưa được xác nhận đã lưu, gộp vào bài trong cùng lệnh để
-- bài nộp không thiếu câu vừa chọn. Chỉ gộp khi mới hơn bản đã lưu (p_rev), nên máy đang mở cũ
-- hay lệnh đến trễ không đè được đáp án.
drop function public.log_tab_switch(uuid);
create function public.log_tab_switch(p_attempt_id uuid, p_answers jsonb default null, p_rev bigint default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.attempts;
  v_max int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select * into t from public.attempts where id = p_attempt_id and student_id = auth.uid() for update;
  if not found then return null; end if;
  select max_tab_switches into v_max from public.exam_assignments where id = t.assignment_id;

  if t.submitted_at is null then
    if jsonb_typeof(p_answers) = 'object' and p_rev > coalesce(t.answers_rev, 0)
       and pg_column_size(t.answers || p_answers) <= 200000
       and now() <= t.deadline + interval '30 seconds' then
      t.answers := t.answers || p_answers;
      t.answers_rev := p_rev;
    end if;
    t.tab_switches := least(t.tab_switches + 1, 999);
    if t.tab_switches > v_max then t.submitted_at := least(now(), t.deadline); end if;
    update public.attempts
       set answers = t.answers, answers_rev = t.answers_rev, tab_switches = t.tab_switches, submitted_at = t.submitted_at
     where id = t.id;
    if t.submitted_at is not null then perform public._recompute_score(t.id); end if;
  end if;

  return jsonb_build_object(
    'tab_switches', t.tab_switches,
    'max_tab_switches', v_max,
    'submitted', t.submitted_at is not null
  );
end $$;
revoke execute on function public.log_tab_switch(uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.log_tab_switch(uuid, jsonb, bigint) to authenticated;

-- Đề chỉ hiện đúng/sai: còn ai được gia hạn thì đề chưa đóng, chưa cho dò đáp án
create or replace function public._redo_open(p_exam uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce(e.show_item_results, true) and (
           coalesce(e.show_solutions_after_submit, true)
           or (
             not exists (
               select 1 from public.exam_assignments o
                where o.exam_id = e.id and (o.closes_at is null or o.closes_at > now() - interval '1 minute')
             )
             and not exists (
               select 1 from public.assignment_overrides v
                 join public.exam_assignments o on o.id = v.assignment_id
                where o.exam_id = e.id and v.closes_at > now() - interval '1 minute'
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
