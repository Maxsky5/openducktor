import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { NumberInput } from "./number-input";

afterEach(cleanup);

const renderNumberInput = (initial: number) => {
  const reported: number[] = [];
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <NumberInput
        label="Count"
        value={value}
        min={1}
        max={10}
        onValueChange={(next) => {
          reported.push(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Harness />);
  const field = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Count" });
  return { field, reported };
};

const stepButton = (name: "Decrease Count" | "Increase Count") =>
  screen.getByRole("button", { name });

describe("NumberInput", () => {
  test("steps the value and stops at each end of the range", () => {
    const { field, reported } = renderNumberInput(9);

    fireEvent.click(stepButton("Increase Count"));
    expect(field.value).toBe("10");
    expect(stepButton("Increase Count").hasAttribute("disabled")).toBe(true);
    fireEvent.click(stepButton("Decrease Count"));
    expect(reported).toEqual([10, 9]);

    cleanup();
    renderNumberInput(1);
    expect(stepButton("Decrease Count").hasAttribute("disabled")).toBe(true);
  });

  test("keeps the value while the user clears the field to type another number", () => {
    const { field, reported } = renderNumberInput(3);

    fireEvent.change(field, { target: { value: "" } });
    expect(field.value).toBe("");
    expect(reported).toEqual([]);
    fireEvent.change(field, { target: { value: "7" } });
    expect(reported).toEqual([7]);

    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field.value).toBe("7");
  });

  test("reports the nearest allowed value for a number out of the range", () => {
    const { field, reported } = renderNumberInput(3);

    fireEvent.change(field, { target: { value: "15" } });
    expect(reported).toEqual([10]);
    fireEvent.blur(field);
    expect(field.value).toBe("10");

    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    expect(reported).toEqual([10, 1]);
    expect(field.value).toBe("1");
  });
});
