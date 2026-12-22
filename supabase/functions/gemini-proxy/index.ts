// Proxy Gemini dùng chung cho giáo viên không có khóa API riêng.
// - Khóa GEMINI_API_KEY lấy từ secret của Supabase (supabase secrets set), không bao giờ trả về trình duyệt.
// - Chỉ giáo viên đăng nhập mới được gọi: ai_consume() (RPC, security definer) kiểm tra vai trò và trừ lượt.
// - Chỉ chuyển tiếp yêu cầu generateContent tới một model Gemini; không cho gọi API khác.

const MODEL_RE = /^gemini-[a-z0-9.\-]+$/i;
const MAX_BODY_CHARS = 25 * 1024 * 1024;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function errorResponse(status: number, message: string): Response {
  // Cùng hình dạng với lỗi của Gemini ({ error: { message } }) để frontend hiển thị được nguyên văn.
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return errorResponse(405, 'Phương thức không được hỗ trợ.');

  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return errorResponse(401, 'Cần đăng nhập giáo viên để dùng AI dùng chung.');

  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return errorResponse(413, 'Yêu cầu quá lớn.');

  let payload: { model?: unknown; body?: unknown };
  try {
    payload = JSON.parse(raw);
  } catch {
    return errorResponse(400, 'Yêu cầu không hợp lệ.');
  }
  const model = typeof payload.model === 'string' ? payload.model : '';
  const body = payload.body as { contents?: unknown } | undefined;
  if (!MODEL_RE.test(model)) return errorResponse(400, 'Model Gemini không hợp lệ.');
  if (!body || typeof body !== 'object' || !Array.isArray(body.contents)) {
    return errorResponse(400, 'Nội dung yêu cầu Gemini không hợp lệ.');
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const geminiKey = Deno.env.get('GEMINI_API_KEY') || '';
  if (!supabaseUrl || !anonKey) return errorResponse(500, 'Máy chủ chưa cấu hình Supabase.');
  if (!geminiKey) return errorResponse(503, 'AI dùng chung chưa được bật. Hãy nhập Gemini API Key riêng.');

  // 1) Trừ lượt bằng token của chính giáo viên (RPC kiểm tra vai trò và hạn mức)
  const consume = await fetch(supabaseUrl + '/rest/v1/rpc/ai_consume', {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!consume.ok) {
    const err = (await consume.json().catch(() => ({}))) as { message?: string };
    const msg = String(err.message || '');
    if (msg.includes('ai_quota_reached')) {
      return errorResponse(403, 'Đã hết lượt AI dùng chung trong tháng này. Hãy nhập Gemini API Key riêng trong phần cấu hình, hoặc liên hệ để nâng cấp gói.');
    }
    if (msg.includes('not_teacher')) return errorResponse(403, 'Chỉ tài khoản giáo viên mới dùng được AI dùng chung.');
    return errorResponse(401, 'Phiên đăng nhập không hợp lệ. Hãy đăng nhập lại.');
  }

  // 2) Chuyển tiếp tới Gemini; khóa nằm trong header, không nằm trong URL
  const base = Deno.env.get('GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com';
  const upstream = await fetch(base + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
    body: JSON.stringify(body),
  });
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { ...CORS, 'Content-Type': upstream.headers.get('content-type') || 'application/json' },
  });
});
