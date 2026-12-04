import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function showWebGLFallback(error) {
  console.warn('[CrystalLotus] WebGL unavailable, showing rendered still:', error?.message || error);

  const canvas = document.querySelector('#scene');
  const stage = document.querySelector('.stage');
  const loadingCard = document.querySelector('#loadingCard');
  const errorCard = document.querySelector('#errorCard');
  const loadStatus = document.querySelector('#loadStatus');
  const assetMeta = document.querySelector('.asset-meta');
  const partsList = document.querySelector('#partsList');
  const partCount = document.querySelector('#partCount');
  const meshStats = document.querySelector('#meshStats');
  const rotateButton = document.querySelector('#rotateButton');
  const resetButton = document.querySelector('#resetButton');
  const gestureHint = document.querySelector('#gestureHint');
  const panelFooter = document.querySelector('.panel-footer');
  const renderEngine = document.querySelector('.render-engine');
  const subtitle = document.querySelector('.subtitle');

  canvas.hidden = true;
  stage.classList.add('is-static');

  const image = document.createElement('img');
  image.className = 'static-preview';
  image.src = './crystal-lotus.png';
  image.alt = '水晶莲花模型静态预览：粉色花瓣、香槟金花丝、青色水晶与黑曜石底座';
  image.addEventListener('error', () => {
    loadingCard.classList.add('is-done');
    errorCard.hidden = false;
    loadStatus.textContent = '预览图缺失';
    assetMeta.classList.add('is-error');
  });
  stage.prepend(image);

  loadingCard.classList.add('is-done');
  errorCard.hidden = true;
  loadStatus.textContent = '静态预览';
  assetMeta.classList.add('is-ready');
  partCount.textContent = '7 PARTS';
  partsList.innerHTML = '<p class="parts-loading">当前浏览器未启用 WebGL<br>部件开关与旋转需 WebGL</p>';
  meshStats.textContent = '7 个部件 · 52,456 三角面 · 7 种材质';
  rotateButton.disabled = true;
  resetButton.disabled = true;
  rotateButton.classList.remove('is-active');
  rotateButton.setAttribute('aria-pressed', 'false');
  gestureHint.innerHTML = '<span>当前为真实模型渲染静态图 · 启用 WebGL 后可旋转缩放</span>';
  panelFooter.textContent = '启用 WebGL 后可切换部件';
  renderEngine.textContent = 'CRYSTAL LOTUS · GLB PREVIEW';
  subtitle.textContent = 'Crystal Lotus · 模型渲染预览';

  window.__LOTUS_VIEWER__ = {
    getState() {
      return {
        loaded: true,
        mode: 'static',
        source: './crystal-lotus.png',
        parts: ['PetalsOuter', 'PetalsMid', 'PetalsInner', 'GoldFiligree', 'CrystalAccents', 'FloatingShards', 'ObsidianBase'].map((name) => ({ name, visible: true })),
      };
    },
  };
}

function initViewer() {
const MODEL_URL = new URL('../Models/CrystalLotus.glb', import.meta.url).href;

const PART_DEFINITIONS = [
  { name: 'PetalsOuter', label: '外层花瓣', swatch: '#d982ad' },
  { name: 'PetalsMid', label: '中层花瓣', swatch: '#ee9dc4' },
  { name: 'PetalsInner', label: '内层花瓣', swatch: '#f5c5dc' },
  { name: 'GoldFiligree', label: '香槟金花丝', swatch: '#d8b46e' },
  { name: 'CrystalAccents', label: ' Aqua 水晶', swatch: '#79dcea' },
  { name: 'FloatingShards', label: '悬浮紫晶', swatch: '#aa83df' },
  { name: 'ObsidianBase', label: '黑曜石底座', swatch: '#5e647c' },
];

const canvas = document.querySelector('#scene');
const stage = document.querySelector('.stage');
const loadingCard = document.querySelector('#loadingCard');
const loadingTitle = document.querySelector('#loadingTitle');
const loadingDetail = document.querySelector('#loadingDetail');
const loadingProgress = document.querySelector('#loadingProgress');
const errorCard = document.querySelector('#errorCard');
const errorMessage = document.querySelector('#errorMessage');
const loadStatus = document.querySelector('#loadStatus');
const assetMeta = document.querySelector('.asset-meta');
const partsList = document.querySelector('#partsList');
const partCount = document.querySelector('#partCount');
const meshStats = document.querySelector('#meshStats');
const rotateButton = document.querySelector('#rotateButton');
const resetButton = document.querySelector('#resetButton');
const fullscreenButton = document.querySelector('#fullscreenButton');
const gestureHint = document.querySelector('#gestureHint');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
} catch (error) {
  showWebGLFallback(error);
  return;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 100);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.rotateSpeed = 0.65;
