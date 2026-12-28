import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
export const MAX_BRIEF_CHARS = 60_000;
/** Reads a brief from Markdown, text, PDF or DOCX. Detects the type from content, not the file name. */
export async function readBrief(file: Uint8Array, name = ''): Promise<string> {
  const head = Buffer.from(file.subarray(0, 5)).toString('latin1');
  let text: string;
  if (head.startsWith('%PDF-')) text = (await extractText(await getDocumentProxy(new Uint8Array(file)), { mergePages: true })).text;
  else if (head.startsWith('PK\u0003\u0004')) {
    try { text = (await mammoth.extractRawText({ buffer: Buffer.from(file) })).value; } catch { throw new Error('That file is not a Word document this can read. Use .docx, .pdf, .md or .txt.'); }
  } else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(file); } catch { throw new Error(`${name || 'That file'} is not a supported type. Use .docx, .pdf, .md or .txt.`); }
    if (text.includes('\0')) throw new Error(`${name || 'That file'} is not a supported type. Use .docx, .pdf, .md or .txt.`);
  }
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('No text was found in that file. A scanned PDF needs text recognition first.');
  if (text.length > MAX_BRIEF_CHARS) throw new Error(`The brief is ${text.length.toLocaleString('en-US')} characters. The limit is ${MAX_BRIEF_CHARS.toLocaleString('en-US')}.`);
  return text;
}
