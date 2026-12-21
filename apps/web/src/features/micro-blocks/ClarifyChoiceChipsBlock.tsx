/**
 * `ClarifyChoiceChips` — the agent's one clarification question as a row of
 * Washi `Chip` controls. Selection is single-choice carried by the chips'
 * own `aria-pressed` toggle-button semantics (one host selection at a time),
 * and the question text labels the chip row through `role="group"` +
 * `aria-labelledby`; every chip keeps the 44px tap floor the primitive
 * guarantees. `onSelectChoice` is host interaction wiring, never
 * agent payload: the contract validates only `question` + `choices`, and the
 * callback arrives through the renderer's runtime props.
 */

import { useId } from "react";
import type { ClarifyChoice } from "@animichi/contract";
import { Chip } from "../../components/ui/Badge";
import { cn } from "../../lib/utils";

export type ClarifyChoiceChipsBlockProps = Readonly<{
  question: string;
  choices: readonly ClarifyChoice[];
  selectedChoiceId?: string;
  disabled?: boolean;
  onSelectChoice?: (choiceId: string) => void;
  className?: string;
}>;

function ChoiceChip({ choice, selected, disabled, onSelectChoice }: Readonly<{ choice: ClarifyChoice; selected: boolean; disabled: boolean; onSelectChoice: ((choiceId: string) => void) | undefined }>) {
  return (
    <Chip tone="inari" selected={selected} disabled={disabled} onSelect={onSelectChoice === undefined ? undefined : () => { onSelectChoice(choice.id); }}>
      {choice.label}
    </Chip>
  );
}

function ChoiceChipRow({ choices, selectedChoiceId, disabled, onSelectChoice }: Readonly<{ choices: readonly ClarifyChoice[]; selectedChoiceId: string | undefined; disabled: boolean; onSelectChoice: ((choiceId: string) => void) | undefined }>) {
  return (
    <div className="flex flex-wrap gap-2">
      {choices.map((choice) => (
        <ChoiceChip key={choice.id} choice={choice} selected={choice.id === selectedChoiceId} disabled={disabled} onSelectChoice={onSelectChoice} />
      ))}
    </div>
  );
}

function QuestionChipGroup({ questionId, choices, selectedChoiceId, disabled, onSelectChoice }: Readonly<{ questionId: string; choices: readonly ClarifyChoice[]; selectedChoiceId: string | undefined; disabled: boolean; onSelectChoice: ((choiceId: string) => void) | undefined }>) {
  return (
    <div role="group" aria-labelledby={questionId}>
      <ChoiceChipRow choices={choices} selectedChoiceId={selectedChoiceId} disabled={disabled} onSelectChoice={onSelectChoice} />
    </div>
  );
}

export function ClarifyChoiceChipsBlock({ question, choices, selectedChoiceId, disabled = false, onSelectChoice, className }: ClarifyChoiceChipsBlockProps) {
  const questionId = useId();
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <p id={questionId} className="text-body font-medium text-ink">{question}</p>
      <QuestionChipGroup questionId={questionId} choices={choices} selectedChoiceId={selectedChoiceId} disabled={disabled} onSelectChoice={onSelectChoice} />
    </div>
  );
}
