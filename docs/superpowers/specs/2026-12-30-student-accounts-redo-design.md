# Thiết kế: tài khoản học sinh và vòng "sửa sai"

Ngày: 2026-12-30. Yêu cầu của chủ dự án: làm hoàn chỉnh, review kỹ, tạo PR.

## Mục đích

Học sinh làm lại đúng những câu mình sai và ghi lý do; giáo viên thấy câu nào đã được sửa. Tài khoản giữ lịch sử khi đổi máy.

## Tài khoản học sinh

- Không bắt buộc. Chưa đăng nhập vẫn làm bài như cũ.
- Tên đăng nhập + mật khẩu, không email, không số điện thoại. Tên 3–32 ký tự `a-z 0-9 . _ -`, bắt đầu bằng chữ hoặc số, không phân biệt hoa thường. Mật khẩu 6–72 ký tự.
- "Tạo tài khoản" nâng chính phiên ẩn danh đang dùng thành tài khoản, nên lịch sử giữ nguyên. "Đăng nhập" trên máy khác thấy lại lớp, đề và kết quả. "Đăng xuất" cho máy dùng chung.
- Không có khôi phục mật khẩu ở bản này; màn hình tạo tài khoản nói rõ.
- Máy đã có bài làm chưa gắn tài khoản: khi tạo tài khoản phải chọn "đó là bài của tôi" hoặc "tạo tài khoản trống", không chọn sẵn.
- Trang chủ không tự tạo phiên ẩn danh, chỉ tạo khi vào lớp; hết lượt tạo phiên vẫn đăng nhập được.

## Sửa sai

- Nút "Làm lại N câu sai" trên trang kết quả. Câu tự luận không tính; bỏ trống tính là sai.
- Cho phép khi giáo viên công bố đúng/sai từng câu **và** (công bố lời giải, **hoặc** mọi lượt giao của đề đó đã đóng và không còn lượt nào đang làm dở). Đề chỉ công bố điểm thì không bao giờ. Khi chưa cho làm lại, tab Bài nộp nói rõ thay vì ghi "0 đã sửa được".
- Mỗi câu: trả lời lại, server chấm, báo đúng/sai. Đúng rồi thì ghi "đã sửa"; lời giải chỉ hiện nếu đề công bố lời giải.
- Lý do sai (tùy chọn): Ẩu · Chưa biết làm · Đọc nhầm đề · Hết giờ.
- Giáo viên (tab Bài nộp): theo lượt nộp đầu tiên của mỗi học sinh, mỗi câu có số em sai, số em đã sửa, lý do nhiều nhất; mỗi bài nộp đầu tiên ghi "Đã sửa x/y".

## Cách làm đã cân nhắc (đăng nhập)

1. **Hàm SQL nâng phiên ẩn danh thành tài khoản (chọn).** Không cần email, không đổi cấu hình, không đổi RPC học sinh đang có. Đánh đổi: hàm ghi vào bảng `auth.users`/`auth.identities` của Supabase, có thể vỡ nếu Supabase đổi cấu trúc.
2. Đăng ký bằng email qua Supabase Auth: bản thật đang bật xác nhận email, học sinh phải nhận thư, gói miễn phí gửi rất ít thư.
3. Đăng nhập Google: cần tạo OAuth client và cấu hình dashboard.
4. Edge Function dùng admin API: chắc chắn hơn cách 1 nhưng phải deploy function (dự án chưa deploy function nào).

## Không làm

Khôi phục mật khẩu, xóa tài khoản tự phục vụ, gộp lịch sử của phiên ẩn danh vào tài khoản đã có, lịch ôn giãn cách, gọi AI.

## Rủi ro

- Thu thập thêm tên đăng nhập và mật khẩu băm của người chưa thành niên; cập nhật trang chính sách bảo mật.
- Cả lớp chung một IP đăng nhập cùng lúc có thể bị giới hạn tần suất của Supabase Auth.
