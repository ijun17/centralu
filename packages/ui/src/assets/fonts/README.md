# Bundled fonts

The app's default body and code fonts (#731), shipped with the UI so the desktop app, the browser
and every OS show the same type: Centralu Sans and Centralu Code. They are Pretendard, each weight cut
into two files, and D2Coding, cut into three. Settings → Appearance can still put another font in front
of them, and the system fonts stay behind them as fallbacks (`styles/index.css`, `--font-sans`, `--font-mono`; `@font-face` near the top of the file).

## The files of a font

WebKit keeps a copy of a whole font file for each time it starts drawing with it again, and dozens of
copies at once (#2792). So each font has a small file for almost all text and others for the rest:

| | `-main` | `-hangul` | `-rest` |
|---|---|---|---|
| Centralu Sans | everything but Hangul syllables, and the 2,350 syllables of KS X 1001 | none | the other 8,822 syllables |
| Centralu Code | everything below U+3000, CJK punctuation, the modern single jamo and the Powerline signs | the 2,350 syllables | the other syllables, Hanja, kana, old jamo, enclosed and unit signs, full-width forms and other private-use signs |

`styles/index.css` declares the main file last, without a `unicode-range`, and the others before it,
with one: a browser asks the last face first and goes on to the others for a character it lacks.
All files load before the first paint (`app/firstPaint.ts`), so a rare syllable never appears late.
The ranges name the conjoining jamo (U+1100–11FF) for Chromium, which puts a syllable stored as jamo
together with the file that has the whole syllable. WebKit draws such text with a system font, with the
uncut fonts too.

Next to a character of the rest, the text around it no longer sees that character, so what a font does
with neighbors is lost there. Pretendard raises signs such as `:`, `-` and `→` beside a Hangul syllable;
beside a syllable of the rest they stay about a pixel lower. A combining mark after a character of the
rest, and in WebKit an ideographic space beside one, takes a little more room.
In Centralu Code a combining accent after any Hangul syllable sits a little differently, or the browser
draws the two with a system font.

Three other ways to have WebKit send less font data again were weighed in January 2027 and not taken:

- Centralu Sans without Hangul in its main file: Korean text would always need two files, and every
  sign beside a syllable would lose its fine placing.
- One variable Centralu Sans for all weights: fewer files are sent again, but WebKit still sends the
  regular one again, and WebKit on Linux is slow with it (see Sources).
- The system fonts: nothing is sent again, but the app looks different.

| File | Bytes | Decoded | sha256 |
|---|---|---|---|
| `CentraluSans-Regular-main.woff2` | 308,924 | 869,412 | `b975593219a60d023fc8380f35286679db84dbc4ad855b2fac7f994b6be54387` |
| `CentraluSans-Regular-rest.woff2` | 463,864 | 1,754,172 | `ca809708ebb947a92052e1799daac067fab997adb0c1e090ad018bf477b2465c` |
| `CentraluSans-Medium-main.woff2` | 311,108 | 865,268 | `6bb94393d56766c4da8d8edb484d204ff1990ab4047314a80ac4b5d6e4980b3f` |
| `CentraluSans-Medium-rest.woff2` | 473,116 | 1,733,808 | `b973bc73e2936e09f1a2993148c1fd22e2ca575ba1734df704ba310055604ab3` |
| `CentraluSans-SemiBold-main.woff2` | 311,256 | 858,032 | `3dc16194b444d67eecc8e2e63ebab18542e230e5dade6a2021117a8a21d20aa8` |
| `CentraluSans-SemiBold-rest.woff2` | 479,640 | 1,711,200 | `7c530ce63a63fe6b62d063007e60b48dbe792f775559b70ae0caa6af1dc3c4b9` |
| `CentraluCode-Regular-main.woff2` | 112,956 | 295,836 | `b3906d55c4266f6a546559f750b1904e14b551a7f85bd6f658e8a31c2d7f2641` |
| `CentraluCode-Regular-hangul.woff2` | 271,840 | 1,150,848 | `281d97546b2ba79f33ee5c09f5e85271fa84230e206ea6b95e2c58b9bab173b4` |
| `CentraluCode-Regular-rest.woff2` | 1,091,744 | 2,609,100 | `e96b6d81b28e3bf37ca6ddc0ac5b3ba64683e133215e2e09d6ee0ba92ae53403` |

`tooling/bundled-fonts.test.ts` compares the files with this table and the stylesheet with these rules;
`scripts/cut-fonts.py` stops unless the files of a font together are the original, each character once.

## Sources

| Original | Version | From | sha256 |
|---|---|---|---|
| `Pretendard-Regular.woff2` (400) | 1.3.9 | npm `pretendard@1.3.9`, `dist/web/static/woff2/` (by the font's author, [orioncactus/pretendard](https://github.com/orioncactus/pretendard)) | `fad853f7f47c6c8b103171e7193fa095708cdcd70850a71d93aa5379e8a61d63` |
| `Pretendard-Medium.woff2` (500) | 1.3.9 | the same | `d03481330eeba0659ab5b87f25ceb504a35de377dd90a0d0aba2982eb2d05e2c` |
| `Pretendard-SemiBold.woff2` (600) | 1.3.9 | the same | `c863f76a7de5c1ddc1ed8b2fa794964530774592c4f31407a84e2a2ae93f17f0` |
| `D2Coding-Ver1.4.0-20261003.ttf` | 1.4.0 | [naver/d2codingfont](https://github.com/naver/d2codingfont) release `VER1.4.0`, `D2Coding/` in the zip | `d5f2b6bf5b1826cfbf3734c70582f0cd42ea2e1d6c2636ae681b612bc9c5682f` |

Pretendard comes as the three weights the UI uses (400, and `--font-weight-medium` and
`--font-weight-semibold` in `styles/index.css`); a bold 700 takes the SemiBold. They are static files,
not `PretendardVariable.woff2`: WebKit on Linux (WebKitGTK, and Playwright's WebKit in CI) lays out
text in the variable font about seven times slower than in a static one, with or without an HVAR
table, and that kept the main thread busy enough to fail e2e scenarios there (#746). A new weight in
the UI needs its own files here.

D2Coding has no bold file here: bold code (rare in this UI) is synthesized by the browser.

## Licence

Both are under the **SIL Open Font License 1.1**: [OFL-Pretendard.txt](OFL-Pretendard.txt) and
[OFL-D2Coding.txt](OFL-D2Coding.txt). The copyright and licence notices are also inside each font file
(name records 0, 13 and 14), so they travel with the file into the built app. The licence keeps the
names Pretendard and D2Coding for the unmodified fonts, so the cut ones are Centralu Sans and Centralu
Code everywhere: in the files, the stylesheet and Settings.

## Making the files again

Put the four originals in one folder and run, with fontTools 4.69.1 and brotli 1.2.1 installed:

```sh
python3 scripts/cut-fonts.py <folder with the originals> packages/ui/src/assets/fonts
```

The same originals and versions give the same bytes. For a new version of a font, change its file name
and sha256 in the script, then the tables above, and the licence file if it changed.
