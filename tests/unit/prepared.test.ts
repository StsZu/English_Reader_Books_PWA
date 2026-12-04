// Prepared book (specs/013-prepared-book, D0): package checks, sentence at a time, import, word matching.
// Synthetic data only, in the language of the build (tests/languages/<lang>/fixtures.ts → preparedText).
import { createHash } from 'node:crypto'
import { File as NodeFile } from 'node:buffer'
import { beforeEach, describe, expect, it } from 'vitest'
import { displayable, type Book, type Chapter } from '../../src/core/model/book.ts'
import {
  buildSyncIndex, editionHash, PACKAGE_FORMAT, PACKAGE_VERSION, sentenceAt, validatePackage, type ReaderPackage,
} from '../../src/core/prepared/package.ts'
import { importPrepared } from '../../src/core/prepared/import.ts'
import {
  closeAudioDB, deleteAudio, listTracks, loadAudioPosition, loadSync, putTracksInOrder, removeOrphanAudio, saveSync, trackFile,
} from '../../src/core/audiobook/store.ts'
import { DB_NAME } from '../../src/core/storage/db.ts'
import { openDB } from 'idb'
import { TranslationStore } from '../../src/core/ai/translation.ts'
import { books, deleteBook, loadBook, removeOrphanTranslations, resetAll } from '../../src/core/storage/library.ts'
import { Sha256, sha256File } from '../../src/core/util/sha256.ts'
import { alignWords, normalizeWords } from '../../src/core/prepared/align.ts'
import { settingsPrefix, sourceLanguage } from '../../src/core/language.ts'
import { preparedText } from '../fixtures/language.ts'
import { importBook } from '../../src/core/import/importer.ts'
import { makeFormattedEPUB } from '../fixtures/zip-writer.ts'

const chapters: Chapter[] = [{
  title: preparedText.heading,
  paragraphs: [
    { kind: 'heading', sentences: [preparedText.heading] },
    { kind: 'text', sentences: [...preparedText.sentences] },
  ],
}]

const audio = new Uint8Array([1, 2, 3, 4, 5])
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const file = (name: string, bytes: Uint8Array | string, type = 'audio/mpeg') => new NodeFile([bytes], name, { type }) as unknown as File

async function makePackage(): Promise<ReaderPackage> {
  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    packageId: 'test',
    edition: await editionHash(chapters),
    language: sourceLanguage,
    translationLanguage: 'uk',
    book: { title: 'Test', author: 'Author', format: 'txt', chapters },
    translations: { '0-0': ['Один'], '0-1': ['Кіт сидів.', 'Миша бігла.'] },
    tracks: [{ id: 'a', name: '01.mp3', size: audio.length, sha256: sha(audio) }],
    sync: { '0-0': [null], '0-1': [['a', 2, 4], ['a', 4.2, 6]] },
  }
}

