# Thiết kế: hướng dẫn giáo viên sau đăng nhập, dùng thử 7 ngày và giới hạn số đề

Ngày: 2026-12-22
Nhánh: `phase-1-supabase`

## Mục đích

Chuẩn bị mô hình thương mại ở giai đoạn 1 (chi phí bằng 0, chưa thu tiền):
- Giáo viên được dẫn dắt cấu hình khóa Gemini (AI OCR) ngay sau khi đăng nhập.
- Mỗi giáo viên có 7 ngày dùng thử đầy đủ. Sau đó, gói miễn phí cho tạo tối đa N đề.

## Mục tiêu

1. Thẻ "Bắt đầu nhanh" trên bảng điều khiển với 3 bước: thêm khóa Gemini, tạo lớp, tạo đề. Mỗi bước tự đánh dấu khi hoàn thành.
2. Dùng thử 7 ngày kể từ khi tài khoản được bắt đầu dùng thử. Trong thời gian này không giới hạn số đề.
3. Sau khi hết dùng thử, giáo viên chưa có gói trả phí chỉ được tạo tối đa **N = 3 đề**.
4. Giới hạn được kiểm tra trên server bằng trigger BEFORE INSERT trên bảng `exams` (không nằm trong `save_exam`), không chỉ trên giao diện.
5. Trên bảng điều khiển hiển thị trạng thái gói: còn bao nhiêu ngày dùng thử, hoặc đã dùng bao nhiêu trên tổng số đề của gói miễn phí.
6. Có hộp "Gói & giá" liệt kê gói, với nút "Liên hệ". Chưa có giá cụ thể.

## Không làm (ngoài phạm vi)

- Thanh toán, Stripe, hay bất kỳ cổng thanh toán nào.
- Thay đổi phía học sinh. Yêu cầu "giống bản thương mại" phía học sinh chưa được mô tả cụ thể, sẽ làm ở một thiết kế riêng.
- Giới hạn theo số câu hỏi, số trang PDF, hay số lượt làm bài.
- Đóng băng đề hiện có. Giáo viên vẫn sửa và nộp được các đề đã có.

## Ràng buộc

- Database đã chạy trên Supabase hosted. Mọi thay đổi schema phải nằm trong migration mới: `20260104000000_trial_quota.sql`.
- Vercel Hobby chỉ dành cho mục đích phi thương mại. Khi thu phí thật phải nâng gói Vercel. Đây là việc riêng, không thuộc thiết kế này.
- Khóa Gemini vẫn lưu trong localStorage của trình duyệt (`examlite_gemini_api_key_v1`), không đổi.

## Hướng tiếp cận

**Đã chọn:** cột `trial_started_at` trên `teachers`, kiểm tra số đề bằng trigger BEFORE INSERT trên `exams` ở server (mọi đường INSERT đều bị chặn, kể cả `save_exam` và PostgREST trực tiếp), RPC `my_plan()` để giao diện hiển thị trạng thái.

Các phương án khác đã loại:
- *Chỉ kiểm tra ở giao diện:* người dùng có thể bỏ qua bằng cách gọi RPC trực tiếp.
- *Dùng `teachers.created_at` làm mốc dùng thử:* giáo viên đã đăng ký từ trước sẽ hết hạn dùng thử ngay khi migration chạy. Cột mới giúp tính lại mốc cho tất cả giáo viên hiện có.
- *Bảng `plans` và `subscriptions` đầy đủ:* chưa cần ở giai đoạn 1 vì chưa thu tiền. Khi có thanh toán sẽ làm.

## Thiết kế dữ liệu

Migration `20260104000000_trial_quota.sql`:

- `alter table public.teachers add column trial_started_at timestamptz not null default now();`
  - Giáo viên hiện có được gán mốc là ngày chạy migration, nên được dùng thử 7 ngày tính từ đó.
- Hằng số (đặt trong hàm, không đặt trong bảng): `trial_days = 7`, `free_exam_limit = 3`.
- Trigger BEFORE INSERT `exams_quota_check` trên `exams`: khi chèn đề mới, nếu đã hết dùng thử và số đề hiện có của giáo viên `>= 3`, raise `exam_quota_reached`. `save_exam` không tự kiểm tra, chỉ chèn và trigger chặn.
- Quyền UPDATE trên `teachers` được thu hẹp về cột `display_name`, nên giáo viên không tự đổi được `trial_started_at` (chỉ service role đổi được).
  - Khi sửa đề có sẵn: không kiểm tra giới hạn.
  - Xóa đề sẽ giảm số đề, nên giáo viên có thể tạo đề mới.
