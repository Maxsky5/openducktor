import type { SettingsRepoConfig } from "@openducktor/contracts";
import type { ReactElement } from "react";
import {
  RepositoryModelDefaultsFields,
  type RepositoryModelDefaultsFieldsProps,
} from "@/components/features/repository/model-defaults/repository-model-defaults-fields";

type RepositoryAgentsSectionProps = Omit<
  RepositoryModelDefaultsFieldsProps,
  "selectedRepoConfig" | "onUpdateSelectedRepoConfig"
> & {
  selectedRepoConfig: SettingsRepoConfig;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

export function RepositoryAgentsSection(props: RepositoryAgentsSectionProps): ReactElement {
  return (
    <RepositoryModelDefaultsFields
      {...props}
      onUpdateSelectedRepoConfig={(updater) =>
        props.onUpdateSelectedRepoConfig((current) => ({
          ...current,
          ...updater(current),
        }))
      }
    />
  );
}
