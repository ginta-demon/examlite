// Cấu hình thư viện vendor. Tách khỏi index.html để CSP không cần cho phép script nội tuyến.
if (window.pdfjsLib) {
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs-3.11.174/pdf.worker.min.js';
}
