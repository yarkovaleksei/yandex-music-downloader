import { randomUUID } from 'node:crypto';
import { buildArtistPlan } from '@music-downloader/core-planner';
import {
  ValidationError,
  type Artist,
  type ArtistPreviewDto,
  type ArtistQualitiesDto,
  type MediaReference,
  type MusicProvider,
  type Track,
  type DownloadPlan,
} from '@music-downloader/shared';
import { appendArtistPage, artistPageSize } from './artist-catalog.js';
import { imageDto, qualityCoverage, trackDto } from './preview.js';

interface Snapshot {
  readonly id: string;
  readonly source: MediaReference;
  readonly accountId: string;
  readonly artist: Artist;
  tracks: readonly Track[];
  total?: number;
  nextPage: number;
  touched: number;
  busy: boolean;
}

/** Один доверенный снимок: поздние ответы не восстанавливают закрытый экран или аккаунт. */
export class ArtistPreview {
  private active?: Snapshot;
  private generation = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  public constructor(
    private readonly provider: MusicProvider,
    private readonly now = Date.now,
    private readonly id = randomUUID,
  ) {}
  public clear() {
    this.generation++;
    this.active = undefined;
    clearTimeout(this.expiry);
  }
  private touch(value: Snapshot) {
    value.touched = this.now();
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.clear(), 15 * 60_000);
    this.expiry.unref?.();
  }
  private async current(id: string): Promise<Snapshot> {
    const value = this.active;
    if (!value || value.id !== id || this.now() - value.touched >= 15 * 60_000)
      throw new ValidationError();
    const account = await this.provider.getAccount();
    if (this.active !== value || account?.id !== value.accountId) {
      if (this.active === value) this.clear();
      throw new ValidationError();
    }
    this.touch(value);
    return value;
  }
  public async start(source: MediaReference): Promise<ArtistPreviewDto> {
    this.clear();
    const generation = this.generation;
    if (source.kind !== 'artist') throw new ValidationError();
    const account = await this.provider.getAccount();
    if (!account) throw new ValidationError();
    const artist = await this.provider.getArtist(source.id);
    if (
      generation !== this.generation ||
      (await this.provider.getAccount())?.id !== account.id ||
      generation !== this.generation ||
      artist.id !== source.id
    )
      throw new ValidationError();
    const value: Snapshot = {
      id: this.id(),
      source: { ...source },
      accountId: account.id,
      artist,
      tracks: [],
      nextPage: 0,
      touched: this.now(),
      busy: false,
    };
    this.active = value;
    this.touch(value);
    const portion = await this.load(value.id);
    const artwork = await imageDto(this.provider, artist.artwork, 300);
    await this.current(value.id);
    return { ...portion, ...(artwork ? { artwork } : {}) };
  }
  public async load(id: string): Promise<ArtistPreviewDto> {
    const value = await this.current(id);
    if (value.busy || value.total === value.tracks.length)
      throw new ValidationError();
    value.busy = true;
    try {
      const page = await this.provider.getArtistTracksPage(
        value.source.id,
        value.nextPage,
        artistPageSize,
      );
      await this.current(id);
      value.tracks = appendArtistPage(
        value.tracks,
        value.total,
        value.nextPage,
        page,
      );
      value.total = page.total;
      value.nextPage++;
      return {
        previewId: id,
        source: value.source,
        kind: 'artist',
        title: value.artist.name,
        author: value.artist.name,
        tracks: page.tracks.map(trackDto),
        loaded: value.tracks.length,
        total: page.total,
        complete: value.tracks.length === page.total,
      };
    } catch (error) {
      if (this.active === value) this.clear();
      throw error;
    } finally {
      value.busy = false;
    }
  }
  private selected(value: Snapshot, ids: readonly string[]) {
    const selected = new Set(ids);
    const tracks = value.tracks.filter((track) => selected.has(track.id));
    if (
      value.total !== value.tracks.length ||
      !ids.length ||
      selected.size !== ids.length ||
      tracks.length !== ids.length ||
      tracks.some((track) => track.availability !== 'available')
    )
      throw new ValidationError();
    return tracks;
  }
  public async qualities(
    id: string,
    ids: readonly string[],
  ): Promise<ArtistQualitiesDto> {
    const value = await this.current(id);
    if (value.busy || ids.length > 4) throw new ValidationError();
    const tracks = this.selected(value, ids);
    value.busy = true;
    try {
      const results = await Promise.all(
        tracks.map(async (track) => {
          try {
            return {
              id: track.id,
              variants: await this.provider.getAudioVariants(track.id),
            };
          } catch {
            return {
              id: track.id,
              error:
                'Не удалось проверить качество. Повторите проверку или снимите выбор.',
            };
          }
        }),
      );
      await this.current(id);
      return {
        tracks: results.map((item) =>
          item.error ? { id: item.id, error: item.error } : { id: item.id },
        ),
        ...qualityCoverage(results.map((item) => item.variants ?? [])),
      };
    } finally {
      value.busy = false;
    }
  }
  public async plan(
    id: string,
    source: MediaReference,
    ids: readonly string[],
  ): Promise<DownloadPlan> {
    const value = await this.current(id);
    if (
      source.kind !== 'artist' ||
      source.id !== value.source.id ||
      source.provider !== value.source.provider
    )
      throw new ValidationError();
    return buildArtistPlan(
      value.source,
      value.artist,
      this.selected(value, ids),
    );
  }
  public async close(id: string) {
    await this.current(id);
    this.clear();
  }
}
