// Các cách viết tham chiếu, dùng chung cho test đơn vị (JS) và test tích hợp (SQL phải cho cùng kết quả).
// Mỗi ca: danh sách [loại, đề bài] và cụm mong đợi (vị trí câu đầu cụm, tính từ 0).
const mc = (text) => ['multiple_choice', text];
const sa = (text) => ['short_answer', text];
const fill = (n, make = mc) => Array.from({ length: n }, (_, i) => make('Nội dung ' + 'abcdefghij'[i]));

const after = (text, expected) => ({ name: text, qs: [...fill(1), mc('Cho hình.'), mc('Cho tiếp.'), mc(text), ...fill(1)], expected });
const none = (text) => after(text, [0, 1, 2, 3, 4]);

export const REF_CASES = [
  // Cách viết dữ kiện chung phải nhận ra (nối câu 4 với câu 2, và câu ở giữa nếu là khoảng)
  ...['Dùng cho các câu từ 2 đến 4.', 'Trả lời các câu hỏi từ 2 đến 4 sau đây.', 'Đọc đoạn sau cho các câu hỏi 2, 3 và 4.',
    'Trả lời từ câu 2 đến câu 4.', 'Dữ kiện cho câu 2 và câu 3.', 'DỮ KIỆN CHO CÂU 2 VÀ CÂU 3', 'Ở Câu 2, 3 và 4 dùng chung hình.',
  ].map((t) => after(t, [0, 1, 1, 1, 4])),
  ...['Vẫn xét hình của câu 2.', 'Dữ kiện như câu 2.', 'Hình vẽ tại câu 2.', 'Xem hình ở câu số 2.'].map((t) => after(t, [0, 1, 2, 1, 4])),
  // Khoảng số: số cuối được theo sau bởi bất kỳ từ nào
  ...['Trả lời các câu từ 2 đến 4 ở bên dưới.', 'Trả lời các câu hỏi từ 2 đến 4 bằng cách đọc đoạn sau.', 'Cho các câu từ 2 đến 4 (SGK).',
    'Các câu 2-4 ở bên dưới dùng chung hình.', 'Trả lời từ câu số 2 đến câu số 4.', 'Các câu từ số 2 đến số 4 dùng chung hình.', 'Cho các câu: 2, 3, 4 sau.',
  ].map((t) => after(t, [0, 1, 1, 1, 4])),
  ...['Sử dụng kết quả câu 2 để tính.', 'Dựa vào dữ kiện câu 2 để tính.', 'Tiếp theo câu 2, tính diện tích.'].map((t) => after(t, [0, 1, 2, 1, 4])),
  after('Trả lời câu 2 và câu 3 bên dưới.', [0, 1, 1, 1, 4]),
  after('Với dữ kiện ở câu 2, 3,36 lít khí thoát ra', [0, 1, 2, 1, 4]),
  after('Với dữ kiện ở câu 2, 4.48 lít khí thoát ra', [0, 1, 2, 1, 4]),
  after('Xét ở câu 2 - 4x + 1 = 0', [0, 1, 2, 1, 4]),
  // Danh sách số phải được nhận đủ, không đổi một nửa
  ...['Trả lời câu 2 và 3 ở trên.', 'Sử dụng kết quả câu 2 và 3 ta được', 'Trả lời các câu 2, 3 theo đoạn văn', 'Dùng cho câu 2 và 3 (SGK).',
    'Trả lời câu 2 và 3\nBiết a = 1', 'Từ câu 2 đến hết câu 4.', 'Từ câu 2 cho đến câu 4.',
  ].map((t) => after(t, [0, 1, 1, 1, 4])),
  // Con số đứng sau tham chiếu nhưng không phải số câu
  after('Với dữ kiện ở câu 2, 3.36 lít khí thoát ra', [0, 1, 2, 1, 4]),
  after('Với dữ kiện ở câu 2 và 3.5 lít khí', [0, 1, 2, 1, 4]),
  after('Với hình ở Câu 2, 3 điểm M, N, P', [0, 1, 2, 1, 4]),
  after('Với hình ở Câu 2, 3 đường thẳng song song', [0, 1, 2, 1, 4]),
  none('Đề gồm các câu 2 điểm và các câu 1 điểm.'),
  none('Đề gồm các câu 2 phương án lựa chọn.'),
  none('Trong các câu 1,5 điểm có hình.'),
  none('Câu 2) Tính đạo hàm của hàm số.'),
  none('Xem trong câu ３ và câu ٣ nhé.'),
  // Đánh số theo từng phần, phần đầu ngắn: "Câu 4" là câu trả lời ngắn thứ 4 ngay phía trước
  { name: 'per-part', qs: [...fill(3), ...fill(4, sa), sa('Dùng kết quả ở Câu 4.')], expected: [0, 1, 2, 3, 4, 5, 6, 6] },
  // Đánh số liên tục: câu ngay trước theo số toàn đề
  { name: 'continuous', qs: [...fill(3), ...fill(2, sa), sa('Dùng kết quả ở Câu 5.')], expected: [0, 1, 2, 3, 4, 4] },
];
