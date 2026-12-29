// SegmentedControlRoot of components/ui/segmented-control.tsx in size lg. Its items are Segment
// elements in the children.
import type { ComponentProps, ReactElement } from "react";
import { classes } from "../classes";
import "./Segmented.css";

export function Segmented({ className, ...attributes }: ComponentProps<"div">): ReactElement {
  return <div className={classes("ui-segmented", className)} {...attributes} />;
}
