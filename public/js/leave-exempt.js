// Mở máy ảnh để chụp bài làm cũng làm trang bị ẩn. Lần ẩn trang đó được miễn đếm "rời trang",
// nhưng có giới hạn để không thành đường mở ứng dụng khác.
export const PICK_MAX_MS = 3 * 60 * 1000; // mỗi lần
export const PICK_TOTAL_MS = 10 * 60 * 1000; // cộng dồn trong một lượt làm

export const canPickExempt = (usedMs) => usedMs < PICK_TOTAL_MS;

// Lời nhắc trước khi mở máy ảnh ở đề giới hạn rời trang; rỗng khi còn đủ thời gian cho một lần
export function pickWarning(usedMs) {
  const left = PICK_TOTAL_MS - usedMs;
  if (left >= PICK_MAX_MS) return '';
  if (left <= 0) return 'Bạn đã dùng hết thời gian mở máy ảnh. Mở máy ảnh bây giờ sẽ tính là một lần rời trang.';
  const minutes = Math.floor(left / 60000);
  return 'Thời gian mở máy ảnh còn ' + (minutes ? minutes + ' phút' : 'chưa đầy 1 phút') + '. Quá thời gian này sẽ tính là rời trang.';
}

// Kết thúc một lần ẩn trang được miễn: có phải tính là rời trang không, và đã dùng bao nhiêu thời gian miễn
export function settlePick(hiddenMs, usedMs) {
  const ms = Math.max(0, hiddenMs);
  return { counted: ms > PICK_MAX_MS || usedMs + ms > PICK_TOTAL_MS, usedMs: usedMs + Math.min(ms, PICK_MAX_MS) };
}
