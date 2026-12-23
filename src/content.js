/**
 * Content script for YT Shorts Speed Control.
 *
 * Copyright (C) 2026 hawkff
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Keeps the active video at the chosen speed on Shorts, and on /watch when the
 * user opted in. YouTube resets playbackRate to 1x whenever it swaps videos.
 */
(() => {
  "use strict";

  const Speed = globalThis.YTShortsSpeed;
  const { normalizeSettings } = globalThis.YTShortsSettings;
  // Firefox exposes promise-based APIs as `browser`; Chrome uses `chrome`.
  const extensionApi = globalThis.browser ?? globalThis.chrome;

  const KEYBOARD_STEP = 0.25;
  const INDICATOR_ID = "yt-shorts-speed-indicator";
  const INDICATOR_TIMEOUT_MS = 1200;
  const PAUSE_HOLD_MS = 1500;
  /** Browsers may round playback rates slightly. */
  const RATE_EPSILON = 1e-3;

  let desiredSpeed = Speed.DEFAULT_SPEED;
  let settings = normalizeSettings();
  /** The video whose speed we control, if any. */
  let managedVideo = null;
  /** The video held paused after P, if any. */
  let pausedVideo = null;
  let pauseHeldUntil = 0;
  let pauseSweepTimer;
  let indicatorTimer;

  /**
   * Settles once the stored values are in. Everything that reads or changes
   * them waits for this, so the older snapshot never overwrites a newer change.
   */
  const loaded = extensionApi.storage.local
    .get(["speed", "settings"])
    .then((stored) => {
      desiredSpeed = Speed.parseSpeed(stored.speed) ?? desiredSpeed;
      settings = normalizeSettings(stored.settings);
    })
    .catch((err) => {
      console.error("[YTShortsSpeed] storage.get failed; using default", err);
    });

  function isShortsPage() {
    return location.pathname.startsWith("/shorts/");
  }

  function isWatchPage() {
    return location.pathname === "/watch";
  }

  function isActivePage() {
    return isShortsPage() || (isWatchPage() && settings.enableOnWatch);
  }

  function ratesEqual(a, b) {
    return Math.abs(a - b) < RATE_EPSILON;
  }

  // ---- Video tracking ---------------------------------------------------

  /**
   * Shorts keeps several recycled <video> nodes; prefer the largest one that is
   * meaningfully visible. When none has a useful layout box (for example in a
   * hidden document), take one that is playing, then one with a source.
   */
  function findActiveVideo() {
    const videos = [...document.querySelectorAll("video")];
    // A lone video is the answer whatever its layout, so skip measuring it.
    if (videos.length < 2) return videos[0] ?? null;

    let best = null;
    let bestArea = 0;
    for (const video of videos) {
      const { left, top, right, bottom, width, height } =
        video.getBoundingClientRect();
      const area =
        Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0)) *
        Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0));
      // Under ~35% on screen is a sliver of a neighbor, not the watched video.
      if (area <= bestArea || area / (width * height) < 0.35) continue;
      bestArea = area;
      best = video;
    }
    return (
      best ??
      videos.find((v) => !v.paused && !v.ended && v.readyState > 2) ??
      videos.find((v) => v.currentSrc || v.src) ??
      videos[0]
    );
  }

  /** Track the active video and put it at the desired speed. */
  function reapply() {
    if (!isActivePage()) return releaseVideo();
    const video = findActiveVideo();
    if (video && video !== managedVideo) {
      detach();
      managedVideo = video;
      video.addEventListener("ratechange", assertSpeed);
      video.addEventListener("play", assertSpeed);
    }
    assertSpeed();
  }

  function assertSpeed() {
    if (!isActivePage()) return releaseVideo();
    // Never write playbackRate into a paused video: above YouTube's native 2x
    // maximum its player re-syncs and calls play(), which undoes the pause.
    // The "play" listener sets the rate once playback resumes.
    if (!managedVideo || managedVideo === pausedVideo || managedVideo.paused) {
      return;
    }
    // Writing only on a difference also stops a ratechange feedback loop.
    if (!ratesEqual(managedVideo.playbackRate, desiredSpeed)) {
      managedVideo.playbackRate = desiredSpeed;
    }
  }

  function detach() {
    managedVideo?.removeEventListener("ratechange", assertSpeed);
    managedVideo?.removeEventListener("play", assertSpeed);
    managedVideo = null;
  }

  /**
   * Hand the video back at 1x on a page we don't control. YouTube reuses video
   * elements (miniplayer, prefetched players), so the speed would stick.
   */
  function releaseVideo() {
    releasePause();
    const video = managedVideo;
    detach();
    if (video && !ratesEqual(video.playbackRate, Speed.DEFAULT_SPEED)) {
      video.playbackRate = Speed.DEFAULT_SPEED;
    }
  }

  function setSpeed(value) {
    desiredSpeed = Speed.clampSpeed(value);
    reapply();
    // The badge reports the playing speed, so it stays hidden on pages where
    // this script leaves the video alone.
    if (isActivePage()) {
      showIndicator(`\u26A1 ${Speed.formatSpeed(desiredSpeed)}`);
    }
    save({ speed: desiredSpeed });
  }

  async function save(values) {
    try {
      await extensionApi.storage.local.set(values);
    } catch (err) {
      console.error("[YTShortsSpeed] storage.set failed", err);
    }
  }

  // ---- Pause / play -----------------------------------------------------

  function togglePlayPause() {
    const video = findActiveVideo();
    if (!video) return;
    const willPause = !video.paused;
    const clicked = clickNativePlayButton(video);
    if (willPause) {
      holdPaused(video);
    } else {
      releasePause();
      // Rejects under the autoplay policy; nothing to do then.
      if (!clicked) video.play().catch(() => {});
    }
    showIndicator(willPause ? "\u23F8 Pause" : "\u25B6 Play");
  }

  /**
   * Click the play button of the player that owns `video`, and only that one.
   * This keeps YouTube's own player state in sync; after a bare video.pause()
   * it may resume playback. Returns false when there is no visible button.
   */
  function clickNativePlayButton(video) {
    const button = video
      .closest(
        ".html5-video-player, ytd-player, #shorts-player, ytd-reel-video-renderer",
      )
      ?.querySelector(".ytp-play-button");
    const box = button?.getBoundingClientRect();
    if (!box?.width || !box.height) return false;
    button.click();
    return true;
  }

  /**
   * Pause, and re-pause for a short while: YouTube's player tries to resume
   * within a few hundred ms. Any new click, tap or key ends the hold.
   */
  function holdPaused(video) {
    releasePause();
    pausedVideo = video;
    pauseHeldUntil = Date.now() + PAUSE_HOLD_MS;
    video.addEventListener("play", reassertPause, true);
    video.addEventListener("playing", reassertPause, true);
    globalThis.addEventListener("pointerdown", onUserGesture, true);
    globalThis.addEventListener("keydown", onUserGesture, true);
    // Also poll, in case a resume path fires no event we caught.
    pauseSweepTimer = setInterval(reassertPause, 100);
    video.pause();
  }

  function reassertPause() {
    if (!isActivePage()) return releaseVideo();
    if (Date.now() > pauseHeldUntil) return releasePause();
    if (!pausedVideo.paused) pausedVideo.pause();
  }

  function onUserGesture(event) {
    // Still holding the P that asked for the pause is not a new gesture.
    if (!event.repeat) releasePause();
  }

  function releasePause() {
    if (!pausedVideo) return;
    clearInterval(pauseSweepTimer);
    pausedVideo.removeEventListener("play", reassertPause, true);
    pausedVideo.removeEventListener("playing", reassertPause, true);
    globalThis.removeEventListener("pointerdown", onUserGesture, true);
    globalThis.removeEventListener("keydown", onUserGesture, true);
    pausedVideo = null;
  }

  // ---- On-screen badge --------------------------------------------------

  function showIndicator(text) {
    // A fullscreen player paints over everything in body, so the badge must
    // live inside it to stay visible.
    const host = document.fullscreenElement ?? document.body;
    if (!host) return;
    let el = document.getElementById(INDICATOR_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = INDICATOR_ID;
      // Inline styles keep us independent of YouTube's CSS and CSP for styles.
      Object.assign(el.style, {
        position: "fixed",
        top: "16px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        padding: "8px 16px",
        borderRadius: "999px",
        background: "rgba(0, 0, 0, 0.82)",
        color: "#fff",
        font: "600 16px/1 system-ui, -apple-system, sans-serif",
        letterSpacing: "0.02em",
        pointerEvents: "none",
        transition: "opacity 0.18s ease",
        opacity: "0",
      });
    }
    if (el.parentNode !== host) host.appendChild(el);
    el.textContent = text;
    // Force reflow so the opacity transition runs on repeated triggers.
    void el.offsetWidth;
    el.style.opacity = "1";
    clearTimeout(indicatorTimer);
    indicatorTimer = setTimeout(() => {
      el.style.opacity = "0";
    }, INDICATOR_TIMEOUT_MS);
  }

  // ---- Keyboard shortcuts -----------------------------------------------
  //
  // Chrome's manifest `commands` API can't bind keys without a modifier.
  // Characters (e.key) win over physical positions (e.code), which cover
  // layouts where the brackets sit elsewhere or need AltGr.

  const SHORTCUTS = {
    __proto__: null, // or a key named "toString" would match
    "]": "up",
    BracketRight: "up",
    "[": "down",
    BracketLeft: "down",
    Backspace: "reset",
    p: "pause",
    P: "pause",
    KeyP: "pause",
  };

  function isEditable(target) {
    return (
      target instanceof Element &&
      (target.isContentEditable ||
        target.matches("input, textarea, select, [role=textbox]"))
    );
  }

  function onKeyDown(e) {
    // Holding a key steps once instead of rocketing the speed to its limit.
    if (e.repeat || !isActivePage() || isEditable(e.target)) return;
    const action = SHORTCUTS[e.key] ?? SHORTCUTS[e.code];
    if (!action) return;

    // Leave browser and system combos alone. AltGr reports as Ctrl+Alt, and
    // some layouts need it to type a bracket.
    const typedWithAltGr =
      (action === "up" || action === "down") && e.getModifierState("AltGraph");
    if (e.metaKey || ((e.ctrlKey || e.altKey) && !typedWithAltGr)) return;
    // Shift+P is YouTube's previous-video key.
    if (action === "pause" && e.shiftKey) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if (action === "pause") return togglePlayPause();
    loaded.then(() => {
      const step = action === "up" ? KEYBOARD_STEP : -KEYBOARD_STEP;
      setSpeed(action === "reset" ? Speed.DEFAULT_SPEED : desiredSpeed + step);
    });
  }

  // ---- Popup messages and storage changes -------------------------------

  /**
   * The popup has saved its change already. Saving it again here makes storage
   * end on the change this page applied last, such as after a queued shortcut.
   */
  function onMessage(message, _sender, sendResponse) {
    loaded.then(() => {
      if (message.type === "SET_SPEED") {
        setSpeed(message.value);
      } else if (message.type === "SET_SETTINGS") {
        settings = normalizeSettings(message.value);
        reapply();
        save({ settings });
      }
      sendResponse({
        ok: true,
        speed: desiredSpeed,
        isShorts: isShortsPage(),
        isWatch: isWatchPage(),
        settings,
      });
    });
    return true; // keeps the channel open for the late response
  }

  function onStorageChange(changes, area) {
    if (area !== "local") return;
    loaded.then(() => {
      desiredSpeed = Speed.parseSpeed(changes.speed?.newValue) ?? desiredSpeed;
      if (changes.settings) {
        settings = normalizeSettings(changes.settings.newValue);
      }
      reapply();
    });
  }

  // ---- Navigation and DOM churn -----------------------------------------

  let lastHref = location.href;
  let frameQueued = false;

  function onNavigate() {
    if (isActivePage()) {
      // A pause must not carry over to the next Short.
      releasePause();
      detach();
    } else {
      releaseVideo();
    }
    // Give YouTube a tick to mount the new <video>.
    setTimeout(reapply, 0);
    setTimeout(reapply, 250);
  }

  function onMutation() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      onNavigate();
      return;
    }
    // YouTube mutates the DOM constantly, so scan at most once per frame.
    if (frameQueued || !isActivePage()) return;
    frameQueued = true;
    requestAnimationFrame(() => {
      frameQueued = false;
      reapply();
    });
  }

  // ---- Startup ----------------------------------------------------------
  //
  // Runs at document_start; document.body may not exist yet. Listeners on the
  // same target fire in registration order, so registering here claims the
  // shortcut keys before YouTube's scripts load.

  globalThis.addEventListener("keydown", onKeyDown, true);
  extensionApi.runtime.onMessage.addListener(onMessage);
  extensionApi.storage.onChanged.addListener(onStorageChange);

  loaded.then(() => {
    globalThis.addEventListener("yt-navigate-finish", onNavigate, true);
    new MutationObserver(onMutation).observe(document, {
      childList: true,
      subtree: true,
    });
    // Safety net in case events or mutations are missed.
    setInterval(reapply, 1000);
    reapply();
  });
})();
