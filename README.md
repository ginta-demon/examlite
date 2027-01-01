# ExamLite - Nền tảng thi trắc nghiệm

Giao diện HTML/JS thuần (không cần bước build), backend là **Supabase** (Postgres + Auth + RLS + RPC), triển khai tĩnh trên **Vercel**.

Phiên bản hiện tại: **1.3.0** (lớp học bằng mã/link mời, giao đề có khung giờ và số lượt, mật khẩu vào thi, giới hạn số lần rời trang, gia hạn riêng từng học sinh, chấm trên server, trộn đề trực tuyến, in hoặc tải Word nhiều mã đề, phổ điểm và xếp hạng, gói Pro bằng mã kích hoạt).

## 1. Chạy thử trên máy (miễn phí)

Yêu cầu: Node.js 18+ và Docker Desktop.

```bash
npm install
npx supabase start        # lần đầu tải các image Docker (vài GB)
npx supabase db reset     # áp dụng migration
npm test                  # test đơn vị (tests/unit.mjs) và kiểm thử backend (tests/integration.mjs)
python3 -m http.server 8080 -d public
```

- Giáo viên: http://localhost:8080/#admin (đăng ký tài khoản bằng email)
- Học sinh: http://localhost:8080/#student (nhập mã lớp do giáo viên cung cấp)

Cấu hình local đã có sẵn trong `public/js/config.js`.

## 2. Triển khai

