import { IsolatedMarkdownWrapper } from "@/test-utils/isolated-markdown-wrapper";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  act,
  fireEvent,
  render as renderView,
  waitFor as testingLibraryWaitFor,
} from "@testing-library/react";
import { useState } from "react";
import { hasMarkdownMath } from "@/test-utils/markdown-math";
import { loadMarkdownModules } from "@/test-utils/markdown-modules";
import { createIntersectionObserverTestDriver } from "@/test-utils/intersection-observer-test-driver";
import TaskDescriptionEditor from "./task-description-editor";
import { preloadVisualEditor } from "./task-description-visual-editor-loader";

const render = (element: ReactNode) => renderView(element, { wrapper: IsolatedMarkdownWrapper });
const intersectionObserver = createIntersectionObserverTestDriver();

const EDITOR_WAIT_TIMEOUT_MS = 3_000;
const waitFor = <Result,>(callback: () => Result): Promise<Result> =>
  testingLibraryWaitFor(callback, { timeout: EDITOR_WAIT_TIMEOUT_MS });

const requireForm = (input: HTMLInputElement): HTMLFormElement => {
  if (!input.form) {
    throw new Error("Expected the formula input to belong to a form");
  }
  return input.form;
};

const requireElement = (parent: ParentNode, selector: string): Element => {
  const element = parent.querySelector(selector);
  if (!element) {
    throw new Error(`Expected the test fixture to contain ${selector}`);
  }
  return element;
};

const requireTextArea = (element: HTMLElement): HTMLTextAreaElement => {
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error("Expected the textbox to be a textarea");
  }
  return element;
};

const requireInput = (element: HTMLElement): HTMLInputElement => {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected the textbox to be an input");
  }
  return element;
};

const requireButton = (element: HTMLElement): HTMLButtonElement => {
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error("Expected the control to be a button");
  }
  return element;
};

const isDisabled = (button: HTMLButtonElement): boolean =>
  button.disabled || button.closest("fieldset[disabled]") !== null;

const createProps = () => ({
  disabled: false,
  workspaceId: "9f66372b-e956-47f4-af2f-77e0df2ad4e1",
  taskId: "task-1",
  onUpload: async () => ({
    assetId: "550e8400-e29b-41d4-a716-446655440000",
    scope: "description" as const,
    originalName: "diagram.png",
    verifiedMediaType: "image/png" as const,
    byteSize: 3,
  }),
  uploads: [],
  previews: new Map<string, string>(),
});

/** Waits until the editor has its lazy code. The file load reads the modules before. */
const loadVisualEditor = () => act(async () => preloadVisualEditor());

