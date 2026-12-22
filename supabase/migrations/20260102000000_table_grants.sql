-- Cấp quyền bảng cho vai trò authenticated (giáo viên và học sinh ẩn danh đều có vai trò này).
-- RLS vẫn quyết định từng dòng được đọc/ghi: mỗi bảng đều bật RLS và chỉ có policy cho chủ sở hữu,
-- nên học sinh vẫn không đọc được dữ liệu của giáo viên.
-- Thiếu grant này thì PostgREST trả lỗi 403 "permission denied for table ..." ngay cả khi RLS đúng.
grant select, insert, update, delete on
  public.teachers,
  public.classes,
  public.enrollments,
  public.exams,
  public.questions,
  public.question_keys,
  public.exam_assignments,
  public.attempts
to authenticated;