1. Tạo dự án trên [Supabase](https://supabase.com) (gói Free). Chạy **lần lượt tất cả các file** trong `supabase/migrations/` theo thứ tự tên file (không chỉ `20260101000000_init.sql`) trong **SQL Editor**, hoặc dùng CLI: `npx supabase link --project-ref <ref>` rồi `npx supabase db push`.
2. **Authentication → Providers**: bật **Anonymous sign-ins** (học sinh dùng phiên ẩn danh).
3. **Authentication → URL Configuration**: đặt **Site URL** là địa chỉ trang thật (ví dụ `https://<tên-dự-án>.vercel.app/`) và thêm địa chỉ đó vào **Redirect URLs**. Thiếu bước này thì liên kết "Quên mật khẩu" và xác nhận email sẽ trỏ sai. Nên bật **Leaked password protection** nếu gói đang dùng cho phép.
   **Authentication → Email**: giáo viên đăng ký bằng email. Nếu bật xác nhận email, giáo viên phải mở email trước khi đăng nhập. Email mặc định của Supabase bị giới hạn số lượng mỗi giờ; có thể cấu hình SMTP (ví dụ Resend, gói miễn phí) khi cần.
4. Sửa `public/js/config.js` bằng **Project URL** và **anon (publishable) key** của dự án. Không đưa service_role key vào frontend.
5. Đẩy mã nguồn lên GitHub, import vào Vercel. Không cần build command; `vercel.json` đã trỏ thư mục `public`.
6. (Tùy chọn) Bật **AI dùng chung** để giáo viên không có khóa Gemini riêng vẫn nhập được đề bằng AI:
   - `npx supabase functions deploy gemini-proxy` (sau khi `supabase link`);
   - `npx supabase secrets set GEMINI_API_KEY=<khóa Gemini>`. Khóa nằm trên server, không đưa vào repo hay trình duyệt;
   - trong `public/js/config.js` đặt `SHARED_AI_ENABLED = true`, rồi đẩy lên Vercel.

### Giới hạn của gói miễn phí (kiểm tra trang giá để cập nhật)
- **Supabase Free**: dự án bị tạm dừng sau 7 ngày không hoạt động; 500 MB database; giới hạn số lượt gọi auth.
- **Ẩn danh**: `supabase/config.toml` giới hạn 30 lượt đăng nhập ẩn danh mỗi giờ mỗi IP. Nhiều học sinh cùng một mạng (cùng IP) có thể chạm giới hạn này; cần tăng giới hạn khi triển khai thật.
- **Vercel Hobby**: chỉ dành cho mục đích phi thương mại. Khi thu phí khách hàng, cần chuyển sang gói trả phí.

## 3. Kiến trúc và bảo mật

- Đáp án và lời giải nằm ở bảng `question_keys`. RLS chỉ cho giáo viên sở hữu đề đọc bảng này.
- Học sinh không đọc trực tiếp bảng nào. Mọi thao tác đi qua RPC: `join_class`, `my_assignments`, `start_attempt`, `save_progress`, `log_tab_switch`, `submit_attempt`, `get_result`, `create_student_account`, `get_redo`, `submit_redo`, `set_redo_reason`.
- Mật khẩu vào thi và giới hạn rời trang được kiểm tra trên server (`start_attempt`, `log_tab_switch`). Gia hạn riêng nằm ở bảng `assignment_overrides`, chỉ giáo viên sở hữu lần giao đề đọc/ghi được; gia hạn chỉ nới ra, không rút ngắn.
- Điểm được chấm trên server (`grade_question`, `submit_attempt`). Trình duyệt học sinh không gửi điểm.
- Mỗi giáo viên chỉ thấy lớp, đề và bài nộp của mình (RLS theo `teacher_id`).
- Hàm nội bộ đã bị thu hồi quyền EXECUTE khỏi `anon` và `authenticated`; chỉ các RPC cần thiết được cấp quyền.
- Tài khoản học sinh (tên đăng nhập + mật khẩu, không email) là tùy chọn. `create_student_account` nâng phiên ẩn danh thành tài khoản bằng cách ghi vào `auth.users` và `auth.identities`, nên cần kiểm tra lại khi Supabase đổi cấu trúc các bảng này.
- "Làm lại câu sai" chỉ mở khi đề công bố lời giải, hoặc đề công bố đúng/sai từng câu và mọi lượt giao đã đóng, không còn ai đang làm. Nếu giáo viên mở lại đề sau đó, học sinh có thể đã biết đáp án.

## 4. Giới hạn đã biết (giai đoạn 1)

- Không đăng nhập thì lượt làm bài gắn với phiên ẩn danh của trình duyệt: xóa dữ liệu trình duyệt hoặc đổi máy được tính như học sinh mới và có thể làm thêm lượt. Tài khoản học sinh không bắt buộc nên giới hạn lượt chưa được khóa chặt.
- Tài khoản học sinh chưa có khôi phục mật khẩu và chưa tự xóa được.
- Hình ảnh đề thi đang lưu dạng base64 trong database. Nên chuyển sang Supabase Storage khi dữ liệu lớn lên.
- Chống gian lận: trộn đề theo lượt làm, mật khẩu vào thi, đếm số lần rời trang và tự nộp khi vượt giới hạn giáo viên đặt. Đây là rào cản, không phải bảo đảm: việc phát hiện rời trang dựa vào trình duyệt học sinh (người rành kỹ thuật vẫn vượt được), mất mạng đúng lúc rồi đóng trang thì không được đếm, không chặn được thiết bị thứ hai, không giám sát camera. Khóa màn hình điện thoại cũng tính là rời trang (đề có giới hạn sẽ cố giữ màn hình sáng). Mật khẩu vào thi không giới hạn số lần thử, nên đừng dùng mật khẩu quá ngắn.
- Đề in hoặc tải Word có tối đa 8 mã; chưa chấm phiếu trắc nghiệm giấy bằng ảnh.
- File Word: công thức thành công thức Word sửa được; công thức không chuyển được giữ nguyên mã LaTeX, đường kẻ của bảng `array` (bảng xét dấu, biến thiên) bị mất; cả hai đều có thông báo số lượng.
- Khi đảo câu, các câu nhắc đến nhau ("ở Câu 23", "Câu 2 đến Câu 4") đi thành một cụm và được đánh lại số. Chỉ nhận diện trong đề bài, qua số câu ("Câu 3", "ở/của/như/tại/từ/cho câu 3", "các câu hỏi từ 2 đến 4"). Cách viết không có số ("bài trên", "hình ở trên") không được nhận diện. Trang soạn đề liệt kê các cụm đã nhận diện để kiểm tra trước khi giao.
- Dữ liệu cũ trên Firebase không được chuyển sang. Đề cần nhập lại bằng chức năng import.
- Khóa Gemini riêng của giáo viên vẫn lưu trong trình duyệt. Khi bật AI dùng chung, khóa dùng chung nằm trên server (secret `GEMINI_API_KEY`).

## 5. Gói và giới hạn

- Mỗi giáo viên được dùng thử đầy đủ 7 ngày. Với giáo viên đã có sẵn, 7 ngày bắt đầu tính từ lúc chạy migration `20260104000000_trial_quota.sql`; với giáo viên mới, từ lúc đăng ký.
- Sau 7 ngày, tài khoản chuyển sang gói miễn phí với tối đa 20 đề. Giới hạn này chỉ áp dụng khi tạo đề mới; sửa đề đã có không bị chặn, và xóa một đề sẽ trả lại một lượt tạo.
- Việc kiểm tra số đề chạy trên server bằng trigger BEFORE INSERT trên bảng `exams` (không phải bên trong `save_exam`), mã lỗi `exam_quota_reached`.
- AI dùng chung (khi bật): 30 lượt mỗi giáo viên mỗi tháng, đếm bằng `ai_consume()` (hằng số `_ai_monthly_limit()`). Mỗi lần gọi Gemini, kể cả lần thử lại, đều tính một lượt.
- Ngân hàng câu hỏi: lưu câu từ editor (nút "Lưu vào ngân hàng") và thêm lại vào đề khác. Chỉ chủ sở hữu xem được.
- Xuất điểm: tab Bài nộp có CSV và Excel (.xlsx, hai sheet: điểm từng bài nộp và tỉ lệ đúng từng câu).
- **Gói Pro**: không giới hạn số đề, phân tích câu hỏi và thống kê sửa sai (chặn ở server, `pro_required`), in và tải Word tới 8 mã đề (gói miễn phí 2, chỉ chặn trên giao diện), AI dùng chung 300 lượt/tháng. 7 ngày dùng thử có đủ các quyền này, trừ hạn mức AI dùng chung (vẫn 30 lượt/tháng). Chưa có cổng thanh toán; bán bằng mã kích hoạt. Sau khi nhận tiền, chủ hệ thống tạo mã trong **SQL Editor** rồi gửi cho giáo viên:
  ```sql
  select public.create_license_code(365, 'ghi chú: người mua, ngày');
  ```
  Mã dùng được một lần, thời hạn cộng dồn. Hết hạn thì tài khoản về gói miễn phí, dữ liệu giữ nguyên.
- Giá và liên hệ: đặt `PRO_PRICE_TEXT`, `CONTACT_URL` (https, mailto hoặc tel), `CONTACT_PHONE`, `CONTACT_EMAIL` trong `public/js/config.js`. Để trống `PRO_PRICE_TEXT` thì không hiện giá. Địa chỉ liên hệ trong `privacy.html` sửa riêng.
- Trước khi thu phí: rà soát pháp lý `privacy.html` và `terms.html`, chuyển Vercel khỏi gói Hobby (chỉ cho phi thương mại).

## 6. Ảnh bài giải tự luận

Cần chạy `20260115000000_essay_photos.sql` (tạo bucket riêng tư `answer-photos` và các chính sách truy cập). Chưa chạy thì web ẩn phần ảnh, chấm tự luận chạy như cũ.

- Học sinh chụp hoặc chọn tối đa 3 ảnh cho mỗi câu tự luận; ảnh được nén trên máy trước khi tải lên (thường 100-300 KB).
- Giáo viên đánh dấu trên ảnh, ghi nhận xét và lưu nhận xét mẫu; học sinh xem lại ở trang kết quả.
- Gói Free của Supabase có khoảng 1 GB lưu trữ. Khi gần đầy, vào tab Bài nộp của đề đã chấm xong và bấm "Xóa ảnh bài làm".
- Xóa đề, xóa lớp hoặc gỡ giao đề qua web thì ảnh liên quan được dọn theo. Xóa trực tiếp trong Supabase thì ảnh còn lại trong Storage.
- Đề giới hạn rời trang: lần mở máy ảnh ngay sau khi bấm nút ảnh không bị tính (tối đa 3 phút mỗi lần, 10 phút mỗi lượt làm).
- Mỗi giáo viên tối đa 300 MB ảnh, để một tài khoản không dùng hết 1 GB chung.

## 7. Cấu trúc thư mục

```
public/                 frontend tĩnh (index.html, privacy.html, terms.html, css, js)
public/js/store.js      lớp truy cập dữ liệu (Supabase client + RPC)
public/js/student-view.js  học sinh: vào lớp, làm bài, kết quả
public/js/student-account.js  tạo tài khoản, đăng nhập, đăng xuất phía học sinh
public/js/redo-view.js     làm lại câu sai
public/js/assign-rules.js  quy định thi và gia hạn riêng trong hộp thoại giao đề
public/js/docx-export.js   dựng file Word (công thức OMML) cho đề và đáp án
public/js/admin-view.js    giáo viên: đề, lớp, giao đề, bài nộp, thống kê
supabase/migrations/    schema, RLS, hàm chấm điểm và RPC
supabase/config.toml    cấu hình Supabase local
tests/unit.mjs          test các module thuần (lọc HTML, trộn đề, phổ điểm)
tests/integration.mjs   kiểm thử backend trên Supabase local
```
