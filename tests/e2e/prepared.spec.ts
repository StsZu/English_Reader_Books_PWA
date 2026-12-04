// Prepared book (specs/013-prepared-book, D0): import `.reader.json` with its audio, the heard sentence is highlighted.
// Synthetic text in the language of the build and a silent WAV (tests/fixtures/e2e/prepared-book.ts)
// (no third-party books or recordings).
import { expect, test, type Page } from '@playwright/test'
import { databaseName, sourceLanguage } from '../../src/core/language.ts'
import { demoBook, preparedText } from '../fixtures/language.ts'
import { packageFiles, polenuk, secondChapter } from '../fixtures/e2e/prepared-book.ts'
import { zipArchive } from '../fixtures/zip-writer.ts'

const sentence = (page: Page, paragraph: number, s: number) => page.locator(`[data-p="${paragraph}"] .s[data-s="${s}"]`)

test('підготовлена книжка: імпорт з аудіо, підсвічування речення, яке звучить, і його переклад без дотику', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles())
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await expect(page.getByTestId('audioBar')).toBeVisible()
  await expect(page.locator('.s.active')).toHaveCount(0)
  await expect(page.getByTestId('parallelTranslationHint')).toBeVisible()
  // The text of the build language is on screen (Polish letters in Polish Reader).
  await expect(sentence(page, 0, 0)).toContainText(preparedText.sentences[0].replace(/[.!?]$/, ''))

  // Forward to 5 s: the first sentence and its translation from the package (requests to OpenAI are aborted here).
  await page.getByTestId('audioForward').click()
  await page.getByTestId('audioPlay').click()
  await expect(sentence(page, 0, 0)).toHaveClass(/active/, { timeout: 5_000 })
  await expect(page.getByTestId('translation-0-0-0')).toHaveText('Перше речення.')
  await page.getByTestId('audioPause').click()

  // Paused, seeking moves the highlight and the translation with the audio.
  for (let i = 0; i < 2; i++) await page.getByTestId('audioForward').click()
  await expect(sentence(page, 0, 1)).toHaveClass(/active/)
  await expect(page.getByTestId('translation-0-0-1')).toHaveText('Друге речення.')

  // A tapped sentence stays until the next one is heard.
  await sentence(page, 0, 0).locator('.w').first().click()
  await expect(page.getByTestId('translation-0-0-0')).toHaveText('Перше речення.')
  for (let i = 0; i < 2; i++) await page.getByTestId('audioForward').click()
  await expect(sentence(page, 1, 0)).toHaveClass(/active/)
  await expect(page.getByTestId('translation-0-1-0')).toHaveText('Третє речення.')
  await expect(page.locator('.s.active')).toHaveCount(1)
})

test('підготовлена книжка без аудіофайла не імпортується', async ({ page }) => {
  await page.goto('./?reset')
  const [pkg] = await packageFiles()
  await page.getByTestId('importPreparedInput').setInputFiles([pkg])
  await expect(page.getByText(/Виберіть разом з нею аудіофайли: synthetic\.wav/)).toBeVisible()
})

/** Keys of every store of the app's three databases: what an import refused before writing must leave as it was. */
const keys = (page: Page) => page.evaluate(async (name) => {
  const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
  const out: Record<string, string[]> = {}
  for (const db of [name, `${name}-audio`, `${name}-sync`]) {
    const d = await ask(indexedDB.open(db))
    for (const store of [...d.objectStoreNames]) out[`${db}/${store}`] = (await ask(d.transaction(store).objectStore(store).getAllKeys())).map(String)
    d.close()
  }
  return out
}, databaseName)

