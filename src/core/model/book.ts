// Port of EnglishReader/Model/Book.swift. Field names match the Swift JSON encoding.

export type BookFormat = 'epub' | 'txt' | 'md'

export const formatLabel = (format: BookFormat): string => format.toUpperCase()

export type ParagraphKind = 'heading' | 'text'

export type TextStyle = 'italic' | 'bold'

/** Italic or bold text inside one sentence: [start, end) offsets of the sentence text (specs/011-epub-formatting, E2). */
export interface TextMark {
  sentence: number
  start: number
  end: number
  style: TextStyle
}

export interface Paragraph {
  kind: ParagraphKind
  sentences: string[]
  /** Missing when the paragraph has no italic or bold text, and in books imported before 2026-10-28. */
  marks?: TextMark[]
}

/** An entry of the book's own table of contents, pointing at a paragraph (specs/011-epub-formatting, E1). */
export interface ContentsEntry {
  title: string
  /** 0 for the top level. */
  level: number
  chapter: number
  paragraph: number
}

export interface Chapter {
  title: string
  paragraphs: Paragraph[]
}

export interface Book {
  id: string
  title: string
  author: string
  format: BookFormat
  /** ISO 8601 date. */
  importedAt: string
  chapters: Chapter[]
  /** The EPUB table of contents; missing for TXT and MD, EPUB without one and books imported before 2026-10-28. */
  contents?: ContentsEntry[]
  /** What a prepared-book package says about its source (specs/015-reader-book-container, R025); not checked by the app. */
  source?: BookSource
}

export interface BookSource {
  title?: string
  url?: string
  author?: string
  contentRights?: { basis: 'own' | 'licence' | 'permission'; licence?: string; attribution?: string; confirmed: boolean }
  acquisition?: { method: 'user-file' | 'author-download' | 'platform-permitted' | 'permission'; detail?: string; confirmed: boolean }
}

export interface BookSummary {
  id: string
  title: string
  author: string
  format: BookFormat
  importedAt: string
  /** When the book was last opened in the reader; missing in older indexes (specs/010-library, F1). */
  openedAt?: string
  chapterCount: number
  sentenceCount: number
}

/** Address of one paragraph inside a book. */
export interface ParagraphRef {
  chapter: number
  paragraph: number
}

/** Address of one sentence inside a book. */
export interface SentenceRef {
  paragraph: ParagraphRef
  sentence: number
}

/** Importer output before sentence segmentation. */
export interface RawBlock {
  kind: ParagraphKind
  text: string
  /** Italic and bold ranges of `text`. */
  marks?: { start: number; end: number; style: TextStyle }[]
}

export interface RawChapter {
  title: string
  blocks: RawBlock[]
  /** EPUB: the file of the chapter and the block that follows each element id in it, for the table of contents. */
  source?: string
  anchors?: Record<string, number>
}

/** A table of contents entry before it is resolved to a paragraph: the file and the element id in it. */
export interface RawContentsEntry {
  title: string
  level: number
  source: string
  anchor: string
}

export interface RawBook {
  title: string
  author: string
  chapters: RawChapter[]
  contents?: RawContentsEntry[]
}

export const paragraphText = (paragraph: Paragraph): string => paragraph.sentences.join(' ')

export const paragraphKey = (ref: ParagraphRef): string => `${ref.chapter}-${ref.paragraph}`

export const compareRefs = (a: ParagraphRef, b: ParagraphRef): number =>
  a.chapter - b.chapter || a.paragraph - b.paragraph

export const sameParagraph = (a: ParagraphRef | null | undefined, b: ParagraphRef | null | undefined): boolean =>
  !!a && !!b && a.chapter === b.chapter && a.paragraph === b.paragraph

export const sameSentence = (a: SentenceRef | null | undefined, b: SentenceRef | null | undefined): boolean =>
  !!a && !!b && sameParagraph(a.paragraph, b.paragraph) && a.sentence === b.sentence

const isIndex = (value: unknown, count: number): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < count

/** Italic or bold as it must be written: a range inside one of the paragraph's sentences (specs/016-polenuk-audit, FR-03). */
export function isTextMark(mark: unknown, sentences: string[]): mark is TextMark {
  const m = mark as Partial<TextMark> | null
  return !!m && typeof m === 'object' && isIndex(m.sentence, sentences.length)
    && Number.isInteger(m.start) && Number.isInteger(m.end) && m.start! >= 0 && m.start! < m.end! && m.end! <= sentences[m.sentence].length
    && (m.style === 'italic' || m.style === 'bold')
}

/** An entry of the book's own contents as it must be written: a title pointing at a paragraph that exists (FR-03). */
export function isContentsEntry(entry: unknown, chapters: Chapter[]): entry is ContentsEntry {
  const e = entry as Partial<ContentsEntry> | null
  return !!e && typeof e === 'object' && typeof e.title === 'string' && e.title !== '' && Number.isInteger(e.level) && e.level! >= 0
    && isIndex(e.chapter, chapters.length) && isIndex(e.paragraph, chapters[e.chapter].paragraphs.length)
}

/**
 * The book as the reader shows it (specs/016-polenuk-audit, K-05): italic, bold and contents written wrongly are left
 * out, so a book stored before they were checked on import still opens. The stored record is not changed; a book with
 * nothing to leave out is returned as it is.
 */
export function displayable(book: Book): Book {
  let changed = false
  const chapters = book.chapters.map((chapter) => {
    let touched = false
    const paragraphs = chapter.paragraphs.map((paragraph) => {
      if (paragraph.marks === undefined) return paragraph
      const all: unknown[] = Array.isArray(paragraph.marks) ? paragraph.marks : []
      const marks = all.filter((mark): mark is TextMark => isTextMark(mark, paragraph.sentences))
      if (Array.isArray(paragraph.marks) && marks.length === all.length) return paragraph
      touched = true
      const next: Paragraph = { ...paragraph }
      if (marks.length) next.marks = marks
      else delete next.marks
      return next
    })
    if (!touched) return chapter
    changed = true
    return { ...chapter, paragraphs }
  })
  let contents = book.contents
  if (contents !== undefined) {
    const all: unknown[] = Array.isArray(contents) ? contents : []
    const kept = all.filter((entry): entry is ContentsEntry => isContentsEntry(entry, book.chapters))
    if (!Array.isArray(contents) || kept.length !== all.length) {
      changed = true
      contents = kept.length ? kept : undefined
    }
  }
  if (!changed) return book
  const next: Book = { ...book, chapters }
  if (contents) next.contents = contents
  else delete next.contents
  return next
}

export function summarize(book: Book): BookSummary {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    format: book.format,
    importedAt: book.importedAt,
    chapterCount: book.chapters.length,
    sentenceCount: book.chapters.reduce((sum, c) => sum + c.paragraphs.reduce((s, p) => s + p.sentences.length, 0), 0),
  }
}

export function sentenceText(book: Book, ref: SentenceRef): string {
  return book.chapters[ref.paragraph.chapter].paragraphs[ref.paragraph.paragraph].sentences[ref.sentence]
}
