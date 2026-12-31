/**
 * Continues a running animation on the element that takes the place of its element. The animation
 * keeps its timeline, so the motion has no jump.
 */
export const moveAnimation = (animation: Animation, node: HTMLElement): void => {
  if (animation.playState === "running" && animation.effect instanceof KeyframeEffect)
    animation.effect.target = node;
};
