// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CONTROL_CLASSES,
  HAIRLINE_CLASSES,
  checkAllCapsText,
  checkControlBorders,
  checkHairlineBorders,
  checkInlineStyles,
  checkLiteralColour,
  checkLiteralDuration,
  checkLiteralEasing,
  checkLiteralFontFamily,
  checkLiteralRadius,
  checkReducedMotionFallbacks,
  checkRotation,
  checkTiltClasses,
  checkUppercaseCss,
  classesWithRestingBorder,
  type Breach,
  type FileRule,
  type SourceText,
} from './designRules';

const root = fileURLToPath(new URL('../..', import.meta.url));
const src = join(root, 'src');
const screenDirs = ['screens', 'app', 'routes'].map((dir) => join(src, dir));

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });

const isExcluded = (path: string): boolean => {
  const name = basename(path);
  return /\.test\.tsx?$/.test(name) || /^fake.*\.tsx?$/.test(name) || name === 'routeTree.gen.ts';
};

const readSource = (path: string): SourceText => ({
  file: relative(root, path),
  text: readFileSync(path, 'utf8'),
});

const cssFiles = walk(join(src, 'styles'))
  .filter((path) => extname(path) === '.css' && basename(path) !== 'tokens.css')
  .map(readSource);

const inScreenDirs = (path: string): boolean =>
  screenDirs.some((dir) => path.startsWith(dir + sep));

const tsPaths = walk(src).filter(
  (path) =>
    ['.ts', '.tsx'].includes(extname(path)) &&
    !isExcluded(path) &&
    (extname(path) === '.tsx' || inScreenDirs(path)),
);

const tsFiles = tsPaths.map(readSource);

const screenFiles = tsPaths.filter(inScreenDirs).map(readSource);

const onCss = (rule: FileRule): readonly Breach[] =>
  cssFiles.flatMap((file) => rule(file.file, file.text));
const onTs = (rule: FileRule): readonly Breach[] =>
  tsFiles.flatMap((file) => rule(file.file, file.text));

type Sample = {
  readonly name: string;
  readonly file: string;
  readonly source: string;
  readonly breaches: number;
};

const sampleTable = (rule: FileRule, samples: readonly Sample[]): void => {
  it.each(samples)('$name gives $breaches breach(es)', ({ file, source, breaches }) => {
    expect(rule(file, source)).toHaveLength(breaches);
  });
};

