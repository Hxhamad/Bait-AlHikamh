"""Stage 3: Deterministic non-LLM OCR post-processor.

Supports:
- Arabic script: presentation-form normalization, bidi/tatweel stripping,
  confidence-aware split 'ال' repair (maintaining aligned (word, conf) tuples),
  and conservative single-dot confusion correction strictly gated on KenLM
  (never blindly mutates valid words when KenLM is absent). Preserves harakat.
- Latin script: ligature/confusion repair strictly gated on word confidence
  and KenLM, preserving ALL-CAPS and mixed-case tokens.
"""

from __future__ import annotations

import os
import re
import unicodedata
from functools import lru_cache

BIDI_RE = re.compile(r"[\u200E\u200F\u202A-\u202E\u2066-\u2069\u00AD\uFEFF]")
ARABIC_WORD_RE = re.compile(r"^[\u0621-\u064A\u0671]+$")
AR_DIACRITICS_RE = re.compile(r"[\u064B-\u065F\u0670\u0640]")

CONF_SKIP_THRESHOLD = 0.90

# Strictly symmetric dot/hamza confusion groups (aggressive ا/ل/ك and م/ص swaps removed)
AR_CONFUSION_GROUPS = [
    set("بتثنيىئ"),
    set("جحخ"),
    set("دذ"),
    set("رز"),
    set("سش"),
    set("صض"),
    set("طظ"),
    set("عغ"),
    set("فق"),
    set("هة"),
    set("اأإآ"),
    set("ؤو"),
]

AR_DOT_PAIRS: dict[str, set[str]] = {}
for _grp in AR_CONFUSION_GROUPS:
    for _ch in _grp:
        AR_DOT_PAIRS.setdefault(_ch, set()).update(_grp - {_ch})

# High-frequency Arabic classical & academic lexicon (expandable via OCR_AR_WORDLIST)
DEFAULT_AR_LEXICON = {
    "في", "من", "على", "إلى", "الى", "عن", "مع", "بين", "بعد", "قبل", "عند", "هذا", "هذه",
    "ذلك", "تلك", "التي", "الذي", "الذين", "اللذان", "اللتان", "وهو", "وهي", "وهم", "أن",
    "إن", "أنه", "إنه", "لا", "لم", "لن", "ما", "قد", "كان", "كانت", "يكون", "تكون", "ليس",
    "غير", "كل", "بعض", "أو", "ثم", "بل", "لكن", "حتى", "إذا", "إذ", "كما", "مثل", "فصل",
    "باب", "كتاب", "الكتاب", "مقدمة", "المقدمة", "خاتمة", "مبحث", "المبحث", "مسألة", "مطلب",
    "قال", "يقول", "ذكر", "اعلم", "روى", "أخرج", "حدثنا", "أخبرنا", "الشيخ", "الإمام", "العلامة",
    "ابن", "خلدون", "سينا", "تيمية", "رشد", "حجر", "كثير", "الطبري", "الغزالي", "الشاطبي",
    "الله", "تعالى", "رسول", "النبي", "صلى", "وسلم", "القرآن", "الحديث", "السنة", "الفقه",
    "أصول", "مقاصد", "الشريعة", "الأحكام", "شرعية", "الشرعية", "حكم", "الحكم", "دليل", "الدليل",
    "علم", "العلم", "العلوم", "علوم", "فن", "تاريخ", "التاريخ", "عمران", "العمران", "اجتماع",
    "الاجتماع", "دولة", "الدولة", "الدول", "ملك", "الملك", "سلطان", "السلطان", "خلافة", "الخلافة",
    "أمير", "الأمم", "أمة", "الناس", "البشر", "البشري", "الإنسان", "الإنساني", "عصر", "العصر",
    "أهل", "أحوال", "حروب", "الحروب", "مذاهب", "المذاهب", "الكرم", "أدب", "الأدب", "لغة", "اللغة",
    "نحو", "النحو", "معنى", "المعنى", "معاني", "بيان", "البيان", "حاشية", "وحاشيته", "شرح", "تفسير",
    "المتقدمين", "المتأخرين", "المصنف", "المحقق", "الراوي", "السند", "المتن", "القول", "أقوال",
    "والدعاء", "الصلاة", "للصلاة", "والصلاة", "والسلام", "رحمه", "السلطنة", "المدينة", "المدن",
    "التجارة", "الصناعة", "الزراعة", "العقل", "النقل", "المنطق", "الفلسفة", "الطب", "الهندسة",
    "الرياضيات", "الفلك", "الجغرافيا", "البلدان", "الزمان", "المكان", "الأول", "الثاني", "الثالث",
    "الرابع", "الخامس", "السادس", "الجزء", "صفحة", "العدد", "المجلد", "الطبعة", "تحقيق", "تأليف",
    "وهذا", "وهذه", "وكذلك", "أيضا", "ايضا", "فإن", "فإنه", "لأن", "لأنه", "منها", "فيها",
    "عليها", "إليها", "منه", "فيه", "عليه", "إليه", "عنه", "لها", "لهم", "به", "بها", "بهم",
    "ومن", "وفي", "وعلى", "وإلى", "ولا", "ولم", "وإن", "وأن", "ففي", "فمن", "فعلى", "بالعلم",
    "ومذاهب", "وفصل", "الوسط", "وسط", "أما", "اما", "إما", "مما", "عما", "فيما", "بما", "لما",
    "حيث", "دون", "فوق", "تحت", "خلال", "ضد", "نفس", "ذات", "أكثر", "أقل", "أول", "آخر",
    "عام", "سنة", "قرن", "اليوم", "الأولى", "الأخرى", "الكبرى", "الصغرى", "العامة",
    "الخاصة", "الحقيقية", "العقلية", "النقلية", "النظرية", "العملية", "الدينية", "السياسية",
    "الاقتصادية", "الاجتماعية", "العربية", "الإسلامية", "العالم", "الوجود", "الموجود", "الطبيعة",
    "الروح", "النفس", "القلب", "الخير", "الشر", "الحق", "الباطل", "العدل", "الظلم", "المعرفة",
    "الحكمة", "البرهان", "القياس", "الإجماع", "الاجتهاد", "القضاء", "الفتوى", "المصالح", "المصلحة",
    "المفسدة", "المفاسد", "الضرورة", "الضروريات", "الحاجيات", "التحسينيات", "الكلية", "الجزئية",
    "القرن", "الألفاظ", "المصطلحات", "المصادر", "المراجع", "النتائج", "الخلاصة", "التوصيات",
}

