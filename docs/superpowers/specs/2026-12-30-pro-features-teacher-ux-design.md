# Quyền lợi gói Pro và trải nghiệm giáo viên (đợt 2)

Ngày: 2026-12-30. Chủ sản phẩm giao việc phân tích và chọn tính năng Pro rồi làm luôn; duyệt qua PR.

## Mục tiêu

Giáo viên có lý do trả tiền, mà vẫn dùng miễn phí được việc chính: nhập đề, giao bài, chấm, xem điểm. Trang giáo viên dùng được thoải mái trên điện thoại.

## Cách chọn tính năng Pro

| Cách | Được | Mất |
|---|---|---|
| A. Khóa phân tích câu hỏi, thống kê sửa sai; giới hạn số mã đề in | Trúng phần khác đối thủ; việc chính vẫn miễn phí; phân tích chặn được ở server | Giới hạn mã đề chỉ chặn ở trình duyệt |
| B. Giới hạn số lớp, số học sinh | Chặn được ở server | Chặn đúng việc chính; học sinh bị từ chối vào lớp |
| C. Khóa xuất Excel, ngân hàng câu hỏi | Dễ làm | Azota cho xuất Excel miễn phí |

Chọn A.

| Tính năng | Miễn phí | Pro, hoặc 7 ngày dùng thử |
|---|---|---|
| Số đề | 20 | Không giới hạn |
| Phân tích câu hỏi (độ khó, độ phân biệt, phương án nhiễu), thống kê sửa sai | Khóa | Có |
| Số mã đề mỗi lần in | 2 | 8 |
| Còn lại (nhập đề, giao bài, chấm, bảng điểm, tỉ lệ đúng từng câu, CSV/Excel, học sinh sửa sai) | Có | Có |

- Server: `item_analysis` và `redo_stats` raise `pro_required` khi không có quyền. Kiểm tra chủ đề trước, rồi mới kiểm tra gói.
- Số mã đề chỉ chặn trên giao diện: dữ liệu in là của chính giáo viên.
- Thứ tự triển khai: giao diện và migration chạy trước hay sau đều được. Chưa chạy migration thì server chưa khóa, giao diện vẫn khóa.

## Đợt 2: trang giáo viên

- Điện thoại 390x844: đề đầu tiên thấy được ngay màn hình đầu. Các tab nằm một hàng, cuộn ngang.
- "Bắt đầu nhanh": lớp và đề trước, khóa Gemini là tùy chọn và để cuối. Đã có lớp và đề thì ẩn.
- Soạn đề: mục lục câu ("Câu 1…N") trên thanh dưới; thanh dưới cao không quá 70px.
- Bài nộp: danh sách bài nộp đứng trước thống kê. Chưa ai nộp thì không hiện bảng thống kê.

## Không làm

Cổng thanh toán, giới hạn lớp/học sinh, thu gọn thẻ câu hỏi, quyền riêng cho tổ chức.

## Việc theo thứ tự (mỗi việc viết test trước)

1. Migration `20260113000000_pro_features.sql` và test tích hợp.
2. Giao diện gói: khung khóa ở tab Bài nộp, giới hạn mã đề, danh sách quyền lợi, điều khoản, README.
3. Đợt 2: bảng điều khiển, mục lục soạn đề, tab Bài nộp.
4. Review, PR (không merge).
