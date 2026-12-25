import { describe, expect, it } from 'vitest'
import { inMode } from './report-styles.js'

const YES = '(min-width: 0px)'
const NO = '(max-width: 0px)'

describe('a report in one mode', () => {
  it('has every rule and scheme for both modes settled to it, in style sheets, attributes and the scheme it names (#3213)', () => {
    const report = (dark: string, light: string, scheme: string) =>
      [
        `<meta name="Color-Scheme" content="${scheme}">`,
        `<style media='print, ${dark}'>@media screen and ${dark}{a{color:red}}@media not all and ${light}{a{color:blue}}:root{color-scheme:${scheme}}</style>`,
        `<html style="color-scheme:${scheme};margin:0"><picture><source media="${dark}" srcset="data:,"></picture>`,
        `<svg><STYLE>@media ${light}{b{color:red}}</STYLE></svg>`,
      ].join('')
    for (const [dark, light, scheme] of [
      ['(prefers-color-scheme: dark)', '(prefers-color-scheme:light)', 'light dark'],
      ['( PREFERS-color-scheme :dark )', '(prefers-color-scheme:\n light)', 'dark  light'],
    ] as const) {
      expect(inMode(report(dark, light, scheme), 'dark')).toBe(report(YES, NO, 'dark'))
      expect(inMode(report(dark, light, scheme), 'light')).toBe(report(NO, YES, 'light'))
    }
  })

  it('keeps its words and scripts, also where they name the two modes (#3213)', () => {
    const words = '@media (prefers-color-scheme: dark){:root{color-scheme:light dark}}'
    const report = (css: string) =>
      `<title>${words}</title><!-- <style>${words}</style> --><script>const css = "<style>${words}"</script><style>${css}</style><pre>${words}</pre><textarea><style>${words}</style></textarea><p title="${words}">color-scheme:light dark</p>`
    expect(inMode(report(words), 'light')).toBe(report(`@media ${NO}{:root{color-scheme:light}}`))
  })

  it('is the same, letter for letter, when it has one look (#3213)', () => {
    const report = [
      '\uFEFF<!DOCTYPE html>\r\n<HTML lang=en style=\'color-scheme: only light\'><meta name=color-scheme content=dark>',
      '<style>:root{color-scheme:dark;--color-scheme:light dark}@media (prefers-color-scheme){a{}}@media (prefers-reduced-motion: reduce){a{}}</style>',
      '<p style=color:red media>\uD55C\uAE00 &amp; <b >text</b></p><style>a{color:#fff}',
    ].join('\r\n')
    for (const mode of ['dark', 'light'] as const) expect(inMode(report, mode)).toBe(report)
  })
})
