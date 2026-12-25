import postcss, { type Declaration, type Rule, type Root } from 'postcss';
import ts from 'typescript';

export type Breach = { readonly file: string; readonly line: number; readonly detail: string };

export type SourceText = { readonly file: string; readonly text: string };

export type FileRule = (file: string, source: string) => readonly Breach[];

const HAIRLINE_TOKEN = 'var(--color-border-hairline)';
const CONTROL_TOKEN = 'var(--color-border-control)';
const TILT_CLASSES: readonly string[] = ['wordmark', 'tilt', 'won-title'];
export const HAIRLINE_CLASSES: readonly string[] = [
  'option-card',
  'notice',
  'mute-chip',
  'multiplier-chip__label',
  'reconnect-notice',
];
export const CONTROL_CLASSES: readonly string[] = ['input', 'score-edit__field'];
const LOCALE_STRING = 'en-GB';
const ALLOWED_CAPS_WORD = /\bHTTPS\b/g;

const TILT_SELECTORS: ReadonlySet<string> = new Set(TILT_CLASSES.map((name) => `.${name}`));
const HAIRLINE_SELECTORS: ReadonlySet<string> = new Set(HAIRLINE_CLASSES.map((name) => `.${name}`));
const CONTROL_SELECTORS: ReadonlySet<string> = new Set(CONTROL_CLASSES.map((name) => `.${name}`));

const parseCss = (file: string, css: string): Root => postcss.parse(css, { from: file });

// A token's fallback is still a value the rules must judge, so only the token's name is removed.
const withoutVars = (value: string): string => {
  let rest = value;
  for (let start = rest.indexOf('var('); start !== -1; start = rest.indexOf('var(')) {
    let depth = 0;
    let comma = -1;
    let end = -1;
    for (let index = start + 3; index < rest.length && end === -1; index++) {
      const char = rest[index];
      if (char === '(') depth++;
      else if (char === ')' && --depth === 0) end = index;
      else if (char === ',' && depth === 1 && comma === -1) comma = index;
    }
    if (end === -1) break;
    const fallback = comma === -1 ? '' : rest.slice(comma + 1, end);
    rest = `${rest.slice(0, start)} ${fallback} ${rest.slice(end + 1)}`;
  }
  return rest.trim();
};

const describeDecl = (decl: Declaration): string => `${decl.prop}: ${decl.value}`;

const lineOf = (decl: Declaration): number => decl.source?.start?.line ?? 0;

const breach = (file: string, line: number, detail: string): Breach => ({ file, line, detail });

const declarationBreaches =
  (detailOf: (decl: Declaration) => string | undefined) =>
  (file: string, css: string): readonly Breach[] => {
    const breaches: Breach[] = [];
    parseCss(file, css).walkDecls((decl) => {
      const detail = detailOf(decl);
      if (detail !== undefined) breaches.push(breach(file, lineOf(decl), detail));
    });
    return breaches;
  };

