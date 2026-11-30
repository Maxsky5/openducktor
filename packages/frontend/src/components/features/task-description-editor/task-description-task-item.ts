import { TASK_CHECKBOX_CLASS_NAME } from "@/components/ui/markdown-variants";
import { TaskDescriptionTaskItem } from "./task-description-markdown-extensions";

const TIPTAP_MISMATCH =
  "The Tiptap TaskItem node view changed. Align all Tiptap packages before starting the editor.";

/**
 * A task item of the visual editor with the checkbox of the Markdown view. The label gets the
 * `data-markdown-task` marker of the view, so the task list rules of `markdown.css` apply. Tiptap
 * keeps the native `checked` state, so the checked look reads `:checked`.
 */
export const VisualTaskItem = TaskDescriptionTaskItem.extend({
  addNodeView() {
    const render = this.parent?.();
    if (!render) throw new Error(TIPTAP_MISMATCH);
    return (props) => {
      const view = render(props);
      const label = view.dom instanceof HTMLElement ? view.dom.firstElementChild : null;
      const checkbox = label?.querySelector("input");
      if (!(label instanceof HTMLLabelElement) || !checkbox) throw new Error(TIPTAP_MISMATCH);
      label.dataset.markdownTask = "";
      checkbox.className = `${TASK_CHECKBOX_CLASS_NAME} grid appearance-none place-content-center checked:border-primary checked:bg-primary checked:text-primary-foreground`;
      return view;
    };
  },
});
