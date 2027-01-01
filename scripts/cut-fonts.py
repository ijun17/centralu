import hashlib
import os
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

ORIGINALS = {
    "Pretendard-Regular.woff2": ("fad853f7f47c6c8b103171e7193fa095708cdcd70850a71d93aa5379e8a61d63", "CentraluSans-Regular"),
    "Pretendard-Medium.woff2": ("d03481330eeba0659ab5b87f25ceb504a35de377dd90a0d0aba2982eb2d05e2c", "CentraluSans-Medium"),
    "Pretendard-SemiBold.woff2": ("c863f76a7de5c1ddc1ed8b2fa794964530774592c4f31407a84e2a2ae93f17f0", "CentraluSans-SemiBold"),
    "D2Coding-Ver1.4.0-20261003.ttf": ("d5f2b6bf5b1826cfbf3734c70582f0cd42ea2e1d6c2636ae681b612bc9c5682f", "CentraluCode-Regular"),
}
RENAMED = {1, 3, 4, 6, 16, 20}
COMMON_SYLLABLES = {ord(bytes([lead, trail]).decode("euc-kr")) for lead in range(0xB0, 0xC9) for trail in range(0xA1, 0xFF)}
CJK_PUNCTUATION_JAMO_AND_POWERLINE = {*range(0x3000, 0x3040), *range(0x3131, 0x3164), *range(0xE0A0, 0xE0D8)}


def sans_part(char):
    return "main" if char in COMMON_SYLLABLES or not 0xAC00 <= char <= 0xD7A3 else "rest"


def code_part(char):
    if char in COMMON_SYLLABLES:
        return "hangul"
    return "main" if not 0x3000 <= char <= 0xFFEF or char in CJK_PUNCTUATION_JAMO_AND_POWERLINE else "rest"


def open_font(path):
    return TTFont(path, recalcBBoxes=False, recalcTimestamp=False)


def widths(font):
    return {char: font["hmtx"][glyph][0] for char, glyph in font.getBestCmap().items()}


def cut(source, chars, target):
    font = open_font(source)
    options = subset.Options(layout_features=["*"], name_IDs=["*"], name_languages=["*"], notdef_outline=True)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=chars)
    subsetter.subset(font)
    for record in font["name"].names:
        if record.nameID in RENAMED:
            space = "" if record.nameID in (6, 20) else " "
            record.string = str(record).replace("Pretendard", f"Centralu{space}Sans").replace("D2Coding", f"Centralu{space}Code")
    font.flavor = "woff2"
    font.save(target)
    return widths(open_font(target))


originals, out = sys.argv[1:]
for file, (sha256, name) in ORIGINALS.items():
    source = os.path.join(originals, file)
    with open(source, "rb") as original:
        if hashlib.sha256(original.read()).hexdigest() != sha256:
            sys.exit(f"{file} is not the original this script knows")
    whole = widths(open_font(source))
    part_of = code_part if name.startswith("CentraluCode") else sans_part
    chars = {}
    for char in whole:
        chars.setdefault(part_of(char), set()).add(char)
    parts = [cut(source, own, os.path.join(out, f"{name}-{part}.woff2")) for part, own in chars.items()]
    if sorted(item for part in parts for item in part.items()) != sorted(whole.items()):
        sys.exit(f"the parts of {file} are not the whole of it, each character once")
