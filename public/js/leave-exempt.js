// Mở máy ảnh để chụp bài làm cũng làm trang bị ẩn. Lần ẩn trang đó được miễn đếm "rời trang",
// nhưng có giới hạn để không thành đường mở ứng dụng khác.
export const PICK_MAX_MS = 3 * 60 * 1000; // mỗi lần
export const PICK_TOTAL_MS = 10 * 60 * 1000; // cộng dồn trong một lượt làm

export const canPickExempt = (usedMs) => usedMs < PICK_TOTAL_MS;

// Kết thúc một lần ẩn trang được miễn: có phải tính là rời trang không, và đã dùng bao nhiêu thời gian miễn
export function settlePick(hiddenMs, usedMs) {
  const ms = Math.max(0, hiddenMs);
  return { counted: ms > PICK_MAX_MS || usedMs + ms > PICK_TOTAL_MS, usedMs: usedMs + Math.min(ms, PICK_MAX_MS) };
}
