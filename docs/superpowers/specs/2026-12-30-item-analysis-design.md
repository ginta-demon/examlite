# Thiết kế: phân tích câu hỏi sau khi nộp bài

Ngày: 2026-12-30. Trạng thái: **đã duyệt** (2026-12-30).

## Mục đích

Sau khi học sinh nộp bài, giáo viên biết ngay: câu nào nghi sai đáp án, câu nào đề có vấn đề, và cả lớp đang yếu ở câu nào. Sửa đáp án thì hệ thống chấm lại (đã có sẵn).

## Không làm

- Soát đề khi nhập: đã có (`import-check.js`).
- Phân tích theo chủ đề/chương: cần gắn nhãn câu hỏi, để giai đoạn sau.
- Gọi AI. Thư viện ngoài.

## Giáo viên thấy gì (tab Bài nộp)

```
Cần xem lại (2)
⚠️ Câu 12 · Nghi sai đáp án: nhóm điểm cao chọn B (7/9), đáp án đang là C.   [Mở câu này]
⚠️ Câu 41 · 14 học sinh cùng trả lời "0,5", đáp án "1/3" chỉ 3 em đúng.        [Mở câu này]

Câu cả lớp làm yếu nhất: 37 (12%), 45 (15%), 23 (21%)

▸ Câu 12   đúng 31% · A 4 · B 18 · C ✓ 9 · D 2 · bỏ trống 1
```

Lọc được theo lớp. Luôn ghi số học sinh được tính.

## Cách tính

- Mỗi học sinh chỉ tính **lượt nộp đầu tiên** (làm lại nhiều lần sẽ làm lệch số liệu).
- Tỉ lệ đúng: phần điểm đạt được trên điểm tối đa của câu. Bỏ qua câu tự luận.
- Nhóm cao/thấp: 27% học sinh có tổng điểm cao nhất/thấp nhất (làm tròn lên). Độ phân biệt = tỉ lệ đúng nhóm cao − nhóm thấp.
- Trắc nghiệm: đếm theo phương án **gốc**, nên đảo đáp án không làm sai số liệu.

## Khi nào cảnh báo

| Cảnh báo | Điều kiện | Cần tối thiểu |
|---|---|---|
| Nghi sai đáp án (trắc nghiệm) | Nhóm cao chọn một phương án khác nhiều hơn đáp án | 10 học sinh |
| Nghi sai/thiếu đáp án (trả lời ngắn) | Một câu trả lời sai được nhiều em ghi hơn số em đúng | 10 |
| Nghi sai đáp án (Đúng/Sai) | Quá nửa nhóm cao chọn ngược đáp án ở một ý | 10 |
| Câu phân biệt kém | Nhóm thấp đúng nhiều hơn nhóm cao | 20 |

Dưới mức tối thiểu chỉ hiện số đếm, không cảnh báo. Cảnh báo là gợi ý để xem lại; hệ thống không tự đổi đáp án.

## Các cách làm đã cân nhắc

1. **Hàm mới trên database `item_analysis(exam, class)` trả số liệu gộp; luật cảnh báo viết bằng JS thuần (đề xuất).** Chấm đúng/sai dùng lại hàm chấm của server, luật dễ test. Cần một migration, bạn chạy tay trên hosted.
2. Tính hết trong trình duyệt: không cần migration, nhưng phải viết lại luật chấm trả lời ngắn và Đúng/Sai, dễ lệch với điểm thật.
3. Mở rộng `exam_stats`: ít mã hơn, nhưng đổi kết quả của hàm đang dùng cho bảng thống kê và file Excel.

## Kiểm thử

- Đơn vị: từng luật cảnh báo, ở cả hai phía ngưỡng.
- Tích hợp: số đếm phương án khi đề đảo đáp án, chỉ lượt đầu được tính, giáo viên khác không đọc được, học sinh không gọi được.
- Trình duyệt: cảnh báo hiện ra, "Mở câu này" đến đúng câu, sửa đáp án thì cảnh báo biến mất sau khi chấm lại.