- `my_plan()` (security definer, grant cho `authenticated`): trả về `{ in_trial, trial_ends_at, exam_count, exam_limit }`.

## Thiết kế giao diện

- **Bảng điều khiển sau đăng nhập:** thẻ "Bắt đầu nhanh" đứng đầu trang.
  - Bước 1: có khóa Gemini trong localStorage. Kèm link đến phần hướng dẫn lấy khóa hiện có.
  - Bước 2: có ít nhất 1 lớp.
  - Bước 3: có ít nhất 1 đề.
  - Có nút "Ẩn hướng dẫn" (lưu `examlite_onboarding_dismissed_v1` trong localStorage) và nút "Hiện lại hướng dẫn".
- **Thanh trạng thái gói:** dòng dưới tiêu đề, ví dụ "Dùng thử còn 5 ngày" hoặc "Gói miễn phí: 2/3 đề".
- **Khi vượt giới hạn:** thông báo tiếng Việt cho lỗi `exam_quota_reached`, có nút mở hộp "Gói & giá". Thêm mã này vào `ERROR_MESSAGES` trong `store.js`.
- **Hộp "Gói & giá":** hai gói, Miễn phí (3 đề, dùng thử 7 ngày) và Nâng cấp (liệt kê quyền lợi, nút "Liên hệ"). Chưa có giá.

## Kiểm thử

- Tích hợp (`tests/integration.mjs`):
  - Giáo viên đang dùng thử tạo được không giới hạn đề; sau khi hết dùng thử, đề thứ 4 trở đi bị `exam_quota_reached`.
  - Khi `trial_started_at` được lùi 8 ngày (qua service role), đề mới chỉ bị chặn khi giáo viên đã có từ 3 đề trở lên (dưới 3 đề vẫn tạo được).
  - Đang dùng thử thì tạo đề thứ 4 thành công.
  - Sửa đề có sẵn khi đã đạt giới hạn vẫn thành công.
  - Xóa một đề rồi tạo lại được.
  - `my_plan()` trả đúng số liệu.
- Trình duyệt (bản local, dùng `ui2`):
  - Thẻ hướng dẫn hiện sau đăng nhập, đánh dấu đúng từng bước, ẩn và hiện lại được.
  - Thanh trạng thái gói hiển thị đúng.

## Quyết định của tôi (cần rà lại)

1. `N = 3` đề cho gói miễn phí.
2. Dùng thử 7 ngày tính từ ngày chạy migration với giáo viên hiện có, và từ lúc đăng ký với giáo viên mới.
3. Hết giới hạn chỉ chặn tạo đề mới. Đề cũ vẫn sửa và nộp được.
4. Không tính giới hạn cho học sinh. Phía học sinh chưa làm.
5. Trang "Gói & giá" chưa có số tiền. Ghi "Liên hệ".

## Việc còn lại trước khi làm

- Lập kế hoạch triển khai (superpowers:writing-plans).
- Xác nhận `N` và nội dung hộp "Gói & giá" với bạn.

## Phụ lục A: đánh giá các repo đề xuất

Nguồn: `/Users/haitran/Downloads/danh_s_ch_github_repo_t_ch_h_p_cho_c_ng_luy_n_thi.md`. Giấy phép và thời điểm cập nhật lấy từ GitHub (22/12/2026). Đánh giá này không thay đổi phạm vi thiết kế chính ở trên.

### A.1 Đối chiếu từng repo

