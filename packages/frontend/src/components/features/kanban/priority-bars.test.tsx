import { expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { PriorityBars } from "./priority-bars";

test.each([
  [0, 4],
  [1, 3],
  [2, 2],
  [3, 1],
  [4, 0],
])("P%i fills %i of the four bars", (priority, filled) => {
  const { container } = render(<PriorityBars priority={priority} />);
  expect(container.querySelectorAll("rect")).toHaveLength(4);
  expect(container.querySelectorAll('rect[opacity="1"]')).toHaveLength(filled);
});
