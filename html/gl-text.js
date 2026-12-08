/**
 * AnimateBox.dev — GL Text runtime (WebGL2 letter canvas)
 * https://animatebox.dev
 *
 * Shared WebGL renderer for letter-reveal effects: DOM text keeps layout and
 * accessibility; a canvas over it draws the same letters via a variation
 * fragment shader, then hands back to the page text.
 *
 * © AnimateBox.dev — free / licensed use per product terms.
 */

/* Classic script — expects window.gsap + window.SplitText (file:// safe). */
const gsap = globalThis.gsap;
const SplitText = globalThis.SplitText;
if (!gsap || !SplitText) {
  throw new Error(
    "GLText: window.gsap / window.SplitText missing — load vendor/gsap/dist/gsap.min.js and SplitText.min.js first",
  );
}

gsap.registerPlugin(SplitText);

const settings = {
  letter: 0.035,
  line: 0.25,
  overlap: false,
  pad: "0.6em",
  maxPixelRatio: 2,
  hold: 0.05,
  handover: 0.8,
  live: 8,
  still: 800,
  edge: 2.4,
};

/** @type {Set<GLText>} */
const live = new Set();

const VERTEX = `#version 300 es
out vec2 vUv;

void main() {
    vec2 position = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
    vUv = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
    gl_Position = vec4(position, 0.0, 1.0);
}`;

const PRELUDE = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D uTexture;
uniform float uTime;
uniform float uDuration;
uniform float uMaxDelay;
uniform vec2 uResolution;
uniform float uPixelRatio;
uniform float uFontSize;
uniform vec4 uColor;

in vec2 vUv;
out vec4 fragColor;

vec4 texel() {
    return texelFetch(uTexture, ivec2(int(gl_FragCoord.x), int(uResolution.y - gl_FragCoord.y)), 0);
}

vec4 texelAt(vec2 offset) {
    return texture(uTexture, vUv + offset * uPixelRatio / uResolution);
}

vec2 pixel() {
    return vUv * uResolution / uPixelRatio;
}

vec4 texelNearby(vec2 offset) {
    vec2 at = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y) + offset * uPixelRatio;
    return texelFetch(uTexture, clamp(ivec2(floor(at)), ivec2(0), ivec2(uResolution) - 1), 0);
}

bool hasLetter(vec4 t) {
    return t.a > 0.0;
}

float letterStart(vec4 t) {
    return t.b * uMaxDelay;
}

float letterSeed(vec4 t) {
    return (t.a * 255.0 - 1.0) / 254.0;
}

float nearbyStart(vec4 t) {
    return (t.a * 255.0 - 1.0) / 254.0 * uMaxDelay;
}

