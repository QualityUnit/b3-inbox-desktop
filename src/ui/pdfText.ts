import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
GlobalWorkerOptions.workerSrc = worker
export async function pdfText(data: ArrayBuffer) {
  const task = getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
  })
  try {
    const pdf = await task.promise
    if (pdf.numPages > 60) throw Error('Select up to 60 PDF pages.')
    let text = ''
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      text +=
        content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
          .join('') + '\n'
      if (text.length > 24000) throw Error('Use a shorter PDF excerpt.')
    }
    return text
  } finally {
    await task.destroy()
  }
}
