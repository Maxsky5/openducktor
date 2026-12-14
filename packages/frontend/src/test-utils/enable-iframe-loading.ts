declare global {
  interface Window {
    happyDOM?: {
      settings: {
        enableIframePageLoading: boolean;
        disableIframePageLoading: boolean;
      };
    };
  }
}

export const enableIframeLoading = () => {
  const settings = window.happyDOM?.settings;
  const previous = settings
    ? { enable: settings.enableIframePageLoading, disable: settings.disableIframePageLoading }
    : null;
  if (settings) {
    settings.enableIframePageLoading = true;
    settings.disableIframePageLoading = false;
  }
  return () => {
    if (settings && previous) {
      settings.enableIframePageLoading = previous.enable;
      settings.disableIframePageLoading = previous.disable;
    }
  };
};