float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec4 paint(float alpha) {
    alpha = clamp(alpha, 0.0, 1.0);
    return vec4(uColor.rgb * alpha, alpha);
}
`;

const fract = (x) => x - Math.floor(x);

/**
 * @param {WebGL2RenderingContext} gl
 * @param {string} vertexSource
 * @param {string} fragmentSource
 */
const createProgram = (gl, vertexSource, fragmentSource) => {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ].map(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn(
      "GLText:",
      gl.getProgramInfoLog(program),
      ...shaders.map((shader) => gl.getShaderInfoLog(shader)),
    );
    return null;
  }
  return program;
};

const boxBlur = (source, target, length, count, step, lineStep, radius) => {
  const scale = 1 / (2 * radius + 1);
  for (let line = 0; line < count; line++) {
    const start = line * lineStep;
    let sum = 0;
    for (let i = 0; i <= radius && i < length; i++) sum += source[start + i * step];
    for (let i = 0; i < length; i++) {
      target[start + i * step] = sum * scale;
      if (i + radius + 1 < length) sum += source[start + (i + radius + 1) * step];
      if (i - radius >= 0) sum -= source[start + (i - radius) * step];
    }
  }
};

const blur = (values, width, height, spread) => {
  const radius = Math.max(1, Math.round((Math.sqrt(1 + 4 * spread * spread) - 1) / 2));
  const source = Float32Array.from(values);
  const target = new Float32Array(values.length);
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(source, target, width, height, 1, width, radius);
    boxBlur(target, source, height, width, width, 1, radius);
  }
  return source;
};

const findOwners = (coverage, boxes, width, height, reach) => {
  const count = width * height;
  const inBox = new Int16Array(count).fill(-1);
  boxes.forEach(([x0, y0, x1, y1], index) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
      inBox.fill(index, y * width + Math.max(0, x0), y * width + Math.min(width, x1));
    }
  });

  const owners = new Int16Array(count).fill(-1);
  const distance = new Uint16Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < count; i++) {
    if (coverage[i] >= 0.25 && inBox[i] >= 0) {
      owners[i] = inBox[i];
      queue[tail++] = i;
    }
  }

  const claim = (from, to) => {
    if (owners[to] !== -1) return;
    owners[to] = owners[from];
    distance[to] = distance[from] + 1;
    queue[tail++] = to;
  };
  while (head < tail) {
    const i = queue[head++];
    if (distance[i] >= reach) continue;
    const x = i % width;
    if (x > 0) claim(i, i - 1);
    if (x < width - 1) claim(i, i + 1);
    if (i >= width) claim(i, i - width);
    if (i < count - width) claim(i, i + width);
  }
  return owners;
};

const smoothStarts = (owners, delays, width, height, spread) => {
  const count = width * height;
  const weight = new Float32Array(count);
  const start = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    if (owners[i] < 0) continue;
    weight[i] = 1;
    start[i] = delays[owners[i]];
  }
  const weights = blur(weight, width, height, spread);
  const starts = blur(start, width, height, spread);
  for (let i = 0; i < count; i++) starts[i] = weights[i] > 0 ? starts[i] / weights[i] : 0;
  return starts;
};

const computeTexture = ({
  pixels,
  width,
  height,
  boxes,
  reach,
  spread,
  smooth,
  delays,
  seeds,
  maxDelay,
  edge,
}) => {
  const count = width * height;
  const coverage = new Float32Array(count);
  for (let i = 0; i < count; i++) coverage[i] = pixels[i * 4 + 3] / 255;
  const owners = findOwners(coverage, boxes, width, height, reach);
  const greens = spread > 0 ? blur(coverage, width, height, spread) : new Float32Array(count);
  const nearby = smooth ? smoothStarts(owners, delays, width, height, smooth) : null;
  const starts = delays.map((delay) => (maxDelay ? Math.round((delay / maxDelay) * 255) : 0));
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const owner = owners[i];
    data[i * 4] = Math.round(255 * Math.pow(coverage[i], edge));
    data[i * 4 + 1] = Math.min(255, Math.round(greens[i] * 255));
    if (owner >= 0) {
      data[i * 4 + 2] = starts[owner];
      data[i * 4 + 3] = nearby
        ? 1 + Math.round((maxDelay ? nearby[i] / maxDelay : 0) * 254)
        : seeds[owner];
    }
  }
  return data;
};

const WORKER_SOURCE = `${[boxBlur, blur, findOwners, smoothStarts, computeTexture]
  .map((fn) => `const ${fn.name} = ${fn};`)
  .join("\n")}
