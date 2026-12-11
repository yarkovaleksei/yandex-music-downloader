import type { UpdateView } from '../contract/update.js';
import type {
  ApplicationResult,
  DesktopSettings,
} from '@music-downloader/shared';
import { methods, parseInput } from '../contract/desktop-api.js';
import type {
  JobFolderAvailability,
  Input,
  Method,
} from '../contract/desktop-api.js';
import { failure, safeResult, success } from '../contract/result.js';
import type { DirectoryRegistry } from './directory-registry.js';
export interface BrokerActions {
  readonly appInfo?: () => { version: string; dev: boolean };
  readonly jobFolderAvailability?: (
    jobId: string,
    trackKey?: string,
  ) => Promise<JobFolderAvailability>;
  readonly updates?: {
    check(): Promise<UpdateView>;
    download(): Promise<UpdateView>;
    reveal(): Promise<UpdateView>;
    notes(): Promise<string | null>;
  };
  readonly selectFfmpeg?: () => Promise<string | undefined>;
  readonly selectDirectory: () => Promise<string | undefined>;
  readonly showItemInFolder: (
    jobId: string,
    trackKey?: string,
  ) => Promise<boolean>;
  readonly openDirectory?: (directory: string) => Promise<boolean>;
  /** Каталог журнала знает только main; renderer путь не получает. */
  readonly openLogFolder?: () => Promise<boolean>;
  readonly openExternal: (url: string) => Promise<void>;
}
/** Помощь имеет фиксированные публичные цели; произвольные executable/URL не принимаются. */
export function ffmpegHelp(platform: string) {
  if (platform === 'win32')
    return {
      platform,
      url: 'https://www.gyan.dev/ffmpeg/builds/',
      instruction:
        'Windows: скачайте архив, распакуйте и выберите bin/ffmpeg.exe.',
    };
  if (platform === 'darwin')
    return {
      platform,
      url: 'https://ffmpeg.org/download.html#build-mac',
      instruction:
        'macOS: установите FFmpeg через пакетный менеджер или сборку по ссылке и выберите исполняемый файл.',
    };
  return {
    platform,
    url: 'https://ffmpeg.org/download.html#build-linux',
    instruction:
      'Linux: установите ffmpeg из репозитория вашего дистрибутива; он будет найден через PATH.',
  };
}
const helpUrls = new Set([
  'https://www.gyan.dev/ffmpeg/builds/',
  'https://ffmpeg.org/download.html#build-mac',
  'https://ffmpeg.org/download.html#build-linux',
]);
// plus.yandex.ru — личный кабинет Плюса для управления подпиской.
export const externalHosts = new Set([
  'music.yandex.ru',
  'yandex.ru',
  'plus.yandex.ru',
]);
/** Проверка sender и schema идёт до любого system/host side effect (ADR-016). */
export async function invokeBroker(
  method: Method,
  payload: unknown,
  trusted: boolean,
  directories: DirectoryRegistry,
  actions: BrokerActions,
  host: (method: Method, payload: unknown) => Promise<unknown>,
): Promise<unknown> {
  if (!trusted) return failure(method, 'PERMISSION_DENIED');
  try {
    const input = parseInput(method, payload);
    if (method === 'appInfo')
      return actions.appInfo
        ? success(method, actions.appInfo())
        : failure(method);
    if (method === 'jobFolderAvailability') {
      const request = input as Input<'jobFolderAvailability'>;
      return actions.jobFolderAvailability
        ? success(
            method,
            await actions.jobFolderAvailability(
              request.jobId,
              request.trackKey,
            ),
          )
        : failure(method);
    }
    // ADR-019: ни URL, ни путь обновления не приходят из renderer.
    if (method === 'updateNotes') {
      if (!actions.updates) return failure(method, 'PERMISSION_DENIED');
      return success(method, await actions.updates.notes());
    }
    if (
      method === 'checkUpdate' ||
      method === 'downloadUpdate' ||
      method === 'openUpdateFolder'
    ) {
      if (!actions.updates) return failure(method, 'PERMISSION_DENIED');
      const action =
        method === 'checkUpdate'
          ? 'check'
          : method === 'downloadUpdate'
            ? 'download'
            : 'reveal';
      return success(method, await actions.updates[action]());
    }
    if (method === 'ffmpegHelp')
      return success(method, ffmpegHelp(process.platform));
    if (method === 'checkFfmpeg') {
      const ref = (input as Input<'checkFfmpeg'>).ffmpegRef;
      const file = typeof ref === 'string' ? directories.resolve(ref) : ref;
      if (typeof ref === 'string' && !file)
        return failure(method, 'VALIDATION_ERROR');
      return safeResult(
        await host(method, file === undefined ? {} : { ffmpegPath: file }),
        method,
      );
    }
    if (method === 'selectDirectory') {
      const directory = await actions.selectDirectory();
      return success(method, directory ? directories.add(directory) : null);
    }
    if (method === 'selectFfmpeg') {
      const file = await actions.selectFfmpeg?.();
      return success(method, file ? directories.addExecutable(file) : null);
    }
    if (method === 'saveSettings') {
      const request = input as Input<'saveSettings'>;
      if (
        (request.directoryRef !== undefined &&
          request.directoryRef !== 'default-output' &&
          !directories.resolve(request.directoryRef)) ||
        (typeof request.ffmpegRef === 'string' &&
          !directories.resolve(request.ffmpegRef))
      )
        return failure(method, 'VALIDATION_ERROR');
      const previous = (await host(
        'getSettings',
        undefined,
      )) as ApplicationResult<DesktopSettings>;
      if (previous.kind !== 'result') return safeResult(previous, method);
      const outputDirectory =
        request.directoryRef === undefined ||
        request.directoryRef === 'default-output'
          ? previous.data.outputDirectory
          : directories.resolve(request.directoryRef);
      const ffmpegPath =
        request.ffmpegRef === undefined
          ? previous.data.ffmpegPath
          : request.ffmpegRef === null
            ? null
            : directories.resolve(request.ffmpegRef);
      if (outputDirectory === undefined || ffmpegPath === undefined)
        return failure(method, 'VALIDATION_ERROR');
      return safeResult(
        await host(method, {
          quality: request.quality,
          concurrency: request.concurrency,
          naming: request.naming,
          overwrite: request.overwrite,
          logging: request.logging,
          writeTags: request.writeTags ?? previous.data.writeTags ?? true,
          saveCoverFile:
            request.saveCoverFile ?? previous.data.saveCoverFile ?? true,
          writeM3u8: request.writeM3u8 ?? previous.data.writeM3u8 ?? true,
          theme: request.theme ?? previous.data.theme ?? 'light',
          outputDirectory,
          ffmpegPath,
        }),
        method,
      );
    }
    if (method === 'openDownloadsFolder') {
      const settings = (await host(
        'getSettings',
        undefined,
      )) as ApplicationResult<DesktopSettings>;
      if (settings.kind !== 'result' || !settings.data.outputDirectory)
        return failure(method, 'VALIDATION_ERROR');
      return (await actions.openDirectory?.(settings.data.outputDirectory))
        ? success(method, null)
        : failure(method, 'PERMISSION_DENIED');
    }
    if (method === 'openLogFolder')
      return (await actions.openLogFolder?.())
        ? success(method, null)
        : failure(method, 'PERMISSION_DENIED');
    if (method === 'showItemInFolder') {
      const request = input as { jobId: string; trackKey?: string };
      return (await actions.showItemInFolder(request.jobId, request.trackKey))
        ? success(method, null)
        : {
            ...failure(method, 'PERMISSION_DENIED'),
            error: {
              code: 'PERMISSION_DENIED',
              message:
                'Файл или папка недоступны. Возможно, они перемещены или удалены.',
              retryable: false,
            },
          };
    }
    if (method === 'openExternal') {
      const url = new URL((input as { url: string }).url);
      if (
        url.protocol !== 'https:' ||
        (!externalHosts.has(url.hostname) && !helpUrls.has(url.href)) ||
        url.username ||
        url.password ||
        url.port
      )
        return failure(method, 'PERMISSION_DENIED');
      await actions.openExternal(url.href);
      return success(method, null);
    }
    if (methods[method].executor !== 'host')
      return failure(method, 'VALIDATION_ERROR');
    if (method === 'createDownload') {
      const request = input as Input<'createDownload'>;
      // Reserved ref разрешается заново из trusted host settings даже после restart main.
      const settings =
        request.directoryRef === 'default-output'
          ? ((await host(
              'getSettings',
              undefined,
            )) as ApplicationResult<DesktopSettings>)
          : undefined;
      const destination =
        settings?.kind === 'result'
          ? settings.data.outputDirectory
          : directories.resolve(request.directoryRef);
      if (!destination) return failure(method, 'VALIDATION_ERROR');
      const rest = {
        source: request.source,
        ...(request.artistPreviewId === undefined
          ? {}
          : { artistPreviewId: request.artistPreviewId }),
        ...(request.artistTrackIds === undefined
          ? {}
          : { artistTrackIds: request.artistTrackIds }),
        quality: request.quality,
        ...(request.variantSelection === undefined
          ? {}
          : { variantSelection: request.variantSelection }),
        ...(request.trackPositions === undefined
          ? {}
          : { trackPositions: request.trackPositions }),
        ...(request.overwrite === undefined
          ? {}
          : { overwrite: request.overwrite }),
      };
      return safeResult(await host(method, { ...rest, destination }), method);
    }
    return safeResult(await host(method, input), method);
  } catch {
    return failure(method, 'VALIDATION_ERROR');
  }
}