test('вибір підготовленої книжки без фільтра (R034): будь-який файл можна вибрати; чужий або пошкоджений — відмова без запису; .polenuk імпортується', async ({ page }) => {
  await page.goto('./?reset')
  await expect(page.locator('[data-testid^="book-"]').first()).toBeVisible()
  const prepared = page.getByTestId('importPreparedInput')
  expect(await prepared.getAttribute('accept')).toBeNull()                 // iPad Safari greyed .polenuk in a mixed list
  expect(await prepared.getAttribute('multiple')).not.toBeNull()          // .reader.json with its audio stays possible
  expect(await page.getByTestId('importInput').getAttribute('accept'))    // the ordinary import is as it was
    .toBe('.epub,.txt,.text,.md,.markdown,application/epub+zip,text/plain,text/markdown')
  const before = await keys(page)
  const refused = async (file: { name: string; mimeType: string; buffer: Buffer }, message: RegExp) => {
    await prepared.setInputFiles([file])
    await expect(page.getByTestId('importError')).toContainText(message)
    await page.getByTestId('importErrorOK').click()
    expect(await keys(page)).toEqual(before)
  }
  const bytes = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 37) % 256))
  await refused({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: bytes(500) }, /виберіть файл книжки \.polenuk \(або \.zip\) чи файл \.reader\.json/)
  await refused({ name: 'book.epub', mimeType: 'application/epub+zip', buffer: bytes(500) }, /виберіть файл книжки \.polenuk/)
  await refused({ name: 'broken.polenuk', mimeType: '', buffer: bytes(2000) }, /Книжку не імпортовано/)
  await refused({ name: 'other.zip', mimeType: 'application/zip', buffer: Buffer.from(zipArchive([['a.txt', 'text', true]])) }, /Книжку не імпортовано/)

  await prepared.setInputFiles([await polenuk()])
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await page.goto('./')
  await expect(page.getByTestId(`book-${preparedText.title}`)).toBeVisible()
})

/** Version and stores of a database of this origin, opened without a version (does not upgrade it). */
const inspect = (page: Page, name: string) => page.evaluate((n) => new Promise<{ version: number; stores: string[] }>((resolve, reject) => {
  const request = indexedDB.open(n)
  request.onsuccess = () => {
    const db = request.result
    resolve({ version: db.version, stores: [...db.objectStoreNames].sort() })
    db.close()
  }
  request.onerror = () => reject(request.error)
}), name)

test('підготовлена книжка: аудіобаза лишається версії 1, час речень — в окремій базі', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles())
  await expect(page.getByTestId('audioBar')).toBeVisible()
  expect(await inspect(page, `${databaseName}-audio`)).toEqual({ version: 1, stores: ['files', 'positions', 'tracks'] })
  expect(await inspect(page, `${databaseName}-sync`)).toEqual({ version: 1, stores: ['meta', 'sync'] })
})

