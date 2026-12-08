import { DismissableLayerBranch } from "@radix-ui/react-dismissable-layer";
import { type CSSProperties, useEffect, useRef } from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { ArrowUpRight } from "lucide-react";

const themeStyle: CSSProperties & Record<`--${string}`, string> = {
  "--normal-bg": "var(--card)",
  "--normal-text": "var(--foreground)",
  "--normal-border": "var(--border)",
};

export function Toaster({ style, ...props }: ToasterProps) {
  const sectionRef = useRef<HTMLElement>(null);

  // Each toast box covers the page. The list around the toasts has no height, because the toasts
  // are absolutely positioned inside it.
  useEffect(() => {
    const section = sectionRef.current;
    if (section === null) return;
    const mark = (): void => {
      for (const toast of section.querySelectorAll("[data-sonner-toast]")) {
        toast.setAttribute("data-page-occluder", "");
      }
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(section, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <DismissableLayerBranch>
      <Sonner
        ref={sectionRef}
        position="bottom-right"
        richColors={false}
        closeButton
        expand
        visibleToasts={5}
        style={{ ...themeStyle, ...style }}
        toastOptions={{
          classNames: {
            // The icon, the title, the action, and the close button share the first line. The action
            // keeps the title clear of the close button, so the title needs no room of its own.
            toast:
              "group !items-start border border-border bg-card/95 [&:has([data-button])_[data-title]]:pr-0 text-foreground shadow-xl shadow-foreground/10 backdrop-blur",
            content: "gap-1.5",
            title: "pr-7 text-sm font-semibold",
            // Sonner sets this color outside Tailwind's CSS layer.
            description: "whitespace-pre-wrap break-words text-xs !text-muted-foreground",
            icon: "mt-0.5 text-muted-foreground",
            closeButton:
              "!left-auto !right-3 !top-3 !mt-0 !transform-none !size-7 rounded-md border border-border bg-card text-muted-foreground opacity-100 transition hover:!border-border hover:!bg-accent hover:!text-foreground",
            // The action has the size of a small button and keeps clear of the close button. A toast
            // that puts its action on its own row sets `--toast-action-top` and `--toast-action-end`
            // to 0.
            actionButton:
              "!mt-[var(--toast-action-top,-0.25rem)] !mr-[var(--toast-action-end,2rem)] !h-7 !rounded-md !px-3 !text-xs !font-medium !bg-primary !text-primary-foreground hover:!bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring",
            cancelButton:
              "bg-muted text-foreground hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring",
            success: "border-l-4 border-l-success-accent [&_[data-icon]]:text-success-accent",
            error: "border-l-4 border-l-destructive-accent [&_[data-icon]]:text-destructive-accent",
            warning: "border-l-4 border-l-warning-accent [&_[data-icon]]:text-warning-accent",
            info: "border-l-4 border-l-info-accent [&_[data-icon]]:text-info-accent",
          },
        }}
        {...props}
      />
    </DismissableLayerBranch>
  );
}

export function NotificationOpenLabel() {
  return (
    <span className="inline-flex items-center justify-center gap-2">
      Open
      <ArrowUpRight className="size-3.5" aria-hidden={true} />
    </span>
  );
}
