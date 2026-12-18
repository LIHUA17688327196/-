import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LinkImportError,
  assertPublicIp,
  createDefaultLinkImporter,
  validatePublicUrl,
  type LinkAdapter,
  type LookupFn,
} from '../../server/links.js';
import { fixturePaths } from '../helpers/fixtures.js';

const PUBLIC_IP = { address: '93.184.216.34', family: 4 };
const lookupPublic: LookupFn = async () => [PUBLIC_IP];
const lookupPrivate: LookupFn = async () => [{ address: '10.0.0.7', family: 4 }];

describe('link SSRF guard', () => {
  it.each([
    ['file:///etc/passwd', 'URL_PROTOCOL'],
    ['ftp://example.com/video.mp4', 'URL_PROTOCOL'],
    ['javascript:alert(1)', 'URL_PROTOCOL'],
    ['not a url', 'URL_INVALID'],
    ['https://user:pass@example.com/video.mp4', 'URL_INVALID'],
    ['http://localhost:8787/video.mp4', 'URL_BLOCKED'],
    ['http://sub.localhost/video.mp4', 'URL_BLOCKED'],
    ['http://printer.local/video.mp4', 'URL_BLOCKED'],
    ['http://127.0.0.1/video.mp4', 'URL_BLOCKED'],
    ['http://10.1.2.3/video.mp4', 'URL_BLOCKED'],
    ['http://172.16.10.2/video.mp4', 'URL_BLOCKED'],
    ['http://192.168.1.10/video.mp4', 'URL_BLOCKED'],
    ['http://169.254.169.254/latest/meta-data', 'URL_BLOCKED'],
    ['http://100.64.1.1/video.mp4', 'URL_BLOCKED'],
    ['http://0.0.0.0/video.mp4', 'URL_BLOCKED'],
    ['http://[::1]/video.mp4', 'URL_BLOCKED'],
    ['http://[fc00::1]/video.mp4', 'URL_BLOCKED'],
    ['http://[fe80::1]/video.mp4', 'URL_BLOCKED'],
    ['http://[::ffff:127.0.0.1]/video.mp4', 'URL_BLOCKED'],
    ['http://2130706433/video.mp4', 'URL_BLOCKED'],
  ])('rejects %s with %s', async (input, code) => {
    await expect(validatePublicUrl(input, lookupPublic)).rejects.toMatchObject({ code });
  });

  it('rejects a domain that resolves to a private or mixed public/private answer', async () => {
    await expect(validatePublicUrl('https://cdn.example.test/video.mp4', lookupPrivate)).rejects.toMatchObject({
      code: 'URL_BLOCKED',
    });
    await expect(
      validatePublicUrl('https://cdn.example.test/video.mp4', async () => [
        PUBLIC_IP,
        { address: '192.168.0.4', family: 4 },
      ]),
    ).rejects.toMatchObject({ code: 'URL_BLOCKED' });
  });

  it('accepts a public http/https direct URL after DNS validation', async () => {
    const result = await validatePublicUrl('https://media.example.test/path/clip%20one.mp4?x=1', lookupPublic);
    expect(result.url.hostname).toBe('media.example.test');
    expect(result.addresses).toEqual([PUBLIC_IP]);
    await expect(validatePublicUrl('http://1.1.1.1/video.mp4')).resolves.toMatchObject({
      addresses: [{ address: '1.1.1.1', family: 4 }],
    });
  });

  it('maps every non-unicast IP range to a block', () => {
    for (const address of ['10.0.0.1', '127.0.0.1', '169.254.1.1', '224.0.0.1', '255.255.255.255', '::', 'ff02::1']) {
      expect(() => assertPublicIp(address)).toThrowError(LinkImportError);
    }
    expect(() => assertPublicIp('8.8.8.8')).not.toThrow();
    expect(() => assertPublicIp('2606:4700:4700::1111')).not.toThrow();
  });
});