test('аудіобаза версії 2 з прототипу 013 відкривається як є: доріжки на місці, час речень скопійовано', async ({ page, context }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await expect(page.locator('[data-testid^="book-"]').first()).toBeVisible()
  const bookID = await page.evaluate((n) => new Promise<string>((resolve, reject) => {
    const request = indexedDB.open(n)
    request.onsuccess = () => {
      const keys = request.result.transaction('books').objectStore('books').getAllKeys()
      keys.onsuccess = () => { resolve(String(keys.result[0])); request.result.close() }
      keys.onerror = () => reject(keys.error)
    }
  }), databaseName)
  await page.close()

  // Without the app on the page: what the 013 prototype left — the audio database at version 2 with its `sync` store.
  const setup = await context.newPage()
  await setup.goto('./manifest.webmanifest')
  await setup.evaluate(({ name, bookID }) => new Promise<void>((resolve, reject) => {
    const sync = indexedDB.deleteDatabase(`${name}-sync`)
    sync.onsuccess = () => {
      const request = indexedDB.open(`${name}-audio`, 2)
      request.onupgradeneeded = () => {
        for (const store of ['tracks', 'files', 'positions', 'sync']) {
          if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store)
        }
      }
      request.onsuccess = () => {
        const tx = request.result.transaction(['tracks', 'positions', 'sync'], 'readwrite')
        tx.objectStore('tracks').put([{ id: 't-old', name: 'old.mp3', size: 3, type: 'audio/mpeg', duration: 9 }], bookID)
        tx.objectStore('positions').put({ track: 0, time: 4.5 }, bookID)
        tx.objectStore('sync').put({ '0-0': [['t-old', 1, 2]] }, bookID)
        tx.oncomplete = () => { request.result.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
      request.onerror = () => reject(request.error)
    }
    sync.onerror = () => reject(sync.error)
  }), { name: databaseName, bookID })
  await setup.close()

  const app = await context.newPage()
  await app.route('https://api.openai.com/**', (route) => route.abort())
  await app.goto('./')
  await app.getByTestId(`book-${demoBook.title}`).click()
  await expect(app.getByTestId('readerScroll')).toBeVisible()
  await expect(app.getByTestId('audioBar')).toBeVisible()
  expect(await inspect(app, `${databaseName}-audio`)).toEqual({ version: 2, stores: ['files', 'positions', 'sync', 'tracks'] })
  expect(await inspect(app, `${databaseName}-sync`)).toEqual({ version: 1, stores: ['meta', 'sync'] })
  const copied = await app.evaluate(({ name, bookID }) => new Promise<unknown>((resolve) => {
    const request = indexedDB.open(`${name}-sync`)
    request.onsuccess = () => {
      const get = request.result.transaction('sync').objectStore('sync').get(bookID)
      get.onsuccess = () => { resolve(get.result); request.result.close() }
    }
  }), { name: databaseName, bookID })
  expect(copied).toEqual({ '0-0': [['t-old', 1, 2]] })
})


test('один файл .polenuk: та сама книжка з аудіо, підсвічуванням і перекладом', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles([await polenuk()])
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await expect(page.getByTestId('audioBar')).toBeVisible()
  await page.getByTestId('audioForward').click()
  await page.getByTestId('audioPlay').click()
  await expect(sentence(page, 0, 0)).toHaveClass(/active/, { timeout: 5_000 })
  await expect(page.getByTestId('translation-0-0-0')).toHaveText('Перше речення.')
})

test('один файл .polenuk іншої мови не імпортується, бібліотека та сама', async ({ page }) => {
  await page.goto('./?reset')
  // The demo book is added at start: count only after it is there, or the count races the start.
  await expect(page.getByText(demoBook.title).first()).toBeVisible()
  const before = await page.locator('[data-testid^="book-"]').count()
  expect(before).toBeGreaterThan(0)
  const other = String(sourceLanguage) === 'en' ? 'pl' : 'en'
  await page.getByTestId('importPreparedInput').setInputFiles([await polenuk(other)])
  await expect(page.getByText(/Книжку не імпортовано.*підготовлено для мови/)).toBeVisible()
  await expect(page.locator('[data-testid^="book-"]')).toHaveCount(before)
})


test('повторний імпорт — окрема копія «(2)»; джерело в аркуші «Аудіокнига» як дані пакета, адреса без посилання й без запитів', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (r) => { if (!r.url().startsWith(new URL(page.url() || 'http://localhost').origin)) requests.push(r.url()) })
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await expect(page.getByText(demoBook.title).first()).toBeVisible()
  const source = { title: 'Lesson', url: 'https://example.org/lesson?id=1', author: 'Author',
    contentRights: { basis: 'licence', licence: 'CC BY 4.0', confirmed: true }, acquisition: { method: 'author-download', confirmed: true } }
  const file = await polenuk(undefined, source)
  await page.getByTestId('importPreparedInput').setInputFiles([file])
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await page.getByTestId('audioTrackButton').click()
  const box = page.getByTestId('audioSource')
  await expect(box).toContainText('за даними пакета, застосунок їх не перевіряв')
  await expect(box).toContainText('ліцензія (CC BY 4.0) — так зазначив виробник пакета')
  await expect(page.getByTestId('audioSourceUrl')).toHaveText('https://example.org/lesson?id=1')
  await expect(box.locator('a')).toHaveCount(0)
  await page.getByTestId('audioSourceUrl').click()
  await page.getByTestId('audioSheetDone').click()
  await page.getByTestId('backButton').click()
  await page.getByTestId('importPreparedInput').setInputFiles([file])
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await page.getByTestId('backButton').click()
  await expect(page.getByTestId(`book-${preparedText.title}`)).toBeVisible()
  await expect(page.getByTestId(`book-${preparedText.title} (2)`)).toBeVisible()
  expect(requests.filter((u) => u.includes('example.org'))).toEqual([])
})

