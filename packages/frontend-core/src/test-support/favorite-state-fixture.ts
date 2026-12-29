import type { ModelPickerFavoriteState } from "../sessions/model-selection/model-picker-model";

/** Loaded model favorites with an empty list and callbacks that do nothing. */
export const createFavoriteStateFixture = (
  overrides: Partial<ModelPickerFavoriteState> = {},
): ModelPickerFavoriteState => ({
  favorites: [],
  isLoading: false,
  readError: null,
  isMutationPending: false,
  mutationError: null,
  canMutate: true,
  toggleFavorite: () => {},
  retryRead: () => {},
  retryMutation: () => {},
  ...overrides,
});
