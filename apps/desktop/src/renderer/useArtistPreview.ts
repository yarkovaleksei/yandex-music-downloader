import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ArtistPreviewDto,
  ArtistQualitiesDto,
  MediaReference,
  PreviewDto,
} from '@music-downloader/shared';
import type { DesktopApi } from '../contract/desktop-api.js';

/** Renderer хранит только безопасные строки и ID; поздние порции отбрасываются по поколению. */
export function useArtistPreview(api: DesktopApi) {
  const [preview, setPreview] = useState<ArtistPreviewDto>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState('');
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [progress, setProgress] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const handle = useRef<string | undefined>(undefined);
  const qualityGeneration = useRef(0);
  const tail = useRef(Promise.resolve());
  const selectionKey = JSON.stringify([...selected]);
  const clear = useCallback(() => {
    generation.current++;
    qualityGeneration.current++;
    if (handle.current)
      void api.closeArtistPreview({ previewId: handle.current });
    handle.current = undefined;
    setPreview(undefined);
    setSelected(new Set());
    setChecked('');
    setChecking(false);
    setError('');
    setErrors({});
  }, [api]);
  useEffect(
    () => () => {
      generation.current++;
      qualityGeneration.current++;
      if (handle.current)
        void api.closeArtistPreview({ previewId: handle.current });
    },
    [api],
  );
  async function start(source: MediaReference) {
    clear();
    const revision = generation.current;
    let result = await api.startArtistPreview({ source });
    if (revision !== generation.current) {
      if (result.kind === 'result')
        void api.closeArtistPreview({ previewId: result.data.previewId });
      return;
    }
    let full: ArtistPreviewDto | undefined;
    while (revision === generation.current) {
      if (result.kind === 'error') {
        setError(`${result.error.message} Повторите анализ ссылки.`);
        return;
      }
      handle.current = result.data.previewId;
      full = {
        ...full,
        ...result.data,
        ...(full?.artwork ? { artwork: full.artwork } : {}),
        tracks: [...(full?.tracks ?? []), ...result.data.tracks],
      };
      setPreview(full);
      if (full.complete) {
        setSelected(
          new Set(
            full.tracks
              .filter((track) => track.availability === 'available')
              .map((track) => String(track.id)),
          ),
        );
        return;
      }
      result = await api.loadArtistPreviewPage({ previewId: full.previewId });
    }
  }
  useEffect(() => {
    const revision = ++qualityGeneration.current;
    setChecked('');
    setErrors({});
    setProgress(0);
    if (!preview?.complete || !selected.size || error) {
      setChecking(false);
      return;
    }
    setChecking(true);
    const previewId = preview.previewId;
    const ids = [...selected];
    // Новая проверка ждёт уже отправленную порцию; одновременно в пути не больше четырёх ID.
    tail.current = tail.current
      .catch(() => undefined)
      .then(async () => {
        const portions: ArtistQualitiesDto[] = [];
        for (let offset = 0; offset < ids.length; offset += 4) {
          if (revision !== qualityGeneration.current) return;
          const result = await api.artistPreviewQualities({
            previewId,
            trackIds: ids.slice(offset, offset + 4),
          });
          if (revision !== qualityGeneration.current) return;
          if (result.kind === 'error') {
            setErrors({
              request: `${result.error.message} Повторите проверку качества.`,
            });
            setChecking(false);
            return;
          }
          portions.push(result.data);
          setProgress(Math.min(offset + 4, ids.length));
        }
        const failures = Object.fromEntries(
          portions.flatMap((portion) =>
            portion.tracks.flatMap((track) =>
              track.error ? [[track.id, track.error]] : [],
            ),
          ),
        );
        setErrors(failures);
        setChecking(false);
        if (Object.keys(failures).length) return;
        // Здесь только сложение публичных счётчиков; политика форматов остаётся в application.
        const qualities = portions[0]?.qualities?.map((item) => ({
          ...item,
          total: ids.length,
          available: portions.reduce(
            (sum, portion) =>
              sum +
              (portion.qualities?.find(
                (other) => other.preference === item.preference,
              )?.available ?? 0),
            0,
          ),
        }));
        const variants: NonNullable<PreviewDto['variants']>[number][] = [];
        for (const portion of portions)
          for (const item of portion.variants ?? []) {
            const existing = variants.find(
              (other) =>
                JSON.stringify(other.selection) ===
                JSON.stringify(item.selection),
            );
            if (existing)
              variants[variants.indexOf(existing)] = {
                ...existing,
                available: existing.available + item.available,
              };
            else variants.push({ ...item, total: ids.length });
          }
        setPreview((previous) =>
          previous?.previewId === previewId
            ? { ...previous, qualities, variants }
            : previous,
        );
        setChecked(selectionKey);
      });
  }, [
    api,
    preview?.previewId,
    preview?.complete,
    selectionKey,
    attempt,
    error,
  ]);
  return {
    preview,
    selected,
    setSelected,
    checking,
    progress,
    errors,
    error,
    clear,
    start,
    retry: () => setAttempt((value) => value + 1),
    ready:
      !!preview?.complete &&
      selected.size > 0 &&
      checked === selectionKey &&
      !error &&
      !checking,
  };
}
