const status = document.querySelector('#status');
const canvas = document.querySelector('canvas');

function shader(gl, kind, source) {
  const object = gl.createShader(kind);
  gl.shaderSource(object, source);
  gl.compileShader(object);
  if (!gl.getShaderParameter(object, gl.COMPILE_STATUS)) throw new Error('着色器编译失败');
  return object;
}

try {
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true });
  if (!gl) throw new Error('当前浏览器未启用 WebGL');
  const response = await fetch('./geometry.json');
  if (!response.ok) throw new Error('几何文件加载失败');
  const geometry = await response.json();

  const program = gl.createProgram();
  gl.attachShader(program, shader(gl, gl.VERTEX_SHADER,
    'attribute vec2 location; void main() { gl_Position = vec4(location, 0.0, 1.0); }'));
  gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER,
    'precision mediump float; void main() { gl_FragColor = vec4(0.31, 0.88, 0.73, 1.0); }'));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('着色器链接失败');
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(geometry.vertices), gl.STATIC_DRAW);
  const location = gl.getAttribLocation(program, 'location');
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.045, 0.09, 0.13, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL 绘制失败');
  status.textContent = '已加载几何资源并绘制 WebGL 三角形';
  canvas.dataset.rendered = 'true';
} catch (error) {
  status.textContent = error.message;
}
