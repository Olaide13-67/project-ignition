/**
 * PROJECT IGNITION — Application Coordinator
 * Connects the unified interactive 3D GLB/GLTF Showroom Carousel Stage,
 * Beside-Car Digital Smart Key, CarControlSystem, AudioManager, and Asset Manifest
 * inside a single continuous showroom experience.
 */

import {
  VEHICLES,
  VEHICLE_ASSET_MANIFEST,
  REQUIRED_COMPONENT_GROUPS,
  getManifestForVehicle,
} from './car-data.js';
import { ShowroomViewer } from './car-models.js';
import { CarControlSystem } from './car-controls.js';
import { AudioManager } from './audio-manager.js';
import { sharedAssetCache } from './asset-cache.js';

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

document.addEventListener('DOMContentLoaded', () => {
  // --- DOM REFERENCES ---
  const showroomSection = document.getElementById('showroom-experience');
  const showroomMainGrid = document.getElementById('showroom-main-grid');
  const headerKeyBtn = document.getElementById('header-key-btn');

  const viewportFrame = document.getElementById('viewport-frame');
  const swipeZones = Array.from(document.querySelectorAll('.swipe-carousel-surface'));
  const carouselDots = document.getElementById('carousel-dots');
  const carouselIndexEl = document.getElementById('carousel-index');
  const prevBtn = document.getElementById('carousel-prev');
  const nextBtn = document.getElementById('carousel-next');

  const heroCodeEl = document.getElementById('hero-vehicle-code');
  const heroNameEl = document.getElementById('hero-vehicle-name');
  const heroDescEl = document.getElementById('hero-vehicle-desc');
  const heroPowerEl = document.getElementById('hero-spec-power');
  const heroAccelEl = document.getElementById('hero-spec-accel');
  const heroSpeedEl = document.getElementById('hero-spec-speed');

  const threeContainer = document.getElementById('three-canvas-container');
  const hudVehicleIndex = document.getElementById('hud-vehicle-index');
  const hudLockStatus = document.getElementById('hud-lock-status');
  const hudEngineStatus = document.getElementById('hud-engine-status');
  const hudCacheStatus = document.getElementById('hud-cache-status');

  const loadingOverlay = document.getElementById('model-loading-overlay');
  const loadingTitle = document.getElementById('loading-title');
  const loadingProgressText = document.getElementById('loading-progress-text');
  const loadingProgressTrack = document.getElementById('loading-progress-track');
  const loadingProgressFill = document.getElementById('loading-progress-fill');
  const webglFallback = document.getElementById('webgl-fallback');
  const fallbackKicker = document.getElementById('fallback-kicker');
  const fallbackTitle = document.getElementById('fallback-title');
  const fallbackDesc = document.getElementById('fallback-desc');
  const glbFileInput = document.getElementById('glb-file-input');

  const camPresetBtns = Array.from(document.querySelectorAll('[data-cam-preset]'));
  const zoomInBtn = document.getElementById('zoom-in-btn');
  const zoomOutBtn = document.getElementById('zoom-out-btn');
  const resetCameraBtn = document.getElementById('reset-camera-btn');

  const audioMuteBtn = document.getElementById('audio-mute-btn');
  const audioMuteLabel = document.getElementById('audio-mute-label');
  const audioVolumeSlider = document.getElementById('audio-volume-slider');

  // Digital Smart Car Key Elements
  const digitalKeyDrawer = document.getElementById('digital-key-drawer');
  const closeKeyBtn = document.getElementById('close-key-btn');
  const keyBrandTag = document.getElementById('key-brand-tag');
  const keyModelName = document.getElementById('key-model-name');
  const keyLampLeft = document.getElementById('key-lamp-left');
  const keyLampRight = document.getElementById('key-lamp-right');
  const keyLockBadge = document.getElementById('key-lock-badge');
  const keyRpmReadout = document.getElementById('key-rpm-readout');
  const keyRpmFill = document.getElementById('key-rpm-fill');
  const keyEngineBtn = document.getElementById('key-engine-btn');
  const keyEngineLabel = document.getElementById('key-engine-label');
  const keyRevBtn = document.getElementById('key-rev-btn');
  const keyRevLabel = document.getElementById('key-rev-label');
  const keyUnlockBtn = document.getElementById('key-unlock-btn');
  const keyLockBtn = document.getElementById('key-lock-btn');
  const keyHeadlightsBtn = document.getElementById('key-headlights-btn');
  const keyHazardsBtn = document.getElementById('key-hazards-btn');
  const keyDoorsBtn = document.getElementById('key-doors-btn');
  const keyDoorsSub = document.getElementById('key-doors-sub');
  const keyBonnetBtn = document.getElementById('key-bonnet-btn');
  const keyBonnetSub = document.getElementById('key-bonnet-sub');
  const keyBootBtn = document.getElementById('key-boot-btn');
  const keyBootSub = document.getElementById('key-boot-sub');
  const keyFeedback = document.getElementById('key-feedback');
  const keyAudioSourceNote = document.getElementById('key-audio-source-note');

  // Specifications, Asset Manifest & Cache Management Elements
  const specsHeading = document.getElementById('specs-heading');
  const specsLead = document.getElementById('specs-lead');
  const specsTableGrid = document.getElementById('specs-table-grid');
  const manifestSummaryBar = document.getElementById('manifest-summary-bar');
  const manifestGroupsGrid = document.getElementById('manifest-groups-grid');
  const manifestFleetGrid = document.getElementById('manifest-fleet-grid');
  const clearModelCacheBtn = document.getElementById('clear-model-cache-btn');
  const cacheStorageBanner = document.getElementById('cache-storage-banner');
  const cacheStatCount = document.getElementById('cache-stat-count');
  const cacheStatBytes = document.getElementById('cache-stat-bytes');
  const cacheStatActiveSource = document.getElementById('cache-stat-active-source');
  const cacheStatIdbStatus = document.getElementById('cache-stat-idb-status');
  const cacheVehicleList = document.getElementById('cache-vehicle-list');

  // --- CORE SYSTEMS ---
  let selectedIndex = 0;
  let isKeyVisible = true;
  let activeLoadSeq = 0;
  let lastAssetResult = null;
  const localOverrides = new Map(); // Per-vehicle runtime Blob URLs for user-loaded local GLBs

  const audioManager = new AudioManager();

  const viewer = new ShowroomViewer(threeContainer, {
    assetCache: sharedAssetCache,
    onContextLostChange: (lost) => {
      fallbackKicker.textContent = 'WebGL Unavailable';
      fallbackTitle.textContent = '3D Hardware Context Unavailable';
      fallbackDesc.textContent =
        'Real-time WebGL rendering is disabled or lost. Vehicle audio synthesis, digital key controls, and specifications remain active.';
      webglFallback.hidden = !lost;
    },
    onLoadProgress: (pct) => {
      if (!loadingProgressTrack.hidden) {
        loadingProgressFill.style.width = `${pct}%`;
      }
    },
  });

  if (!viewer.supported) {
    webglFallback.hidden = false;
  }

  function formatBytesMb(bytes) {
    if (!bytes || bytes <= 0) return '0.0 MB';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatCachedDate(ts) {
    if (!ts) return 'Not cached';
    try {
      return new Date(ts).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return 'Cached';
    }
  }

  function updateHudCacheBadge(origin, opts = {}) {
    if (!hudCacheStatus) return;
    hudCacheStatus.classList.remove('is-cached', 'is-downloaded', 'is-warning');
    if (origin === 'checking') {
      hudCacheStatus.textContent = 'CHECKING CACHE';
    } else if (origin === 'downloading') {
      hudCacheStatus.textContent = 'DOWNLOADING GLB';
      hudCacheStatus.classList.add('is-downloaded');
    } else if (origin === 'saving') {
      hudCacheStatus.textContent = 'SAVING TO DEVICE';
      hudCacheStatus.classList.add('is-downloaded');
    } else if (origin === 'loading-cache' || origin === 'indexeddb-cache') {
      hudCacheStatus.textContent = 'CACHED LOCALLY';
      hudCacheStatus.classList.add('is-cached');
    } else if (origin === 'memory-cache') {
      hudCacheStatus.textContent = 'MEMORY CACHE';
      hudCacheStatus.classList.add('is-cached');
    } else if (origin === 'network-downloaded') {
      if (opts.savedToCache) {
        hudCacheStatus.textContent = 'CACHED LOCALLY';
        hudCacheStatus.classList.add('is-cached');
      } else {
        hudCacheStatus.textContent = 'NETWORK ONLY';
        hudCacheStatus.classList.add('is-warning');
      }
    } else if (origin === 'local-file') {
      hudCacheStatus.textContent = 'LOCAL GLB FILE';
      hudCacheStatus.classList.add('is-downloaded');
    } else if (origin === 'error') {
      hudCacheStatus.textContent = opts.isOffline ? 'OFFLINE · UNCACHED' : 'LOAD ERROR';
      hudCacheStatus.classList.add('is-warning');
    } else {
      hudCacheStatus.textContent = 'READY';
    }
  }

  function applyLoadingStageUI(car, stageInfo) {
    if (!stageInfo || !viewer.supported) return;
    const { stage, percent, loadedBytes, totalBytes, isMemoryHit } = stageInfo;

    if (stage === 'checking-cache') {
      loadingTitle.textContent = 'Checking Local Cache';
      loadingProgressText.textContent = `Checking device cache for ${car.name}...`;
      loadingProgressTrack.hidden = true;
      loadingProgressFill.style.width = '0%';
      updateHudCacheBadge('checking');
    } else if (stage === 'loading-cache') {
      loadingTitle.textContent = 'Loading from Local Cache';
      loadingProgressText.textContent = isMemoryHit
        ? `Reusing cached ${car.name} 3D scene...`
        : `Loading cached ${car.name} model from device storage...`;
      // Never show a fake download progress bar for cached assets
      loadingProgressTrack.hidden = true;
      loadingProgressFill.style.width = '0%';
      updateHudCacheBadge(isMemoryHit ? 'memory-cache' : 'indexeddb-cache');
    } else if (stage === 'downloading') {
      loadingTitle.textContent = 'Downloading Model';
      if (typeof percent === 'number' && totalBytes > 0) {
        loadingProgressText.textContent = `Downloading ${car.name}... ${percent}% (${formatBytesMb(loadedBytes)} / ${formatBytesMb(totalBytes)})`;
        loadingProgressTrack.hidden = false;
        loadingProgressFill.style.width = `${percent}%`;
      } else {
        loadingProgressText.textContent = `Downloading ${car.name} GLB model...`;
        loadingProgressTrack.hidden = true;
      }
      updateHudCacheBadge('downloading');
    } else if (stage === 'saving-cache') {
      loadingTitle.textContent = 'Saving Model Locally';
      loadingProgressText.textContent = `Saving ${car.name} to IndexedDB for offline reuse...`;
      loadingProgressTrack.hidden = true;
      updateHudCacheBadge('saving');
    } else if (stage === 'preparing') {
      loadingTitle.textContent = 'Preparing 3D Vehicle';
      loadingProgressText.textContent = `Preparing ${car.name} doors, lighting & cockpit...`;
      loadingProgressTrack.hidden = true;
    }
  }

  async function refreshCacheManagementUI(assetResult = lastAssetResult) {
    if (!cacheVehicleList) return;
    const summary = await sharedAssetCache.getModelCacheSummary(VEHICLES, VEHICLE_ASSET_MANIFEST);
    const storageOk = summary.storageStatus.available;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    cacheStatCount.textContent = `${summary.cachedCount} / ${summary.totalCount}`;
    cacheStatBytes.textContent = formatBytesMb(summary.totalBytes);
    cacheStatIdbStatus.textContent = storageOk ? 'IndexedDB Active' : 'Unavailable (Fallback)';

    const originMap = {
      'memory-cache': 'RAM Scene Clone (0 network)',
      'indexeddb-cache': 'IndexedDB Local Cache (0 network)',
      'network-downloaded': assetResult?.savedToCache
        ? 'Downloaded & Saved to IndexedDB'
        : 'Network Only (Storage skipped)',
      'local-file': 'User Local .GLB Override',
      error: assetResult?.isOfflineError ? 'Offline — Not Cached' : 'Load Failed',
    };
    cacheStatActiveSource.textContent = originMap[assetResult?.cacheOrigin] || 'Checking...';

    if (!storageOk) {
      cacheStorageBanner.classList.add('is-warning');
      cacheStorageBanner.textContent =
        summary.storageStatus.reason ||
        'Local persistent storage is unavailable in this browser session. Vehicles will load directly over the network.';
    } else if (isOffline) {
      cacheStorageBanner.classList.add('is-warning');
      cacheStorageBanner.textContent = `Offline mode detected. ${summary.cachedCount} cached vehicle${summary.cachedCount === 1 ? '' : 's'} remain fully playable from IndexedDB without network access.`;
    } else {
      cacheStorageBanner.classList.remove('is-warning');
      cacheStorageBanner.textContent =
        'IndexedDB persistent cache active. Each vehicle GLB downloads once per device and reloads automatically on return switches, refreshes, and offline sessions.';
    }

    clearModelCacheBtn.disabled = summary.cachedCount === 0 && viewer.prototypeCache.size === 0;

    cacheVehicleList.innerHTML = summary.entries
      .map((entry) => {
        const badgeClass = entry.cached
          ? 'is-cached'
          : entry.stale
            ? 'is-stale'
            : '';
        const badgeText = entry.cached
          ? `Cached · ${formatBytesMb(entry.fileSize)}`
          : entry.stale
            ? 'Outdated / Invalid'
            : 'Not cached';
        const metaText = entry.cached
          ? `${entry.version} · ${formatCachedDate(entry.cachedAt)}`
          : `Version ${entry.version}`;
        return `
          <div class="cache-vehicle-row${entry.cached ? ' is-cached' : ''}">
            <span class="cache-vehicle-name">${entry.indexLabel} · ${entry.name}</span>
            <span class="cache-vehicle-badge ${badgeClass}">${badgeText}</span>
            <span class="cache-vehicle-meta">${metaText}</span>
          </div>`;
      })
      .join('');
  }

  function syncAudioUI() {
    const muted = audioManager.isMuted();
    audioMuteBtn.setAttribute('aria-pressed', String(muted));
    audioMuteLabel.textContent = muted ? 'Muted' : 'Audio On';
    audioVolumeSlider.value = String(Math.round(audioManager.getVolume() * 100));
  }
  syncAudioUI();

  function setKeyFeedback(message, level = 'info') {
    keyFeedback.textContent = message;
    keyFeedback.classList.toggle('is-warning', level === 'warning');
  }

  function syncKeyHeaderButton() {
    headerKeyBtn.setAttribute('aria-expanded', String(isKeyVisible));
    headerKeyBtn.textContent = isKeyVisible ? 'Hide Car Key' : 'Get Car Key';
  }

  function renderKeyAndHudState(state, capabilities) {
    const car = VEHICLES[selectedIndex];
    const manifest = getManifestForVehicle(car.id);
    const redline = manifest?.audio?.synthProfile?.redlineRpm || 8000;
    const bootLabel = capabilities?.bootLabel || manifest?.hinges?.bootLabel || 'Boot';

    // HUD top bar
    hudVehicleIndex.textContent = `${car.indexLabel} / 05`;
    hudLockStatus.textContent = state.locked ? 'LOCKED' : 'UNLOCKED';
    hudEngineStatus.textContent =
      state.engineState === 'running'
        ? `RUNNING · ${state.rpm} RPM`
        : state.engineState === 'starting'
          ? 'CRANKING...'
          : state.engineState === 'stopping'
            ? 'SHUTTING DOWN...'
            : 'IGNITION OFF';

    // Key indicator lamps
    const lampLit = Boolean(state.indicatorBlinkOn);
    keyLampLeft.classList.toggle('is-lit', lampLit);
    keyLampRight.classList.toggle('is-lit', lampLit);

    // Key telemetry
    keyLockBadge.textContent = state.locked ? 'LOCKED' : 'UNLOCKED';
    keyLockBadge.classList.toggle('is-unlocked', !state.locked);

    keyRpmReadout.textContent = `${state.rpm.toLocaleString()} RPM`;
    const rpmPct = state.engineState === 'off' ? 0 : Math.min(100, (state.rpm / redline) * 100);
    keyRpmFill.style.width = `${rpmPct.toFixed(1)}%`;

    // Engine start / stop & rev
    const isRunning = state.engineState === 'running';
    const isBusy = state.engineState === 'starting' || state.engineState === 'stopping';
    keyEngineBtn.classList.toggle('is-running', isRunning || state.engineState === 'starting');
    keyEngineBtn.disabled = isBusy;
    keyEngineLabel.textContent = isRunning
      ? 'ENGINE STOP'
      : state.engineState === 'starting'
        ? 'STARTING...'
        : state.engineState === 'stopping'
          ? 'STOPPING...'
          : 'ENGINE START';
    keyEngineBtn.setAttribute(
      'aria-label',
      isRunning ? 'Stop engine' : state.engineState === 'starting' ? 'Starting engine' : 'Start engine'
    );
    keyEngineBtn.title = isRunning ? 'Stop engine' : 'Start engine';
    keyRevBtn.disabled = !isRunning;
    const revvingActive = Boolean(isRunning && state.isRevving);
    keyRevBtn.classList.toggle('is-revving', revvingActive);
    keyRevBtn.setAttribute('aria-pressed', String(revvingActive));
    if (keyRevLabel) {
      keyRevLabel.textContent = revvingActive ? 'REVVING...' : 'HOLD TO REV';
    }
    if (keyAudioSourceNote && manifest?.audio) {
      keyAudioSourceNote.textContent = `Audio: ${manifest.audio.synthProfile.label} · ${manifest.audio.license}`;
    }

    // Lock / Unlock
    keyLockBtn.classList.toggle('is-engaged', state.locked);
    keyUnlockBtn.classList.toggle('is-engaged', !state.locked);

    // Headlights & Hazards
    keyHeadlightsBtn.setAttribute('aria-pressed', String(state.headlights));
    keyHeadlightsBtn.classList.toggle('is-lit', state.headlights);

    keyHazardsBtn.setAttribute('aria-pressed', String(state.hazards));
    keyHazardsBtn.classList.toggle('is-hazard-flash', state.indicatorBlinkOn);

    // Doors, Bonnet, Boot/Wing
    const hasModel = Boolean(capabilities?.modelLoaded);
    keyDoorsBtn.setAttribute('aria-pressed', String(state.doorsOpen));
    keyDoorsBtn.classList.toggle('is-engaged', state.doorsOpen);
    keyDoorsBtn.querySelector('span').textContent = state.doorsOpen ? 'Close Doors' : 'Open Doors';
    keyDoorsSub.textContent = state.locked
      ? 'Locked'
      : !hasModel || !capabilities.doors
        ? 'Unavailable'
        : state.doorsOpen
          ? 'Open'
          : 'Closed';

    keyBonnetBtn.setAttribute('aria-pressed', String(state.bonnetOpen));
    keyBonnetBtn.classList.toggle('is-engaged', state.bonnetOpen);
    keyBonnetBtn.querySelector('span').textContent = state.bonnetOpen ? 'Close Bonnet' : 'Open Bonnet';
    keyBonnetSub.textContent =
      !hasModel || !capabilities.hood ? 'Unavailable' : state.bonnetOpen ? 'Open' : 'Closed';

    keyBootBtn.setAttribute('aria-pressed', String(state.bootOpen));
    keyBootBtn.classList.toggle('is-engaged', state.bootOpen);
    keyBootBtn.querySelector('span').textContent = state.bootOpen
      ? `Close ${bootLabel}`
      : `Open ${bootLabel}`;
    keyBootSub.textContent =
      !hasModel || !capabilities.boot ? 'Unavailable' : state.bootOpen ? 'Open' : 'Closed';
  }

  const carControls = new CarControlSystem({
    viewer,
    audioManager,
    onStateChange: renderKeyAndHudState,
    onFeedback: setKeyFeedback,
  });

  // --- CAROUSEL DOTS SETUP ---
  const dotEls = VEHICLES.map((car, index) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `carousel-indicator-btn${index === 0 ? ' is-active' : ''}`;
    dot.setAttribute('role', 'tab');
    dot.setAttribute('aria-label', `Select ${car.name}`);
    dot.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
    dot.addEventListener('click', () => {
      const dir = index >= selectedIndex ? 1 : -1;
      selectAndLoadVehicle(index, { transitionDirection: dir });
    });
    carouselDots.appendChild(dot);
    return dot;
  });

  function updateHeroDisplay(car) {
    carouselIndexEl.textContent = car.indexLabel;
    heroCodeEl.textContent = car.code;
    heroNameEl.textContent = car.name;
    heroDescEl.textContent = car.description;
    heroPowerEl.textContent = car.specs.horsepower;
    heroAccelEl.textContent = car.specs.acceleration;
    heroSpeedEl.textContent = car.specs.topSpeed;

    keyBrandTag.textContent = car.brand.toUpperCase();
    keyModelName.textContent = car.name;

    dotEls.forEach((dot, i) => {
      const active = i === selectedIndex;
      dot.classList.toggle('is-active', active);
      dot.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function renderSpecifications(car) {
    specsHeading.textContent = `${car.name} Specifications`;
    specsLead.textContent = `Verified factory powertrain, chassis, and performance specifications for the ${car.name}.`;

    const entries = [
      ['Engine Configuration', car.specs.configuration],
      ['Engine Displacement', car.specs.displacement],
      ['Horsepower', car.specs.horsepower],
      ['Peak Torque', car.specs.torque],
      ['Transmission', car.specs.transmission],
      ['Drivetrain', car.specs.drivetrain],
      ['Top Speed', car.specs.topSpeed],
      ['0–100 km/h', car.specs.acceleration],
      ['Curb Weight', car.specs.curbWeight],
      ['Chassis Structure', car.specs.chassis],
    ];

    specsTableGrid.innerHTML = entries
      .map(
        ([label, val]) => `
        <div class="spec-cell">
          <dt>${label}</dt>
          <dd>${val}</dd>
        </div>`
      )
      .join('');
  }

  function renderAssetManifest(car, assetResult) {
    const manifest = getManifestForVehicle(car.id);
    const bootLabel = manifest.hinges.bootLabel || 'Boot';
    const loadedSource =
      assetResult?.sourceType === 'local-file'
        ? 'Loaded (Local GLB Override)'
        : assetResult?.sourceType === 'manifest-glb'
          ? `Bundled GLB (${manifest.fileSizeMb})`
          : assetResult?.sourceType === 'error'
            ? `Load Error: ${assetResult.errorMessage}`
            : 'GLB Not Loaded';

    manifestSummaryBar.innerHTML = `
      <div class="manifest-meta-card">
        <span class="manifest-meta-label">Bundled Model Path</span>
        <span class="manifest-meta-value"><code>${manifest.expectedLocalPath}</code></span>
      </div>
      <div class="manifest-meta-card">
        <span class="manifest-meta-label">Asset &amp; License</span>
        <span class="manifest-meta-value">${loadedSource}${manifest.sourcePageUrl ? ` · <a href="${manifest.sourcePageUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-silver);text-decoration:underline;">${manifest.sourceLicense || 'License'}</a>` : ''}</span>
      </div>
      <div class="manifest-meta-card">
        <span class="manifest-meta-label">Panel Kinematics</span>
        <span class="manifest-meta-value">${manifest.hinges.doorType} doors (${manifest.hinges.doorOpenAngleDeg}°) · Hood ${manifest.hinges.hoodOpenAngleDeg}° · ${bootLabel} ${manifest.hinges.bootOpenAngleDeg}°</span>
      </div>
      <div class="manifest-meta-card">
        <span class="manifest-meta-label">Audio &amp; Compression</span>
        <span class="manifest-meta-value">DRACO: ${manifest.dracoRequired ? 'Enabled' : 'No'} · ${manifest.audio.synthProfile.type.toUpperCase()} (${manifest.audio.synthProfile.redlineRpm} RPM)</span>
      </div>
    `;

    const report = assetResult?.hierarchyReport || {};
    const groupMeta = [
      { key: 'exterior', title: 'Exterior & Lighting Components' },
      { key: 'interior', title: 'Interior Cockpit Components' },
      { key: 'mechanical', title: 'Engine, Exhaust & Chassis' },
    ];

    manifestGroupsGrid.innerHTML = groupMeta
      .map(({ key, title }) => {
        const items = REQUIRED_COMPONENT_GROUPS[key];
        const rowsHtml = items
          .map((item) => {
            const entry = report[item.key] || { status: 'missing-node', nodeName: null };
            let statusText = 'No separate node';
            let statusClass = 'is-missing';
            if (entry.status === 'mapped') {
              statusText = `Mapped (${entry.nodeName})`;
              statusClass = 'is-mapped';
            } else if (entry.status === 'merged-mesh') {
              statusText = 'Merged Single Mesh';
              statusClass = 'is-merged';
            }
            return `
              <li class="manifest-node-row">
                <span class="manifest-node-name">${item.label}</span>
                <span class="manifest-node-status ${statusClass}">${statusText}</span>
              </li>`;
          })
          .join('');
        return `
          <article class="manifest-group-card">
            <h3 class="manifest-group-title">${title}</h3>
            <ul class="manifest-node-list">${rowsHtml}</ul>
          </article>`;
      })
      .join('');

    manifestFleetGrid.innerHTML = VEHICLES.map((v) => {
      const m = VEHICLE_ASSET_MANIFEST[v.id];
      const hasLocal = localOverrides.has(v.id);
      const statusLabel = hasLocal
        ? 'Local GLB Loaded'
        : `Bundled GLB · ${m.fileSizeMb} · ${m.sourceLicense}`;
      return `
        <div class="fleet-manifest-item${v.id === car.id ? ' is-selected' : ''}">
          <span class="fleet-item-name">${v.indexLabel} · ${v.name}</span>
          <span class="fleet-item-path">${m.expectedLocalPath}</span>
          <span class="fleet-item-state">${statusLabel}</span>
        </div>`;
    }).join('');
  }

  async function selectAndLoadVehicle(index, options = {}) {
    const seq = ++activeLoadSeq;
    const normalized = ((index % VEHICLES.length) + VEHICLES.length) % VEHICLES.length;
    selectedIndex = normalized;

    const car = VEHICLES[selectedIndex];
    const manifest = getManifestForVehicle(car.id);
    const transitionDirection = options.transitionDirection ?? 1;

    updateHeroDisplay(car);
    renderSpecifications(car);

    const overrideUrl = options.localFileUrl || localOverrides.get(car.id) || null;
    const urlToUse = overrideUrl || manifest?.modelUrl || null;

    if (viewer.supported) {
      webglFallback.hidden = true;
    }

    if (urlToUse && viewer.supported) {
      loadingOverlay.hidden = false;
      applyLoadingStageUI(car, {
        stage: overrideUrl ? 'preparing' : 'checking-cache',
      });
    }

    // Stop previous vehicle audio immediately before disposing & loading next 3D GLB
    audioManager.stopEngineImmediate();

    const assetResult = await viewer.loadVehicle(car, {
      localFileUrl: overrideUrl,
      isLocalFile: Boolean(overrideUrl),
      transitionDirection,
      onLoadStage: (stageInfo) => {
        if (seq !== activeLoadSeq) return;
        applyLoadingStageUI(car, stageInfo);
      },
    });

    if (seq !== activeLoadSeq || assetResult?.cancelled) return;

    lastAssetResult = assetResult;
    loadingOverlay.hidden = true;
    loadingProgressTrack.hidden = true;

    const modelLoaded = Boolean(assetResult?.capabilities?.modelLoaded);
    if (!viewer.supported) {
      webglFallback.hidden = false;
      updateHudCacheBadge('error');
    } else if (!modelLoaded) {
      if (assetResult?.isOfflineError) {
        fallbackKicker.textContent = 'Offline Mode';
        fallbackTitle.textContent = `${car.name} Not Cached Offline`;
        fallbackDesc.textContent =
          'Your device is offline and this model has not been saved to IndexedDB yet. Reconnect to download it once, or switch to a cached vehicle.';
        updateHudCacheBadge('error', { isOffline: true });
      } else {
        fallbackKicker.textContent = '3D Asset Load Error';
        fallbackTitle.textContent = `${car.name} Failed to Load`;
        fallbackDesc.textContent =
          assetResult?.errorMessage ||
          `Unable to load ${manifest?.expectedLocalPath || 'GLB model'}. Use Load .GLB in the toolbar to inspect a local file.`;
        updateHudCacheBadge('error');
      }
      webglFallback.hidden = false;
    } else {
      updateHudCacheBadge(assetResult.cacheOrigin, {
        savedToCache: assetResult.savedToCache,
      });
    }

    camPresetBtns.forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-cam-preset') === 'hero');
    });

    carControls.resetForVehicle(car, assetResult);
    renderAssetManifest(car, assetResult);
    refreshCacheManagementUI(assetResult);

    if (modelLoaded) {
      const originLabel =
        assetResult.cacheOrigin === 'memory-cache'
          ? 'loaded from memory cache'
          : assetResult.cacheOrigin === 'indexeddb-cache'
            ? 'loaded from local device cache'
            : assetResult.cacheOrigin === 'local-file'
              ? 'loaded from local GLB file'
              : assetResult.savedToCache
                ? 'downloaded & cached locally'
                : 'loaded over network';
      setKeyFeedback(
        `${car.name} ${originLabel} (${assetResult.meshCount} meshes). Press Unlock to operate panels.`,
        'info'
      );
    } else {
      setKeyFeedback(
        assetResult?.isOfflineError
          ? `${car.name} is not cached offline yet. Audio synthesis remains active.`
          : `${car.name} 3D stage unavailable — engine & key audio controls remain active.`,
        'warning'
      );
    }
  }

  function stepVehicle(delta) {
    selectAndLoadVehicle(selectedIndex + delta, { transitionDirection: delta });
  }

  // --- 3D STAGE CAROUSEL CONTROLS (ARROWS, DOTS, SWIPE, KEYBOARD, FOOTER) ---
  prevBtn.addEventListener('click', () => stepVehicle(-1));
  nextBtn.addEventListener('click', () => stepVehicle(1));

  // Horizontal touch/pointer swipe on topbar & bottom summary bar (non-conflicting with 3D OrbitControls)
  swipeZones.forEach((zoneEl) => {
    let startX = 0;
    let startY = 0;
    let tracking = false;

    zoneEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input, label, a')) return;
      startX = e.clientX;
      startY = e.clientY;
      tracking = true;
    });

    const finishSwipe = (e) => {
      if (!tracking) return;
      tracking = false;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        stepVehicle(dx < 0 ? 1 : -1);
      }
    };

    zoneEl.addEventListener('pointerup', finishSwipe);
    zoneEl.addEventListener('pointercancel', () => {
      tracking = false;
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/i.test(e.target.tagName)) return;
    const rect = viewportFrame.getBoundingClientRect();
    if (rect.bottom < 80 || rect.top > window.innerHeight) return;
    if (e.key === 'ArrowLeft') stepVehicle(-1);
    if (e.key === 'ArrowRight') stepVehicle(1);
  });

  document.querySelectorAll('.footer-car-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-footer-car'));
      const dir = idx >= selectedIndex ? 1 : -1;
      selectAndLoadVehicle(idx, { transitionDirection: dir });
      showroomSection.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
    });
  });

  // --- BESIDE-CAR DIGITAL KEY TOGGLE (SAME VIEWPORT) ---
  function openDigitalKey(scrollIntoShowroom = false) {
    isKeyVisible = true;
    digitalKeyDrawer.hidden = false;
    showroomMainGrid.classList.add('has-key');
    syncKeyHeaderButton();
    requestAnimationFrame(() => viewer.resize());
    if (scrollIntoShowroom) {
      showroomSection.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
    }
  }

  function closeDigitalKey() {
    isKeyVisible = false;
    digitalKeyDrawer.hidden = true;
    showroomMainGrid.classList.remove('has-key');
    syncKeyHeaderButton();
    requestAnimationFrame(() => viewer.resize());
  }

  syncKeyHeaderButton();

  headerKeyBtn.addEventListener('click', () => {
    if (isKeyVisible) {
      closeDigitalKey();
    } else {
      openDigitalKey(true);
    }
  });
  closeKeyBtn.addEventListener('click', closeDigitalKey);

  // --- DIGITAL KEY CONTROLS ---
  digitalKeyDrawer.addEventListener(
    'pointerdown',
    () => {
      audioManager.unlockFromGesture();
    },
    { passive: true }
  );

  keyUnlockBtn.addEventListener('click', () => carControls.unlock());
  keyLockBtn.addEventListener('click', () => carControls.lock());
  keyHeadlightsBtn.addEventListener('click', () => carControls.toggleHeadlights());
  keyHazardsBtn.addEventListener('click', () => carControls.toggleHazards());
  keyDoorsBtn.addEventListener('click', () => carControls.toggleDoors());
  keyBonnetBtn.addEventListener('click', () => carControls.toggleBonnet());
  keyBootBtn.addEventListener('click', () => carControls.toggleBoot());
  keyEngineBtn.addEventListener('click', () => carControls.toggleEngine());

  // Hold-to-Rev (Mouse + Touch Pointer + Keyboard Space/Enter + Safe Cancel/Blur Teardown)
  keyRevBtn.addEventListener('pointerdown', (e) => {
    if (keyRevBtn.disabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    audioManager.unlockFromGesture();
    if (typeof keyRevBtn.setPointerCapture === 'function') {
      try {
        keyRevBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported
      }
    }
    carControls.beginRev();
  });

  const stopHoldingRev = () => {
    carControls.endRev();
  };

  keyRevBtn.addEventListener('pointerup', stopHoldingRev);
  keyRevBtn.addEventListener('pointercancel', stopHoldingRev);
  keyRevBtn.addEventListener('lostpointercapture', stopHoldingRev);
  keyRevBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  keyRevBtn.addEventListener('keydown', (e) => {
    if (keyRevBtn.disabled) return;
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      audioManager.unlockFromGesture();
      carControls.beginRev();
    }
  });
  keyRevBtn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      carControls.endRev();
    }
  });

  window.addEventListener('blur', stopHoldingRev);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopHoldingRev();
  });

  // --- CAMERA INSPECTION CONTROLS ---
  camPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-cam-preset');
      camPresetBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      viewer.applyCameraPreset(preset, false);
    });
  });

  zoomInBtn.addEventListener('click', () => viewer.adjustZoom(-0.18));
  zoomOutBtn.addEventListener('click', () => viewer.adjustZoom(0.18));
  resetCameraBtn.addEventListener('click', () => {
    camPresetBtns.forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-cam-preset') === 'hero');
    });
    viewer.resetCamera();
  });

  // --- AUDIO CONTROLS ---
  audioMuteBtn.addEventListener('click', () => {
    audioManager.setMuted(!audioManager.isMuted());
    syncAudioUI();
  });

  audioVolumeSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value) / 100;
    audioManager.setVolume(val);
    if (val > 0 && audioManager.isMuted()) {
      audioManager.setMuted(false);
    }
    syncAudioUI();
  });

  // --- LOCAL GLB / GLTF FILE LOADER & DRAG-DROP INSPECTOR ---
  function handleLocalGlbFile(file) {
    if (!file) return;
    if (!/\.(glb|gltf)$/i.test(file.name)) {
      setKeyFeedback('Please select a valid .glb or .gltf 3D vehicle file.', 'warning');
      return;
    }
    const activeCar = VEHICLES[selectedIndex];
    const prevUrl = localOverrides.get(activeCar.id);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    const objectUrl = URL.createObjectURL(file);
    localOverrides.set(activeCar.id, objectUrl);
    selectAndLoadVehicle(selectedIndex, { localFileUrl: objectUrl, transitionDirection: 1 });
  }

  glbFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleLocalGlbFile(file);
    glbFileInput.value = '';
  });

  viewportFrame.addEventListener('dragover', (e) => {
    e.preventDefault();
    viewportFrame.classList.add('is-drag-over');
  });
  viewportFrame.addEventListener('dragleave', () => {
    viewportFrame.classList.remove('is-drag-over');
  });
  viewportFrame.addEventListener('drop', (e) => {
    e.preventDefault();
    viewportFrame.classList.remove('is-drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleLocalGlbFile(file);
  });

  // --- CACHE MANAGEMENT & CONNECTIVITY LISTENERS ---
  if (clearModelCacheBtn) {
    clearModelCacheBtn.addEventListener('click', async () => {
      clearModelCacheBtn.disabled = true;
      await sharedAssetCache.clearModelCache();
      viewer.clearPrototypeCache();
      await refreshCacheManagementUI(lastAssetResult);
      setKeyFeedback(
        'Cached 3D vehicle models cleared (audio volume & mute preferences preserved). Other cars will download on next selection.',
        'info'
      );
    });
  }

  window.addEventListener('online', () => refreshCacheManagementUI(lastAssetResult));
  window.addEventListener('offline', () => refreshCacheManagementUI(lastAssetResult));

  window.addEventListener('beforeunload', () => {
    localOverrides.forEach((url) => URL.revokeObjectURL(url));
    localOverrides.clear();
    audioManager.dispose();
    viewer.dispose();
  });

  // Initial load for Vehicle 01 directly on the 3D Showroom Stage
  refreshCacheManagementUI(null);
  const applyHashVehicleSelection = () => {
    const hashVehicleId = window.location.hash.replace(/^#/, '');
    const initialVehicleIndex = VEHICLES.findIndex((vehicle) => vehicle.id === hashVehicleId);
    selectAndLoadVehicle(initialVehicleIndex >= 0 ? initialVehicleIndex : 0, {
      transitionDirection: initialVehicleIndex > selectedIndex ? 1 : -1,
    });
  };

  applyHashVehicleSelection();
  window.addEventListener('hashchange', applyHashVehicleSelection);
});
