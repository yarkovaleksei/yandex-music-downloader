import { describe, expect, it, vi } from 'vitest';
import { channel, methods, parseInput } from './desktop-api.js';
import type { Method } from './desktop-api.js';
import { safeResult, success } from './result.js';
import { invokeBroker } from '../main/broker.js';
import { DirectoryRegistry } from '../main/directory-registry.js';
const source = { provider: 'mock', kind: 'track', id: '1' };
const samples: Record<Method, unknown> = {
  appInfo: undefined,
  accountAvatar: undefined,
  jobFolderAvailability: { jobId: '1' },
  checkUpdate: undefined,
  updateNotes: undefined,
  downloadUpdate: undefined,
  openUpdateFolder: undefined,
  authenticate: undefined,
  account: undefined,
  logout: undefined,
  resolve: { url: 'https://music.yandex.ru/track/1' },
  preview: { source },
  startArtistPreview: { source: { ...source, kind: 'artist' } },
  loadArtistPreviewPage: { previewId: 'snapshot' },
  artistPreviewQualities: { previewId: 'snapshot', trackIds: ['1', '2'] },
  closeArtistPreview: { previewId: 'snapshot' },
  createDownload: {
    source,
    quality: 'best',
    directoryRef: 'dir:00000000-0000-0000-0000-000000000001',
  },
  pause: { jobId: '1' },
  resume: { jobId: '1' },
  retry: { jobId: '1' },
  cancel: { jobId: '1' },
  listJobs: undefined,
  clearDownloads: undefined,
  getDownload: { jobId: '1' },
  openDownloadsFolder: undefined,
  openLogFolder: undefined,
  ffmpegHelp: undefined,
  checkFfmpeg: {},
  getJob: { jobId: '1' },
  diagnostics: undefined,
  getSettings: undefined,
  saveSettings: {
    quality: 'best',
    concurrency: 4,
    naming: 'collection',
    overwrite: false,
    logging: 'info',
  },
  history: undefined,
  historyArtwork: { jobId: '1' },
  downloadArtwork: { jobId: '1' },
  hideHistory: { jobId: '1' },
  replay: { jobId: '1' },
  lastDiagnostics: undefined,
  refreshDiagnostics: undefined,
  selectFfmpeg: undefined,
  selectDirectory: undefined,
  showItemInFolder: { jobId: '1' },
  openExternal: { url: 'https://music.yandex.ru/' },
};
describe('DesktopApi ADR-016', () => {
  it.each(Object.keys(methods) as Method[])(
    '%s принимает закрытый DTO и отклоняет посторонние поля',
    (method) => {
      expect(() => parseInput(method, samples[method])).not.toThrow();
      expect(() =>
        parseInput(method, {
          ...(samples[method] as object),
          accessToken: 'fixture',
        }),
      ).toThrow();
      expect(channel(method)).toBe(`desktop-api:v1:${method}`);
    },
  );
  it('отклоняет чужой frame и пути вместо directoryRef до host/system side effects', async () => {
    const host = vi.fn(async () => success('host', null));
    const actions = {
      selectDirectory: vi.fn(async () => '/selected'),
      showItemInFolder: vi.fn(async () => true),
      openExternal: vi.fn(async () => undefined),
    };
    const dirs = new DirectoryRegistry();
    expect(
      await invokeBroker('account', undefined, false, dirs, actions, host),
    ).toMatchObject({ kind: 'error', error: { code: 'PERMISSION_DENIED' } });
    for (const directoryRef of [
      '/tmp/music',
      'C:\\Music',
      '\\\\server\\share',
      '//server/share',
      'https://host/dav',
      '\\\\?\\C:\\Music',
      '\\\\.\\device',
      samples.createDownload,
    ])
      expect(
        await invokeBroker(
          'createDownload',
          { source, quality: 'best', directoryRef },
          true,
          dirs,
          actions,
          host,
        ),
      ).toMatchObject({ kind: 'error' });
    expect(host).not.toHaveBeenCalled();
    expect(actions.selectDirectory).not.toHaveBeenCalled();
    const selected = dirs.add('/selected');
    expect(
      await invokeBroker(
        'createDownload',
        { source, quality: 'best', directoryRef: selected.directoryRef },
        true,
        dirs,
        actions,
        host,
      ),
    ).toMatchObject({ kind: 'result' });
    expect(host).toHaveBeenCalledWith('createDownload', {
      source,
      quality: 'best',
      destination: '/selected',
    });
  });
  it('открывает только https allowlist без credentials', async () => {
    const actions = {
      selectDirectory: async () => undefined,
      showItemInFolder: async () => false,
      openExternal: vi.fn(async () => undefined),
    };
    for (const url of [
      'file:///etc/passwd',
      'http://music.yandex.ru',
      'https://evil.example',
      'https://user:pass@music.yandex.ru',
    ])
      expect(
        await invokeBroker(
          'openExternal',
          { url },
          true,
          new DirectoryRegistry(),
          actions,
          async () => null,
        ),
      ).toMatchObject({ kind: 'error' });
    expect(actions.openExternal).not.toHaveBeenCalled();
  });
  it('при отказе системного хранилища показывает безопасную инструкцию без native message', () => {
    expect(
      safeResult(
        {
          kind: 'error',
          error: { code: 'DOWNLOAD_ERROR', message: 'native-fixture-secret' },
        },
        'account',
      ),
    ).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('Разблокируйте') },
    });
  });
  it.each([
    ['UNSUPPORTED_URL', 'Ссылка не поддерживается.'],
    ['TRACK_UNAVAILABLE', 'Трек недоступен.'],
    ['NETWORK_ERROR', 'Не удалось связаться с источником музыки.'],
    [
      'PROVIDER_RESPONSE_INVALID',
      'Источник музыки вернул некорректные данные.',
    ],
    ['QUALITY_UNAVAILABLE', 'Выбранное качество недоступно.'],
    ['AUTH_ERROR', 'Требуется повторная авторизация.'],
    ['UNKNOWN_FIXTURE_ERROR', 'Операция не выполнена.'],
  ])(
    'показывает безопасную причину %s после передачи через IPC',
    (code, message) => {
      const result = safeResult(
        {
          kind: 'error',
          error: { code, message: 'native-fixture-secret' },
        },
        'preview',
      );
      expect(result).toMatchObject({ kind: 'error', error: { code, message } });
      expect(JSON.stringify(result)).not.toContain('native-fixture-secret');
    },
  );
  it('REQ-039 не пропускает token/cookie/challenge/signed URL или native error в IPC', () => {
    for (const key of [
      'accessToken',
      'cookie',
      'Authorization',
      'credential',
      'challenge',
      'stack',
    ])
      expect(
        JSON.stringify(
          safeResult(
            success('account', { [key]: 'fixture-secret' }),
            'account',
          ),
        ),
      ).not.toContain('fixture-secret');
    expect(
      JSON.stringify(
        safeResult(
          success('preview', {
            nested: 'https://cdn.example/audio?signature=fixture-secret',
          }),
          'preview',
        ),
      ),
    ).not.toContain('fixture-secret');
    expect(
      JSON.stringify(
        safeResult(
          {
            kind: 'error',
            error: {
              code: 'AUTH_ERROR',
              message: 'fixture-secret',
              details: { debug: { stack: 'fixture-secret' } },
            },
          },
          'account',
        ),
      ),
    ).not.toContain('fixture-secret');
  });
});

