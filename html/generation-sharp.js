/**
 * AnimateBox.dev — Generation Sharp (HTML/JS)
 * https://animatebox.dev
 *
 * Letters arrive in reading order as worn photocopy generations—swollen
 * strokes, crushed contrast, toner specks, slight misregistration—then step
 * back through cleaner copies until the crisp letter. Drawn in WebGL2 over
 * the DOM text.
 *
 * © AnimateBox.dev — free / licensed use per product terms.
 */

/* Classic script — expects globalThis.GLText from ./gl-text.js (file:// safe).
 * Do not `const GLText = …` here: class GLText already binds that name globally. */
if (!globalThis.GLText) {
  throw new Error(
    "createGenerationSharp: globalThis.GLText missing — load ./gl-text.js first",
  );
}

const DEFAULTS = {
  /** Copies a letter comes back through, from the worst to the crisp letter */
  generations: 6,
  /** Seconds each copy lasts for the slowest letters */
  generation: 0.15,
  /** The quickest letters take this share of the slowest one's time */
  fastest: 0.55,
  /** px the worst copy lands out of place */
  slip: 1.4,
  /** Softness of the blurred letters strokes swell from, in em */
  blur: 0.06,
  /** Seconds between the starts of two letters */
  letter: 0.035,
  /** Seconds of pause before each new line (or between line starts if overlap) */
  line: 0.25,
  /** Whether line starts overlap instead of waiting for the previous line */
  overlap: false,
  /** How far the canvas reaches past the text, px or em */
  pad: "0.6em",
  /** Optional seed for deterministic letter wear (null = random) */
  seed: null,
  /** Auto-play on create (honors reduced motion → show) */
  autoplay: true,
  /** Replay when the root is clicked */
  replayOnClick: true,
};

/**
 * @param {number} seed
 */
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * @param {typeof DEFAULTS} opts
 */
function buildFragment(opts) {
  return `
const float GENERATIONS = ${Number(opts.generations).toFixed(1)};
const float FASTEST = ${Number(opts.fastest).toFixed(3)};
const float SLIP = ${Number(opts.slip).toFixed(2)};
const float CUT_FIRST = 0.36;
const float CUT_WORST = 0.17;
const float CELL = 1.6;

void main() {
    vec4 here = texel();
    float time = uTime - letterStart(here);

    if ( !hasLetter(here) || time < 0.0 ) {
        fragColor = vec4(0.0);
        return;
    }

    float seed = letterSeed(here);
    float pace = uDuration * mix(FASTEST, 1.0, seed) / GENERATIONS;
    float generation = max(0.0, GENERATIONS - floor(time / pace));
    if ( generation == 0.0 ) {
        fragColor = paint(here.r * uColor.a);
        return;
    }
    float worn = generation / GENERATIONS;
    vec2 copy = vec2(generation * 7.31, seed * 113.7);
    vec2 p = pixel();

    vec2 slip = (vec2(hash(copy), hash(copy + 19.1)) - 0.5) * 2.0 * SLIP * worn;
    vec4 original = texelAt(-slip);

    float cut = mix(CUT_FIRST, CUT_WORST, worn);
    float toner = max(original.r, smoothstep(cut - 0.03, cut + 0.03, original.g));
    float hard = mix(0.3, 0.05, worn);
    toner = smoothstep(0.5 - hard, 0.5 + hard, toner);
    float holes = 0.4 * worn;
    toner *= smoothstep(holes - 0.05, holes + 0.05, noise(p * vec2(0.6, 1.2) + copy));

    vec2 cell = floor(p / CELL);
    vec2 key = cell + copy;
    float near = smoothstep(0.02, 0.25, original.g);
    float speck = 0.0;
    if ( hash(key) < worn * (0.015 + 0.35 * near) ) {
        vec2 centre = (cell + 0.35 + 0.3 * vec2(hash(key + 3.7), hash(key + 5.3))) * CELL;
        float radius = mix(0.25, 0.55, hash(key + 9.1));
        float edge = 0.5 / uPixelRatio;
        speck = 1.0 - smoothstep(radius - edge, radius + edge, distance(p, centre));
    }

    float density = mix(1.0, 0.8 + 0.2 * noise(p * 0.3 + copy), worn);
    fragColor = paint(max(toner, speck) * density * uColor.a);
}
`;
}