describe('controllable link adapters with a local HTTP test service', () => {
  let server: Server;
  let port = 0;
  let workDir = '';
  const fixtureBytes = () => fs.readFileSync(fixturePaths().color);

  beforeAll(async () => {
    workDir = path.resolve('.tmp', 'unit-links', randomUUID());
    fs.mkdirSync(workDir, { recursive: true });
    server = createServer((request, response) => {
      if (request.url === '/clip.mp4') {
        const bytes = fixtureBytes();
        response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(bytes.length) });
        response.end(bytes);
        return;
      }
      if (request.url === '/redirect-private') {
        response.writeHead(302, { location: 'http://127.0.0.1/secret.mp4' });
        response.end();
        return;
      }
      response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('bad gateway');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    port = address.port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const adapterFor = (localPath: string, downloadAdapter = true): LinkAdapter => ({
    name: '本地 HTTP 测试适配器',
    canHandle: (url) => url.hostname === 'media.example.test',
    async import({ url, workDir: destination, maxBytes }) {
      const response = await fetch(`http://127.0.0.1:${port}${url.pathname}`);
      if (!response.ok) throw new Error(`本地测试服务返回 HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > maxBytes) {
        // Let the importer's own post-adapter size guard do its job.
      }
      const filePath = path.join(destination, `adapter-${randomUUID()}.mp4`);
      fs.writeFileSync(filePath, bytes);
      return {
        filePath: downloadAdapter ? filePath : localPath,
        originalName: 'clip.mp4',
        sourceUrl: url.href,
      };
    },
  });

  const adapterImporter = (adapter: LinkAdapter, maxBytes = 50 * 1024 * 1024) =>
    createDefaultLinkImporter({
      maxBytes,
      maxRedirects: 3,
      timeoutMs: 10_000,
      lookup: lookupPublic,
      adapters: [adapter],
    });

  it('downloads a fixture through the adapter and local HTTP server (success path)', async () => {
    const importer = adapterImporter(adapterFor('unused'));
    const result = await importer.importFromUrl('http://media.example.test/clip.mp4', workDir);
    expect(result.originalName).toBe('clip.mp4');
    expect(result.sourceUrl).toBe('http://media.example.test/clip.mp4');
    expect(path.resolve(result.filePath).startsWith(path.resolve(workDir) + path.sep)).toBe(true);
    expect(fs.readFileSync(result.filePath).equals(fixtureBytes())).toBe(true);
  });

  it('returns a readable adapter failure without claiming success (failure path)', async () => {
    const importer = adapterImporter(adapterFor('unused'));
    let caught: unknown;
    try {
      await importer.importFromUrl('http://media.example.test/upstream-502.mp4', workDir);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LinkImportError);
    expect(caught).toMatchObject({ code: 'ADAPTER_FAILED' });
    expect((caught as Error).message).toContain('本地测试服务返回 HTTP 502');
    expect((caught as Error).message).toContain('请改用本地文件');
  });

  it('rejects adapter results outside the scratch directory and oversized results', async () => {
    const outside = path.resolve('.tmp', 'unit-links', `outside-${randomUUID()}.mp4`);
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, 'not part of this project');
    const outsideImporter = adapterImporter(adapterFor(outside, false));
    await expect(outsideImporter.importFromUrl('http://media.example.test/clip.mp4', workDir)).rejects.toMatchObject({
      code: 'ADAPTER_FAILED',
    });
    fs.unlinkSync(outside);

    const tinyLimitImporter = adapterImporter(adapterFor('unused'), 16);
    await expect(tinyLimitImporter.importFromUrl('http://media.example.test/clip.mp4', workDir)).rejects.toMatchObject({
      code: 'URL_TOO_LARGE',
    });
  });

  it('validates a redirect target before an adapter could follow it', async () => {
    // The built-in downloader follows redirects manually. This verifies the guard primitive it applies per hop.
    await expect(validatePublicUrl(`http://127.0.0.1:${port}/secret.mp4`, lookupPublic)).rejects.toMatchObject({
      code: 'URL_BLOCKED',
    });
    const importer = createDefaultLinkImporter({ maxBytes: 1_000_000, maxRedirects: 2, timeoutMs: 1000, lookup: lookupPublic });
    await expect(importer.importFromUrl('https://www.youtube.com/watch?v=demo', workDir)).rejects.toMatchObject({
      code: 'PLATFORM_UNSUPPORTED',
    });
    await expect(importer.importFromUrl('https://www.bilibili.com/video/BV1xx', workDir)).rejects.toMatchObject({
      code: 'PLATFORM_UNSUPPORTED',
    });
  });
});