it('REQ-052/ADR-016: main разрешает settings refs из диалога, а default-output восстанавливается из host после restart', async () => {
  const dirs = new DirectoryRegistry();
  const selected = dirs.add('/fixture/output');
  const executable = dirs.addExecutable('/fixture/ffmpeg');
  const settings = {
    outputDirectory: '/persisted/output',
    quality: 'best',
    concurrency: 4,
    naming: 'collection',
    overwrite: false,
    ffmpegPath: null,
    logging: 'info',
  };
  const host = vi.fn(async (method: string, payload: unknown) =>
    success(method, method === 'getSettings' ? settings : payload),
  );
  const actions = {
    selectDirectory: async () => undefined,
    selectFfmpeg: async () => '/fixture/ffmpeg',
    showItemInFolder: async () => false,
    openExternal: async () => undefined,
  };
  const input = {
    quality: 'high',
    concurrency: 2,
    naming: 'album',
    overwrite: true,
    logging: 'warn',
    directoryRef: selected.directoryRef,
    ffmpegRef: executable.executableRef,
  };
  expect(
    await invokeBroker('saveSettings', input, true, dirs, actions, host),
  ).toMatchObject({ kind: 'result' });
  expect(host).toHaveBeenLastCalledWith('saveSettings', {
    writeTags: true,
    saveCoverFile: true,
    writeM3u8: true,
    theme: 'light',
    quality: 'high',
    concurrency: 2,
    naming: 'album',
    overwrite: true,
    logging: 'warn',
    outputDirectory: '/fixture/output',
    ffmpegPath: '/fixture/ffmpeg',
  });
  host.mockClear();
  expect(
    await invokeBroker(
      'createDownload',
      { source, quality: 'best', directoryRef: 'default-output' },
      true,
      new DirectoryRegistry(),
      actions,
      host,
    ),
  ).toMatchObject({ kind: 'result' });
  expect(host).toHaveBeenLastCalledWith('createDownload', {
    source,
    quality: 'best',
    destination: '/persisted/output',
  });
  for (const ref of [
    '/local/path',
    'C:\\path',
    '\\\\server\\share',
    '//server/share',
    'https://host/dav',
    '\\\\?\\C:\\path',
    '\\\\.\\device',
    'dir:00000000-0000-0000-0000-000000000009',
  ]) {
    host.mockClear();
    expect(
      await invokeBroker(
        'saveSettings',
        { ...input, directoryRef: ref },
        true,
        dirs,
        actions,
        host,
      ),
    ).toMatchObject({ kind: 'error' });
    expect(host).not.toHaveBeenCalled();
  }
  for (const ref of [
    '/raw/ffmpeg',
    '\\\\server\\ffmpeg',
    'https://host/dav',
    'exe:00000000-0000-0000-0000-000000000009',
  ]) {
    host.mockClear();
    expect(
      await invokeBroker(
        'saveSettings',
        { ...input, ffmpegRef: ref },
        true,
        dirs,
        actions,
        host,
      ),
    ).toMatchObject({ kind: 'error' });
    expect(host).not.toHaveBeenCalled();
  }
});
it('REQ-052: settings runtime schema отклоняет открытые шаблоны, concurrency вне диапазона и executable path', () => {
  const input = {
    quality: 'best',
    concurrency: 4,
    naming: 'collection',
    overwrite: false,
    logging: 'info',
  };
  for (const change of [
    { concurrency: 0 },
    { concurrency: 9 },
    { concurrency: 1.5 },
    { naming: '../../{title}' },
    { quality: 'mp3' },
    { logging: 'all' },
    { ffmpegPath: '/usr/bin/ffmpeg' },
    { outputDirectory: '/tmp' },
  ])
    expect(() => parseInput('saveSettings', { ...input, ...change })).toThrow();
  expect(() =>
    parseInput('replay', { jobId: '1', source, quality: 'best' }),
  ).toThrow();
});