test('аудіо на паузі не перетягує екран до свого речення після переходу через «Зміст» і пошук (аудит 2026-11-20)', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles({ long: true }))
  await expect(page.getByTestId('audioBar')).toBeVisible()
  await page.getByTestId('audioForward').click()
  await page.getByTestId('audioPlay').click()
  await expect(sentence(page, 0, 0)).toHaveClass(/active/, { timeout: 5_000 })
  await page.getByTestId('audioPause').click()

  // To the second chapter and back to the end of the first one, where the heard sentence is far above.
  await page.getByTestId('contentsButton').click()
  await page.getByTestId('chapter-1').click()
  await expect(page.locator('.navbar-title')).toContainText('Two')
  await page.getByTestId('contentsButton').click()
  await page.getByTestId('bookSearch').fill('Marker')
  await page.getByTestId('searchResult-0').click()
  await expect(page.locator('.navbar-title')).toContainText(preparedText.heading)
  const marker = page.locator('[data-p="41"]')
  await expect(marker).toBeInViewport()
  await page.waitForTimeout(1_000)
  await expect(marker).toBeInViewport()
  await expect(sentence(page, 0, 0)).not.toBeInViewport()

  // Playing again, the reader follows the audio.
  await page.getByTestId('audioPlay').click()
  await expect(sentence(page, 0, 0)).toBeInViewport({ timeout: 5_000 })
})

test('аудіо переходить у наступний розділ: розділ перемикається, почуте речення підсвічене, його переклад видно (016, A-01)', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles({ twoChapters: true }))
  await expect(page.getByTestId('audioBar')).toBeVisible()
  await page.getByTestId('audioForward').click()
  await page.getByTestId('audioPlay').click()
  await expect(sentence(page, 0, 0)).toHaveClass(/active/, { timeout: 5_000 })
  await page.getByTestId('audioPause').click()

  // To the last sentence of the first chapter (20–23 s) and on by itself: the second chapter is heard from 24 s.
  for (let i = 0; i < 3; i++) await page.getByTestId('audioForward').click()
  await expect(sentence(page, 1, 0)).toHaveClass(/active/)
  await page.getByTestId('audioPlay').click()
  await expect(page.locator('.navbar-title')).toContainText(secondChapter.title, { timeout: 10_000 })
  await expect(sentence(page, 0, 0)).toHaveClass(/active/)
  await expect(page.getByTestId('translation-1-0-0')).toHaveText(secondChapter.translation)
  await page.getByTestId('audioPause').click()

  // Paused, seeking back and forward over the chapter boundary shows the translation as well.
  for (let i = 0; i < 2; i++) await page.getByTestId('audioBack').click()
  await expect(page.locator('.navbar-title')).toContainText(preparedText.heading)
  await expect(page.getByTestId('translation-0-0-1')).toHaveText('Друге речення.')
  for (let i = 0; i < 2; i++) await page.getByTestId('audioForward').click()
  await expect(page.locator('.navbar-title')).toContainText(secondChapter.title)
  await expect(page.getByTestId('translation-1-0-0')).toHaveText(secondChapter.translation)

  // A chapter chosen in the contents hides the translation, as before.
  await page.getByTestId('contentsButton').click()
  await page.getByTestId('chapter-0').click()
  await expect(page.locator('.navbar-title')).toContainText(preparedText.heading)
  await expect(page.getByTestId('translation-1-0-0')).toHaveCount(0)
  await expect(page.locator('.s.active')).toHaveCount(0)
})


