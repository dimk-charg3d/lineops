/**
 * Преобразование первой страницы PDF в Data URL (JPEG) через PDF.js
 * Загружается динамически только при загрузке .pdf файла в конструкторе полигонов.
 */
export async function renderPdfFirstPageToDataUrl(file: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  try {
    // @ts-ignore
    const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs');
    if (workerModule) {
      pdfjs.GlobalWorkerOptions.workerSrc = (workerModule.default || workerModule) as unknown as string;
    }
  } catch {
    // Fallback: без отдельного worker
  }

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer), isEvalSupported: false });
  const pdf = await loadingTask.promise;
  const page = await pdf.getPage(1);

  const unscaledViewport = page.getViewport({ scale: 1.0 });
  const targetWidth = Math.max(1600, Math.min(3200, unscaledViewport.width * 2));
  const scale = targetWidth / unscaledViewport.width;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is not available');

  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL('image/jpeg', 0.88);
}
