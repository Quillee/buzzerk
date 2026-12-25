import { useId, useState, type FormEvent } from 'react';
import { DEFAULT_ROOM_SETTINGS, type RebuzzRule, type RoomSettings } from '../domain/types';
import { ScreenHeading } from './ScreenHeading';

type RuleCard = {
  readonly rule: RebuzzRule;
  readonly title: string;
  readonly text: string;
};

const RULE_CARDS: readonly RuleCard[] = [
  {
    rule: 'lockOutAndReopen',
    title: 'Lock out and re-open',
    text: 'The player is locked out and the others may buzz again.',
  },
  {
    rule: 'wrongEndsQuestion',
    title: 'Wrong answer ends the question',
    text: 'Nobody else gets a turn, and the host arms the next question.',
  },
];

type HostSettingsScreenProps = {
  readonly onOpen: (settings: RoomSettings) => void;
};

export function HostSettingsScreen({ onOpen }: HostSettingsScreenProps) {
  const [rule, setRule] = useState<RebuzzRule>(DEFAULT_ROOM_SETTINGS.rebuzzRule);
  const groupId = useId();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onOpen({ rebuzzRule: rule });
  }

  return (
    <main className="screen">
      <ScreenHeading page="Host a game" className="display">
        Host a game
      </ScreenHeading>
      <form className="stack" onSubmit={handleSubmit}>
        <fieldset className="stack option-group">
          <legend id={groupId}>When an answer is wrong</legend>
          <div role="radiogroup" aria-labelledby={groupId} className="stack">
            {RULE_CARDS.map((card) => (
              <RuleOption
                key={card.rule}
                card={card}
                selected={card.rule === rule}
                onSelect={() => setRule(card.rule)}
              />
            ))}
          </div>
        </fieldset>
        <button type="submit" className="button button--primary">
          Open room
        </button>
      </form>
    </main>
  );
}

type RuleOptionProps = {
  readonly card: RuleCard;
  readonly selected: boolean;
  readonly onSelect: () => void;
};

function RuleOption({ card, selected, onSelect }: RuleOptionProps) {
  const titleId = useId();
  const textId = useId();
  return (
    <label className={`option-card${selected ? ' option-card--selected' : ''}`}>
      <input
        type="radio"
        name="rebuzzRule"
        className="option-card__input"
        value={card.rule}
        checked={selected}
        onChange={onSelect}
        aria-labelledby={titleId}
        aria-describedby={textId}
      />
      <span id={titleId} className="option-card__title">
        {card.title}
      </span>
      <span id={textId} className="option-card__text">
        {card.text}
      </span>
    </label>
  );
}
