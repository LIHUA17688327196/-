import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Agent, request } from 'undici';
import ipaddr from 'ipaddr.js';
import { sanitizeDisplayName } from './naming.js';

export type LinkErrorCode =
  | 'URL_INVALID'
  | 'URL_PROTOCOL'
  | 'URL_BLOCKED'
  | 'URL_DNS'
  | 'URL_HTTP'
  | 'URL_REDIRECT_LIMIT'
  | 'URL_TIMEOUT'
  | 'URL_TOO_LARGE'
  | 'URL_NOT_VIDEO'
  | 'URL_NETWORK'
  | 'ADAPTER_FAILED'
  | 'PLATFORM_UNSUPPORTED'
  | 'PLATFORM_HLS';

export class LinkImportError extends Error {
  readonly code: LinkErrorCode;
  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.name = 'LinkImportError';
    this.code = code;
  }
}

export interface LinkImportSuccess {
  filePath: string;
  originalName: string;
  sourceUrl: string;
}

export interface LinkAdapter {
  name: string;
  canHandle(url: URL): boolean | Promise<boolean>;
  import(input: {
    url: URL;
    workDir: string;
    maxBytes: number;
    timeoutMs: number;
  }): Promise<LinkImportSuccess>;
}

export interface LinkImporter {
  importFromUrl(rawUrl: string, workDir: string): Promise<LinkImportSuccess>;
}

export type LookupResult = Array<{ address: string; family: number }>;
export type LookupFn = (hostname: string) => Promise<LookupResult>;

export interface LinkImporterOptions {
  maxBytes: number;
  maxRedirects: number;
  timeoutMs: number;
  lookup?: LookupFn;
  adapters?: LinkAdapter[];
}

const BLOCKED_SUFFIXES = [
  'localhost',
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.localdomain',
  '.intranet',
];

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

export function isBlockedHostname(hostname: string): boolean {
  const normalized = stripBrackets(hostname).toLowerCase().replace(/\.$/, '');
  if (!normalized) return true;
  return BLOCKED_SUFFIXES.some((suffix) => normalized === suffix || normalized.endsWith(suffix));
}

/** Throws LinkImportError unless the IP is a globally routable unicast address. */
export function assertPublicIp(address: string): void {
  const cleaned = stripBrackets(address).split('%')[0];
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(cleaned);
  } catch {
    throw new LinkImportError('URL_BLOCKED', '链接解析到了无法识别的 IP 地址，已拒绝访问。');
  }
  if (parsed.kind() === 'ipv6') {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) parsed = v6.toIPv4Address();
  }
  const range = parsed.range();
  if (range !== 'unicast') {
    throw new LinkImportError(
      'URL_BLOCKED',
      '出于安全考虑，localhost、内网、私有网络、保留地址及其他非公网地址不可访问。请改用本地文件。',
    );
  }
}

export const defaultLookup: LookupFn = async (hostname) => {
  const results = await dns.promises.lookup(stripBrackets(hostname), { all: true, verbatim: true });
  return results.map((item) => ({ address: item.address, family: item.family }));
};

function isPlatformHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return (
    h === 'youtube.com' ||
    h.endsWith('.youtube.com') ||
    h === 'youtu.be' ||
    h === 'bilibili.com' ||
    h.endsWith('.bilibili.com') ||
    h === 'b23.tv' ||
    h === 'bilibili.tv'
  );
}

export interface UrlValidation {
  url: URL;
  addresses: LookupResult;
}

/**
 * Structural validation + DNS resolution. Every resolved address must be
 * globally routable; a single private answer rejects the whole hostname.
 */
