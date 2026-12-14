"""Models that run on this computer, and which one to suggest.

Qwen3-VL in two sizes, and GLM-OCR for small computers. The `-instruct` tags are
named explicitly: a "thinking" variant would spend minutes reasoning before each page.
Sizes are Ollama's downloads (https://ollama.com/library/qwen3-vl/tags, checked
2026-10-27; https://ollama.com/library/glm-ocr/tags, checked 2026-11-13).

GLM-OCR took the place of Qwen3-VL 2B on 2026-11-13. On eight textbook pages, four in
English and four in Spanish, on a Core Ultra 7 155H with no graphics card, both took
about 80-130 s a page. Qwen3-VL 2B repeated one line until its limit on one page, filled
a blank table with rows that were not there, and wrote a page number and a picture
address it had made up. GLM-OCR did none of that and peaked at 3.1 GB of memory, against
3.8 GB. It only reads: charts and pictures are skipped. On an 8 GB M1 Mac the memory
guard refused it (2026-11-13): too little was free, so 8 GB Macs are suggested Gemini.

Memory rules of thumb: on a graphics card, the model needs its download size plus
about 1.5-2 GB for the image encoder and the page's context. On the processor it
runs from main memory, alongside Windows and everything else that is open, so the
thresholds are the common sizes computers are sold with: 8, 16 and 32 GB.

The suggestion is only that. Every option is listed with whether it fits, and the
person chooses; after the download a timed test page gives the real speed.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field

from ..prompts import describes_figures
from ..system import SystemProfile

# On Apple Silicon the graphics may use roughly two thirds of main memory, but macOS and
# open apps need their share too. 0.6 keeps Qwen3-VL 4B off 8 GB Macs: on an 8 GB M1 it
# froze the whole computer until it was forced off (2026-11-06).
UNIFIED_SHARE = 0.6
# What macOS and the apps around a conversion keep, whatever the model. On the same 8 GB
# M1 with only the Claude app open, at most 2.7 GB was ever free (2026-11-13), so the
# memory guard refused GLM-OCR, which needs 3.5 GB free. A model on a Mac must also fit
# in what is left, which leaves 8 GB Macs with no suggestion and 16 GB Macs unchanged.
MAC_KEPT_GB = 5.5
DISK_MARGIN_GB = 2.0
MIN_NVIDIA_DRIVER = 550        # Ollama's minimum for most NVIDIA cards


@dataclass(frozen=True)
class LocalModel:
    tag: str                   # what `ollama pull` takes
    name: str
    short: str                 # what to type for it: `local pull glm`
    tier: str                  # basic | standard | high
    download_gb: float
    min_vram_gb: float         # to run wholly on a graphics card
    min_ram_gb: float          # to run on the processor from main memory
    good_at: str
    limits: str


CATALOG: tuple[LocalModel, ...] = (       # smallest first
    LocalModel(
        tag="glm-ocr:q8_0", name="GLM-OCR", short="glm", tier="basic",
        download_gb=1.8, min_vram_gb=3.5, min_ram_gb=8,
        good_at="Printed text, tables and formulas, on modest computers: it read English "
                "and Spanish textbook pages closely in our tests.",
        limits="It only reads. Charts and pictures are skipped, with just their caption "
               "kept, and it writes no headings or page numbers. In our tests it got one "
               "formula wrong and twice left out a line, so check its pages against the "
               "original. On an 8 GB Mac too little memory was ever free for it to load."),
    LocalModel(
        tag="qwen3-vl:4b-instruct", name="Qwen3-VL 4B", short="4b", tier="standard",
        download_gb=3.3, min_vram_gb=5.0, min_ram_gb=16,
        good_at="Text, tables and formulas: all read correctly in our tests.",
        limits="Weak on graphs: it gave a textbook chart one line and skipped a slide's "
               "two graphs entirely. Check every figure."),
    LocalModel(
        tag="qwen3-vl:8b-instruct", name="Qwen3-VL 8B", short="8b", tier="high",
        download_gb=6.2, min_vram_gb=8.0, min_ram_gb=32,
        good_at="The most accurate local option: described a textbook chart almost as well "
                "as Gemini, with axes and formulas.",
        limits="Still skipped a slide's two hand-drawn graphs entirely, and is slow without a "
               "graphics card (2-3 minutes a page on a laptop processor)."),
)


@dataclass
class Option:
    model: LocalModel
    fits: bool
    runs_on: str = ""          # "graphics card" | "shared memory" | "processor"


@dataclass
class Recommendation:
    model: LocalModel | None   # None: use an online provider instead
    runs_on: str = ""
    reasons: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    options: list[Option] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def where_it_runs(model: LocalModel, profile: SystemProfile) -> str:
    """Where `model` would run on this computer, or "" if it would not fit."""
    gpu = profile.best_gpu()
    if gpu and gpu.dedicated_gb >= model.min_vram_gb:
        return "graphics card"
    if profile.unified_memory():           # the processor reads from the same memory
        room = min(profile.ram_gb * UNIFIED_SHARE, profile.ram_gb - MAC_KEPT_GB)
        return "shared memory" if room >= model.min_vram_gb else ""
    if profile.ram_gb >= model.min_ram_gb:
        return "processor"
    return ""


def recommend(profile: SystemProfile) -> Recommendation:
    options = []
    for model in CATALOG:
        where = where_it_runs(model, profile)
        options.append(Option(model, bool(where), where))
    fitting = [o for o in options if o.fits]
    if not fitting:
        known = f"{profile.ram_gb:g} GB of memory" if profile.ram_gb else "unknown memory"
        if profile.unified_memory() and profile.ram_gb:
            smallest = CATALOG[0]
            why = (f"This Mac has {known}, and macOS and the open apps keep about "
                   f"{MAC_KEPT_GB:g} GB of it. {smallest.name} needs about "
                   f"{smallest.min_vram_gb:g} GB free, so the memory guard would almost always "
                   "refuse to load it, to keep the Mac from freezing. A free Gemini key is the "
                   "better choice here.")
        else:
            why = (f"This computer has {known}: a local model would not load, or would be "
                   "too slow to use. A free Gemini key is the better choice here.")
        return Recommendation(model=None, options=options, reasons=[why])

    # The largest that fits: the tiers already encode "smallest that works well"
    # for each class of machine. That holds on the processor alone too, though it is
    # slower: measured on a Core Ultra 7 155H (2026-10-27), 4B took 91 s a page and
    # 8B 133-188 s, but 4B gave a textbook chart one line where 8B described it
    # almost as well as Gemini. Pictures are what this tool is for. Every option
    # stays listed, so a person who wants speed can choose 4B.
    chosen = fitting[-1]
    rec = Recommendation(model=chosen.model, runs_on=chosen.runs_on, options=options)
    gpu = profile.best_gpu()

    if chosen.runs_on == "graphics card":
        rec.reasons.append(f"{gpu.name} has {gpu.dedicated_gb:g} GB of its own memory, enough "
                           f"to run {chosen.model.name} entirely on the card.")
    elif chosen.runs_on == "shared memory":
        rec.reasons.append(f"{profile.ram_gb:g} GB of memory shared with the graphics is enough "
                           f"for {chosen.model.name}.")
    else:
        rec.reasons.append(f"{profile.ram_gb:g} GB of memory is enough for "
                           f"{chosen.model.name}.")
        lighter = fitting[-2].model if len(fitting) > 1 else None
        if lighter is None:
            other = "."
        elif describes_figures(lighter.tag):
            other = f"; {lighter.name} is faster, but describes charts and diagrams less well."
        else:
            other = (f"; {lighter.name} needs less memory, but only reads text: it skips "
                     "charts and diagrams.")
        rec.warnings.append(
            "No graphics card with memory of its own, so the processor reads the pages. "
            "Expect it to be slow, a minute or more per page. The speed test after the "
            "download gives the real figure" + other)
        if any(g.integrated and g.vendor in ("Intel", "AMD") for g in profile.gpus):
            rec.warnings.append("The built-in graphics will probably not help: on an Intel Arc "
                                "laptop Ollama ran entirely on the processor. Its experimental "
                                "Vulkan support may change that on some chips.")

    if profile.disk_free_gb and profile.disk_free_gb < chosen.model.download_gb + DISK_MARGIN_GB:
        rec.warnings.append(f"Only {profile.disk_free_gb:g} GB free on the disk that holds the "
                            f"models; {chosen.model.name} needs {chosen.model.download_gb:g} GB "
                            "plus room to spare.")
    for card in profile.gpus:
        major = card.driver.split(".")[0]
        if card.vendor == "NVIDIA" and major.isdigit() and int(major) < MIN_NVIDIA_DRIVER:
            rec.warnings.append(f"Update the NVIDIA driver ({card.driver} installed, "
                                f"{MIN_NVIDIA_DRIVER} or newer needed) so Ollama can use "
                                f"the {card.name}.")
    return rec


def describe(profile: SystemProfile, rec: Recommendation) -> str:
    """The plain-text report `bettermarkitdown system` prints."""
    lines = ["This computer",
             f"  Processor   {profile.cpu or 'unknown'} ({profile.cores} threads)",
             f"  Memory      {profile.ram_gb:g} GB installed, "
             f"{profile.ram_available_gb:g} GB free now"]
    for gpu in profile.gpus or []:
        kind = ("built-in, borrows main memory" if gpu.integrated
                else f"{gpu.dedicated_gb:g} GB of its own")
        driver = f", driver {gpu.driver}" if gpu.driver else ""
        lines.append(f"  Graphics    {gpu.name} ({kind}{driver})")
    if not profile.gpus:
        lines.append("  Graphics    none found")
    lines.append(f"  Disk        {profile.disk_free_gb:g} GB free for models ({profile.disk_path})")
    lines.append(f"  Ollama      {profile.ollama or 'not installed'}")
    lines += [f"  Note        {note}" for note in profile.notes]

    lines += ["", "Suggested local model"]
    if rec.model:
        lines.append(f"  {rec.model.name}  ({rec.model.tag}, {rec.model.download_gb:g} GB "
                     f"download, runs on the {rec.runs_on})")
    else:
        lines.append("  None: use an online provider")
    lines += [f"  Why: {reason}" for reason in rec.reasons]
    lines += [f"  ! {warning}" for warning in rec.warnings]

    lines += ["", "All options (you choose)"]
    for option in rec.options:
        mark = "fits" if option.fits else "too big"
        lines.append(f"  {option.model.name:<12} {option.model.download_gb:>4g} GB  {mark:<7}  "
                     f"Good at: {option.model.good_at}")
        lines.append(f"  {'':<12} {'':>4}     {'':<7}  Limits:  {option.model.limits}")
    return "\n".join(lines)


__all__ = ["CATALOG", "LocalModel", "Option", "Recommendation", "describe", "recommend",
           "where_it_runs"]
