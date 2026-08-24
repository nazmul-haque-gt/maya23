/**
 * pdf-processor.js - Extracts text from an uploaded vocabulary PDF, page by
 * page, using pdf.js, and stores it into VocabStore (IndexedDB). This runs
 * ONCE per PDF (at import time) so that during actual voice teaching
 * sessions the app just reads already-extracted text instantly instead of
 * re-parsing a 60MB / 1000-page PDF every time.
 */

const PdfProcessor = {
  _libLoaded: false,

  async _ensureLib() {
    if (this._libLoaded && window.pdfjsLib) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('Failed to load PDF engine. Check your internet connection.'));
      document.head.appendChild(script);
    });
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    this._libLoaded = true;
  },

  /**
   * Import a PDF File object: extract text from every page and persist it.
   * @param {File} file
   * @param {(progress: {page:number, totalPages:number, percent:number}) => void} onProgress
   * @returns {Promise<{id:string, title:string, totalPages:number, wordCount:number}>}
   */
  async importPdf(file, onProgress) {
    await this._ensureLib();

    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = window.pdfjsLib.getDocument({ data: arrayBuffer });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;

    const bookId = 'book-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const title = file.name.replace(/\.pdf$/i, '');

    let approxWordCount = 0;
    const BATCH_SIZE = 25;
    let batch = [];

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const text = content.items.map(item => item.str).join(' ').replace(/\s+/g, ' ').trim();

      approxWordCount += text.length ? text.split(/\s+/).length : 0;
      batch.push({ pageNumber: pageNum, text });

      if (batch.length >= BATCH_SIZE || pageNum === totalPages) {
        await window.vocabStore.savePagesBatch(bookId, batch);
        batch = [];
      }

      if (onProgress) {
        onProgress({
          page: pageNum,
          totalPages,
          percent: Math.round((pageNum / totalPages) * 100)
        });
      }

      // Yield to the UI thread periodically so the app stays responsive
      if (pageNum % 10 === 0) {
        await new Promise(r => setTimeout(r, 0));
      }
    }

    await window.vocabStore.addBook({
      id: bookId,
      title,
      totalPages,
      wordCount: approxWordCount
    });

    return { id: bookId, title, totalPages, wordCount: approxWordCount };
  }
};

window.PdfProcessor = PdfProcessor;
