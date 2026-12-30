// Giữ tạm trên máy những đáp án chưa gửi được lên server (mất mạng, trình duyệt tải lại trang).
// Module thuần: mọi lỗi bộ nhớ (chế độ riêng tư, đầy bộ nhớ) đều được bỏ qua, việc lưu lên server không phụ thuộc vào đây.
const key = (attemptId) => 'examlite_unsent_' + attemptId;

export function keepUnsent(attemptId, answers, storage = globalThis.localStorage) {
  try {
    storage.setItem(key(attemptId), JSON.stringify(answers));
  } catch {}
}

export function readUnsent(attemptId, storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage.getItem(key(attemptId)));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

export function dropUnsent(attemptId, storage = globalThis.localStorage) {
  try {
    storage.removeItem(key(attemptId));
  } catch {}
}
