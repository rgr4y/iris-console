import { StateEffect, StateField } from "@codemirror/state";
import { invertedEffects } from "@codemirror/commands";

export function secretLineEndings(value) {
  if (
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      new TextEncoder().encode(value),
    ) !== value
  )
    throw new Error("Invalid UTF-8 value");
  const endings = value.match(/\r\n|\r|\n/g) || [];
  const insertedEnding =
    endings.length && endings.every((x) => x === endings[0])
      ? endings[0]
      : "\n";
  const doc = value.replace(/\r\n|\r|\n/g, "\n");
  const restore = StateEffect.define();
  const field = StateField.define({
    create: () => endings,
    update(previous, tr) {
      const restores = tr.effects.filter((effect) => effect.is(restore));
      if (restores.length) return restores[restores.length - 1].value;
      if (!tr.docChanged) return previous;
      const positions = [];
      let pos = 0;
      for (let i = 1; i < tr.startState.doc.lines; i++) {
        pos += tr.startState.doc.line(i).length;
        positions.push(pos++);
      }
      const next = [];
      let cursor = 0;
      tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        while (cursor < positions.length && positions[cursor] < from)
          next.push(previous[cursor++]);
        while (cursor < positions.length && positions[cursor] < to) cursor++;
        const newEnding =
          cursor > 0 &&
          positions[cursor - 1] === from - 1 &&
          previous[cursor - 1] === "\r"
            ? "\r"
            : insertedEnding;
        for (let i = 1; i < inserted.lines; i++) next.push(newEnding);
      });
      while (cursor < positions.length) next.push(previous[cursor++]);
      return next;
    },
  });
  return {
    doc,
    extensions: [
      field,
      invertedEffects.of((tr) =>
        tr.docChanged ? [restore.of(tr.startState.field(field))] : [],
      ),
    ],
    serialize(state) {
      const breaks = state.field(field);
      if (
        breaks.length !== state.doc.lines - 1 ||
        breaks.some((x) => !["\n", "\r", "\r\n"].includes(x))
      )
        throw new Error("Invalid line endings");
      let result = state.doc.line(1).text;
      for (let i = 0; i < breaks.length; i++)
        result += breaks[i] + state.doc.line(i + 2).text;
      if (result.replace(/\r\n|\r|\n/g, "\n") !== state.doc.toString())
        throw new Error("Ambiguous line endings");
      if (
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          new TextEncoder().encode(result),
        ) !== result
      )
        throw new Error("Invalid UTF-8 value");
      return result;
    },
  };
}
