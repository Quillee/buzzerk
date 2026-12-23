# Buzzerk design system — "Berserk mode" (Theme 1)

Rules for implementing Buzzerk's visual system in code. This is a **token-driven system**: no component should hardcode a color, font, radius, or easing curve — everything routes through the tokens below so future themes can restyle the same screens.

## Mood
Feral, loud, adrenaline. Resting screens stay legible and calm; the chaos lives only in named moments (buzz, win, lockout). Never harsh/aggressive at rest — the intensity is earned at the buzz moment.

## Color tokens
| Token | Value | Use |
|---|---|---|
| `color.surface.base` | `#1A1917` | App background, dark surfaces (near-black, not pure black) |
| `color.surface.raised` | `#262421` | Cards, list rows, inputs sitting on base |
| `color.text.primary` | `#F5EFE3` | Primary text/icons on dark surfaces (bone off-white, never pure white) |
| `color.action.buzzer` | `#E24B4A` | Primary action, the buzzer itself, main CTAs |
| `color.state.armed` | `#EF9F27` | Armed/active/open states, energy highlights |
| `color.accent.win` | `#D4537E` | Win moments only — "you're up", Correct judgment. Used sparingly, never as a resting-state color |
| `color.state.fail` | `#5C2B29` | Incorrect/negative/locked-out states — a muted rust, not a bright red (reserve `color.action.buzzer` for the buzzer itself) |
| `color.border.hairline` | `rgba(245,239,227,.14)` | Card/frame borders on dark surfaces |

No greens, no blues, no pure black/white. Every hue is warm.

## Typography tokens
| Token | Value | Use |
|---|---|---|
| `font.display` | Bebas Neue | Headlines, scores, countdowns, room codes, big numerals — condensed, heavy, has attitude |
| `font.body` | Space Grotesk | Body copy, UI labels, buttons, inputs |
| Casing | Sentence case everywhere | Never all-caps, even though the display font reads bold |

Display type is allowed a slight rotation (-1° to -3°) for a "tilted stamp" feel on hero moments (logo, "you're up!", "game over"). Body/UI text stays unrotated.

## Shape tokens
| Token | Value | Use |
|---|---|---|
| `radius.sm` | 5–7px | Chips, small badges |
| `radius.md` | 8–9px | Buttons, inputs, list rows |
| `radius.lg` | 10–12px | Cards, screen containers |

Hard edges, not soft/pill shapes — buttons are rectangular and blunt, not rounded pills. Occasional deliberate irregularity is allowed: a hand-cut underline made of 2 offset skewed bars under the wordmark, a hazard-stripe (`repeating-linear-gradient(-45deg, ...)`) fill on the "locked out" state.

## Motion tokens
| Token | Value | Use |
|---|---|---|
| `motion.easing.snap` | fast-out, slight overshoot (e.g. spring/elastic, not `ease-in-out`) | Any state change tied to a buzz |
| `motion.duration.brief` | 400–600ms | One-shot reaction animations (shake, slam) |
| `motion.armed.breathe` | `scale(1)→scale(1.05)`, 1.6–1.8s ease-in-out loop | Buzzer button and "armed" indicator while waiting |
| `motion.buzz.flash` | opacity `0.9↔1`, ~1s loop | Background flash on the winning player's locked screen |
| `motion.buzz.shake` | rotate `0 → -2.5° → 2° → -1.5° → 0`, ~0.5s, one-shot | Winner's name/stamp on entry |
| `motion.lockout.slam` | translateY `-8px → 3px → 0`, ~0.4s, one-shot | Buzzer button locking down after a buzz |

Reduced-motion equivalents: every looping/one-shot animation above must have a static fallback (final-state styling with no transform/opacity loop) when `prefers-reduced-motion: reduce` is set — never just remove the state, swap the animated version for its resting frame.

## Components (behavioral rules, not just visuals)
- **Buzzer button**: circular or blunt-rounded-square, `color.action.buzzer` fill. Three states: idle (breathing loop), locked-won (flash background + shake name + button visually "slammed"), locked-other (disabled/greyed, no animation).
- **Armed indicator**: dot + label in `color.state.armed`, breathing loop, only shown while the buzzer is open.
- **Toggle switch**: track `color.state.armed` when on / `#3a3a37` when off; thumb `color.text.primary`.
- **Segmented/selectable option cards** (e.g. re-buzz rule): unselected border `color.border.hairline`, selected border `color.state.armed`.
- **Judgment controls**: Correct pill uses `color.accent.win`; Incorrect pill uses outlined `color.state.fail`. Multiplier chips: selected chip `color.accent.win` fill, unselected `color.surface.raised`.
- **Sound/mute toggle**: first-class chip, always visible on buzz-adjacent screens, never buried in a menu.
- **Standings/leaderboard rows**: simple ranked list, no podium treatment — rank number, avatar/initial optional, name, score in `font.display` + `color.state.armed`.

## Layout notes
- Player-facing screens (join, lobby, buzz, judgment, reconnect, closed) are mobile-first, single column, one primary action per screen.
- Host screens shown on a shared display (lobby, game open/locked, game end) use larger type and wider layouts than the host's own private actions (room creation, score edit, which stay phone-sized since the host operates them one-handed while talking).
- Minimum legible sizes for anything read "from a few feet away" (host shared-display screens): body text ≥ 16px, room codes/scores in `font.display` ≥ 32px.

## Reference file
`Buzzerk Screens — Berserk Mode.dc.html` in this project contains all 15 screens (16 states) built to these tokens — use it as the visual source of truth; recreate it with the target codebase's own component/navigation patterns rather than embedding the HTML directly.
