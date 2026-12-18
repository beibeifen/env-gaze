export interface FleshShaderState {
  /** 0.0 = pure calm painting, 1.0 = full-screen frenzied writhing flesh takeover */
  infestation: number;
  /** 0.0 .. 1.0 violent convulsion / chromatic shockwave intensity */
  shock: number;
  /** 0.0 .. 1.0 double-beat visceral cardiac throb */
  heartbeat: number;
  /** Normalized cursor coordinates 0..1 */
  mouseU: number;
  mouseV: number;
}

export interface FleshWebGLController {
  renderFrame: (timeSec: number, state: FleshShaderState) => void;
  resize: () => void;
  destroy: () => void;
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;

uniform sampler2D uSceneTex;
uniform sampler2D uFleshTex;
uniform vec2 uResolution;
uniform vec2 uMouse;
uniform float uTime;
uniform float uInfestation;
uniform float uShock;
uniform float uHeartbeat;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = rot * p * 2.04 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

// Cover-fit UV mapping for 16:9 textures
vec2 coverUv(vec2 uv, vec2 res) {
  float screenAspect = res.x / max(1.0, res.y);
  float texAspect = 16.0 / 9.0;
  vec2 outUv = uv;
  if (screenAspect > texAspect) {
    float scale = texAspect / screenAspect;
    outUv.y = (uv.y - 0.5) * scale + 0.5;
  } else {
    float scale = screenAspect / texAspect;
    outUv.x = (uv.x - 0.5) * scale + 0.5;
  }
  return clamp(outUv, 0.001, 0.999);
}

void main() {
  // Violent whole-screen convulsion, seismic lurch & organic heave when infected or shocked!
  float frenzy = uInfestation * 0.95 + uShock * 1.65;
  float convulseLurch = pow(uHeartbeat, 2.0) * uInfestation;
  vec2 shake = vec2(
    sin(uTime * 53.0) * cos(uTime * 37.0) + sin(uTime * 11.0) * 0.65,
    cos(uTime * 59.0) * sin(uTime * 31.0) + cos(uTime * 9.3) * 0.65
  ) * (uShock * 0.028 + convulseLurch * 0.011 + uInfestation * 0.0032);

  // Whole-screen breathing & twisting spatial warp so the entire viewport visibly heaves!
  vec2 centeredRaw = vUv - 0.5;
  float twistAngle = sin(uTime * 2.3 + length(centeredRaw) * 4.0) * (0.032 * uInfestation + 0.07 * uShock);
  float ca = cos(twistAngle);
  float sa = sin(twistAngle);
  vec2 twistedUv = mat2(ca, -sa, sa, ca) * (centeredRaw * (1.0 - convulseLurch * 0.042)) + 0.5;

  vec2 uv = twistedUv + shake;
  vec2 baseUv = coverUv(uv, uResolution);

  // Cursor flesh-bulge repulsion/writhing distortion
  vec2 toMouse = uv - uMouse;
  toMouse.x *= uResolution.x / max(1.0, uResolution.y);
  float mDist = length(toMouse);
  float mBulge = exp(-mDist * 4.6) * (0.038 * uInfestation);

  // 1. Sample underlying calm seascape painting (with violent chromatic tear during outbreak!)
  float chroma = uShock * 0.022 + uInfestation * (0.0035 + 0.006 * uHeartbeat);
  vec2 sceneWarp = vec2(
    noise(baseUv * 10.0 + uTime * 2.6) - 0.5,
    noise(baseUv * 10.0 - uTime * 2.3 + 4.0) - 0.5
  ) * (uInfestation * 0.034 + uShock * 0.055);

  float sr = texture2D(uSceneTex, clamp(baseUv + sceneWarp + vec2(chroma, 0.0), 0.001, 0.999)).r;
  float sg = texture2D(uSceneTex, clamp(baseUv + sceneWarp, 0.001, 0.999)).g;
  float sb = texture2D(uSceneTex, clamp(baseUv + sceneWarp - vec2(chroma, 0.0), 0.001, 0.999)).b;
  vec3 sceneCol = vec3(sr, sg, sb);

  if (uInfestation <= 0.002) {
    gl_FragColor = vec4(sceneCol, 1.0);
    return;
  }

  // 2. Domain-warped organic biomass takeover mask (erupts from borders & tears until 100% of screen is devoured!)
  vec2 centered = uv - 0.5;
  float edgeBias = dot(centered, centered) * 1.65;

  vec2 q = vec2(
    fbm(baseUv * 4.2 + vec2(uTime * 0.42, -uTime * 0.35)),
    fbm(baseUv * 4.2 + vec2(-uTime * 0.38, uTime * 0.46) + 5.2)
  );
  float organicField = fbm(baseUv * 5.8 + q * 2.6 - uTime * 0.28);

  // Calibrated so at uInfestation >= 0.88 the ENTIRE viewport (edges + dead center) is completely engulfed in writhing flesh!
  float growthSignal = organicField * 0.72 + edgeBias * 0.58 + 0.14 + uHeartbeat * 0.06 * uInfestation;
  float threshold = 1.18 - uInfestation * 1.34;
  float fleshMask = smoothstep(threshold - 0.10, threshold + 0.05, growthSignal);

  // 3. Frenzied Triple-Entangled Writhing Flesh & Sinew Sampling
  float throb = 1.0 - uHeartbeat * 0.055 * uInfestation;
  vec2 writhe1 = vec2(
    sin(baseUv.y * 15.0 + uTime * 5.2 + q.x * 8.5),
    cos(baseUv.x * 14.0 - uTime * 4.8 + q.y * 8.5)
  ) * (0.036 + 0.028 * frenzy);

  vec2 writhe2 = vec2(
    cos(baseUv.y * 24.0 - uTime * 7.4 + organicField * 9.0),
    sin(baseUv.x * 22.0 + uTime * 6.9 - organicField * 9.0)
  ) * (0.026 + 0.014 * uHeartbeat);

  vec2 fleshUv1 = fract((baseUv - 0.5) * throb + 0.5 + writhe1 - toMouse * mBulge);
  vec2 fleshUv2 = fract(baseUv * 1.45 - writhe2 + vec2(uTime * 0.055, -uTime * 0.042));

  vec3 tex1 = texture2D(uFleshTex, fleshUv1).rgb;
  vec3 tex2 = texture2D(uFleshTex, fleshUv2).rgb;

  // Entangle counter-writhing muscle bundles & deep arterial crevices
  float sinewCrevice = smoothstep(0.22, 0.68, abs(q.x - q.y) * 2.4);
  vec3 fleshCol = mix(tex1, tex2 * vec3(1.24, 0.66, 0.66), 0.46);
  fleshCol *= mix(0.52, 1.18, sinewCrevice);

  // Wet glistening mucus specular highlights & violent arterial blood surge!
  float ridge = smoothstep(0.42, 0.76, fbm(fleshUv1 * 18.0 + writhe2 * 10.0 + uTime * 2.1));
  float wetSpec = pow(ridge, 3.2) * (0.62 + 0.55 * uHeartbeat);
  fleshCol *= vec3(1.06 + uHeartbeat * 0.42, 0.80, 0.80);
  fleshCol += vec3(0.52, 0.07, 0.06) * uHeartbeat * uInfestation * 0.52;
  fleshCol += vec3(0.94, 0.72, 0.70) * wetSpec * 0.48;

  // Thick raised fleshy leading-edge lip & dark blood shadow cast onto the painting underneath!
  float shadowEdge = smoothstep(threshold - 0.18, threshold - 0.02, growthSignal) * (1.0 - fleshMask);
  sceneCol *= (1.0 - shadowEdge * 0.85);
  sceneCol = mix(sceneCol, vec3(0.26, 0.015, 0.02), uInfestation * 0.48);

  float rimLip = smoothstep(0.04, 0.45, fleshMask) * (1.0 - smoothstep(0.55, 0.97, fleshMask));
  fleshCol += vec3(0.66, 0.06, 0.05) * rimLip * 1.45;

  vec3 finalCol = mix(sceneCol, fleshCol, fleshMask);

  // Throbbing claustrophobic arterial vignette around screen borders
  float vig = dot(centered, centered) * 2.35;
  finalCol = mix(finalCol, vec3(0.12, 0.005, 0.01), clamp(vig * uInfestation * 0.62, 0.0, 0.76));

  // Blinding crimson nerve flash during violent outbreak shock
  finalCol += vec3(0.52, 0.04, 0.05) * uShock * 0.75;

  gl_FragColor = vec4(finalCol, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  src: string
): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL shader error: ${info}`);
  }
  return sh;
}

function loadTexture(
  gl: WebGLRenderingContext,
  url: string,
  wrapMode: number
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // 1x1 dark pixel placeholder until image loads
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([10, 8, 9, 255])
  );

  const img = new Image();
  img.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapMode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapMode);
  };
  img.src = url;
  return tex;
}

export function mountFleshWebGL(
  canvas: HTMLCanvasElement,
  sceneUrl: string,
  fleshUrl: string
): FleshWebGLController | null {
  const gl = (canvas.getContext('webgl') ||
    canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
  if (!gl) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );

  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  // Repeat wrapping works in WebGL1 on non-power-of-two ONLY with CLAMP_TO_EDGE unless resized to POT!
  // Let's load POT (1024x1024) offscreen canvas for `uFleshTex` so `gl.REPEAT` works seamlessly on WebGL1!
  const sceneTex = loadTexture(gl, sceneUrl, gl.CLAMP_TO_EDGE);
  const fleshTex = loadPotRepeatingTexture(gl, fleshUrl);

  const uSceneLoc = gl.getUniformLocation(prog, 'uSceneTex');
  const uFleshLoc = gl.getUniformLocation(prog, 'uFleshTex');
  const uResLoc = gl.getUniformLocation(prog, 'uResolution');
  const uMouseLoc = gl.getUniformLocation(prog, 'uMouse');
  const uTimeLoc = gl.getUniformLocation(prog, 'uTime');
  const uInfestLoc = gl.getUniformLocation(prog, 'uInfestation');
  const uShockLoc = gl.getUniformLocation(prog, 'uShock');
  const uBeatLoc = gl.getUniformLocation(prog, 'uHeartbeat');

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(window.innerWidth * dpr));
    const h = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  resize();

  return {
    renderFrame(timeSec, st) {
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.uniform1i(uSceneLoc, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fleshTex);
      gl.uniform1i(uFleshLoc, 1);

      gl.uniform2f(uResLoc, canvas.width, canvas.height);
      gl.uniform2f(uMouseLoc, st.mouseU, st.mouseV);
      gl.uniform1f(uTimeLoc, timeSec);
      gl.uniform1f(uInfestLoc, st.infestation);
      gl.uniform1f(uShockLoc, st.shock);
      gl.uniform1f(uBeatLoc, st.heartbeat);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
    resize,
    destroy() {
      gl.deleteTexture(sceneTex);
      gl.deleteTexture(fleshTex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    },
  };
}

function loadPotRepeatingTexture(
  gl: WebGLRenderingContext,
  url: string
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([38, 8, 9, 255])
  );

  const img = new Image();
  img.onload = () => {
    // Blit into 1024x1024 power-of-two canvas so WebGL1 gl.REPEAT + mipmaps work on every GPU!
    const pot = document.createElement('canvas');
    pot.width = 1024;
    pot.height = 1024;
    const c = pot.getContext('2d')!;
    c.drawImage(img, 0, 0, 1024, 1024);

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pot);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  };
  img.src = url;
  return tex;
}