describe('validatePackage', () => {
  it('accepts a complete package', async () => {
    expect(await validatePackage(await makePackage())).toEqual([])
  })

  it('rejects a book prepared for the other app and a translation into another language', async () => {
    const own: string = sourceLanguage
    const other = own === 'en' ? 'pl' : 'en'
    const foreign = { ...await makePackage(), language: other }
    expect((await validatePackage(foreign))[0]).toMatch(new RegExp(`для мови «${other}».*«${sourceLanguage}»`))
    const english = { ...await makePackage(), translationLanguage: 'en' }
    expect(await validatePackage(english)).toEqual(['Переклад у файлі не українською («en»).'])
  })

  it('rejects another file', async () => {
    expect(await validatePackage({ format: 'reader-backup' })).toEqual(['Це не файл підготовленої книжки.'])
  })

  it('rejects time made for another edition of the text', async () => {
    const pkg = await makePackage()
    pkg.book.chapters = [{ ...chapters[0], paragraphs: [chapters[0].paragraphs[0], { kind: 'text', sentences: [preparedText.sentences.join(' ')] }] }]
    pkg.translations['0-1'] = ['Кіт сидів. Миша бігла.']
    pkg.sync['0-1'] = [['a', 2, 6]]
    expect(await validatePackage(pkg)).toEqual(['Текст не збігається з редакцією, для якої зроблено переклад і час.'])
  })

  it('edition depends on text and sentence boundaries only', async () => {
    const copy = JSON.parse(JSON.stringify(chapters)) as Chapter[]
    expect(await editionHash(copy)).toBe(await editionHash(chapters))
    copy[0].paragraphs[1].sentences = [preparedText.sentences.join(' ')]
    expect(await editionHash(copy)).not.toBe(await editionHash(chapters))
  })

  it('reports a missing or uneven translation and broken time', async () => {
    const pkg = await makePackage()
    delete pkg.translations['0-0']
    pkg.translations['0-1'] = ['Кіт сидів.']
    pkg.sync['0-1'] = [['b', 2, 4], ['a', 6, 5]]
    expect(await validatePackage(pkg)).toEqual([
      'Немає перекладу для абзаців: 1.',
      'Переклад не відповідає реченням в абзацах: 1.',
      'Час речень пошкоджено в абзацах: 1.',
    ])
  })

  // specs/016-polenuk-audit (A-02, A-09): optional fields are checked when present; every refusal names its field.
  const withMarks = async (marks: unknown) => {
    const pkg = await makePackage()
    pkg.book.chapters = [{ ...chapters[0], paragraphs: [chapters[0].paragraphs[0], { ...chapters[0].paragraphs[1], marks: marks as never }] }]
    return pkg
  }
  const withContents = async (contents: unknown) => {
    const pkg = await makePackage()
    pkg.book = { ...pkg.book, contents: contents as never }
    return pkg
  }
  const badMarks = ['Курсив і жирний записано неправильно в абзацах: 1 (поле marks).']
  const badContents = ['Зміст книжки записано неправильно (поле contents).']

  it('accepts valid italic and bold, the book\'s own contents, a source and fields it does not know', async () => {
    const last = preparedText.sentences[1].length
    const pkg = await withMarks([{ sentence: 0, start: 0, end: 3, style: 'italic' }, { sentence: 1, start: last - 1, end: last, style: 'bold' }])
    pkg.book.contents = [{ title: 'Part', level: 0, chapter: 0, paragraph: 0 }, { title: 'Deeper', level: 1, chapter: 0, paragraph: 1 }]
    Object.assign(pkg, { source: { title: 'Source' }, quiz: [{ question: '?' }], dictionary: { cat: 'кіт' } })
    expect(await validatePackage(pkg)).toEqual([])
  })

  it('refuses italic and bold that are not a list of ranges inside the sentences', async () => {
    const length = preparedText.sentences[0].length
    for (const marks of [
      'italic', {}, [null], ['italic'],
      [{ sentence: 2, start: 0, end: 1, style: 'italic' }], [{ sentence: -1, start: 0, end: 1, style: 'italic' }],
      [{ sentence: 0.5, start: 0, end: 1, style: 'italic' }], [{ start: 0, end: 1, style: 'italic' }],
      [{ sentence: 0, start: -1, end: 1, style: 'italic' }], [{ sentence: 0, start: 2, end: 2, style: 'italic' }],
      [{ sentence: 0, start: 3, end: 2, style: 'italic' }], [{ sentence: 0, start: 0, end: length + 1, style: 'italic' }],
      [{ sentence: 0, start: 0, end: 1.5, style: 'italic' }], [{ sentence: 0, start: '0', end: 1, style: 'italic' }],
      [{ sentence: 0, start: 0, end: 1, style: 'em' }], [{ sentence: 0, start: 0, end: 1 }],
    ]) {
      expect(await validatePackage(await withMarks(marks)), JSON.stringify(marks)).toEqual(badMarks)
    }
    expect(await validatePackage(await withMarks([{ sentence: 0, start: 0, end: length, style: 'bold' }]))).toEqual([])
    expect(await validatePackage(await withMarks([]))).toEqual([])
  })

  it('refuses contents that are not a list of titles pointing at paragraphs of the book', async () => {
    for (const contents of [
      'x', {}, [null], ['Part'],
      [{ title: '', level: 0, chapter: 0, paragraph: 0 }], [{ level: 0, chapter: 0, paragraph: 0 }],
      [{ title: 'Part', level: -1, chapter: 0, paragraph: 0 }], [{ title: 'Part', level: 0.5, chapter: 0, paragraph: 0 }],
      [{ title: 'Part', chapter: 0, paragraph: 0 }],
      [{ title: 'Nowhere', level: 0, chapter: 7, paragraph: 0 }], [{ title: 'Nowhere', level: 0, chapter: 0, paragraph: 2 }],
      [{ title: 'Part', level: 0, chapter: -1, paragraph: 0 }], [{ title: 'Part', level: 0, chapter: 0 }],
    ]) {
      expect(await validatePackage(await withContents(contents)), JSON.stringify(contents)).toEqual(badContents)
    }
    expect(await validatePackage(await withContents([]))).toEqual([])
  })

  it('refuses a chapter without paragraphs', async () => {
    const pkg = await makePackage()
    pkg.book.chapters = [...chapters, { title: 'Empty', paragraphs: [] }]
    expect(await validatePackage(pkg)).toEqual(['Розділ 2 не має жодного абзацу.'])
  })

  it('accepts what the app itself makes of an EPUB with italic, bold and contents', async () => {
    const book = await importBook(makeFormattedEPUB(), 'epub', 'f')
    expect(book.contents?.length).toBeGreaterThan(0)
    expect(book.chapters.some((c) => c.paragraphs.some((p) => p.marks?.length))).toBe(true)
    const pkg: ReaderPackage = {
      ...await makePackage(), edition: await editionHash(book.chapters),
      book: { title: book.title, author: book.author, format: 'epub', chapters: book.chapters, contents: book.contents },
      translations: Object.fromEntries(book.chapters.flatMap((c, i) => c.paragraphs.map((p, j) => [`${i}-${j}`, p.sentences.map(() => 'Переклад.')]))),
      sync: {},
    }
    expect(await validatePackage(pkg)).toEqual([])
  })

  it('says what to do about a newer version and names the field of a book without a title, with a wrong author or format', async () => {
    expect(await validatePackage({ ...await makePackage(), version: 2 })).toEqual(['Файл книжки версії 2 створено новішою програмою; оновіть застосунок.'])
    expect(await validatePackage({ ...await makePackage(), version: 0 })).toEqual(['Версія файла 0 не підтримується.'])
    expect(await validatePackage({ ...await makePackage(), version: '2' })).toEqual(['Версія файла 2 не підтримується.'])
    const pkg = await makePackage()
    const book = (over: Record<string, unknown>) => ({ ...pkg, book: { ...pkg.book, ...over } })
    expect(await validatePackage(book({ title: undefined }))).toEqual(['У файлі книжки немає назви (поле book.title).'])
    expect(await validatePackage(book({ author: 7 }))).toEqual(['Автора книжки записано неправильно (поле book.author).'])
    expect(await validatePackage(book({ format: 'pdf' }))).toEqual(['Невідомий формат джерела книжки (поле book.format).'])
    expect(await validatePackage(book({ chapters: [] }))).toEqual(['Немає тексту книжки.'])
    expect(await validatePackage({ ...pkg, book: undefined })).toEqual(['Немає тексту книжки.'])
    expect(await validatePackage(book({ author: undefined }))).toEqual([])
  })
})

