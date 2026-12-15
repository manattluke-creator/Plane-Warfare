import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  WebGLRenderer,
} from 'three';

// Low-end friendly defaults: no antialias, capped pixel ratio, Lambert (cheap) shading.
const MAX_PIXEL_RATIO = 1.5;

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const stats = document.getElementById('stats') as HTMLDivElement;

const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));

const sky = new Color(0x8ec5e8);
const scene = new Scene();
scene.background = sky;
scene.fog = new Fog(sky, 30, 120);

const camera = new PerspectiveCamera(60, 1, 0.1, 200);
camera.position.set(0, 1.5, 9);

scene.add(new HemisphereLight(0xdff1ff, 0x4a6b3a, 1.2));
const sun = new DirectionalLight(0xffffff, 1.5);
sun.position.set(5, 10, 4);
scene.add(sun);

function lambert(color: number): MeshLambertMaterial {
  return new MeshLambertMaterial({ color, flatShading: true });
}

function buildPlane(): Group {
  const plane = new Group();
  const body = lambert(0xd9483b);
  const wing = lambert(0xf2f2f2);

  const fuselage = new Mesh(new CylinderGeometry(0.35, 0.2, 4, 6), body);
  fuselage.rotation.z = Math.PI / 2;
  plane.add(fuselage);

  const nose = new Mesh(new ConeGeometry(0.35, 0.8, 6), lambert(0x333333));
  nose.rotation.z = -Math.PI / 2;
  nose.position.x = 2.4;
  plane.add(nose);

  const wings = new Mesh(new BoxGeometry(1.1, 0.08, 5.5), wing);
  wings.position.x = 0.4;
  plane.add(wings);

  const tail = new Mesh(new BoxGeometry(0.6, 0.06, 1.8), wing);
  tail.position.x = -1.8;
  plane.add(tail);

  const fin = new Mesh(new BoxGeometry(0.6, 0.8, 0.06), body);
  fin.position.set(-1.8, 0.4, 0);
  plane.add(fin);

  return plane;
}

const plane = buildPlane();
plane.rotation.y = -Math.PI / 2; // nose away from the camera, slightly angled below
scene.add(plane);

const ground = new Mesh(new PlaneGeometry(400, 400), lambert(0x5d8a48));
ground.rotation.x = -Math.PI / 2;
ground.position.y = -12;
scene.add(ground);

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

let frames = 0;
let lastStats = performance.now();

renderer.setAnimationLoop((now: number) => {
  const t = now / 1000;
  plane.position.y = Math.sin(t * 0.8) * 0.4 - 1;
  plane.rotation.x = Math.sin(t * 0.6) * 0.35; // gentle bank
  plane.rotation.y = -Math.PI / 2 + Math.sin(t * 0.3) * 0.5;
  renderer.render(scene, camera);

  frames++;
  if (now - lastStats >= 1000) {
    const fps = Math.round((frames * 1000) / (now - lastStats));
    const { calls, triangles } = renderer.info.render;
    stats.textContent = `${fps} FPS · ${calls} draws · ${triangles} tris`;
    frames = 0;
    lastStats = now;
  }
});
