-- Tài khoản học sinh: tên đăng nhập + mật khẩu, không email.
-- Nâng chính phiên ẩn danh đang gọi thành tài khoản nên lớp và bài làm được giữ nguyên.
-- Lưu ý: hàm ghi trực tiếp vào auth.users / auth.identities của Supabase Auth.
-- Trigger tạo hồ sơ giáo viên chỉ chạy khi INSERT, nên cập nhật ở đây không sinh dòng teachers.
create or replace function public.create_student_account(p_username text, p_password text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_name text := lower(btrim(coalesce(p_username, '')));
  v_email text;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if v_name !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then raise exception 'invalid_username'; end if;
  -- bcrypt chỉ dùng 72 byte đầu
  if p_password is null or char_length(p_password) < 6 or octet_length(p_password) > 72 then
    raise exception 'weak_password';
  end if;
  v_email := v_name || '@hocsinh.examlite.invalid';

  -- Chỉ đúng dòng của phiên ẩn danh đang gọi
  perform 1 from auth.users u where u.id = v_uid and u.is_anonymous and coalesce(u.email, '') = '' for update;
  if not found then raise exception 'not_anonymous'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email) then raise exception 'username_taken'; end if;

  begin
    update auth.users set
      email = v_email,
      encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
      email_confirmed_at = now(),
      is_anonymous = false,
      raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"provider":"email","providers":["email"]}'::jsonb,
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'student', 'username', v_name),
      -- GoTrue không đọc được NULL ở các cột này
      confirmation_token = coalesce(confirmation_token, ''),
      recovery_token = coalesce(recovery_token, ''),
      email_change = coalesce(email_change, ''),
      email_change_token_new = coalesce(email_change_token_new, ''),
      updated_at = now()
    where id = v_uid and is_anonymous;
  exception when unique_violation then
    raise exception 'username_taken';
  end;

  insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_uid::text, v_uid,
          jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true),
          'email', now(), now(), now());
  return v_name;
end $$;

revoke execute on function public.create_student_account(text, text) from public, anon, authenticated;
grant execute on function public.create_student_account(text, text) to authenticated;
