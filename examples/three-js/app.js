import * as THREE from 'three';

async function start() {
  const data = await fetch('./model.json').then(response => {
    if (!response.ok) throw new Error('模型资源读取失败');
    return response.json();
  });
  const texture = await new THREE.TextureLoader().loadAsync('./texture.png');
  texture.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute(data.coordinates, 2))
    .setIndex(data.triangles);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#102042');
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera(48, 480 / 300, 0.1, 25);
  camera.position.z = 2.8;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(480, 300);
  document.getElementById('stage').append(renderer.domElement);
  renderer.setAnimationLoop(time => {
    mesh.rotation.y = time / 1700;
    renderer.render(scene, camera);
  });
  document.getElementById('status').textContent = 'Three.js、WebGL、模型与 PNG 纹理正常';
}

start().catch(error => { document.getElementById('status').textContent = String(error.message); });