describe('displayable (specs/016-polenuk-audit, K-05)', () => {
  const book = (over: Partial<Book> = {}, marks?: unknown): Book => ({
    id: 'B', title: 'Test', author: '', format: 'txt', importedAt: '2026-12-04T00:00:00.000Z',
    chapters: [{ ...chapters[0], paragraphs: [chapters[0].paragraphs[0], { ...chapters[0].paragraphs[1], ...(marks === undefined ? {} : { marks: marks as never }) }] }],
    ...over,
  })

  it('returns a book with nothing wrong as it is', () => {
    const plain = book()
    expect(displayable(plain)).toBe(plain)
    const styled = book({ contents: [{ title: 'Part', level: 0, chapter: 0, paragraph: 1 }] }, [{ sentence: 0, start: 0, end: 3, style: 'italic' }])
    expect(displayable(styled)).toBe(styled)
  })

  it('leaves out italic and bold that are not a list, and single ranges written wrongly; the stored book is untouched', () => {
    const broken = book({}, 'italic')
    const copy = JSON.stringify(broken)
    expect(displayable(broken).chapters[0].paragraphs[1]).toEqual(chapters[0].paragraphs[1])
    expect(JSON.stringify(broken)).toBe(copy)
    const mixed = book({}, [{ sentence: 0, start: 0, end: 3, style: 'italic' }, { sentence: 9, start: 0, end: 3, style: 'italic' }, null])
    expect(displayable(mixed).chapters[0].paragraphs[1].marks).toEqual([{ sentence: 0, start: 0, end: 3, style: 'italic' }])
    expect(displayable(mixed).chapters[0].paragraphs[0]).toBe(mixed.chapters[0].paragraphs[0])
  })

  it('leaves out contents that are not a list and entries pointing nowhere', () => {
    expect('contents' in displayable(book({ contents: 'x' as never }))).toBe(false)
    const entries = [{ title: 'Part', level: 0, chapter: 0, paragraph: 1 }, { title: 'Nowhere', level: 0, chapter: 7, paragraph: 0 }]
    expect(displayable(book({ contents: entries })).contents).toEqual([entries[0]])
    expect('contents' in displayable(book({ contents: [entries[1]] }))).toBe(false)
  })
})