controls.zoomSpeed = 0.8;
controls.panSpeed = 0.65;
controls.maxPolarAngle = Math.PI * 0.495;
controls.autoRotateSpeed = 0.65;
controls.autoRotate = !reducedMotion;

const pmrem = new THREE.PMREMGenerator(renderer);
const environment = pmrem.fromScene(new RoomEnvironment(), 0.04);
scene.environment = environment.texture;
scene.environmentIntensity = 0.65;
pmrem.dispose();

const hemisphere = new THREE.HemisphereLight(0xf5dcff, 0x0b1020, 0.85);
scene.add(hemisphere);

const keyLight = new THREE.DirectionalLight(0xffe2ef, 2.45);
keyLight.position.set(4.5, 7, 5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.left = -4;
keyLight.shadow.camera.right = 4;
keyLight.shadow.camera.top = 5;
keyLight.shadow.camera.bottom = -3;
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 18;
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.025;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0x74e4f4, 2.1);
rimLight.position.set(-5, 3.5, -4.5);
scene.add(rimLight);

const fillLight = new THREE.PointLight(0xd898ff, 12, 10, 2);
fillLight.position.set(1.5, 2.6, -3.2);
scene.add(fillLight);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(30, 30),
  new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.28 })
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.006;
floor.receiveShadow = true;
scene.add(floor);

