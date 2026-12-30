// Trang giới thiệu (mặc định khi mở trang gốc).
import { escapeHtml } from './ui-helpers.js';
import { freeFeatures, proFeatures, proPriceHtml, contactHtml } from './plans.js';

const FEATURES = [
  ['📥 Nhập đề từ Word, PDF', 'Chuyển công thức Word sang LaTeX, giữ bảng số liệu và hình. Có bước kiểm tra trước khi lưu.'],
  ['✅ Chấm tự động trên máy chủ', 'Trắc nghiệm, Đúng/Sai 4 ý theo thang của Bộ GD&ĐT, trả lời ngắn. Tự luận chấm tay.'],
  ['🔀 Trộn đề, in nhiều mã đề', 'Đảo câu trong từng phần và đảo đáp án, in kèm bảng đáp án. Áp dụng cho cả thi trực tuyến.'],
  ['📊 Phổ điểm và xếp hạng', 'Xem theo lớp, biết câu nào sai nhiều, xuất Excel.'],
  ['🔁 Sửa sai sau khi nộp', 'Khi đề cho xem lời giải, học sinh làm lại câu sai và chọn lý do sai. Gói Pro cho giáo viên thấy câu nào các em đã sửa được.'],
  ['🔗 Giao bài bằng link', 'Học sinh không cần tạo tài khoản: mở link, nhập họ tên và làm bài trên điện thoại.'],
  ['📚 Ngân hàng câu hỏi', 'Lưu câu hay và dùng lại cho đề sau.'],
  ['👤 Tài khoản học sinh', 'Không bắt buộc. Tạo bằng tên đăng nhập và mật khẩu để xem lại bài trên máy khác.'],
];

const SHOTS = [
  ['img/shot-taking.jpg', 'Học sinh làm bài trên điện thoại'],
  ['img/shot-redo.jpg', 'Làm lại câu sai sau khi nộp'],
  ['img/shot-analysis.jpg', 'Giáo viên xem câu cả lớp làm yếu (gói Pro)'],
];

const list = (items) => '<ul style="margin:0 0 0.75rem; padding-left:1.1rem; display:grid; gap:0.3rem;">' +
  items.map((t) => '<li>' + escapeHtml(t) + '</li>').join('') + '</ul>';

export function renderLanding(container) {
  container.innerHTML = '<div class="stack">' +
    '<section class="card landing-hero">' +
      '<h1>Từ file đề Word/PDF đến bài thi trực tuyến chấm sẵn</h1>' +
      '<p class="muted" style="max-width:640px; margin:0 auto 1.2rem;">ExamLite dành cho giáo viên Toán: nhập đề, giao cho lớp, xem điểm. Dùng thử đầy đủ 7 ngày, không cần thẻ.</p>' +
      '<div class="row" style="gap:0.6rem; justify-content:center; flex-wrap:wrap;">' +
        '<a class="btn btn-primary" href="#admin">Tôi là giáo viên — bắt đầu miễn phí</a>' +
        '<a class="btn btn-outline" href="#student">Tôi là học sinh — vào làm bài</a>' +
      '</div>' +
    '</section>' +
    '<section class="landing-grid">' + FEATURES.map(([title, text]) =>
      '<div class="card"><h3>' + escapeHtml(title) + '</h3><p class="muted" style="margin:0;">' + escapeHtml(text) + '</p></div>').join('') +
    '</section>' +
    '<section class="stack"><h2 style="margin:0; text-align:center;">Xem thử</h2>' +
      '<div class="landing-shots">' + SHOTS.map(([src, caption]) =>
        '<figure><img src="' + src + '" alt="' + escapeHtml(caption) + '" width="780" height="1440" loading="lazy">' +
        '<figcaption class="muted">' + escapeHtml(caption) + '</figcaption></figure>').join('') +
      '</div>' +
    '</section>' +
    '<section class="stack" id="pricing"><h2 style="margin:0; text-align:center;">Bảng giá</h2>' +
      '<div class="landing-grid">' +
        '<div class="card"><h3>Miễn phí</h3>' + list(freeFeatures()) + '<a class="btn btn-outline" href="#admin">Đăng ký</a></div>' +
        '<div class="card" style="border:2px solid #2563eb;"><h3>Pro</h3>' + proPriceHtml() + list(proFeatures()) + contactHtml() + '</div>' +
      '</div>' +
    '</section>' +
  '</div>';
}
