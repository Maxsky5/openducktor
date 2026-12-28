import { Bell, Check, Cpu, FolderGit2, Route } from "lucide-react";
import { type ReactElement, type ReactNode, type Ref, useLayoutEffect, useRef } from "react";
import { OpenDucktorMark } from "@/components/layout/openducktor-mark";
import { ThemePicker } from "@/components/layout/theme-picker";
import { useTheme } from "@/components/layout/theme-provider";
import { HostSwitcher } from "@/components/layout/host-connection";
import { getAppVersion } from "@/lib/app-version";
import { cn } from "@/lib/utils";

const APP_VERSION = getAppVersion();

export type OnboardingStage = "welcome" | "runtimes" | "notifications" | "workspace";

const ONBOARDING_STAGES = [
  {
    id: "welcome",
    label: "Welcome",
    icon: Route,
  },
  {
    id: "runtimes",
    label: "Coding agents",
    icon: Cpu,
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
  },
  {
    id: "workspace",
    label: "Workspace",
    icon: FolderGit2,
  },
] as const;

type OnboardingLayoutProps = {
  stage: OnboardingStage;
  /** Extra header controls, such as the diagnostics trigger. */
  headerActions?: ReactNode;
  children: ReactNode;
};

const themeLabelId = "onboarding-theme-label";

/** The app header outside the workspace shell: brand, host, extra actions, and theme. */
function OnboardingHeader({ actions }: { actions?: ReactNode }): ReactElement {
  const { themePreference, setThemePreference } = useTheme();
  return (
    <header className="electron-titlebar-safe-area -mt-5 flex items-center justify-between gap-2 pt-5 pb-5 sm:gap-4 sm:-mt-7 sm:pt-7">
      <div className="flex items-center gap-3">
        <OpenDucktorMark className="size-9" />
        <div className="hidden flex-col sm:flex">
          <span className="text-base font-semibold tracking-tight">OpenDucktor</span>
          {APP_VERSION ? (
            <span className="text-xs text-muted-foreground">{APP_VERSION}</span>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-1 sm:gap-2">
        <HostSwitcher />
        {actions}
        <span id={themeLabelId} className="sr-only">
          Theme
        </span>
        <ThemePicker
          value={themePreference}
          onValueChange={setThemePreference}
          triggerAriaLabelledBy={themeLabelId}
          triggerClassName="w-44 max-sm:w-[min(9rem,37vw)] max-sm:px-2"
        />
      </div>
    </header>
  );
}

/**
 * The frame of a page outside the workspace shell: the scroll area, the native title bar surface,
 * and the app header above the content.
 */
export function OnboardingFrame({
  ref,
  stage,
  headerActions,
  className,
  children,
}: {
  ref?: Ref<HTMLElement>;
  /** The onboarding stage, which resets the scroll position when it changes. */
  stage?: OnboardingStage;
  headerActions?: ReactNode;
  /** The width of the content column. */
  className: string;
  children: ReactNode;
}): ReactElement {
  return (
    <main
      ref={ref}
      data-stage={stage}
      className="onboarding-shell h-[100dvh] min-h-0 overflow-y-auto bg-background text-foreground"
    >
      <div
        className="electron-native-controls-surface fixed inset-x-0 top-0 z-10 w-full"
        aria-hidden="true"
      />
      <div
        className={cn(
          "mx-auto flex min-h-[100dvh] w-full flex-col px-4 py-5 sm:px-6 sm:py-7 lg:px-8",
          className,
        )}
      >
        <OnboardingHeader actions={headerActions} />
        {children}
      </div>
    </main>
  );
}

export function OnboardingLayout({
  stage,
  headerActions,
  children,
}: OnboardingLayoutProps): ReactElement {
  const currentStageIndex = ONBOARDING_STAGES.findIndex((item) => item.id === stage);
  const scrollContainerRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (scrollContainer?.dataset.stage === stage) {
      scrollContainer.scrollTop = 0;
    }
  }, [stage]);

  return (
    <OnboardingFrame
      ref={scrollContainerRef}
      stage={stage}
      headerActions={headerActions}
      className="max-w-[1120px]"
    >
      <nav
        className="rounded-2xl border border-border bg-card px-1 py-3 shadow-sm sm:px-10 sm:py-5"
        aria-label="Onboarding progress"
      >
        <ol className="grid grid-cols-4">
          {ONBOARDING_STAGES.map((item, index) => {
            const complete = index < currentStageIndex;
            const current = index === currentStageIndex;
            const Icon = item.icon;
            return (
              <li
                key={item.id}
                aria-current={current ? "step" : undefined}
                className="relative min-w-0 text-center"
              >
                {index < ONBOARDING_STAGES.length - 1 ? (
                  <span
                    className={cn(
                      "absolute top-5 left-1/2 h-px w-full",
                      index < currentStageIndex ? "bg-primary" : "bg-border",
                    )}
                    aria-hidden="true"
                  />
                ) : null}
                <div className="relative flex min-w-0 flex-col items-center">
                  <span
                    className={cn(
                      "z-10 flex size-10 shrink-0 items-center justify-center rounded-full border bg-card ring-4 ring-card",
                      // A done stage and the current stage take the solid primary color in every theme.
                      complete && "border-primary bg-primary text-primary-foreground",
                      current && "border-primary bg-primary text-primary-foreground shadow-sm",
                      !complete && !current && "border-input bg-card text-muted-foreground",
                    )}
                  >
                    {complete ? (
                      <Check className="size-4" aria-hidden="true" />
                    ) : (
                      <Icon className="size-4" aria-hidden="true" />
                    )}
                  </span>
                  <span
                    className={cn(
                      "mt-2.5 block max-w-full text-[10px] min-[380px]:text-xs font-semibold sm:px-1 sm:text-sm",
                      current ? "text-foreground" : "text-muted-foreground",
                      complete && "text-foreground",
                    )}
                  >
                    {item.label}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </nav>

      <section className="min-w-0 flex-1 pb-6 pt-5" aria-live="polite">
        <div className="onboarding-stage-content">{children}</div>
      </section>
    </OnboardingFrame>
  );
}
