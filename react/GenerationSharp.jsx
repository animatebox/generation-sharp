"use client";

/**
 * AnimateBox.dev — Generation Sharp (React)
 * https://animatebox.dev
 *
 * Thin client wrapper around createGenerationSharp. Children must include
 * elements marked with data-line. Requires WebGL2.
 *
 * © AnimateBox.dev — free / licensed use per product terms.
 */

import { useEffect, useRef } from "react";
import { createGenerationSharp } from "./generation-sharp.js";
import "./GenerationSharp.css";

/**
 * @param {{
 *   children?: import("react").ReactNode,
 *   generations?: number,
 *   generation?: number,
 *   fastest?: number,
 *   slip?: number,
 *   blur?: number,
 *   letter?: number,
 *   line?: number,
 *   overlap?: boolean,
 *   pad?: string | number | [string | number, string | number],
 *   seed?: number | null,
 *   autoplay?: boolean,
 *   replayOnClick?: boolean,
 *   className?: string,
 *   as?: keyof HTMLElementTagNameMap,
 * }} props
 */
export function GenerationSharp({
  children,
  generations = 6,
  generation = 0.15,
  fastest = 0.55,
  slip = 1.4,
  blur = 0.06,
  letter = 0.035,
  line = 0.25,
  overlap = false,
  pad = "0.6em",
  seed = null,
  autoplay = true,
  replayOnClick = true,
  className = "",
  as: Tag = "div",
}) {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;

    const instance = createGenerationSharp(root, {
      generations,
      generation,
      fastest,
      slip,
      blur,
      letter,
      line,
      overlap,
      pad,
      seed,
      autoplay,
      replayOnClick,
    });

    return () => instance.destroy();
  }, [
    generations,
    generation,
    fastest,
    slip,
    blur,
    letter,
    line,
    overlap,
    pad,
    seed,
    autoplay,
    replayOnClick,
    children,
  ]);

  return (
    <Tag
      ref={rootRef}
      className={`ab-generation-sharp ${className}`.trim()}
      data-animatebox="generation-sharp"
      data-ab-brand="AnimateBox.dev"
    >
      {children}
    </Tag>
  );
}

export default GenerationSharp;
