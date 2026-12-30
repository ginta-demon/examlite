# Tài khoản học sinh và sửa sai: kế hoạch triển khai

**Spec:** `docs/superpowers/specs/2026-12-30-student-accounts-redo-design.md`. Thực hiện kiểu native, TDD, một lượt review toàn nhánh ở cuối.

## Global Constraints

- Chữ giao diện tiếng Việt; không thêm thư viện; CSP cấm eval và handler inline.
- Không sửa migration đã chạy. RPC mới: revoke từ `public, anon, authenticated` rồi grant `authenticated`.
- Hosted: người dùng tự chạy hai file SQL trước khi merge. Không merge khi chưa được hỏi.

## Review Focus

1. Hàm tạo tài khoản chỉ được đổi đúng dòng `auth.users` của phiên ẩn danh đang gọi.
2. "Sửa sai" không làm lộ đáp án cho người còn đang hoặc sắp được thi.
3. Đổi máy: không trộn lịch sử của hai người trên máy dùng chung.
4. Thiếu migration trên hosted: trang học sinh và tab Bài nộp vẫn chạy.
5. Tên đăng nhập, tên học sinh do người dùng nhập luôn hiện thành chữ.

### Task 1: Tài khoản (backend)
`supabase/migrations/20260111000000_student_accounts.sql`: `create_student_account(p_username text, p_password text) returns text` (lỗi `invalid_username | weak_password | username_taken | not_anonymous`). `store.js`: `createStudentAccount, signInStudent, signOutStudent, getStudentAccount`; `signInTeacher` từ chối tài khoản học sinh. Test tích hợp: tạo, đăng nhập từ client khác thấy đề và kết quả, không sinh dòng `teachers`, trùng tên, tên/mật khẩu sai, giáo viên và phiên đã có tài khoản bị từ chối, chưa đăng nhập bị chặn.

### Task 2: Sửa sai (backend)
`supabase/migrations/20260112000000_redo.sql`: bảng `redo_items(student_id, question_id, tries, fixed_at, reason, updated_at)` không policy; `get_redo(p_attempt_id)` → `{allowed, items:[{question_id, tries, fixed, reason}]}`; `submit_redo(p_attempt_id, p_question_id, p_answer)` → `{correct, tries}`; `set_redo_reason(p_attempt_id, p_question_id, p_reason)`; `redo_stats(p_exam_id, p_class_id)` → `{questions:[{question_id, position, wrong, fixed, reasons}], attempts:[{attempt_id, wrong, fixed}]}`. Test tích hợp: luật cho phép theo ba chế độ công bố và đề còn mở, chủ sở hữu, chấm đúng/sai, câu không sai bị từ chối, lý do, thống kê theo lượt đầu và lớp, không lộ đáp án.

### Task 3: Giao diện học sinh
Tách `renderQuestionCard` và phần sắp câu kết quả sang `question-card.js`; `student-account.js` (thanh tài khoản, hộp tạo/đăng nhập); `redo-view.js` (`#redo=<attemptId>`, câu cùng cụm hiện làm dữ kiện). Test đơn vị: kiểm tra tên/mật khẩu, HTML thanh tài khoản thoát ký tự, xếp câu kết quả.

### Task 4: Giao diện giáo viên và chính sách
`redoStatsHtml` trong `item-analysis-view.js`; `admin-view.js` tải `redo_stats` (lỗi thì bỏ qua phần này) và ghi "Đã sửa x/y" trên bài nộp; `privacy.html`. Test đơn vị + kịch bản trình duyệt đầu-cuối trên hai ngữ cảnh (hai "máy"), khung 390px.