const COLOUR_FUNCTION =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(|#[0-9a-f]{3,8}\b/i;
const COLOUR_PROPERTY =
  /^(?:color|caret-color|accent-color|fill|stroke|outline(?:-color)?|background(?:-color)?|border(?:-[a-z]+)*|box-shadow|text-shadow|text-decoration(?:-color)?|column-rule(?:-color)?)$/;
const NAMED_COLOUR =
  /(?<![\w-])(?:white|black|red|green|blue|yellow|orange|purple|pink|brown|gr[ae]y|silver|gold|navy|teal|maroon|olive|lime|aqua|cyan|magenta|fuchsia|indigo|violet|beige|ivory|khaki|crimson|tan)(?![\w-])/i;

const colourDetail = (decl: Declaration): string | undefined => {
  if (COLOUR_FUNCTION.test(decl.value)) return describeDecl(decl);
  if (COLOUR_PROPERTY.test(decl.prop) && NAMED_COLOUR.test(withoutVars(decl.value)))
    return describeDecl(decl);
  return undefined;
};

export function checkLiteralColour(file: string, css: string): readonly Breach[] {
  return declarationBreaches(colourDetail)(file, css);
}

const FONT_SIZE =
  /(?:^|\s)(?:\d*\.?\d+(?:px|rem|em|%|pt|vh|vw)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)(?:\s*\/\s*\S+)?(?=\s|$)\s*(.*)$/;

const fontShorthandFamily = (value: string): string => {
  const size = FONT_SIZE.exec(value);
  return size ? (size[1]?.trim() ?? '') : value;
};

const fontFamilyDetail = (decl: Declaration): string | undefined => {
  if (decl.prop !== 'font' && decl.prop !== 'font-family') return undefined;
  const stripped = withoutVars(decl.value);
  const family = decl.prop === 'font' ? fontShorthandFamily(stripped) : stripped;
  return family === '' || family === 'inherit' ? undefined : describeDecl(decl);
};

export function checkLiteralFontFamily(file: string, css: string): readonly Breach[] {
  return declarationBreaches(fontFamilyDetail)(file, css);
}

const isZeroLength = (token: string): boolean => /^0(?:px|%)?$/.test(token);

const radiusDetail = (decl: Declaration): string | undefined => {
  if (!/radius$/.test(decl.prop)) return undefined;
  const literals = withoutVars(decl.value)
    .split(/[\s/]+/)
    .filter((token) => token !== '');
  return literals.every(isZeroLength) ? undefined : describeDecl(decl);
};

export function checkLiteralRadius(file: string, css: string): readonly Breach[] {
  return declarationBreaches(radiusDetail)(file, css);
}

const MOTION_PROPERTY = /^(?:animation|transition)/;
const EASING =
  /(?<![\w-])(?:ease(?:-in-out|-in|-out)?|linear|step-start|step-end)(?![\w-])|(?<![\w-])(?:cubic-bezier|steps)\(/;
const DURATION = /(?<![\w.-])\d*\.?\d+m?s(?![\w-])/;

const easingDetail = (decl: Declaration): string | undefined =>
  MOTION_PROPERTY.test(decl.prop) && EASING.test(withoutVars(decl.value))
    ? describeDecl(decl)
    : undefined;

const durationDetail = (decl: Declaration): string | undefined =>
  MOTION_PROPERTY.test(decl.prop) && DURATION.test(withoutVars(decl.value))
    ? describeDecl(decl)
    : undefined;

export function checkLiteralEasing(file: string, css: string): readonly Breach[] {
  return declarationBreaches(easingDetail)(file, css);
}

export function checkLiteralDuration(file: string, css: string): readonly Breach[] {
  return declarationBreaches(durationDetail)(file, css);
}

const TILT_ROTATE = /\brotate(?:[xyz]|3d)?\(\s*var\(\s*--tilt[\w-]*\s*\)\s*\)/gi;
const ROTATE_CALL = /\brotate(?:[xyz]|3d)?\(/i;
const TILT_PROPERTY = /^var\(\s*--tilt[\w-]*\s*\)$/;

const rotationDetail = (decl: Declaration): string | undefined => {
  const value = decl.value.trim();
  if (decl.prop === 'rotate')
    return value === 'none' || TILT_PROPERTY.test(value) ? undefined : describeDecl(decl);
  return ROTATE_CALL.test(value.replace(TILT_ROTATE, '')) ? describeDecl(decl) : undefined;
};

export function checkRotation(file: string, css: string): readonly Breach[] {
  return declarationBreaches(rotationDetail)(file, css);
}

const isKeyframeRule = (rule: Rule): boolean =>
  rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name);

const usesTiltToken = (rule: Rule): boolean =>
  rule.some((node) => node.type === 'decl' && node.value.includes('var(--tilt'));

export function checkTiltClasses(file: string, css: string): readonly Breach[] {
  const breaches: Breach[] = [];
  parseCss(file, css).walkRules((rule) => {
    if (isKeyframeRule(rule) || !usesTiltToken(rule)) return;
    for (const selector of rule.selectors) {
      if (!TILT_SELECTORS.has(selector))
        breaches.push(breach(file, rule.source?.start?.line ?? 0, selector));
    }
  });
  return breaches;
}

const CAPS_VALUE = /(?<![\w-])(?:(?:all-)?(?:small|petite)-caps|unicase|titling-caps)(?![\w-])/;

const uppercaseDetail = (decl: Declaration): string | undefined => {
  const value = decl.value.trim();
  if (decl.prop === 'text-transform' && value === 'uppercase') return describeDecl(decl);
  return /^font-variant(?:-caps)?$/.test(decl.prop) && CAPS_VALUE.test(value)
    ? describeDecl(decl)
    : undefined;
};

export function checkUppercaseCss(file: string, css: string): readonly Breach[] {
  return declarationBreaches(uppercaseDetail)(file, css);
}

const REDUCE = /prefers-reduced-motion:\s*reduce\b/;

const inReducedMotion = (rule: Rule): boolean =>
  rule.parent?.type === 'atrule' && REDUCE.test(rule.parent.params);

const isNoMotion = (decl: Declaration): boolean => decl.value.trim() === 'none';

const motionKind = (decl: Declaration): 'animation' | 'transition' =>
  decl.prop === 'transition' ? 'transition' : 'animation';

export function checkReducedMotionFallbacks(sheets: readonly SourceText[]): readonly Breach[] {
  const animated = new Map<string, Breach>();
  const still = new Set<string>();
  for (const sheet of sheets) {
    parseCss(sheet.file, sheet.text).walkRules((rule) => {
      rule.walkDecls(/^(?:animation|animation-name|transition)$/, (decl) => {
        const kind = motionKind(decl);
        for (const selector of rule.selectors) {
          const key = `${kind} ${selector}`;
          if (inReducedMotion(rule) && isNoMotion(decl)) still.add(key);
          else if (!isNoMotion(decl))
            animated.set(
              key,
              breach(sheet.file, lineOf(decl), `${selector} ${kind} with no fallback`),
            );
        }
      });
    });
  }
  return [...animated].filter(([key]) => !still.has(key)).map(([, origin]) => origin);
}

const BORDER_COLOUR = /^border(?:-(?:top|right|bottom|left))?(?:-color)?$/;

export function classesWithRestingBorder(css: string): readonly string[] {
  const names: string[] = [];
  parseCss('styles.css', css).walkRules((rule) => {
    if (!rule.some((node) => node.type === 'decl' && BORDER_COLOUR.test(node.prop))) return;
    for (const selector of rule.selectors) {
      if (/^\.[\w-]+$/.test(selector)) names.push(selector.slice(1));
    }
  });
  return names;
}

const borderTokenBreaches =
  (selectors: ReadonlySet<string>, token: string) =>
  (file: string, css: string): readonly Breach[] => {
    const breaches: Breach[] = [];
    parseCss(file, css).walkRules((rule) => {
      const named = rule.selectors.filter((selector) => selectors.has(selector));
      if (named.length === 0) return;
      rule.walkDecls(BORDER_COLOUR, (decl) => {
        if (!decl.value.includes(token)) {
          breaches.push(breach(file, lineOf(decl), `${named.join(', ')} ${describeDecl(decl)}`));
        }
      });
    });
    return breaches;
  };

export const checkHairlineBorders = borderTokenBreaches(HAIRLINE_SELECTORS, HAIRLINE_TOKEN);

export const checkControlBorders = borderTokenBreaches(CONTROL_SELECTORS, CONTROL_TOKEN);

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

const tsBreaches = (
  file: string,
  source: string,
  detailOf: (node: ts.Node) => string | undefined,
): readonly Breach[] => {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file),
  );
  const breaches: Breach[] = [];
  const visit = (node: ts.Node): void => {
    const detail = detailOf(node);
    if (detail !== undefined) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      breaches.push(breach(file, line, detail));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return breaches;
};

const displayedText = (node: ts.Node): string | undefined => {
  if (ts.isStringLiteral(node)) return node.text === LOCALE_STRING ? undefined : node.text;
  if (
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node) ||
    ts.isJsxText(node)
  ) {
    return node.text;
  }
  return undefined;
};

const allCapsDetail = (node: ts.Node): string | undefined => {
  const text = displayedText(node);
  if (text === undefined) return undefined;
  const words = text.replace(ALLOWED_CAPS_WORD, '').match(/\b[A-Z]{2,}\b/g) ?? [];
  return words.length > 0 ? `all-caps: ${words.join(' ')}` : undefined;
};

export function checkAllCapsText(file: string, source: string): readonly Breach[] {
  return tsBreaches(file, source, allCapsDetail);
}

const inlineStyleDetail = (node: ts.Node): string | undefined =>
  ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === 'style'
    ? 'inline style'
    : undefined;

export function checkInlineStyles(file: string, source: string): readonly Breach[] {
  return tsBreaches(file, source, inlineStyleDetail);
}
