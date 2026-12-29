# Lộ trình thương mại hóa ExamLite

Ngày: 2026-12-30

## Định vị

Công cụ cho giáo viên Toán Việt Nam: đưa đề Word/PDF vào hệ thống (công thức LaTeX, hình), giao bài online, chấm tự động theo thang Đúng/Sai 4 ý, và in nhiều mã đề. Không cạnh tranh trực diện về độ rộng (khóa học, phụ huynh, chấm phiếu tô).

## Đối thủ (nguồn đọc ngày 2026-12-30)

| Đối thủ | Ghi nhận được | Độ tin cậy |
|---|---|---|
| Azota | Gói miễn phí; VIP cá nhân từ 149.000đ/tháng hoặc 999.000đ/năm; tổ chức: liên hệ. Có đảo đề, phổ điểm, ngân hàng câu hỏi, giám sát rời tab, chấm phiếu tô. Gói miễn phí giới hạn 1 file tải về/tháng. | Trang giá chính thức (azota.vn/bao-gia); tính năng chống gian lận từ bài blog |
| SHub Classroom | Giao bài, đề thi, ngân hàng câu hỏi, quản lý điểm. | Trang chủ shub.edu.vn; không tìm thấy bảng giá |
| OLM | Kho học liệu, giao bài; VIP trên App Store 49,99 USD/năm (không rõ dành cho giáo viên) | Thấp |
| Wayground (Quizizz) | Quiz dạng trò chơi, có chống gian lận ở gói trả phí; giá từ các trang bên thứ ba không thống nhất | Thấp |
| Google Forms | Miễn phí; không có công thức Toán, không trộn đề theo phần | Kiến thức chung, chưa kiểm chứng |

## Khoảng cách và ưu tiên

| Mức | Tính năng | Lý do |
|---|---|---|
| P0 | Sửa XSS qua bảng HTML, CSP | Bắt buộc trước khi thu tiền |
| P0 | Đảo đáp án, đảo câu theo phần | Ngang bằng đối thủ |
| P0 | In nhiều mã đề kèm bảng đáp án | Nhu cầu chính của giáo viên; miễn phí, công thức hiển thị đúng |
| P0 | Phổ điểm, xếp hạng theo lớp | Ngang bằng đối thủ |
| P0 | Gói Pro bằng mã kích hoạt | Thu tiền được mà không cần cổng thanh toán |
| P0 | Quên mật khẩu, trang giới thiệu, điều khoản, link mời lớp, nhân bản đề | Điều kiện tối thiểu của một sản phẩm bán được |
| P1 | Tài khoản học sinh; tự nộp khi rời tab quá N lần; ảnh chuyển sang Storage; SMTP riêng; rút đề theo ma trận | Cần thêm thiết kế |
| P2 | Cổng thanh toán tự động (VietQR webhook); chấm phiếu tô bằng camera; báo cáo phụ huynh | Tốn chi phí hoặc công sức lớn |

## Mô hình gói

- Miễn phí: dùng thử đầy đủ 7 ngày, sau đó 20 đề, AI dùng chung 30 lượt/tháng.
- Pro: không giới hạn đề, AI dùng chung 300 lượt/tháng. Kích hoạt bằng mã do chủ hệ thống tạo sau khi nhận chuyển khoản.
- Giá và kênh liên hệ để trong `public/js/config.js`. Để trống thì giao diện không hiện giá.

## Việc cần chủ sản phẩm quyết định trước khi bán

Giá bán, kênh liên hệ, thông tin đơn vị bán, rà soát pháp lý (`privacy.html`, `terms.html`), nâng Vercel khỏi gói Hobby (chỉ dành cho phi thương mại), và gói Supabase (Free tạm dừng khi không hoạt động).
