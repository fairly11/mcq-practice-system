export type Choice = { key: string; text: string };

export type QuestionInput = {
  kind: 'choice' | 'numeric' | 'text';
  choices: Choice[];
  selectionCount: number;
};

/** Parse only the question: the answer key must not influence the controls. */
export function getQuestionInput(questionText: string): QuestionInput {
  const markers = [...questionText.matchAll(/^([a-z])[ \t]+/gm)];
  if (markers.length === 0) {
    return {
      kind: /^解答[：:]/m.test(questionText) ? 'numeric' : 'text',
      choices: [],
      selectionCount: 0,
    };
  }

  // A partial or repeated set may be prose rather than options. Keep a text
  // field for unknown formats instead of silently presenting a truncated set.
  if (markers.length < 2 || markers.length > 5 ||
      markers.map(marker => marker[1]).join('') !== 'abcde'.slice(0, markers.length)) {
    return { kind: 'text', choices: [], selectionCount: 0 };
  }
  const choices = markers.map((marker, index) => ({
    key: marker[1],
    text: questionText.slice(
      marker.index! + marker[0].length,
      markers[index + 1]?.index ?? questionText.length,
    ).trim(),
  }));
  if (choices.some(choice => !choice.text)) {
    return { kind: 'text', choices: [], selectionCount: 0 };
  }

  // Normalization is for recognizing the instruction only. Preserve option
  // text such as circled numbers, mathematical symbols and source typography.
  const stem = questionText.slice(0, markers[0].index).normalize('NFKC');
  const directives = [...stem.matchAll(/([1-9][0-9]*)\s*つ\s*選べ/g)];
  const selectionCount = directives.length ? Number(directives.at(-1)![1]) : 1;
  if (selectionCount > choices.length) return { kind: 'text', choices: [], selectionCount: 0 };
  return { kind: 'choice', choices, selectionCount };
}

export function toggleChoice(current: string, key: string, selectionCount: number): string {
  if (!/^[a-e]$/.test(key) || !Number.isInteger(selectionCount) || selectionCount < 1 || selectionCount > 5) {
    return current;
  }
  if (selectionCount === 1) return key;
  const selected = new Set(current.split(',').map(value => value.trim()).filter(value => /^[a-e]$/.test(value)));
  if (selected.has(key)) selected.delete(key);
  else if (selected.size < selectionCount) selected.add(key);
  return [...selected].sort().join(',');
}

export function isIncompleteSelection(value: string, input: QuestionInput): boolean {
  if (input.kind !== 'choice' || !value.trim()) return false;
  const selected = value.split(',').map(key => key.trim());
  const validKeys = new Set(input.choices.map(choice => choice.key));
  return selected.length !== input.selectionCount || new Set(selected).size !== selected.length ||
    selected.some(key => !validKeys.has(key));
}
