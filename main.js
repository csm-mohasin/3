import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL = './model.glb'; // আপনার 3D ফাইলের নাম
const msg = document.getElementById('msg');

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 6;

scene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 2.5));
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(3, 5, 4);
scene.add(sun);

const holder = new THREE.Group();
scene.add(holder);

// model-কে মাঝখানে এনে সমান সাইজ করা
function fit(obj) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const s = 2.5 / (Math.max(size.x, size.y, size.z) || 1);
  obj.scale.multiplyScalar(s);
  obj.position.sub(box.getCenter(new THREE.Vector3())).multiplyScalar(s);
  holder.add(obj);
}

new GLTFLoader().load(
  MODEL,
  (gltf) => { fit(gltf.scene); msg.remove(); },
  undefined,
  (err) => {
    console.error(err);
    msg.textContent = 'model.glb লোড হয়নি, তাই demo দেখাচ্ছে';
    fit(new THREE.Mesh(
      new THREE.TorusKnotGeometry(1, 0.32, 160, 24),
      new THREE.MeshStandardMaterial({ color: 0x6c8cff, metalness: 0.4, roughness: 0.3 })
    ));
  }
);

let target = 0, current = 0;
function onScroll() {
  const max = document.documentElement.scrollHeight - innerHeight;
  target = max > 0 ? scrollY / max : 0;
}
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  onScroll();
});
onScroll();

renderer.setAnimationLoop(() => {
  current += (target - current) * 0.07; // smooth
  const side = innerWidth > 700 ? 1.8 : 0.5;
  holder.rotation.y = current * Math.PI * 6;
  holder.rotation.x = Math.sin(current * Math.PI * 2) * 0.5;
  holder.position.x = Math.cos(current * Math.PI * 3) * side; // ডানে-বামে
  holder.scale.setScalar((innerWidth > 700 ? 1 : 0.65) * (1 + Math.sin(current * Math.PI) * 0.25));
  renderer.render(scene, camera);
});
