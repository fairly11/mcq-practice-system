"use client";

import type { QuestionInput } from '../lib/question-input';
import { toggleChoice } from '../lib/question-input';
import { toDisplayText } from '../lib/question-presentation';

export default function AnswerPicker({ questionId, input, value, disabled, onChange, submitLabel = '解答する' }: {
  questionId: string;
  input: QuestionInput;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  submitLabel?: string;
}) {
  const selected = value ? value.split(',') : [];
  return <section className="answer-picker" aria-label="解答の入力">
    <fieldset disabled={disabled}>
      <legend>{input.kind === 'choice' ? '解答を選択' : '解答を入力'}</legend>
      {input.kind === 'choice' ? <>
        <p id={`choice-hint-${questionId}`} className="choice-hint">{input.selectionCount === 1 ? '1つ選んでください。' : `${input.selectionCount}つ選んでください。選んだ項目をもう一度押すと解除できます。`}</p>
        <div className="answer-options" role={input.selectionCount === 1 ? 'radiogroup' : 'group'} aria-label="解答の選択肢" aria-describedby={`choice-hint-${questionId}`}>
          {input.choices.map(choice => {
            const checked = selected.includes(choice.key);
            const atLimit = input.selectionCount > 1 && selected.length >= input.selectionCount && !checked;
            return <label key={choice.key} className={`answer-option ${checked ? 'selected' : ''} ${atLimit ? 'at-limit' : ''}`}>
              <input type={input.selectionCount === 1 ? 'radio' : 'checkbox'} name={`answer-${questionId}`} value={choice.key}
                checked={checked} disabled={disabled || atLimit}
                onChange={() => onChange(toggleChoice(value, choice.key, input.selectionCount))} />
              <span className="choice-letter" aria-hidden="true">{choice.key}</span>
              <span className="choice-text"><span className="sr-only">{choice.key}：</span>{toDisplayText(choice.text)}</span>
            </label>;
          })}
        </div>
      </> : <>
        <label className="answer-input-label" htmlFor={`answer-value-${questionId}`}>{input.kind === 'numeric' ? '数値の解答' : '解答'}</label>
        <input id={`answer-value-${questionId}`} className="answer-input" inputMode={input.kind === 'numeric' ? 'decimal' : 'text'}
          placeholder={input.kind === 'numeric' ? '問題の指示に従って数値を入力' : '解答を入力'} value={value}
          onChange={event => onChange(event.target.value)} maxLength={200} disabled={disabled} autoComplete="off" />
      </>}
      <div className="answer-selection-summary">
        <span role="status">{value ? `あなたの解答：${value}` : '解答は未選択です'}{input.kind === 'choice' && input.selectionCount > 1 ? `（${selected.length} / ${input.selectionCount}）` : ''}</span>
        <button type="button" className="text-button" disabled={disabled || !value} onClick={() => onChange('')}>解答をクリア</button>
      </div>
    </fieldset>
    <p className="choice-note">「{submitLabel}」で正誤を判定し、正解は⚪︎、不正解は×で保存します。選択・入力だけでは記録されません。</p>
  </section>;
}