describe('static design rules on samples', () => {
  describe('S1 literal colour', () => {
    sampleTable(checkLiteralColour, [
      { name: 'hex', file: 'a.css', source: 'a { color: #fff; }', breaches: 1 },
      { name: 'rgb function', file: 'a.css', source: 'a { background: rgb(0 0 0); }', breaches: 1 },
      { name: 'named colour', file: 'a.css', source: 'a { color: white; }', breaches: 1 },
      {
        name: 'hex inside a gradient',
        file: 'a.css',
        source: 'a { background: linear-gradient(#ff0000, transparent); }',
        breaches: 1,
      },
      {
        name: 'literal fallback inside a token',
        file: 'a.css',
        source: 'a { color: var(--color-text-primary, white); }',
        breaches: 1,
      },
      {
        name: 'tokens, transparent, inherit and currentColor',
        file: 'a.css',
        source:
          'a { color: var(--color-text-primary); background: transparent; border-color: currentColor; color: inherit; }',
        breaches: 0,
      },
    ]);
  });

  describe('S2 literal font family', () => {
    sampleTable(checkLiteralFontFamily, [
      { name: 'family name', file: 'a.css', source: 'a { font-family: Arial; }', breaches: 1 },
      {
        name: 'family in the font shorthand',
        file: 'a.css',
        source: 'a { font: 16px/1.4 Arial, sans-serif; }',
        breaches: 1,
      },
      {
        name: 'literal fallback after a token',
        file: 'a.css',
        source: 'a { font-family: var(--font-body), Arial; }',
        breaches: 1,
      },
      {
        name: 'tokens and inherit',
        file: 'a.css',
        source:
          'a { font-family: var(--font-body); } b { font: inherit; } c { font: 1rem/1.4 var(--font-body); }',
        breaches: 0,
      },
    ]);
  });

  describe('S3 literal radius', () => {
    sampleTable(checkLiteralRadius, [
      { name: 'pixel radius', file: 'a.css', source: 'a { border-radius: 4px; }', breaches: 1 },
      {
        name: 'corner radius',
        file: 'a.css',
        source: 'a { border-top-left-radius: 4px; }',
        breaches: 1,
      },
      { name: 'round radius', file: 'a.css', source: 'a { border-radius: 50%; }', breaches: 1 },
      {
        name: 'literal fallback inside a token',
        file: 'a.css',
        source: 'a { border-radius: var(--radius-sm, 4px); }',
        breaches: 1,
      },
      {
        name: 'zero and tokens',
        file: 'a.css',
        source: 'a { border-radius: 0; } b { border-bottom-left-radius: var(--radius-sm); }',
        breaches: 0,
      },
    ]);
  });

  describe('S4 literal easing', () => {
    sampleTable(checkLiteralEasing, [
      {
        name: 'ease-in-out in a shorthand',
        file: 'a.css',
        source: 'a { animation: breathe 1s ease-in-out infinite; }',
        breaches: 1,
      },
      {
        name: 'cubic-bezier',
        file: 'a.css',
        source: 'a { transition: transform cubic-bezier(0.1, 0.7, 1, 0.1); }',
        breaches: 1,
      },
      {
        name: 'linear transition',
        file: 'a.css',
        source: 'a { transition: opacity var(--motion-duration-brief) linear; }',
        breaches: 1,
      },
      {
        name: 'literal easing fallback inside a token',
        file: 'a.css',
        source: 'a { animation: breathe 1s var(--motion-easing-snap, ease-in) infinite; }',
        breaches: 1,
      },
      {
        name: 'easing token',
        file: 'a.css',
        source:
          'a { animation: breathe var(--motion-duration-breathe) var(--motion-easing-flash) infinite; }',
        breaches: 0,
      },
    ]);
  });

  describe('S5 literal animation duration', () => {
    sampleTable(checkLiteralDuration, [
      {
        name: 'millisecond duration',
        file: 'a.css',
        source: 'a { animation: x 400ms; }',
        breaches: 1,
      },
      {
        name: 'second duration in a transition',
        file: 'a.css',
        source: 'a { transition: opacity 0.2s; }',
        breaches: 1,
      },
      {
        name: 'literal duration fallback inside a token',
        file: 'a.css',
        source:
          'a { animation: slam var(--motion-duration-slam, 400ms) var(--motion-easing-snap) 1; }',
        breaches: 1,
      },
      {
        name: 'duration token',
        file: 'a.css',
        source: 'a { animation: slam var(--motion-duration-slam) var(--motion-easing-snap) 1; }',
        breaches: 0,
      },
    ]);
  });

  describe('S6 rotation', () => {
    sampleTable(checkRotation, [
      {
        name: 'literal rotate',
        file: 'a.css',
        source: 'a { transform: rotate(3deg); }',
        breaches: 1,
      },
      { name: 'rotate property', file: 'a.css', source: 'a { rotate: 3deg; }', breaches: 1 },
      {
        name: 'literal rotate in a keyframe',
        file: 'a.css',
        source: '@keyframes shake { 50% { transform: rotate(-2.5deg); } }',
        breaches: 1,
      },
      {
        name: 'literal angle fallback inside a tilt token',
        file: 'a.css',
        source: 'a { transform: rotate(var(--tilt-stamp, 3deg)); }',
        breaches: 1,
      },
      {
        name: 'tilt token and skew',
        file: 'a.css',
        source: 'a { transform: rotate(var(--tilt-stamp)) skewX(-14deg); }',
        breaches: 0,
      },
    ]);
  });

  describe('S7 tilt on named classes', () => {
    sampleTable(checkTiltClasses, [
      {
        name: 'tilt on a button',
        file: 'a.css',
        source: '.button { transform: rotate(var(--tilt-stamp)); }',
        breaches: 1,
      },
      {
        name: 'tilt on a list with one other class',
        file: 'a.css',
        source: '.wordmark, .button { transform: rotate(var(--tilt-stamp)); }',
        breaches: 1,
      },
      {
        name: 'tilt on the named classes and in a keyframe',
        file: 'a.css',
        source:
          '.wordmark, .tilt, .won-title { transform: rotate(var(--tilt-stamp)); } @keyframes won-shake { 0% { transform: rotate(var(--tilt-stamp)); } }',
        breaches: 0,
      },
    ]);
  });

  describe('S8 uppercase transform and small caps', () => {
    sampleTable(checkUppercaseCss, [
      {
        name: 'uppercase transform',
        file: 'a.css',
        source: 'a { text-transform: uppercase; }',
        breaches: 1,
      },
      {
        name: 'small caps',
        file: 'a.css',
        source: 'a { font-variant-caps: small-caps; }',
        breaches: 1,
      },
      {
        name: 'none and normal',
        file: 'a.css',
        source: 'a { text-transform: none; font-variant-caps: normal; }',
        breaches: 0,
      },
    ]);
  });

  describe('S9 all-caps words in screen text', () => {
    sampleTable(checkAllCapsText, [
      {
        name: 'JSX text',
        file: 'a.tsx',
        source: 'export const A = () => <p>GAME OVER</p>;',
        breaches: 1,
      },
      {
        name: 'template string',
        file: 'a.tsx',
        source: 'export const t = (code: string) => `ROOM ${code}`;',
        breaches: 1,
      },
      {
        name: 'string literal',
        file: 'a.ts',
        source: "export const label = 'Sound OFF';",
        breaches: 1,
      },
      {
        name: 'GB outside the locale string',
        file: 'a.ts',
        source: "export const label = 'Pay in GB';",
        breaches: 1,
      },
      {
        name: 'HTTPS and the en-GB locale',
        file: 'a.tsx',
        source: "export const A = () => <p>Needs HTTPS</p>; export const locale = 'en-GB';",
        breaches: 0,
      },
    ]);
  });

  describe('S12 inline styles', () => {
    sampleTable(checkInlineStyles, [
      {
        name: 'inline colour',
        file: 'a.tsx',
        source: "export const A = () => <div style={{ color: 'red' }} />;",
        breaches: 1,
      },
      {
        name: 'class name',
        file: 'a.tsx',
        source: 'export const A = () => <div className="x" />;',
        breaches: 0,
      },
    ]);
  });

  describe('S11 hairline card borders', () => {
    sampleTable(checkHairlineBorders, [
      {
        name: 'notice with a red border',
        file: 'a.css',
        source: '.notice { border: 1px solid red; }',
        breaches: 1,
      },
      {
        name: 'option card with an armed border',
        file: 'a.css',
        source: '.option-card { border-color: var(--color-state-armed); }',
        breaches: 1,
      },
      {
        name: 'hairline resting border and a state variant',
        file: 'a.css',
        source:
          '.notice { border: 1px solid var(--color-border-hairline); } .notice--error { border-color: var(--color-state-fail); }',
        breaches: 0,
      },
    ]);
  });

  describe('S11 control borders', () => {
    sampleTable(checkControlBorders, [
      {
        name: 'input with no border',
        file: 'a.css',
        source: '.input { border: none; }',
        breaches: 1,
      },
      {
        name: 'input with the hairline token',
        file: 'a.css',
        source: '.input { border: 1px solid var(--color-border-hairline); }',
        breaches: 1,
      },
      {
        name: 'score field with the control token',
        file: 'a.css',
        source: '.score-edit__field { border: 1px solid var(--color-border-control); }',
        breaches: 0,
      },
    ]);
  });

  describe('S10 reduced-motion fallback', () => {
    const cases: readonly {
      readonly name: string;
      readonly sheets: readonly SourceText[];
      readonly breaches: number;
    }[] = [
      {
        name: 'animation without a fallback',
        sheets: [{ file: 'a.css', text: '.spin { animation: spin 1s infinite; }' }],
        breaches: 1,
      },
      {
        name: 'fallback for another selector',
        sheets: [
          {
            file: 'a.css',
            text: '.spin { animation: spin 1s infinite; } @media (prefers-reduced-motion: reduce) { .other { animation: none; } }',
          },
        ],
        breaches: 1,
      },
      {
        name: 'fallback in the same file',
        sheets: [
          {
            file: 'a.css',
            text: '.spin { animation: spin 1s infinite; } @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }',
          },
        ],
        breaches: 0,
      },
      {
        name: 'transition none does not cover an animation',
        sheets: [
          {
            file: 'a.css',
            text: '.spin { animation: spin 1s infinite; } @media (prefers-reduced-motion: reduce) { .spin { transition: none; } }',
          },
        ],
        breaches: 1,
      },
      {
        name: 'no-preference does not count as a fallback',
        sheets: [
          {
            file: 'a.css',
            text: '.spin { animation: spin 1s infinite; } @media (prefers-reduced-motion: no-preference) { .spin { animation: none; } }',
          },
        ],
        breaches: 1,
      },
      {
        name: 'fallback in another file',
        sheets: [
          { file: 'a.css', text: '.spin { animation: spin 1s infinite; }' },
          {
            file: 'b.css',
            text: '@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }',
          },
        ],
        breaches: 0,
      },
    ];

    it.each(cases)('$name gives $breaches breach(es)', ({ sheets, breaches }) => {
      expect(checkReducedMotionFallbacks(sheets)).toHaveLength(breaches);
    });
  });
});

