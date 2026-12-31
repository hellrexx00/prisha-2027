import { PrishaWorld3D } from './world3d.js';
import { SanctuaryAudio } from './audio.js';

const GIFT_WISHES = [
  'May 2027 wrap every morning of yours in calm sunshine & effortless smiles, Prisha ❤️',
  'Keep shining unapologetically, Madam Jii — every dream of yours deserves to bloom ✨',
  'In 2027 and always, my favourite place is right beside your smile ❤️',
];

function showErrorBanner(msg) {
  const banner = document.getElementById('error-banner');
  const text = document.getElementById('error-banner-text');
  if (!banner || !text) return;
  text.textContent = msg;
  banner.hidden = false;
}

function boot() {
  window.addEventListener('error', (e) => {
    showErrorBanner(`Display notice: ${e.message || 'Unexpected script error'}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    showErrorBanner(`Display notice: ${e.reason?.message || 'Unexpected promise error'}`);
  });
  document.getElementById('error-banner-close')?.addEventListener('click', () => {
    document.getElementById('error-banner').hidden = true;
  });

  const audio = new SanctuaryAudio();
  const canvas = document.getElementById('world-canvas');
  const fallbackCanvas = document.getElementById('fallback-canvas');
  const stageToast = document.getElementById('stage-toast');
  const stageToastMsg = document.getElementById('stage-toast-msg');

  let toastTimer = null;
  const showToast = (msg) => {
    if (!stageToast || !stageToastMsg) return;
    stageToastMsg.textContent = msg;
    stageToast.hidden = false;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      stageToast.hidden = true;
    }, 4400);
  };

  let peakChordPlayed = false;
  const world = new PrishaWorld3D(canvas, fallbackCanvas, {
    onGiftOpen: (idx) => {
      audio.playGiftPop(idx);
      showToast(GIFT_WISHES[idx] || GIFT_WISHES[0]);
    },
    onBeatChange: (_label, t) => {
      if (t >= 4.15 && !peakChordPlayed) {
        peakChordPlayed = true;
        audio.playPeakChord();
      }
    },
    onError: (msg) => showErrorBanner(msg),
  });

  const audioBtn = document.getElementById('audio-toggle');
  const audioLabel = document.getElementById('audio-label');
  audioBtn?.addEventListener('click', () => {
    const next = !audio.enabled;
    audio.setEnabled(next);
    audioBtn.setAttribute('aria-pressed', String(next));
    if (audioLabel) audioLabel.textContent = next ? 'Chimes On' : 'Sound Off';
    if (next) audio.playPeakChord();
  });

  document.getElementById('btn-fireworks')?.addEventListener('click', () => {
    world.launchFireworkBurst(null, true);
    window.setTimeout(() => world.launchFireworkBurst(null, false), 210);
    audio.playFirework(1.0);
    window.setTimeout(() => audio.playFirework(1.2), 210);
  });

  document.getElementById('btn-wave')?.addEventListener('click', () => {
    world.triggerWave();
    audio.playFirework(1.15);
    showToast('Happy New Year 2027, Madam Jii ❤️');
  });

  document.getElementById('btn-zoom-in')?.addEventListener('click', () => world.zoomBy(-1.4));
  document.getElementById('btn-zoom-out')?.addEventListener('click', () => world.zoomBy(1.4));
  document.getElementById('btn-reset-cam')?.addEventListener('click', () => world.resetView());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
