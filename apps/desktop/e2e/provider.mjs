import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export const track = {
  id: 'e2e-track',
  availability: 'available',
  title: 'Проверочный сигнал',
  artists: [{ id: 'e2e-artist', name: 'Тестовый исполнитель' }],
  durationMs: 2000,
};

/** Синтетический offline-источник; задержка потока оставляет наблюдаемое окно для pause. */
export function offlineProvider() {
  return {
    async authenticate() {
      return { id: 'e2e-account', displayName: 'Тестовый аккаунт' };
    },
    async getAccount() {
      return { id: 'e2e-account', displayName: 'Тестовый аккаунт' };
    },
    async logout() {},
    async resolveUrl(url) {
      if (/^mock:\/\/artist\/(e2e-artist|e2e-empty|e2e-error)$/.test(url))
        return {
          provider: 'e2e-offline',
          kind: 'artist',
          id: url.split('/').at(-1),
        };
      if (url !== 'mock://track/e2e-track')
        throw new Error('Неизвестная тестовая ссылка');
      return { provider: 'e2e-offline', kind: 'track', id: track.id };
    },
    async getTrack(id) {
      if (/^artist-\d+$/.test(id))
        return {
          ...structuredClone(track),
          id,
          title: `Каталог ${id.slice(7)}`,
        };
      if (id !== track.id) throw new Error('Неизвестный тестовый трек');
      return structuredClone(track);
    },
    async getArtist(id) {
      return { id, name: 'Тестовый исполнитель' };
    },
    async getArtistTracksPage(id, page, pageSize) {
      if (process.env.MUSIC_E2E_CATALOG_RESTART === '1')
        throw new Error('Replay не должен читать каталог.');
      await delay(120);
      if (id === 'e2e-error' && page > 0)
        throw new Error('Синтетическая ошибка страницы.');
      const total = id === 'e2e-empty' ? 0 : 61;
      const ids = Array.from(
        { length: total },
        (_, index) => `artist-${index + 1}`,
      );
      return {
        page,
        pageSize,
        total,
        tracks: await Promise.all(
          ids
            .slice(page * pageSize, (page + 1) * pageSize)
            .map((id) => this.getTrack(id)),
        ),
      };
    },
    async getAlbum() {
      throw new Error('Альбом вне сценария');
    },
    async getPlaylist() {
      throw new Error('Плейлист вне сценария');
    },
    async getAudioVariants() {
      return [
        {
          key: 'e2e-mp3',
          codec: 'mp3',
          container: 'mp3',
          bitrate: 192,
          lossless: false,
        },
      ];
    },
    async openAudioStream(_id, _key, { offset = 0, signal }) {
      const bytes = await readFile(process.env.MUSIC_E2E_AUDIO);
      let cursor = offset;
      return {
        contentLength: bytes.length,
        container: 'mp3',
        acceptsRanges: true,
        startOffset: offset,
        stream: new ReadableStream({
          async pull(controller) {
            try {
              if (cursor >= bytes.length) {
                controller.close();
                return;
              }
              await delay(250, undefined, { signal });
              const end = Math.min(cursor + 2048, bytes.length);
              controller.enqueue(bytes.subarray(cursor, end));
              cursor = end;
            } catch (error) {
              controller.error(error);
            }
          },
        }),
      };
    },
    async fetchArtwork() {
      throw new Error('В fixture отсутствует обложка');
    },
  };
}
