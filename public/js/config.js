// Cấu hình Supabase cho frontend.
// Giá trị mặc định là stack local (npx supabase start). Khi triển khai, thay bằng URL và anon key
// của dự án Supabase. Anon key được phép công khai, vì an toàn dữ liệu dựa vào RLS trong database.
// KHÔNG đưa service_role key vào frontend.
export const SUPABASE_URL = 'http://127.0.0.1:54321';
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