it('REQ-057: общая папка и FFmpeg разрешаются из trusted settings/opaque ref, помощь фиксирована', async () => {
  const dirs = new DirectoryRegistry();
  const executable = dirs.addExecutable('/fixture/ffmpeg');
  const host = vi.fn(async (method: Method) =>
    method === 'getSettings'
      ? success(method, { outputDirectory: '/fixture/music' })
      : success(method, { available: true }),
  );
  const actions = {
    selectDirectory: async () => undefined,
    showItemInFolder: async () => false,
    openDirectory: vi.fn(async () => true),
    openExternal: vi.fn(async () => {}),
  };
  expect(
    await invokeBroker(
      'openDownloadsFolder',
      undefined,
      true,
      dirs,
      actions,
      host,
    ),
  ).toMatchObject({ kind: 'result' });
  expect(actions.openDirectory).toHaveBeenCalledWith('/fixture/music');
  await invokeBroker(
    'checkFfmpeg',
    { ffmpegRef: executable.executableRef },
    true,
    dirs,
    actions,
    host,
  );
  expect(host).toHaveBeenLastCalledWith('checkFfmpeg', {
    ffmpegPath: '/fixture/ffmpeg',
  });
  expect(
    await invokeBroker(
      'checkFfmpeg',
      { ffmpegRef: '/fixture/arbitrary' },
      true,
      dirs,
      actions,
      host,
    ),
  ).toMatchObject({ kind: 'error' });
  expect(
    await invokeBroker(
      'openExternal',
      { url: 'https://ffmpeg.org/download.html#build-linux' },
      true,
      dirs,
      actions,
      host,
    ),
  ).toMatchObject({ kind: 'result' });
  expect(
    await invokeBroker(
      'openExternal',
      { url: 'https://ffmpeg.org/arbitrary' },
      true,
      dirs,
      actions,
      host,
    ),
  ).toMatchObject({ kind: 'error' });
});