describe('sentenceAt', () => {
  const index = buildSyncIndex({ '0-0': [['x', 0, 1]], '0-1': [['x', 3, 5], ['x', 5.3, 8], null] })
  const at = (time: number) => {
    const ref = sentenceAt(index, 'x', time)
    return ref ? `${ref.paragraph.paragraph}:${ref.sentence}` : null
  }

  it('finds the sentence heard at the time', () => {
    expect(at(0)).toBe('0:0')
    expect(at(3)).toBe('1:0')
    expect(at(5.3)).toBe('1:1')
    expect(at(7.9)).toBe('1:1')
  })

  it('keeps the sentence in a short pause and highlights nothing in a long one', () => {
    expect(at(5.1)).toBe('1:0')
    expect(at(1.5)).toBe('0:0')
    expect(at(2.5)).toBeNull()
    expect(at(9.5)).toBeNull()
  })

  it('knows nothing about another track', () => {
    expect(sentenceAt(index, 'y', 3)).toBeNull()
  })
})

describe('importPrepared', () => {
  beforeEach(async () => {
    await resetAll()
  })

  const packageFile = async (pkg: ReaderPackage) => file('test.reader.json', JSON.stringify(pkg), 'application/json')

  it('adds the book with its translation, audio and time', async () => {
    const result = await importPrepared([await packageFile(await makePackage()), file('01.mp3', audio)])
    expect(result).toMatchObject({ sentences: 3, untimed: 1 })
    const id = result.summary.id
    expect(books.value.map((b) => b.id)).toEqual([id])
    expect((await loadBook(id))?.chapters).toEqual(chapters)
    expect(await new TranslationStore(id).translationForKey('0-1')).toEqual(['Кіт сидів.', 'Миша бігла.'])
    const tracks = await listTracks(id)
    expect(tracks.map((t) => t.name)).toEqual(['01.mp3'])
    // Time refers to the stored track, not to the id inside the package (M5).
    expect((await loadSync(id))?.['0-1']).toEqual([[tracks[0].id, 2, 4], [tracks[0].id, 4.2, 6]])
  })

  it('a package without an author gives a book with an empty one (specs/016-polenuk-audit, FR-02)', async () => {
    const pkg = await makePackage()
    delete pkg.book.author
    const result = await importPrepared([await packageFile(pkg), file('01.mp3', audio)])
    expect((await loadBook(result.summary.id))?.author).toBe('')
  })

  it('refuses italic, bold or contents written wrongly, before anything is stored (specs/016-polenuk-audit, A-02)', async () => {
    const marks = await makePackage()
    marks.book.chapters = [{ ...chapters[0], paragraphs: [chapters[0].paragraphs[0], { ...chapters[0].paragraphs[1], marks: 'italic' as never }] }]
    await expect(importPrepared([await packageFile(marks), file('01.mp3', audio)])).rejects.toThrow('Курсив і жирний записано неправильно в абзацах: 1 (поле marks).')
    const contents = await makePackage()
    contents.book.contents = [{ title: 'Nowhere', level: 0, chapter: 7, paragraph: 0 }]
    await expect(importPrepared([await packageFile(contents), file('01.mp3', audio)])).rejects.toThrow('Зміст книжки записано неправильно (поле contents).')
    expect(books.value).toEqual([])
  })

  it('refuses other audio and leaves the library as it was', async () => {
    const pkg = await packageFile(await makePackage())
    await expect(importPrepared([pkg])).rejects.toThrow('Виберіть разом з нею аудіофайли: 01.mp3.')
    await expect(importPrepared([pkg, file('01.mp3', new Uint8Array([9, 9, 9, 9, 9]))])).rejects.toThrow('Аудіофайли відрізняються')
    expect(books.value).toEqual([])
  })

  it('refuses an invalid package', async () => {
    const pkg = await makePackage()
    pkg.edition = '0'
    await expect(importPrepared([await packageFile(pkg), file('01.mp3', audio)])).rejects.toThrow('Текст не збігається з редакцією')
    expect(books.value).toEqual([])
  })
})

