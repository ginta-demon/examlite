// Ảnh bài làm: dữ liệu dấu chấm và cách vẽ. Không phụ thuộc DOM để kiểm thử được bằng Node.
// Toạ độ lưu theo 0..1000 của bề rộng và bề cao ảnh nên không đổi khi ảnh hiển thị to nhỏ.
export const MAX_MARKS = 200;
export const MAX_POINTS = 600;

export function fitSize(width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
}

function coord(value) {
  const n = Number(value);
  return value !== null && value !== '' && Number.isFinite(n) ? Math.min(1000, Math.max(0, Math.round(n))) : null;
}

// Dữ liệu từ database được lọc lại trước khi vẽ: chỉ còn loại nét đã biết và toạ độ là số
export function cleanMarks(marks) {
  const out = [];
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (out.length >= MAX_MARKS) break;
    if (mark?.t === 'pen' && Array.isArray(mark.p)) {
      const points = [];
      for (const point of mark.p) {
        if (points.length >= MAX_POINTS) break;
        const x = coord(point?.[0]);
        const y = coord(point?.[1]);
        if (x !== null && y !== null) points.push([x, y]);
      }
      if (points.length) out.push({ t: 'pen', p: points });
    } else if (mark?.t === 'ok' || mark?.t === 'no') {
      const x = coord(mark.x);
      const y = coord(mark.y);
      if (x !== null && y !== null) out.push({ t: mark.t, x, y });
    }
  }
  return out;
}

// ratio = cao / rộng của ảnh, để dấu ✓ ✗ không bị méo
export function marksSvg(marks, ratio) {
  const r = Number(ratio) > 0 && Number.isFinite(Number(ratio)) ? Number(ratio) : 1;
  const line = (points) => '<polyline points="' + points.map(([x, y]) => x + ',' + Math.round(y)).join(' ') + '"/>';
  const shapes = cleanMarks(marks).map((mark) => {
    if (mark.t === 'pen') {
      const points = mark.p.map(([x, y]) => [x, y * r]);
      return line(points.length === 1 ? [points[0], points[0]] : points);
    }
    const x = mark.x;
    const y = mark.y * r;
    return mark.t === 'ok'
      ? line([[x - 22, y], [x - 6, y + 18], [x + 24, y - 22]])
      : line([[x - 18, y - 18], [x + 18, y + 18]]) + line([[x + 18, y - 18], [x - 18, y + 18]]);
  }).join('');
  return '<svg class="photo-marks" viewBox="0 0 1000 ' + Math.round(1000 * r) + '" preserveAspectRatio="none" aria-hidden="true">' +
    shapes + '</svg>';
}
