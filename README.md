# ExamLite - Nền tảng thi trắc nghiệm

Giao diện HTML/JS thuần (không cần bước build), backend là **Supabase** (Postgres + Auth + RLS + RPC), triển khai tĩnh trên **Vercel**.

Phiên bản hiện tại: **giai đoạn 1** (lớp học bằng mã mời, giao đề có khung giờ và số lượt làm bài, chấm điểm trên server, thống kê và xuất CSV).

## 1. Chạy thử trên máy (miễn phí)

Yêu cầu: Node.js 18+ và Docker Desktop.

```bash
npm install
npx supabase start        # lần đầu tải các image Docker (vài GB)
npx supabase db reset     # áp dụng migration
npm test                  # kiểm thử backend (43 kiểm tra)
python3 -m http.server 8080 -d public
```

- Giáo viên: http://localhost:8080/#admin (đăng ký tài khoản bằng email)
- Học sinh: http://localhost:8080/#student (nhập mã lớp do giáo viên cung cấp)

Cấu hình local đã có sẵn trong `public/js/config.js`.

## 2. Triển khai

1. Tạo dự án trên [Supabase](https://supabase.com) (gói Free). Chạy file `supabase/migrations/20260101000000_init.sql` trong **SQL Editor**, hoặc dùng CLI: `npx supabase link --project-ref <ref>` rồi `npx supabase db push`.
2. **Authentication → Providers**: bật **Anonymous sign-ins** (học sinh dùng phiên ẩn danh).
3. **Authentication → Email**: giáo viên đăng ký bằng email. Nếu bật xác nhận email, giáo viên phải mở email trước khi đăng nhập. Email mặc định của Supabase bị giới hạn số lượng mỗi giờ; có thể cấu hình SMTP (ví dụ Resend, gói miễn phí) khi cần.
4. Sửa `public/js/config.js` bằng **Project URL** và **anon (publishable) key** của dự án. Không đưa service_role key vào frontend.
5. Đẩy mã nguồn lên GitHub, import vào Vercel. Không cần build command; `vercel.json` đã trỏ thư mục `public`.

### Giới hạn của gói miễn phí (kiểm tra trang giá để cập nhật)
- **Supabase Free**: dự án bị tạm dừng sau 7 ngày không hoạt động; 500 MB database; giới hạn số lượt gọi auth.
- **Ẩn danh**: `supabase/config.toml` giới hạn 30 lượt đăng nhập ẩn danh mỗi giờ mỗi IP. Nhiều học sinh cùng một mạng (cùng IP) có thể chạm giới hạn này; cần tăng giới hạn khi triển khai thật.
- **Vercel Hobby**: chỉ dành cho mục đích phi thương mại. Khi thu phí khách hàng, cần chuyển sang gói trả phí.

## 3. Kiến trúc và bảo mật

- Đáp án và lời giải nằm ở bảng `question_keys`. RLS chỉ cho giáo viên sở hữu đề đọc bảng này.
- Học sinh không đọc trực tiếp bảng nào. Mọi thao tác đi qua RPC: `join_class`, `my_assignments`, `start_attempt`, `save_progress`, `submit_attempt`, `get_result`.
- Điểm được chấm trên server (`grade_question`, `submit_attempt`). Trình duyệt học sinh không gửi điểm.
- Mỗi giáo viên chỉ thấy lớp, đề và bài nộp của mình (RLS theo `teacher_id`).
- Hàm nội bộ đã bị thu hồi quyền EXECUTE khỏi `anon` và `authenticated`; chỉ các RPC cần thiết được cấp quyền.

## 4. Giới hạn đã biết (giai đoạn 1)

- Lượt làm bài gắn với phiên ẩn danh của trình duyệt. Xóa dữ liệu trình duyệt hoặc đổi máy sẽ được tính như học sinh mới và có thể làm thêm lượt. Cần tài khoản học sinh để khóa chặt giới hạn lượt (giai đoạn sau).
- Hình ảnh đề thi đang lưu dạng base64 trong database. Nên chuyển sang Supabase Storage khi dữ liệu lớn lên.
- Chống gian lận hiện chỉ ghi nhận số lần học sinh rời tab, không chặn.
- Dữ liệu cũ trên Firebase không được chuyển sang. Đề cần nhập lại bằng chức năng import.
- Khóa Gemini (nhập đề bằng AI) vẫn lưu trong trình duyệt của giáo viên.

## 5. Cấu trúc thư mục

```
public/                 frontend tĩnh (index.html, privacy.html, css, js)
public/js/store.js      lớp truy cập dữ liệu (Supabase client + RPC)
public/js/student-view.js  học sinh: vào lớp, làm bài, kết quả
public/js/admin-view.js    giáo viên: đề, lớp, giao đề, bài nộp, thống kê
supabase/migrations/    schema, RLS, hàm chấm điểm và RPC
supabase/config.toml    cấu hình Supabase local
tests/integration.mjs   kiểm thử backend (chạy bằng npm test)
```