describe("TaskDescriptionEditor", () => {
  beforeEach(() => intersectionObserver.install());
  afterEach(() => intersectionObserver.restore());

  // The first Visual mount imports Tiptap and its extensions. Import them once here, so each
  // editor wait measures the mount, not this cold import, which is slow on a loaded CI runner.
  beforeAll(async () => {
    await Promise.all([
      import("./task-description-markdown"),
      import("./task-description-visual-editor"),
      loadMarkdownModules(),
    ]);
  }, 10_000);

  test("updates Markdown when text changes in an existing Visual description", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown="We need to rework the git panel."
          onChange={onChange}
        />,
      ),
    );
    const content = await waitFor(() => requireElement(view.container, ".tiptap"));
    const paragraph = requireElement(content, "p");
    const updatedDescription = "We need to rework the git panel. Updated";

    // Typing changes the DOM before ProseMirror reads it into the document model.
    await act(async () => {
      paragraph.textContent = updatedDescription;
      fireEvent.input(content, { inputType: "insertText", data: " Updated" });
    });

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(updatedDescription));
    expect(content.textContent).toBe(updatedDescription);
    // This test mounts the full Visual editor and waits for its DOM observer to emit Markdown.
  }, 5_000);

  test("locks Visual input and image paths until the form unlocks", async () => {
    const onChange = mock((_value: string) => {});
    const onUpload = mock(createProps().onUpload);
    const props = { ...createProps(), markdown: "Draft", onChange, onUpload };
    const view = render(<TaskDescriptionEditor {...props} />);
    const content = await waitFor(() => requireElement(view.container, ".tiptap"));
    expect(content.getAttribute("contenteditable")).toBe("true");
    onChange.mockClear();

    view.rerender(<TaskDescriptionEditor {...props} disabled />);
    await waitFor(() => expect(content.getAttribute("contenteditable")).toBe("false"));
    expect(isDisabled(requireButton(view.getByRole("button", { name: "Bold" })))).toBe(true);
    expect(isDisabled(requireButton(view.getByRole("button", { name: "Insert image" })))).toBe(
      true,
    );
    const image = new File([new Uint8Array([1])], "draft.png", { type: "image/png" });
    const input = requireInput(view.getByLabelText("Task description images"));
    fireEvent.change(input, { target: { files: [image] } });
    fireEvent.paste(content, { clipboardData: { files: [image] } });
    fireEvent.drop(content, { dataTransfer: { files: [image] } });
    expect(onUpload).not.toHaveBeenCalled();
    expect(onChange.mock.calls).toEqual([]);

    view.rerender(<TaskDescriptionEditor {...props} />);
    await waitFor(() => expect(content.getAttribute("contenteditable")).toBe("true"));
    expect(isDisabled(requireButton(view.getByRole("button", { name: "Bold" })))).toBe(false);
    // This test mounts Tiptap and checks three full editor renders.
  }, 5_000);

  test.each(["paste", "drop"] as const)(
    "leaves image %s events alone without an upload handler and blocks them when locked",
    async (kind) => {
      const props = { ...createProps(), onUpload: undefined, markdown: "Draft", onChange: mock() };
      const view = render(<TaskDescriptionEditor {...props} />);
      const content = await waitFor(() => requireElement(view.container, ".tiptap"));
      const surface = content.parentElement;
      if (!surface) throw new Error("Expected the editor surface");
      const image = new File([new Uint8Array([1])], "draft.png", { type: "image/png" });
      const data = { files: [image], getData: () => "" };
      const eventData = kind === "paste" ? { clipboardData: data } : { dataTransfer: data };

      // Tiptap handles text on its child. Check whether the upload surface cancels the event.
      expect(fireEvent[kind](surface, eventData)).toBe(true);

      view.rerender(<TaskDescriptionEditor {...props} disabled />);
      await waitFor(() => expect(content.getAttribute("contenteditable")).toBe("false"));
      expect(fireEvent[kind](surface, eventData)).toBe(false);
    },
  );

  test.each([
    ["Inline math", "LaTeX formula", "x^2", "Insert formula"],
    ["Link", "Web address", "https://example.com", "Insert link"],
  ])("locks an open %s dialog and keeps its draft", async (button, field, draft, save) => {
    const onChange = mock((_value: string) => {});
    const props = { ...createProps(), markdown: "Draft", onChange };
    const view = render(<TaskDescriptionEditor {...props} />);
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: button })));
    const input = requireInput(view.getByRole("textbox", { name: field }));
    fireEvent.change(input, { target: { value: draft } });
    onChange.mockClear();

    view.rerender(<TaskDescriptionEditor {...props} disabled />);
    expect(input.disabled).toBe(true);
    expect(requireButton(view.getByRole("button", { name: save })).disabled).toBe(true);
    fireEvent.submit(requireForm(input));
    expect(onChange).not.toHaveBeenCalled();

    view.rerender(<TaskDescriptionEditor {...props} />);
    expect(input.disabled).toBe(false);
    expect(input.value).toBe(draft);
    expect(onChange).not.toHaveBeenCalled();
  });

  for (const mode of ["Visual", "Markdown"] as const) {
    for (const state of ["locks", "unmounts"] as const) {
      test(`does not insert an image that finishes uploading after ${mode} ${state}`, async () => {
        const pendingUpload =
          Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof createProps>["onUpload"]>>>();
        const onUpload = mock(() => pendingUpload.promise);
        const onChange = mock((_value: string) => {});
        const props = { ...createProps(), markdown: "Draft", onChange, onUpload };
        const view = render(<TaskDescriptionEditor {...props} />);
        await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());
        if (mode === "Markdown") fireEvent.click(view.getByRole("button", { name: "Markdown" }));
        onChange.mockClear();
        const image = new File([new Uint8Array([1])], "draft.png", {
          type: "image/png",
        });
        fireEvent.change(view.getByLabelText("Task description images"), {
          target: { files: [image] },
        });
        expect(onUpload).toHaveBeenCalledWith(image);

        if (state === "locks") view.rerender(<TaskDescriptionEditor {...props} disabled />);
        else view.unmount();
        await act(async () => {
          pendingUpload.resolve(await createProps().onUpload());
          await pendingUpload.promise;
        });
        expect(onChange).not.toHaveBeenCalled();
        if (state === "locks") expect(view.container.textContent).toContain("Draft");
      });
    }
  }

  test("shows a description in the first render when the code of Visual mode is ready", async () => {
    await loadVisualEditor();
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown="Ready body" onChange={() => {}} />,
    );

    expect(view.queryByRole("status", { name: "Loading Visual editor" })).toBeNull();
    expect(requireElement(view.container, ".tiptap").textContent).toBe("Ready body");
  });

  test("reports no text change when the editor unlocks", async () => {
    await loadVisualEditor();
    const onChange = mock((_value: string) => {});
    const editor = (disabled: boolean) => (
      <TaskDescriptionEditor
        {...createProps()}
        disabled={disabled}
        markdown={"# Report\n"}
        onChange={onChange}
      />
    );
    const view = render(editor(true));
    const content = requireElement(view.container, ".tiptap");
    expect(content.getAttribute("contenteditable")).toBe("false");

    await act(async () => view.rerender(editor(false)));

    expect(content.getAttribute("contenteditable")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
  });

  test("shows one stable Visual editor surface while it checks a replaced text", async () => {
    await loadVisualEditor();
    const editor = (markdown: string) => (
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={() => {}} />
    );
    const view = render(editor("Body"));

    try {
      view.rerender(editor("Replaced body"));
      view.getByRole("status", { name: "Loading Visual editor" });
      expect(view.queryByRole("textbox")).toBeNull();
      expect(
        view.queryByText("Checking whether Visual mode can preserve this Markdown…"),
      ).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("draws a Mermaid diagram inside a list item of the Visual editor", async () => {
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown={"1. ```mermaid\n   graph TD\n     A --> B\n   ```"}
          onChange={() => {}}
        />,
      ),
    );

    try {
      const diagram = await view.findByRole("group", { name: "Mermaid diagram" });
      expect(view.container.querySelector(".tiptap")).not.toBeNull();
      await waitFor(() => expect(diagram.querySelector("svg.pele")).not.toBeNull());
    } finally {
      view.unmount();
    }
  });

  test("colors the code of a Visual code block in the themes of the Markdown view", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown={"```ts\nconst value = 1;\n```"}
          onChange={onChange}
        />,
      ),
    );

    try {
      const code = await waitFor(() => requireElement(view.container, ".tiptap pre code"));
      // The test DOM drops `light-dark()` colors, so the check reads a token with one color.
      await waitFor(() => expect(code.querySelector('span[style*="color"]')).not.toBeNull());
      expect(code.textContent).toBe("const value = 1;");
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  test("colors the code that an edit adds to a Visual code block", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown={"Intro\n\n```ts\nconst value = 1;\n```"}
          onChange={onChange}
        />,
      ),
    );

    try {
      const content = await waitFor(() => requireElement(view.container, ".tiptap"));
      const code = requireElement(content, "pre code");
      await waitFor(() => expect(code.querySelector('span[style*="color"]')).not.toBeNull());

      // Typing changes the DOM before ProseMirror reads it into the document model.
      await act(async () => {
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        let last: Node | null = null;
        while (walker.nextNode()) last = walker.currentNode;
        if (!(last instanceof Text)) throw new Error("Expected the code block to hold text");
        last.data += " // note";
        fireEvent.input(content, { inputType: "insertText", data: " // note" });
      });

      await waitFor(() => expect(onChange).toHaveBeenCalled());
      await waitFor(() => {
        const colored = Array.from(code.querySelectorAll('span[style*="color"]'));
        expect(colored.some((span) => span.textContent?.includes("note"))).toBe(true);
      });
    } finally {
      view.unmount();
    }
  });

  test("removes the code colors when a Visual code block becomes a paragraph", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown={"```ts\nconst value = 1;\n```"}
          onChange={onChange}
        />,
      ),
    );

    try {
      const content = await waitFor(() => requireElement(view.container, ".tiptap"));
      await waitFor(() => expect(content.querySelector('pre span[style*="color"]')).not.toBeNull());

      fireEvent.click(view.getByRole("button", { name: "Paragraph" }));

      await waitFor(() => expect(onChange).toHaveBeenCalledWith("const value = 1;"));
      expect(content.querySelector("pre")).toBeNull();
      expect(content.querySelector("p")?.textContent).toBe("const value = 1;");
      expect(content.querySelector("span[style]")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("checks a Visual task item with the checkbox of the Markdown view", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(
        <TaskDescriptionEditor {...createProps()} markdown="- [ ] Ship it" onChange={onChange} />,
      ),
    );

    try {
      const checkbox = await view.findByRole("checkbox", { name: /Ship it/ });
      expect(checkbox.closest("[data-markdown-task]")).not.toBeNull();

      fireEvent.click(checkbox);

      await waitFor(() => expect(onChange.mock.lastCall?.[0]).toStartWith("- [x] Ship it\n"));
      expect(requireInput(checkbox).checked).toBe(true);
    } finally {
      view.unmount();
    }
  });

  test("keeps Markdown typing stable without rechecking Visual mode", async () => {
    const ControlledEditor = () => {
      const [markdown, setMarkdown] = useState("Body");
      return (
        <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={setMarkdown} />
      );
    };
    const view = render(<ControlledEditor />);
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());

    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    const textarea = requireTextArea(view.getByRole("textbox"));

    fireEvent.change(textarea, { target: { value: "Body!" } });

    expect(view.queryByText("Checking whether Visual mode can preserve this Markdown…")).toBeNull();
    expect(requireTextArea(view.getByRole("textbox")).value).toBe("Body!");
    // This flow renders the rich editor and processes user input.
  }, 5_000);

  test("inserts Mermaid source from the Visual toolbar", async () => {
    const onChange = mock((_value: string) => {});
    const view = await act(async () =>
      render(<TaskDescriptionEditor {...createProps()} markdown="" onChange={onChange} />),
    );

    const button = await view.findByRole("button", { name: "Mermaid diagram" });
    await act(async () => fireEvent.click(button));
    expect(onChange.mock.lastCall?.[0]).toContain("```mermaid\ngraph TD\n  A --> B\n```");
  });

  test("switching modes without edits preserves the original source", async () => {
    const onChange = mock((_value: string) => {});
    const markdown = "# Heading\r\n\r\n+   unusual marker\r\n";
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={onChange} />,
    );

    await waitFor(() =>
      expect(requireButton(view.getByRole("button", { name: "Visual" })).disabled).toBe(false),
    );
    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    expect(requireTextArea(view.getByRole("textbox")).value).toBe(markdown);
    fireEvent.click(view.getByRole("button", { name: "Visual" }));
    expect(view.queryByRole("status", { name: "Loading Visual editor" })).toBeNull();
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());
    expect(onChange).not.toHaveBeenCalled();
  });

  test.each([
    [
      "an ordered task asset image",
      "1. ![Asset image](odt-asset:550e8400-e29b-41d4-a716-446655440000)",
    ],
    [
      "ordered math followed by Mermaid",
      "1. $$\n   x\n   $$\n\n   ```mermaid\n   graph TD\n     A --> B\n   ```",
    ],
    [
      "an ordered Mermaid fence containing a list lookalike",
      '1. ```mermaid\n   graph TD\n     A["1. fake"]\n   ```',
    ],
  ])(
    "opens supported list composition %s in Visual mode without rewriting source",
    async (_name, markdown) => {
      const onChange = mock((_value: string) => {});
      const view = render(
        <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={onChange} />,
      );

      await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());
      expect(view.queryByRole("alert", { name: "Visual mode compatibility error" })).toBeNull();

      fireEvent.click(view.getByRole("button", { name: "Markdown" }));

      expect(requireTextArea(view.getByRole("textbox")).value).toBe(markdown);
      expect(onChange).not.toHaveBeenCalled();
    },
    5_000,
  );

  test("stages and inserts an image in Markdown mode when Visual mode shows a preview", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440012";
    const file = new File([new Uint8Array([1])], "source.png", { type: "image/png" });
    const onChange = mock((_value: string) => {});
    const onUpload = mock(async () => ({
      assetId,
      scope: "description" as const,
      originalName: file.name,
      verifiedMediaType: "image/png" as const,
      byteSize: file.size,
    }));
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        markdown={"Read [the docs][docs].\n\n[docs]: https://example.com"}
        onChange={onChange}
        onUpload={onUpload}
      />,
    );

    await waitFor(() => view.getByRole("region", { name: "Description preview" }));
    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    const input = await waitFor(() => view.getByLabelText("Task description images"));
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
    await waitFor(() =>
      expect(String(onChange.mock.lastCall?.[0])).toContain(`odt-asset:${assetId}`),
    );
  });

  test("previews links that fail the live codec round trip and edits them in Markdown mode", async () => {
    const onChange = mock((_value: string) => {});
    const markdown = "[a](<https://x.test/a b>)";
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={onChange} />,
    );

    const alert = await waitFor(() => view.getByRole("alert"));
    expect(alert.textContent).toContain("This preview is read-only.");
    expect(alert.textContent).toContain("cannot be preserved");
    const preview = view.getByRole("region", { name: "Description preview" });
    expect(preview.querySelector("a")?.textContent).toBe("a");
    expect(view.container.querySelector(".tiptap")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    expect(requireTextArea(view.getByRole("textbox")).value).toBe(markdown);
    fireEvent.click(view.getByRole("button", { name: "Visual" }));
    await waitFor(() => view.getByRole("region", { name: "Description preview" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  test("previews a staged image of a new task that Visual mode cannot edit", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440031";
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        taskId={null}
        markdown={`![Staged shot](odt-asset:${assetId})\n\nA note.[^1]\n\n[^1]: The note.`}
        previews={new Map([[assetId, "blob:staged-shot"]])}
        onChange={() => {}}
      />,
    );

    const preview = await waitFor(() => view.getByRole("region", { name: "Description preview" }));
    await waitFor(() =>
      expect(preview.querySelector('img[alt="Staged shot"]')?.getAttribute("src")).toBe(
        "blob:staged-shot",
      ),
    );
    expect(preview.querySelector('[role="alert"]')).toBeNull();
  });

  test("previews footnotes and opens the editor when Markdown mode removes them", async () => {
    const ControlledEditor = () => {
      const [markdown, setMarkdown] = useState("Body with a note.[^1]\n\n[^1]: The note.");
      return (
        <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={setMarkdown} />
      );
    };
    const view = render(<ControlledEditor />);

    const preview = await waitFor(() => view.getByRole("region", { name: "Description preview" }));
    expect(preview.querySelector("section[data-footnotes]")?.textContent).toContain("The note.");
    expect(view.getByRole("alert").textContent).toContain("Footnotes are available only");

    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    fireEvent.change(view.getByRole("textbox"), { target: { value: "Body with a note." } });
    fireEvent.click(view.getByRole("button", { name: "Visual" }));

    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());
    expect(view.queryByRole("alert", { name: "Visual mode compatibility error" })).toBeNull();
  });

  test("preserves front matter outside Visual mode and keeps it source-editable", async () => {
    const markdown = "---\ntitle: Keep comments # exact\n---\nBody";
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={() => {}} />,
    );

    expect(view.getByText(/Front matter preserved/)).toBeTruthy();
    await waitFor(() =>
      expect(requireButton(view.getByRole("button", { name: "Visual" })).disabled).toBe(false),
    );
    fireEvent.click(view.getByRole("button", { name: "Markdown" }));
    expect(requireTextArea(view.getByRole("textbox")).value).toBe(markdown);
  });

  test("external replacements hydrate Visual mode without emitting updates", async () => {
    const onChange = mock((_value: string) => {});
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown="First" onChange={onChange} />,
    );
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());

    view.rerender(
      <TaskDescriptionEditor {...createProps()} markdown="Second" onChange={onChange} />,
    );

    await waitFor(() => expect(view.container.textContent).toContain("Second"));
    expect(onChange).not.toHaveBeenCalled();
  });

  test("keeps Visual mode mounted when a controlled parent accepts a user edit", async () => {
    const onChange = mock((_value: string) => {});
    const ControlledEditor = () => {
      const [markdown, setMarkdown] = useState("Formula");
      return (
        <TaskDescriptionEditor
          {...createProps()}
          markdown={markdown}
          onChange={(nextMarkdown) => {
            onChange(nextMarkdown);
            setMarkdown(nextMarkdown);
          }}
        />
      );
    };
    const view = render(<ControlledEditor />);
    await waitFor(() => expect(view.getByRole("button", { name: "Inline math" })).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: "Inline math" }));
    const input = await waitFor(() =>
      requireInput(view.getByRole("textbox", { name: "LaTeX formula" })),
    );
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.submit(requireForm(input));

    expect(onChange).toHaveBeenCalled();
    expect(view.container.querySelector(".tiptap")).not.toBeNull();
    expect(
      view.queryByRole("textbox", { name: "Problem context, scope, and expected output." }),
    ).toBeNull();
  });

  test("resets mode and gate when switching from an incompatible task to a compatible task", async () => {
    const onChange = mock((_value: string) => {});
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        taskId="task-incompatible"
        markdown={"Read [the docs][docs].\n\n[docs]: https://example.com"}
        onChange={onChange}
      />,
    );

    expect((await waitFor(() => view.getByRole("alert"))).textContent).toContain(
      "Reference-style links",
    );
    expect(view.getByRole("region", { name: "Description preview" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Markdown" }));

    view.rerender(
      <TaskDescriptionEditor
        {...createProps()}
        taskId="task-compatible"
        markdown="Compatible body"
        onChange={onChange}
      />,
    );

    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());
    expect(view.queryByRole("alert", { name: "Visual mode compatibility error" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("resets to the read-only preview when switching to an incompatible task", async () => {
    const onChange = mock((_value: string) => {});
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        taskId="task-compatible"
        markdown="Compatible body"
        onChange={onChange}
      />,
    );
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());

    view.rerender(
      <TaskDescriptionEditor
        {...createProps()}
        taskId="task-incompatible"
        markdown={"Read [the docs][docs].\n\n[docs]: https://example.com"}
        onChange={onChange}
      />,
    );

    await waitFor(() => view.getByRole("region", { name: "Description preview" }));
    expect(view.getByRole("alert").textContent).toContain("Reference-style links");
    expect(view.container.querySelector(".tiptap")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("the image picker stages and inserts a logical asset reference", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440000";
    const onChange = mock((_value: string) => {});
    const onUpload = mock(async () => ({
      assetId,
      scope: "description" as const,
      originalName: "diagram.png",
      verifiedMediaType: "image/png" as const,
      byteSize: 3,
    }));
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:diagram";
    URL.revokeObjectURL = () => {};

    try {
      const view = render(
        <TaskDescriptionEditor
          {...createProps()}
          markdown="Body"
          onChange={onChange}
          onUpload={onUpload}
        />,
      );
      await waitFor(() => expect(view.getByRole("button", { name: "Insert image" })).toBeTruthy());
      const input = view.container.querySelector('input[type="file"]');
      if (!(input instanceof HTMLInputElement)) {
        throw new Error("Expected the task image picker input.");
      }
      const file = new File([new Uint8Array([1, 2, 3])], "diagram.png", {
        type: "image/png",
      });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
      await waitFor(() =>
        expect(
          onChange.mock.calls.some(([value]) => String(value).includes(`odt-asset:${assetId}`)),
        ).toBe(true),
      );
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  test("inserts concurrent image uploads at their original location in file order", async () => {
    const firstAssetId = "550e8400-e29b-41d4-a716-446655440010";
    const secondAssetId = "550e8400-e29b-41d4-a716-446655440011";
    const firstUpload =
      Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof createProps>["onUpload"]>>>();
    const secondUpload =
      Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof createProps>["onUpload"]>>>();
    const firstFile = new File([new Uint8Array([1])], "first.png", { type: "image/png" });
    const secondFile = new File([new Uint8Array([2])], "second.png", { type: "image/png" });
    const onChange = mock((_value: string) => {});
    const onUpload = mock((file: File) =>
      file === firstFile ? firstUpload.promise : secondUpload.promise,
    );
    const props = { ...createProps(), markdown: "Before", onChange, onUpload };
    const view = render(<TaskDescriptionEditor {...props} />);
    await waitFor(() => expect(view.getByRole("button", { name: "Insert image" })).toBeTruthy());
    const input = view.getByLabelText("Task description images");

    fireEvent.change(input, { target: { files: [firstFile, secondFile] } });
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    view.rerender(
      <TaskDescriptionEditor
        {...props}
        uploads={[
          { id: "first", fileName: firstFile.name, status: "uploading" },
          { id: "second", fileName: secondFile.name, status: "uploading" },
        ]}
      />,
    );
    await waitFor(() =>
      expect(requireElement(view.container, ".tiptap").getAttribute("contenteditable")).toBe(
        "false",
      ),
    );
    secondUpload.resolve({
      assetId: secondAssetId,
      scope: "description",
      originalName: secondFile.name,
      verifiedMediaType: "image/png",
      byteSize: secondFile.size,
    });
    firstUpload.resolve({
      assetId: firstAssetId,
      scope: "description",
      originalName: firstFile.name,
      verifiedMediaType: "image/png",
      byteSize: firstFile.size,
    });

    await waitFor(() => {
      const markdown = String(onChange.mock.lastCall?.[0] ?? "");
      expect(markdown.indexOf(firstAssetId)).toBeGreaterThan(-1);
      expect(markdown.indexOf(secondAssetId)).toBeGreaterThan(markdown.indexOf(firstAssetId));
    });
  });

  test("stages an image pasted into Visual mode", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440001";
    const onChange = mock((_value: string) => {});
    const onUpload = mock(async (file: File) => ({
      assetId,
      scope: "description" as const,
      originalName: file.name,
      verifiedMediaType: "image/png" as const,
      byteSize: file.size,
    }));
    const file = new File([new Uint8Array([1])], "pasted.png", { type: "image/png" });
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        markdown="Body"
        onChange={onChange}
        onUpload={onUpload}
      />,
    );
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());

    fireEvent.paste(requireElement(view.container, ".tiptap"), {
      clipboardData: { files: [file] },
    });

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
    await waitFor(() =>
      expect(
        onChange.mock.calls.some(([value]) => String(value).includes(`odt-asset:${assetId}`)),
      ).toBe(true),
    );
  });

  test("keeps successful drag-and-drop uploads when another file fails", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440002";
    const onChange = mock((_value: string) => {});
    const failedFile = new File([new Uint8Array([1])], "bad.png", { type: "image/png" });
    const acceptedFile = new File([new Uint8Array([2])], "accepted.png", {
      type: "image/png",
    });
    const onUpload = mock(async (file: File) => {
      if (file === failedFile) {
        throw new Error("Rejected image");
      }
      return {
        assetId,
        scope: "description" as const,
        originalName: file.name,
        verifiedMediaType: "image/png" as const,
        byteSize: file.size,
      };
    });
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        markdown="Body"
        onChange={onChange}
        onUpload={onUpload}
      />,
    );
    await waitFor(() => expect(view.container.querySelector(".tiptap")).not.toBeNull());

    fireEvent.drop(requireElement(view.container, ".tiptap"), {
      dataTransfer: { files: [failedFile, acceptedFile] },
    });

    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        onChange.mock.calls.some(([value]) => String(value).includes(`odt-asset:${assetId}`)),
      ).toBe(true),
    );
  });

  test("inserts an arbitrary inline formula and preserves the exact front matter", async () => {
    const onChange = mock((_value: string) => {});
    const prefix =
      "---\r\ntitle: 'Exact'\r\n# keep this comment\r\nsummary: |\r\n  many lines\r\n---\r\n";
    const view = render(
      <TaskDescriptionEditor
        {...createProps()}
        markdown={`${prefix}Formula`}
        onChange={onChange}
      />,
    );
    await waitFor(() => expect(view.getByRole("button", { name: "Inline math" })).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: "Inline math" }));
    const dialog = await waitFor(() => view.getByRole("dialog", { name: "Insert inline formula" }));
    const input = view.getByRole("textbox", { name: "LaTeX formula" });
    fireEvent.change(input, { target: { value: "\\frac{a}{b}" } });
    fireEvent.click(view.getByRole("button", { name: "Insert formula" }));

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    await waitFor(() =>
      expect(
        onChange.mock.calls.some(
          ([value]) => value.startsWith(prefix) && value.includes("$\\frac{a}{b}$"),
        ),
      ).toBe(true),
    );
  });

  test("preserves renderer meaning for whitespace-closed block math after an unrelated Visual edit", async () => {
    const onChange = mock((_value: string) => {});
    const markdown = "$$\r\nx^2\r\n$$\t\r\n\r\nBody";
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={onChange} />,
    );
    expect(hasMarkdownMath(markdown)).toBe(true);
    await waitFor(() => expect(view.getByRole("button", { name: "Inline math" })).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: "Inline math" }));
    const input = await waitFor(() =>
      requireInput(view.getByRole("textbox", { name: "LaTeX formula" })),
    );
    fireEvent.change(input, { target: { value: "y" } });
    fireEvent.submit(requireForm(input));

    await waitFor(() =>
      expect(
        onChange.mock.calls.some(([value]) => {
          const emittedMarkdown = String(value);
          return (
            hasMarkdownMath(emittedMarkdown) &&
            emittedMarkdown.includes("$$\nx^2\n$$") &&
            emittedMarkdown.includes("$y$")
          );
        }),
      ).toBe(true),
    );
  });

  test("preserves nested block math after an unrelated Visual edit", async () => {
    const onChange = mock((_value: string) => {});
    const markdown = "> $$\n> x\n> $$";
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown={markdown} onChange={onChange} />,
    );
    expect(hasMarkdownMath(markdown)).toBe(true);
    await waitFor(() => expect(view.getByRole("button", { name: "Inline math" })).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: "Inline math" }));
    const input = await waitFor(() =>
      requireInput(view.getByRole("textbox", { name: "LaTeX formula" })),
    );
    fireEvent.change(input, { target: { value: "y" } });
    fireEvent.submit(requireForm(input));

    await waitFor(() =>
      expect(
        onChange.mock.calls.some(([value]) => {
          const emittedMarkdown = String(value);
          return hasMarkdownMath(emittedMarkdown) && emittedMarkdown.includes("> $$");
        }),
      ).toBe(true),
    );
  });

  test("edits a selected formula and validates or cancels without changing Markdown", async () => {
    const onChange = mock((_value: string) => {});
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown="Formula $x$" onChange={onChange} />,
    );
    const mathNode = await waitFor(() =>
      requireElement(view.container, '[data-type="inline-math"]'),
    );

    fireEvent.click(mathNode);
    expect(
      await waitFor(() => view.getByRole("dialog", { name: "Edit inline formula" })),
    ).toBeTruthy();
    const input = requireInput(view.getByRole("textbox", { name: "LaTeX formula" }));
    expect(input.value).toBe("x");
    fireEvent.change(input, { target: { value: "\\frac{" } });
    fireEvent.click(view.getByRole("button", { name: "Save formula" }));
    expect((await waitFor(() => view.getByRole("alert"))).textContent).toContain("valid LaTeX");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(view.queryByRole("dialog", { name: "Edit inline formula" })).toBeNull(),
    );
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(mathNode);
    expect(
      await waitFor(() => view.getByRole("dialog", { name: "Edit inline formula" })),
    ).toBeTruthy();
    const replacement = requireInput(view.getByRole("textbox", { name: "LaTeX formula" }));
    fireEvent.change(replacement, { target: { value: "y^2" } });
    fireEvent.submit(requireForm(replacement));
    await waitFor(() =>
      expect(onChange.mock.calls.some(([value]) => String(value).includes("$y^2$"))).toBe(true),
    );
  });

  test("inserts arbitrary block math with the documented keyboard shortcut", async () => {
    const onChange = mock((_value: string) => {});
    const view = render(
      <TaskDescriptionEditor {...createProps()} markdown="Body" onChange={onChange} />,
    );
    await waitFor(() => expect(view.getByRole("button", { name: "Block math" })).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: "Block math" }));
    expect(
      await waitFor(() => view.getByRole("dialog", { name: "Insert block formula" })),
    ).toBeTruthy();
    const input = view.getByRole("textbox", { name: "LaTeX formula" });
    fireEvent.change(input, { target: { value: "\\sum_{i=1}^{n} i" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });

    await waitFor(() =>
      expect(
        onChange.mock.calls.some(([value]) => String(value).includes("$$\n\\sum_{i=1}^{n} i\n$$")),
      ).toBe(true),
    );
  });
});
