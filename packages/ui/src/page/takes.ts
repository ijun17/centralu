import { THEME_TOKENS } from '@cc/protocol/client'

export const TAKES: ReadonlyMap<string, string> = new Map([
  ...THEME_TOKENS.map((t) => [t.cssVar, { color: 'color', shadow: 'box-shadow', length: 'width' }[t.kind]] as const),
  ['--text-zoom', 'flex-grow'], ['--leading-body', 'line-height'], ['--leading-code', 'line-height'], ['--body-font', 'font-family'], ['--code-font', 'font-family'],
] as const)

export const fitsName = (name: string, value: string): boolean => CSS.supports(TAKES.get(name) ?? name, value)

export function dropUnfit(rules: CSSRuleList): void {
  for (const rule of rules) {
    if ('style' in rule && rule.style instanceof CSSStyleDeclaration) {
      const { style } = rule
      for (const name of [...style]) if (TAKES.has(name) && !fitsName(name, style.getPropertyValue(name))) style.removeProperty(name)
    }
    if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) dropUnfit(rule.cssRules)
  }
}
