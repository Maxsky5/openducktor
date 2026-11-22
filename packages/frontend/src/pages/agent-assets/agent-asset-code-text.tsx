import type { ReactElement } from "react";

/**
 * A native token in prose: a key or a path with `.`, `/`, or `_` between its parts, a `$name` or
 * `/name` token, a `#name` token, a date, or `true` and `false`. A token is whole, so
 * `agents/openai.yaml` is one token and a sentence end is not part of one.
 */
const TOKEN =
  /(?:[$#/~]?[\w<>*~-]+(?:[._/:][\w<>*~-]+)+|[$#/][A-Za-z][\w-]*|\b\d{4}-\d{2}-\d{2}\b|\btrue\b|\bfalse\b)/;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TOKEN_PATTERN = new RegExp(`(${TOKEN.source})`);
const BACKTICKS = /`([^`]+)`/;

/** The patterns of the value lists, which every row of one option shares. */
const valuePatterns = new Map<string, RegExp>();

const patternOf = (values: readonly string[]): RegExp => {
  if (values.length === 0) return TOKEN_PATTERN;
  const alternatives = values.map(escape).join("|");
  let pattern = valuePatterns.get(alternatives);
  if (!pattern) {
    pattern = new RegExp(`(${TOKEN.source}|\\b(?:${alternatives})\\b)`);
    valuePatterns.set(alternatives, pattern);
  }
  return pattern;
};

/** Prose with its `backticked` spans, its native tokens, and the given values as inline code. */
export function CodeText({
  text,
  values = [],
}: {
  text: string;
  values?: readonly string[];
}): ReactElement {
  const pattern = patternOf(values);
  return (
    <>
      {text.split(BACKTICKS).map((chunk, chunkIndex) =>
        chunkIndex % 2 === 1 ? (
          <code
            key={`${chunkIndex}:${chunk}`}
            className="whitespace-nowrap font-mono text-[11px] text-foreground/80"
          >
            {chunk}
          </code>
        ) : (
          <TokenText key={`${chunkIndex}:${chunk}`} text={chunk} pattern={pattern} />
        ),
      )}
    </>
  );
}

function TokenText({ text, pattern }: { text: string; pattern: RegExp }): ReactElement {
  return (
    <>
      {text.split(pattern).map((part, index) =>
        index % 2 === 1 ? (
          <code
            key={`${index}:${part}`}
            className="whitespace-nowrap font-mono text-[11px] text-foreground/80"
          >
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}