it('REQ-058: exact selector закрыт для provider key, пути и неизвестных flags', () => {
  const request = {
    source: { provider: 'mock', kind: 'track', id: '1' },
    quality: 'best',
    directoryRef: 'default-output',
    variantSelection: {
      codec: 'mp3',
      container: 'mp3',
      lossless: false,
      bitrate: 192000,
    },
  };
  expect(parseInput('createDownload', request)).toEqual(request);
  expect(() =>
    parseInput('createDownload', {
      ...request,
      variantSelection: { ...request.variantSelection, key: 'secret' },
    }),
  ).toThrow();
  expect(() =>
    parseInput('createDownload', {
      ...request,
      variantSelection: { ...request.variantSelection, bitrate: 0 },
    }),
  ).toThrow();
  expect(() =>
    parseInput('createDownload', {
      ...request,
      variantSelection: { ...request.variantSelection, codec: '/tmp/audio' },
    }),
  ).toThrow();
});

it('выбор треков: схема принимает уникальные положительные позиции, broker передаёт их host', async () => {
  const request = { source, quality: 'best', directoryRef: 'default-output' };
  expect(
    parseInput('createDownload', { ...request, trackPositions: [3, 1] }),
  ).toEqual({ ...request, trackPositions: [3, 1] });
  for (const trackPositions of [[], [1, 1], [0], [1.5], ['1']])
    expect(() =>
      parseInput('createDownload', { ...request, trackPositions }),
    ).toThrow();
  const host = vi.fn(async (method: string, payload: unknown) =>
    success(
      method,
      method === 'getSettings' ? { outputDirectory: '/persisted' } : payload,
    ),
  );
  await invokeBroker(
    'createDownload',
    { ...request, trackPositions: [2, 4] },
    true,
    new DirectoryRegistry(),
    {
      selectDirectory: async () => undefined,
      showItemInFolder: async () => false,
      openExternal: async () => {},
    },
    host,
  );
  expect(host).toHaveBeenLastCalledWith('createDownload', {
    source,
    quality: 'best',
    destination: '/persisted',
    trackPositions: [2, 4],
  });
});

it('main-методы журнала, описания версии и ссылки Плюса не обращаются к host', async () => {
  const host = vi.fn(async (method: string) => success(method, null));
  const actions = {
    selectDirectory: async () => undefined,
    showItemInFolder: async () => false,
    openExternal: vi.fn(async () => {}),
    openLogFolder: vi.fn(async () => true),
    updates: {
      check: vi.fn(),
      download: vi.fn(),
      reveal: vi.fn(),
      notes: vi.fn(async () => '## Что нового'),
    },
  };
  const call = (method: Method, input?: unknown) =>
    invokeBroker(method, input, true, new DirectoryRegistry(), actions, host);
  expect(await call('openLogFolder')).toMatchObject({ kind: 'result' });
  actions.openLogFolder.mockResolvedValueOnce(false);
  expect(await call('openLogFolder')).toMatchObject({
    kind: 'error',
    error: { code: 'PERMISSION_DENIED' },
  });
  expect(await call('updateNotes')).toMatchObject({
    kind: 'result',
    data: '## Что нового',
  });
  expect(
    await call('openExternal', { url: 'https://plus.yandex.ru/my' }),
  ).toMatchObject({ kind: 'result' });
  expect(actions.openExternal).toHaveBeenCalledWith(
    'https://plus.yandex.ru/my',
  );
  expect(
    await call('openExternal', { url: 'https://plus.yandex.com/my' }),
  ).toMatchObject({ kind: 'error' });
  expect(host).not.toHaveBeenCalled();
  // Без подключённых действий main отказывает, а не делает вид, что открыл.
  const bare = {
    selectDirectory: async () => undefined,
    showItemInFolder: async () => false,
    openExternal: async () => {},
  };
  for (const method of ['openLogFolder', 'updateNotes'] as const)
    expect(
      await invokeBroker(
        method,
        undefined,
        true,
        new DirectoryRegistry(),
        bare,
        host,
      ),
    ).toMatchObject({ kind: 'error' });
});

it('artist требует handle и уникальные ID, не принимает позиции и чужие artist-поля', () => {
  const request = {
    source: { provider: 'mock', kind: 'artist', id: '8' },
    quality: 'best',
    directoryRef: 'default-output',
    artistPreviewId: 'snapshot',
    artistTrackIds: ['2', '41'],
  };
  expect(parseInput('createDownload', request)).toEqual(request);
  for (const invalid of [
    { ...request, artistPreviewId: undefined },
    { ...request, artistTrackIds: undefined },
    { ...request, artistTrackIds: [] },
    { ...request, artistTrackIds: ['2', '2'] },
    { ...request, trackPositions: [1] },
    { ...request, source },
  ])
    expect(() => parseInput('createDownload', invalid)).toThrow();
  expect(() =>
    parseInput('artistPreviewQualities', {
      previewId: 'snapshot',
      trackIds: ['1', '2', '3', '4', '5'],
    }),
  ).toThrow();
});
