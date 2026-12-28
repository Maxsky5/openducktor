// Quotes and `^` keep an operator as text. `>&` and `<&` belong to a redirection.
const LINE_PARTS = /(?:"[^"]*"?|\^.?|[<>]&|(?!\)\s*else\b)[^"^&|])+|\)\s*else\b|&&|\|\||[&|]/giu;

const COMMAND_START = (() => {
  const operand = String.raw`(?:"[^"]*"|[^\s"=(]+)`;
  const compare = String.raw`(?:\s*==\s*|\s+(?:equ|neq|lss|leq|gtr|geq)\s+)`;
  const condition = String.raw`(?:(?:exist|defined|errorlevel)\s+${operand}|${operand}${compare}${operand})`;
  return new RegExp(
    String.raw`^[\s@(]*(?:if\s+(?:/i\s+)?(?:not\s+)?${condition}[\s@(]+)*(?=[^\s@(])`,
    "iu",
  );
})();

/**
 * Starts that need no `call`: built-in commands, drives, labels, redirections, and operators. A batch
 * file with the name of a built-in command, such as `verify.cmd`, is a program.
 */
const NOT_A_PROGRAM =
  /^(?![\w./\\-]+\.(?:cmd|bat)(?![\w.]))(?:(?:assoc|call|cd|chdir|cls|color|copy|date|del|dir|echo|endlocal|erase|exit|for|ftype|goto|if|md|mkdir|mklink|move|path|pause|popd|prompt|pushd|rd|rem|ren|rename|rmdir|set|setlocal|shift|start|time|title|type|ver|verify|vol)(?![\w-])|[a-z]:(?!\S)|[:<>&|)])/iu;

/**
 * `call` reads these again: it doubles a quoted `^` and prints its help for `/?`. It also expands `%`
 * again, and the value of a variable can hold each of them.
 */
const CHANGED_BY_CALL = /[\^%]|\/\?/u;

/**
 * Puts `call` before each program of a batch line. Without `call`, a program that is a batch file,
 * such as `npm.cmd`, ends the batch that starts it. A side of a pipe runs in its own `cmd.exe`, so
 * it needs no `call`.
 */
export const callBatchPrograms = (line: string): string => {
  const parts = line.match(LINE_PARTS) ?? [];
  return parts
    .map((part, index) =>
      parts[index - 1] === "|" || parts[index + 1] === "|" ? part : callProgram(part),
    )
    .join("");
};

const callProgram = (command: string): string => {
  const start = COMMAND_START.exec(command)?.[0];
  if (start === undefined) return command;
  const program = command.slice(start.length);
  return NOT_A_PROGRAM.test(program) || CHANGED_BY_CALL.test(program)
    ? command
    : `${start}call ${program}`;
};
