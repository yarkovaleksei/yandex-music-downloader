import { afterEach, expect, it, vi } from 'vitest';
import { MockMusicProvider } from '@music-downloader/testing';
import {
  type MediaReference,
  type Track,
  ProviderError,
} from '@music-downloader/shared';
import { ArtistPreview } from './artist-preview.js';
import { CachedProvider } from './cached-provider.js';

const source: MediaReference = { provider: 'mock', kind: 'artist', id: '8' };
const variants = [
  {
    key: 'secret-key',
    codec: 'mp3',
    container: 'mp3',
    lossless: false,
    bitrate: 192,
  },
];
const stores: ArtistPreview[] = [];
afterEach(() => {
  stores.splice(0).forEach((store) => store.clear());
});
async function setup(count = 41) {
  const provider = new MockMusicProvider();
  await provider.authenticate();
  const tracks: Track[] = Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    availability: 'available',
    title: `Песня ${index + 1}`,
    artists: [{ id: '8', name: 'Автор' }],
  }));
  vi.spyOn(provider, 'getArtist').mockResolvedValue({ id: '8', name: 'Автор' });
  const pages = vi
    .spyOn(provider, 'getArtistTracksPage')
    .mockImplementation(async (_id, page, pageSize) => ({
      page,
      pageSize,
      total: tracks.length,
      tracks: tracks.slice(page * pageSize, (page + 1) * pageSize),
    }));
  const audio = vi
    .spyOn(provider, 'getAudioVariants')
    .mockResolvedValue(variants);
  const stream = vi.spyOn(provider, 'openAudioStream');
  let now = 0;
  const store = new ArtistPreview(provider, () => now);
  stores.push(store);
  return {
    provider,
    tracks,
    pages,
    audio,
    stream,
    store,
    expire: () => {
      now += 15 * 60_000;
    },
  };
}

it('получает 20/20/1, не открывает аудио, проверяет только выбор и фиксирует порядок снимка', async () => {
  const { store, pages, audio, stream, tracks } = await setup();
  const first = await store.start(source);
  expect(first).toMatchObject({ loaded: 20, total: 41, complete: false });
  await expect(
    store.plan(first.previewId, source, ['1']),
  ).rejects.toBeDefined();
  const second = await store.load(first.previewId);
  expect(second).toMatchObject({ loaded: 40, complete: false });
  const last = await store.load(first.previewId);
  expect(last).toMatchObject({ loaded: 41, complete: true });
  expect(last.tracks).toHaveLength(1);
  expect(audio).not.toHaveBeenCalled();
  const qualities = await store.qualities(first.previewId, ['41', '2']);
  expect(audio.mock.calls.map(([id]) => id)).toEqual(['2', '41']);
  expect(qualities.qualities?.[0]).toMatchObject({ available: 2, total: 2 });
  expect(JSON.stringify(qualities)).not.toContain('secret-key');
  tracks.reverse();
  const plan = await store.plan(first.previewId, source, ['41', '2']);
  expect(plan.tracks.map((item) => item.track.id)).toEqual(['2', '41']);
  expect(Object.isFrozen(plan.tracks)).toBe(true);
  await expect(
    store.plan(first.previewId, { ...source, id: 'other' }, ['2']),
  ).rejects.toBeDefined();
  for (const ids of [[], ['1', '1'], ['missing']])
    await expect(
      store.plan(first.previewId, source, ids),
    ).rejects.toBeDefined();
  expect(pages).toHaveBeenCalledTimes(3);
  expect(stream).not.toHaveBeenCalled();
});