DEFAULT_LATIN_LEXICON = {
    "the", "and", "for", "that", "this", "with", "from", "are", "was", "were", "have", "has",
    "had", "not", "but", "what", "all", "can", "will", "one", "more", "when", "which", "their",
    "there", "been", "would", "could", "should", "into", "than", "then", "also", "only", "such",
    "these", "those", "being", "where", "after", "before", "between", "through", "during", "without",
    "chapter", "book", "page", "section", "part", "volume", "edition", "introduction", "conclusion",
    "history", "science", "medicine", "philosophy", "ethics", "law", "nature", "knowledge", "reason",
    "truth", "justice", "function", "number", "theory", "method", "result", "results", "system",
    "human", "world", "time", "state", "life", "mind", "body", "soul", "good", "virtue", "happiness",
    "avicenna", "aristotle", "plato", "galen", "hippocrates", "canon", "medicinae", "liber", "de",
    "et", "in", "ad", "ex", "cum", "pro", "sed", "non", "est", "sunt", "quod", "qui", "quae",
    "university", "europe", "latin", "arabic", "translation", "commentary", "text",
    "manuscript", "treatise", "disease", "treatment", "patient", "blood", "heart", "brain", "fever",
}

LATIN_SUB_RULES = [
    ("rn", "m"),
    ("m", "rn"),
    ("cl", "d"),
    ("vv", "w"),
    ("1", "l"),
    ("1", "i"),
    ("0", "o"),
    ("l", "i"),
]


@lru_cache(maxsize=1)
def _load_ar_lexicon() -> set[str]:
    words = set(DEFAULT_AR_LEXICON)
    extra_path = os.environ.get("OCR_AR_WORDLIST", "").strip()
    if extra_path and os.path.isfile(extra_path):
        try:
            with open(extra_path, "r", encoding="utf-8") as fh:
                for line in fh:
                    w = line.strip().split()[0] if line.strip() else ""
                    if w:
                        words.add(w)
        except OSError:
            pass
    return words


