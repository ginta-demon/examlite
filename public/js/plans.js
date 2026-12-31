// Nội dung các gói, dùng chung cho trang giới thiệu và hộp "Gói & giá".
// Hạn mức thật được kiểm tra ở server (migration); các con số ở đây chỉ để hiển thị.
import { PRO_PRICE_TEXT, CONTACT_URL, CONTACT_PHONE, CONTACT_EMAIL, SHARED_AI_ENABLED } from './config.js';
import { escapeHtml } from './ui-helpers.js';
import { MAX_VARIANTS } from './print-variants.js';

export const FREE_EXAM_LIMIT = 20;
// Số mã đề mỗi lần in của gói miễn phí (chỉ chặn trên giao diện)
export const FREE_VARIANTS = 2;
const FREE_AI_LIMIT = 30;
const PRO_AI_LIMIT = 300;

export function freeFeatures() {
  return [
    `Tối đa ${FREE_EXAM_LIMIT} đề thi (dùng thử không giới hạn 7 ngày đầu)`,
    'Lớp học, giao đề, chấm tự động trên máy chủ',
    `Trộn đề, in hoặc tải Word tối đa ${FREE_VARIANTS} mã đề kèm đáp án`,
    'Mật khẩu vào thi, giới hạn rời trang, gia hạn cho từng học sinh',
    'Phổ điểm, xếp hạng, tỉ lệ đúng từng câu, xuất Excel',
    'Học sinh làm lại câu sai',
    'Ngân hàng câu hỏi cá nhân',
    ...(SHARED_AI_ENABLED ? [`AI dùng chung ${FREE_AI_LIMIT} lượt/tháng, hoặc dùng khóa Gemini riêng`] : ['Import bằng AI với khóa Gemini của riêng bạn']),
  ];
}

export function proFeatures() {
  return [
    'Không giới hạn số đề thi',
    'Phân tích câu hỏi: độ khó, độ phân biệt, phương án gây nhầm',
    'Thống kê sửa sai: câu nào học sinh đã sửa được',
    `Trộn đề, in hoặc tải Word tới ${MAX_VARIANTS} mã đề mỗi lần`,
    ...(SHARED_AI_ENABLED ? [`AI dùng chung ${PRO_AI_LIMIT} lượt/tháng`] : []),
    'Mọi tính năng của gói miễn phí',
  ];
}

export function proPriceHtml() {
  return PRO_PRICE_TEXT ? '<p style="margin:0 0 0.5rem; font-weight:700;">' + escapeHtml(PRO_PRICE_TEXT) + '</p>' : '';
}

// Nút và thông tin liên hệ mua gói. Nút chỉ nhận liên kết https, mailto, tel.
export function contactHtml(cssClass = 'btn btn-primary') {
  const link = (href, text) => '<a href="' + escapeHtml(href) + '">' + escapeHtml(text) + '</a>';
  const details = [
    CONTACT_PHONE ? 'Điện thoại/Zalo: ' + link('tel:' + CONTACT_PHONE, CONTACT_PHONE) : '',
    CONTACT_EMAIL ? 'Email: ' + link('mailto:' + CONTACT_EMAIL, CONTACT_EMAIL) : '',
  ].filter(Boolean).join('<br>');
  const button = /^(https:|mailto:|tel:)/i.test(CONTACT_URL)
    ? '<a class="' + cssClass + '" href="' + escapeHtml(CONTACT_URL) + '" target="_blank" rel="noopener">Liên hệ mua gói Pro</a>'
    : '';
  if (!button && !details) return '<p class="muted" style="margin:0; font-size:0.85rem;">Liên hệ quản trị viên hệ thống để nhận mã kích hoạt.</p>';
  return '<div style="display:grid; gap:0.5rem; justify-items:start;">' + button +
    '<p class="muted" style="margin:0; font-size:0.85rem; overflow-wrap:anywhere;">' + (details ? details + '<br>' : '') +
    'Sau khi thanh toán, bạn nhận mã kích hoạt gói Pro.</p></div>';
}