/**
 * @param {HTMLElement | string} target
 * @param {Partial<typeof DEFAULTS>} options
 * @returns {{
 *   play: () => void;
 *   reset: () => void;
 *   show: () => void;
 *   refresh: () => void;
 *   setOptions: (next: object) => void;
 *   destroy: () => void;
 * }}
 */
function createGenerationSharp(target, options = {}) {
  const root =
    typeof target === "string" ? document.querySelector(target) : target;
  if (!root) throw new Error("createGenerationSharp: root element not found");

  const lineEls = [...root.querySelectorAll("[data-line]")];
  if (!lineEls.length) {
    throw new Error("createGenerationSharp: mark each line with [data-line]");
  }

  const opts = { ...DEFAULTS, ...options };
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;

  root.classList.add("ab-generation-sharp");
  root.dataset.animatebox = "generation-sharp";
  root.dataset.abBrand = "AnimateBox.dev";

  const plain = lineEls.map((line) => line.textContent.trim()).join(" ");
  const sr = document.createElement("p");
  sr.className = "ab-generation-sharp__sr";
  sr.textContent = plain;
  root.before(sr);
  root.setAttribute("aria-hidden", "true");

  const rng =
    opts.seed == null ? Math.random : createRng(Number(opts.seed) || 1);

  /** @type {GLText | null} */
  let engine = null;
  let destroyed = false;

  function createEngine() {
    return new globalThis.GLText(root, {
      fragment: buildFragment(opts),
      duration: opts.generations * opts.generation,
      blur: opts.blur,
      letter: opts.letter,
      line: opts.line,
      overlap: opts.overlap,
      pad: opts.pad,
      canvasClass: "ab-generation-sharp__gl",
      wordsClass: "ab-generation-sharp__word",
      charsClass: "ab-generation-sharp__char",
      rng,
    });
  }

  if (!reducedMotion) {
    engine = createEngine();
  }

  const onClick = () => {
    if (destroyed || reducedMotion) return;
    play();
  };
  if (opts.replayOnClick) root.addEventListener("click", onClick);

  const onResize = () => {
    if (destroyed || !engine) return;
    engine.refresh();
  };
  window.addEventListener("resize", onResize);

  function play() {
    if (destroyed) return;
    if (reducedMotion || !engine) {
      show();
      return;
    }
    engine.play();
  }

  function reset() {
    if (destroyed) return;
    if (!engine) return;
    engine.reset();
  }

  function show() {
    if (destroyed) return;
    if (!engine) return;
    engine.show();
  }

  function refresh() {
    if (destroyed || !engine) return;
    engine.refresh();
  }

  function setOptions(next = {}) {
    if (destroyed) return;
    Object.assign(opts, next);
    // Shader constants + letter seeds need a rebuild; keep DOM lines intact
    // by destroying the WebGL layer only and remounting after SplitText revert.
    const wasPlaying = Boolean(engine?.timeline?.isActive());
    const nextRng =
      opts.seed == null ? Math.random : createRng(Number(opts.seed) || 1);
    engine?.destroy();
    // After destroy, SplitText is reverted — recreate engine on same [data-line]s
    engine = reducedMotion
      ? null
      : new globalThis.GLText(root, {
          fragment: buildFragment(opts),
          duration: opts.generations * opts.generation,
          blur: opts.blur,
          letter: opts.letter,
          line: opts.line,
          overlap: opts.overlap,
          pad: opts.pad,
          canvasClass: "ab-generation-sharp__gl",
          wordsClass: "ab-generation-sharp__word",
          charsClass: "ab-generation-sharp__char",
          rng: nextRng,
        });
    if (wasPlaying) play();
    else reset();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener("resize", onResize);
    root.removeEventListener("click", onClick);
    engine?.destroy();
    engine = null;
    sr.remove();
    root.removeAttribute("aria-hidden");
    root.classList.remove("ab-generation-sharp");
    delete root.dataset.animatebox;
    delete root.dataset.abBrand;
  }

  if (reducedMotion) {
    // Plain DOM text stays visible; no WebGL
  } else if (opts.autoplay) {
    const start = () => play();
    if (document.fonts?.ready) document.fonts.ready.then(start);
    else start();
  } else {
    reset();
  }

  return {
    play,
    reset,
    show,
    refresh,
    setOptions,
    destroy,
  };
}

globalThis.createGenerationSharp = createGenerationSharp;
