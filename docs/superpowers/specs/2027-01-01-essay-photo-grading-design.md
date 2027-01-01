# Ảnh bài giải tự luận và chấm trên ảnh

Ngày: 2027-01-01. Gói 2 trong ba hướng đã chọn (sau gói 1: Word và quản lý lượt thi).

## Mục đích

Câu tự luận Toán hiện chỉ có một ô chữ. Trên điện thoại, học sinh không gõ nổi lời giải có công thức, và giáo viên chỉ nhập được một con số điểm, không ghi được nhận xét. Sau gói này:

- Học sinh chụp (hoặc chọn) ảnh bài làm trên giấy cho từng câu tự luận.
- Giáo viên xem ảnh, đánh dấu trực tiếp (bút đỏ, ✓, ✗), ghi nhận xét và dùng lại nhận xét đã lưu.
- Học sinh xem lại ảnh kèm dấu chấm và nhận xét ở trang kết quả.

Ngoài phạm vi: AI chấm bài, OCR chữ viết tay, ảnh cho loại câu khác, sửa/xoay ảnh trong ứng dụng, giới hạn theo gói Free/Pro.

## Phương án đã cân nhắc

| Phần | Chọn | Đã bỏ |
| --- | --- | --- |
| Lưu ảnh | Supabase Storage, bucket riêng tư (gói Free khoảng 1 GB) | base64 trong Postgres: DB Free chỉ 500 MB, mỗi lần tải bài kéo cả ảnh |
| Đánh dấu | Lớp SVG tự viết, lưu toạ độ nét vẽ (vài KB, ảnh gốc không đổi) | marker.js 2 là linkware (bản thương mại phải mua); Annotorious chỉ khoanh vùng, không vẽ tay; vẽ đè vào ảnh rồi tải lên tốn gấp đôi dung lượng và không sửa lại được |
| Danh sách ảnh | Lấy thẳng từ `storage.objects` theo đường dẫn | bảng riêng: phải giữ đồng bộ hai nơi, sinh file mồ côi |

Tham khảo ý tưởng "nhận xét dùng lại" từ Plom (PaperLess Open Marking); không dùng mã của dự án đó.

## Thiết kế

### Lưu trữ

- Bucket `answer-photos`: riêng tư, mỗi file tối đa 1 MB, chỉ nhận `image/jpeg`.
- Đường dẫn: `<teacher_id>/<attempt_id>/<question_id>/<1|2|3>.jpg`. Đoạn đầu là giáo viên nên giáo viên vẫn dọn được ảnh sau khi đề, lớp hoặc bài nộp đã bị xoá.
- Học sinh được tải lên khi: lượt làm là của mình, chưa nộp, chưa quá `deadline + 30s`, câu thuộc đề và là tự luận, kho của giáo viên chưa quá 300 MB. Chỉ có 3 tên file nên mỗi câu không quá 3 ảnh, kể cả khi tải song song. Chỉ cho tải trực tiếp: đường tải ký sẵn và tải nối tiếp không bị kiểm tra lại lúc tải nên bị chặn. Được xoá ảnh của mình khi lượt làm còn mở. Xem được ảnh của mình. Không được ghi đè.
- Giáo viên xem và xoá được mọi ảnh trong thư mục của mình.
- Trình duyệt nén ảnh trước khi tải lên: cạnh dài tối đa 1600 px, JPEG. Việc vẽ lại qua canvas cũng bỏ thông tin EXIF (gồm vị trí chụp).

### Cơ sở dữ liệu (`20260115000000_essay_photos.sql`, chạy tay sau các file trước)

- `attempts.essay_feedback jsonb`: `{ questionId: { comment, marks: { "<tên ảnh>": [nét] } } }`.
  Nét: `{t:"pen", p:[[x,y],…]}`, `{t:"ok"|"no", x, y}`; toạ độ 0..1000 theo bề rộng và bề cao ảnh.
- Bảng `teacher_comments` (nhận xét mẫu), RLS chỉ chủ sở hữu.
- `grade_attempt(attempt, manual, feedback default null)`: `null` thì giữ nhận xét cũ, nên web cũ vẫn gọi được.
- Kết quả trả về có thêm `photo_prefix` và `feedback` trong từng câu tự luận. Đề chỉ công bố tổng điểm thì không trả câu nào, nên cũng không lộ nhận xét.
- RPC mới: `photo_context(attempt)` (thư mục tải lên), `exam_answer_photos(exam)` và `orphan_answer_photos()` (để dọn dung lượng).

### Học sinh

- Dưới ô chữ của mỗi câu tự luận có nút "Chụp hoặc chọn ảnh bài giải", ảnh thu nhỏ, nút xoá. Ảnh tải lên ngay khi chọn; lỗi mạng thì có nút thử lại.
- Câu có ảnh được tính là đã làm. Nộp bài khi còn ảnh đang tải thì chờ tải xong; ảnh bị lỗi thì hỏi lại.
- **Đề giới hạn rời trang**: mở máy ảnh làm trang bị ẩn. Lần ẩn trang ngay sau khi bấm nút ảnh không bị tính, tối đa 3 phút mỗi lần và 10 phút cộng dồn mỗi lượt; vượt thì tính như bình thường. Mốc được ghi trên máy nên đóng tab rồi mở lại vẫn bị tính.

### Giáo viên

- Ở chi tiết bài nộp: ảnh thu nhỏ, bấm vào để mở khung chấm (Bút, ✓, ✗, Hoàn tác, Xoá hết, Xong).
- Ô nhận xét cho từng câu tự luận, các nhận xét mẫu bấm để chèn, "Lưu thành mẫu".
- "Lưu điểm chấm" lưu cả điểm, dấu và nhận xét. Ô điểm của câu chưa chấm để trống; chỉ câu có nhập mới được ghi là đã chấm.
- "Xoá ảnh bài làm của đề này" để giải phóng dung lượng (chỉ bài đã nộp hoặc hết giờ; điểm và nhận xét giữ nguyên).
- Xoá đề, xoá lớp, gỡ giao đề: sau đó web dọn luôn ảnh không còn thuộc bài nộp nào.

### Khi chưa chạy SQL

Web được triển khai trước. Thiếu RPC `photo_context` hoặc thiếu `photo_prefix` thì web ẩn toàn bộ phần ảnh và nhận xét; chấm điểm chạy như cũ.

## Giới hạn đã biết

- Một số máy Android ít RAM tắt tab khi mở máy ảnh. Bài làm và ảnh đã tải vẫn còn; ảnh đang chụp phải chụp lại.
- Miễn trừ rời trang khi chụp ảnh có thể bị lợi dụng để xem ứng dụng khác (tối đa 3 phút mỗi lần, 10 phút mỗi lượt). Chống gian lận ở trình duyệt chỉ mang tính tương đối.
- Học sinh có thể chọn ảnh đã chụp từ trước.
- 1 GB chứa khoảng 4.000-6.000 ảnh; giáo viên cần xoá ảnh cũ khi gần đầy.