describe('sha256', () => {
  const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255)

  it('matches node:crypto at every padding boundary', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      expect(new Sha256().update(bytes(n)).hex()).toBe(sha(bytes(n)))
    }
  })

  it('gives the same hash when the file is read in uneven parts', async () => {
    const data = bytes(300_001)
    expect(await sha256File(file('a.mp3', data), 4099)).toBe(sha(data))
  })
})

describe('removeOrphanTranslations', () => {
  beforeEach(async () => {
    await resetAll()
  })

  it('removes translations of a book that never reached the library and keeps the rest', async () => {
    const { summary } = await importPrepared([
      file('test.reader.json', JSON.stringify(await makePackage()), 'application/json'), file('01.mp3', audio),
    ])
    await new TranslationStore('lost').saveForKey(['x'], '0-0')
    await removeOrphanTranslations(books.value.map((b) => b.id))
    expect(await new TranslationStore('lost').translationForKey('0-0')).toBeUndefined()
    expect(await new TranslationStore(summary.id).translationForKey('0-0')).toEqual(['Один'])
  })
})

describe('word matching (scripts/make-reader-book.ts)', () => {
  it('keeps letters of any script and drops case and punctuation', () => {
    expect(normalizeWords('„Żółw szedł — powoli!” Źrebię, Łódź.')).toEqual(['żółw', 'szedł', 'powoli', 'źrebię', 'łódź'])
    expect(normalizeWords('“Top-off!” she didn’t say.')).toEqual(['top', 'off', 'she', "didn't", 'say'])
  })

  it('matches every word of the sentences of the build language with the words heard', () => {
    const book = normalizeWords(preparedText.sentences.join(' '))
    const heard = normalizeWords(preparedText.heard)
    expect(book.length).toBeGreaterThan(0)
    expect(alignWords(book, heard)).toEqual(book.map((_, i) => [i, i]))
  })

  it('skips words that were not heard and words heard in addition', () => {
    const pairs = alignWords(['żółw', 'szedł', 'bardzo', 'powoli'], ['intro', 'żółw', 'szedł', 'powoli', 'koniec'])
    expect(pairs).toEqual([[0, 1], [1, 2], [3, 3]])
  })
})


