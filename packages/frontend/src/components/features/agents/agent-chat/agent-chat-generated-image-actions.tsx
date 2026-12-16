import { Check, Copy, Download } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopyImageToClipboard } from "@/lib/use-copy-image-to-clipboard";

type AgentChatGeneratedImageActionsProps = {
  src: string;
  blob: Blob;
};

export function AgentChatGeneratedImageActions({
  src,
  blob,
}: AgentChatGeneratedImageActionsProps): ReactElement {
  const { copied, isCopying, copyImageBlob } = useCopyImageToClipboard();
  const copyImage = (): Promise<void> => copyImageBlob(() => blob);

  return (
    <TooltipProvider>
      <div className="flex shrink-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button asChild variant="ghost" size="icon" className="size-8 text-muted-foreground">
              <a href={src} download="generated-image.png" aria-label="Download generated image">
                <Download aria-hidden="true" />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Download image</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground"
              aria-label="Copy generated image"
              aria-disabled={isCopying}
              aria-busy={isCopying}
              onClick={() => void copyImage()}
            >
              {copied ? (
                <Check aria-hidden="true" className="text-success-icon" />
              ) : (
                <Copy aria-hidden="true" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{copied ? "Copied" : "Copy image"}</TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}
