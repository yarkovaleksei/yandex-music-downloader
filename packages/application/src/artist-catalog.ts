import {
  ProviderError,
  type ArtistTracksPage,
  type Track,
} from '@music-downloader/shared';

export const artistPageSize = 20;

/** Без общей ревизии API подтверждаем последовательность страниц, total и уникальность ID. */
export function appendArtistPage(
  tracks: readonly Track[],
  total: number | undefined,
  page: number,
  result: ArtistTracksPage,
): readonly Track[] {
  const expected = Math.max(
    0,
    Math.min(artistPageSize, result.total - tracks.length),
  );
  const ids = new Set(tracks.map((track) => track.id));
  if (
    result.page !== page ||
    result.pageSize !== artistPageSize ||
    !Number.isSafeInteger(result.total) ||
    result.total < 0 ||
    (total !== undefined && result.total !== total) ||
    result.tracks.length !== expected ||
    (expected === 0 && tracks.length < result.total)
  )
    throw new ProviderError('PROVIDER_RESPONSE_INVALID', false);
  for (const track of result.tracks) {
    if (!track.id || ids.has(track.id))
      throw new ProviderError('PROVIDER_RESPONSE_INVALID', false);
    ids.add(track.id);
  }
  return [...tracks, ...result.tracks];
}
