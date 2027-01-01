# Gói 1: Tải đề ra Word, chống gian lận khi thi, gia hạn riêng từng học sinh

Ngày: 2026-12-31. Người dùng đã chọn hướng này ("làm 1, tạo PR, review kỹ, merge"). Các quyết định chi tiết dưới đây là của Claude.

## Vì sao

Giáo viên đang dùng Azota quen với việc tải đề Word và khóa bớt đường gian lận. ExamLite chỉ in/PDF và chỉ đếm số lần rời tab.

## 1. Tải Word (.docx)

- Nút "Tải Word" trong hộp thoại in: cùng tùy chọn, cùng mã đề và thứ tự câu như bản in.
- Một file gồm mọi mã đề (mỗi mã một trang mới) và bảng đáp án.
- Công thức là công thức Word sửa được (OMML). Hình được nhúng. Bảng số liệu thành bảng Word. A4, Times New Roman 12.
- Không giới hạn số lần tải. Số mã đề theo gói như in (2 miễn phí, 8 Pro).
- Công thức không chuyển được thì giữ nguyên mã LaTeX và báo số lượng.

Cách làm đã cân nhắc:

| Cách | Được | Mất |
|---|---|---|
| dolanmiu/docx (MIT) + fiduswriter/mathml2omml (LGPL-3.0) | Ít mã tự viết | Thêm vài trăm KB, ràng buộc LGPL |
| html-docx-js, TurboDocx/html-to-docx (MIT) | Đưa HTML vào thẳng | Công thức không thành công thức Word |
| **Tự viết MathML→OMML + OOXML, đóng gói bằng JSZip (đã chọn)** | Không thêm thư viện; KaTeX sẵn có sinh MathML | Tự chịu trách nhiệm định dạng, phải kiểm bằng lược đồ OOXML |

## 2. Chống gian lận (chọn theo từng lần giao đề, mặc định tắt, miễn phí)

- **Số lần được rời trang** (không giới hạn, 0, 1, 2, 3, 5, 10). Vượt quá thì server nộp bài từ đáp án đã lưu. Đổi tab, sang ứng dụng khác, tải lại trang đều tính. Học sinh được báo trước khi làm và mỗi lần vi phạm.
- **Mật khẩu vào đề** (tùy chọn, tối đa 40 ký tự): cần khi bắt đầu lượt mới; làm tiếp lượt đang dở không hỏi lại.
- Đề có giới hạn: bấm "Thoát" hay chuyển sang trang khác trong ứng dụng cũng tính một lần, nếu không thì đó là đường vòng qua bộ đếm.
- Lệnh ghi nhận rời trang gọi `fetch` trực tiếp với `keepalive`: supabase-js đọc phiên đăng nhập bất đồng bộ nên khi tải lại trang request không kịp phát đi (đã đo trên Chrome).
- Mất mạng lúc rời trang: gửi khi có mạng lại. Lỗi khác không gửi lại, để một lần không bị đếm thành hai.
- Mở lại địa chỉ đề (không bấm nút) khi lượt trước đã kết thúc: hỏi trước khi mở lượt mới, để không mất lượt ngoài ý muốn.
- Lệnh rời trang chỉ gửi những câu chưa được xác nhận đã lưu, kèm mốc thời gian (`answers_rev`). Server gộp khi mốc mới hơn, nên máy mở cũ hay lệnh đến trễ không đè được đáp án.
- Đề giới hạn rời trang giữ màn hình sáng (Screen Wake Lock) để điện thoại tự khóa không bị tính; máy không hỗ trợ thì báo học sinh tắt tự khóa.
- Web chỉ gửi mốc thời gian khi database đã có migration (nhận biết qua `max_tab_switches` trong kết quả `start_attempt`).
- Mật khẩu không phân biệt hoa thường và dạng Unicode; không giới hạn số lần thử.
- Word: chữ có dấu trong công thức được thay bằng ký tự tạm khi qua KaTeX; đường kẻ của `array` (bảng xét dấu) không giữ được và được báo cho giáo viên.
- Giới hạn cần nói thật: phát hiện rời trang dựa vào trình duyệt, người rành kỹ thuật vẫn vượt được; không chặn được máy thứ hai.

## 3. Gia hạn riêng từng học sinh

- Trong hộp thoại giao đề: chọn học sinh của lớp, đặt giờ đóng muộn hơn và/hoặc thêm lượt. Xóa được.
- Giờ đóng riêng chỉ kéo dài, không rút ngắn. Lượt đang làm dở được nới hạn theo; máy học sinh nhận hạn mới khi lưu bài hoặc khi đồng hồ cũ chạm 0 (`save_progress` trả về hạn).
- "Làm lại câu sai" (lộ đáp án) chưa mở khi còn học sinh đang được gia hạn.

## Database

Migration `20260114000000_exam_controls.sql` (chạy một lần). Web phải chạy được khi migration **chưa** chạy: phần mới ở trang giáo viên tự ẩn, học sinh làm bài như cũ. Phần Word không cần migration.

## Ngoài phạm vi

Giám sát camera, khóa toàn màn hình, xuất Word từ tab Bài nộp, gia hạn hàng loạt.

## Việc cần làm (mỗi việc viết kiểm thử trước)

1. MathML→OMML và trình dựng docx (`public/js/docx-export.js`), unit test, kiểm lược đồ OOXML.
2. Nút Tải Word trong hộp thoại in.
3. Migration và integration test.
4. Giao diện giáo viên: tùy chọn giao đề, gia hạn riêng.
5. Giao diện học sinh: mật khẩu, cảnh báo, tự nộp.
