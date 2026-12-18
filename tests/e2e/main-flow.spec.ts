import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { fixturePaths } from '../helpers/fixtures.js';
import { probeFile } from '../helpers/api.js';
import {
  addOptionalNode,
  addSegmentAt,
  assertNoValidationErrors,
  chooseRadio,
  configureSegment,
  openApp,
  selectNode,
  uploadFixture,
  waitForFinished,
} from './helpers.js';

const fixtures = fixturePaths();

test.describe('主流程：本地素材 → 手选区间 → 整批节点 → 真实运行 → 交付', () => {
  test('three intervals, both optional nodes, two-at-a-time real encoding, playable previews, real downloads and no refresh recovery', async ({ page }, testInfo) => {
    await openApp(page);
    await expect(page.locator('.pipeline-node')).toHaveCount(4);
    await expect(page.locator('.timeline')).toHaveCount(0);

    // 1) Local upload is the guaranteed path; metadata, preview and real frames appear.
    await uploadFixture(page, fixtures.long, '演示 素材.mp4');
    await expect(page.locator('.filmstrip img')).toHaveCount(12);
    await expect
      .poll(
        async () =>
          page.locator('.filmstrip img').evaluateAll((images) =>
            images.filter((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0).length,
          ),
        { timeout: 15_000 },
      )
      .toBe(12);
    await page.waitForFunction(() => {
      const video = document.querySelector('.preview-frame video') as HTMLVideoElement | null;
      return Boolean(video && Number.isFinite(video.duration) && video.duration > 13.5 && video.readyState >= 1);
    });

    await selectNode(page, '解析与预览');
    await expect(page.locator('.inspector')).toContainText('1920×1080');
    await expect(page.locator('.inspector')).toContainText('30 fps');
    await expect(page.locator('.inspector')).toContainText('H.264');
    await expect(page.locator('.inspector')).toContainText('AAC');
    await expect(page.locator('.inspector')).toContainText('1920×1080');

    // 2) Manually mark three non-overlapping intervals on the real timeline.
    await selectNode(page, '标记片段');
    await addSegmentAt(page, 0.25);
    await configureSegment(page, 1, { name: '临海开场', start: 0.3, end: 4.5 });
    await addSegmentAt(page, 4.8);
    await configureSegment(page, 2, { name: '街角漫步', start: 4.8, end: 9.0 });
    await addSegmentAt(page, 9.3);
    await configureSegment(page, 3, { name: '落日收尾', start: 9.3, end: 13.5 });
    await assertNoValidationErrors(page);
    await expect(page.locator('[data-testid="segment-card"]')).toHaveCount(3);
    await expect(page.locator('.run-state__label')).toHaveText('待运行');
    await expect(page.locator('.pipeline-node').filter({ hasText: '标记片段' })).toContainText('3 个区间');
    await expect(page.getByLabel('片段 02 名称')).toHaveValue('街角漫步');

    // 3) Add both optional nodes; the canvas inserts them in the one legal place.
    await addOptionalNode(page, 'output');
    await addOptionalNode(page, 'audio');
    await expect(page.locator('.pipeline-node')).toHaveCount(6);
    await expect(page.locator('.pipeline-node__name')).toHaveText(['素材导入', '解析与预览', '标记片段', '输出规格', '提取音频', '导出交付']);
    await expect(page.getByTestId('add-node-output')).toBeDisabled();
    await expect(page.getByTestId('add-node-audio')).toBeDisabled();

    await selectNode(page, '输出规格');
    await chooseRadio(page, 'output-resolution-720p');
    await chooseRadio(page, 'output-bitrate-4');
    await expect(page.locator('.inspector')).toContainText('1280 × 720');
    await expect(page.locator('.inspector')).toContainText('目标');
    await selectNode(page, '提取音频');
    await expect(page.getByTestId('audio-mode-with-video')).toBeChecked();
    await expect(page.getByTestId('audio-format-mp3')).toBeChecked();
    await expect(page.locator('.pipeline-node').filter({ hasText: '输出规格' })).toContainText('720p');
    await expect(page.locator('.pipeline-node').filter({ hasText: '提取音频' })).toContainText('保留视频 + 音频');

    // 4) Run. While real FFmpeg jobs are active: 2 processing, 1 queued, active edge, beforeunload guard.
    await page.getByRole('button', { name: '运行流水线' }).click();
    await expect(page.locator('.run-state')).toHaveClass(/run-state--running/);
    const unloadPrevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(unloadPrevented).toBe(true);

    const board = async () =>
      page.evaluate(() => {
        const groups = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="task-group"]'));
        return {
          processing: groups.filter((group) => group.dataset.taskStatus === 'processing').length,
          queued: groups.filter((group) => group.dataset.taskStatus === 'queued').length,
          success: groups.filter((group) => group.dataset.taskStatus === 'success').length,
          failed: groups.filter((group) => group.dataset.taskStatus === 'failed').length,
          activeEdges: document.querySelectorAll('.flow-edge--active').length,
          percents: Array.from(document.querySelectorAll('.task-progress__value'))
            .map((node) => node.textContent ?? '')
            .filter((text) => text.includes('%')),
        };
      });

    await expect.poll(async () => {
      const state = await board();
      return `${state.processing}/${state.queued}`;
    }, { timeout: 12_000, intervals: [60, 100, 140] }).toBe('2/1');
    const runningBoard = await board();
    expect(runningBoard.activeEdges).toBeGreaterThan(0);
    expect(runningBoard.success).toBeLessThan(3);
    await expect(page.locator('.pipeline-node.status-running .node-progress').first()).toBeVisible();
    await expect(page.getByTestId('zip-download')).toHaveCount(0);

    await waitForFinished(page, 'success', 120_000);
    const unloadAfter = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(unloadAfter).toBe(false);

    // 5) Final canvas + delivery reflect the real success of all three tasks and six files.
    await expect(page.locator('.run-state__label')).toHaveText('全部完成');
    await expect(page.locator('.pipeline-node.status-success')).toHaveCount(6);
    await expect(page.locator('.flow-edge--active')).toHaveCount(0);
    await expect(page.locator('.delivery-summary')).toContainText('全部完成');
    await expect(page.locator('.delivery-summary')).toContainText('全部 3 个片段通过校验，交付 6 个文件');
    await expect(page.locator('[data-testid="task-group"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="task-group"][data-task-status="success"]')).toHaveCount(3);
    await expect(page.locator('[data-testid="artifact-row"]')).toHaveCount(6);
    await expect(page.locator('.artifact-row--video')).toHaveCount(3);
    await expect(page.locator('.artifact-row--audio')).toHaveCount(3);
    const names = await page.locator('.artifact-title span').allInnerTexts();
    expect(names.sort()).toEqual(
      [
        '演示 素材_01_临海开场_video.mp4',
        '演示 素材_01_临海开场_audio.mp3',
        '演示 素材_02_街角漫步_video.mp4',
        '演示 素材_02_街角漫步_audio.mp3',
        '演示 素材_03_落日收尾_video.mp4',
        '演示 素材_03_落日收尾_audio.mp3',
      ].sort(),
    );

    // 6) Inline HTML video really plays (muted), and audio metadata is readable for playback.
    const video = page.locator('.artifact-row--video video').first();
    await expect.poll(async () => video.evaluate((element) => (element as HTMLVideoElement).readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    const videoInfo = await video.evaluate(async (element) => {
      const v = element as HTMLVideoElement;
      v.muted = true;
      v.currentTime = 0;
      let playError: string | null = null;
      try {
        await v.play();
      } catch (error) {
        playError = String(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 550));
      const time = v.currentTime;
      v.pause();
      return { playError, time, width: v.videoWidth, height: v.videoHeight, duration: v.duration, readyState: v.readyState };
    });
    expect(videoInfo.playError).toBeNull();
    expect(videoInfo.time).toBeGreaterThan(0.1);
    expect(videoInfo.width).toBe(1280);
    expect(videoInfo.height).toBe(720);
    expect(videoInfo.duration).toBeGreaterThan(4.0);
    expect(videoInfo.duration).toBeLessThan(4.5);

    const audio = page.locator('.artifact-row--audio audio').first();
    await expect.poll(async () => audio.evaluate((element) => (element as HTMLAudioElement).readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    const audioDuration = await audio.evaluate((element) => (element as HTMLAudioElement).duration);
    expect(audioDuration).toBeGreaterThan(4.0);
    expect(audioDuration).toBeLessThan(4.8);

    // 7) Single artifact download points at the real, ffprobe-readable file.
    const [artifactDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.artifact-row--video [data-testid="artifact-download"]').first().click(),
    ]);
    expect(artifactDownload.suggestedFilename()).toBe('演示 素材_01_临海开场_video.mp4');
    const savedVideo = testInfo.outputPath('downloads', 'first-video.mp4');
    fs.mkdirSync(path.dirname(savedVideo), { recursive: true });
    await artifactDownload.saveAs(savedVideo);
    expect(fs.statSync(savedVideo).size).toBeGreaterThan(10_000);
    const downloadedProbe = probeFile(savedVideo);
    const downloadedVideo = downloadedProbe.streams.find((stream) => stream.codec_type === 'video');
    expect(downloadedVideo).toMatchObject({ codec_name: 'h264', width: 1280, height: 720 });
    expect(downloadedProbe.streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('aac');

    // 8) ZIP download contains only the real successful artifacts (all six).
    await expect(page.getByTestId('zip-download')).toContainText('下载全部成功产物');
    const [zipDownload] = await Promise.all([page.waitForEvent('download'), page.getByTestId('zip-download').click()]);
    expect(zipDownload.suggestedFilename()).toBe('演示 素材_交付_全部完成.zip');
    const savedZip = testInfo.outputPath('downloads', 'delivery.zip');
    fs.mkdirSync(path.dirname(savedZip), { recursive: true });
    await zipDownload.saveAs(savedZip);
    const zipEntries = unzipSync(new Uint8Array(fs.readFileSync(savedZip)));
    expect(Object.keys(zipEntries).sort()).toEqual(names.sort());
    for (const bytes of Object.values(zipEntries)) expect(bytes.byteLength).toBeGreaterThan(10_000);

    // 9) Refresh loses the project by design: no localStorage restore, new empty session.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('.pipeline-node')).toHaveCount(4, { timeout: 20_000 });
    await expect(page.locator('.timeline')).toHaveCount(0);
    await expect(page.locator('.run-state__label')).toHaveText('等待导入素材');
    await expect(page.locator('.inspector')).toContainText('拖入视频，或点击选择文件');
    await expect(page.getByText('本地素材已导入')).toHaveCount(0);
    await expect(page.locator('.filmstrip img')).toHaveCount(0);
  });
});
