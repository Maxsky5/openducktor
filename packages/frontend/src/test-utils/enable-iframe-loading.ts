declare global {
  interface Window {
    happyDOM: {
      settings: {
        enableIframePageLoading: boolean;
        disableIframePageLoading: boolean;
      };
    };
  }
}

export const enableIframeLoading = () => {
  const { settings } = window.happyDOM;
  const { enableIframePageLoading, disableIframePageLoading } = settings;
  settings.enableIframePageLoading = true;
  settings.disableIframePageLoading = false;
  return () => {
    settings.enableIframePageLoading = enableIframePageLoading;
    settings.disableIframePageLoading = disableIframePageLoading;
  };
};