@lru_cache(maxsize=1)
def _load_latin_lexicon() -> set[str]:
    words = set(DEFAULT_LATIN_LEXICON)
    extra_path = os.environ.get("OCR_EN_WORDLIST", "").strip()
    if extra_path and os.path.isfile(extra_path):
        try:
            with open(extra_path, "r", encoding="utf-8") as fh:
                for line in fh:
                    w = line.strip().split()[0].lower() if line.strip() else ""
                    if w:
                        words.add(w)
        except OSError:
            pass
    return words


def _load_kenlm_model(env_var: str):
    path = os.environ.get(env_var, "").strip()
    if not path or not os.path.isfile(path):
        return None
    try:
        import kenlm  # type: ignore

        return kenlm.Model(path)
    except Exception:
        return None


_KENLM_AR = _load_kenlm_model("OCR_KENLM_AR_PATH")
_KENLM_EN = _load_kenlm_model("OCR_KENLM_EN_PATH")


def _normalize_arabic_ocr(text: str) -> str:
    # NFKC maps Arabic presentation forms (FB50-FDFF, FE70-FEFF) while preserving harakat
    text = unicodedata.normalize("NFKC", text)
    text = BIDI_RE.sub("", text)
    text = text.replace("\u0640", "")  # strip tatweel kashida artifacts
    return text


def _strip_ar_diacritics(word: str) -> str:
    return AR_DIACRITICS_RE.sub("", word)


def _ar_single_dot_candidates(word: str, lexicon: set[str]) -> list[str]:
    """Generate unique lexicon hits at exactly 1 dot/hamza substitution (no 2-swap guessing)."""
    clean = _strip_ar_diacritics(word)
    if not ARABIC_WORD_RE.match(clean) or len(clean) < 3 or len(clean) > 16:
        return []
    if clean in lexicon:
        return []

    hits: list[str] = []
    seen: set[str] = set()
    for i, ch in enumerate(clean):
        alts = AR_DOT_PAIRS.get(ch)
        if not alts:
            continue
        for alt in alts:
            cand = clean[:i] + alt + clean[i + 1:]
            if cand in lexicon and cand not in seen:
                seen.add(cand)
                hits.append(cand)
                if len(hits) >= 3:
                    return hits
    return hits


def _latin_candidates(word: str, lexicon: set[str]) -> list[str]:
    low = word.lower()
    if low in lexicon or len(low) < 2 or len(low) > 20:
        return []
    hits: list[str] = []
    for src, dst in LATIN_SUB_RULES:
        if src in low:
            cand = low.replace(src, dst, 1)
            if cand in lexicon and cand not in hits:
                hits.append(cand)
    return hits[:3]


def _pick_with_kenlm(lm, prev_tok: str, next_tok: str, orig: str, cands: list[str]) -> str:
    """Require a loaded KenLM model before replacing any OCR token."""
    if not cands or lm is None:
        return orig

    def score_ctx(w: str) -> float:
        sent = " ".join(x for x in [prev_tok, w, next_tok] if x)
        return float(lm.score(sent, bos=False, eos=False))

    best_w = orig
    best_s = score_ctx(orig)
    for c in cands:
        s = score_ctx(c)
        if s > best_s + 0.3:
            best_s = s
            best_w = c
    return best_w


def _apply_case_template(orig: str, chosen: str) -> str:
    if not orig:
        return chosen
    if orig.isupper():
        return chosen.upper()
    if orig.islower():
        return chosen.lower()
    if orig[0].isupper() and orig[1:].islower():
        return chosen.capitalize()
    # Preserve mixed-case tokens (e.g. LaTeX, MacOS, iOS)
    if len(orig) == len(chosen):
        return "".join(ch.upper() if orig[idx].isupper() else ch.lower() for idx, ch in enumerate(chosen))
    return orig


def _split_punct(tok: str) -> tuple[str, str, str]:
    lead = ""
    trail = ""
    core = tok
    while core and core[0] in "([«\"'“”‘’":
        lead += core[0]
        core = core[1:]
    while core and core[-1] in ".,،؛:!?)]»\"'“”‘’|":
        trail = core[-1] + trail
        core = core[:-1]
    return lead, core, trail


