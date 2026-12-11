import { test, expect, _electron as electron } from '@playwright/test';
import electronPath from 'electron';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepare } from './prepare.mjs';

/** Только наблюдение через настоящий preload: команды пользователя выполняются кнопками UI. */
async function jobs(page) {
  const response = await page.evaluate(() => globalThis.desktopApi.listJobs());
  expect(response.kind).toBe('result');
  return response.data;
}
async function history(page) {
  const response = await page.evaluate(() => globalThis.desktopApi.history());
  expect(response.kind).toBe('result');
  return response.data;
}

test('Ссылка → предпросмотр → загрузка → пауза → продолжение → файл и история после перезапуска', async () => {
  const testInfo = test.info();
  const fixture = await prepare();
  let app;
  let page;
  const diagnostics = [];
  const env = { ...process.env, ...fixture.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MUSIC_DOWNLOADER_SMOKE_DIR;
  async function launch() {
    app = await electron.launch({
      executablePath: electronPath,
      args: [path.join(fixture.directory, 'bootstrap.mjs')],
      env,
      timeout: 15_000,
    });
    app
      .process()
      .stdout?.on('data', (bytes) => diagnostics.push(bytes.toString()));
    app
      .process()
      .stderr?.on('data', (bytes) => diagnostics.push(bytes.toString()));
    page = await app.firstWindow();
    page.on('pageerror', (error) => diagnostics.push(error.stack));
    page.on('console', (message) =>
      diagnostics.push(message.type() + ': ' + message.text()),
    );
    await expect(page.getByLabel('Ссылка на музыку')).toBeVisible();
    if (process.env.MUSIC_FINAL_DIAGNOSTICS)
      await page.evaluate(() => console.info('журнал renderer подключён'));
  }
  try {
    await launch();
    // версия локальная, клиентское окно Linux не имеет служебного меню.
    const installed = await app.evaluate(({ app, BrowserWindow }) => ({
      version: app.getVersion(),
      dev: !app.isPackaged,
      menuVisible: BrowserWindow.getAllWindows()[0].isMenuBarVisible(),
    }));
    expect(
      await page.evaluate(() => globalThis.desktopApi.appInfo()),
    ).toMatchObject({
      kind: 'result',
      data: { version: installed.version, dev: installed.dev },
    });
    if (process.platform !== 'darwin')
      expect(installed.menuVisible).toBe(false);
    await expect.poll(async () => (await jobs(page)).length).toBe(0);
    // REQ-058: реальный preload сохраняет настройки, вкладки только формируют команду.
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await expect(
      page.getByLabel('Открывать папку после завершения загрузки'),
    ).toHaveCount(0);
    const concurrency = page.getByRole('spinbutton', {
      name: 'Параллельных загрузок',
    });
    await concurrency.fill('8');
    await page.getByRole('tab', { name: 'О программе', exact: true }).click();
    await expect(
      page.getByText(
        `Версия: ${installed.version}${installed.dev ? ' (dev)' : ''}`,
      ),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'Файлы', exact: true }).click();
    for (const label of [
      'Скачивать обложки альбомов',
      'Сохранять метаданные (ID3/FLAC tags)',
      'Создавать плейлисты .m3u8',
    ])
      await page.getByLabel(label, { exact: true }).uncheck();
    // Тема подтверждается host асинхронно и доступна только в sidebar.
    const themeSwitch = page.getByLabel('Тёмная тема', { exact: true });
    await themeSwitch.click();
    await expect(themeSwitch).toBeChecked();
    await expect(themeSwitch).toBeEnabled();
    await page.screenshot({
      path: testInfo.outputPath('settings-files-dark.png'),
    });
    await page
      .getByRole('button', { name: 'Сохранить настройки', exact: true })
      .click();
    await expect(page.getByText(/Настройки сохранены/)).toBeVisible();
    const configured = await page.evaluate(() =>
      globalThis.desktopApi.getSettings(),
    );
    expect(configured.kind).toBe('result');
    expect(configured.data).toMatchObject({
      writeTags: false,
      saveCoverFile: false,
      writeM3u8: false,
      theme: 'dark',
      concurrency: 8,
    });
    await page.getByRole('button', { name: 'Главная', exact: true }).click();
    await page.getByLabel('Ссылка на музыку').fill('mock://track/e2e-track');
    await page
      .getByRole('button', { name: 'Анализировать', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Проверочный сигнал', exact: true }),
    ).toBeVisible();
    // Предпросмотр не начинает загрузку; только явное действие создаёт job.
    expect(await jobs(page)).toEqual([]);
    await page
      .getByRole('button', { name: 'Качество: Лучшее доступное', exact: true })
      .click();
    await page
      .getByLabel('MP3 / MP3 · 192 кбит/с · 1 / 1 трек', { exact: true })
      .check();
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    await expect(
      page.getByRole('button', {
        name: 'Качество: Лучшее доступное',
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Качество: Лучшее доступное', exact: true })
      .click();
    await page
      .getByLabel('MP3 / MP3 · 192 кбит/с · 1 / 1 трек', { exact: true })
      .check();
    await page.getByRole('button', { name: 'Применить', exact: true }).click();
    await expect(
      page.getByRole('button', {
        name: 'Качество: MP3 / MP3 · 192 кбит/с',
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Выбрать папку', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Добавить в загрузки', exact: true })
      .click();
    const article = page.getByRole('article');
    await expect(article).toHaveCount(1);
    await expect
      .poll(async () => (await jobs(page))[0]?.tracks[0]?.status)
      .toBe('downloading');
    const jobId = (await jobs(page))[0].jobId;
    await article
      .getByRole('button', { name: 'Приостановить', exact: true })
      .click();
    await page.getByRole('tab', { name: 'Очередь (1)', exact: true }).click();
    await expect(
      article.getByText('Приостановлено', { exact: true }),
    ).toBeVisible();
    await expect.poll(async () => (await jobs(page))[0]?.status).toBe('paused');
    await article
      .getByRole('button', { name: 'Продолжить', exact: true })
      .click();
    await expect
      .poll(async () => (await jobs(page))[0]?.status)
      .toBe('completed');
    await page
      .getByRole('tab', { name: 'Завершённые (1)', exact: true })
      .click();
    await expect(
      article.getByText('Завершено', { exact: true }).first(),
    ).toBeVisible();
    const [completed] = await jobs(page);
    expect(completed.jobId).toBe(jobId);
    expect(completed.tracks).toHaveLength(1);
    expect(completed.tracks[0].status).toBe('completed');
    const output = completed.tracks[0].resultPath;
    const relative = path.relative(fixture.env.MUSIC_E2E_OUTPUT, output);
    expect(relative).not.toMatch(/^\.\./);
    expect(path.isAbsolute(relative)).toBe(false);
    expect(relative).not.toBe('');
    const bytes = (await stat(output)).size;
    expect(bytes).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'История', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'История загрузок', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText('Проверочный сигнал', { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        (jobId) => globalThis.desktopApi.jobFolderAvailability({ jobId }),
        jobId,
      ),
    ).toMatchObject({ kind: 'result', data: { available: true } });
    const entries = await history(page);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      jobId,
      title: 'Проверочный сигнал',
      count: 1,
    });
    await app.close();
    app = undefined;
    // Файл SQLite и новый utilityProcess доказывают persistence без импорта внутренних stores из apps.
    const sqlite = await readFile(
      path.join(fixture.env.MUSIC_E2E_STATE, 'state.sqlite3'),
    );
    expect(sqlite.subarray(0, 16).toString()).toBe('SQLite format 3\0');
    await launch();
    const restoredSettings = await page.evaluate(() =>
      globalThis.desktopApi.getSettings(),
    );
    expect(restoredSettings.kind).toBe('result');
    expect(restoredSettings.data).toMatchObject({
      writeTags: false,
      saveCoverFile: false,
      writeM3u8: false,
      theme: 'dark',
      concurrency: 8,
    });
    await expect(page.getByLabel('Тёмная тема', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'История', exact: true }).click();
    await expect(
      page.getByText('Проверочный сигнал', { exact: true }),
    ).toBeVisible();
    const restored = await history(page);
    expect(restored).toEqual(entries);
    expect((await jobs(page))[0]).toMatchObject({ jobId, status: 'completed' });
    expect((await stat(output)).size).toBe(bytes);
    // Смена текущих настроек не переписывает снимок истории; replay идёт через ту же команду UI.
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByRole('tab', { name: 'Файлы', exact: true }).click();
    for (const label of [
      'Скачивать обложки альбомов',
      'Сохранять метаданные (ID3/FLAC tags)',
      'Создавать плейлисты .m3u8',
    ])
      await page.getByLabel(label, { exact: true }).check();
    await page
      .getByRole('button', { name: 'Сохранить настройки', exact: true })
      .click();
    await expect(page.getByText(/Настройки сохранены/)).toBeVisible();
    await page.getByRole('button', { name: 'История', exact: true }).click();
    await page
      .getByRole('button', { name: 'Скачать снова', exact: true })
      .click();
    await expect.poll(async () => (await jobs(page)).length).toBe(2);
    await expect
      .poll(async () =>
        (await jobs(page)).every((job) => job.status === 'completed'),
      )
      .toBe(true);
    expect((await stat(output)).size).toBe(bytes);
    const resultPath = testInfo.outputPath('result.json');
    await writeFile(
      resultPath,
      JSON.stringify(
        {
          platform: process.platform,
          stateDir: fixture.env.MUSIC_E2E_STATE,
          outputPath: output,
          fixtureDirectory: fixture.directory,
          jobId,
          status: 'completed',
          output: relative,
          bytes,
          historyAfterRestart: restored,
          restoredSettings: restoredSettings.data,
          exactVariant: {
            codec: 'mp3',
            container: 'mp3',
            bitrate: 192,
            lossless: false,
          },
          replayJobs: await jobs(page),
        },
        null,
        2,
      ),
    );
    await testInfo.attach('результат-сценария', {
      path: resultPath,
      contentType: 'application/json',
    });
  } catch (error) {
    if (page && !page.isClosed())
      await testInfo.attach('окно-при-ошибке', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    throw error;
  } finally {
    try {
      if (app) await app.close();
    } finally {
      await writeFile(
        testInfo.outputPath('electron-stdio.txt'),
        diagnostics.join(''),
      );
      if (process.env.MUSIC_FINAL_KIT !== '1')
        await rm(fixture.directory, { recursive: true, force: true });
    }
  }
});

test('Исполнитель: страницы, выбор ID, обе темы, пустой/ошибочный каталог и replay после restart', async () => {
  const fixture = await prepare();
  const info = test.info();
  let app, page;
  const env = { ...process.env, ...fixture.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MUSIC_DOWNLOADER_SMOKE_DIR;
  async function launch() {
    app = await electron.launch({
      executablePath: electronPath,
      args: [path.join(fixture.directory, 'bootstrap.mjs')],
      env,
      timeout: 15_000,
    });
    page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
    );
    await expect(page.getByLabel('Ссылка на музыку')).toBeVisible();
  }
  async function analyze(url) {
    await page.getByLabel('Ссылка на музыку').fill(url);
    await page
      .getByRole('button', { name: 'Анализировать', exact: true })
      .click();
  }
  try {
    await launch();
    const examples = [
      'https://music.yandex.ru/artist/25060741',
      'https://music.yandex.ru/album/41245325',
      'https://music.yandex.ru/album/39388850/track/145543620',
      'https://music.yandex.ru/track/149480704',
      'https://music.yandex.ru/users/username/playlists/123456',
    ];
    for (const dark of [false, true]) {
      const theme = page.getByLabel('Тёмная тема', { exact: true });
      if ((await theme.isChecked()) !== dark) {
        await theme.click();
        if (dark) await expect(theme).toBeChecked();
        else await expect(theme).not.toBeChecked();
      }
      await expect(theme).toBeEnabled();
      for (const url of examples) {
        await page
          .getByRole('button', { name: `＋ ${url}`, exact: true })
          .click();
        await expect(page.getByLabel('Ссылка на музыку')).toHaveValue(url);
      }
      expect(await jobs(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`artist-examples-${dark ? 'dark' : 'light'}.png`),
      });
      await analyze('mock://artist/e2e-empty');
      await expect(
        page.getByText('Каталог исполнителя пуст.', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Добавить в загрузки', exact: true }),
      ).toBeDisabled();
      await page.screenshot({
        path: info.outputPath(`artist-empty-${dark ? 'dark' : 'light'}.png`),
      });
      await page.getByLabel('Очистить ссылку').click();
      await analyze('mock://artist/e2e-error');
      await expect(page.getByText(/Повторите анализ ссылки/)).toBeVisible();
      await expect(page.getByLabel('Выбрать все треки')).toBeDisabled();
      await page.screenshot({
        path: info.outputPath(`artist-error-${dark ? 'dark' : 'light'}.png`),
      });
      await page.getByLabel('Очистить ссылку').click();
      await analyze('mock://artist/e2e-artist');
      await expect(
        page.getByText('Загружено 20 из 61', { exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`artist-progress-${dark ? 'dark' : 'light'}.png`),
      });
      await expect(
        page.getByText('Загружено 61 из 61', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', {
          name: 'Качество: Лучшее доступное',
          exact: true,
        }),
      ).toBeEnabled();
      await page.getByLabel('Выбрать все треки').uncheck();
      await page.getByLabel('Каталог 2', { exact: true }).check();
      await page.getByLabel('Следующая страница треков').click();
      await page.getByLabel('Каталог 61', { exact: true }).check();
      await expect(
        page.getByRole('button', {
          name: 'Качество: Лучшее доступное',
          exact: true,
        }),
      ).toBeEnabled();
      await page.screenshot({
        path: info.outputPath(
          `artist-selection-${dark ? 'dark' : 'light'}.png`,
        ),
      });
      if (!dark) await page.getByLabel('Очистить ссылку').click();
    }
    await page
      .getByRole('button', { name: 'Выбрать папку', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Добавить 2 трека', exact: true })
      .click();
    await expect
      .poll(async () => (await jobs(page))[0]?.status)
      .toBe('completed');
    const original = (await jobs(page))[0];
    expect(original.source.kind).toBe('artist');
    expect(original.tracks).toHaveLength(2);
    const paths = original.tracks.map((track) => track.resultPath);
    expect(paths[0]).toContain('Каталог 2');
    expect(paths[1]).toContain('Каталог 61');
    for (const file of paths) {
      expect(path.dirname(file)).toBe(
        path.join(fixture.env.MUSIC_E2E_OUTPUT, 'Тестовый исполнитель'),
      );
      expect((await stat(file)).size).toBeGreaterThan(0);
    }
    await page.getByRole('button', { name: 'История', exact: true }).click();
    await expect(page.getByText('Исполнитель', { exact: true })).toBeVisible();
    expect((await history(page))[0]).toMatchObject({
      count: 2,
      source: { kind: 'artist' },
      replayAvailable: true,
    });
    await app.close();
    app = undefined;
    env.MUSIC_E2E_CATALOG_RESTART = '1';
    await launch();
    await page.getByRole('button', { name: 'История', exact: true }).click();
    await page
      .getByRole('button', { name: 'Скачать снова', exact: true })
      .click();
    await expect.poll(async () => (await jobs(page)).length).toBe(2);
    await expect
      .poll(async () =>
        (await jobs(page)).every((job) => job.status === 'completed'),
      )
      .toBe(true);
    const replay = (await jobs(page)).find(
      (job) => job.jobId !== original.jobId,
    );
    expect(replay.tracks.map((track) => track.resultPath)).toEqual(paths);
    expect((await history(page)).every((entry) => entry.count === 2)).toBe(
      true,
    );
    await writeFile(
      info.outputPath('artist-result.json'),
      JSON.stringify(
        {
          platform: process.platform,
          selectedIds: ['artist-2', 'artist-61'],
          original,
          replay,
          history: await history(page),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    if (page && !page.isClosed())
      await page.screenshot({ path: info.outputPath('artist-failure.png') });
    throw error;
  } finally {
    if (app) await app.close();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});
