/**
 * Whether a list moves, from its scroll events. Android sends the momentum events after each drag,
 * also after a drag that ends at rest. Their end comes some frames later, so a drag that ends with
 * no velocity puts the list at rest at once.
 */
export const createListMotion = () => {
  let moving = false;
  return {
    isMoving: (): boolean => moving,
    dragStarted: (): void => {
      moving = true;
    },
    dragEnded: (velocityY: number): void => {
      moving = velocityY !== 0;
    },
    momentumEnded: (): void => {
      moving = false;
    },
  };
};