| Repo | Giấy phép (GitHub) | Hoạt động gần nhất | Phù hợp giai đoạn 1 (chi phí 0, tĩnh) | Quyết định đề xuất |
|---|---|---|---|---|
| `cure53/DOMPurify` | Apache-2.0 | 22/12/2026 | Có, chạy trên trình duyệt | **Làm riêng, ưu tiên cao**, sau khi kiểm tra đường hiển thị HTML (xem A.2) |
| `arnog/mathlive` | MIT | 22/12/2026 | Có | Hoãn. Cải thiện trình soạn công thức, không thuộc phạm vi này |
| `chartjs/Chart.js` | MIT | 21/12/2026 | Có | Hoãn đến khi có trang thống kê trong phạm vi |
| `SheetJS/sheetjs` | Apache-2.0 | 18/04/2024 | Có, nhưng bản trên GitHub ít cập nhật | Hoãn. Có thể xuất CSV kèm BOM UTF-8 trước, rẻ hơn |
| `mwilliamson/mammoth.js` | BSD-2-Clause | 13/12/2026 | Có | Hoãn. Thử trên một file DOCX thật trước. Thư viện này không đọc hình vector nên không sửa được lỗi hình đã biết |
| `szimek/signature_pad` | MIT | 08/12/2026 | Có | Từ chối hiện tại. Không nằm trong yêu cầu |
| `opendatalab/MinerU` | Apache-2.0 kèm điều khoản bổ sung | 22/12/2026 | Không. Cần chạy server riêng hoặc cài local | Từ chối cho onboarding. Xem A.3 |
| `datalab-to/marker` | Mã: Apache-2.0. Trọng số model: OpenRAIL-M | 17/12/2026 | Không, cần server hoặc máy có tài nguyên | Từ chối cho giai đoạn 1. Xem A.3 |
| `breezedeus/Pix2Text` | MIT | 23/08/2026 | Không, cần chạy riêng | Từ chối cho giai đoạn 1 |

### A.2 Ghi chú về DOMPurify

Ứng dụng render HTML từ nhiều nguồn: đề import từ file, lời giải, và bài làm tự luận của học sinh (giáo viên xem lại). Bài làm của học sinh là dữ liệu không đáng tin, nếu được đưa vào `innerHTML` mà không lọc thì có thể gây XSS trên trang giáo viên. Hiện mình **chưa xác nhận** có lỗ hổng: cần kiểm tra từng chỗ dùng `innerHTML` với dữ liệu người dùng trước khi quyết định. Việc này là một task bảo mật riêng, không nằm trong kế hoạch trial/quota.

### A.3 Ghi chú về OCR (MinerU, Marker, Pix2Text)

- Ba công cụ này cần chạy server hoặc cài local. Trên Vercel tĩnh và Supabase Free không có chỗ chạy chúng. Nếu giáo viên phải tự cài thì onboarding sẽ nặng hơn, trái mục tiêu của thẻ "Bắt đầu nhanh". Vì vậy onboarding giữ Gemini làm đường mặc định.
- **MinerU:** GitHub báo `NOASSERTION`, nhưng `LICENSE.md` xác định là Apache-2.0 kèm điều khoản bổ sung. Dùng thương mại không cần giấy phép riêng, trừ khi công ty liên kết đạt 100 triệu MAU hoặc 20 triệu USD doanh thu tháng. Nếu cung cấp dịch vụ online dựa trên MinerU thì phải ghi rõ đang dùng MinerU. Điều kiện này chỉ là ghi chú nếu sau này dùng.
- **Marker:** mã Apache-2.0, nhưng trọng số model theo OpenRAIL-M. Miễn phí cho cá nhân, nghiên cứu, và startup dưới 5 triệu USD vốn hoặc doanh thu. Phải kiểm tra lại trước khi thương mại hóa nếu dùng model.
- **Pix2Text:** MIT, nhưng dự án ít cập nhật hơn.

### A.4 Điều chỉnh so với lời đề xuất

- "Xóa một bản PDF.js" **không làm ngay được**. `parser.js` dùng `window.pdfjsLib` (3.11.174), còn `document-import.js` dùng bản 4.10.38 qua `import()`. Hợp nhất cần đổi code, nên là task riêng.
- Kích thước cite trong danh sách khớp với repo: `parser.js` 94 KB, PDF.js 3.11.174 khoảng 1,4 MB, PDF.js 4.10.38 khoảng 2,8 MB.

### A.5 Tác động lên thiết kế chính

- Không đổi phạm vi trial và quota.
- Onboarding dùng Gemini làm mặc định, không thêm công cụ OCR nào.
- Kế hoạch triển khai không thêm thư viện bên thứ ba nào.
