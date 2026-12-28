import type { RepoStoreHealth } from "@openducktor/contracts";

const defaultRepoStoreDetail = (health: RepoStoreHealth): string => {
  switch (health.category) {
    case "healthy":
      return "The host database is ready.";
    case "check_call_failed":
      return "OpenDucktor could not check the task store health.";
    case "database_unavailable":
      return "SQLite task store database is unavailable.";
  }
};

export const getRepoStoreDetail = (health: RepoStoreHealth): string => {
  return health.detail ?? defaultRepoStoreDetail(health);
};

export const getRepoStoreCategoryLabel = (health: RepoStoreHealth): string => {
  switch (health.category) {
    case "healthy":
      return "Healthy";
    case "check_call_failed":
      return "Check failed";
    case "database_unavailable":
      return "Database unavailable";
  }
};

export const getRepoStoreStatusLabel = (health: RepoStoreHealth): string => {
  switch (health.status) {
    case "ready":
      return "Ready";
    case "degraded":
      return "Degraded";
    case "blocking":
      return "Blocked";
  }
};

export const buildRepoStoreUnavailableDescription = (health: RepoStoreHealth): string => {
  const detail = getRepoStoreDetail(health);

  switch (health.category) {
    case "check_call_failed":
      return `Task store diagnostics unavailable. ${detail}`;
    case "database_unavailable":
      return `Task store unavailable. ${detail}`;
    case "healthy":
      return detail;
  }
};