onmessage = ({data: {id, job}}) => {
    const data = computeTexture(job);
    postMessage({id, data}, [data.buffer]);
};`;

/** @type {Worker | null | undefined} */
let worker;
const jobs = new Map();
let jobCount = 0;

const getWorker = () => {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(
      URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" })),
    );
    worker.onmessage = ({ data: { id, data } }) => {
      jobs.get(id)?.(data);
      jobs.delete(id);
    };
    worker.onerror = () => {
      worker = null;
      jobs.forEach((resolve) => resolve(null));
      jobs.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
};

const runJob = (job) => {
  if (!getWorker()) return Promise.resolve(computeTexture(job));
  return new Promise((resolve) => {
    const id = jobCount++;
    jobs.set(id, resolve);
    worker.postMessage({ id, job }, [job.pixels.buffer]);
  });
};

let lastScroll = -Infinity;
window.addEventListener("scroll", () => (lastScroll = performance.now()), {
  passive: true,
});

const whenStill = (callback) => {
  const wait = settings.still - (performance.now() - lastScroll);
  if (wait > 0) {
    setTimeout(() => whenStill(callback), wait);
    return;
  }
  if (!window.requestIdleCallback) {
    callback();
    return;
  }
  requestIdleCallback(
    () => {
      if (performance.now() - lastScroll < settings.still) whenStill(callback);
      else callback();
    },
    { timeout: 2000 },
  );
};

const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * @param {HTMLElement} char
 */
const getBaseline = (char) => {
  const probe = document.createElement("span");
  probe.style.cssText =
    "display: inline-block; width: 0; height: 0; vertical-align: baseline;";
  char.before(probe);
  const offset =
    probe.getBoundingClientRect().top - char.getBoundingClientRect().top;
  probe.remove();
  return offset;
};

/**
 * @typedef {object} GLTextOptions
 * @property {string} fragment
 * @property {number} duration
 * @property {number} [blur]
 * @property {number} [letter]
 * @property {number} [line]
 * @property {boolean} [overlap]
 * @property {string | number | [string|number, string|number]} [pad]
 * @property {number} [smoothStart]
 * @property {string} [canvasClass]
 * @property {string} [wordsClass]
 * @property {string} [charsClass]
 * @property {() => number} [rng]
 */

class GLText {
  DOM = {
    /** @type {HTMLElement | null} */
    el: null,
    /** @type {HTMLCanvasElement | null} */
    canvas: null,
  };
  lines = [];
  splits = [];
  handover = { canvas: 1 };
  letters = [];
  maxDelay = 0;
  duration = 0;
  fragment = "";
  blur = 0;
  smoothStart = 0;
  timing = null;
  pad = null;
  canvasClass = "ab-gl-text";
  wordsClass = "ab-gl-text__word";
  charsClass = "ab-gl-text__char";
  /** @type {() => number} */
  rng = Math.random;
  /** @type {WebGL2RenderingContext | null} */
  gl = null;
  uniforms = {};
  maxTextureSize = null;
  built = null;
  building = null;
  isWaiting = false;
  textAlpha = 1;
  context = null;
  clock = { time: 0 };
  /** @type {gsap.core.Timeline | null} */
  timeline = null;
  destroyed = false;

  /**
   * @param {HTMLElement} el
   * @param {GLTextOptions} options
   */
  constructor(
    el,
    {
      fragment,
      duration,
      blur = 0,
      letter = settings.letter,
      line = settings.line,
      overlap = settings.overlap,
      pad = settings.pad,
      smoothStart = 0,
      canvasClass = "ab-gl-text",
      wordsClass = "ab-gl-text__word",
      charsClass = "ab-gl-text__char",
      rng = Math.random,
    },
  ) {
    this.DOM.el = el;
    this.fragment = fragment;
    this.duration = duration;
    this.blur = blur;
    this.smoothStart = smoothStart;
    this.timing = { letter, line, overlap };
    this.pad = Array.isArray(pad) ? pad : [pad, pad];
    this.canvasClass = canvasClass;
    this.wordsClass = wordsClass;
    this.charsClass = charsClass;
    this.rng = rng;
    this.split();

    this.DOM.canvas = this.createCanvas();
    el.append(this.DOM.canvas);
    this.context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });

    if (!prefersReducedMotion()) this.build();
    this.reset();
  }

  createCanvas() {
    const canvas = document.createElement("canvas");
    canvas.className = this.canvasClass;
    canvas.setAttribute("aria-hidden", "true");
    canvas.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      if (canvas !== this.DOM.canvas) return;
      live.delete(this);
      this.gl = null;
      if (this.timeline?.isActive()) this.show();
    });
    return canvas;
  }

  acquire() {
    if (this.destroyed) return false;
    if (this.gl && !this.gl.isContextLost()) {
      live.delete(this);
      live.add(this);
      return true;
    }
    const canvas = this.createCanvas();
    this.DOM.canvas.replaceWith(canvas);
    this.DOM.canvas = canvas;
    this.setUp();
    if (!this.gl) return false;
    this.maxTextureSize = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
    this.draw();
    live.add(this);

    for (const other of live) {
      if (live.size <= settings.live) break;
      if (other !== this && !other.timeline?.isActive()) other.release();
    }
    return true;
  }

  release() {
    live.delete(this);
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
  }

  split() {
    const { letter, line, overlap } = this.timing;
    let time = 0;
    let lineStart = 0;
    this.DOM.el.querySelectorAll("[data-line]").forEach((lineEl, index) => {
      const split = SplitText.create(lineEl, {
        type: "words, chars",
        wordsClass: this.wordsClass,
        charsClass: this.charsClass,
      });
      this.splits.push(split);
      const chars = split.chars;
      if (index > 0) time = overlap ? lineStart + line : time + line;
      lineStart = time;
      chars.forEach(() => {
        this.letters.push({ delay: time, seed: this.rng() });
        time += letter;
      });
      this.lines.push({ el: lineEl, chars });
      lineEl.classList.add("is-ready");
    });
    this.maxDelay = this.letters.reduce(
      (max, { delay }) => Math.max(max, delay),
      0,
    );
  }

  setUp() {
    this.gl = null;
    const gl = this.DOM.canvas.getContext("webgl2", {
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl || gl.isContextLost()) return;

    const program = createProgram(gl, VERTEX, PRELUDE + this.fragment);
    if (!program) return;
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    [
      "uTexture",
      "uTime",
      "uDuration",
      "uMaxDelay",
      "uResolution",
      "uPixelRatio",
      "uFontSize",
      "uColor",
    ].forEach((name) => {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    });
    gl.uniform1i(this.uniforms.uTexture, 0);
    gl.uniform1f(this.uniforms.uDuration, this.duration);
    gl.uniform1f(this.uniforms.uMaxDelay, this.maxDelay);
    this.gl = gl;
  }

  draw() {
    const gl = this.gl;
    if (!gl || this.destroyed) return;
    const { canvas } = this.DOM;
    const { data, width, height, left, top, pixelRatio, fontSize, color } =
      this.build();
    if (!data) return;
    canvas.width = width;
    canvas.height = height;
    Object.assign(canvas.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width / pixelRatio}px`,
      height: `${height / pixelRatio}px`,
    });
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      data,
    );
    gl.viewport(0, 0, width, height);
    gl.uniform2f(this.uniforms.uResolution, width, height);
    gl.uniform1f(this.uniforms.uPixelRatio, pixelRatio);
    gl.uniform1f(this.uniforms.uFontSize, fontSize);
    gl.uniform4f(
      this.uniforms.uColor,
      color[0] / 255,
      color[1] / 255,
      color[2] / 255,
      color[3] / 255,
    );
    this.textAlpha = color[3] / 255;
  }

  build() {
    if (this.destroyed) return {};
    const el = this.DOM.el;
    const ctx = this.context;
    const style = getComputedStyle(el);
    const em = parseFloat(style.fontSize);
    const [padX, padY] = this.pad.map((value) =>
      typeof value === "string" ? parseFloat(value) * em : value,
    );
    const box = el.getBoundingClientRect();
    const maxSize = this.maxTextureSize ?? 4096;
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      settings.maxPixelRatio,
      maxSize / (box.width + 2 * padX + 2),
      maxSize / (box.height + 2 * padY + 2),
    );

    const left = -padX - fract((box.left - padX) * pixelRatio) / pixelRatio;
    const top = -padY;
    const width = Math.ceil((box.width + padX - left) * pixelRatio);
    const height = Math.ceil((box.height + 2 * padY) * pixelRatio);
    if (width < 1 || height < 1) return {};

    ctx.canvas.width = 1;
    ctx.canvas.height = 1;
    ctx.fillStyle = style.color;
    ctx.fillRect(0, 0, 1, 1);
    const color = ctx.getImageData(0, 0, 1, 1).data;

    const fonts = this.lines.map((line) => getComputedStyle(line.el).font).join();
    const key = [width, height, left, top, pixelRatio, fonts].join();
    if (this.built?.key === key) return { ...this.built, color };
    if (this.building === key) return {};

    ctx.canvas.width = width;
    ctx.canvas.height = height;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, -left * pixelRatio, -top * pixelRatio);
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    const boxes = [];
    this.lines.forEach((line) => {
      const lineStyle = getComputedStyle(line.el);
      ctx.font = `${lineStyle.fontStyle} ${lineStyle.fontWeight} ${lineStyle.fontSize} ${lineStyle.fontFamily}`;
      const baseline = getBaseline(line.chars[0]);
      line.chars.forEach((char) => {
        const rect = char.getBoundingClientRect();
        const x = rect.left - box.left;
        const y = rect.top - box.top;
        ctx.fillText(char.textContent, x, y + baseline);
        boxes.push([
          Math.floor((x - left) * pixelRatio),
          Math.floor((y - top) * pixelRatio),
          Math.ceil((x + rect.width - left) * pixelRatio),
          Math.ceil((y + rect.height - top) * pixelRatio),
        ]);
      });
    });

    this.building = key;
    runJob({
      pixels: ctx.getImageData(0, 0, width, height).data,
      width,
      height,
      boxes,
      reach: Math.round(Math.max(padX, padY) * pixelRatio),
      spread: this.blur * em * pixelRatio,
      smooth: this.smoothStart * em * pixelRatio,
      delays: this.letters.map((letter) => letter.delay),
      seeds: this.letters.map((letter) => 1 + Math.floor(letter.seed * 254)),
      maxDelay: this.maxDelay,
      edge: settings.edge,
    }).then((data) => {
      if (this.destroyed || this.building !== key) return;
      this.building = null;
      if (!data) {
        if (this.isWaiting) this.show();
        return;
      }
      this.built = { key, data, width, height, left, top, pixelRatio, fontSize: em };
      this.onBuilt();
    });
    return {};
  }

  onBuilt() {
    if (this.destroyed) return;
    if (this.gl) {
      this.draw();
      if (this.timeline?.isActive()) this.render();
    }
    if (this.isWaiting) {
      this.play();
      return;
    }
    if (!this.gl && !prefersReducedMotion()) {
      whenStill(() => {
        if (!this.destroyed && !this.gl && this.built) this.acquire();
      });
    }
  }

  render() {
    if (!this.gl) return;
    this.gl.uniform1f(this.uniforms.uTime, this.clock.time);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  play() {
    if (this.destroyed) return;
    this.reset();
    if (!this.build().data) {
      this.isWaiting = true;
      return;
    }
    if (!this.acquire()) {
      this.show();
      return;
    }
    const total = this.maxDelay + this.duration + settings.hold;
    this.DOM.canvas.classList.add("is-visible");
    this.render();
    this.timeline = gsap
      .timeline({ onComplete: () => this.show() })
      .to(this.clock, {
        time: total,
        duration: total,
        ease: "none",
        onUpdate: () => this.render(),
      })
      .call(() => {
        gsap.set(this.lineEls(), { opacity: 0 });
        this.DOM.el.classList.remove("is-masked");
      })
      .to(this.handover, {
        canvas: 0,
        duration: settings.handover,
        ease: "power1.inOut",
        onUpdate: () => this.blend(),
      });
  }

  lineEls() {
    return this.lines.map((line) => line.el);
  }

  blend() {
    const c = this.handover.canvas;
    const a = this.textAlpha ?? 1;
    this.DOM.canvas.style.opacity = String(c);
    gsap.set(this.lineEls(), {
      opacity: a * c >= 1 ? 1 : (1 - c) / (1 - a * c),
    });
  }

  reset() {
    this.show();
    this.clock.time = 0;
    this.handover.canvas = 1;
    this.DOM.el.classList.add("is-masked");
  }

  show() {
    this.timeline?.kill();
    this.timeline = null;
    this.isWaiting = false;
    this.DOM.el.classList.remove("is-masked");
    this.DOM.canvas?.classList.remove("is-visible");
    if (this.DOM.canvas) gsap.set(this.DOM.canvas, { clearProps: "opacity" });
    if (this.lines.length) gsap.set(this.lineEls(), { clearProps: "opacity" });
  }

  refresh() {
    if (this.destroyed) return;
    this.draw();
    if (this.timeline?.isActive()) this.render();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.show();
    this.release();
    this.DOM.canvas?.remove();
    this.DOM.canvas = null;
    this.splits.forEach((split) => split.revert());
    this.splits = [];
    this.lines.forEach((line) => line.el.classList.remove("is-ready"));
    this.lines = [];
    this.letters = [];
    this.built = null;
    this.building = null;
    this.gl = null;
  }
}

globalThis.GLText = GLText;
