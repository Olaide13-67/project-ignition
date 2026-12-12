/**
 * PROJECT IGNITION — 3D Showroom Carousel Stage, GLTF/DRACO/Meshopt Loader & Inspector
 * Serves as the unified interactive 3D showroom carousel stage.
 * Supports multi-node panel pivots, symmetric scissor-door mesh splitting,
 * numerical hinge-direction verification, high-output headlight/taillight/indicator
 * illumination, per-vehicle camera framing, and full GPU disposal on switch.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import gsap from 'gsap';
import { getManifestForVehicle, REQUIRED_COMPONENT_GROUPS } from './car-data.js';
import { sharedAssetCache } from './asset-cache.js';

const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _box3 = new THREE.Box3();
const _size3 = new THREE.Vector3();
const _center3 = new THREE.Vector3();

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || /aborted/i.test(String(err.message))));
}

function detectSoftwareWebGL() {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return { supported: false, isSoftware: true };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const rendererStr = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return {
      supported: true,
      isSoftware: /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr),
    };
  } catch {
    return { supported: false, isSoftware: true };
  }
}

function createShowroomFloorTexture(maxAnisotropy) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#090a0d';
  ctx.fillRect(0, 0, 512, 512);

  const radial = ctx.createRadialGradient(256, 256, 24, 256, 256, 250);
  radial.addColorStop(0, 'rgba(48, 54, 64, 0.62)');
  radial.addColorStop(0.58, 'rgba(20, 23, 29, 0.36)');
  radial.addColorStop(1, 'rgba(9, 10, 13, 0)');
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createBeamPoolTexture(rgbaCenter) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(128, 128, 10, 128, 128, 126);
  grad.addColorStop(0, rgbaCenter);
  grad.addColorStop(0.5, rgbaCenter.replace(/[\d.]+\)$/, '0.28)'));
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ShowroomViewer {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.onContextLostChange = callbacks.onContextLostChange || null;
    this.onLoadProgress = callbacks.onLoadProgress || null;
    this.onLoadStage = callbacks.onLoadStage || null;
    this.assetCache = callbacks.assetCache || sharedAssetCache;

    this.glInfo = detectSoftwareWebGL();
    this.supported = this.glInfo.supported;
    this.isSoftwareGl = this.glInfo.isSoftware;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.envTexture = null;
    this.floorTex = null;
    this.showroomMeshes = [];

    this.headlightSpotL = null;
    this.headlightSpotR = null;
    this.headlightPointL = null;
    this.headlightPointR = null;
    this.taillightPointL = null;
    this.taillightPointR = null;
    this.headlightPoolMesh = null;
    this.taillightPoolMesh = null;

    this.activeVehicle = null;
    this.activeManifest = null;
    this.activeAsset = null;
    this.isLoading = false;
    this.loadToken = 0;

    // Session RAM cache of parsed, scale-normalized, pre-split Three.js prototype roots
    // Keyed by `${vehicleId}::${modelVersion}::${modelUrl}` so stale versions never collide
    this.prototypeCache = new Map();
    this.activeFetchAbort = null;

    this.cameraGoalPos = new THREE.Vector3(4.6, 1.85, 4.7);
    this.cameraGoalTarget = new THREE.Vector3(0, 0.58, 0);
    this.isTransitioningCamera = false;
    this.isUserOrbiting = false;

    this.engineVibrationLevel = 0;
    this.vibrationClock = 0;

    this.frameId = 0;
    this.clock = new THREE.Clock();
    this.isHidden = document.hidden;
    this.destroyed = false;

    this.gltfLoader = null;
    this.dracoLoader = null;

    if (this.supported) {
      this._initScene();
    }
  }

  _initScene() {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || 540;
    const isMobile = window.innerWidth < 768;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090a0c);
    this.scene.fog = new THREE.FogExp2(0x090a0c, 0.028);

    this.camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 100);
    this.camera.position.copy(this.cameraGoalPos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = false;

    const maxDpr = isMobile ? 1.5 : 2;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._stopLoop();
      if (this.onContextLostChange) this.onContextLostChange(true);
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      if (this.onContextLostChange) this.onContextLostChange(false);
      this._startLoop();
    });

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0xdbe6f5, 0x14171d, 0.78);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.5);
    keyLight.position.set(5.5, 9.0, 5.0);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x9fb8db, 1.15);
    fillLight.position.set(-6.5, 4.2, 4.0);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 1.85);
    rimLight.position.set(0, 4.8, -8.5);
    this.scene.add(rimLight);

    const overheadLight = new THREE.PointLight(0xe2e8f0, 2.0, 18, 1.5);
    overheadLight.position.set(0, 5.2, 0);
    this.scene.add(overheadLight);

    // Front headlights: dual spotlights + local lens glow points
    this.headlightSpotL = new THREE.SpotLight(0xf2f7ff, 0, 20, Math.PI / 5, 0.6, 1.3);
    this.headlightSpotL.position.set(-0.72, 0.65, -2.05);
    this.headlightSpotL.target.position.set(-0.72, 0.02, -7.2);
    this.scene.add(this.headlightSpotL, this.headlightSpotL.target);

    this.headlightSpotR = new THREE.SpotLight(0xf2f7ff, 0, 20, Math.PI / 5, 0.6, 1.3);
    this.headlightSpotR.position.set(0.72, 0.65, -2.05);
    this.headlightSpotR.target.position.set(0.72, 0.02, -7.2);
    this.scene.add(this.headlightSpotR, this.headlightSpotR.target);

    this.headlightPointL = new THREE.PointLight(0xe8f3ff, 0, 3.8, 1.8);
    this.headlightPointR = new THREE.PointLight(0xe8f3ff, 0, 3.8, 1.8);
    this.taillightPointL = new THREE.PointLight(0xff1e38, 0, 3.4, 1.8);
    this.taillightPointR = new THREE.PointLight(0xff1e38, 0, 3.4, 1.8);
    this.scene.add(
      this.headlightPointL,
      this.headlightPointR,
      this.taillightPointL,
      this.taillightPointR
    );

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.floorTex = createShowroomFloorTexture(maxAniso);

    const floorDisc = new THREE.Mesh(
      new THREE.CircleGeometry(12, 64),
      new THREE.MeshStandardMaterial({
        map: this.floorTex,
        color: 0xffffff,
        roughness: 0.4,
        metalness: 0.28,
      })
    );
    floorDisc.rotation.x = -Math.PI / 2;
    floorDisc.position.y = 0;
    this.scene.add(floorDisc);
    this.showroomMeshes.push(floorDisc);

    const outerRingGeo = new THREE.RingGeometry(2.96, 3.01, 96);
    outerRingGeo.rotateX(-Math.PI / 2);
    const outerRing = new THREE.Mesh(
      outerRingGeo,
      new THREE.MeshStandardMaterial({
        color: 0x454b54,
        metalness: 0.85,
        roughness: 0.25,
        side: THREE.DoubleSide,
      })
    );
    outerRing.position.y = 0.004;
    this.scene.add(outerRing);
    this.showroomMeshes.push(outerRing);

    const innerRingGeo = new THREE.RingGeometry(2.68, 2.695, 96);
    innerRingGeo.rotateX(-Math.PI / 2);
    const innerRing = new THREE.Mesh(
      innerRingGeo,
      new THREE.MeshBasicMaterial({
        color: 0xd92b2b,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
      })
    );
    innerRing.position.y = 0.005;
    this.scene.add(innerRing);
    this.showroomMeshes.push(innerRing);

    const headPoolTex = createBeamPoolTexture('rgba(220, 238, 255, 0.85)');
    const poolGeo = new THREE.PlaneGeometry(3.8, 5.4);
    poolGeo.rotateX(-Math.PI / 2);
    this.headlightPoolMesh = new THREE.Mesh(
      poolGeo,
      new THREE.MeshBasicMaterial({
        map: headPoolTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.headlightPoolMesh.position.set(0, 0.01, -4.6);
    this.scene.add(this.headlightPoolMesh);
    this.showroomMeshes.push(this.headlightPoolMesh);

    const tailPoolTex = createBeamPoolTexture('rgba(255, 34, 58, 0.72)');
    const tailPoolGeo = new THREE.PlaneGeometry(2.8, 3.0);
    tailPoolGeo.rotateX(-Math.PI / 2);
    this.taillightPoolMesh = new THREE.Mesh(
      tailPoolGeo,
      new THREE.MeshBasicMaterial({
        map: tailPoolTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.taillightPoolMesh.position.set(0, 0.01, 3.2);
    this.scene.add(this.taillightPoolMesh);
    this.showroomMeshes.push(this.taillightPoolMesh);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.065;
    this.controls.enablePan = false;
    this.controls.enableZoom = true;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 11.0;
    this.controls.minPolarAngle = 0.14;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.target.copy(this.cameraGoalTarget);

    this.controls.addEventListener('start', () => {
      this.isUserOrbiting = true;
      this.isTransitioningCamera = false;
    });
    this.controls.addEventListener('end', () => {
      this.isUserOrbiting = false;
    });

    this._onResize = () => this.resize();
    this._onVisibility = () => {
      this.isHidden = document.hidden;
      if (this.isHidden) {
        this._stopLoop();
      } else {
        this.clock.getDelta();
        this._startLoop();
      }
    };
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onVisibility);

    this._startLoop();
  }

  _getGltfLoader() {
    if (!this.gltfLoader) {
      this.gltfLoader = new GLTFLoader();
      this.dracoLoader = new DRACOLoader();
      this.dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
      this.gltfLoader.setDRACOLoader(this.dracoLoader);
      this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
    }
    return this.gltfLoader;
  }

  _emitLoadStage(onStageCb, payload) {
    if (onStageCb) onStageCb(payload);
    if (this.onLoadStage) this.onLoadStage(payload);
  }

  abortActiveDownload() {
    if (this.activeFetchAbort) {
      this.activeFetchAbort.abort();
      this.activeFetchAbort = null;
    }
  }

  _buildCacheKey(vehicleId, manifest) {
    return `${vehicleId}::${manifest.modelVersion || '1'}::${manifest.modelUrl}`;
  }

  async loadVehicle(vehicle, options = {}) {
    const token = ++this.loadToken;
    const manifest = getManifestForVehicle(vehicle.id);
    this.isLoading = true;
    this.abortActiveDownload();

    const onStageCb = options.onLoadStage || null;
    const isLocalOverride = Boolean(options.isLocalFile || (options.localFileUrl && options.localFileUrl.startsWith('blob:')));

    try {
      this.disposeActiveVehicle();
      this.activeVehicle = vehicle;
      this.activeManifest = manifest;
      this.engineVibrationLevel = 0;
      this.setHeadlights(false);

      const urlToLoad = options.localFileUrl || manifest?.modelUrl || null;

      if (!urlToLoad || !this.supported || !this.scene) {
        this.activeAsset = {
          root: null,
          nodes: {},
          nodeGroups: {},
          pivots: {},
          lightMaterials: { headlights: [], taillights: [], indicators: [], dashboard: [] },
          capabilities: {
            modelLoaded: false,
            doors: false,
            hood: false,
            boot: false,
            headlights: false,
            taillights: false,
            indicators: false,
            dashboard: false,
            engineBay: false,
            interiorInspection: false,
          },
          hierarchyReport: this._buildEmptyHierarchyReport(),
          meshCount: 0,
          sourceType: 'missing',
          cacheOrigin: 'none',
          isCachedInstance: false,
          errorMessage: !this.supported ? 'WebGL context unavailable' : null,
        };
        this.applyCameraPreset('hero', true);
        return this.activeAsset;
      }

      // Ephemeral user-dropped local GLB/GLTF file (bypass persistent IndexedDB & prototype cache)
      if (isLocalOverride) {
        this._emitLoadStage(onStageCb, {
          stage: 'preparing',
          label: 'Preparing 3D vehicle...',
          fromCache: false,
          isMemoryHit: false,
        });

        const gltf = await this._loadGltfAsync(urlToLoad);
        if (this.destroyed || token !== this.loadToken) {
          this._disposeObjectTree(gltf.scene);
          return { cancelled: true };
        }

        const root = gltf.scene;
        this._preparePrototypeRoot(root, manifest);
        this.scene.add(root);

        const inspection = this._inspectAndWireHierarchy(root, manifest, {
          isolateEmissiveMaterials: false,
        });
        this._positionStageLightsFromBounds(root);

        this.activeAsset = {
          root,
          ...inspection,
          sourceType: 'local-file',
          cacheOrigin: 'local-file',
          isCachedInstance: false,
          savedToCache: false,
          cacheMetadata: null,
          storageStatus: this.assetCache.getStorageStatus(),
          errorMessage: null,
        };

        this._animateVehicleStageEntrance(root, options.transitionDirection || 1);
        this.applyCameraPreset('hero', true);
        this._emitLoadStage(onStageCb, { stage: 'ready', label: 'Vehicle ready', fromCache: false });
        return this.activeAsset;
      }

      // Standard manifest vehicle path: Memory Cache -> IndexedDB Cache -> Network Download
      const cacheKey = this._buildCacheKey(vehicle.id, manifest);
      let prototypeEntry = this.prototypeCache.get(cacheKey);
      let cacheOrigin = 'memory-cache';
      let savedToCache = false;
      let cacheMetadata = null;
      let storageStatus = this.assetCache.getStorageStatus();

      if (prototypeEntry) {
        this._emitLoadStage(onStageCb, {
          stage: 'loading-cache',
          label: 'Loading from local cache...',
          fromCache: true,
          isMemoryHit: true,
          cacheKey,
        });
        cacheMetadata = prototypeEntry.metadata;
        savedToCache = prototypeEntry.savedToCache;
      } else {
        const abortController = new AbortController();
        this.activeFetchAbort = abortController;

        const cacheRes = await this.assetCache.getOrFetchModel(
          {
            vehicleId: vehicle.id,
            modelUrl: manifest.modelUrl,
            version: manifest.modelVersion || '1',
            expectedBytes: manifest.expectedBytes || 0,
          },
          {
            signal: abortController.signal,
            onStage: (stage) => {
              if (token !== this.loadToken) return;
              const stageLabels = {
                'checking-cache': 'Checking local cache...',
                'loading-cache': 'Loading from local cache...',
                downloading: 'Downloading model...',
                'saving-cache': 'Saving model locally...',
              };
              this._emitLoadStage(onStageCb, {
                stage,
                label: stageLabels[stage] || 'Loading model...',
                fromCache: stage === 'loading-cache',
                isMemoryHit: false,
                cacheKey,
              });
            },
            onProgress: ({ loaded, total, percent }) => {
              if (token !== this.loadToken) return;
              if (this.onLoadProgress && percent !== null) {
                this.onLoadProgress(percent);
              }
              this._emitLoadStage(onStageCb, {
                stage: 'downloading',
                label: 'Downloading model...',
                percent,
                loadedBytes: loaded,
                totalBytes: total,
                fromCache: false,
                isMemoryHit: false,
                cacheKey,
              });
            },
          }
        );

        if (this.activeFetchAbort === abortController) {
          this.activeFetchAbort = null;
        }

        if (this.destroyed || token !== this.loadToken) {
          return { cancelled: true };
        }

        cacheOrigin = cacheRes.fromCache ? 'indexeddb-cache' : 'network-downloaded';
        savedToCache = Boolean(cacheRes.savedToCache);
        cacheMetadata = cacheRes.metadata;
        storageStatus = cacheRes.storageStatus;

        this._emitLoadStage(onStageCb, {
          stage: 'preparing',
          label: 'Preparing 3D vehicle...',
          fromCache: cacheRes.fromCache,
          isMemoryHit: false,
          cacheKey,
        });

        const gltf = await this._parseGltfArrayBufferAsync(cacheRes.arrayBuffer);
        if (this.destroyed || token !== this.loadToken) {
          this._disposeObjectTree(gltf.scene);
          return { cancelled: true };
        }

        const prototypeRoot = gltf.scene;
        this._preparePrototypeRoot(prototypeRoot, manifest);

        prototypeEntry = {
          root: prototypeRoot,
          metadata: cacheMetadata,
          savedToCache,
        };
        this.prototypeCache.set(cacheKey, prototypeEntry);
      }

      if (cacheOrigin === 'memory-cache') {
        this._emitLoadStage(onStageCb, {
          stage: 'preparing',
          label: 'Preparing 3D vehicle...',
          fromCache: true,
          isMemoryHit: true,
          cacheKey,
        });
      }

      // Clone prototype scene graph so heavy geometries, textures & body materials stay shared
      // while hinge pivots & emissive light materials remain strictly isolated per stage mount.
      const instanceRoot = prototypeEntry.root.clone(true);
      this.scene.add(instanceRoot);

      const inspection = this._inspectAndWireHierarchy(instanceRoot, manifest, {
        isolateEmissiveMaterials: true,
      });
      this._positionStageLightsFromBounds(instanceRoot);

      this.activeAsset = {
        root: instanceRoot,
        ...inspection,
        sourceType: 'manifest-glb',
        cacheOrigin,
        cacheKey,
        isCachedInstance: true,
        savedToCache,
        cacheMetadata,
        storageStatus,
        errorMessage: null,
      };

      this._animateVehicleStageEntrance(instanceRoot, options.transitionDirection || 1);
      this.applyCameraPreset('hero', true);
      this._emitLoadStage(onStageCb, {
        stage: 'ready',
        label: 'Vehicle ready',
        fromCache: cacheOrigin !== 'network-downloaded',
        isMemoryHit: cacheOrigin === 'memory-cache',
        cacheKey,
      });
      return this.activeAsset;
    } catch (err) {
      if (isAbortError(err) || token !== this.loadToken) return { cancelled: true };
      const isOffline =
        err?.code === 'OFFLINE' ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);
      this.activeAsset = {
        root: null,
        nodes: {},
        nodeGroups: {},
        pivots: {},
        lightMaterials: { headlights: [], taillights: [], indicators: [], dashboard: [] },
        capabilities: {
          modelLoaded: false,
          doors: false,
          hood: false,
          boot: false,
          headlights: false,
          taillights: false,
          indicators: false,
          dashboard: false,
          engineBay: false,
          interiorInspection: false,
        },
        hierarchyReport: this._buildEmptyHierarchyReport(),
        meshCount: 0,
        sourceType: 'error',
        cacheOrigin: 'error',
        isOfflineError: isOffline,
        isCachedInstance: false,
        storageStatus: this.assetCache.getStorageStatus(),
        errorMessage: err?.message || 'Failed to load GLB/GLTF asset',
      };
      return this.activeAsset;
    } finally {
      if (token === this.loadToken) {
        this.isLoading = false;
      }
    }
  }

  _preparePrototypeRoot(root, manifest) {
    this._applyPreCleanup(root, manifest);
    this._normalizeModelScaleAndGround(root, manifest?.targetLengthMeters || 4.7, manifest);

    if (manifest?.splitSymmetricMeshes?.length) {
      this._splitSymmetricDoorMeshes(root, manifest.splitSymmetricMeshes);
    }

    root.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (m.envMapIntensity !== undefined) {
            m.envMapIntensity = 1.18;
          }
        });
      }
    });
  }

  _parseGltfArrayBufferAsync(arrayBuffer) {
    const loader = this._getGltfLoader();
    return new Promise((resolve, reject) => {
      loader.parse(arrayBuffer, '', resolve, reject);
    });
  }

  _loadGltfAsync(url) {
    const loader = this._getGltfLoader();
    return new Promise((resolve, reject) => {
      loader.load(
        url,
        (gltf) => resolve(gltf),
        (xhr) => {
          if (this.onLoadProgress && xhr.total > 0) {
            this.onLoadProgress(Math.min(100, Math.round((xhr.loaded / xhr.total) * 100)));
          }
        },
        (error) => reject(error)
      );
    });
  }

  clearPrototypeCache() {
    const activeKey = this.activeAsset?.isCachedInstance ? this.activeAsset.cacheKey : null;
    for (const [key, entry] of this.prototypeCache.entries()) {
      if (activeKey && key === activeKey) {
        // Keep the currently visible car alive on stage, but detach from prototypeCache
        // so it gets cleanly disposed on the next vehicle switch.
        this.activeAsset.isCachedInstance = false;
      } else {
        this._disposeObjectTree(entry.root);
      }
    }
    this.prototypeCache.clear();
  }

  _applyPreCleanup(root, manifest) {
    // Hide duplicate camera-rig overlays or stray line artifacts before bounding calculation
    if (manifest?.hideNodes?.length) {
      const patterns = manifest.hideNodes.map((s) => s.toLowerCase());
      const toRemove = [];
      root.traverse((obj) => {
        const nm = (obj.name || '').toLowerCase();
        if (nm && patterns.some((p) => nm.includes(p))) {
          toRemove.push(obj);
        }
      });
      toRemove.forEach((obj) => {
        if (obj.parent) obj.parent.remove(obj);
        this._disposeObjectTree(obj);
      });
    }

    // Make opaque light housings optically clear where LEDs sit directly behind glass
    if (manifest?.clearGlassMaterials?.length) {
      const targets = manifest.clearGlassMaterials.map((s) => s.toLowerCase());
      root.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          const mn = (m.name || '').toLowerCase();
          if (targets.some((t) => mn.includes(t))) {
            m.transparent = true;
            m.opacity = 0.22;
            m.roughness = 0.05;
            m.depthWrite = false;
          }
        });
      });
    }
  }

  _normalizeModelScaleAndGround(root, targetLengthMeters, manifest) {
    if (manifest?.preRotateXDeg) {
      const qx = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        THREE.MathUtils.degToRad(manifest.preRotateXDeg)
      );
      root.quaternion.premultiply(qx);
    }

    root.updateMatrixWorld(true);
    _box3.setFromObject(root);
    _box3.getSize(_size3);
    const maxHoriz = Math.max(_size3.x, _size3.z, 0.001);
    const scale = targetLengthMeters / maxHoriz;
    root.scale.multiplyScalar(scale);
    root.updateMatrixWorld(true);

    // Ensure vehicle length lies along Z
    _box3.setFromObject(root);
    _box3.getSize(_size3);
    if (_size3.x > _size3.z * 1.15) {
      const qy90 = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI / 2
      );
      root.quaternion.premultiply(qy90);
      root.updateMatrixWorld(true);
    }

    // Rotate +Z-facing models 180 deg around world Y so every showroom vehicle faces -Z
    if (manifest?.facingZ === 1) {
      const qy180 = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI
      );
      root.quaternion.premultiply(qy180);
      root.updateMatrixWorld(true);
    }

    _box3.setFromObject(root);
    _box3.getCenter(_center3);
    root.position.set(-_center3.x, -_box3.min.y, -_center3.z);
    root.updateMatrixWorld(true);
  }

  /**
   * Splits symmetric single-mesh left+right door/mirror nodes across world X=0
   * into independent *_Split_L (X >= 0) and *_Split_R (X < 0) meshes.
   */
  _splitSymmetricDoorMeshes(root, targetNames) {
    root.updateMatrixWorld(true);
    const lowerTargets = targetNames.map((n) => n.toLowerCase());
    const matchesSet = new Set();
    root.traverse((obj) => {
      const nm = (obj.name || '').toLowerCase();
      if (!nm || !lowerTargets.some((t) => nm === t || nm.includes(t))) return;
      if (obj.isMesh && obj.geometry) {
        matchesSet.add(obj);
      } else {
        obj.traverse((sub) => {
          if (sub.isMesh && sub.geometry) {
            matchesSet.add(sub);
          }
        });
      }
    });
    const matches = Array.from(matchesSet);

    for (const mesh of matches) {
      const parent = mesh.parent;
      if (!parent) continue;
      const geo = mesh.geometry;
      const posAttr = geo.getAttribute('position');
      if (!posAttr) continue;

      const worldMat = mesh.matrixWorld;
      const v0 = new THREE.Vector3();
      const v1 = new THREE.Vector3();
      const v2 = new THREE.Vector3();

      const buildHalfGeo = (keepLeft) => {
        const idxAttr = geo.getIndex();
        const triCount = idxAttr ? idxAttr.count / 3 : posAttr.count / 3;
        const keptOriginalIndices = [];

        for (let t = 0; t < triCount; t++) {
          const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
          const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

          v0.fromBufferAttribute(posAttr, i0).applyMatrix4(worldMat);
          v1.fromBufferAttribute(posAttr, i1).applyMatrix4(worldMat);
          v2.fromBufferAttribute(posAttr, i2).applyMatrix4(worldMat);
          const avgWorldX = (v0.x + v1.x + v2.x) / 3;

          // After normalization facing -Z, car's driver-left is world X < 0 and driver-right is world X >= 0
          if ((keepLeft && avgWorldX < 0) || (!keepLeft && avgWorldX >= 0)) {
            keptOriginalIndices.push(i0, i1, i2);
          }
        }
        if (keptOriginalIndices.length === 0) return null;

        // Compact used vertices so BufferGeometry.computeBoundingBox() reports exact half-width bounds
        const remap = new Map();
        const usedOrigVerts = [];
        const newIndices = new Array(keptOriginalIndices.length);
        for (let i = 0; i < keptOriginalIndices.length; i++) {
          const origIdx = keptOriginalIndices[i];
          let mapped = remap.get(origIdx);
          if (mapped === undefined) {
            mapped = usedOrigVerts.length;
            remap.set(origIdx, mapped);
            usedOrigVerts.push(origIdx);
          }
          newIndices[i] = mapped;
        }

        const outGeo = new THREE.BufferGeometry();
        for (const [attrName, attr] of Object.entries(geo.attributes)) {
          if (!attr || !attr.itemSize) continue;
          const itemSize = attr.itemSize;
          const ArrayCtor = attr.array?.constructor || Float32Array;
          const packed = new ArrayCtor(usedOrigVerts.length * itemSize);
          for (let vi = 0; vi < usedOrigVerts.length; vi++) {
            const srcBase = usedOrigVerts[vi] * itemSize;
            const dstBase = vi * itemSize;
            if (attr.array) {
              for (let k = 0; k < itemSize; k++) {
                packed[dstBase + k] = attr.array[srcBase + k];
              }
            }
          }
          outGeo.setAttribute(attrName, new THREE.BufferAttribute(packed, itemSize, attr.normalized));
        }

        outGeo.setIndex(newIndices);
        outGeo.computeBoundingBox();
        outGeo.computeBoundingSphere();
        return outGeo;
      };

      const leftGeo = buildHalfGeo(true);
      const rightGeo = buildHalfGeo(false);

      if (leftGeo && rightGeo) {
        const leftMesh = new THREE.Mesh(leftGeo, mesh.material);
        leftMesh.name = `${mesh.name}_Split_L`;
        leftMesh.position.copy(mesh.position);
        leftMesh.quaternion.copy(mesh.quaternion);
        leftMesh.scale.copy(mesh.scale);

        const rightMesh = new THREE.Mesh(rightGeo, mesh.material);
        rightMesh.name = `${mesh.name}_Split_R`;
        rightMesh.position.copy(mesh.position);
        rightMesh.quaternion.copy(mesh.quaternion);
        rightMesh.scale.copy(mesh.scale);

        parent.add(leftMesh, rightMesh);
        parent.remove(mesh);
        geo.dispose();
      } else {
        if (leftGeo) leftGeo.dispose();
        if (rightGeo) rightGeo.dispose();
      }
    }
    root.updateMatrixWorld(true);
  }

  _positionStageLightsFromBounds(root) {
    root.updateMatrixWorld(true);
    _box3.setFromObject(root);
    const frontZ = _box3.min.z;
    const rearZ = _box3.max.z;
    const midY = (_box3.min.y + _box3.max.y) * 0.45;
    const halfW = Math.max(0.55, (_box3.max.x - _box3.min.x) * 0.34);

    if (this.headlightSpotL && this.headlightSpotR) {
      this.headlightSpotL.position.set(-halfW, midY, frontZ + 0.12);
      this.headlightSpotL.target.position.set(-halfW, 0.02, frontZ - 5.2);
      this.headlightSpotR.position.set(halfW, midY, frontZ + 0.12);
      this.headlightSpotR.target.position.set(halfW, 0.02, frontZ - 5.2);
    }
    if (this.headlightPointL && this.headlightPointR) {
      this.headlightPointL.position.set(-halfW, midY, frontZ - 0.14);
      this.headlightPointR.position.set(halfW, midY, frontZ - 0.14);
    }
    if (this.taillightPointL && this.taillightPointR) {
      this.taillightPointL.position.set(-halfW, midY + 0.12, rearZ + 0.16);
      this.taillightPointR.position.set(halfW, midY + 0.12, rearZ + 0.16);
    }
    if (this.headlightPoolMesh) {
      this.headlightPoolMesh.position.set(0, 0.01, frontZ - 2.5);
    }
    if (this.taillightPoolMesh) {
      this.taillightPoolMesh.position.set(0, 0.01, rearZ + 1.35);
    }
  }

  _animateVehicleStageEntrance(root, direction = 1) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const targetX = root.position.x;
    const startOffset = direction >= 0 ? 1.45 : -1.45;
    root.position.x = targetX + startOffset;
    gsap.to(root.position, {
      x: targetX,
      duration: 0.52,
      ease: 'power3.out',
    });
  }

  _buildEmptyHierarchyReport() {
    const report = {};
    for (const groupList of Object.values(REQUIRED_COMPONENT_GROUPS)) {
      for (const item of groupList) {
        report[item.key] = { label: item.label, status: 'awaiting-glb', nodeName: null };
      }
    }
    return report;
  }

  _inspectAndWireHierarchy(root, manifest, options = {}) {
    let meshCount = 0;
    const namedNodes = [];
    const isolateEmissive = Boolean(options.isolateEmissiveMaterials);

    root.traverse((obj) => {
      if (obj.isMesh) {
        meshCount += 1;
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => {
            if (m.envMapIntensity !== undefined) {
              m.envMapIntensity = 1.18;
            }
          });
        }
      }
      if (obj !== root && obj.name) {
        namedNodes.push(obj);
      }
    });

    const isMergedSingleMesh = meshCount <= 1;
    const nodes = {};
    const nodeGroups = {};
    const assignedPanelObjects = new Set();
    const hierarchyReport = {};

    const isDescendantOfAssigned = (obj) => {
      let p = obj.parent;
      while (p) {
        if (assignedPanelObjects.has(p)) return true;
        p = p.parent;
      }
      return false;
    };

    const matchAllAliases = (aliases, exclusive = false) => {
      if (!aliases || !aliases.length) return [];
      const collected = [];
      const seen = new Set();

      for (const alias of aliases) {
        const aliasLower = alias.toLowerCase();
        for (const obj of namedNodes) {
          if (seen.has(obj)) continue;
          if (exclusive && (assignedPanelObjects.has(obj) || isDescendantOfAssigned(obj))) continue;
          const nm = obj.name.toLowerCase();
          if (nm === aliasLower || nm.includes(aliasLower)) {
            seen.add(obj);
            collected.push(obj);
          }
        }
      }

      // Filter out children if an ancestor was already matched in the same group
      return collected.filter((obj) => {
        let p = obj.parent;
        while (p) {
          if (seen.has(p)) return false;
          p = p.parent;
        }
        return true;
      });
    };

    const exclusiveKeys = new Set(['doorLeft', 'doorRight', 'hood', 'boot']);
    const componentDefs = manifest?.components || {};

    for (const groupList of Object.values(REQUIRED_COMPONENT_GROUPS)) {
      for (const item of groupList) {
        const aliases = componentDefs[item.key] || item.aliases;
        const isPanel = exclusiveKeys.has(item.key);
        const matchedList =
          isMergedSingleMesh && item.key !== 'body' ? [] : matchAllAliases(aliases, isPanel);

        if (matchedList.length > 0) {
          nodes[item.key] = matchedList[0];
          nodeGroups[item.key] = matchedList;
          if (isPanel) {
            matchedList.forEach((n) => assignedPanelObjects.add(n));
          }
          const summaryName =
            matchedList.length > 1
              ? `${matchedList[0].name} (+${matchedList.length - 1})`
              : matchedList[0].name;
          hierarchyReport[item.key] = {
            label: item.label,
            status: 'mapped',
            nodeName: summaryName,
          };
        } else {
          hierarchyReport[item.key] = {
            label: item.label,
            status: isMergedSingleMesh ? 'merged-mesh' : 'missing-node',
            nodeName: null,
          };
        }
      }
    }

    const pivots = {};
    const hinges = manifest?.hinges || {};

    for (const partKey of ['doorLeft', 'doorRight', 'hood', 'boot']) {
      const group = nodeGroups[partKey];
      if (group && group.length && group[0] !== nodes.body) {
        pivots[partKey] = this._createHingePivot(group, partKey, hinges, root);
      }
    }

    const clonePerGroup = Boolean(manifest?.cloneLightMaterialsPerGroup);
    const matAliasMap = manifest?.lightMaterialAliases || {};
    const sharedInstanceMatCloneMap = new Map();

    const lightMaterials = {
      headlights: this._collectEmissiveMaterials(
        nodeGroups.headlights || [],
        root,
        matAliasMap.headlights || componentDefs.headlights || ['headlight', 'headlamp', 'front_light'],
        {
          clonePerGroup,
          isolateEmissive,
          instanceCloneMap: sharedInstanceMatCloneMap,
        }
      ),
      taillights: this._collectEmissiveMaterials(
        nodeGroups.taillights || [],
        root,
        matAliasMap.taillights || componentDefs.taillights || ['taillight', 'tail_light', 'rear_light', 'brake_light'],
        {
          clonePerGroup,
          isolateEmissive,
          instanceCloneMap: sharedInstanceMatCloneMap,
        }
      ),
      indicators: this._collectEmissiveMaterials(
        nodeGroups.indicators || [],
        root,
        matAliasMap.indicators || componentDefs.indicators || ['indicator', 'turn_signal', 'blinker', 'signal'],
        {
          clonePerGroup,
          isolateEmissive,
          instanceCloneMap: sharedInstanceMatCloneMap,
        }
      ),
      dashboard:
        Array.isArray(matAliasMap.dashboard) && matAliasMap.dashboard.length === 0
          ? []
          : this._collectEmissiveMaterials(
              nodeGroups.dashboard || [],
              root,
              matAliasMap.dashboard || componentDefs.dashboard || ['dashboard', 'cluster', 'gauge', 'screen', 'lcd'],
              {
                clonePerGroup,
                isolateEmissive,
                instanceCloneMap: sharedInstanceMatCloneMap,
              }
            ),
    };

    const capabilities = {
      modelLoaded: true,
      doors: Boolean(pivots.doorLeft || pivots.doorRight),
      hood: Boolean(pivots.hood),
      boot: Boolean(pivots.boot),
      bootLabel: hinges.bootLabel || 'Boot',
      headlights: lightMaterials.headlights.length > 0,
      taillights: lightMaterials.taillights.length > 0,
      indicators: lightMaterials.indicators.length > 0,
      dashboard: lightMaterials.dashboard.length > 0,
      engineBay: Boolean(nodes.engine),
      interiorInspection: Boolean(nodes.dashboard || nodes.steeringWheel || nodes.seats),
    };

    return {
      nodes,
      nodeGroups,
      pivots,
      lightMaterials,
      capabilities,
      hierarchyReport,
      meshCount,
    };
  }

  /**
   * Wraps one or more matched sibling panel nodes in a shared hinge pivot,
   * then numerically probes rotation sign so doors always swing outward and
   * hoods/boots/wings always lift upward without clipping inward.
   */
  _createHingePivot(nodeOrList, partKey, hinges, root) {
    const matchedNodes = Array.isArray(nodeOrList) ? nodeOrList : [nodeOrList];
    const primaryNode = matchedNodes[0];
    if (!primaryNode) return null;

    root.updateMatrixWorld(true);
    const parent = primaryNode.parent || root;

    const combinedBox = new THREE.Box3();
    for (const n of matchedNodes) {
      n.updateWorldMatrix(true, true);
      _box3.setFromObject(n);
      combinedBox.union(_box3);
    }
    if (combinedBox.isEmpty()) return null;

    const centerBefore = combinedBox.getCenter(new THREE.Vector3());
    const pivotWorld = new THREE.Vector3();
    const useNative =
      Boolean(hinges?.useNativeOrigins) &&
      matchedNodes.length === 1 &&
      primaryNode.position.lengthSq() > 0.01;

    if (useNative) {
      primaryNode.getWorldPosition(pivotWorld);
    } else if (partKey === 'doorLeft' || partKey === 'doorRight') {
      // Anchor at front-outer pillar seam regardless of side sign
      const outerX = centerBefore.x < 0 ? combinedBox.min.x + 0.03 : combinedBox.max.x - 0.03;
      pivotWorld.set(outerX, centerBefore.y, combinedBox.min.z + 0.05);
    } else if (partKey === 'hood') {
      const zSeam = hinges.hoodHinge === 'front' ? combinedBox.min.z : combinedBox.max.z - 0.04;
      pivotWorld.set(centerBefore.x, combinedBox.max.y - 0.02, zSeam);
    } else if (partKey === 'boot') {
      if (hinges.bootHinge === 'drs-flap') {
        pivotWorld.copy(centerBefore);
      } else {
        const zSeam = hinges.bootHinge === 'rear-hinged' ? combinedBox.max.z - 0.04 : combinedBox.min.z + 0.04;
        pivotWorld.set(centerBefore.x, combinedBox.max.y - 0.02, zSeam);
      }
    }

    const pivotFrame = new THREE.Group();
    pivotFrame.name = `${partKey}_hinge_frame`;

    const pivotLocal = pivotWorld.clone();
    parent.worldToLocal(pivotLocal);
    pivotFrame.position.copy(pivotLocal);

    // Align pivotFrame strictly with Showroom World axes (X=right, Y=up, Z=rear)
    // so hingeNode starts cleanly at rotation (0,0,0) with zero gimbal lock or parent skew
    const parentWorldQuat = new THREE.Quaternion();
    parent.getWorldQuaternion(parentWorldQuat);
    pivotFrame.quaternion.copy(parentWorldQuat).invert();
    parent.add(pivotFrame);

    const pivot = new THREE.Group();
    pivot.name = `${partKey}_hinge_pivot`;
    pivot.rotation.order = 'YXZ';
    pivotFrame.add(pivot);

    matchedNodes.forEach((n) => pivot.attach(n));
    pivot.updateMatrixWorld(true);

    // Measure actual free-end displacement under small +rot vs -rot to guarantee outward/upward motion
    combinedBox.makeEmpty();
    matchedNodes.forEach((n) => {
      n.updateWorldMatrix(true, true);
      _box3.setFromObject(n);
      combinedBox.union(_box3);
    });
    const centerWorld = combinedBox.getCenter(new THREE.Vector3());
    const baseRot = pivot.rotation.clone();
    const probePointWorld = new THREE.Vector3();

    if (partKey === 'doorLeft' || partKey === 'doorRight') {
      const outerEdgeX = centerWorld.x < 0 ? combinedBox.min.x : combinedBox.max.x;
      probePointWorld.set(outerEdgeX, centerWorld.y, combinedBox.max.z);
    } else if (partKey === 'hood') {
      probePointWorld.set(centerWorld.x, combinedBox.min.y, combinedBox.min.z);
    } else if (partKey === 'boot') {
      if (hinges.bootHinge === 'rear-hinged') {
        probePointWorld.set(centerWorld.x, combinedBox.min.y, combinedBox.min.z);
      } else {
        probePointWorld.set(centerWorld.x, combinedBox.min.y, combinedBox.max.z);
      }
    }

    const probeLocal = probePointWorld.clone();
    pivot.worldToLocal(probeLocal);

    const evalDelta = (axis, angle, metric) => {
      pivot.rotation.copy(baseRot);
      pivot.rotation[axis] += angle;
      pivot.updateMatrixWorld(true);
      const out = probeLocal.clone().applyMatrix4(pivot.matrixWorld);
      if (metric === 'outward') {
        return Math.abs(out.x) - Math.abs(probePointWorld.x);
      }
      return out.y - probePointWorld.y;
    };

    let openSign = 1;
    let liftSign = -1;

    if (partKey === 'doorLeft' || partKey === 'doorRight') {
      openSign = evalDelta('y', 0.08, 'outward') >= evalDelta('y', -0.08, 'outward') ? 1 : -1;
      liftSign = evalDelta('x', 0.08, 'upward') >= evalDelta('x', -0.08, 'upward') ? 1 : -1;
    } else {
      openSign = evalDelta('x', 0.08, 'upward') >= evalDelta('x', -0.08, 'upward') ? 1 : -1;
    }

    pivot.rotation.copy(baseRot);
    pivot.updateMatrixWorld(true);

    pivot.userData.baseRot = pivot.rotation.clone();
    pivot.userData.partKey = partKey;
    pivot.userData.hinges = hinges;
    pivot.userData.openSign = openSign;
    pivot.userData.liftSign = liftSign;
    return pivot;
  }

  _collectEmissiveMaterials(matchedNodes, rootNode, matAliases = [], opts = {}) {
    const clonePerGroup = typeof opts === 'boolean' ? opts : Boolean(opts.clonePerGroup);
    const isolateEmissive = typeof opts === 'object' && Boolean(opts.isolateEmissive);
    const instanceCloneMap = (typeof opts === 'object' && opts.instanceCloneMap) || new Map();

    const seen = new Set();
    const list = [];
    const nodeList = Array.isArray(matchedNodes) ? matchedNodes : matchedNodes ? [matchedNodes] : [];

    const addMat = (mat) => {
      if (!mat || seen.has(mat) || mat.emissive === undefined) return;
      seen.add(mat);
      list.push({
        mat,
        origEmissive: mat.emissive.clone(),
        origIntensity: mat.emissiveIntensity ?? 1,
        origToneMapped: mat.toneMapped !== false,
      });
    };

    const cloneMarkedMat = (srcMat, mapToUse) => {
      if (mapToUse.has(srcMat)) return mapToUse.get(srcMat);
      const cloned = srcMat.clone();
      cloned.userData = { ...(cloned.userData || {}), __isInstanceClonedMaterial: true };
      mapToUse.set(srcMat, cloned);
      return cloned;
    };

    if (clonePerGroup && nodeList.length > 0) {
      // Clone materials per matched light node group so headlights, taillights & indicators flash independently
      const clonedCache = new Map();
      nodeList.forEach((node) => {
        node.traverse((child) => {
          if (!child.isMesh || !child.material) return;
          if (Array.isArray(child.material)) {
            child.material = child.material.map((m) => {
              const c = cloneMarkedMat(m, clonedCache);
              addMat(c);
              return c;
            });
          } else {
            const c = cloneMarkedMat(child.material, clonedCache);
            child.material = c;
            addMat(c);
          }
        });
      });
      return list;
    }

    const matchedSrcMats = new Set();
    const lowerAliases = matAliases.map((a) => a.toLowerCase());
    if (rootNode && lowerAliases.length > 0) {
      rootNode.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((mat) => {
          if (mat.emissive === undefined) return;
          const matName = (mat.name || '').toLowerCase();
          if (matName && lowerAliases.some((a) => matName.includes(a))) {
            matchedSrcMats.add(mat);
          }
        });
      });
    }

    if (matchedSrcMats.size === 0 && nodeList.length > 0) {
      nodeList.forEach((node) => {
        node.traverse((child) => {
          if (!child.isMesh || !child.material) return;
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((mat) => {
            if (mat.emissive !== undefined) matchedSrcMats.add(mat);
          });
        });
      });
    }

    if (!isolateEmissive) {
      matchedSrcMats.forEach(addMat);
      return list;
    }

    // Isolate matched emissive materials onto this instance only so shared prototype materials stay pristine
    if (rootNode && matchedSrcMats.size > 0) {
      rootNode.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        if (Array.isArray(child.material)) {
          child.material = child.material.map((m) => {
            if (!matchedSrcMats.has(m)) return m;
            const c = cloneMarkedMat(m, instanceCloneMap);
            addMat(c);
            return c;
          });
        } else if (matchedSrcMats.has(child.material)) {
          const c = cloneMarkedMat(child.material, instanceCloneMap);
          child.material = c;
          addMat(c);
        }
      });
    }

    return list;
  }

  hasCapability(capName) {
    return Boolean(this.activeAsset?.capabilities?.[capName]);
  }

  getPivot(key) {
    return this.activeAsset?.pivots?.[key] || null;
  }

  getNode(key) {
    return this.activeAsset?.nodes?.[key] || null;
  }

  setHeadlights(enabled) {
    const spotIntensity = enabled ? 7.5 : 0;
    const pointIntensity = enabled ? 3.2 : 0;
    if (this.headlightSpotL) this.headlightSpotL.intensity = spotIntensity;
    if (this.headlightSpotR) this.headlightSpotR.intensity = spotIntensity;
    if (this.headlightPointL) this.headlightPointL.intensity = pointIntensity;
    if (this.headlightPointR) this.headlightPointR.intensity = pointIntensity;
    if (this.taillightPointL) this.taillightPointL.intensity = enabled ? 2.4 : 0;
    if (this.taillightPointR) this.taillightPointR.intensity = enabled ? 2.4 : 0;
    if (this.headlightPoolMesh) {
      this.headlightPoolMesh.material.opacity = enabled ? 0.24 : 0;
    }
    if (this.taillightPoolMesh) {
      this.taillightPoolMesh.material.opacity = enabled ? 0.20 : 0;
    }

    if (!this.activeAsset) return;
    for (const entry of this.activeAsset.lightMaterials.headlights) {
      if (enabled) {
        entry.mat.emissive.setHex(0xf4f9ff);
        entry.mat.emissiveIntensity = 10.5;
        entry.mat.toneMapped = false;
      } else {
        entry.mat.emissive.copy(entry.origEmissive);
        entry.mat.emissiveIntensity = entry.origIntensity;
        entry.mat.toneMapped = entry.origToneMapped;
      }
    }
    for (const entry of this.activeAsset.lightMaterials.taillights) {
      if (enabled) {
        entry.mat.emissive.setHex(0xff1832);
        entry.mat.emissiveIntensity = 9.5;
        entry.mat.toneMapped = false;
      } else {
        entry.mat.emissive.copy(entry.origEmissive);
        entry.mat.emissiveIntensity = entry.origIntensity;
        entry.mat.toneMapped = entry.origToneMapped;
      }
    }
  }

  setIndicators(lit) {
    if (!this.activeAsset) return;
    for (const entry of this.activeAsset.lightMaterials.indicators) {
      if (lit) {
        entry.mat.emissive.setHex(0xff9000);
        entry.mat.emissiveIntensity = 10.0;
        entry.mat.toneMapped = false;
      } else {
        entry.mat.emissive.copy(entry.origEmissive);
        entry.mat.emissiveIntensity = entry.origIntensity;
        entry.mat.toneMapped = entry.origToneMapped;
      }
    }
  }

  setDashboardLit(lit) {
    if (!this.activeAsset) return;
    for (const entry of this.activeAsset.lightMaterials.dashboard) {
      if (lit) {
        entry.mat.emissive.setHex(0xef4444);
        entry.mat.emissiveIntensity = 3.2;
        entry.mat.toneMapped = false;
      } else {
        entry.mat.emissive.copy(entry.origEmissive);
        entry.mat.emissiveIntensity = entry.origIntensity;
        entry.mat.toneMapped = entry.origToneMapped;
      }
    }
  }

  setEngineVibration(level) {
    this.engineVibrationLevel = level;
    if (level <= 0 && this.activeAsset?.nodes?.engine) {
      const eng = this.activeAsset.nodes.engine;
      if (eng.userData.basePos) eng.position.copy(eng.userData.basePos);
    }
  }

  applyCameraPreset(presetName, immediate = false) {
    const vehicle = this.activeVehicle;
    const preset = vehicle?.cameraPresets?.[presetName] || vehicle?.cameraPresets?.hero || {
      pos: [4.6, 1.85, 4.7],
      target: [0, 0.58, 0],
    };

    const isNarrow = (this.container?.clientWidth || window.innerWidth) < 640;
    const zoomScale = isNarrow && presetName !== 'interior' ? 1.18 : 1.0;

    this.cameraGoalPos.set(
      preset.pos[0] * zoomScale,
      preset.pos[1] * (isNarrow ? 1.08 : 1.0),
      preset.pos[2] * zoomScale
    );
    this.cameraGoalTarget.set(preset.target[0], preset.target[1], preset.target[2]);

    if (immediate && this.camera && this.controls) {
      this.camera.position.copy(this.cameraGoalPos);
      this.controls.target.copy(this.cameraGoalTarget);
      this.controls.update();
      this.isTransitioningCamera = false;
    } else {
      this.isTransitioningCamera = true;
    }
  }

  resetCamera() {
    this.applyCameraPreset('hero', false);
  }

  adjustZoom(factorDelta) {
    if (!this.camera || !this.controls) return;
    this.isTransitioningCamera = false;
    _vec3A.copy(this.camera.position).sub(this.controls.target);
    const nextDist = THREE.MathUtils.clamp(_vec3A.length() * (1 + factorDelta), 2.0, 11.0);
    _vec3A.normalize().multiplyScalar(nextDist);
    this.camera.position.copy(this.controls.target).add(_vec3A);
    this.controls.update();
  }

  _disposeObjectTree(root) {
    if (!root) return;
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();

    root.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          materials.add(m);
          for (const val of Object.values(m)) {
            if (val && val.isTexture) textures.add(val);
          }
        });
      }
    });

    geometries.forEach((g) => g.dispose());
    textures.forEach((t) => t.dispose());
    materials.forEach((m) => m.dispose());
  }

  disposeActiveVehicle() {
    if (!this.activeAsset) return;
    if (this.activeAsset.root && this.scene) {
      gsap.killTweensOf(this.activeAsset.root.position);
      if (this.activeAsset.pivots) {
        Object.values(this.activeAsset.pivots).forEach((p) => {
          if (p) gsap.killTweensOf(p.rotation);
        });
      }
      this.scene.remove(this.activeAsset.root);

      if (this.activeAsset.isCachedInstance) {
        // Preserve geometries, textures, and shared PBR materials held by prototypeCache.
        // Only dispose per-instance cloned emissive materials.
        const instanceMats = new Set();
        this.activeAsset.root.traverse((obj) => {
          if (!obj.isMesh || !obj.material) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => {
            if (m && m.userData?.__isInstanceClonedMaterial) {
              instanceMats.add(m);
            }
          });
        });
        instanceMats.forEach((m) => m.dispose());
      } else {
        this._disposeObjectTree(this.activeAsset.root);
      }
    }
    this.activeAsset = null;
  }

  resize() {
    if (!this.supported || !this.renderer || !this.camera) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || 540;
    if (width === 0 || height === 0) return;

    const isMobile = window.innerWidth < 768;
    const maxDpr = isMobile ? 1.5 : 2;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(width, height);
  }

  _startLoop() {
    if (this.destroyed || !this.supported || this.frameId) return;

    const tick = () => {
      if (this.destroyed || this.isHidden) {
        this.frameId = 0;
        return;
      }

      const delta = Math.min(this.clock.getDelta(), 0.05);

      if (this.isTransitioningCamera && !this.isUserOrbiting) {
        const dampLambda = this.isSoftwareGl ? 12 : 6;
        this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, this.cameraGoalPos.x, dampLambda, delta);
        this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, this.cameraGoalPos.y, dampLambda, delta);
        this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, this.cameraGoalPos.z, dampLambda, delta);

        this.controls.target.x = THREE.MathUtils.damp(this.controls.target.x, this.cameraGoalTarget.x, dampLambda, delta);
        this.controls.target.y = THREE.MathUtils.damp(this.controls.target.y, this.cameraGoalTarget.y, dampLambda, delta);
        this.controls.target.z = THREE.MathUtils.damp(this.controls.target.z, this.cameraGoalTarget.z, dampLambda, delta);

        if (
          this.camera.position.distanceToSquared(this.cameraGoalPos) < 0.0005 &&
          this.controls.target.distanceToSquared(this.cameraGoalTarget) < 0.0005
        ) {
          this.camera.position.copy(this.cameraGoalPos);
          this.controls.target.copy(this.cameraGoalTarget);
          this.isTransitioningCamera = false;
        }
      }

      if (this.engineVibrationLevel > 0 && this.activeAsset?.nodes?.engine) {
        const eng = this.activeAsset.nodes.engine;
        if (!eng.userData.basePos) eng.userData.basePos = eng.position.clone();
        this.vibrationClock += delta * 55;
        const amp = 0.0014 * this.engineVibrationLevel;
        eng.position.x = eng.userData.basePos.x + Math.sin(this.vibrationClock) * amp;
        eng.position.y = eng.userData.basePos.y + Math.cos(this.vibrationClock * 1.4) * amp * 0.7;
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      if (this.isSoftwareGl) {
        this._afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.frameId = window.setTimeout(tick, 16);
    } else {
      this.frameId = requestAnimationFrame(tick);
    }
  }

  _afterDraw(cb) {
    const gl = this.renderer.getContext();
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.destroyed || this.isHidden) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  _stopLoop() {
    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      clearTimeout(this.frameId);
      this.frameId = 0;
    }
  }

  dispose() {
    this.destroyed = true;
    this.abortActiveDownload();
    this._stopLoop();
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.disposeActiveVehicle();

    for (const entry of this.prototypeCache.values()) {
      this._disposeObjectTree(entry.root);
    }
    this.prototypeCache.clear();

    for (const mesh of this.showroomMeshes) {
      mesh.geometry.dispose();
      if (mesh.material.map) mesh.material.map.dispose();
      mesh.material.dispose();
    }
    this.showroomMeshes = [];

    if (this.dracoLoader) this.dracoLoader.dispose();
    if (this.floorTex) this.floorTex.dispose();
    if (this.envTexture) this.envTexture.dispose();
    if (this.controls) this.controls.dispose();
    if (this.renderer) this.renderer.dispose();
  }
}