const halo = new THREE.Mesh(
  new THREE.RingGeometry(1.72, 1.735, 128),
  new THREE.MeshBasicMaterial({
    color: 0xd6a4cb,
    transparent: true,
    opacity: 0.16,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
);
halo.rotation.x = -Math.PI / 2;
halo.position.y = 0.002;
scene.add(halo);

const modelRoot = new THREE.Group();
scene.add(modelRoot);

let defaultView = { position: new THREE.Vector3(), target: new THREE.Vector3() };
let modelReady = false;
let partNodes = new Map();
let triangleCount = 0;
let vertexCount = 0;
let materialSet = new Set();

function setRotateButton(active) {
  controls.autoRotate = active;
  rotateButton.classList.toggle('is-active', active);
  rotateButton.setAttribute('aria-pressed', String(active));
}

setRotateButton(!reducedMotion);

function clearGestureHint() {
  gestureHint.classList.add('is-quiet');
}

controls.addEventListener('start', () => {
  if (controls.autoRotate) setRotateButton(false);
  clearGestureHint();
});

rotateButton.addEventListener('click', () => {
  setRotateButton(!controls.autoRotate);
  clearGestureHint();
});

function fitCameraToModel(object) {
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() * 0.5, 1);

  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
  const fitHeight = size.y / (2 * Math.tan(verticalFov / 2));
  const fitWidth = Math.max(size.x, size.z) / (2 * Math.tan(horizontalFov / 2));
  const distance = Math.max(fitHeight, fitWidth, radius * 1.6) * 1.22;

  const viewDirection = new THREE.Vector3(0.95, 0.58, 1.25).normalize();
  defaultView.target.copy(center);
  defaultView.position.copy(center).addScaledVector(viewDirection, distance);

  camera.position.copy(defaultView.position);
  camera.near = Math.max(distance / 100, 0.02);
  camera.far = distance * 20;
  camera.updateProjectionMatrix();

  controls.target.copy(defaultView.target);
  controls.minDistance = distance * 0.42;
  controls.maxDistance = distance * 2.1;
  controls.update();

  keyLight.target.position.copy(center);
  keyLight.target.updateMatrixWorld();
}

function resize() {
  const width = Math.max(stage.clientWidth, 1);
  const height = Math.max(stage.clientHeight, 1);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();

  if (modelReady) fitCameraToModel(modelRoot);
}

const resizeObserver = new ResizeObserver(resize);
resizeObserver.observe(stage);
resize();

function buildPartList() {
  partsList.replaceChildren();

  PART_DEFINITIONS.forEach((definition) => {
    const node = partNodes.get(definition.name);
    if (!node) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'part-row';
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', `显示或隐藏${definition.label}`);
    button.style.setProperty('--swatch', definition.swatch);
    button.innerHTML = `
      <i class="part-swatch" aria-hidden="true"></i>
      <span class="part-name">${definition.label}</span>
      <i class="part-toggle" aria-hidden="true"></i>
    `;

    button.addEventListener('click', () => {
      node.visible = !node.visible;
      button.classList.toggle('is-hidden', !node.visible);
      button.setAttribute('aria-pressed', String(node.visible));
    });

    partsList.append(button);
  });

  partCount.textContent = `${partNodes.size} PARTS`;
}

function inspectModel(gltf) {
  const model = gltf.scene;
  model.name = 'CrystalLotus';

  model.traverse((object) => {
    if (!object.isMesh) return;

    const geometry = object.geometry;
    const position = geometry.getAttribute('position');
    vertexCount += position?.count || 0;
    triangleCount += geometry.index ? geometry.index.count / 3 : (position?.count || 0) / 3;

    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.forEach((material) => {
      if (material) materialSet.add(material.name || material.uuid);
    });

    object.castShadow = true;
    object.receiveShadow = true;

    if (PART_DEFINITIONS.some((part) => part.name === object.name)) {
      partNodes.set(object.name, object);
    }
  });

  PART_DEFINITIONS.forEach((definition) => {
    if (!partNodes.has(definition.name)) {
      const named = model.getObjectByName(definition.name);
      if (named) partNodes.set(definition.name, named);
    }
  });

  modelRoot.add(model);
  modelRoot.updateMatrixWorld(true);
}

function finishLoading() {
  modelReady = true;
  fitCameraToModel(modelRoot);
  buildPartList();

  loadingProgress.style.width = '100%';
  loadingCard.classList.add('is-done');
  errorCard.hidden = true;
  loadStatus.textContent = '模型已就绪';
  assetMeta.classList.add('is-ready');
  meshStats.textContent = `${partNodes.size} 个部件 · ${Math.round(triangleCount).toLocaleString('zh-CN')} 三角面 · ${materialSet.size} 种材质`;

  window.setTimeout(clearGestureHint, 6500);
}

function showError(error) {
  console.error('[CrystalLotus] model loading failed:', error);
  loadingCard.classList.add('is-done');
  errorCard.hidden = false;
  loadStatus.textContent = '加载失败';
  assetMeta.classList.add('is-error');
  errorMessage.textContent = error?.message?.includes('404')
    ? '未找到 Models/CrystalLotus.glb，请确认模型文件已恢复。'
    : '模型解析失败或网络中断，请确认通过本地 HTTP 服务访问后重试。';
}

const manager = new THREE.LoadingManager();
manager.onProgress = (_url, loaded, total) => {
  const percent = total > 0 ? Math.round((loaded / total) * 100) : 20;
  loadingProgress.style.width = `${Math.max(8, percent)}%`;
  loadingDetail.textContent = `读取模型数据 · ${percent}%`;
};

const loader = new GLTFLoader(manager);
loader.load(
  MODEL_URL,
  (gltf) => {
    try {
      inspectModel(gltf);
      loadingTitle.textContent = '正在布置展台';
      loadingDetail.textContent = '计算材质、光照与视角…';
      requestAnimationFrame(() => {
        renderer.render(scene, camera);
        finishLoading();
      });
    } catch (error) {
      showError(error);
    }
  },
  (event) => {
    if (event.lengthComputable) {
      const percent = Math.round((event.loaded / event.total) * 100);
      loadingProgress.style.width = `${Math.max(8, percent)}%`;
    }
  },
  showError
);

resetButton.addEventListener('click', () => {
  camera.position.copy(defaultView.position);
  controls.target.copy(defaultView.target);
  controls.update();
});

fullscreenButton.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) {
      await stage.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    console.warn('[CrystalLotus] fullscreen unavailable:', error);
  }
});

document.addEventListener('fullscreenchange', () => {
  fullscreenButton.classList.toggle('is-active', Boolean(document.fullscreenElement));
  window.setTimeout(resize, 60);
});

document.querySelector('#retryButton').addEventListener('click', () => window.location.reload());

window.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'r') resetButton.click();
  if (event.key.toLowerCase() === 'm') rotateButton.click();
});

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}

animate();

window.__LOTUS_VIEWER__ = {
  getState() {
    return {
      loaded: modelReady,
      mode: 'interactive',
      modelUrl: MODEL_URL,
      parts: [...partNodes.entries()].map(([name, node]) => ({ name, visible: node.visible })),
      triangleCount: Math.round(triangleCount),
      vertexCount,
      materialCount: materialSet.size,
      autoRotate: controls.autoRotate,
      camera: {
        position: camera.position.toArray().map((value) => Number(value.toFixed(3))),
        target: controls.target.toArray().map((value) => Number(value.toFixed(3))),
      },
      renderer: {
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
      },
      canvasSize: { width: canvas.clientWidth, height: canvas.clientHeight },
    };
  },
};
}

initViewer();