it.each(['empty', 'total', 'page', 'duplicate'] as const)(
  'не выдаёт изменившийся каталог за полный: %s',
  async (kind) => {
    const { store, pages, tracks } = await setup();
    const first = await store.start(source);
    pages.mockImplementationOnce(async (_id, page, pageSize) => ({
      page: kind === 'page' ? 0 : page,
      pageSize,
      total: kind === 'total' ? 42 : 41,
      tracks:
        kind === 'empty'
          ? []
          : kind === 'duplicate'
            ? tracks.slice(0, 20)
            : tracks.slice(20, 40),
    }));
    await expect(store.load(first.previewId)).rejects.toMatchObject({
      code: 'PROVIDER_RESPONSE_INVALID',
    });
    await expect(store.load(first.previewId)).rejects.toBeDefined();
  },
);

it('закрытие, новый source, смена account и TTL отвергают старый handle и поздние ответы', async () => {
  const { store, provider, pages, tracks, expire } = await setup();
  let first = await store.start(source);
  await store.close(first.previewId);
  await expect(store.qualities(first.previewId, ['1'])).rejects.toBeDefined();
  first = await store.start(source);
  expire();
  await expect(store.load(first.previewId)).rejects.toBeDefined();
  first = await store.start(source);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  pages.mockImplementationOnce(async () => {
    await gate;
    return { page: 1, pageSize: 20, total: 41, tracks: tracks.slice(20, 40) };
  });
  const pending = store.load(first.previewId);
  await vi.waitFor(() => expect(pages).toHaveBeenCalledTimes(4));
  store.clear();
  finish();
  await expect(pending).rejects.toBeDefined();
  first = await store.start(source);
  vi.spyOn(provider, 'getAccount').mockResolvedValue({
    id: 'other',
    displayName: 'Другой',
  });
  await expect(store.load(first.previewId)).rejects.toBeDefined();
});

it('до четырёх вариантов одновременно; ошибка песни отличается от отсутствия форматов', async () => {
  const { store, audio, tracks } = await setup(5);
  tracks[4] = { id: '5', availability: 'unknown' };
  const first = await store.start(source);
  await expect(
    store.qualities(first.previewId, ['1', '2', '3', '4', '5']),
  ).rejects.toBeDefined();
  await expect(
    store.plan(first.previewId, source, ['5']),
  ).rejects.toBeDefined();
  let active = 0,
    maximum = 0;
  audio.mockImplementation(async (id) => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (id === '2') throw new ProviderError('NETWORK_ERROR', true);
    return id === '3' ? [] : variants;
  });
  const result = await store.qualities(first.previewId, ['1', '2', '3', '4']);
  expect(maximum).toBe(4);
  expect(result.tracks.find((track) => track.id === '2')?.error).toBeDefined();
  expect(
    result.tracks.find((track) => track.id === '3')?.error,
  ).toBeUndefined();
  expect(result.qualities?.[0]).toMatchObject({ available: 2, total: 4 });
});

it('профиль кэшируется с account/schema namespace; страницы всегда живые', async () => {
  const { provider, pages } = await setup();
  const data = new Map<string, string>();
  const cache = {
    clear: async () => {
      data.clear();
    },
    read: vi.fn(async (key: unknown) => data.get(JSON.stringify(key))),
    write: vi.fn(async (key: unknown, value: string) => {
      data.set(JSON.stringify(key), value);
    }),
  };
  const cached = new CachedProvider(provider, cache, {
    providerId: 'mock',
    schemaVersion: '1.2.0',
  });
  await cached.getArtist('8');
  await cached.getArtist('8');
  expect(provider.getArtist).toHaveBeenCalledTimes(1);
  await cached.getArtistTracksPage('8', 0, 20);
  await cached.getArtistTracksPage('8', 0, 20);
  expect(pages).toHaveBeenCalledTimes(2);
  expect([...data.keys()][0]).toContain('1.2.0');
});

it('пустой каталог завершается без аудио и выбора', async () => {
  const { store, audio } = await setup(0);
  const first = await store.start(source);
  expect(first).toMatchObject({
    total: 0,
    loaded: 0,
    complete: true,
    tracks: [],
  });
  await expect(store.plan(first.previewId, source, [])).rejects.toBeDefined();
  expect(audio).not.toHaveBeenCalled();
});
