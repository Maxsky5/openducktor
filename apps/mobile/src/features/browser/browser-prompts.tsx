import {
  answerBrowserPrompt,
  uploadBrowserFiles,
} from "@openducktor/frontend-core/browser/browser-prompts";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import {
  type BrowserPrompt,
  type BrowserPromptAnswer,
  type BrowserDownload,
} from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { Text } from "@/ui/text";
import { TextField } from "@/ui/fields";
import { Button } from "@/ui/button";
import { useFileMenu } from "@/features/files/file-menu";
import { pickDocuments } from "@/platform/device-files";

export function Prompt({
  prompt,
  tabId,
  runnerId,
  report,
}: {
  prompt: BrowserPrompt;
  tabId: string;
  runnerId: string;
  report: (error: Error) => void;
}) {
  const { host, stagedFiles } = useClientConnection();
  const ref = { runnerId, tabId };
  const answer = (value: BrowserPromptAnswer) =>
    answerBrowserPrompt(host.client, ref, prompt.promptId, value);
  const [text, setText] = useState(prompt.kind === "dialog" ? prompt.defaultPrompt : "");
  async function reply(yes: boolean) {
    switch (prompt.kind) {
      case "dialog":
        return answer({ kind: "dialog", accept: yes, promptText: text });
      case "permission":
        return answer({ kind: "permission", allow: yes });
      case "certificate":
        return answer({ kind: "certificate", proceed: yes });
      case "leave_page":
        return answer({ kind: "leave_page", leave: yes });
      case "file_chooser": {
        if (!yes) return answer({ kind: "file_chooser", paths: [] });
        const files = await pickDocuments({ types: ["*/*"], multiple: prompt.multiple });
        return uploadBrowserFiles(
          { ...ref, promptId: prompt.promptId },
          prompt.multiple,
          files,
          stagedFiles.stage,
          answer,
        );
      }
    }
  }
  return (
    <ScrollView
      style={{ flexGrow: 0, maxHeight: "50%" }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 12, gap: 12 }}
    >
      <Text variant="callout" weight="medium">
        {prompt.kind === "dialog"
          ? prompt.message
          : prompt.kind === "permission"
            ? prompt.origin + " requests " + prompt.permission
            : prompt.kind === "certificate"
              ? prompt.host + " · " + prompt.error
              : prompt.kind === "file_chooser"
                ? "Choose files to upload?"
                : "Leave this page?"}
      </Text>
      {prompt.kind === "dialog" && prompt.type === "prompt" && (
        <TextField label="Answer" value={text} onChangeText={setText} />
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 12 }}>
        {[false, true].map((yes) => (
          <Button
            key={String(yes)}
            variant={yes ? "filled" : "outline"}
            label={yes ? "Confirm" : "Cancel"}
            onPress={() => void reply(yes).catch(report)}
          />
        ))}
      </View>
    </ScrollView>
  );
}

export function Download({ download, runnerId }: { download: BrowserDownload; runnerId: string }) {
  const file = download.file;
  if (!file)
    return (
      <Text variant="footnote" style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
        {download.fileName} · {download.error ?? download.receivedBytes + " bytes"}
      </Text>
    );
  return <Save runnerId={runnerId} file={file} />;
}
function Save({
  file,
  runnerId,
}: {
  file: NonNullable<BrowserDownload["file"]>;
  runnerId: string;
}) {
  const menu = useFileMenu({
    runnerId,
    file: { ...file, access: "local" },
    scope: { kind: "local" },
  });
  return (
    <Button
      variant="outline"
      style={{ marginHorizontal: 12, marginBottom: 8 }}
      icon="download"
      label={"Save " + menu.title}
      onPress={() => menu.select("share")}
    />
  );
}
