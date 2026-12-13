'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const workstationDir = path.resolve(__dirname, '..');
const rendererHtml = path.join(workstationDir, 'out', 'renderer', 'index.html');
const outputDir = path.join(workstationDir, 'out', 'visual-audit');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForPaint(win, settleMs = 260) {
  await win.webContents.executeJavaScript(`
    new Promise((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => setTimeout(resolve, ${settleMs})),
      ),
    )
  `);
  win.webContents.invalidate();
  await delay(60);
}

async function capture(win, filename, settleMs = 260) {
  await waitForPaint(win, settleMs);
  // Capture twice on hidden Windows BrowserWindow to guarantee the compositor
  // has flushed the latest frame rather than the previous cached surface.
  await win.webContents.capturePage();
  await delay(40);
  const image = await win.webContents.capturePage();
  const fullPath = path.join(outputDir, filename);
  fs.writeFileSync(fullPath, image.toPNG());
  return fullPath;
}

async function runAudit() {
  fs.mkdirSync(outputDir, { recursive: true });

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    useContentSize: true,
    backgroundColor: '#090a0d',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#090a0d',
      symbolColor: '#8c94a8',
      height: 38,
    },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'visual-verify-preload.cjs'),
    },
  });

  const checks = [];
  const record = (name, pass, detail) => {
    checks.push({ name, pass, detail });
    const icon = pass ? 'PASS' : 'FAIL';
    console.log(`[${icon}] ${name}: ${detail}`);
  };

  try {
    await win.loadFile(rendererHtml);
    await win.webContents.executeJavaScript(`
      (async () => {
        await document.fonts.ready;
        const deadline = Date.now() + 8000;
        while (!document.querySelector('.project-empty-state') && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 30));
        }
      })()
    `);

    // 1. Check Inter font loading
    const fontInfo = await win.webContents.executeJavaScript(`
      (() => {
        const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
        const computed = getComputedStyle(document.body).fontFamily;
        return { loaded: [...new Set(loaded)], computed };
      })()
    `);
    const interLoaded = fontInfo.loaded.some((f) =>
      f.toLowerCase().includes('inter'),
    );
    record(
      'font-inter-loaded',
      interLoaded,
      `loaded=[${fontInfo.loaded.join(', ')}] body="${fontInfo.computed}"`,
    );

    // Capture 01: Empty state
    await capture(win, '01-empty-state.png');

    // Open project via real UI button click
    await win.webContents.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 6000;
        while (Date.now() < deadline) {
          const btn = document.querySelector('.project-empty-state__secondary');
          if (btn && !btn.disabled) {
            btn.click();
            break;
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        const tlDeadline = Date.now() + 8000;
        while (!document.querySelector('.arrangement-map__track') && Date.now() < tlDeadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
      })()
    `);
    await delay(250);

    // Capture 02: Studio Stable
    await capture(win, '02-studio-stable.png');

    // 2. Check 3-column top header alignment (brand-lockup, project-header, agent-chat__header)
    const headerAlignment = await win.webContents.executeJavaScript(`
      (() => {
        const left = document.querySelector('.brand-lockup')?.getBoundingClientRect();
        const center = document.querySelector('.project-header')?.getBoundingClientRect();
        const right = document.querySelector('.agent-chat__header')?.getBoundingClientRect();
        if (!left || !center || !right) return { ok: false, reason: 'missing header element' };
        const maxBottomDiff = Math.max(
          Math.abs(left.bottom - center.bottom),
          Math.abs(center.bottom - right.bottom),
          Math.abs(left.bottom - right.bottom),
        );
        const maxTopDiff = Math.max(
          Math.abs(left.top - center.top),
          Math.abs(center.top - right.top),
          Math.abs(left.top - right.top),
        );
        return {
          ok: maxBottomDiff <= 1.5 && maxTopDiff <= 1.5,
          left: { top: left.top, bottom: left.bottom },
          center: { top: center.top, bottom: center.bottom },
          right: { top: right.top, bottom: right.bottom },
          maxTopDiff,
          maxBottomDiff,
        };
      })()
    `);
    record(
      'three-column-header-alignment',
      headerAlignment.ok,
      JSON.stringify(headerAlignment),
    );

    // 3. Check playhead & ruler alignment with clip lanes
    const playheadAlignment = await win.webContents.executeJavaScript(`
      (() => {
        const ruler = document.querySelector('.arrangement-map__ruler-track')?.getBoundingClientRect();
        const clips = document.querySelector('.arrangement-map__clips')?.getBoundingClientRect();
        const playhead = document.querySelector('.arrangement-map__playhead')?.getBoundingClientRect();
        if (!ruler || !clips || !playhead) return { ok: false, reason: 'missing timeline element' };
        const rulerClipsDiff = Math.abs(ruler.left - clips.left);
        const playheadDiff = Math.abs(playhead.left - clips.left);
        return {
          ok: rulerClipsDiff <= 2 && playheadDiff <= 2,
          rulerLeft: Math.round(ruler.left * 10) / 10,
          clipsLeft: Math.round(clips.left * 10) / 10,
          playheadLeft: Math.round(playhead.left * 10) / 10,
          rulerClipsDiff: Math.round(rulerClipsDiff * 10) / 10,
          playheadDiff: Math.round(playheadDiff * 10) / 10,
        };
      })()
    `);
    record(
      'timeline-playhead-alignment',
      playheadAlignment.ok,
      JSON.stringify(playheadAlignment),
    );

    // 3b. Check pure MIDI pitch note previews render visibly inside clips (no waveform)
    const clipPreviewCheck = await win.webContents.executeJavaScript(`
      (() => {
        const svgs = [...document.querySelectorAll('.clip-music-preview__svg')];
        const noteRects = document.querySelectorAll('.clip-music-preview__note').length;
        const waveformPaths = document.querySelectorAll('.clip-music-preview__svg path').length;
        const sized = svgs.every((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 20 && r.height > 20;
        });
        return {
          ok: svgs.length >= 6 && noteRects > 50 && waveformPaths === 0 && sized,
          svgCount: svgs.length,
          noteRects,
          waveformPaths,
          sized,
        };
      })()
    `);
    record(
      'clip-music-preview-rendered',
      clipPreviewCheck.ok,
      JSON.stringify(clipPreviewCheck),
    );

    // 4. Open Project Overflow Menu (...) and run REAL occlusion hit-test via elementFromPoint!
    await win.webContents.executeJavaScript(`
      (() => {
        const trigger = document.querySelector('.project-menu__trigger');
        if (trigger) trigger.click();
      })()
    `);
    await delay(160);
    await capture(win, '03-project-menu-open.png');

    const menuOcclusion = await win.webContents.executeJavaScript(`
      (() => {
        const dropdown = document.querySelector('.project-menu__dropdown');
        if (!dropdown) return { ok: false, reason: 'dropdown not rendered' };
        const items = [...dropdown.querySelectorAll('[role="menuitem"]')];
        const results = items.map((item) => {
          const r = item.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const hit = document.elementFromPoint(cx, cy);
          const unobstructed = hit !== null && (hit === item || item.contains(hit));
          const inViewport =
            r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
          return {
            label: item.textContent?.trim(),
            rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
            hitTag: hit ? hit.tagName + '.' + (hit.className || '') : 'null',
            unobstructed,
            inViewport,
          };
        });
        return {
          ok: results.length === 3 && results.every((x) => x.unobstructed && x.inViewport),
          items: results,
        };
      })()
    `);
    record(
      'project-menu-unobstructed-hittest',
      menuOcclusion.ok,
      JSON.stringify(menuOcclusion),
    );

    // Close menu
    await win.webContents.executeJavaScript(`
      (() => {
        const trigger = document.querySelector('.project-menu__trigger');
        if (trigger && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
      })()
    `);
    await delay(100);

    // 5. Interactive Playhead Scrubbing test (real pointer drag across ruler)
    const scrubResult = await win.webContents.executeJavaScript(`
      (async () => {
        const ruler = document.querySelector('.arrangement-map__ruler-track');
        if (!ruler) return { ok: false, reason: 'ruler missing' };
        const rect = ruler.getBoundingClientRect();
        const before = Number(ruler.getAttribute('aria-valuenow') ?? '0');
        const targetX = rect.left + rect.width * 0.5;
        const targetY = rect.top + rect.height / 2;
        ruler.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: rect.left + rect.width * 0.25, clientY: targetY }));
        await new Promise((r) => setTimeout(r, 80));
        ruler.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 1, clientX: targetX, clientY: targetY }));
        await new Promise((r) => setTimeout(r, 80));
        const duringDrag = Number(ruler.getAttribute('aria-valuenow') ?? '0');
        ruler.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: targetX, clientY: targetY }));
        await new Promise((r) => setTimeout(r, 120));
        const after = Number(ruler.getAttribute('aria-valuenow') ?? '0');
        return {
          ok: duringDrag > before && Math.abs(duringDrag - 7680) < 250 && after > before,
          before,
          duringDrag,
          after,
        };
      })()
    `);
    record(
      'interactive-playhead-scrubbing',
      scrubResult.ok,
      JSON.stringify(scrubResult),
    );

    // 6. Open Tone Console preset browser and capture 04
    await win.webContents.executeJavaScript(`
      (() => {
        const pill = document.querySelector('.tone-console-dock__pill');
        if (pill) pill.click();
      })()
    `);
    await delay(100);
    await win.webContents.executeJavaScript(`
      (() => {
        const presetTrigger = document.querySelector('.tone-console__profile button[aria-expanded]');
        if (presetTrigger) presetTrigger.click();
      })()
    `);
    await capture(win, '04-tone-console-expanded.png');

    // Close preset browser, collapse Tone Console, trigger Candidate Ready, capture 05
    await win.webContents.executeJavaScript(`
      (() => {
        const closeBtn = document.querySelector('.tone-console__close-btn');
        if (closeBtn) closeBtn.click();
        window.__visualAudit?.setCandidateReady(true);
      })()
    `);
    await delay(200);
    await capture(win, '05-candidate-review.png');

    // Verify Candidate Stage does not overlap ArrangementMap
    const candidateOverlap = await win.webContents.executeJavaScript(`
      (() => {
        const stage = document.querySelector('.candidate-stage')?.getBoundingClientRect();
        const map = document.querySelector('.arrangement-map')?.getBoundingClientRect();
        if (!stage || !map) return { ok: false, reason: 'missing stage or map' };
        return {
          ok: stage.bottom <= map.top + 1 && map.height >= 260,
          stageBottom: Math.round(stage.bottom),
          mapTop: Math.round(map.top),
          mapHeight: Math.round(map.height),
        };
      })()
    `);
    record(
      'candidate-stage-no-overlap',
      candidateOverlap.ok,
      JSON.stringify(candidateOverlap),
    );

    // 6a. Switch Candidate -> Current in CandidateStage and verify real SpessaSynth + UI update
    const auditionToggleResult = await win.webContents.executeJavaScript(`
      (async () => {
        const getButtons = () => {
          const group = document.querySelector('[aria-label="Candidate audition"]');
          if (!group) return {};
          const buttons = [...group.querySelectorAll('button')];
          return {
            current: buttons.find((b) => b.textContent?.trim() === 'Current'),
            candidate: buttons.find((b) => b.textContent?.trim() === 'Candidate'),
          };
        };
        const statusText = () =>
          document.querySelector('.project-header__actions span[data-tone]')?.textContent?.trim();

        const b1 = getButtons();
        if (!b1.candidate || !b1.current) return { ok: false, reason: 'missing audition buttons' };
        b1.candidate.click();
        const deadline1 = Date.now() + 5000;
        while (Date.now() < deadline1 && statusText() !== 'Candidate · Preview') {
          await new Promise((r) => setTimeout(r, 40));
        }
        const afterCandidate = {
          status: statusText(),
          candidatePressed: getButtons().candidate?.getAttribute('aria-pressed'),
          currentPressed: getButtons().current?.getAttribute('aria-pressed'),
          currentDisabled: getButtons().current?.disabled,
        };

        getButtons().current?.click();
        const deadline2 = Date.now() + 5000;
        while (Date.now() < deadline2 && statusText() !== 'Current · Clean') {
          await new Promise((r) => setTimeout(r, 40));
        }
        const afterCurrent = {
          status: statusText(),
          candidatePressed: getButtons().candidate?.getAttribute('aria-pressed'),
          currentPressed: getButtons().current?.getAttribute('aria-pressed'),
        };

        return {
          ok:
            afterCandidate.status === 'Candidate · Preview' &&
            afterCandidate.candidatePressed === 'true' &&
            afterCurrent.status === 'Current · Clean' &&
            afterCurrent.currentPressed === 'true',
          afterCandidate,
          afterCurrent,
        };
      })()
    `);
    record(
      'candidate-to-current-audition-switch',
      auditionToggleResult.ok,
      JSON.stringify(auditionToggleResult),
    );

    // 6b. Send an Agent message into an already-populated chat thread and verify
    // it is neither swallowed nor pushed out of view when .agent-progress mounts.
    const sentPromptText =
      'Lift the guitar melody slightly in bars 3–4 with a warmer tone.';
    await win.webContents.executeJavaScript(`
      (async () => {
        window.__visualAudit?.setCandidateReady(false);
        const textarea = document.querySelector('.agent-composer textarea');
        if (!textarea) return;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value',
        )?.set;
        setter?.call(textarea, ${JSON.stringify(sentPromptText)});
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));
        const sendBtn = document.querySelector('button[aria-label="Send musical request"]');
        if (sendBtn && !sendBtn.disabled) sendBtn.click();
      })()
    `);
    await delay(220);
    await capture(win, '08-agent-message-sent.png');

    const agentSendCheck = await win.webContents.executeJavaScript(`
      (() => {
        const container = document.querySelector('.agent-chat__messages');
        const userBubbles = [...document.querySelectorAll('.agent-chat__message--user')];
        const lastUser = userBubbles.at(-1);
        const progress = document.querySelector('.agent-progress');
        const textarea = document.querySelector('.agent-composer textarea');
        if (!container || !lastUser) {
          return { ok: false, reason: 'missing messages container or user bubble' };
        }
        const cRect = container.getBoundingClientRect();
        const uRect = lastUser.getBoundingClientRect();
        const cx = uRect.left + uRect.width / 2;
        const cy = uRect.top + uRect.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const visibleInContainer =
          uRect.height > 20 &&
          uRect.top >= cRect.top - 2 &&
          uRect.bottom <= cRect.bottom + 2;
        const unobstructed = hit !== null && (hit === lastUser || lastUser.contains(hit));
        return {
          ok:
            lastUser.textContent?.trim() === ${JSON.stringify(sentPromptText)} &&
            textarea?.value === '' &&
            progress !== null &&
            container.scrollHeight > container.clientHeight &&
            container.scrollTop > 0 &&
            visibleInContainer &&
            unobstructed,
          textMatch: lastUser.textContent?.trim() === ${JSON.stringify(sentPromptText)},
          promptCleared: textarea?.value === '',
          progressVisible: progress !== null,
          visibleInContainer,
          unobstructed,
          containerRect: { top: Math.round(cRect.top), bottom: Math.round(cRect.bottom) },
          bubbleRect: { top: Math.round(uRect.top), bottom: Math.round(uRect.bottom), height: Math.round(uRect.height) },
          scrollTop: Math.round(container.scrollTop),
          scrollHeight: Math.round(container.scrollHeight),
        };
      })()
    `);
    record(
      'agent-message-send-visible-and-scrolled',
      agentSendCheck.ok,
      JSON.stringify(agentSendCheck),
    );

    // 6c. Trigger Live Draft building progress while Agent is executing and verify
    // both layers: BuildingStage + Live Draft MIDI tracks + persistent Agent step timeline
    await win.webContents.executeJavaScript(`
      (() => {
        window.__visualAudit?.setLiveBuildingDemo(true);
      })()
    `);
    await delay(200);
    await capture(win, '09-live-arrangement-progress.png');

    const liveProgressCheck = await win.webContents.executeJavaScript(`
      (() => {
        const stage = document.querySelector('.building-stage');
        const map = document.querySelector('.arrangement-map');
        const livePill = document.querySelector('.arrangement-map__live-pill');
        const highlighted = document.querySelectorAll('.arrangement-map__track.is-live-updated').length;
        const stepRows = document.querySelectorAll('.agent-progress__call').length;
        const timer = document.querySelector('.agent-progress__timer')?.textContent?.trim();
        const headline = stage?.querySelector('h2')?.textContent?.trim();
        return {
          ok:
            stage !== null &&
            headline === 'Updated Guitar, Strings' &&
            map?.getAttribute('data-live-draft') === 'true' &&
            livePill !== null &&
            highlighted === 2 &&
            stepRows >= 3 &&
            typeof timer === 'string' &&
            /^\\d{2}:\\d{2}$/.test(timer),
          headline,
          liveDraftAttr: map?.getAttribute('data-live-draft'),
          hasLivePill: livePill !== null,
          highlighted,
          stepRows,
          timer,
        };
      })()
    `);
    record(
      'live-arrangement-progress-rendered',
      liveProgressCheck.ok,
      JSON.stringify(liveProgressCheck),
    );

    // Clear live building demo and complete the agent turn
    await win.webContents.executeJavaScript(`
      (() => {
        window.__visualAudit?.setLiveBuildingDemo(false);
        window.__visualAudit?.completeAgentTurn();
      })()
    `);
    await delay(180);
    const agentReplyCheck = await win.webContents.executeJavaScript(`
      (() => {
        const container = document.querySelector('.agent-chat__messages');
        const bubbles = [...document.querySelectorAll('.agent-chat__message')];
        const last = bubbles.at(-1);
        const prev = bubbles.at(-2);
        if (!container || !last || !prev) return { ok: false, reason: 'missing bubbles' };
        const cRect = container.getBoundingClientRect();
        const lRect = last.getBoundingClientRect();
        return {
          ok:
            prev.classList.contains('agent-chat__message--user') &&
            prev.textContent?.trim() === ${JSON.stringify(sentPromptText)} &&
            last.classList.contains('agent-chat__message--assistant') &&
            lRect.bottom <= cRect.bottom + 2 &&
            lRect.top >= cRect.top - 2,
          totalMessages: bubbles.length,
          lastBottom: Math.round(lRect.bottom),
          containerBottom: Math.round(cRect.bottom),
        };
      })()
    `);
    record(
      'agent-reply-persists-and-autoscrolls',
      agentReplyCheck.ok,
      JSON.stringify(agentReplyCheck),
    );

    // 7. Switch to Export View and capture 06
    await win.webContents.executeJavaScript(`
      (() => {
        window.__visualAudit?.setCandidateReady(false);
        const navButtons = [...document.querySelectorAll('.sidebar-navigation__item')];
        const exportBtn = navButtons.find((b) => b.textContent?.includes('Export'));
        if (exportBtn) exportBtn.click();
      })()
    `);
    await delay(180);
    await capture(win, '06-export-view.png');

    // 8. Open Settings Modal and capture 07
    await win.webContents.executeJavaScript(`
      (() => {
        const settingsBtn = document.querySelector('.workspace-settings-trigger');
        if (settingsBtn) settingsBtn.click();
      })()
    `);
    await capture(win, '07-settings-modal.png', 360);

    // Verify Settings modal primary CTA keeps its filled accent surface (no specificity override)
    const settingsPrimaryCheck = await win.webContents.executeJavaScript(`
      (() => {
        const btn = document.querySelector('.settings-dialog__actions .primary-action');
        if (!btn) return { ok: false, reason: 'primary button missing' };
        const style = getComputedStyle(btn);
        const hasFill =
          style.backgroundImage !== 'none' ||
          (style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            style.backgroundColor !== 'transparent');
        return {
          ok: hasFill && parseFloat(style.opacity) >= 0.99,
          backgroundImage: style.backgroundImage,
          backgroundColor: style.backgroundColor,
          color: style.color,
          opacity: style.opacity,
        };
      })()
    `);
    record(
      'settings-primary-cta-contrast',
      settingsPrimaryCheck.ok,
      JSON.stringify(settingsPrimaryCheck),
    );

    // Verify no horizontal overflow on viewport
    const overflowCheck = await win.webContents.executeJavaScript(`
      ({
        ok: document.documentElement.scrollWidth <= window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      })
    `);
    record(
      'no-horizontal-overflow',
      overflowCheck.ok,
      JSON.stringify(overflowCheck),
    );

    const failed = checks.filter((c) => !c.pass);
    console.log(
      `\nVisual audit summary: ${checks.length - failed.length}/${checks.length} passed. Screenshots saved to ${outputDir}`,
    );
    app.exit(failed.length === 0 ? 0 : 1);
  } catch (err) {
    console.error('Visual audit crashed:', err);
    app.exit(1);
  }
}

app.whenReady().then(runAudit);
