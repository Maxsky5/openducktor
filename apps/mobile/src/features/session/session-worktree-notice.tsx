import {
  type TaskWorktreeIssue,
  useWorktreeNotice,
} from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAnnounce } from "@/ui/use-announce";
import { SessionButton } from "./session-button";
import { SessionOfferRow } from "./session-offer-row";
import { WorktreeBranchQuestion } from "./worktree-branch-question";

/** The desktop `AgentChatWorktreeNotice`: restores the missing task worktree in one tap. */
export function SessionWorktreeNotice(issue: TaskWorktreeIssue): ReactElement {
  const notice = useWorktreeNotice(issue);
  useAnnounce(notice.error);
  return (
    <View style={styles.wrap}>
      <SessionOfferRow title={notice.title} detail={notice.detail} error={notice.error}>
        <SessionButton
          label={notice.actionLabel}
          icon={notice.kind === "restore" ? "rotate-ccw" : "refresh"}
          variant="outline"
          command
          loading={notice.isPending}
          onPress={notice.onAction}
        />
      </SessionOfferRow>
      <WorktreeBranchQuestion choice={notice.choice} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { paddingHorizontal: theme.space.md, paddingVertical: theme.space.sm },
}));