/** Rewrites the stored record of the book in place, as a book stored before its optional fields were checked on import. */
const patchStoredBook = (page: Page, title: string, change: 'optional' | 'sentence') => page.evaluate(async ([name, title, change]) => {
  const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
  const d = await ask(indexedDB.open(name))
  const store = d.transaction('books', 'readwrite').objectStore('books')
  for (const key of await ask(store.getAllKeys())) {
    const book = await ask(store.get(key))
    if (book.title !== title) continue
    if (change === 'optional') {
      book.chapters[0].paragraphs[0].marks = 'italic'
      book.chapters[0].paragraphs[1].marks = [{ sentence: 5, start: 0, end: 2, style: 'italic' }, { sentence: 0, start: 0, end: 5, style: 'bold' }]
      book.contents = [{ title: 'Nowhere', level: 0, chapter: 7, paragraph: 0 }, { title: 'Real part', level: 0, chapter: 1, paragraph: 0 }]
    } else {
      book.chapters[0].paragraphs[0].sentences = 7
    }
    await ask(store.put(book, key))
  }
  d.close()
}, [databaseName, title, change] as const)

const storedBook = (page: Page, title: string) => page.evaluate(async ([name, title]) => {
  const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
  const d = await ask(indexedDB.open(name))
  const all = await ask(d.transaction('books').objectStore('books').getAll())
  d.close()
  return all.find((b) => b.title === title)
}, [databaseName, title] as const)

test('збережена книжка з неправильно записаними курсивом і змістом відкривається без них; запис у базі не змінюється (016, A-02, V-32)', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.route('https://api.openai.com/**', (route) => route.abort())
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles({ twoChapters: true }))
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await page.getByTestId('backButton').click()
  await patchStoredBook(page, preparedText.title, 'optional')
  await page.goto('./')

  await page.getByTestId(`book-${preparedText.title}`).click()
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await expect(sentence(page, 0, 0)).toContainText(preparedText.sentences[0].replace(/[.!?]$/, ''))
  // The one valid range is shown, the wrong ones are not.
  await expect(page.locator('[data-p="1"] .w.strong')).not.toHaveCount(0)
  await expect(page.locator('[data-p="0"] .w.em, [data-p="1"] .w.em')).toHaveCount(0)
  // The one valid entry of the contents works, the entry pointing nowhere is not offered.
  await page.getByTestId('contentsButton').click()
  await expect(page.getByTestId('contents-0')).toHaveText('Real part')
  await expect(page.getByTestId('contents-1')).toHaveCount(0)
  await page.getByTestId('contents-0').click()
  await expect(page.locator('.navbar-title')).toContainText(secondChapter.title)

  const stored = await storedBook(page, preparedText.title)
  expect(stored.chapters[0].paragraphs[0].marks).toBe('italic')
  expect(stored.contents).toHaveLength(2)
  expect(errors).toEqual([])
})

test('помилка показу книжки: екран «Не вдалося відкрити книжку» з виходом у бібліотеку, не порожня сторінка (016, V-32)', async ({ page }) => {
  await page.goto('./?reset')
  await page.getByTestId('importPreparedInput').setInputFiles(await packageFiles())
  await expect(page.getByTestId('readerScroll')).toBeVisible()
  await page.getByTestId('backButton').click()
  await patchStoredBook(page, preparedText.title, 'sentence')
  await page.goto('./')

  await page.getByTestId(`book-${preparedText.title}`).click()
  const failure = page.getByTestId('readerFailure')
  await expect(failure).toBeVisible()
  await expect(failure).toContainText('Не вдалося відкрити книжку')
  await expect(failure).toContainText('Книжку не вдалося показати.')
  await expect(failure).toContainText('Дані не видалено.')
  await page.getByTestId('readerFailureRetry').click()
  await expect(failure).toBeVisible()
  await page.getByTestId('readerFailureLibrary').click()
  await expect(page.getByRole('heading', { name: 'Мої книжки' })).toBeVisible()
  await expect(page.getByTestId(`book-${preparedText.title}`)).toBeVisible()
})