export async function validatePublicUrl(rawUrl: string, lookup: LookupFn = defaultLookup): Promise<UrlValidation> {
  const raw = String(rawUrl ?? '').trim();
  if (!raw || raw.length > 2048) {
    throw new LinkImportError('URL_INVALID', '链接为空或过长。请输入以 http:// 或 https:// 开头的完整视频直链。');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LinkImportError('URL_INVALID', '链接格式无效，请输入以 http:// 或 https:// 开头的完整链接。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LinkImportError('URL_PROTOCOL', '仅支持 http/https 链接；file:// 等本地协议以及其他协议已被拒绝。');
  }
  if (url.username || url.password) {
    throw new LinkImportError('URL_INVALID', '链接中不能包含用户名或密码。请使用公开可访问的链接。');
  }
  if (isBlockedHostname(url.hostname)) {
    throw new LinkImportError(
      'URL_BLOCKED',
      '出于安全考虑，localhost、内网或私有网络地址不可访问。请改用本地文件或公开视频直链。',
    );
  }

  const host = stripBrackets(url.hostname);
  if (net.isIP(host)) {
    assertPublicIp(host);
    return { url, addresses: [{ address: host, family: net.isIP(host) }] };
  }

  let addresses: LookupResult;
  try {
    addresses = await lookup(host);
  } catch {
    throw new LinkImportError('URL_DNS', '无法解析链接的域名，请检查链接是否正确，或改用本地文件。');
  }
  if (!addresses || addresses.length === 0) {
    throw new LinkImportError('URL_DNS', '链接的域名没有可用的公网地址，请检查链接或改用本地文件。');
  }
  for (const entry of addresses) assertPublicIp(entry.address);
  return { url, addresses };
}

function pinnedLookup(lookup: LookupFn) {
  return (hostname: string, options: { all?: boolean } | undefined, callback: (...args: unknown[]) => void) => {
    const cleanHost = stripBrackets(hostname);
    if (isBlockedHostname(cleanHost)) {
      callback(new LinkImportError('URL_BLOCKED', '重定向目标指向本地或私有网络，已拒绝访问。'));
      return;
    }
    if (net.isIP(cleanHost)) {
      try {
        assertPublicIp(cleanHost);
      } catch (error) {
        callback(error);
        return;
      }
      const family = net.isIP(cleanHost);
      if (options?.all) callback(null, [{ address: cleanHost, family }]);
      else callback(null, cleanHost, family);
      return;
    }
    lookup(cleanHost)
      .then((addresses) => {
        try {
          if (!addresses.length) throw new Error('no address');
          for (const entry of addresses) assertPublicIp(entry.address);
        } catch (error) {
          callback(error);
          return;
        }
        if (options?.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      })
      .catch((error) => callback(error));
  };
}

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function filenameFromUrl(url: URL, contentType: string | null): string {
  let basename = '';
  try {
    basename = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    basename = url.pathname.split('/').filter(Boolean).pop() ?? '';
  }
  let name = sanitizeDisplayName(basename || '网页视频', '网页视频').replace(/[<>:"/\\|?*]/g, '_');
  if (!/\.[a-zA-Z0-9]{1,8}$/.test(name)) {
    const mime = (contentType ?? '').split(';')[0].trim().toLowerCase();
    const extension =
      mime === 'video/mp4' ? '.mp4' : mime === 'video/webm' ? '.webm' : mime === 'video/quicktime' ? '.mov' : '';
    if (extension) name += extension;
  }
  return name;
}

function checkContentType(contentType: string | null): void {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!mime) return;
  if (mime.includes('mpegurl') || mime === 'application/vnd.apple.mpegurl') {
    throw new LinkImportError(
      'PLATFORM_HLS',
      '该链接是 HLS（.m3u8）播放列表，当前只支持单文件视频直链。请改用 MP4 / WebM 直链或本地文件。',
    );
  }
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('html') || mime.includes('xml')) {
    throw new LinkImportError(
      'URL_NOT_VIDEO',
      '链接返回的是网页或文本内容，不是可下载的视频直链。请改用视频文件直链或本地文件。',
    );
  }
  const allowed = mime.startsWith('video/') || mime === 'application/octet-stream' || mime === 'binary/octet-stream' || mime === 'application/mp4' || mime === 'application/ogg';
  if (!allowed) {
    throw new LinkImportError(
      'URL_NOT_VIDEO',
      `链接返回的内容类型为 ${mime}，不是可下载的视频。请提供视频直链或改用本地文件。`,
    );
  }
}

async function directDownload(
  startUrl: URL,
  workDir: string,
  options: { maxBytes: number; maxRedirects: number; timeoutMs: number; lookup: LookupFn },
): Promise<LinkImportSuccess> {
  const { maxBytes, maxRedirects, timeoutMs, lookup } = options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const destPath = path.join(workDir, `link-${randomUUID()}.download`);
  let current: URL = startUrl;
  let wroteFile = false;
  let totalBytes = 0;

  const cleanup = async () => {
    if (wroteFile) await fs.promises.unlink(destPath).catch(() => undefined);
  };

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (/\.m3u8$/i.test(current.pathname)) {
        throw new LinkImportError(
          'PLATFORM_HLS',
          '该链接是 HLS（.m3u8）播放列表，当前只支持单文件视频直链。请改用 MP4 / WebM 直链或本地文件。',
        );
      }
      const validated = await validatePublicUrl(current.href, lookup);
      current = validated.url;
      const agent = new Agent({
        connect: {
          lookup: pinnedLookup(lookup) as never,
        },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      let response;
      try {
        response = await request(current.href, {
          dispatcher: agent,
          signal: controller.signal,
          headers: {
            'user-agent': 'web-suixin/1.0 (local demo; public direct video only)',
            accept: 'video/*,application/octet-stream;q=0.8,*/*;q=0.5',
          },
        });
      } catch (error) {
        await agent.close().catch(() => undefined);
        if (controller.signal.aborted) {
          throw new LinkImportError('URL_TIMEOUT', `链接解析超时（最多 ${Math.round(timeoutMs / 1000)} 秒）。请稍后重试或改用本地文件。`);
        }
        throw new LinkImportError(
          'URL_NETWORK',
          `无法连接链接地址或连接被安全策略拦截：${error instanceof Error ? error.message : String(error)}。请改用本地文件。`,
        );
      }

      const status = response.statusCode;
      if (status >= 300 && status < 400 && status !== 304) {
        const location = headerValue(response.headers.location);
        await response.body.dump().catch(() => undefined);
        await agent.close().catch(() => undefined);
        if (!location) {
          throw new LinkImportError('URL_HTTP', `链接返回 HTTP ${status}，但没有提供重定向目标。`);
        }
        if (hop === maxRedirects) {
          throw new LinkImportError('URL_REDIRECT_LIMIT', `链接重定向次数过多（最多 ${maxRedirects} 次），已停止解析。`);
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new LinkImportError('URL_INVALID', '链接的重定向目标格式无效。');
        }
        // Validate before following: rejects file://, private hosts and private DNS answers.
        await validatePublicUrl(next.href, lookup);
        current = next;
        continue;
      }

      if (status !== 200) {
        await response.body.dump().catch(() => undefined);
        await agent.close().catch(() => undefined);
        throw new LinkImportError('URL_HTTP', `视频链接返回 HTTP ${status}，无法下载。请确认链接公开可访问，或改用本地文件。`);
      }

      const contentType = headerValue(response.headers['content-type']);
      checkContentType(contentType);
      const contentLengthRaw = headerValue(response.headers['content-length']);
      const declaredLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await response.body.dump().catch(() => undefined);
        await agent.close().catch(() => undefined);
        throw new LinkImportError(
          'URL_TOO_LARGE',
          `链接文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB），已拒绝下载。请改用本地文件。`,
        );
      }

      const file = fs.createWriteStream(destPath, { flags: 'wx' });
      wroteFile = true;
      try {
        for await (const chunk of response.body) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          totalBytes += buffer.length;
          if (totalBytes > maxBytes) {
            throw new LinkImportError(
              'URL_TOO_LARGE',
              `链接文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB），已中止下载。请改用本地文件。`,
            );
          }
          if (!file.write(buffer)) await new Promise<void>((resolve) => file.once('drain', resolve));
        }
        await new Promise<void>((resolve, reject) => {
          file.end(() => resolve());
          file.once('error', reject);
        });
      } catch (error) {
        file.destroy();
        if (error instanceof LinkImportError) throw error;
        if (controller.signal.aborted) {
          throw new LinkImportError('URL_TIMEOUT', `链接解析超时（最多 ${Math.round(timeoutMs / 1000)} 秒）。请稍后重试或改用本地文件。`);
        }
        throw new LinkImportError(
          'URL_NETWORK',
          `下载链接内容中断：${error instanceof Error ? error.message : String(error)}。请改用本地文件。`,
        );
      } finally {
        await agent.close().catch(() => undefined);
      }

      const stat = await fs.promises.stat(destPath);
      if (stat.size <= 0) {
        throw new LinkImportError('URL_NOT_VIDEO', '链接下载到的文件为空，无法识别为视频。请改用本地文件。');
      }
      return {
        filePath: destPath,
        originalName: filenameFromUrl(current, contentType),
        sourceUrl: current.href,
      };
    }
    throw new LinkImportError('URL_REDIRECT_LIMIT', `链接重定向次数过多（最多 ${maxRedirects} 次），已停止解析。`);
  } catch (error) {
    await cleanup();
    if (error instanceof LinkImportError) throw error;
    if (controller.signal.aborted) {
      throw new LinkImportError('URL_TIMEOUT', `链接解析超时（最多 ${Math.round(timeoutMs / 1000)} 秒）。请稍后重试或改用本地文件。`);
    }
    throw new LinkImportError(
      'URL_NETWORK',
      `链接解析失败：${error instanceof Error ? error.message : String(error)}。请改用本地文件。`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

export function createDefaultLinkImporter(options: LinkImporterOptions): LinkImporter {
  const { maxBytes, maxRedirects, timeoutMs, adapters = [] } = options;
  const lookup = options.lookup ?? defaultLookup;

  return {
    async importFromUrl(rawUrl: string, workDir: string): Promise<LinkImportSuccess> {
      const { url } = await validatePublicUrl(rawUrl, lookup);

      for (const adapter of adapters) {
        let matches = false;
        try {
          matches = await adapter.canHandle(url);
        } catch {
          matches = false;
        }
        if (!matches) continue;
        let result: LinkImportSuccess;
        try {
          result = await adapter.import({ url, workDir, maxBytes, timeoutMs });
        } catch (error) {
          if (error instanceof LinkImportError) throw error;
          throw new LinkImportError(
            'ADAPTER_FAILED',
            `链接适配器「${adapter.name}」处理失败：${error instanceof Error ? error.message : String(error)}。请改用本地文件。`,
          );
        }
        const resolved = path.resolve(result.filePath);
        const root = path.resolve(workDir) + path.sep;
        if (!resolved.startsWith(root)) {
          throw new LinkImportError('ADAPTER_FAILED', '链接适配器返回了不允许的文件路径，已拒绝。');
        }
        let stat;
        try {
          stat = await fs.promises.stat(resolved);
        } catch {
          throw new LinkImportError('ADAPTER_FAILED', '链接适配器没有生成可用的文件。请改用本地文件。');
        }
        if (!stat.isFile() || stat.size <= 0) {
          throw new LinkImportError('ADAPTER_FAILED', '链接适配器返回了空文件。请改用本地文件。');
        }
        if (stat.size > maxBytes) {
          throw new LinkImportError('URL_TOO_LARGE', '链接适配器下载的文件超过大小上限，已拒绝。请改用本地文件。');
        }
        return {
          filePath: resolved,
          originalName: sanitizeDisplayName(result.originalName, '网页视频'),
          sourceUrl: result.sourceUrl || url.href,
        };
      }

      if (isPlatformHost(url.hostname)) {
        throw new LinkImportError(
          'PLATFORM_UNSUPPORTED',
          '当前环境未启用 YouTube / Bilibili 页面解析（未检测到可用的平台适配器）。请改用公开视频直链或本地文件。',
        );
      }
      return directDownload(url, workDir, { maxBytes, maxRedirects, timeoutMs, lookup });
    },
  };
}