describe('audio and sentence-time databases (specs/013-prepared-book, M5 as changed in S9)', () => {
  const audioDB = `${DB_NAME}-audio`
  const syncDB = `${DB_NAME}-sync`
  const track = { id: 'track-1', name: '01.mp3', size: audio.length, type: 'audio/mpeg', duration: 12.5 }

  const drop = (name: string) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })

  /** The audio database as the app wrote it before 013 (version 1), or as the 013 prototype left it (version 2). */
  async function writeOld(version: 1 | 2) {
    await closeAudioDB()
    await drop(audioDB)
    await drop(syncDB)
    const old = await openDB(audioDB, version, {
      upgrade(database) {
        for (const store of version === 1 ? ['tracks', 'files', 'positions'] : ['tracks', 'files', 'positions', 'sync']) {
          database.createObjectStore(store)
        }
      },
    })
    await old.put('tracks', [track], 'book-1')
    await old.put('files', file('01.mp3', audio), 'track-1')
    await old.put('positions', { track: 0, time: 7.25, rate: 0.9 }, 'book-1')
    if (version === 2) await old.put('sync', { '0-0': [['track-1', 1, 2]] }, 'book-1')
    old.close()
  }

  async function expectAudioKept() {
    expect(await listTracks('book-1')).toEqual([track])
    expect(new Uint8Array(await (await trackFile('track-1'))!.arrayBuffer())).toEqual(audio)
    expect(await loadAudioPosition('book-1')).toEqual({ track: 0, time: 7.25, rate: 0.9 })
  }

  async function versionOf(name: string): Promise<{ version: number; stores: string[] }> {
    const database = await openDB(name)
    const result = { version: database.version, stores: [...database.objectStoreNames].sort() }
    database.close()
    return result
  }

  it('use the names of the build language only', async () => {
    await writeOld(1)
    await saveSync('book-1', { '0-0': [['track-1', 1, 2]] })
    await closeAudioDB()
    const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.endsWith('-audio') || n?.endsWith('-sync'))
    const language: string = sourceLanguage
    const own = language === 'en' ? 'english-reader' : 'polish-reader'
    expect(names.sort()).toEqual([`${own}-audio`, `${own}-sync`])
  })

  it('keep the audio of version 1 and do not upgrade it; the time of sentences goes to a database of its own', async () => {
    await writeOld(1)
    await expectAudioKept()
    expect(await loadSync('book-1')).toBeNull()
    await saveSync('book-1', { '0-0': [['track-1', 1, 2]] })
    await closeAudioDB()
    expect(await versionOf(audioDB)).toEqual({ version: 1, stores: ['files', 'positions', 'tracks'] })
    expect(await versionOf(syncDB)).toEqual({ version: 1, stores: ['meta', 'sync'] })
    await expectAudioKept()
    expect(await loadSync('book-1')).toEqual({ '0-0': [['track-1', 1, 2]] })
  })

  it('after a rollback the app before 013 still opens the audio database (version 1) and finds the tracks', async () => {
    await writeOld(1)
    await saveSync('book-1', { '0-0': [['track-1', 1, 2]] })
    await putTracksInOrder('book-2', [file('02.mp3', audio)])
    await closeAudioDB()
    const old = await openDB(audioDB, 1)
    expect(old.version).toBe(1)
    expect(await old.get('tracks', 'book-1')).toEqual([track])
    expect((await old.get('tracks', 'book-2') as unknown[]).length).toBe(1)
    old.close()
  })

  it('open the version 2 left by the 013 prototype as it is and copy its sentence times once, without changing it', async () => {
    await writeOld(2)
    await expectAudioKept()
    expect(await loadSync('book-1')).toEqual({ '0-0': [['track-1', 1, 2]] })
    await closeAudioDB()
    expect(await versionOf(audioDB)).toEqual({ version: 2, stores: ['files', 'positions', 'sync', 'tracks'] })
    const legacy = await openDB(audioDB)
    expect(await legacy.get('sync', 'book-1')).toEqual({ '0-0': [['track-1', 1, 2]] })
    // A later change in the new database is not overwritten by the old copy on the next launch.
    legacy.close()
    await saveSync('book-1', { '0-0': [['track-1', 3, 4]] })
    await closeAudioDB()
    expect(await loadSync('book-1')).toEqual({ '0-0': [['track-1', 3, 4]] })
  })

  it('deleting the audio removes the sentence times, also from the 013 store, and they do not come back', async () => {
    await writeOld(2)
    expect(await loadSync('book-1')).not.toBeNull()
    await deleteAudio('book-1')
    expect(await listTracks('book-1')).toEqual([])
    expect(await loadSync('book-1')).toBeNull()
    await closeAudioDB()
    expect(await loadSync('book-1')).toBeNull()
    const legacy = await openDB(audioDB)
    expect(await legacy.get('sync', 'book-1')).toBeUndefined()
    legacy.close()
  })

  it('an import stopped before the book reached the library leaves nothing after the next start', async () => {
    await writeOld(1)
    await putTracksInOrder('lost', [file('lost.mp3', audio)])
    await saveSync('lost', { '0-0': [['x', 1, 2]] })
    await new TranslationStore('lost').saveForKey(['x'], '0-0')
    await closeAudioDB()
    await removeOrphanAudio(['book-1'])
    await removeOrphanTranslations(['book-1'])
    expect(await listTracks('lost')).toEqual([])
    expect(await loadSync('lost')).toBeNull()
    expect(await new TranslationStore('lost').translationForKey('0-0')).toBeUndefined()
    await expectAudioKept()
  })
})