def _merge_split_al(
    pairs: list[tuple[str, float]],
    lexicon: set[str],
    conf_threshold: float = CONF_SKIP_THRESHOLD,
) -> tuple[list[tuple[str, float]], int]:
    """Rejoin split definite article 'ال ' while keeping (word, conf) alignment."""
    merged: list[tuple[str, float]] = []
    corrections = 0
    i = 0
    while i < len(pairs):
        w1, c1 = pairs[i]
        if w1 == "ال" and i + 1 < len(pairs):
            w2, c2 = pairs[i + 1]
            min_c = min(c1, c2)
            comb_clean = "ال" + _strip_ar_diacritics(w2)
            if min_c < conf_threshold and comb_clean in lexicon:
                merged.append(("ال" + w2, min_c))
                corrections += 1
                i += 2
                continue
        merged.append((w1, c1))
        i += 1
    return merged, corrections


def postprocess_ocr_text(
    text: str,
    script: str = "arabic",
    lang: str = "ar",
    word_confidences: list[float] | None = None,
) -> dict:
    raw = str(text or "")
    if not raw.strip():
        return {"text": "", "corrections_count": 0, "used_kenlm": False}

    corrections = 0
    if script == "arabic":
        normalized = _normalize_arabic_ocr(raw)
        lexicon = _load_ar_lexicon()
        lm = _KENLM_AR
        lines_out: list[str] = []
        tok_idx = 0
        for line in normalized.splitlines():
            parts = line.split()
            pairs: list[tuple[str, float]] = []
            for tok in parts:
                c = word_confidences[tok_idx] if (word_confidences and tok_idx < len(word_confidences)) else 0.7
                tok_idx += 1
                pairs.append((tok, c))

            merged_pairs, merge_count = _merge_split_al(pairs, lexicon, CONF_SKIP_THRESHOLD)
            corrections += merge_count

            out_tokens: list[str] = []
            for j, (tok, conf) in enumerate(merged_pairs):
                lead, core, trail = _split_punct(tok)
                if lm is None or conf >= CONF_SKIP_THRESHOLD or not core:
                    out_tokens.append(tok)
                    continue
                cands = _ar_single_dot_candidates(core, lexicon)
                if cands:
                    prev_w = merged_pairs[j - 1][0] if j > 0 else ""
                    next_w = merged_pairs[j + 1][0] if j + 1 < len(merged_pairs) else ""
                    clean_core = _strip_ar_diacritics(core)
                    chosen = _pick_with_kenlm(lm, prev_w, next_w, clean_core, cands)
                    if chosen != clean_core:
                        corrections += 1
                        out_tokens.append(f"{lead}{chosen}{trail}")
                        continue
                out_tokens.append(tok)
            lines_out.append(" ".join(out_tokens))
        return {
            "text": "\n".join(lines_out).strip(),
            "corrections_count": corrections,
            "used_kenlm": lm is not None,
        }

    # Latin / other script post-processing
    normalized = unicodedata.normalize("NFKC", BIDI_RE.sub("", raw))
    if script != "latin":
        return {"text": normalized.strip(), "corrections_count": 0, "used_kenlm": False}

    lexicon_lat = _load_latin_lexicon()
    lm_lat = _KENLM_EN
    lines_out = []
    tok_idx = 0
    for line in normalized.splitlines():
        parts = line.split()
        pairs = []
        for tok in parts:
            c = word_confidences[tok_idx] if (word_confidences and tok_idx < len(word_confidences)) else 0.7
            tok_idx += 1
            pairs.append((tok, c))

        out_tokens = []
        for j, (tok, conf) in enumerate(pairs):
            lead, core, trail = _split_punct(tok)
            if lm_lat is None or conf >= CONF_SKIP_THRESHOLD or not core or not re.search(r"[A-Za-z]", core):
                out_tokens.append(tok)
                continue
            cands = _latin_candidates(core, lexicon_lat)
            if cands:
                prev_w = pairs[j - 1][0] if j > 0 else ""
                next_w = pairs[j + 1][0] if j + 1 < len(pairs) else ""
                chosen = _pick_with_kenlm(lm_lat, prev_w, next_w, core.lower(), cands)
                if chosen != core.lower():
                    cased = _apply_case_template(core, chosen)
                    if cased != core:
                        corrections += 1
                        out_tokens.append(f"{lead}{cased}{trail}")
                        continue
            out_tokens.append(tok)
        lines_out.append(" ".join(out_tokens))
    return {
        "text": "\n".join(lines_out).strip(),
        "corrections_count": corrections,
        "used_kenlm": lm_lat is not None,
    }
