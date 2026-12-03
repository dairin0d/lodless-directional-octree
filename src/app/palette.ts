/** Pleasant random colors for the 2D explainer: golden-angle hues with varied lightness. */
export function seededPalette(seed: number): () => string {
  let hue = seed % 360;
  let step = 0;
  return () => {
    hue = (hue + 137.508) % 360;
    step++;
    return `hsl(${hue.toFixed(0)}, ${55 + (step % 3) * 12}%, ${48 + (step % 2) * 14}%)`;
  };
}