describe('static design rules on the real files', () => {
  it('finds the style, screen and component files by listing folders', () => {
    expect(cssFiles.map((file) => file.file)).toContain('src/styles/base.css');
    expect(cssFiles.map((file) => file.file)).not.toContain('src/styles/tokens.css');
    expect(screenFiles.length).toBeGreaterThan(0);
    expect(tsFiles.map((file) => file.file)).toContain('src/sound/MuteChip.tsx');
  });

  it('S1 has no literal colour in the styles', () => {
    expect(onCss(checkLiteralColour)).toEqual([]);
  });

  it('S2 has no literal font family in the styles', () => {
    expect(onCss(checkLiteralFontFamily)).toEqual([]);
  });

  it('S3: has no literal radius in the styles', () => {
    expect(onCss(checkLiteralRadius)).toEqual([]);
  });

  it('S4: has no literal easing in the styles', () => {
    expect(onCss(checkLiteralEasing)).toEqual([]);
  });

  it('S5 has no literal animation duration in the styles', () => {
    expect(onCss(checkLiteralDuration)).toEqual([]);
  });

  it('S6: rotates only through tilt tokens', () => {
    expect(onCss(checkRotation)).toEqual([]);
  });

  it('S7 tilts only the named hero classes', () => {
    expect(onCss(checkTiltClasses)).toEqual([]);
  });

  it('S8 has no uppercase transform or small caps', () => {
    expect(onCss(checkUppercaseCss)).toEqual([]);
  });

  it('S9 has no all-caps words in screen text', () => {
    expect(onTs(checkAllCapsText)).toEqual([]);
  });

  it('S10 gives every animated selector a reduced-motion fallback', () => {
    expect(checkReducedMotionFallbacks(cssFiles)).toEqual([]);
  });

  it('S11 uses the hairline token for named card borders', () => {
    expect(onCss(checkHairlineBorders)).toEqual([]);
  });

  it('S11 uses the control token for input borders', () => {
    expect(onCss(checkControlBorders)).toEqual([]);
  });

  it('S11 finds a resting border for every named card class', () => {
    const found = new Set(cssFiles.flatMap((file) => classesWithRestingBorder(file.text)));
    expect(HAIRLINE_CLASSES.filter((name) => !found.has(name))).toEqual([]);
  });

  it('S11 finds a resting border for every control class', () => {
    const found = new Set(cssFiles.flatMap((file) => classesWithRestingBorder(file.text)));
    expect(CONTROL_CLASSES.filter((name) => !found.has(name))).toEqual([]);
  });

  it('S12 has no inline styles in screens', () => {
    expect(onTs(checkInlineStyles)).toEqual([]);
  });
});