describe('importing the same prepared book again', () => {
  beforeEach(async () => {
    await resetAll()
  })

  it('makes a second book; deleting one leaves the other with its audio, time and translation', async () => {
    const pkg = async () => file('test.reader.json', JSON.stringify(await makePackage()), 'application/json')
    const first = await importPrepared([await pkg(), file('01.mp3', audio)])
    const second = await importPrepared([await pkg(), file('01.mp3', audio)])
    expect(first.summary.id).not.toBe(second.summary.id)
    expect(books.value).toHaveLength(2)
    await deleteBook(first.summary.id)
    expect(books.value.map((b) => b.id)).toEqual([second.summary.id])
    const tracks = await listTracks(second.summary.id)
    expect(tracks).toHaveLength(1)
    expect((await loadSync(second.summary.id))?.['0-1']?.[0]?.[0]).toBe(tracks[0].id)
    expect(await new TranslationStore(second.summary.id).translationForKey('0-1')).toHaveLength(2)
    expect(await listTracks(first.summary.id)).toEqual([])
    expect(await loadSync(first.summary.id)).toBeNull()
  })
})

describe('the other app on the same origin (isolation of English Reader and Polish Reader)', () => {
  const language: string = sourceLanguage
  const other = language === 'en' ? { db: 'polish-reader', prefix: 'pr.' } : { db: 'english-reader', prefix: 'er.' }

  /** Everything in a database: version and every store with its keys and values. */
  async function snapshot(name: string) {
    const database = await openDB(name)
    const stores: Record<string, unknown> = {}
    for (const store of [...database.objectStoreNames].sort()) {
      const keys = await database.getAllKeys(store)
      stores[store] = await Promise.all(keys.map(async (key) => {
        const value = await database.get(store, key)
        return [key, value instanceof Blob ? `blob:${value.size}` : value]
      }))
    }
    const result = { version: database.version, stores }
    database.close()
    return result
  }

  it('import, delete, orphan cleanup and reset of this app leave the data of the other app as they were', async () => {
    expect(settingsPrefix).not.toBe(other.prefix)
    await closeAudioDB()
    const main = await openDB(other.db, 1, { upgrade(d) { d.createObjectStore('meta'); d.createObjectStore('translations') } })
    await main.put('meta', [{ id: 'other-book' }], 'library')
    await main.put('translations', ['інший'], 'other-book|0-0')
    main.close()
    const otherAudio = await openDB(`${other.db}-audio`, 1, {
      upgrade(d) { for (const store of ['tracks', 'files', 'positions']) d.createObjectStore(store) },
    })
    await otherAudio.put('tracks', [{ id: 'other-track', name: 'o.mp3', size: 3, type: 'audio/mpeg', duration: 1 }], 'other-book')
    await otherAudio.put('files', file('o.mp3', new Uint8Array([7, 7, 7])), 'other-track')
    await otherAudio.put('positions', { track: 0, time: 2 }, 'other-book')
    otherAudio.close()
    const otherSync = await openDB(`${other.db}-sync`, 1, { upgrade(d) { d.createObjectStore('sync'); d.createObjectStore('meta') } })
    await otherSync.put('sync', { '0-0': [['other-track', 0, 1]] }, 'other-book')
    otherSync.close()
    localStorage.setItem(`${other.prefix}fontSize`, '31')
    const before = [await snapshot(other.db), await snapshot(`${other.db}-audio`), await snapshot(`${other.db}-sync`)]

    await resetAll()
    const result = await importPrepared([file('test.reader.json', JSON.stringify(await makePackage()), 'application/json'), file('01.mp3', audio)])
    await deleteBook(result.summary.id)
    await importPrepared([file('test.reader.json', JSON.stringify(await makePackage()), 'application/json'), file('01.mp3', audio)])
    await closeAudioDB()
    await removeOrphanAudio([])
    await removeOrphanTranslations([])
    await resetAll()
    await closeAudioDB()

    expect([await snapshot(other.db), await snapshot(`${other.db}-audio`), await snapshot(`${other.db}-sync`)]).toEqual(before)
    expect(localStorage.getItem(`${other.prefix}fontSize`)).toBe('31')
  })
})
